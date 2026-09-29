const crypto = require('crypto');
const migrationIdentity = require('./migrationIdentity');
const { MIGRATION_NAME, MIGRATION_VERSION } = migrationIdentity;

// returns deterministic key: investmentId:migrationName:migrationVersion
function getMigrationKey(investmentId, migrationName = MIGRATION_NAME, migrationVersion = MIGRATION_VERSION) {
  return migrationIdentity.getMigrationKey(investmentId, migrationName, migrationVersion);
}

// deterministic stable stringify: sorts object keys recursively
function stableStringify(value) {
  if (value === null || value === undefined) return JSON.stringify(null);
  if (typeof value !== 'object') return JSON.stringify(value);

  if (Array.isArray(value)) {
    return '[' + value.map((v) => stableStringify(v)).join(',') + ']';
  }

  const keys = Object.keys(value).sort();
  let parts = [];
  for (const k of keys) {
    parts.push(JSON.stringify(k) + ':' + stableStringify(value[k]));
  }
  return '{' + parts.join(',') + '}';
}

function createStableHash(value) {
  const canon = stableStringify(value);
  const hash = crypto.createHash('sha256').update(canon).digest('hex');
  return `sha256:${hash}`;
}

// State machine validator
const ALLOWED_TRANSITIONS = new Set([
  'PREVIEWED->REQUIRES_REVIEW',
  'PREVIEWED->APPROVED',
  'REQUIRES_REVIEW->APPROVED',
  'APPROVED->IN_PROGRESS',
  'IN_PROGRESS->MIGRATED',
  'IN_PROGRESS->FAILED',
  'FAILED->IN_PROGRESS',
  'MIGRATED->ROLLED_BACK',
  'MIGRATED->SKIPPED'
]);

function canTransitionMigrationStatus(from, to) {
  if (!from || !to) return false;
  const key = `${from}->${to}`;
  return ALLOWED_TRANSITIONS.has(key);
}

// Minimal migration preview safety validator (pure)
function validateMigrationSafety(preview) {
  // preview: { category, changes: [{field,...}], rollbackData: {...}, requiresReview }
  const missing = [];
  if (!preview || typeof preview !== 'object') {
    return { valid: false, missing: ['preview_object_required'] };
  }

  const changes = Array.isArray(preview.changes) ? preview.changes : [];
  const rollback = preview.rollbackData || preview.rollback || preview.beforeValues || {};

  // For each change that is an UPDATE or REPLACE, ensure rollback contains the legacy value
  for (const ch of changes) {
    const field = ch.field;
    if (!field) continue;
    // simple dot-path resolution
    const pathParts = String(field).split('.');
    let node = rollback;
    let found = true;
    for (const p of pathParts) {
      if (node == null || typeof node !== 'object' || !(p in node)) {
        found = false;
        break;
      }
      node = node[p];
    }
    if (!found) missing.push(`rollbackMissing:${field}`);
  }

  // RD-specific rules: if category is RD or changes reference rd fields, ensure RD rollback members
  const category = (preview.category || '').toString().toUpperCase();
  const rdRelated = category === 'RD' || changes.some((c) => String(c.field).startsWith('rd.'));
  if (rdRelated) {
    const needed = ['amountInvested', 'currentValue', 'rd.totalDeposited', 'rd.maturityAmount', 'rd.paidInstallments', 'rd.completedInstallments', 'rd.monthlyInstallment'];
    for (const need of needed) {
      const pathParts = String(need).split('.');
      let node = rollback;
      let found = true;
      for (const p of pathParts) {
        if (node == null || typeof node !== 'object' || !(p in node)) {
          found = false;
          break;
        }
        node = node[p];
      }
      if (!found) missing.push(`rdRollbackMissing:${need}`);
    }
    // ensure requiresReview is true for RD unless explicit safe flag present
    if (!preview.requiresReview) missing.push('rdRequiresReviewFlagMissing');
  }

  return { valid: missing.length === 0, missing };
}

module.exports = {
  getMigrationKey,
  getMigrationRevisionId: migrationIdentity.getMigrationRevisionId,
  createStableHash,
  stableStringify,
  canTransitionMigrationStatus,
  validateMigrationSafety
};
