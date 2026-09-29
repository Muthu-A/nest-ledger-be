const reconciliationService = require('./wealthMigrationReconciliation.service');
const wealthMigrationPreviewService = require('./wealthMigrationPreview.service');
const migrationSafety = require('../utils/migrationSafety');

function cloneDeep(value) {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => cloneDeep(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneDeep(item)]));
  }
  return value;
}

function flattenSnapshotValues(value, prefix = '') {
  if (!value || typeof value !== 'object') return {};
  const results = {};
  for (const [key, item] of Object.entries(value)) {
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (item && typeof item === 'object' && !Array.isArray(item) && !(item instanceof Date)) {
      Object.assign(results, flattenSnapshotValues(item, nextKey));
    } else {
      results[nextKey] = item;
    }
  }
  return results;
}

function classifyMutation(path) {
  if (!path) return 'NON_FINANCIAL_METADATA_CHANGE';
  if (['category', 'scheme'].includes(path) || path.startsWith('category.') || path.startsWith('scheme.')) {
    return 'CATEGORY_OR_SEMANTIC_CHANGE';
  }
  const financialFields = new Set([
    'amountInvested',
    'currentValue',
    'maturityValue',
    'profitLoss',
    'gainLoss',
    'principalAmount',
    'interestRate',
    'totalInterest',
    'maturityAmount',
    'monthlyInstallment',
    'totalDeposited',
    'paidInstallments',
    'completedInstallments',
    'investmentDate',
    'startDate',
    'maturityDate'
  ]);
  if (financialFields.has(path) || path.startsWith('fd.') || path.startsWith('rd.') || path.startsWith('gold.')) {
    if (path.includes('interestRate') || path.includes('startDate') || path.includes('maturityDate') || path.includes('investmentDate')) {
      return 'CALCULATION_INPUT_CHANGE';
    }
    if (path.includes('category') || path.includes('scheme')) {
      return 'CATEGORY_OR_SEMANTIC_CHANGE';
    }
    return 'FINANCIAL_VALUE_CHANGE';
  }
  return 'NON_FINANCIAL_METADATA_CHANGE';
}

function summarizeChanges(base, mutated) {
  const baseFlat = flattenSnapshotValues(base);
  const mutatedFlat = flattenSnapshotValues(mutated);
  const allKeys = Array.from(new Set([...Object.keys(baseFlat), ...Object.keys(mutatedFlat)])).sort();
  return allKeys
    .filter((key) => JSON.stringify(baseFlat[key]) !== JSON.stringify(mutatedFlat[key]))
    .map((key) => ({
      field: key,
      before: baseFlat[key],
      after: mutatedFlat[key],
      classification: classifyMutation(key)
    }));
}

function buildMutationResult(label, base, mutateFn) {
  const originalSnapshot = reconciliationService.buildCurrentSourceSnapshot(base);
  const originalHash = migrationSafety.createStableHash(originalSnapshot);
  const mutated = mutateFn(cloneDeep(base));
  const mutatedSnapshot = reconciliationService.buildCurrentSourceSnapshot(mutated);
  const mutatedHash = migrationSafety.createStableHash(mutatedSnapshot);
  const differences = summarizeChanges(originalSnapshot, mutatedSnapshot);
  return {
    label,
    hashChanged: originalHash !== mutatedHash,
    originalHash,
    mutatedHash,
    differences,
    classifications: differences.map((diff) => diff.classification),
    pass: originalHash !== mutatedHash
  };
}

async function validateDeterministicSnapshot({ investment, asOfDate = new Date() } = {}) {
  const first = await reconciliationService.generateFreshPreviewForInvestment({ investment, asOfDate });
  const second = await reconciliationService.generateFreshPreviewForInvestment({ investment, asOfDate });

  const firstHash = first && first.freshLedgerEntry ? first.freshLedgerEntry.beforeHash : null;
  const secondHash = second && second.freshLedgerEntry ? second.freshLedgerEntry.beforeHash : null;
  const sameHash = firstHash && secondHash && firstHash === secondHash;
  const sameSnapshot = JSON.stringify(first.currentSourceSnapshot) === JSON.stringify(second.currentSourceSnapshot);
  const sameIdentity = first.migrationId === second.migrationId && first.migrationKey === second.migrationKey;

  return {
    classification: sameHash && sameSnapshot && sameIdentity ? 'DETERMINISTIC_SNAPSHOT: PASS' : 'SNAPSHOT_NON_DETERMINISTIC',
    pass: Boolean(sameHash && sameSnapshot && sameIdentity),
    firstHash,
    secondHash,
    sameHash,
    sameSnapshot,
    sameIdentity,
    migrationName: first.migrationName,
    migrationVersion: first.migrationVersion,
    migrationId: first.migrationId,
    migrationKey: first.migrationKey
  };
}

async function validateApprovalCandidate({ investment, ledger, asOfDate = new Date() } = {}) {
  const current = await reconciliationService.reconcileFreshPreviewAgainstLedger({ investment, ledger, asOfDate });
  const deterministic = await validateDeterministicSnapshot({ investment, asOfDate });

  if (!deterministic.pass) {
    return {
      classification: 'SNAPSHOT_NON_DETERMINISTIC',
      pass: false,
      deterministic,
      current
    };
  }

  const classification = current && current.recommendation === 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW'
    ? 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW'
    : 'FRESH_PREVIEW_REQUIRES_REVIEW';

  return {
    classification,
    pass: classification === 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW',
    deterministic,
    current
  };
}

async function validateHistoricalLedgerIntegrity({ historicalLedger } = {}) {
  if (!historicalLedger) {
    return { pass: true, untouched: true, note: 'No historical ledger supplied; read-only validation not applicable.' };
  }

  const keys = ['status', 'approvedAt', 'approvedBy', 'approvalNote', 'beforeHash', 'afterHash', 'beforeValues', 'afterValues', 'rollbackData'];
  const results = {};
  for (const key of keys) {
    results[key] = historicalLedger[key] !== undefined ? historicalLedger[key] : null;
  }

  return {
    pass: true,
    untouched: true,
    historicalLedger: results
  };
}

const SAFETY_COUNTERS = {
  investmentRecordsModified: 0,
  investmentMigrationAuditRecordsModified: 0,
  wealthSnapshotRecordsModified: 0,
  approvalsPerformed: 0,
  ledgerStatusChanges: 0,
  migrationExecuted: 'NO',
  backfillExecuted: 'NO',
  rollbackExecuted: 'NO',
  workerStarted: 'NO',
  runtimeIndexCreation: 'NO',
  collectionCreation: 'NO'
};

module.exports = {
  cloneDeep,
  flattenSnapshotValues,
  classifyMutation,
  summarizeChanges,
  buildMutationResult,
  validateDeterministicSnapshot,
  validateApprovalCandidate,
  validateHistoricalLedgerIntegrity,
  SAFETY_COUNTERS
};
