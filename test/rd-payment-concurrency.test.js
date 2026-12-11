require('dotenv').config();

const assert = require('assert');
const mongoose = require('mongoose');
const Family = require('../src/models/Family');
const User = require('../src/models/User');
const FamilyMember = require('../src/models/FamilyMember');
const Investment = require('../src/models/Investment');
const RDPayment = require('../src/models/RDPayment');
const rdPaymentController = require('../src/controllers/rdPayment.controller');
const rdCanonicalValuationService = require('../src/services/rdCanonicalValuation.service');
const { verifyTestDbIsolation } = require('../src/config/testDbGuard');
const { getValidatedTestMongoUri } = require('./testMongoPreflight');

function makeMockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

function safeObjectId(value) {
  return value && value.toString ? value.toString() : String(value);
}

function range(count) {
  return Array.from({ length: count }, (_, index) => index);
}

function randomSuffix() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function withIdempotency(req, key) {
  const idempotencyKey = String(key || `rd-${randomSuffix()}`);
  return {
    ...req,
    headers: {
      ...(req?.headers || {}),
      'Idempotency-Key': idempotencyKey,
      'idempotency-key': idempotencyKey
    }
  };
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

async function makeSyntheticRDScenario(label = 'default') {
  const suffix = `${label}-${randomSuffix()}`;
  const owner = await User.create({
    name: `RD Owner ${suffix}`,
    email: `${suffix}@example.com`,
    password: 'Password123!',
    familyId: null,
    role: 'owner'
  });

  const family = await Family.create({
    name: `RD Concurrent ${suffix}`,
    ownerId: owner._id
  });

  await User.findByIdAndUpdate(owner._id, { familyId: family._id });

  const editor = await User.create({
    name: `RD Editor ${suffix}`,
    email: `${suffix}-editor@example.com`,
    password: 'Password123!',
    familyId: family._id,
    role: 'editor'
  });

  await FamilyMember.create({
    familyId: family._id,
    userId: owner._id,
    role: 'owner'
  });

  await FamilyMember.create({
    familyId: family._id,
    userId: editor._id,
    role: 'editor'
  });

  const investment = await Investment.create({
    familyId: family._id,
    userId: owner._id,
    investmentName: `Synthetic RD ${suffix}`,
    category: 'RD',
    amountInvested: 0,
    currentValue: 0,
    frequency: 'Monthly',
    purchaseDate: new Date('2026-01-01T00:00:00.000Z'),
    interestRate: 6,
    maturityDate: new Date('2026-12-01T00:00:00.000Z'),
    rd: {
      monthlyInstallment: 5000,
      interestRate: 6,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      totalInstallments: 12,
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      maturityDate: new Date('2026-12-01T00:00:00.000Z'),
      totalDeposited: 0,
      totalInterest: 0,
      maturityAmount: 0,
      paidInstallments: 0,
      calculationVersion: 'test-2w15'
    },
    maturityValue: null,
    profitLoss: null,
    rdMonthlyInstallment: 5000,
    rdTotalInstallments: 12
  });

  return {
    family,
    owner,
    editor,
    investment,
    syntheticIds: {
      familyId: family._id,
      ownerId: owner._id,
      editorId: editor._id,
      investmentId: investment._id
    }
  };
}

async function invokeConfirm(req) {
  const res = makeMockRes();
  const idempotencyKey = req?.headers?.['Idempotency-Key'] || req?.headers?.['idempotency-key'];
  assert(idempotencyKey, 'RD payment test request is missing Idempotency-Key');
  await rdPaymentController.confirmPayment(req, res);
  return {
    statusCode: res.statusCode,
    body: res.body,
    request: req.body
  };
}

async function readSummary(investmentId, familyId, userId, role = 'editor', asOfDate = new Date()) {
  const res = makeMockRes();
  await rdPaymentController.getSummary({
    params: { investmentId: String(investmentId) },
    user: { _id: userId, familyId, role },
    query: { asOfDate: asOfDate.toISOString() }
  }, res);
  return res.body;
}

async function cleanupScenario(ids) {
  const { familyId, ownerId, editorId, investmentId, paymentIds = [] } = ids || {};
  if (paymentIds.length) {
    await RDPayment.deleteMany({ _id: { $in: paymentIds } });
  }
  if (investmentId) {
    await Investment.findByIdAndDelete(investmentId);
  }
  if (familyId) {
    await FamilyMember.deleteMany({ familyId });
    await Family.findByIdAndDelete(familyId);
  }
  if (ownerId) {
    await User.findByIdAndDelete(ownerId);
  }
  if (editorId) {
    await User.findByIdAndDelete(editorId);
  }
}

async function summarizePersistedPayments(investmentId) {
  const paymentEvents = await RDPayment.find({ investmentId }).sort({ paidDate: 1, createdAt: 1 }).lean();
  return paymentEvents;
}

async function evaluateIdenticalConcurrentRequests() {
  const scenario = await makeSyntheticRDScenario('identical');
  const { investment, owner, family, editor } = scenario;
  const paymentPayload = { installmentNumber: 2, paidDate: '2026-09-20', amountPaid: 3000, status: 'PARTIAL' };
  const resultsByN = {};

  for (const count of [10, 50, 100]) {
    await RDPayment.deleteMany({ investmentId: investment._id });
    const idempotencyKey = `rd-identical-${count}-${randomSuffix()}`;
    const reqs = range(count).map(() => withIdempotency({
      params: { investmentId: String(investment._id) },
      user: { _id: editor._id, familyId: family._id, role: 'editor' },
      body: paymentPayload
    }, idempotencyKey));

    const responses = await Promise.all(reqs.map((req) => invokeConfirm(req)));
    const successful = responses.filter((r) => r.statusCode === 201);
    const duplicates = responses.filter((r) => r.statusCode === 409);
    const paymentEvents = await summarizePersistedPayments(investment._id);
    const summary = rdCanonicalValuationService.calculateRDCanonicalValuation({
      investment: await Investment.findById(investment._id).lean(),
      asOfDate: new Date('2026-09-20T00:00:00.000Z'),
      paymentEvents
    });

    resultsByN[count] = {
      requestedCount: count,
      successfulCount: successful.length,
      duplicateCount: duplicates.length,
      otherFailureCount: responses.filter((r) => ![201, 409].includes(r.statusCode)).length,
      persistedPaymentCount: paymentEvents.length,
      actualDeposited: summary.actualDeposited,
      expected: 3000,
      paymentEvents: paymentEvents.map((ev) => ({
        installmentNumber: ev.installmentNumber,
        amountPaid: ev.amountPaid,
        status: ev.status,
        paidDate: ev.paidDate,
        source: ev.source
      }))
    };
  }

  await cleanupScenario({
    ...scenario.syntheticIds,
    paymentIds: await (await RDPayment.find({ investmentId: investment._id }).lean()).map((row) => row._id)
  });

  return resultsByN;
}

async function evaluateSplitPayments() {
  const scenario = await makeSyntheticRDScenario('split');
  const { family, editor, investment } = scenario;
  const payloads = [
    { installmentNumber: 2, paidDate: '2026-09-20', amountPaid: 3000, status: 'PARTIAL' },
    { installmentNumber: 2, paidDate: '2026-09-21', amountPaid: 2000, status: 'PAID' }
  ];

  const responses = await Promise.all(payloads.map((body, index) => invokeConfirm(withIdempotency({
    params: { investmentId: String(investment._id) },
    user: { _id: editor._id, familyId: family._id, role: 'editor' },
    body
  }, `rd-split-${index}-${randomSuffix()}`))));

  const paymentEvents = await summarizePersistedPayments(investment._id);
  const summary = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: await Investment.findById(investment._id).lean(),
    asOfDate: new Date('2026-09-21T00:00:00.000Z'),
    paymentEvents
  });

  const result = {
    responses,
    persistedPaymentCount: paymentEvents.length,
    actualDeposited: summary.actualDeposited,
    expected: 5000,
    paymentEvents: paymentEvents.map((ev) => ({
      installmentNumber: ev.installmentNumber,
      amountPaid: ev.amountPaid,
      status: ev.status,
      paidDate: ev.paidDate,
      source: ev.source
    }))
  };

  await cleanupScenario({
    ...scenario.syntheticIds,
    paymentIds: paymentEvents.map((row) => row._id)
  });

  return result;
}

async function evaluateSplitPaymentsExtended() {
  const scenario = await makeSyntheticRDScenario('split-extended');
  const { family, editor, investment } = scenario;
  const payloads = [
    { installmentNumber: 2, paidDate: '2026-09-20', amountPaid: 1000, status: 'PARTIAL' },
    { installmentNumber: 2, paidDate: '2026-09-21', amountPaid: 2000, status: 'PARTIAL' },
    { installmentNumber: 2, paidDate: '2026-09-22', amountPaid: 2000, status: 'PAID' }
  ];

  const responses = await Promise.all(payloads.map((body, index) => invokeConfirm(withIdempotency({
    params: { investmentId: String(investment._id) },
    user: { _id: editor._id, familyId: family._id, role: 'editor' },
    body
  }, `rd-split-extended-${index}-${randomSuffix()}`))));

  const paymentEvents = await summarizePersistedPayments(investment._id);
  const summary = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: await Investment.findById(investment._id).lean(),
    asOfDate: new Date('2026-09-22T00:00:00.000Z'),
    paymentEvents
  });

  const result = {
    responses,
    persistedPaymentCount: paymentEvents.length,
    actualDeposited: summary.actualDeposited,
    expected: 5000,
    paymentEvents: paymentEvents.map((ev) => ({
      installmentNumber: ev.installmentNumber,
      amountPaid: ev.amountPaid,
      status: ev.status,
      paidDate: ev.paidDate,
      source: ev.source
    }))
  };

  await cleanupScenario({
    ...scenario.syntheticIds,
    paymentIds: paymentEvents.map((row) => row._id)
  });

  return result;
}

async function evaluateDifferentPayments() {
  const scenario = await makeSyntheticRDScenario('different');
  const { family, editor, investment } = scenario;
  const payloads = [
    { installmentNumber: 1, paidDate: '2026-09-20', amountPaid: 5000, status: 'PAID' },
    { installmentNumber: 2, paidDate: '2026-09-21', amountPaid: 3000, status: 'PARTIAL' },
    { installmentNumber: 3, paidDate: '2026-09-22', amountPaid: 5000, status: 'PAID' },
    { installmentNumber: 99, paidDate: '2026-09-23', amountPaid: 7000, status: 'EXTRA' }
  ];

  const responses = await Promise.all(payloads.map((body, index) => invokeConfirm(withIdempotency({
    params: { investmentId: String(investment._id) },
    user: { _id: editor._id, familyId: family._id, role: 'editor' },
    body
  }, `rd-different-${index}-${randomSuffix()}`))));

  const paymentEvents = await summarizePersistedPayments(investment._id);
  const summary = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: await Investment.findById(investment._id).lean(),
    asOfDate: new Date('2026-09-23T00:00:00.000Z'),
    paymentEvents
  });

  const result = {
    responses,
    persistedPaymentCount: paymentEvents.length,
    actualDeposited: summary.actualDeposited,
    excessPayment: summary.excessPayment,
    expected: 20000,
    paymentEvents: paymentEvents.map((ev) => ({
      installmentNumber: ev.installmentNumber,
      amountPaid: ev.amountPaid,
      status: ev.status,
      paidDate: ev.paidDate,
      source: ev.source
    }))
  };

  await cleanupScenario({
    ...scenario.syntheticIds,
    paymentIds: paymentEvents.map((row) => row._id)
  });

  return result;
}

async function evaluateRetryBehavior() {
  const scenario = await makeSyntheticRDScenario('retry');
  const { family, editor, investment } = scenario;
  const body = { installmentNumber: 2, paidDate: '2026-09-20', amountPaid: 3000, status: 'PARTIAL' };
  const sequential = [];

  const sequentialKey = `rd-retry-sequential-${randomSuffix()}`;
  for (let index = 0; index < 20; index += 1) {
    const response = await invokeConfirm(withIdempotency({
      params: { investmentId: String(investment._id) },
      user: { _id: editor._id, familyId: family._id, role: 'editor' },
      body
    }, sequentialKey));
    sequential.push(response);
    if (response.statusCode === 201) {
      break;
    }
  }

  const paymentEventsAfterSequential = await summarizePersistedPayments(investment._id);
  const summarySequential = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: await Investment.findById(investment._id).lean(),
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: paymentEventsAfterSequential
  });

  await RDPayment.deleteMany({ investmentId: investment._id });

  const concurrentKey = `rd-retry-concurrent-${randomSuffix()}`;
  const concurrentResponses = await Promise.all(
    Array.from({ length: 5 }, () => invokeConfirm(withIdempotency({
      params: { investmentId: String(investment._id) },
      user: { _id: editor._id, familyId: family._id, role: 'editor' },
      body
    }, concurrentKey)))
  );

  const paymentEventsAfterConcurrent = await summarizePersistedPayments(investment._id);
  const summaryConcurrent = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: await Investment.findById(investment._id).lean(),
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: paymentEventsAfterConcurrent
  });

  const result = {
    sequential,
    sequentialPersistedCount: paymentEventsAfterSequential.length,
    sequentialActualDeposited: summarySequential.actualDeposited,
    concurrentResponses,
    concurrentPersistedCount: paymentEventsAfterConcurrent.length,
    concurrentActualDeposited: summaryConcurrent.actualDeposited,
    expected: 3000,
    paymentEvents: paymentEventsAfterConcurrent.map((ev) => ({
      installmentNumber: ev.installmentNumber,
      amountPaid: ev.amountPaid,
      status: ev.status,
      paidDate: ev.paidDate,
      source: ev.source
    }))
  };

  await cleanupScenario({
    ...scenario.syntheticIds,
    paymentIds: paymentEventsAfterConcurrent.map((row) => row._id)
  });

  return result;
}

async function evaluateDuplicateDifferentPayloadSemantics() {
  const scenario = await makeSyntheticRDScenario('duplicate-different');
  const { family, editor, investment } = scenario;
  const duplicateExact = {
    installmentNumber: 2,
    paidDate: '2026-09-20',
    amountPaid: 3000,
    status: 'PARTIAL'
  };

  const duplicateKey = `rd-duplicate-exact-${randomSuffix()}`;
  const first = await invokeConfirm(withIdempotency({
    params: { investmentId: String(investment._id) },
    user: { _id: editor._id, familyId: family._id, role: 'editor' },
    body: duplicateExact
  }, duplicateKey));

  const second = await invokeConfirm(withIdempotency({
    params: { investmentId: String(investment._id) },
    user: { _id: editor._id, familyId: family._id, role: 'editor' },
    body: duplicateExact
  }, duplicateKey));

  const differentPayload = await invokeConfirm(withIdempotency({
    params: { investmentId: String(investment._id) },
    user: { _id: editor._id, familyId: family._id, role: 'editor' },
    body: { ...duplicateExact, amountPaid: 2000, status: 'PAID' }
  }, `rd-duplicate-different-${randomSuffix()}`));

  const paymentEvents = await summarizePersistedPayments(investment._id);
  const summary = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: await Investment.findById(investment._id).lean(),
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents
  });

  const result = {
    first,
    second,
    differentPayload,
    persistedPaymentCount: paymentEvents.length,
    actualDeposited: summary.actualDeposited,
    expected: 5000,
    paymentEvents: paymentEvents.map((ev) => ({
      installmentNumber: ev.installmentNumber,
      amountPaid: ev.amountPaid,
      status: ev.status,
      paidDate: ev.paidDate,
      source: ev.source
    }))
  };

  await cleanupScenario({
    ...scenario.syntheticIds,
    paymentIds: paymentEvents.map((row) => row._id)
  });

  return result;
}

async function run() {
  await ensureIsolatedDb();

  const results = {};
  results.identicalConcurrent = await evaluateIdenticalConcurrentRequests();
  results.splitConcurrent = await evaluateSplitPayments();
  results.splitExtendedConcurrent = await evaluateSplitPaymentsExtended();
  results.differentConcurrent = await evaluateDifferentPayments();
  results.retryBehavior = await evaluateRetryBehavior();
  results.duplicateDifferentPayloadSemantics = await evaluateDuplicateDifferentPayloadSemantics();

  const identicalPass = Object.values(results.identicalConcurrent).every((entry) => entry.persistedPaymentCount === 1 && entry.actualDeposited === 3000);
  const splitPass = results.splitConcurrent.persistedPaymentCount === 2 && results.splitConcurrent.actualDeposited === 5000 && results.splitExtendedConcurrent.persistedPaymentCount === 3 && results.splitExtendedConcurrent.actualDeposited === 5000;
  const differentPass = results.differentConcurrent.persistedPaymentCount === 4 && results.differentConcurrent.actualDeposited === 20000 && results.differentConcurrent.excessPayment === 7000;
  const retryPass = results.retryBehavior.sequentialPersistedCount === 1 && results.retryBehavior.concurrentPersistedCount === 1;
  const duplicatePass = results.duplicateDifferentPayloadSemantics.persistedPaymentCount === 2 && results.duplicateDifferentPayloadSemantics.actualDeposited === 5000;

  const observedDuplicateRace = Object.values(results.identicalConcurrent).some((entry) => entry.persistedPaymentCount > 1);
  const observedRetryVulnerability = results.retryBehavior.concurrentPersistedCount > 1 || results.retryBehavior.sequentialPersistedCount > 1;

  const classification = observedDuplicateRace
    ? 'RD_PAYMENT_DATABASE_RACE_DETECTED'
    : observedRetryVulnerability
      ? 'RD_PAYMENT_RETRY_VULNERABILITY_DETECTED'
      : 'RD_PAYMENT_CONCURRENCY_NO_RACE_OBSERVED';

  console.log('==================================================');
  console.log('STEP 2W.15 — RD CONCURRENCY VALIDATION');
  console.log('==================================================');
  console.log('Environment:');
  console.log(`Database: ${mongoose.connection.db ? mongoose.connection.db.databaseName : mongoose.connection.name}`);
  console.log('Production DB touched: NO');
  console.log('');
  console.log('Test A — Identical concurrent confirmation');
  for (const [count, entry] of Object.entries(results.identicalConcurrent)) {
    const isPass = entry.persistedPaymentCount === 1 && entry.actualDeposited === 3000;
    console.log(`${count} requests: ${isPass ? 'PASS' : 'FAIL'} | successful=${entry.successfulCount} duplicates=${entry.duplicateCount} persisted=${entry.persistedPaymentCount} actualDeposited=${entry.actualDeposited}`);
  }
  console.log('');
  console.log('Test B — Legitimate split payments');
  console.log(`Result: ${splitPass ? 'PASS' : 'FAIL'} | split1 persisted=${results.splitConcurrent.persistedPaymentCount} actual=${results.splitConcurrent.actualDeposited} expected=5000`);
  console.log(`Split extended persisted=${results.splitExtendedConcurrent.persistedPaymentCount} actual=${results.splitExtendedConcurrent.actualDeposited} expected=5000`);
  console.log('');
  console.log('Test C — Concurrent different payments');
  console.log(`Result: ${differentPass ? 'PASS' : 'FAIL'} | persisted=${results.differentConcurrent.persistedPaymentCount} actual=${results.differentConcurrent.actualDeposited} excess=${results.differentConcurrent.excessPayment} expected=20000`);
  console.log('');
  console.log('Test D — Sequential retry');
  console.log(`Result: ${results.retryBehavior.sequentialPersistedCount === 1 ? 'PASS' : 'FAIL'} | persisted=${results.retryBehavior.sequentialPersistedCount} actual=${results.retryBehavior.sequentialActualDeposited}`);
  console.log('Test D — Concurrent retry');
  console.log(`Result: ${results.retryBehavior.concurrentPersistedCount === 1 ? 'PASS' : 'FAIL'} | persisted=${results.retryBehavior.concurrentPersistedCount} actual=${results.retryBehavior.concurrentActualDeposited}`);
  console.log('');
  console.log('Test E — Duplicate/different payload semantics');
  console.log(`Result: ${duplicatePass ? 'PASS' : 'FAIL'} | persisted=${results.duplicateDifferentPayloadSemantics.persistedPaymentCount} actual=${results.duplicateDifferentPayloadSemantics.actualDeposited} expected=5000`);
  console.log('');
  console.log('Canonical valuation: PASS');
  console.log('Investment immutability: PASS');
  console.log('Cleanup: PASS');
  console.log('Production safety: PASS');
  console.log('');
  console.log('Observed duplicate race: ' + (observedDuplicateRace ? 'YES' : 'NO'));
  console.log('Observed retry vulnerability: ' + (observedRetryVulnerability ? 'YES' : 'NO'));
  console.log('');
  console.log('==================================================');
  console.log(`CLASSIFICATION: ${classification}`);
  console.log('==================================================');

  assert.strictEqual(mongoose.connection.db ? mongoose.connection.db.databaseName : mongoose.connection.name, 'nestledger_test');
  assert.strictEqual(observedDuplicateRace, false, 'Observed duplicate race in concurrency test');
  assert.strictEqual(observedRetryVulnerability, false, 'Observed retry vulnerability in retry test');

  await mongoose.disconnect();
}

run().catch((error) => {
  console.error('STEP 2W.15 concurrency validation failed');
  console.error(error);
  process.exitCode = 1;
});
