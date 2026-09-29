const mongoose = require('mongoose');
const InvestmentMigrationAudit = require('../models/InvestmentMigrationAudit');
const migrationIdentity = require('../utils/migrationIdentity');
const { MIGRATION_NAME, MIGRATION_VERSION, MIGRATION_ID } = migrationIdentity;
const { createStableHash, stableStringify, getMigrationKey, canTransitionMigrationStatus } = require('../utils/migrationSafety');

const REVISION_AWARE_PERSISTENCE_GUARD = 'REVISION_AWARE_PERSISTENCE_NOT_DEPLOYED';

function normalizeLedgerEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Migration ledger entry is required');
  }

  const migrationName = entry.migrationName || MIGRATION_NAME;
  const migrationVersion = entry.migrationVersion || MIGRATION_VERSION;
  const investmentId = entry.investmentId;
  const familyId = entry.familyId || null;
  const migrationId = entry.migrationId || `${migrationName}_${migrationVersion}`;
  const expectedKey = getMigrationKey(investmentId, migrationName, migrationVersion);
  const normalized = {
    ...entry,
    familyId,
    migrationName,
    migrationVersion,
    migrationId,
    migrationKey: entry.migrationKey || expectedKey,
    status: entry.status || 'PREVIEWED',
    requiresReview: Boolean(entry.requiresReview),
    eligibleForMigration: Boolean(entry.eligibleForMigration),
    beforeHash: entry.beforeHash || createStableHash(entry.beforeValues || {}),
    afterHash: entry.afterHash || createStableHash(entry.afterValues || {}),
    beforeValues: entry.beforeValues || {},
    afterValues: entry.afterValues || {},
    rollbackData: entry.rollbackData || {},
    changes: Array.isArray(entry.changes) ? entry.changes : [],
    migrationNotes: entry.migrationNotes || null,
    previewedAt: entry.previewedAt || new Date()
  };

  if (!investmentId) {
    throw new Error('Migration ledger entry must include investmentId');
  }
  if (normalized.migrationKey !== expectedKey) {
    throw new Error(`Migration key mismatch for investmentId=${investmentId}; expected ${expectedKey}`);
  }
  if (normalized.migrationId !== `${migrationName}_${migrationVersion}`) {
    throw new Error(`Migration ID mismatch for investmentId=${investmentId}; expected ${migrationName}_${migrationVersion}`);
  }

  const allowedInitialStatuses = new Set(['PREVIEWED', 'REQUIRES_REVIEW', 'BLOCKED']);
  if (!allowedInitialStatuses.has(normalized.status) && !canTransitionMigrationStatus('PREVIEWED', normalized.status)) {
    throw new Error(`Unsupported initial ledger status: ${normalized.status}`);
  }

  return normalized;
}

function buildAuditDocument(ledgerEntry) {
  const entry = normalizeLedgerEntry(ledgerEntry);

  return {
    investmentId: entry.investmentId,
    familyId: entry.familyId,
    migrationName: entry.migrationName,
    migrationVersion: entry.migrationVersion,
    migrationId: entry.migrationId,
    status: entry.status,
    classification: entry.classification || null,
    requiresReview: entry.requiresReview,
    eligibleForMigration: entry.eligibleForMigration,
    previewedAt: entry.previewedAt,
    beforeHash: entry.beforeHash,
    afterHash: entry.afterHash,
    beforeValues: entry.beforeValues,
    afterValues: entry.afterValues,
    changes: entry.changes,
    rollbackData: entry.rollbackData,
    migrationNotes: entry.migrationNotes,
    approvedAt: null,
    approvedBy: null,
    executedBy: null,
    startedAt: null,
    completedAt: null,
    rolledBackAt: null,
    attempted: 0,
    attempts: 0,
    error: null
  };
}

function sameIdentity(a, b) {
  return String(a.investmentId) === String(b.investmentId)
    && String(a.migrationName) === String(b.migrationName)
    && String(a.migrationVersion) === String(b.migrationVersion);
}

function normalizeLegacyRevision(document) {
  if (!document || typeof document !== 'object') {
    return 1;
  }

  if (document.revision === null || document.revision === undefined || document.revision === '') {
    return 1;
  }

  const parsed = Number(document.revision);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function resolveRevisionIdentity({ investmentId, migrationName = MIGRATION_NAME, migrationVersion = MIGRATION_VERSION, revision = null } = {}) {
  const normalizedRevision = revision === null || revision === undefined || revision === '' ? 1 : Number(revision);
  if (!Number.isInteger(normalizedRevision) || normalizedRevision < 1) {
    throw new Error('Revision must be a positive integer');
  }

  return {
    migrationKey: getMigrationKey(investmentId, migrationName, migrationVersion),
    revision: normalizedRevision,
    revisionId: migrationIdentity.getMigrationRevisionId({ investmentId, migrationName, migrationVersion, revision: normalizedRevision })
  };
}

function getLatestRevision(records = []) {
  const mapped = Array.isArray(records) ? records.map((record) => ({
    ...record,
    revision: normalizeLegacyRevision(record)
  })) : [];

  if (mapped.length === 0) return 1;
  return Math.max(...mapped.map((record) => Number(record.revision || 1)));
}

function buildRevisionPersistencePlan({
  investmentId,
  migrationName = MIGRATION_NAME,
  migrationVersion = MIGRATION_VERSION,
  beforeHash,
  afterHash,
  existingRecords = [],
  revisionAwarePersistenceEnabled = false,
  proposedRevision = null,
  strict = true
} = {}) {
  if (!investmentId) {
    throw new Error('investmentId is required to build a revision persistence plan');
  }

  if (!revisionAwarePersistenceEnabled) {
    return {
      status: 'REVISION_PERSISTENCE_BLOCKED',
      result: 'REVISION_PERSISTENCE_BLOCKED',
      wouldWrite: false,
      investmentId,
      migrationKey: getMigrationKey(investmentId, migrationName, migrationVersion),
      migrationName,
      migrationVersion,
      revision: null,
      reason: 'Revision-aware persistence is not deployed; the legacy unique index still blocks revision-2 persistence.',
      guard: REVISION_AWARE_PERSISTENCE_GUARD,
      existingRecords: Array.isArray(existingRecords) ? existingRecords : []
    };
  }

  const normalizedRecords = Array.isArray(existingRecords) ? existingRecords.map((entry) => ({
    ...entry,
    revision: normalizeLegacyRevision(entry),
    migrationKey: getMigrationKey(entry.investmentId || investmentId, entry.migrationName || migrationName, entry.migrationVersion || migrationVersion)
  })) : [];

  const sameMigrationRecords = normalizedRecords.filter((entry) => entry.migrationKey === getMigrationKey(investmentId, migrationName, migrationVersion));
  const latestRevision = getLatestRevision(sameMigrationRecords);
  const exactMatch = sameMigrationRecords.find((entry) => {
    const recordBefore = entry.beforeHash || null;
    const recordAfter = entry.afterHash || null;
    return String(recordBefore) === String(beforeHash) && String(recordAfter) === String(afterHash);
  });

  if (exactMatch) {
    return {
      status: 'ALREADY_EXISTS_IDENTICAL',
      result: 'ALREADY_EXISTS_IDENTICAL',
      wouldWrite: false,
      investmentId,
      migrationKey: getMigrationKey(investmentId, migrationName, migrationVersion),
      migrationName,
      migrationVersion,
      revision: normalizeLegacyRevision(exactMatch),
      revisionId: migrationIdentity.getMigrationRevisionId({
        investmentId,
        migrationName,
        migrationVersion,
        revision: normalizeLegacyRevision(exactMatch)
      }),
      reason: 'A matching revision already exists for the same migration snapshot.'
    };
  }

  const nextRevision = proposedRevision !== null && proposedRevision !== undefined
    ? Number(proposedRevision)
    : latestRevision + 1;

  const conflictingRevision = sameMigrationRecords.find((entry) => normalizeLegacyRevision(entry) === nextRevision && (
    String(entry.beforeHash || '') !== String(beforeHash || '') || String(entry.afterHash || '') !== String(afterHash || '')
  ));

  if (conflictingRevision && strict) {
    return {
      status: 'REVISION_CONFLICT',
      result: 'REVISION_CONFLICT',
      wouldWrite: false,
      investmentId,
      migrationKey: getMigrationKey(investmentId, migrationName, migrationVersion),
      migrationName,
      migrationVersion,
      revision: nextRevision,
      reason: 'A conflicting revision already exists for the proposed revision number; do not overwrite historical evidence.',
      existingRevision: normalizeLegacyRevision(conflictingRevision),
      existingRevisionId: migrationIdentity.getMigrationRevisionId({
        investmentId,
        migrationName,
        migrationVersion,
        revision: normalizeLegacyRevision(conflictingRevision)
      })
    };
  }

  return {
    status: 'NEW_REVISION_REQUIRED',
    result: 'NEW_REVISION_REQUIRED',
    wouldWrite: false,
    investmentId,
    migrationKey: getMigrationKey(investmentId, migrationName, migrationVersion),
    migrationName,
    migrationVersion,
    revision: nextRevision,
    revisionId: migrationIdentity.getMigrationRevisionId({
      investmentId,
      migrationName,
      migrationVersion,
      revision: nextRevision
    }),
    reason: 'The source hash differs from the latest revision; a new revision is required and must remain independent from historical data.',
    latestRevision,
    exactMatch: false
  };
}

function isIdenticalLedger(existingRecord, ledgerEntry) {
  if (!existingRecord || !ledgerEntry) return false;

  const existing = {
    ...existingRecord,
    beforeValues: existingRecord.beforeValues || {},
    afterValues: existingRecord.afterValues || {},
    rollbackData: existingRecord.rollbackData || {},
    changes: Array.isArray(existingRecord.changes) ? existingRecord.changes : []
  };

  const candidate = {
    ...ledgerEntry,
    beforeValues: ledgerEntry.beforeValues || {},
    afterValues: ledgerEntry.afterValues || {},
    rollbackData: ledgerEntry.rollbackData || {},
    changes: Array.isArray(ledgerEntry.changes) ? ledgerEntry.changes : []
  };

  const identityMatch = sameIdentity(existing, candidate);
  const hashMatch = existing.beforeHash === candidate.beforeHash && existing.afterHash === candidate.afterHash;
  const statusMatch = String(existing.status || '').toUpperCase() === String(candidate.status || '').toUpperCase();
  const classificationMatch = String(existing.classification || '') === String(candidate.classification || '');
  const reviewMatch = Boolean(existing.requiresReview) === Boolean(candidate.requiresReview);
  const eligibleMatch = Boolean(existing.eligibleForMigration) === Boolean(candidate.eligibleForMigration);
  const beforeMatch = stableStringify(existing.beforeValues) === stableStringify(candidate.beforeValues);
  const afterMatch = stableStringify(existing.afterValues) === stableStringify(candidate.afterValues);
  const rollbackMatch = stableStringify(existing.rollbackData) === stableStringify(candidate.rollbackData);
  const changesMatch = stableStringify(existing.changes) === stableStringify(candidate.changes);

  return identityMatch && hashMatch && statusMatch && classificationMatch && reviewMatch && eligibleMatch && beforeMatch && afterMatch && rollbackMatch && changesMatch;
}

async function persistMigrationLedgerEntry(entry, options = {}) {
  const ledger = normalizeLedgerEntry(entry);
  const { session } = options;
  const query = {
    investmentId: ledger.investmentId,
    migrationName: ledger.migrationName,
    migrationVersion: ledger.migrationVersion
  };

  const existing = await InvestmentMigrationAudit.findOne(query, {}, session ? { session } : {}).lean();
  if (existing) {
    if (isIdenticalLedger(existing, ledger)) {
      return {
        status: 'ALREADY_EXISTS_IDENTICAL',
        result: 'ALREADY_EXISTS_IDENTICAL',
        investmentId: ledger.investmentId,
        migrationKey: ledger.migrationKey,
        migrationId: ledger.migrationId,
        persistedDocument: existing
      };
    }

    return {
      status: 'CONFLICT',
      result: 'CONFLICT',
      investmentId: ledger.investmentId,
      migrationKey: ledger.migrationKey,
      migrationId: ledger.migrationId,
      existingDocument: existing,
      message: 'Existing migration audit conflicts with the deterministic ledger entry'
    };
  }

  const payload = buildAuditDocument(ledger);
  const created = await InvestmentMigrationAudit.create([payload], session ? { session } : undefined).then((docs) => (Array.isArray(docs) ? docs[0] : docs));

  return {
    status: 'CREATED',
    result: 'CREATED',
    investmentId: ledger.investmentId,
    migrationKey: ledger.migrationKey,
    migrationId: ledger.migrationId,
    persistedDocument: created
  };
}

async function persistMigrationLedgerEntries(entries, options = {}) {
  const list = Array.isArray(entries) ? entries : [entries];
  const normalizedEntries = list.map((entry) => normalizeLedgerEntry(entry));

  const summary = {
    total: normalizedEntries.length,
    created: 0,
    alreadyExistsIdentical: 0,
    conflict: 0,
    persisted: 0
  };

  const results = [];
  const shouldUseTransaction = options.useTransaction !== false && mongoose.connection.readyState === 1;

  if (shouldUseTransaction) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        for (const ledger of normalizedEntries) {
          const result = await persistMigrationLedgerEntry(ledger, { session });
          results.push(result);
          if (result.status === 'CREATED') summary.created += 1;
          if (result.status === 'ALREADY_EXISTS_IDENTICAL') summary.alreadyExistsIdentical += 1;
          if (result.status === 'CONFLICT') summary.conflict += 1;
        }
      });
    } finally {
      session.endSession();
    }
    summary.persisted = results.length - summary.conflict;
    return { summary, results };
  }

  for (const ledger of normalizedEntries) {
    const result = await persistMigrationLedgerEntry(ledger, options);
    results.push(result);
    if (result.status === 'CREATED') summary.created += 1;
    if (result.status === 'ALREADY_EXISTS_IDENTICAL') summary.alreadyExistsIdentical += 1;
    if (result.status === 'CONFLICT') summary.conflict += 1;
  }

  summary.persisted = results.length - summary.conflict;
  return { summary, results };
}

module.exports = {
  persistMigrationLedgerEntry,
  persistMigrationLedgerEntries,
  normalizeLedgerEntry,
  buildAuditDocument,
  isIdenticalLedger,
  sameIdentity,
  normalizeLegacyRevision,
  resolveRevisionIdentity,
  getLatestRevision,
  buildRevisionPersistencePlan,
  REVISION_AWARE_PERSISTENCE_GUARD,
  MIGRATION_NAME,
  MIGRATION_VERSION,
  MIGRATION_ID
};
