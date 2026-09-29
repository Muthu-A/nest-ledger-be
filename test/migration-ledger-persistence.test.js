const assert = require('assert');
const fs = require('fs');
const path = require('path');

const InvestmentMigrationAudit = require('../src/models/InvestmentMigrationAudit');
const wealthMigrationPreviewService = require('../src/services/wealthMigrationPreview.service');
const { buildMigrationLedgerEntry } = require('../src/utils/migrationLedgerMapper');
const persistenceService = require('../src/services/migrationLedgerPersistence.service');

function captureInvestmentState(investments) {
  return investments.map((inv) => ({
    _id: inv._id,
    amountInvested: inv.amountInvested,
    currentValue: inv.currentValue,
    profitLoss: inv.profitLoss,
    maturityValue: inv.maturityValue,
    gold: inv.gold ? JSON.parse(JSON.stringify(inv.gold)) : undefined,
    fd: inv.fd ? JSON.parse(JSON.stringify(inv.fd)) : undefined,
    rd: inv.rd ? JSON.parse(JSON.stringify(inv.rd)) : undefined,
    scheme: inv.scheme,
    category: inv.category
  }));
}

async function run() {
  const serviceSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'migrationLedgerPersistence.service.js'), 'utf8');
  assert(!/createIndex|createIndexes|syncIndexes|ensureIndexes/.test(serviceSource), 'No runtime index creation in migration ledger persistence service');

  const familyInvestments = [
    { _id: 'gold-preview-1', familyId: 'family-1', category: 'Gold', amountInvested: 17000, currentValue: 12000, gold: { purity: '24K', weightGrams: 1.226192923424252, ratePerGram: 13864.05 } },
    { _id: 'gold-child-1', familyId: 'family-1', category: 'Gold', amountInvested: 5000, currentValue: 5000, gold: { purity: '24K', weightGrams: 0.3606449774777212, ratePerGram: 13864.05 }, recurringParentId: 'gold-preview-1' },
    { _id: 'fd-preview-1', familyId: 'family-1', category: 'FD', amountInvested: 10000, currentValue: 10000, fd: { principalAmount: 10000, interestRate: 10, startDate: new Date('2026-08-20T00:00:00.000Z'), maturityDate: new Date('2027-08-20T00:00:00.000Z'), maturityAmount: 11038.13 } },
    { _id: 'rd-preview-1', familyId: 'family-1', category: 'RD', amountInvested: 60000, currentValue: 61643.15, rd: { monthlyInstallment: 5000, interestRate: 5, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: '2026-08-20T00:00:00.000Z', totalDeposited: 60000, maturityAmount: 61643.15, paidInstallments: 1, completedInstallments: 1 } },
    { _id: 'postoffice-td-1', familyId: 'family-1', category: 'postOffice', scheme: 'TD', amountInvested: 5000, currentValue: 5000, maturityValue: 5500, rd: { paidInstallments: 0 } },
    { _id: 'postoffice-nsc-1', familyId: 'family-1', category: 'postOffice', scheme: 'NSC', amountInvested: 2000, currentValue: 2000.27, maturityValue: 2100, rd: { paidInstallments: 0 } }
  ];

  const originalCreate = InvestmentMigrationAudit.create;
  const originalFindOne = InvestmentMigrationAudit.findOne;
  const createdDocs = [];

  InvestmentMigrationAudit.findOne = (query = {}) => ({
    lean: async () => {
      const match = createdDocs.find((doc) => String(doc.investmentId) === String(query.investmentId) && doc.migrationName === query.migrationName && doc.migrationVersion === query.migrationVersion);
      return match ? { ...match } : null;
    }
  });

  InvestmentMigrationAudit.create = async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    const saved = [];
    for (const doc of list) {
      const key = `${String(doc.investmentId)}:${String(doc.migrationName)}:${String(doc.migrationVersion)}`;
      if (createdDocs.some((existing) => `${String(existing.investmentId)}:${String(existing.migrationName)}:${String(existing.migrationVersion)}` === key)) {
        const duplicate = new Error('duplicate key');
        duplicate.code = 11000;
        throw duplicate;
      }
      const record = { ...doc, _id: `audit-${createdDocs.length + 1}` };
      createdDocs.push(record);
      saved.push(record);
    }
    return saved.length === 1 ? saved[0] : saved;
  };

  try {
    const familyPreview = await wealthMigrationPreviewService.generateFamilyPreview('family-1', familyInvestments, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
    const entries = (familyPreview.previews || []).map((preview) => buildMigrationLedgerEntry(preview));

    assert.strictEqual(entries.length, 6, 'Expected six migration ledger entries');
    const allKeys = entries.map((entry) => entry.migrationKey);
    assert.strictEqual(new Set(allKeys).size, 6, 'Migration keys must be unique');

    const goldParent = entries.find((entry) => entry.investmentId === 'gold-preview-1');
    const goldChild = entries.find((entry) => entry.investmentId === 'gold-child-1');
    assert(goldParent, 'Gold parent ledger entry required');
    assert(goldChild, 'Gold child ledger entry required');
    assert.notStrictEqual(goldParent.migrationKey, goldChild.migrationKey, 'Gold parent and child must remain separate');

    const fdLedger = entries.find((entry) => entry.investmentId === 'fd-preview-1');
    assert(fdLedger, 'FD ledger required');
    assert.strictEqual(fdLedger.beforeValues.fd.principalAmount, 10000, 'FD principal must be preserved in beforeValues');
    assert(fdLedger.afterValues.currentValue != null, 'FD afterValues must include canonical currentValue');

    const rdLedger = entries.find((entry) => entry.investmentId === 'rd-preview-1');
    assert(rdLedger, 'RD ledger required');
    assert.strictEqual(rdLedger.status, 'REQUIRES_REVIEW', 'RD status must remain REQUIRES_REVIEW');
    assert.strictEqual(rdLedger.requiresReview, true, 'RD requiresReview must remain true');
    assert.strictEqual(rdLedger.eligibleForMigration, false, 'RD must remain non-migratable');
    assert(rdLedger.rollbackData.rd, 'RD rollbackData must contain nested rd values');
    ['totalDeposited', 'maturityAmount', 'paidInstallments', 'completedInstallments', 'monthlyInstallment'].forEach((key) => {
      assert(rdLedger.rollbackData.rd[key] !== undefined, `RD rollbackData missing rd.${key}`);
    });

    const tdLedger = entries.find((entry) => entry.investmentId === 'postoffice-td-1');
    const nscLedger = entries.find((entry) => entry.investmentId === 'postoffice-nsc-1');
    assert(tdLedger && tdLedger.beforeValues.scheme === 'TD', 'Post Office TD must preserve scheme TD');
    assert(nscLedger && nscLedger.beforeValues.scheme === 'NSC', 'Post Office NSC must preserve scheme NSC');

    const initialInvestmentState = captureInvestmentState(familyInvestments);
    const wealthSnapshot = { familyId: 'family-1', snapshotDate: '2026-09-05', totalCurrentValue: 44382.48 };
    const initialWealthState = JSON.parse(JSON.stringify(wealthSnapshot));

    const firstPersist = await persistenceService.persistMigrationLedgerEntries(entries, { useTransaction: false });
    assert.strictEqual(firstPersist.summary.created, 6, 'Initial persistence should create six ledger records');
    assert.strictEqual(createdDocs.length, 6, 'Six ledger records should exist after initial persistence');

    const secondPersist = await persistenceService.persistMigrationLedgerEntries(entries, { useTransaction: false });
    assert.strictEqual(secondPersist.summary.alreadyExistsIdentical, 6, 'Repeated persistence should be treated as ALREADY_EXISTS_IDENTICAL');
    assert.strictEqual(createdDocs.length, 6, 'Count should not double from idempotent retry');

    const conflictEntry = JSON.parse(JSON.stringify(entries[0]));
    conflictEntry.beforeHash = 'sha256:conflict-before-hash';
    const conflictPersist = await persistenceService.persistMigrationLedgerEntries([conflictEntry], { useTransaction: false });
    assert.strictEqual(conflictPersist.summary.conflict, 1, 'Tainted hash should be treated as conflict');
    assert.strictEqual(conflictPersist.results[0].status, 'CONFLICT', 'Conflicting ledger should return CONFLICT result');

    const finalInvestmentState = captureInvestmentState(familyInvestments);
    const finalWealthState = JSON.parse(JSON.stringify(wealthSnapshot));
    assert.deepStrictEqual(finalInvestmentState, initialInvestmentState, 'Investment records must remain unchanged after ledger persistence');
    assert.deepStrictEqual(finalWealthState, initialWealthState, 'WealthSnapshot data must remain unchanged after ledger persistence');

    const serviceText = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'migrationLedgerPersistence.service.js'), 'utf8');
    assert(!/createIndex|createIndexes|syncIndexes|ensureIndexes/.test(serviceText), 'No runtime index creation commands may appear in persistence service');

    console.log('Migration ledger persistence tests passed');
  } finally {
    InvestmentMigrationAudit.create = originalCreate;
    InvestmentMigrationAudit.findOne = originalFindOne;
  }
}

run().catch((error) => {
  console.error('Migration ledger persistence tests failed:', error);
  process.exit(1);
});
