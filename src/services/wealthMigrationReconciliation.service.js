const Investment = require('../models/Investment');
const InvestmentMigrationAudit = require('../models/InvestmentMigrationAudit');
const previewService = require('./wealthMigrationPreview.service');
const ledgerMapper = require('../utils/migrationLedgerMapper');
const migrationIdentity = require('../utils/migrationIdentity');
const migrationSafety = require('../utils/migrationSafety');

const FINANCIAL_KEY_SET = new Set([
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

const SEMANTIC_KEY_SET = new Set(['category', 'scheme', 'fd', 'rd', 'gold', 'postOffice']);

function buildCurrentSourceSnapshot(investment) {
  if (!investment || typeof investment !== 'object') return {};

  return ledgerMapper.buildCanonicalMigrationSourceSnapshot(investment);
}

function classifyFieldDifference(field, persistedValue, currentValue) {
  if (!field) return 'UNKNOWN';

  if (field === 'category' || field === 'scheme' || field === 'fd' || field === 'rd' || field === 'gold' || field === 'postOffice') {
    return 'CATEGORY_OR_SEMANTIC_CHANGE';
  }

  if (field === 'familyId' || field === 'status' || field === 'isDeleted' || field === 'kind' || field === 'platform' || field === 'frequency' || field === 'notes') {
    return 'LIFECYCLE_CHANGE';
  }

  if (FINANCIAL_KEY_SET.has(field)) {
    return 'FINANCIAL_VALUE_CHANGE';
  }

  if (field === 'interestRate' || field === 'startDate' || field === 'maturityDate' || field === 'investmentDate') {
    return 'CALCULATION_INPUT_CHANGE';
  }

  return 'NON_FINANCIAL_METADATA_CHANGE';
}

function compareSnapshots(oldSnapshot = {}, newSnapshot = {}) {
  const allKeys = Array.from(new Set([...Object.keys(oldSnapshot), ...Object.keys(newSnapshot)])).sort();
  return allKeys
    .filter((key) => JSON.stringify(oldSnapshot[key]) !== JSON.stringify(newSnapshot[key]))
    .map((key) => ({
      field: key,
      persistedValue: oldSnapshot[key],
      currentValue: newSnapshot[key],
      classification: classifyFieldDifference(key, oldSnapshot[key], newSnapshot[key]),
      type: Object.prototype.toString.call(oldSnapshot[key])
    }));
}

async function generateFreshPreviewForInvestment({ investment, investmentId, familyId, asOfDate = new Date() } = {}) {
  const sourceInvestment = investment || (investmentId ? await Investment.findById(investmentId).lean() : null);
  if (!sourceInvestment) {
    throw new Error('Investment is required to generate a fresh preview');
  }

  const currentSourceSnapshot = buildCurrentSourceSnapshot(sourceInvestment);
  const currentSourceHash = migrationSafety.createStableHash(currentSourceSnapshot);
  const preview = await previewService.generateInvestmentPreview(sourceInvestment, { asOfDate });
  const freshLedgerEntry = ledgerMapper.buildMigrationLedgerEntry(preview);
  const migrationKey = migrationSafety.getMigrationKey(
    sourceInvestment._id || investmentId,
    migrationIdentity.getMigrationName(),
    migrationIdentity.getMigrationVersion()
  );

  return {
    investmentId: String(sourceInvestment._id || investmentId),
    familyId: familyId || sourceInvestment.familyId ? String(familyId || sourceInvestment.familyId) : null,
    currentSourceSnapshot,
    currentSourceHash,
    preview,
    freshLedgerEntry,
    classification: preview && preview.classification ? preview.classification : 'UNKNOWN',
    migrationKey,
    migrationName: migrationIdentity.getMigrationName(),
    migrationVersion: migrationIdentity.getMigrationVersion(),
    migrationId: migrationIdentity.getMigrationId()
  };
}

async function reconcileFreshPreviewAgainstLedger({ investment, investmentId, familyId, ledger, asOfDate = new Date() } = {}) {
  const sourceInvestment = investment || (investmentId ? await Investment.findById(investmentId).lean() : null);
  if (!sourceInvestment) {
    throw new Error('Investment is required to reconcile a fresh preview');
  }

  const persistedLedger = ledger || await InvestmentMigrationAudit.findOne({
    investmentId: sourceInvestment._id || investmentId,
    migrationName: migrationIdentity.getMigrationName(),
    migrationVersion: migrationIdentity.getMigrationVersion()
  }).lean();

  if (!persistedLedger) {
    return {
      investmentId: String(sourceInvestment._id || investmentId),
      familyId: familyId || (sourceInvestment.familyId ? String(sourceInvestment.familyId) : null),
      oldLedger: null,
      freshPreview: null,
      stale: true,
      recommendation: 'FRESH_PREVIEW_REQUIRES_REVIEW',
      message: 'No persisted ledger exists for the current migration identity.'
    };
  }

  const freshPreview = await generateFreshPreviewForInvestment({
    investment: sourceInvestment,
    familyId: familyId || (sourceInvestment.familyId ? String(sourceInvestment.familyId) : null),
    asOfDate
  });

  const beforeDiffs = compareSnapshots(persistedLedger.beforeValues || {}, freshPreview.freshLedgerEntry.beforeValues || {});
  const afterDiffs = compareSnapshots(persistedLedger.afterValues || {}, freshPreview.freshLedgerEntry.afterValues || {});
  const oldBeforeHash = persistedLedger.beforeHash || null;
  const freshBeforeHash = freshPreview.freshLedgerEntry.beforeHash || null;
  const oldAfterHash = persistedLedger.afterHash || null;
  const freshAfterHash = freshPreview.freshLedgerEntry.afterHash || null;

  const beforeHashMismatch = oldBeforeHash !== freshBeforeHash;
  const afterHashMismatch = oldAfterHash !== freshAfterHash;
  const hasMaterialFinancialDifference = beforeDiffs.some((diff) => (
    FINANCIAL_KEY_SET.has(diff.field) ||
    (diff.field === 'fd' && diff.persistedValue && diff.currentValue && JSON.stringify(diff.persistedValue) !== JSON.stringify(diff.currentValue)) ||
    (diff.field === 'rd' && diff.persistedValue && diff.currentValue && JSON.stringify(diff.persistedValue) !== JSON.stringify(diff.currentValue))
  ));

  const recommendation = beforeHashMismatch || afterHashMismatch || hasMaterialFinancialDifference
    ? 'FRESH_PREVIEW_REQUIRES_REVIEW'
    : 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW';

  return {
    investmentId: String(sourceInvestment._id || investmentId),
    familyId: familyId || (sourceInvestment.familyId ? String(sourceInvestment.familyId) : null),
    oldStatus: persistedLedger.status,
    oldApprovalMetadata: {
      approvedAt: persistedLedger.approvedAt,
      approvedBy: persistedLedger.approvedBy,
      approvalNote: persistedLedger.approvalNote
    },
    oldBeforeHash,
    freshBeforeHash,
    beforeHashMatches: !beforeHashMismatch,
    oldAfterHash,
    freshAfterHash,
    afterHashMatches: !afterHashMismatch,
    beforeDiffs,
    afterDiffs,
    freshPreview,
    staleApproval: Boolean(beforeHashMismatch || afterHashMismatch || hasMaterialFinancialDifference),
    hasMaterialFinancialDifference,
    recommendation,
    migrationIdentity: {
      migrationName: migrationIdentity.getMigrationName(),
      migrationVersion: migrationIdentity.getMigrationVersion(),
      migrationId: migrationIdentity.getMigrationId(),
      migrationKey: migrationSafety.getMigrationKey(
        sourceInvestment._id || investmentId,
        migrationIdentity.getMigrationName(),
        migrationIdentity.getMigrationVersion()
      )
    }
  };
}

async function reconcileFreshPreviewForFamily({ familyId, investmentIds = [], asOfDate = new Date() } = {}) {
  const ids = investmentIds.length ? investmentIds : await Investment.find({ familyId: new (require('mongoose').Types.ObjectId)(familyId), isDeleted: false }).distinct('_id');
  const familyDocs = await Investment.find({
    _id: { $in: ids.map((id) => new (require('mongoose').Types.ObjectId)(id)) },
    isDeleted: false
  }).lean();

  const results = [];
  for (const investment of familyDocs) {
    const ledger = await InvestmentMigrationAudit.findOne({
      investmentId: investment._id,
      familyId: investment.familyId,
      migrationName: migrationIdentity.getMigrationName(),
      migrationVersion: migrationIdentity.getMigrationVersion()
    }).lean();
    results.push(await reconcileFreshPreviewAgainstLedger({ investment, ledger, asOfDate }));
  }

  return {
    familyId,
    results,
    status: results.every((result) => result.recommendation === 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW')
      ? 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW'
      : 'FRESH_PREVIEW_REQUIRES_REVIEW'
  };
}

module.exports = {
  buildCurrentSourceSnapshot,
  compareSnapshots,
  classifyFieldDifference,
  generateFreshPreviewForInvestment,
  reconcileFreshPreviewAgainstLedger,
  reconcileFreshPreviewForFamily
};
