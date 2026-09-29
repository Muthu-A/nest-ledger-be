const { getMigrationId, getMigrationName, getMigrationVersion } = require('./migrationIdentity');
const migrationSafety = require('./migrationSafety');
const { MigrationStatusEnum } = require('../models/InvestmentMigrationAudit');

function mapClassificationToStatus(classification, requiresReview) {
  const c = (classification || '').toString().toUpperCase();
  if (c === 'SAFE_TO_MIGRATE') {
    return { status: 'PREVIEWED', eligibleForMigration: true, requiresReview: false };
  }
  if (c === 'MINOR_DIFFERENCES_REQUIRE_REVIEW') {
    return { status: 'REQUIRES_REVIEW', eligibleForMigration: false, requiresReview: true };
  }
  if (c === 'BLOCKED') {
    return { status: 'BLOCKED', eligibleForMigration: false, requiresReview: false };
  }
  // fallback: if requiresReview flag is present
  if (requiresReview) return { status: 'REQUIRES_REVIEW', eligibleForMigration: false, requiresReview: true };
  return { status: 'PREVIEWED', eligibleForMigration: false, requiresReview: Boolean(requiresReview) };
}

// helper to deep-copy only the allowed rollback fields from before object per changes
function buildRollbackDataFromPreview(preview) {
  const rollback = {};
  const before = preview.before || {};
  const changes = Array.isArray(preview.changes) ? preview.changes : [];

  // For every change, ensure we capture legacy value from preview.before or nested fields
  for (const ch of changes) {
    const field = ch.field;
    if (!field) continue;
    const legacyValue = ch.legacyValue;
    // set nested path in rollback to legacyValue if present; otherwise try to read from before
    setNested(rollback, field, legacyValue !== undefined ? legacyValue : getNested(before, field));
  }

  // Additionally include common before snapshots for RD/FD/Gold when present in preview.before
  // We'll copy known groups conservatively
  if (before) {
    // Common
    if ('amountInvested' in before) rollback.amountInvested = before.amountInvested;
    if ('currentValue' in before) rollback.currentValue = before.currentValue;
    if ('profitLoss' in before) rollback.profitLoss = before.profitLoss;
    // gold
    if (before.gold) rollback.gold = { ...before.gold };
    // fd
    if (before.fd) rollback.fd = { ...before.fd };
    // rd
    if (before.rd) rollback.rd = { ...before.rd };
    // post office fields
    if (before.maturityValue !== undefined) rollback.maturityValue = before.maturityValue;
    if (before.scheme !== undefined) rollback.scheme = before.scheme;
  }

  return rollback;
}

function getNested(obj, path) {
  if (!obj || !path) return undefined;
  const parts = String(path).split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

function setNested(obj, path, value) {
  if (!path) return;
  const parts = String(path).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (i === parts.length - 1) {
      cur[p] = value;
    } else {
      if (!(p in cur) || typeof cur[p] !== 'object') cur[p] = {};
      cur = cur[p];
    }
  }
}

function toCanonicalNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function toCanonicalString(value) {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

function pickCanonicalNestedObject(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  const normalized = {};
  for (const key of keys) {
    if (key in obj && obj[key] !== undefined) {
      normalized[key] = obj[key] === null ? null : obj[key];
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null;
}

function buildCanonicalMigrationSourceSnapshot(previewLike) {
  const candidate = previewLike && typeof previewLike === 'object'
    ? (previewLike.sourceSnapshot || previewLike.currentSourceSnapshot || previewLike.before || previewLike)
    : {};

  const source = candidate && candidate.before ? candidate.before : candidate;

  const goldBase = source && source.gold ? source.gold : {};
  const fdBase = source && source.fd ? source.fd : {};
  const rdBase = source && source.rd ? source.rd : {};

  const normalized = {
    amountInvested: toCanonicalNumber(source.amountInvested),
    currentValue: toCanonicalNumber(source.currentValue),
    maturityValue: toCanonicalNumber(source.maturityValue),
    profitLoss: toCanonicalNumber(source.profitLoss),
    category: toCanonicalString(source.category),
    scheme: toCanonicalString(source.scheme),
    gold: source && source.gold ? {
      purity: goldBase.purity ?? null,
      actualWeightGrams: goldBase.actualWeightGrams != null ? toCanonicalNumber(goldBase.actualWeightGrams) : null,
      weightGrams: goldBase.weightGrams != null ? toCanonicalNumber(goldBase.weightGrams) : null,
      ratePerGram: goldBase.ratePerGram != null ? toCanonicalNumber(goldBase.ratePerGram) : null,
      currency: goldBase.currency ?? 'INR',
      isEstimatedWeight: Boolean(goldBase.isEstimatedWeight)
    } : null,
    fd: source && source.fd ? {
      principalAmount: fdBase.principalAmount != null ? toCanonicalNumber(fdBase.principalAmount) : null,
      maturityAmount: fdBase.maturityAmount != null ? toCanonicalNumber(fdBase.maturityAmount) : null,
      interestRate: fdBase.interestRate != null ? toCanonicalNumber(fdBase.interestRate) : null,
      tenureMonths: fdBase.tenureMonths != null ? toCanonicalNumber(fdBase.tenureMonths) : null,
      compoundingFrequency: fdBase.compoundingFrequency ?? null
    } : null,
    rd: source && source.rd ? {
      monthlyInstallment: rdBase.monthlyInstallment != null ? toCanonicalNumber(rdBase.monthlyInstallment) : null,
      totalDeposited: rdBase.totalDeposited != null ? toCanonicalNumber(rdBase.totalDeposited) : null,
      maturityAmount: rdBase.maturityAmount != null ? toCanonicalNumber(rdBase.maturityAmount) : null,
      paidInstallments: rdBase.paidInstallments != null ? Number(rdBase.paidInstallments) : null,
      completedInstallments: rdBase.completedInstallments != null ? Number(rdBase.completedInstallments) : null,
      interestRate: rdBase.interestRate != null ? toCanonicalNumber(rdBase.interestRate) : null
    } : null
  };

  return normalized;
}

function pickBeforeValues(preview) {
  const before = preview.before || {};
  const bv = {};
  if ('amountInvested' in before) bv.amountInvested = before.amountInvested;
  if ('currentValue' in before) bv.currentValue = before.currentValue;
  if ('profitLoss' in before) bv.profitLoss = before.profitLoss;

  if (before.gold) bv.gold = { ...before.gold };
  if (before.fd) bv.fd = { ...before.fd };
  if (before.rd) bv.rd = { ...before.rd };

  if ('maturityValue' in before) bv.maturityValue = before.maturityValue;
  if ('scheme' in before) bv.scheme = before.scheme;
  if ('category' in before) bv.category = before.category;

  return bv;
}

function pickAfterValues(preview) {
  const after = preview.after || {};
  const av = {};
  if ('amountInvested' in after) av.amountInvested = after.amountInvested;
  if ('currentValue' in after) av.currentValue = after.currentValue;
  if ('gainLoss' in after) av.gainLoss = after.gainLoss;
  if (after.maturityValue !== undefined) av.maturityValue = after.maturityValue;
  if (after.category !== undefined) av.category = after.category;
  if (after.scheme !== undefined) av.scheme = after.scheme;
  // nested where applicable
  if (after.fd) av.fd = { ...after.fd };
  if (after.rd) av.rd = { ...after.rd };
  if (after.gold) av.gold = { ...after.gold };
  return av;
}

function buildMigrationLedgerEntry(preview) {
  if (!preview || typeof preview !== 'object') throw new Error('preview required');

  const investmentId = preview.investmentId || preview.investmentId || preview.investmentId; // allow variants
  const familyId = preview.familyId || null;
  const migrationName = getMigrationName();
  const migrationVersion = getMigrationVersion();
  const migrationId = getMigrationId();

  // classification mapping
  const mapped = mapClassificationToStatus(preview.classification, preview.requiresReview);

  const canonicalSourceSnapshot = preview && preview.sourceSnapshot
    ? preview.sourceSnapshot
    : buildCanonicalMigrationSourceSnapshot(preview);
  const beforeValues = canonicalSourceSnapshot;
  const afterValues = pickAfterValues(preview);

  // rollback data must include legacy values for any changed fields
  const rollbackData = buildRollbackDataFromPreview(preview);

  const beforeHash = migrationSafety.createStableHash(beforeValues);
  const afterHash = migrationSafety.createStableHash(afterValues);

  const migrationKey = migrationSafety.getMigrationKey(investmentId, migrationName, migrationVersion);

  const ledger = {
    investmentId: investmentId || null,
    familyId: familyId || null,

    migrationName,
    migrationVersion,
    migrationId,

    status: mapped.status, // PREVIEWED / REQUIRES_REVIEW / BLOCKED
    classification: preview.classification || null,
    requiresReview: mapped.requiresReview,
    eligibleForMigration: Boolean(mapped.eligibleForMigration),

    previewedAt: preview.previewedAt || new Date(),

    beforeHash,
    afterHash,

    beforeValues,
    afterValues,

    changes: Array.isArray(preview.changes) ? preview.changes : [],
    rollbackData,

    migrationKey
  };

  return ledger;
}

module.exports = {
  buildMigrationLedgerEntry,
  buildCanonicalMigrationSourceSnapshot,
  pickBeforeValues,
  mapClassificationToStatus
};
