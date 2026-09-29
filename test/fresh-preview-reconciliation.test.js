const assert = require('assert');
const wealthMigrationPreviewService = require('../src/services/wealthMigrationPreview.service');
const reconciliationService = require('../src/services/wealthMigrationReconciliation.service');
const ledgerMapper = require('../src/utils/migrationLedgerMapper');
const migrationSafety = require('../src/utils/migrationSafety');

function makeFdInvestment() {
  return {
    _id: '6a8726f478866002fe8f8dc5',
    familyId: '6a31a3baad464c94bb12e278',
    category: 'FD',
    amountInvested: 10000,
    currentValue: 11038.13,
    fd: {
      principalAmount: 10000,
      interestRate: 10,
      tenureValue: 12,
      tenureUnit: 'months',
      tenureMonths: 12,
      compoundingFrequency: 'quarterly',
      bankName: 'ICICI Bank',
      accountNumber: '1234567890',
      autoRenewal: false,
      startDate: new Date('2026-08-20T00:00:00.000Z'),
      maturityDate: new Date('2027-08-20T00:00:00.000Z'),
      totalInterest: 1038.13,
      maturityAmount: 11038.13,
      calculationVersion: 'v1'
    },
    status: 'ACTIVE',
    isDeleted: false,
    gold: { actualWeightGrams: null, currency: 'INR', isEstimatedWeight: false },
    scheme: null,
    rd: null,
    recurringParentId: null
  };
}

function makePostOfficeTdInvestment() {
  return {
    _id: '6a89ebd80947bdc5e17ae35e',
    familyId: '6a31a3baad464c94bb12e278',
    category: 'postOffice',
    amountInvested: 5000,
    currentValue: 5000,
    maturityValue: 5500,
    scheme: 'TD',
    status: 'ACTIVE',
    isDeleted: false,
    gold: { actualWeightGrams: null, currency: 'INR', isEstimatedWeight: false },
    rd: { paidInstallments: 0 },
    fd: null,
    recurringParentId: null,
    investmentDate: new Date('2026-08-23T00:00:00.000Z'),
    maturityDate: new Date('2027-08-23T00:00:00.000Z'),
    interestRate: 10,
    notes: 'Post Office investment'
  };
}

async function run() {
  const fdInvestment = makeFdInvestment();
  const fdPreview = await wealthMigrationPreviewService.generateInvestmentPreview(fdInvestment, { asOfDate: new Date() });
  const fdLedger = ledgerMapper.buildMigrationLedgerEntry(fdPreview);
  const fdReconcile = await reconciliationService.reconcileFreshPreviewAgainstLedger({
    investment: fdInvestment,
    ledger: {
      ...fdLedger,
      status: 'APPROVED',
      approvedAt: new Date('2026-09-05T20:43:48.134Z'),
      approvedBy: '6a31a3a9ad464c94bb12e277',
      approvalNote: 'Step 2Q explicit approval after real-family eligibility audit; principal preserved and canonical accrued value validated.'
    }
  });

  assert.strictEqual(fdReconcile.beforeHashMatches, true, 'FD fresh preview should match the persisted beforeHash for the current source shape');
  assert.strictEqual(fdReconcile.afterHashMatches, true, 'FD fresh preview should match the persisted afterHash');
  assert.strictEqual(fdReconcile.recommendation, 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW', 'FD current preview should remain review-ready, not stale');
  assert.strictEqual(fdReconcile.hasMaterialFinancialDifference, false, 'FD richer source metadata must not be treated as financial drift');
  assert.notStrictEqual(fdLedger.beforeValues.fd.principalAmount, fdLedger.afterValues.currentValue, 'FD principal must stay distinct from the canonical current value');

  const tdInvestment = makePostOfficeTdInvestment();
  const tdPreview = await wealthMigrationPreviewService.generateInvestmentPreview(tdInvestment, { asOfDate: new Date() });
  const tdLedger = ledgerMapper.buildMigrationLedgerEntry(tdPreview);
  const tdReconcile = await reconciliationService.reconcileFreshPreviewAgainstLedger({
    investment: tdInvestment,
    ledger: {
      ...tdLedger,
      status: 'APPROVED',
      approvedAt: new Date('2026-09-05T20:45:42.683Z'),
      approvedBy: '6a31a3a9ad464c94bb12e277',
      approvalNote: 'Step 2Q explicit approval after real-family eligibility audit; TD semantics validated and category routing confirmed.'
    }
  });

  assert.strictEqual(tdReconcile.beforeHashMatches, true, 'Post Office TD fresh preview should match the persisted beforeHash');
  assert.strictEqual(tdReconcile.afterHashMatches, true, 'Post Office TD fresh preview should match the persisted afterHash');
  assert.strictEqual(tdReconcile.recommendation, 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW', 'TD should remain review-ready when category-first routing is preserved');
  assert.strictEqual(tdPreview.category, 'TD', 'Post Office TD should retain a TD category in the current preview');
  assert.notStrictEqual(tdPreview.category, 'RD', 'Post Office TD must not be routed to RD because of a nested rd stub');
  assert.strictEqual(tdLedger.beforeValues.amountInvested, 5000, 'Post Office TD amountInvested should remain 5000');
  assert.strictEqual(tdLedger.beforeValues.currentValue, 5000, 'Post Office TD currentValue should remain 5000');

  const goldParent = {
    _id: '6a860a6f6aade801deb273b0',
    familyId: '6a31a3baad464c94bb12e278',
    category: 'Gold',
    amountInvested: 17000,
    currentValue: 12000,
    gold: { purity: '24K' },
    recurringParentId: null
  };
  const goldChild = {
    _id: '6a860a7d6aade801deb273b1',
    familyId: '6a31a3baad464c94bb12e278',
    category: 'Gold',
    amountInvested: 5000,
    currentValue: 4850.08,
    gold: { purity: '24K' },
    recurringParentId: '6a860a6f6aade801deb273b0'
  };
  const goldParentPreview = await wealthMigrationPreviewService.generateInvestmentPreview(goldParent, { asOfDate: new Date() });
  const goldChildPreview = await wealthMigrationPreviewService.generateInvestmentPreview(goldChild, { asOfDate: new Date() });
  assert.notStrictEqual(goldParentPreview.investmentId, goldChildPreview.investmentId, 'Gold parent and Gold child must remain separate identities');
  assert.notStrictEqual(ledgerMapper.buildMigrationLedgerEntry(goldParentPreview).migrationKey, ledgerMapper.buildMigrationLedgerEntry(goldChildPreview).migrationKey, 'Gold parent/child migration keys must not be merged');

  const rdInvestment = {
    _id: '6a87547252695ebdd29dbaf9',
    familyId: '6a31a3baad464c94bb12e278',
    category: 'RD',
    amountInvested: 60000,
    currentValue: 61643.15,
    rd: { monthlyInstallment: 5000, totalDeposited: 60000, maturityAmount: 61643.15, paidInstallments: 1, completedInstallments: 1 },
    maturityValue: 61643.15,
    status: 'ACTIVE'
  };
  const rdPreview = await wealthMigrationPreviewService.generateInvestmentPreview(rdInvestment, { asOfDate: new Date() });
  assert.strictEqual(rdPreview.requiresReview, true, 'RD preview must remain review-gated');
  assert.strictEqual(ledgerMapper.buildMigrationLedgerEntry(rdPreview).eligibleForMigration, false, 'RD preview must remain not eligible for migration');

  const identityHash = migrationSafety.createStableHash({ amountInvested: 10000, currentValue: 11038.13, fd: { principalAmount: 10000, maturityAmount: 11038.13 } });
  const stableHash = migrationSafety.createStableHash({ amountInvested: 10000, currentValue: 11038.13, fd: { principalAmount: 10000, maturityAmount: 11038.13 } });
  assert.strictEqual(identityHash, stableHash, 'Hash generation must remain deterministic');

  const snapshot = reconciliationService.buildCurrentSourceSnapshot(fdInvestment);
  const recomputedHash = migrationSafety.createStableHash(snapshot);
  assert.strictEqual(recomputedHash, fdLedger.beforeHash, 'Fresh snapshot hash must match the deterministic migration hash used by the preview');

  function deepClonePreservingDates(value) {
    if (value instanceof Date) {
      return new Date(value.getTime());
    }
    if (Array.isArray(value)) {
      return value.map((item) => deepClonePreservingDates(item));
    }
    if (value && typeof value === 'object') {
      const clone = {};
      for (const [key, item] of Object.entries(value)) {
        clone[key] = deepClonePreservingDates(item);
      }
      return clone;
    }
    return value;
  }

  const originalFd = deepClonePreservingDates(fdInvestment);
  const originalTd = deepClonePreservingDates(tdInvestment);
  await reconciliationService.reconcileFreshPreviewAgainstLedger({ investment: fdInvestment, ledger: fdLedger });
  await reconciliationService.reconcileFreshPreviewAgainstLedger({ investment: tdInvestment, ledger: tdLedger });
  assert.deepStrictEqual(fdInvestment, originalFd, 'Reconciliation must not mutate the Investment document');
  assert.deepStrictEqual(tdInvestment, originalTd, 'TD reconciliation must not mutate the Investment document');

  console.log('Fresh preview reconciliation tests passed');
}

run().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
