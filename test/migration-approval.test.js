const assert = require('assert');
const migrationApprovalService = require('../src/services/migrationApproval.service');
const InvestmentMigrationAudit = require('../src/models/InvestmentMigrationAudit');
const { createStableHash } = require('../src/utils/migrationSafety');

function buildLedger(overrides = {}) {
  const base = {
    _id: 'ledger-1',
    investmentId: 'gold-parent-1',
    familyId: 'family-1',
    migrationName: 'WEALTH_CANONICAL_VALUATION',
    migrationVersion: 'V1',
    migrationId: 'WEALTH_CANONICAL_VALUATION_V1',
    status: 'REQUIRES_REVIEW',
    classification: 'MINOR_DIFFERENCES_REQUIRE_REVIEW',
    requiresReview: true,
    eligibleForMigration: true,
    beforeValues: {
      amountInvested: 17000,
      currentValue: 12000,
      profitLoss: -5000,
      gold: { purity: '24K' }
    },
    afterValues: {
      amountInvested: 17000,
      currentValue: 16490.26,
      gainLoss: -509.74
    },
    beforeHash: createStableHash({
      amountInvested: 17000,
      currentValue: 12000,
      profitLoss: -5000,
      gold: { purity: '24K' }
    }),
    afterHash: createStableHash({
      amountInvested: 17000,
      currentValue: 16490.26,
      gainLoss: -509.74
    }),
    rollbackData: {
      currentValue: 12000,
      amountInvested: 17000
    },
    changes: [{ field: 'currentValue', legacyValue: 12000, canonicalValue: 16490.26, action: 'UPDATE', reason: 'LEGACY_STORED_VALUE_VS_LIVE_MARKET_VALUE' }],
    approvalNote: null,
    approvedAt: null,
    approvedBy: null
  };
  return { ...base, ...overrides };
}

async function run() {
  const originalFindOne = InvestmentMigrationAudit.findOne;
  const originalFindOneAndUpdate = InvestmentMigrationAudit.findOneAndUpdate;

  try {
    let storedLedger = buildLedger();

    InvestmentMigrationAudit.findOne = async (query) => {
      if (!query) return null;
      if (String(query.investmentId) === String(storedLedger.investmentId)
        && query.migrationName === storedLedger.migrationName
        && query.migrationVersion === storedLedger.migrationVersion) {
        return { ...storedLedger, lean: () => ({ ...storedLedger }) };
      }
      return null;
    };

    InvestmentMigrationAudit.findOneAndUpdate = async (filter, update, options) => {
      if (String(filter._id) !== String(storedLedger._id) || filter.status !== storedLedger.status) {
        return null;
      }
      storedLedger = { ...storedLedger, ...update.$set, status: update.$set.status };
      return { ...storedLedger };
    };

    const success = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'gold-parent-1',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-1',
      approvalNote: 'Live gold market variance approved after explicit review',
      sourceInvestment: {
        amountInvested: 17000,
        currentValue: 12000,
        profitLoss: -5000,
        maturityValue: null,
        gold: { purity: '24K' },
        fd: null,
        rd: null,
        category: 'Gold',
        scheme: null,
        status: 'ACTIVE',
        recurringParentId: null
      }
    });

    assert.strictEqual(success.status, 'APPROVED', 'Successful approval should return APPROVED');
    assert.strictEqual(success.ledger.status, 'APPROVED', 'Approved ledger status should be APPROVED');
    assert.strictEqual(success.ledger.approvedBy, 'approver-1', 'Approver identity should be captured');
    assert.strictEqual(success.ledger.approvalNote, 'Live gold market variance approved after explicit review', 'Approval note should be preserved');
    assert.strictEqual(success.ledger.beforeHash, createStableHash({
      amountInvested: 17000,
      currentValue: 12000,
      profitLoss: -5000,
      gold: { purity: '24K' }
    }), 'Approval must not change beforeHash');
    assert.strictEqual(success.ledger.afterHash, createStableHash({
      amountInvested: 17000,
      currentValue: 16490.26,
      gainLoss: -509.74
    }), 'Approval must not change afterHash');

    const autoSafe = buildLedger({
      _id: 'ledger-safe-1',
      investmentId: 'fd-safe-1',
      status: 'PREVIEWED',
      classification: 'SAFE_TO_MIGRATE',
      requiresReview: false,
      eligibleForMigration: true,
      beforeValues: { amountInvested: 10000, currentValue: 10000, fd: { principalAmount: 10000 } },
      afterValues: { amountInvested: 10000, currentValue: 11038.13 },
      rollbackData: { amountInvested: 10000, currentValue: 10000, fd: { principalAmount: 10000 } },
      beforeHash: createStableHash({ amountInvested: 10000, currentValue: 10000, fd: { principalAmount: 10000 } }),
      afterHash: createStableHash({ amountInvested: 10000, currentValue: 11038.13 })
    });
    storedLedger = autoSafe;
    const safeApproval = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'fd-safe-1',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-2',
      approvalNote: 'Explicit approval for safe ledger',
      sourceInvestment: {
        amountInvested: 10000,
        currentValue: 10000,
        profitLoss: 0,
        maturityValue: 11038.13,
        gold: null,
        fd: { principalAmount: 10000 },
        rd: null,
        category: 'FD',
        scheme: null,
        status: 'ACTIVE',
        recurringParentId: null
      }
    });
    assert.strictEqual(safeApproval.status, 'APPROVED', 'Safe ledger must require explicit approval and then be approved');

    const rdLedger = buildLedger({
      _id: 'rd-ledger-1',
      investmentId: 'rd-1',
      status: 'REQUIRES_REVIEW',
      classification: 'MINOR_DIFFERENCES_REQUIRE_REVIEW',
      requiresReview: true,
      eligibleForMigration: false,
      beforeValues: {
        amountInvested: 60000,
        currentValue: 61643.15,
        rd: { totalDeposited: 60000, maturityAmount: 61643.15, paidInstallments: 1, completedInstallments: 1, monthlyInstallment: 5000 }
      },
      afterValues: { amountInvested: 5000, currentValue: 5000, maturityValue: 61643.15 },
      rollbackData: { amountInvested: 60000, currentValue: 61643.15, rd: { totalDeposited: 60000, maturityAmount: 61643.15, paidInstallments: 1, completedInstallments: 1, monthlyInstallment: 5000 } }
    });
    storedLedger = rdLedger;
    const rdApproval = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'rd-1',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-rd',
      approvalNote: 'RD approval rejected by hard gate',
      sourceInvestment: {
        amountInvested: 60000,
        currentValue: 61643.15,
        profitLoss: 1643.15,
        maturityValue: 61643.15,
        gold: null,
        fd: null,
        rd: { totalDeposited: 60000, maturityAmount: 61643.15, paidInstallments: 1, completedInstallments: 1, monthlyInstallment: 5000 },
        category: 'RD',
        scheme: null,
        status: 'ACTIVE',
        recurringParentId: null
      }
    });
    assert.strictEqual(rdApproval.status, 'RD_SEMANTICS_REVIEW_REQUIRED', 'RD ledger must not become eligible via approval');
    assert.strictEqual(rdApproval.ledger.eligibleForMigration, false, 'RD eligibleForMigration must remain false');

    const postOfficeLedger = buildLedger({
      _id: 'post-office-td-ledger-1',
      investmentId: 'post-office-td-1',
      status: 'PREVIEWED',
      classification: 'SAFE_TO_MIGRATE',
      requiresReview: false,
      eligibleForMigration: true,
      beforeValues: {
        amountInvested: 5000,
        currentValue: 5000,
        profitLoss: null,
        rd: { monthlyInstallment: null, totalDeposited: null, maturityAmount: null, paidInstallments: 0, completedInstallments: null },
        maturityValue: 5500,
        scheme: 'TD',
        category: 'postOffice'
      },
      afterValues: { amountInvested: 5000, currentValue: 5000, gainLoss: 0, maturityValue: 5500, category: 'TD', scheme: 'TD' },
      rollbackData: {
        amountInvested: 5000,
        currentValue: 5000,
        profitLoss: null,
        rd: { monthlyInstallment: null, totalDeposited: null, maturityAmount: null, paidInstallments: 0, completedInstallments: null },
        maturityValue: 5500,
        scheme: 'TD',
        category: 'postOffice'
      },
      beforeHash: createStableHash({ amountInvested: 5000, currentValue: 5000, profitLoss: null, rd: { monthlyInstallment: null, totalDeposited: null, maturityAmount: null, paidInstallments: 0, completedInstallments: null }, maturityValue: 5500, scheme: 'TD', category: 'postOffice' }),
      afterHash: createStableHash({ amountInvested: 5000, currentValue: 5000, gainLoss: 0, maturityValue: 5500, category: 'TD', scheme: 'TD' })
    });
    storedLedger = postOfficeLedger;
    assert.strictEqual(migrationApprovalService.isRDLedger(postOfficeLedger), false, 'Post Office TD should not match the RD hard gate when only a stubbed rd object exists');
    const postOfficeApproval = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'post-office-td-1',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-po-td',
      approvalNote: 'Post Office TD approval should remain valid because category routing is TD, not RD',
      sourceInvestment: {
        amountInvested: 5000,
        currentValue: 5000,
        profitLoss: null,
        gold: null,
        fd: null,
        rd: { monthlyInstallment: null, totalDeposited: null, maturityAmount: null, paidInstallments: 0, completedInstallments: null },
        category: 'postOffice',
        scheme: 'TD',
        status: 'ACTIVE',
        recurringParentId: null,
        maturityValue: 5500
      }
    });
    assert.strictEqual(postOfficeApproval.status, 'APPROVED', 'Post Office TD should be approved when it is not actually an RD record');

    const staleLedger = buildLedger({
      _id: 'ledger-stale-1',
      investmentId: 'stale-candidate',
      status: 'REQUIRES_REVIEW',
      eligibleForMigration: true,
      beforeHash: createStableHash({ amountInvested: 1000, currentValue: 900 }),
      beforeValues: { amountInvested: 1000, currentValue: 900 }
    });
    storedLedger = staleLedger;
    const staleApproval = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'stale-candidate',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-3',
      approvalNote: 'Should fail because source changed',
      sourceInvestment: {
        amountInvested: 1000,
        currentValue: 950,
        profitLoss: -50,
        gold: null,
        fd: null,
        rd: null,
        category: 'GOLD',
        scheme: null,
        status: 'ACTIVE',
        recurringParentId: null
      }
    });
    assert.strictEqual(staleApproval.status, 'STALE_SOURCE_DATA', 'Stale source data must block approval');

    const conflictLedger = buildLedger({
      _id: 'ledger-conflict-1',
      investmentId: 'conflict-1',
      status: 'PREVIEWED',
      eligibleForMigration: true,
      beforeHash: createStableHash({ amountInvested: 1000, currentValue: 900 }),
      beforeValues: { amountInvested: 1000, currentValue: 900 }
    });
    storedLedger = conflictLedger;
    InvestmentMigrationAudit.findOneAndUpdate = async () => null;
    const conflictApproval = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'conflict-1',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-4',
      approvalNote: 'Should fail due to stale/competing status',
      sourceInvestment: {
        amountInvested: 1000,
        currentValue: 900,
        profitLoss: -100,
        gold: null,
        fd: null,
        rd: null,
        category: 'GOLD',
        scheme: null,
        status: 'ACTIVE',
        recurringParentId: null
      },
      expectedStatus: 'PREVIEWED'
    });
    assert.strictEqual(conflictApproval.status, 'APPROVAL_CONFLICT', 'Concurrency conflict should return APPROVAL_CONFLICT');

    InvestmentMigrationAudit.findOneAndUpdate = async (filter, update) => {
      if (String(filter._id) !== String(storedLedger._id) || filter.status !== storedLedger.status) {
        return null;
      }
      storedLedger = { ...storedLedger, ...update.$set, status: update.$set.status };
      return { ...storedLedger };
    };

    const hashProtectedLedger = buildLedger({
      _id: 'ledger-hash-1',
      investmentId: 'hash-1',
      status: 'REQUIRES_REVIEW',
      eligibleForMigration: true,
      beforeHash: createStableHash({ amountInvested: 2000, currentValue: 1950 }),
      afterHash: createStableHash({ amountInvested: 2000, currentValue: 2005 }),
      beforeValues: { amountInvested: 2000, currentValue: 1950 },
      afterValues: { amountInvested: 2000, currentValue: 2005 },
      rollbackData: { currentValue: 1950, amountInvested: 2000 }
    });
    storedLedger = hashProtectedLedger;
    const hashApproval = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'hash-1',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-5',
      approvalNote: 'hash preserved',
      sourceInvestment: {
        amountInvested: 2000,
        currentValue: 1950,
        profitLoss: -50,
        gold: null,
        fd: null,
        rd: null,
        category: 'GOLD',
        scheme: null,
        status: 'ACTIVE',
        recurringParentId: null
      }
    });
    assert.strictEqual(hashApproval.ledger.beforeHash, createStableHash({ amountInvested: 2000, currentValue: 1950 }), 'beforeHash must be preserved during approval');
    assert.strictEqual(hashApproval.ledger.afterHash, createStableHash({ amountInvested: 2000, currentValue: 2005 }), 'afterHash must be preserved during approval');
    assert.deepStrictEqual(hashApproval.ledger.beforeValues, hashProtectedLedger.beforeValues, 'beforeValues must remain unchanged after approval');
    assert.deepStrictEqual(hashApproval.ledger.afterValues, hashProtectedLedger.afterValues, 'afterValues must remain unchanged after approval');

    const parentLedger = buildLedger({
      _id: 'gold-parent-approval',
      investmentId: 'gold-parent-1',
      beforeValues: { amountInvested: 17000, currentValue: 12000 },
      eligibleForMigration: true,
      status: 'REQUIRES_REVIEW'
    });
    const childLedger = buildLedger({
      _id: 'gold-child-approval',
      investmentId: 'gold-child-1',
      beforeValues: { amountInvested: 5000, currentValue: 4700 },
      eligibleForMigration: true,
      status: 'REQUIRES_REVIEW'
    });
    storedLedger = parentLedger;
    const parentApproval = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'gold-parent-1',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-6',
      approvalNote: 'parent approved',
      sourceInvestment: { amountInvested: 17000, currentValue: 12000, profitLoss: -5000, gold: { purity: '24K' }, fd: null, rd: null, category: 'Gold', scheme: null, status: 'ACTIVE', recurringParentId: null }
    });
    storedLedger = childLedger;
    const childApproval = await migrationApprovalService.approveMigrationLedgerEntry({
      investmentId: 'gold-child-1',
      migrationName: 'WEALTH_CANONICAL_VALUATION',
      migrationVersion: 'V1',
      approvedBy: 'approver-7',
      approvalNote: 'child approved',
      sourceInvestment: { amountInvested: 5000, currentValue: 4700, profitLoss: -300, gold: { purity: '24K' }, fd: null, rd: null, category: 'Gold', scheme: null, status: 'ACTIVE', recurringParentId: 'gold-parent-1' }
    });
    assert.strictEqual(parentApproval.status, 'APPROVED', 'Parent approval should succeed');
    assert.strictEqual(childApproval.status, 'APPROVED', 'Child approval should succeed independently');

    console.log('Migration approval tests passed');
  } finally {
    InvestmentMigrationAudit.findOne = originalFindOne;
    InvestmentMigrationAudit.findOneAndUpdate = originalFindOneAndUpdate;
  }
}

run().catch((error) => {
  console.error('Migration approval tests failed:', error);
  process.exit(1);
});
