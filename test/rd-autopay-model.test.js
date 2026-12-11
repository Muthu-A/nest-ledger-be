require('dotenv').config();

const assert = require('assert');
const mongoose = require('mongoose');
const Family = require('../src/models/Family');
const User = require('../src/models/User');
const Investment = require('../src/models/Investment');
const RDPayment = require('../src/models/RDPayment');
const RDAutoPayAudit = require('../src/models/RDAutoPayAudit');
const rdAutoPayAuditService = require('../src/services/rdAutoPayAudit.service');
const { verifyTestDbIsolation } = require('../src/config/testDbGuard');
const { getValidatedTestMongoUri } = require('./testMongoPreflight');

async function ensureIsolatedDb() {
  const targetUri = getValidatedTestMongoUri();
  if (!mongoose.connection.readyState) {
    await mongoose.connect(targetUri);
  }

  const isolation = await verifyTestDbIsolation({ allowEnvVar: 'ALLOW_RD_PERSIST_TEST' });
  assert.strictEqual(isolation.ok, true, `Test DB isolation failed: ${isolation.reason || 'unknown reason'}`);
  assert.strictEqual((mongoose.connection.db && mongoose.connection.db.databaseName) || mongoose.connection.name, 'nestledger_test');
}

async function resetCollections() {
  await RDAutoPayAudit.deleteMany({});
  await RDPayment.deleteMany({});
  await Investment.deleteMany({});
  await Family.deleteMany({});
  await User.deleteMany({});
}

async function makeUserFamily() {
  const owner = await User.create({
    name: 'AutoPay Owner',
    email: `autopay-owner-${Date.now()}@example.com`,
    password: 'Password123!',
    role: 'owner'
  });

  const family = await Family.create({
    name: 'AutoPay Family',
    ownerId: owner._id
  });

  await User.findByIdAndUpdate(owner._id, { familyId: family._id });

  return { owner, family };
}

async function testDefaultAutoPayOff() {
  const { owner, family } = await makeUserFamily();
  const investment = await Investment.create({
    familyId: family._id,
    userId: owner._id,
    investmentName: 'AutoPay default RD',
    category: 'RD',
    amountInvested: 0,
    currentValue: 0,
    frequency: 'Monthly',
    purchaseDate: new Date('2026-01-01T00:00:00.000Z'),
    rd: {
      monthlyInstallment: 5000,
      interestRate: 6,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      totalInstallments: 12,
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      maturityDate: new Date('2026-12-01T00:00:00.000Z')
    }
  });

  assert.strictEqual(investment.autopayEnabled, false, 'Existing RD records should default AutoPay off');
  assert.strictEqual(investment.autopayEnabledAt, null, 'AutoPay enabled date should default to null');
  assert.strictEqual(investment.autopayDisabledAt, null, 'AutoPay disabled date should default to null');
  assert.strictEqual(investment.autopayUpdatedBy, null, 'AutoPay updatedBy should default to null');
  assert.strictEqual(investment.autopayVersion, 0, 'Autopay version should default to zero');

  await Investment.findByIdAndDelete(investment._id);
  await Family.findByIdAndDelete(family._id);
  await User.findByIdAndDelete(owner._id);
}

async function testPersistentConfigurationAndToggleEvents() {
  const { owner, family } = await makeUserFamily();
  const now = new Date('2026-04-10T00:00:00.000Z');
  const investment = await Investment.create({
    familyId: family._id,
    userId: owner._id,
    investmentName: 'AutoPay toggled RD',
    category: 'RD',
    amountInvested: 0,
    currentValue: 0,
    frequency: 'Monthly',
    purchaseDate: new Date('2026-01-01T00:00:00.000Z'),
    autopayEnabled: true,
    autopayEnabledAt: now,
    autopayDisabledAt: null,
    autopayUpdatedBy: owner._id,
    autopayVersion: 3,
    rd: {
      monthlyInstallment: 5000,
      interestRate: 6,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      totalInstallments: 12,
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      maturityDate: new Date('2026-12-01T00:00:00.000Z')
    }
  });

  assert.strictEqual(investment.autopayEnabled, true);
  assert.strictEqual(investment.autopayVersion, 3);

  const enableResult = await rdAutoPayAuditService.applyAutoPayToggle({
    investment,
    userId: owner._id,
    enabled: true,
    executionDate: new Date('2026-04-11T00:00:00.000Z'),
    reason: 'USER_ENABLED',
    automationRunId: 'autopay-run-enable-1'
  });

  assert.strictEqual(enableResult.autopayVersion, 4, 'Enabling AutoPay should increment version');
  const enableAudit = await RDAutoPayAudit.findOne({ automationRunId: 'autopay-run-enable-1' }).lean();
  assert.ok(enableAudit, 'Enable audit should be written');
  assert.strictEqual(enableAudit.action, 'AUTOPAY_ENABLED', 'Enable action should be recorded');
  assert.strictEqual(enableAudit.result, 'SUCCESS', 'Enable result should be success');

  const disableResult = await rdAutoPayAuditService.applyAutoPayToggle({
    investment,
    userId: owner._id,
    enabled: false,
    executionDate: new Date('2026-04-12T00:00:00.000Z'),
    reason: 'USER_DISABLED',
    automationRunId: 'autopay-run-disable-1'
  });

  assert.strictEqual(disableResult.autopayVersion, 5, 'Disabling AutoPay should increment version');
  const disableAudit = await RDAutoPayAudit.findOne({ automationRunId: 'autopay-run-disable-1' }).lean();
  assert.ok(disableAudit, 'Disable audit should be written');
  assert.strictEqual(disableAudit.action, 'AUTOPAY_DISABLED', 'Disable action should be recorded');
  assert.strictEqual(disableAudit.result, 'SUCCESS', 'Disable result should be success');

  await Investment.findByIdAndDelete(investment._id);
  await Family.findByIdAndDelete(family._id);
  await User.findByIdAndDelete(owner._id);
}

async function testRDPaymentBehaviorIsPreservedAndSourceAutoAccepted() {
  const { owner, family } = await makeUserFamily();
  const investment = await Investment.create({
    familyId: family._id,
    userId: owner._id,
    investmentName: 'AutoPay payment RD',
    category: 'RD',
    amountInvested: 0,
    currentValue: 0,
    frequency: 'Monthly',
    purchaseDate: new Date('2026-01-01T00:00:00.000Z'),
    rd: {
      monthlyInstallment: 5000,
      interestRate: 6,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      totalInstallments: 12,
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      maturityDate: new Date('2026-12-01T00:00:00.000Z')
    }
  });

  const payment = await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 2,
    dueDate: new Date('2026-02-01T00:00:00.000Z'),
    paidDate: new Date('2026-02-03T15:30:00.000Z'),
    paidDateDateOnly: new Date('2026-02-03T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 3000,
    status: 'PARTIAL',
    source: 'AUTO',
    notes: 'autopay-record',
    createdBy: owner._id,
    automationRunId: 'run-abc-123'
  });

  assert.strictEqual(payment.source, 'AUTO', 'AutoPay source should be accepted');
  assert.strictEqual(payment.automationRunId, 'run-abc-123', 'Automation run ID should persist');
  assert.strictEqual(payment.paidDateDateOnly.toISOString(), '2026-02-03T00:00:00.000Z');

  const total = await RDPayment.countDocuments({ investmentId: investment._id });
  assert.strictEqual(total, 1, 'No historical RD payment records should be created outside the scoped test');

  await RDPayment.findByIdAndDelete(payment._id);
  await Investment.findByIdAndDelete(investment._id);
  await Family.findByIdAndDelete(family._id);
  await User.findByIdAndDelete(owner._id);
}

async function testAuditIndexesDeclared() {
  const indexes = RDAutoPayAudit.schema.indexes();
  const investmentHistoryIndex = indexes.find((index) => {
    const key = Object.keys(index[0]);
    return key.includes('investmentId') && key.includes('createdAt');
  });
  const installmentIndex = indexes.find((index) => {
    const key = Object.keys(index[0]);
    return key.includes('investmentId') && key.includes('installmentNumber') && key.includes('createdAt');
  });
  const runIndex = indexes.find((index) => Object.keys(index[0]).includes('automationRunId'));

  assert.ok(investmentHistoryIndex, 'Investment history index should be declared');
  assert.ok(installmentIndex, 'Installment investigation index should be declared');
  assert.ok(runIndex, 'Automation run index should be declared');
}

async function run() {
  await ensureIsolatedDb();
  await resetCollections();

  await testDefaultAutoPayOff();
  await testPersistentConfigurationAndToggleEvents();
  await testRDPaymentBehaviorIsPreservedAndSourceAutoAccepted();
  await testAuditIndexesDeclared();

  console.log('RD AutoPay model validation: PASS');
  console.log('PRODUCTION_MUTATION = 0');
  console.log('No historical RD payments created during model validation');

  await mongoose.disconnect();
}

run().catch((error) => {
  console.error('RD AutoPay model validation: FAILED');
  console.error(error);
  process.exitCode = 1;
});
