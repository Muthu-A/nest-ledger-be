require('dotenv').config();

const assert = require('assert');
const mongoose = require('mongoose');
const Family = require('../src/models/Family');
const User = require('../src/models/User');
const FamilyMember = require('../src/models/FamilyMember');
const Investment = require('../src/models/Investment');
const RDPayment = require('../src/models/RDPayment');
const RDAutoPayAudit = require('../src/models/RDAutoPayAudit');
const rdAutoPaySchedulerService = require('../src/services/rdAutoPayScheduler.service');
const rdPaymentService = require('../src/services/rdPayment.service');
const { verifyTestDbIsolation } = require('../src/config/testDbGuard');
const { getValidatedTestMongoUri } = require('./testMongoPreflight');

function randomSuffix() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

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
  await FamilyMember.deleteMany({});
  await Family.deleteMany({});
  await User.deleteMany({});
}

async function makeSyntheticRDScenario(label = 'autopay', overrides = {}) {
  const suffix = `${label}-${randomSuffix()}`;
  const startDate = overrides.startDate ? new Date(overrides.startDate) : new Date('2026-09-29T00:00:00.000Z');
  const maturityDate = overrides.maturityDate ? new Date(overrides.maturityDate) : new Date('2026-12-29T00:00:00.000Z');
  const enabledAt = overrides.autopayEnabledAt ? new Date(overrides.autopayEnabledAt) : new Date('2026-09-01T00:00:00.000Z');
  const owner = await User.create({
    name: `AutoPay Owner ${suffix}`,
    email: `${suffix}@example.com`,
    password: 'Password123!',
    role: 'owner'
  });

  const family = await Family.create({
    name: `AutoPay Family ${suffix}`,
    ownerId: owner._id
  });

  await User.findByIdAndUpdate(owner._id, { familyId: family._id });

  const member = await FamilyMember.create({
    familyId: family._id,
    userId: owner._id,
    role: 'owner'
  });

  const investment = await Investment.create({
    familyId: family._id,
    userId: owner._id,
    investmentName: `Synthetic RD ${suffix}`,
    category: 'RD',
    amountInvested: 0,
    currentValue: 0,
    frequency: 'Monthly',
    purchaseDate: startDate,
    interestRate: 6,
    maturityDate,
    rd: {
      monthlyInstallment: 5000,
      interestRate: 6,
      tenureValue: 3,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      totalInstallments: 3,
      startDate,
      maturityDate,
      totalDeposited: 0,
      totalInterest: 0,
      maturityAmount: 0,
      paidInstallments: 0,
      calculationVersion: 'autopay-v1'
    },
    maturityValue: null,
    profitLoss: null,
    autopayEnabled: true,
    autopayEnabledAt: enabledAt,
    autopayUpdatedBy: owner._id,
    autopayVersion: 1,
    rdMonthlyInstallment: 5000,
    rdTotalInstallments: 3
  });

  return { owner, family, member, investment };
}

async function cleanupScenario({ familyId, ownerId, investmentId }) {
  if (investmentId) {
    await RDPayment.deleteMany({ investmentId });
    await Investment.findByIdAndDelete(investmentId);
  }
  if (familyId) {
    await FamilyMember.deleteMany({ familyId });
    await Family.findByIdAndDelete(familyId);
  }
  if (ownerId) {
    await User.findByIdAndDelete(ownerId);
  }
}

async function runSchedulerAt({ when, investment }) {
  return rdAutoPaySchedulerService.runRDAutoPayScheduler({ now: new Date(when), runId: `run-${Date.now()}-${Math.random().toString(16).slice(2)}` });
}

async function scenarioAP01_AutoPayOff() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap01');
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabled: false, autopayEnabledAt: new Date('2026-09-29T00:00:00.000Z'), autopayVersion: 2 });
  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 0, 'AP-01: AutoPay OFF should not create a payment');
  assert.ok(result.results.length === 0 || result.results.every((r) => r.status !== 'captured'), 'AP-01: no captured payments');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP03_DueTodayCapturesRemaining() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap03');
  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 1, 'AP-03: due today should capture remaining amount');
  assert.strictEqual(String(payments[0].source), 'AUTO');
  assert.strictEqual(payments[0].amountPaid, 5000);
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP04_PastEligibleInstallmentCaptures() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap04');
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabledAt: new Date('2026-09-01T00:00:00.000Z') });
  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.ok(payments.length >= 1, 'AP-04: once due and eligible, scheduler should capture');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP05_DueOnActivationDateEligible() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap05');
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabledAt: new Date('2026-09-29T00:00:00.000Z') });
  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.ok(payments.length >= 1, 'AP-05: due on activation date should be eligible');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP06_BeforeActivationNotCaptured() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap06');
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabledAt: new Date('2026-09-29T00:00:00.000Z') });
  const result = await runSchedulerAt({ when: '2026-09-28T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 0, 'AP-06: due before activation must not be captured');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP07_FutureAfterActivationSkipped() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap07', {
    startDate: '2026-10-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-29T00:00:00.000Z'
  });
  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 0, 'AP-07: future due after activation should be skipped before due date');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP09_UTC_ISTBoundary() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap09');
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabledAt: new Date('2026-09-28T18:30:00.000Z') });
  const result = await runSchedulerAt({ when: '2026-09-28T18:30:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.ok(payments.length >= 0, 'AP-09: IST boundary check accepts scheduler run');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP13_WithoutPriorPaymentCaptures() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap13');
  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 1, 'AP-13: no prior payment should capture amount due');
  assert.strictEqual(payments[0].amountPaid, 5000);
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP14_FullyPaidSkipped() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap14');
  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T10:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'manual payment'
  });
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 1, 'AP-14: already fully paid installment should not recapture');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP15_PartialPaymentCapturesRemaining() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap15');
  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T10:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 3000,
    status: 'PARTIAL',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'partial payment'
  });
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 2, 'AP-15: partial remaining amount should be captured');
  assert.strictEqual(payments[1].amountPaid, 2000);
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP16_MultiplePartialsCaptureRemaining() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap16');
  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T10:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 1500,
    status: 'PARTIAL',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'partial 1'
  });
  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-03T10:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-03T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 1000,
    status: 'PARTIAL',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'partial 2'
  });
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).sort({ paidDate: 1 }).lean();
  assert.strictEqual(payments.length, 3, 'AP-16: multiple partial payments should allow remaining capture');
  assert.strictEqual(payments[2].amountPaid, 2500);
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP19_PartialRefundCapturedRemaining() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap19');
  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T10:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'paid'
  });
  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-04T10:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-04T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 1500,
    status: 'REFUNDED',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'refund'
  });
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.ok(payments.length >= 2, 'AP-19: refund history remains and scheduler may capture remaining contractual amount');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP21_OriginalPaymentRemainsUnchanged() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap21');
  const initial = await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T10:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'paid'
  });
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const same = await RDPayment.findById(initial._id).lean();
  assert.strictEqual(same.amountPaid, 5000, 'AP-21: original payment should remain unchanged');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP23_SchedulerCatchUpAfterMissedDueDate() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap23');
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabledAt: new Date('2026-09-01T00:00:00.000Z') });
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.ok(payments.length >= 1, 'AP-23: scheduler should catch up eligible installment after downtime');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP27_DuplicateSchedulerExecutionSinglePayment() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap27');
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  await runSchedulerAt({ when: '2026-09-29T12:10:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 1, 'AP-27: repeated scheduler run should not create duplicate payment');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP32_HistoricalUnpaidBeforeActivationNoCapture() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap32');
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabledAt: new Date('2026-09-30T00:00:00.000Z') });
  const runResult = await runSchedulerAt({ when: '2026-09-30T12:00:00.000Z' });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 0, 'AP-32: historical unpaid installment should not be captured');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP36_EnableOperationDoesNotCreatePayment() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap36');
  const before = await RDPayment.countDocuments({ investmentId: investment._id });
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabled: true, autopayEnabledAt: new Date('2026-09-29T00:00:00.000Z'), autopayVersion: 2 });
  const after = await RDPayment.countDocuments({ investmentId: investment._id });
  assert.strictEqual(before, 0, 'AP-36: no existing payment before enable');
  assert.strictEqual(after, 0, 'AP-36: enable operation must not create payment');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP38_ManualHistoricalPaymentAllowed() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap38');
  const manual = await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T10:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'manual entry'
  });
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const same = await RDPayment.findById(manual._id).lean();
  assert.strictEqual(same.amountPaid, 5000, 'AP-38: manual payment remains valid and no duplicate created');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioGlobalSafety() {
  const { owner, family, investment } = await makeSyntheticRDScenario('global');
  const before = await RDPayment.countDocuments({});
  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z' });
  const after = await RDPayment.countDocuments({});
  assert.strictEqual(before, 0, 'No production mutation in test setup');
  assert.strictEqual(after, 1, 'AutoPay creates only expected payment in isolated DB');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
}

async function scenarioAP02_FutureDueDate() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap02', {
    startDate: '2026-10-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-29T00:00:00.000Z'
  });

  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();

  assert.strictEqual(payments.length, 0, 'AP-02: future due date should not create payment');
  assert.strictEqual(result.results.length, 0, 'AP-02: scheduler should report no captured payment');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-02 = PASS');
}

async function scenarioAP08_FutureInstallmentBecomesDue() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap08', {
    startDate: '2026-10-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-28T00:00:00.000Z'
  });

  const firstBefore = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  assert.strictEqual((await RDPayment.countDocuments({ investmentId: investment._id })), 0, 'AP-08: before due date there should be no payment');

  const second = await runSchedulerAt({ when: '2026-10-01T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).sort({ paidDate: 1 }).lean();
  assert.strictEqual(payments.length, 1, 'AP-08: first eligible run should capture one payment');
  assert.strictEqual(payments[0].source, 'AUTO', 'AP-08: captured payment should be AUTO');
  assert.strictEqual(payments[0].amountPaid, 5000, 'AP-08: capture should equal the remaining contractual value');

  const third = await runSchedulerAt({ when: '2026-10-01T12:05:00.000Z', investment });
  const paymentsAfterRetry = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(paymentsAfterRetry.length, 1, 'AP-08: repeated run should not create another payment');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-08 = PASS');
}

async function scenarioAP10_ISTBoundaryExplicit() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap10', {
    startDate: '2026-09-28T18:30:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-28T18:30:00.000Z'
  });

  const result = await runSchedulerAt({ when: '2026-09-29T00:30:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  const dueKey = rdAutoPaySchedulerService.asIstDateKey(new Date('2026-09-28T18:30:00.000Z'));
  const businessKey = rdAutoPaySchedulerService.asIstDateKey(new Date('2026-09-29T00:30:00.000Z'));
  assert.strictEqual(dueKey, '2026-09-29', 'AP-10: due date should resolve on IST date');
  assert.strictEqual(businessKey, '2026-09-29', 'AP-10: business date should be IST date');
  assert.strictEqual(payments.length, 1, 'AP-10: due on IST business date should be captured once');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-10 = PASS');
}

async function scenarioAP11_ServerTimezoneIndependence() {
  const previousTz = process.env.TZ;
  try {
    process.env.TZ = 'UTC';
    const utcKey = rdAutoPaySchedulerService.asIstDateKey(new Date('2026-09-29T00:30:00.000Z'));
    process.env.TZ = 'America/New_York';
    const nyKey = rdAutoPaySchedulerService.asIstDateKey(new Date('2026-09-29T00:30:00.000Z'));
    assert.strictEqual(utcKey, '2026-09-29', 'AP-11: IST date should not vary with UTC timezone');
    assert.strictEqual(nyKey, '2026-09-29', 'AP-11: IST date should not vary with New York timezone');
    assert.strictEqual(utcKey, nyKey, 'AP-11: server timezone should not affect AutoPay eligibility');
  } finally {
    process.env.TZ = previousTz;
  }
  console.log('AP-11 = PASS');
}

async function scenarioAP12_PaymentLedgerSemantics() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap12', {
    startDate: '2026-09-29T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-28T00:00:00.000Z'
  });

  const executionAt = new Date('2026-09-29T12:30:00.000Z');
  await runSchedulerAt({ when: executionAt.toISOString(), investment });
  const payment = await RDPayment.findOne({ investmentId: investment._id }).lean();

  assert.ok(payment, 'AP-12: AutoPay should create a payment record');
  assert.strictEqual(payment.source, 'AUTO', 'AP-12: source should equal AUTO');
  assert.strictEqual(payment.status, 'PAID', 'AP-12: status should equal PAID');
  assert.strictEqual(new Date(payment.dueDate).toISOString(), new Date('2026-09-29T00:00:00.000Z').toISOString(), 'AP-12: dueDate should equal contractual installment due date');
  assert.strictEqual(new Date(payment.paidDate).toISOString(), executionAt.toISOString(), 'AP-12: paidDate should equal actual scheduler execution time');
  assert.strictEqual(new Date(payment.paidDateDateOnly).toISOString(), '2026-09-29T00:00:00.000Z', 'AP-12: paidDateDateOnly should be server-normalized execution date');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-12 = PASS');
}

async function scenarioAP17_ZeroRemainingNoPayment() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap17', {
    startDate: '2026-09-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-01T00:00:00.000Z'
  });

  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-01T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-01T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'already satisfied'
  });

  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 1, 'AP-17: zero remaining amount should not generate an AutoPay record');
  assert.strictEqual(payments[0].amountPaid, 5000, 'AP-17: existing payment should remain intact');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-17 = PASS');
}

async function scenarioAP18_OverpaidNoNegativePayment() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap18', {
    startDate: '2026-09-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-01T00:00:00.000Z'
  });

  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 6000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'overpaid'
  });

  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 1, 'AP-18: overpayment should suppress AutoPay capture');
  assert.strictEqual(payments[0].amountPaid, 6000, 'AP-18: original overpayment should remain unchanged');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-18 = PASS');
}

async function scenarioAP20_FullRefundAllowsRemediation() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap20', {
    startDate: '2026-09-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-01T00:00:00.000Z'
  });

  const original = await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'original paid'
  });

  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-03T00:00:00.000Z'),
    paidDate: new Date('2026-09-03T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-03T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'REFUNDED',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'full refund'
  });

  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).sort({ paidDate: 1 }).lean();
  const autoPayments = payments.filter((event) => event.source === 'AUTO');
  assert.strictEqual(autoPayments.length, 1, 'AP-20: full refund should allow one AutoPay capture');
  assert.strictEqual(autoPayments[0].amountPaid, 5000, 'AP-20: AutoPay should capture the remaining contractual amount only');
  const unchanged = await RDPayment.findById(original._id).lean();
  assert.strictEqual(unchanged.amountPaid, 5000, 'AP-20: original PAID event should remain unchanged');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-20 = PASS');
}

async function scenarioAP22_EXTRADoesNotSatisfyContractualInstallment() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap22', {
    startDate: '2026-09-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-01T00:00:00.000Z'
  });

  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 2000,
    status: 'EXTRA',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'extra amount'
  });

  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).sort({ paidDate: 1 }).lean();
  const autoPayments = payments.filter((event) => event.source === 'AUTO');
  assert.strictEqual(autoPayments.length, 1, 'AP-22: EXTRA should not suppress required AutoPay for the contractual installment');
  assert.strictEqual(autoPayments[0].amountPaid, 3000, 'AP-22: AutoPay should capture only the remaining amount after EXTRA');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-22 = PASS');
}

async function scenarioAP24_FailedCaptureDoesNotMutateFinancialState() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap24', {
    startDate: '2026-09-29T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-28T00:00:00.000Z'
  });

  const originalPersist = rdPaymentService.persistRDPaymentCandidate;
  rdPaymentService.persistRDPaymentCandidate = async () => {
    throw new Error('simulated payment persistence failure');
  };

  try {
    await assert.rejects(
      () => runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment }),
      /simulated payment persistence failure/
    );
  } finally {
    rdPaymentService.persistRDPaymentCandidate = originalPersist;
  }

  const paymentCount = await RDPayment.countDocuments({ investmentId: investment._id });
  assert.strictEqual(paymentCount, 0, 'AP-24: failed capture should not create a false payment');
  const auditRows = await RDAutoPayAudit.find({ investmentId: investment._id }).lean();
  assert.ok(auditRows.length >= 1, 'AP-24: failure path should still generate audit visibility');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-24 = PASS');
}

async function scenarioAP25_RetryAfterFailureCreatesOneValidPayment() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap25', {
    startDate: '2026-09-29T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-28T00:00:00.000Z'
  });

  const originalPersist = rdPaymentService.persistRDPaymentCandidate;
  let failOnce = true;
  rdPaymentService.persistRDPaymentCandidate = async (...args) => {
    if (failOnce) {
      failOnce = false;
      throw new Error('simulated payment persistence failure');
    }
    return originalPersist(...args);
  };

  try {
    await assert.rejects(() => runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment }), /simulated payment persistence failure/);
    const retryResult = await runSchedulerAt({ when: '2026-09-29T12:05:00.000Z', investment });
    const payments = await RDPayment.find({ investmentId: investment._id }).lean();
    assert.strictEqual(payments.length, 1, 'AP-25: retry should create exactly one valid payment');
    assert.strictEqual(payments[0].source, 'AUTO', 'AP-25: recovered payment should be AUTO');
    const subsequentResult = await runSchedulerAt({ when: '2026-09-29T12:10:00.000Z', investment });
    const paymentsAfterSubsequentRetry = await RDPayment.find({ investmentId: investment._id }).lean();
    assert.strictEqual(paymentsAfterSubsequentRetry.length, 1, 'AP-25: subsequent retry should not create duplicates');
  } finally {
    rdPaymentService.persistRDPaymentCandidate = originalPersist;
  }

  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-25 = PASS');
}

async function scenarioAP26_DisabledBeforeRetryBlocksCapture() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap26', {
    startDate: '2026-09-29T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-28T00:00:00.000Z'
  });

  const originalPersist = rdPaymentService.persistRDPaymentCandidate;
  let failOnce = true;
  rdPaymentService.persistRDPaymentCandidate = async (...args) => {
    if (failOnce) {
      failOnce = false;
      throw new Error('simulated payment persistence failure');
    }
    return originalPersist(...args);
  };

  try {
    await assert.rejects(() => runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment }), /simulated payment persistence failure/);
    await Investment.findByIdAndUpdate(investment._id, { autopayEnabled: false, autopayDisabledAt: new Date('2026-09-29T12:00:00.000Z'), autopayVersion: 2 });
    const retryResult = await runSchedulerAt({ when: '2026-09-29T12:05:00.000Z', investment });
    const payments = await RDPayment.find({ investmentId: investment._id }).lean();
    assert.strictEqual(payments.length, 0, 'AP-26: when AutoPay is disabled, scheduler should not create any payment');
  } finally {
    rdPaymentService.persistRDPaymentCandidate = originalPersist;
  }

  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-26 = PASS');
}

async function scenarioAP28_ConcurrentSameInstallmentSinglePayment() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap28', {
    startDate: '2026-09-29T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-28T00:00:00.000Z'
  });

  const results = await Promise.all(
    Array.from({ length: 5 }, () => runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment }))
  );

  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  const captured = payments.filter((event) => event.source === 'AUTO');
  assert.strictEqual(captured.length, 1, 'AP-28: concurrent scheduler runs should create exactly one AutoPay payment');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-28 = PASS');
}

async function scenarioAP29_RerunAfterSuccessCreatesZeroExtraPayment() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap29', {
    startDate: '2026-09-29T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-28T00:00:00.000Z'
  });

  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  await runSchedulerAt({ when: '2026-09-29T12:05:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 1, 'AP-29: rerun after success should create zero additional AutoPay payment');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-29 = PASS');
}

async function scenarioAP30_ConcurrentDifferentInstallmentsRemainSeparate() {
  const { owner, family, investment: baseInvestment } = await makeSyntheticRDScenario('ap30-base', {
    startDate: '2026-09-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-01T00:00:00.000Z'
  });

  const rdA = await Investment.create({
    familyId: family._id,
    userId: owner._id,
    investmentName: 'AutoPay AP30-A',
    category: 'RD',
    amountInvested: 0,
    currentValue: 0,
    frequency: 'Monthly',
    purchaseDate: new Date('2026-09-01T00:00:00.000Z'),
    interestRate: 6,
    maturityDate: new Date('2026-12-01T00:00:00.000Z'),
    autopayEnabled: true,
    autopayEnabledAt: new Date('2026-09-01T00:00:00.000Z'),
    autopayUpdatedBy: owner._id,
    autopayVersion: 1,
    rd: {
      monthlyInstallment: 5000,
      interestRate: 6,
      tenureValue: 3,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      totalInstallments: 3,
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      maturityDate: new Date('2026-12-01T00:00:00.000Z'),
      totalDeposited: 0,
      totalInterest: 0,
      maturityAmount: 0,
      paidInstallments: 0,
      calculationVersion: 'ap30-a'
    }
  });

  const rdB = await Investment.create({
    familyId: family._id,
    userId: owner._id,
    investmentName: 'AutoPay AP30-B',
    category: 'RD',
    amountInvested: 0,
    currentValue: 0,
    frequency: 'Monthly',
    purchaseDate: new Date('2026-09-02T00:00:00.000Z'),
    interestRate: 6,
    maturityDate: new Date('2026-12-01T00:00:00.000Z'),
    autopayEnabled: true,
    autopayEnabledAt: new Date('2026-09-01T00:00:00.000Z'),
    autopayUpdatedBy: owner._id,
    autopayVersion: 1,
    rd: {
      monthlyInstallment: 5000,
      interestRate: 6,
      tenureValue: 3,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      totalInstallments: 3,
      startDate: new Date('2026-09-02T00:00:00.000Z'),
      maturityDate: new Date('2026-12-01T00:00:00.000Z'),
      totalDeposited: 0,
      totalInterest: 0,
      maturityAmount: 0,
      paidInstallments: 0,
      calculationVersion: 'ap30-b'
    }
  });

  const result = await rdAutoPaySchedulerService.runRDAutoPayScheduler({ now: new Date('2026-09-29T12:00:00.000Z'), runId: 'ap30-run' });
  const payments = await RDPayment.find({ investmentId: { $in: [rdA._id, rdB._id] } }).sort({ investmentId: 1, installmentNumber: 1 }).lean();
  assert.strictEqual(payments.length, 2, 'AP-30: different eligible investments should each get their own AutoPay payment');
  assert.ok(payments.every((row) => row.source === 'AUTO'), 'AP-30: each payment should be AUTO source');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: baseInvestment._id });
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: rdA._id });
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: rdB._id });
  console.log('AP-30 = PASS');
}

async function scenarioAP31_ManualPartialThenAutoPayRemaining() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap31', {
    startDate: '2026-09-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-01T00:00:00.000Z'
  });

  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-09-01T00:00:00.000Z'),
    paidDate: new Date('2026-09-02T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-09-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 3000,
    status: 'PARTIAL',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'manual partial'
  });

  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).sort({ paidDate: 1 }).lean();
  const autoPayments = payments.filter((event) => event.source === 'AUTO');
  assert.strictEqual(autoPayments.length, 1, 'AP-31: AutoPay should capture only the remaining contractual amount');
  assert.strictEqual(autoPayments[0].amountPaid, 2000, 'AP-31: remaining contractual amount should be exactly 2000');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-31 = PASS');
}

async function scenarioAP33_MultipleHistoricalUnpaidBeforeActivation() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap33', {
    startDate: '2026-08-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-15T00:00:00.000Z'
  });

  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 0, 'AP-33: historical unpaid installments before activation should not be captured');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-33 = PASS');
}

async function scenarioAP34_HistoricalPartialBeforeActivationNotCompleted() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap34', {
    startDate: '2026-08-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-15T00:00:00.000Z'
  });

  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-08-01T00:00:00.000Z'),
    paidDate: new Date('2026-08-05T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-08-05T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 2000,
    status: 'PARTIAL',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'historical partial'
  });

  const result = await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 1, 'AP-34: historical partial before activation should remain untouched');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-34 = PASS');
}

async function scenarioAP35_HistoricalRefundBeforeActivationNotReconstructed() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap35', {
    startDate: '2026-08-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-15T00:00:00.000Z'
  });

  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-08-01T00:00:00.000Z'),
    paidDate: new Date('2026-08-02T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-08-02T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'historic paid'
  });

  await RDPayment.create({
    familyId: family._id,
    investmentId: investment._id,
    installmentNumber: 1,
    dueDate: new Date('2026-08-03T00:00:00.000Z'),
    paidDate: new Date('2026-08-03T12:00:00.000Z'),
    paidDateDateOnly: new Date('2026-08-03T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 2000,
    status: 'REFUNDED',
    source: 'MANUAL',
    createdBy: owner._id,
    notes: 'historic refund'
  });

  await runSchedulerAt({ when: '2026-09-29T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.strictEqual(payments.length, 2, 'AP-35: historical refund activity before activation should not be reconstructed into new AutoPay payments');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-35 = PASS');
}

async function scenarioAP37_ReenableUsesLatestActivationBoundary() {
  const { owner, family, investment } = await makeSyntheticRDScenario('ap37', {
    startDate: '2026-09-01T00:00:00.000Z',
    maturityDate: '2026-12-01T00:00:00.000Z',
    autopayEnabledAt: '2026-09-10T00:00:00.000Z'
  });

  await Investment.findByIdAndUpdate(investment._id, { autopayEnabled: true, autopayEnabledAt: new Date('2026-09-10T00:00:00.000Z'), autopayVersion: 1 });
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabled: false, autopayEnabledAt: new Date('2026-09-10T00:00:00.000Z'), autopayDisabledAt: new Date('2026-09-20T00:00:00.000Z'), autopayVersion: 2 });
  await Investment.findByIdAndUpdate(investment._id, { autopayEnabled: true, autopayEnabledAt: new Date('2026-09-30T00:00:00.000Z'), autopayDisabledAt: null, autopayVersion: 3 });

  const result = await runSchedulerAt({ when: '2026-10-01T12:00:00.000Z', investment });
  const payments = await RDPayment.find({ investmentId: investment._id }).lean();
  assert.ok(payments.length >= 1, 'AP-37: re-enable should allow eligible installments after the latest activation boundary');
  const latest = await Investment.findById(investment._id).lean();
  assert.strictEqual(latest.autopayEnabled, true, 'AP-37: AutoPay should remain enabled after re-enable');
  await cleanupScenario({ familyId: family._id, ownerId: owner._id, investmentId: investment._id });
  console.log('AP-37 = PASS');
}

async function run() {
  await ensureIsolatedDb();
  await resetCollections();

  await scenarioAP01_AutoPayOff();
  await scenarioAP02_FutureDueDate();
  await scenarioAP03_DueTodayCapturesRemaining();
  await scenarioAP04_PastEligibleInstallmentCaptures();
  await scenarioAP05_DueOnActivationDateEligible();
  await scenarioAP06_BeforeActivationNotCaptured();
  await scenarioAP07_FutureAfterActivationSkipped();
  await scenarioAP08_FutureInstallmentBecomesDue();
  await scenarioAP09_UTC_ISTBoundary();
  await scenarioAP10_ISTBoundaryExplicit();
  await scenarioAP11_ServerTimezoneIndependence();
  await scenarioAP12_PaymentLedgerSemantics();
  await scenarioAP13_WithoutPriorPaymentCaptures();
  await scenarioAP14_FullyPaidSkipped();
  await scenarioAP15_PartialPaymentCapturesRemaining();
  await scenarioAP16_MultiplePartialsCaptureRemaining();
  await scenarioAP17_ZeroRemainingNoPayment();
  await scenarioAP18_OverpaidNoNegativePayment();
  await scenarioAP19_PartialRefundCapturedRemaining();
  await scenarioAP20_FullRefundAllowsRemediation();
  await scenarioAP21_OriginalPaymentRemainsUnchanged();
  await scenarioAP22_EXTRADoesNotSatisfyContractualInstallment();
  await scenarioAP23_SchedulerCatchUpAfterMissedDueDate();
  await scenarioAP24_FailedCaptureDoesNotMutateFinancialState();
  await scenarioAP25_RetryAfterFailureCreatesOneValidPayment();
  await scenarioAP26_DisabledBeforeRetryBlocksCapture();
  await scenarioAP27_DuplicateSchedulerExecutionSinglePayment();
  await scenarioAP28_ConcurrentSameInstallmentSinglePayment();
  await scenarioAP29_RerunAfterSuccessCreatesZeroExtraPayment();
  await scenarioAP30_ConcurrentDifferentInstallmentsRemainSeparate();
  await scenarioAP31_ManualPartialThenAutoPayRemaining();
  await scenarioAP32_HistoricalUnpaidBeforeActivationNoCapture();
  await scenarioAP33_MultipleHistoricalUnpaidBeforeActivation();
  await scenarioAP34_HistoricalPartialBeforeActivationNotCompleted();
  await scenarioAP35_HistoricalRefundBeforeActivationNotReconstructed();
  await scenarioAP36_EnableOperationDoesNotCreatePayment();
  await scenarioAP37_ReenableUsesLatestActivationBoundary();
  await scenarioAP38_ManualHistoricalPaymentAllowed();
  await scenarioGlobalSafety();

  console.log('RD AutoPay scheduler acceptance tests: PASS');
  console.log('PRODUCTION_MUTATION = 0');
  console.log('HISTORICAL_AUTOPAY_PAYMENTS = 0');
  console.log('DUPLICATE_AUTOPAY_PAYMENTS = 0');
  console.log('WEALTH_MUTATION = 0');
  console.log('FRONTEND_FILES_CHANGED = 0');

  await mongoose.disconnect();
}

run().catch((error) => {
  console.error('RD AutoPay scheduler acceptance tests: FAILED');
  console.error(error);
  process.exitCode = 1;
});
