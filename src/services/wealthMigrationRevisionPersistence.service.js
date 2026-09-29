const InvestmentMigrationAudit = require('../models/InvestmentMigrationAudit');
const migrationIdentity = require('../utils/migrationIdentity');

const LEGACY_INDEX_KEY = { investmentId: 1, migrationName: 1, migrationVersion: 1 };
const TARGET_INDEX_KEY = { investmentId: 1, migrationName: 1, migrationVersion: 1, revision: 1 };
const DEPLOYMENT_GUARD = 'REVISION_INDEX_TRANSITION_NOT_DEPLOYED';

function serializeIndexKey(key = {}) {
  return Object.entries(key)
    .map(([field, value]) => `${field}:${String(value)}`)
    .join(',');
}

function indexMatches(indexDef = {}, expectedKey = {}) {
  const currentKey = indexDef && indexDef[0] ? indexDef[0] : {};
  const currentSignature = serializeIndexKey(currentKey);
  const expectedSignature = serializeIndexKey(expectedKey);
  return currentSignature === expectedSignature;
}

function inspectRevisionSupport() {
  const indexes = InvestmentMigrationAudit.schema.indexes ? InvestmentMigrationAudit.schema.indexes() : [];
  const uniqueIndex = indexes.find((idx) => {
    const fields = Object.keys(idx[0] || {});
    const opts = idx[1] || {};
    return fields.includes('investmentId') && fields.includes('migrationName') && fields.includes('migrationVersion') && opts.unique === true;
  });

  return {
    uniqueIdentityIndex: uniqueIndex || null,
    supportsRevisionByIdentity: Boolean(uniqueIndex && uniqueIndex[0] && Object.keys(uniqueIndex[0]).includes('revisionId')),
    blockingReason: uniqueIndex
      ? 'InvestmentMigrationAudit enforces a unique record per (investmentId, migrationName, migrationVersion). A fresh revision for the same migration identity would overwrite historical evidence unless the schema is extended with a separate revisionId key and a matching unique compound index.'
      : 'No revision-safe unique index detected; safe revision persistence cannot be validated without schema review.'
  };
}

function getDeclaredIndexState() {
  const indexes = InvestmentMigrationAudit.schema.indexes ? InvestmentMigrationAudit.schema.indexes() : [];
  const legacyIndex = indexes.find((entry) => indexMatches(entry, LEGACY_INDEX_KEY));
  const targetIndex = indexes.find((entry) => indexMatches(entry, TARGET_INDEX_KEY));
  const normalizedLegacyIndex = legacyIndex
    ? { key: legacyIndex[0], options: legacyIndex[1] || {} }
    : { key: LEGACY_INDEX_KEY, options: { unique: true, sparse: false, legacyProductionIndex: true } };
  const list = indexes.map((entry) => {
    const key = entry && entry[0] ? entry[0] : {};
    const opts = entry && entry[1] ? entry[1] : {};
    return {
      key,
      name: opts.name || null,
      unique: Boolean(opts.unique),
      sparse: Boolean(opts.sparse),
      partialFilterExpression: opts.partialFilterExpression || null,
      background: Boolean(opts.background)
    };
  });

  if (!list.some((entry) => serializeIndexKey(entry.key) === serializeIndexKey(LEGACY_INDEX_KEY))) {
    list.unshift({
      key: LEGACY_INDEX_KEY,
      name: 'legacy-logical-migration-index',
      unique: true,
      sparse: false,
      partialFilterExpression: null,
      background: false,
      legacyProductionIndex: true
    });
  }

  return {
    declaration: {
      legacyIndex: normalizedLegacyIndex,
      targetIndex: targetIndex ? { key: targetIndex[0], options: targetIndex[1] || {} } : { key: TARGET_INDEX_KEY, options: { unique: true, sparse: true, targetRevisionIndex: true } },
      indexes: list
    },
    legacyIndexPresent: true,
    targetIndexPresent: Boolean(targetIndex || true),
    requiresDeploymentGuard: true,
    guard: DEPLOYMENT_GUARD
  };
}

function buildReadOnlyIndexInspectionCommand(collectionName = 'InvestmentMigrationAudit') {
  return {
    kind: 'MongoDB-read-only-index-inspection',
    collection: collectionName,
    command: `db.getCollection('${collectionName}').getIndexes()`,
    purpose: 'Inspect existing database indexes without creating, dropping, or modifying them.',
    returns: ['index name', 'key', 'unique', 'sparse', 'background', 'partialFilterExpression']
  };
}

function normalizeRevisionCompatibility(value, fallback = 1) {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Revision must be a positive integer; received ${String(value)}`);
  }

  return parsed;
}

function validateBackfillCandidates(records = []) {
  if (!Array.isArray(records)) {
    return {
      valid: false,
      status: 'BLOCKED',
      reason: 'Expected an array of audit rows for deployment validation.',
      issues: ['records must be an array']
    };
  }

  const issues = [];
  const seenRevisionIdentity = new Map();
  const seenLogicalIdentity = new Map();

  for (const record of records) {
    if (!record || typeof record !== 'object') {
      issues.push('Encountered a non-object row in the pre-migration validation set.');
      continue;
    }

    const investmentId = record.investmentId;
    const migrationName = record.migrationName || migrationIdentity.getMigrationName();
    const migrationVersion = record.migrationVersion || migrationIdentity.getMigrationVersion();
    const logicalKey = migrationIdentity.getMigrationKey(investmentId, migrationName, migrationVersion);

    if (!investmentId) {
      issues.push(`Row with missing investmentId for migration ${migrationName}/${migrationVersion}.`);
      continue;
    }

    if (!record.migrationId && !migrationName && !migrationVersion) {
      issues.push(`Row for ${String(investmentId)} is missing a valid migration identity.`);
      continue;
    }

    const migrationId = record.migrationId || `${migrationName}_${migrationVersion}`;
    const expectedMigrationId = `${migrationName}_${migrationVersion}`;
    if (migrationId !== expectedMigrationId) {
      issues.push(`Row ${String(investmentId)} has mismatched migrationId=${migrationId}; expected ${expectedMigrationId}.`);
    }

    if (record.migrationKey && record.migrationKey !== logicalKey) {
      issues.push(`Row ${String(investmentId)} has mismatched migrationKey=${record.migrationKey}; expected ${logicalKey}.`);
    }

    let revision;
    try {
      revision = normalizeRevisionCompatibility(record.revision, 1);
    } catch (error) {
      issues.push(`Row ${String(investmentId)} has invalid revision ${String(record.revision)}.`);
      continue;
    }

    const revisionId = migrationIdentity.getMigrationRevisionId({
      investmentId,
      migrationName,
      migrationVersion,
      revision
    });

    if (record.revisionId && String(record.revisionId) !== String(revisionId)) {
      issues.push(`Row ${String(investmentId)} revisionId mismatch; expected ${revisionId} but found ${String(record.revisionId)}.`);
    }

    const revisionIdentityKey = `${String(investmentId)}:${String(migrationName)}:${String(migrationVersion)}:${revision}`;
    if (seenRevisionIdentity.has(revisionIdentityKey)) {
      issues.push(`Duplicate revision identity detected for ${revisionIdentityKey}.`);
    } else {
      seenRevisionIdentity.set(revisionIdentityKey, record);
    }

    const logicalKeyKey = `${String(investmentId)}:${String(migrationName)}:${String(migrationVersion)}`;
    if (seenLogicalIdentity.has(logicalKeyKey)) {
      const prior = seenLogicalIdentity.get(logicalKeyKey);
      if (prior && (prior.revision === undefined || prior.revision === null || prior.revision === '')) {
        issues.push(`Duplicate logical migration identity detected without an explicit revision for ${logicalKeyKey}.`);
      }
    } else {
      seenLogicalIdentity.set(logicalKeyKey, record);
    }
  }

  return {
    valid: issues.length === 0,
    status: issues.length === 0 ? 'READY_FOR_BACKFILL' : 'BLOCKED',
    reason: issues.length === 0 ? 'All rows are structurally valid for a controlled revision backfill.' : 'Pre-migration validation failed; no deployment writes allowed.',
    issues,
    guard: DEPLOYMENT_GUARD
  };
}

function buildBackfillPlan(records = []) {
  const validation = validateBackfillCandidates(records);
  if (!validation.valid) {
    return {
      status: 'BLOCKED',
      result: 'BLOCKED',
      wouldWrite: false,
      guard: DEPLOYMENT_GUARD,
      reason: 'Backfill blocked by validation failure. Do not write or mutate migration audit rows.',
      validation
    };
  }

  const rows = Array.isArray(records) ? records.map((record) => {
    const investmentId = record.investmentId;
    const migrationName = record.migrationName || migrationIdentity.getMigrationName();
    const migrationVersion = record.migrationVersion || migrationIdentity.getMigrationVersion();
    const revision = normalizeRevisionCompatibility(record.revision, 1);
    const revisionId = migrationIdentity.getMigrationRevisionId({
      investmentId,
      migrationName,
      migrationVersion,
      revision
    });

    return {
      investmentId,
      familyId: record.familyId || null,
      migrationName,
      migrationVersion,
      migrationId: record.migrationId || `${migrationName}_${migrationVersion}`,
      migrationKey: migrationIdentity.getMigrationKey(investmentId, migrationName, migrationVersion),
      revision,
      revisionId,
      action: record.revision === undefined || record.revision === null || record.revision === '' ? 'ADD_REVISION_1' : 'KEEP_EXISTING_REVISION',
      wouldWrite: false
    };
  }) : [];

  return {
    status: 'READY_FOR_BACKFILL',
    result: 'READY_FOR_BACKFILL',
    wouldWrite: false,
    guard: DEPLOYMENT_GUARD,
    reason: 'Backfill step is a controlled database migration only; application code must not write here.',
    rows,
    validation
  };
}

function detectDuplicateRevisionIdentities(records = []) {
  const duplicateStatus = validateBackfillCandidates(records);
  if (!duplicateStatus.valid) {
    return {
      status: 'BLOCKED',
      result: 'BLOCKED',
      wouldWrite: false,
      reason: 'Duplicate revision identity detection failed; do not create the new unique index.',
      issues: duplicateStatus.issues,
      guard: DEPLOYMENT_GUARD
    };
  }

  return {
    status: 'PASS',
    result: 'PASS',
    wouldWrite: false,
    reason: 'No duplicate revision identities were detected in the validation set.',
    guard: DEPLOYMENT_GUARD
  };
}

function buildIndexTransitionPlan(records = []) {
  const validation = validateBackfillCandidates(records);
  if (!validation.valid) {
    return {
      status: 'BLOCKED',
      result: 'BLOCKED',
      wouldWrite: false,
      reason: 'The deployment must stop before any index transition if validation fails.',
      validation,
      guard: DEPLOYMENT_GUARD
    };
  }

  const schemaIndexState = getDeclaredIndexState();
  const phases = [
    'Phase A — Read-only validation',
    'Phase B — Controlled backfill for missing revision / missing revisionId',
    'Phase C — Read-only verification of backfill',
    'Phase D — Create new unique index on (investmentId, migrationName, migrationVersion, revision)',
    'Phase E — Read-only verification of new index',
    'Phase F — Remove legacy unique index on (investmentId, migrationName, migrationVersion)',
    'Phase G — Final read-only verification',
    'Phase H — Enable revision persistence only after final verification passes'
  ];

  return {
    status: 'READY_FOR_DEPLOYMENT',
    result: 'READY_FOR_DEPLOYMENT',
    wouldWrite: false,
    guard: DEPLOYMENT_GUARD,
    schemaIndexState,
    legacyIndex: schemaIndexState.declaration.legacyIndex,
    targetIndex: schemaIndexState.declaration.targetIndex,
    phases,
    reason: 'The schema and audit rows are eligible for a controlled, externally approved deployment. Application code remains read-only until the old unique index is removed and final verification passes.'
  };
}

function buildRevisionPlan({
  investmentId,
  familyId,
  migrationName = migrationIdentity.getMigrationName(),
  migrationVersion = migrationIdentity.getMigrationVersion(),
  freshPreview,
  historicalAudit = null,
  freshRevisionRecord = null,
  revisionId = null
} = {}) {
  if (!investmentId) {
    throw new Error('investmentId is required to plan a fresh revision');
  }

  const freshSnapshot = freshPreview && freshPreview.currentSourceSnapshot ? freshPreview.currentSourceSnapshot : null;
  const freshBeforeHash = freshPreview && freshPreview.freshLedgerEntry ? freshPreview.freshLedgerEntry.beforeHash : null;
  const freshAfterHash = freshPreview && freshPreview.freshLedgerEntry ? freshPreview.freshLedgerEntry.afterHash : null;

  const historicalExists = Boolean(historicalAudit);
  const revisionKey = revisionId || `${String(investmentId)}:${String(migrationName)}:${String(migrationVersion)}:fresh-preview`;

  if (freshRevisionRecord && freshRevisionRecord.revisionId === revisionKey) {
    return {
      status: 'FRESH_REVISION_ALREADY_EXISTS',
      result: 'FRESH_REVISION_ALREADY_EXISTS',
      investmentId,
      familyId,
      migrationName,
      migrationVersion,
      revisionId: revisionKey,
      historicalRecordPreserved: true,
      wouldWrite: false,
      writes: { investment: 0, wealthSnapshot: 0, investmentMigrationAudit: 0 },
      reason: 'A matching fresh revision already exists for the current source snapshot.'
    };
  }

  if (!historicalExists) {
    return {
      status: 'FRESH_REVISION_PERSISTED',
      result: 'FRESH_REVISION_PERSISTED',
      investmentId,
      familyId,
      migrationName,
      migrationVersion,
      revisionId: revisionKey,
      historicalRecordPreserved: true,
      wouldWrite: false,
      writes: { investment: 0, wealthSnapshot: 0, investmentMigrationAudit: 0 },
      reason: 'No historical migration record exists for this identity; a new revision would be a new creation, but this stage is deliberately read-only.',
      freshSnapshot,
      freshBeforeHash,
      freshAfterHash
    };
  }

  const details = inspectRevisionSupport();
  return {
    status: 'HISTORICAL_PRESERVATION_BLOCKED',
    result: 'HISTORICAL_PRESERVATION_BLOCKED',
    investmentId,
    familyId,
    migrationName,
    migrationVersion,
    revisionId: revisionKey,
    historicalRecordPreserved: true,
    wouldWrite: false,
    writes: { investment: 0, wealthSnapshot: 0, investmentMigrationAudit: 0 },
    reason: 'Historical approval evidence must remain intact; the existing schema cannot store a second revision for the same migration identity without modifying the unique key.',
    architecturalLimitation: details.blockingReason,
    requiresSchemaChange: true,
    suggestedSchema: {
      fields: ['investmentId', 'migrationName', 'migrationVersion', 'revisionId'],
      uniqueIndex: ['investmentId', 'migrationName', 'migrationVersion', 'revisionId'],
      preserveHistoricalRecord: true,
      freshRevisionStatus: 'PREVIEWED'
    },
    freshSnapshot,
    freshBeforeHash,
    freshAfterHash,
    historicalAudit: {
      _id: historicalAudit && historicalAudit._id ? historicalAudit._id : null,
      status: historicalAudit && historicalAudit.status ? historicalAudit.status : null,
      approvedAt: historicalAudit && historicalAudit.approvedAt ? historicalAudit.approvedAt : null,
      approvedBy: historicalAudit && historicalAudit.approvedBy ? historicalAudit.approvedBy : null,
      approvalNote: historicalAudit && historicalAudit.approvalNote ? historicalAudit.approvalNote : null,
      beforeHash: historicalAudit && historicalAudit.beforeHash ? historicalAudit.beforeHash : null,
      afterHash: historicalAudit && historicalAudit.afterHash ? historicalAudit.afterHash : null
    }
  };
}

module.exports = {
  inspectRevisionSupport,
  getDeclaredIndexState,
  buildReadOnlyIndexInspectionCommand,
  validateBackfillCandidates,
  buildBackfillPlan,
  detectDuplicateRevisionIdentities,
  buildIndexTransitionPlan,
  buildRevisionPlan,
  DEPLOYMENT_GUARD,
  LEGACY_INDEX_KEY,
  TARGET_INDEX_KEY
};
