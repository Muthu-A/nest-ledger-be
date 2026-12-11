const assert = require('assert');
const Investment = require('../../src/models/Investment');
const { FundingLedgerRepository } = require('../../src/services/fundingLedger.service');
const investmentService = require('../../src/services/investment.service');
const { currentBusinessMonth } = require('../../src/funding/businessCalendar');
const { buildFundingPreview } = require('../../src/funding/preview');

const FAMILY_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';
const originalSave = Investment.prototype.save;
const originalPopulate = Investment.prototype.populate;
const originalFindKey = FundingLedgerRepository.prototype.findByIdempotencyKey;
const originalCreateEntry = FundingLedgerRepository.prototype.createEntry;

function source(overrides = {}) {
  const month = currentBusinessMonth(new Date('2026-10-15T12:00:00Z'));
  return {
    familyId: FAMILY_ID,
    sourceId: 'source-1',
    sourcePeriod: month,
    verifiedSourceStartDate: '2026-10-02T00:00:00Z',
    approvalTimestamp: '2026-10-03T00:00:00Z',
    approvedBy: USER_ID,
    amountPaise: 300000,
    remainingEligiblePaise: 300000,
    consumedPaise: 0,
    recordedAt: '2026-10-04T00:00:00Z',
    ...overrides
  };
}

function snapshot(sources) {
  return { familyId: FAMILY_ID, sources };
}

function fundingConfig(sources, amountPaise, role = 'owner', extras = {}) {
  const currentMonth = currentBusinessMonth(new Date('2026-10-15T12:00:00Z'));
  const snap = snapshot(sources);
  return {
    snapshot: snap,
    familyMembership: { role, userId: USER_ID },
    preview: buildFundingPreview({ requestedAmountPaise: amountPaise, snapshot: snap, currentMonth }),
    ...extras
  };
}

async function run() {
  const month = currentBusinessMonth(new Date('2026-10-15T12:00:00Z'));
  const ledgerEntries = [];
  const investments = [];
  let investmentSequence = 0;
  let ledgerFailure = false;
  let inFlightLedgerFailure = false;
  const mockRemaining = new Map();

  Investment.prototype.save = async function mockSave() {
    if (!this._id) this._id = `inv-${++investmentSequence}`;
    investments.push(this);
    return this;
  };
  Investment.prototype.populate = async function mockPopulate() { return this; };

  FundingLedgerRepository.prototype.findByIdempotencyKey = async function mockFind({ familyId, idempotencyKey }) {
    if (!idempotencyKey) return null;
    return ledgerEntries.find((entry) => String(entry.familyId) === String(familyId)
      && (String(entry.idempotencyKey) === String(idempotencyKey)
        || String(entry.idempotencyKey).startsWith(`${String(idempotencyKey)}:`))) || null;
  };
  FundingLedgerRepository.prototype.createEntry = async function mockCreate(entry) {
    if (ledgerFailure || inFlightLedgerFailure) {
      throw new Error('mock ledger append failure');
    }
    const existing = await this.findByIdempotencyKey({ familyId: entry.familyId, idempotencyKey: entry.idempotencyKey });
    if (existing) return existing;
    const balanceKey = `${String(entry.familyId)}:${String(entry.sourceId)}`;
    const remaining = mockRemaining.has(balanceKey) ? mockRemaining.get(balanceKey) : 100000000;
    if (Number(entry.amountPaise || 0) > remaining) {
      throw new Error('mock source balance insufficient');
    }
    mockRemaining.set(balanceKey, remaining - Number(entry.amountPaise || 0));
    const created = { ...entry, entryId: `entry-${ledgerEntries.length + 1}`, _id: `ledger-${ledgerEntries.length + 1}` };
    ledgerEntries.push(created);
    return created;
  };

  try {
    process.env.INVESTMENT_FUNDING_ENABLED = 'false';
    const legacy = await investmentService.createInvestment({
      familyId: FAMILY_ID, userId: USER_ID, investmentName: 'Legacy', category: 'Stocks',
      amountInvested: 100, currentValue: 100, frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z'
    });
    assert.ok(legacy._id, 'disabled funding preserves legacy investment creation');
    assert.strictEqual(ledgerEntries.length, 0, 'disabled funding does not append consumption');

    process.env.INVESTMENT_FUNDING_ENABLED = 'true';
    investmentService.fundingOperationRepository = new (require('../../src/services/fundingOperation.service').InMemoryFundingOperationRepository)();
    ledgerEntries.length = 0;

    const fundedSources = [source({ sourceId: 'cm-1', sourcePeriod: month, amountPaise: 300000, remainingEligiblePaise: 300000 })];
    mockRemaining.set(`${FAMILY_ID}:cm-1`, 300000);
    const fundedDecision = await investmentService._resolveFundingDecision(
      { familyId: FAMILY_ID, userId: USER_ID, amountInvested: 250, operationType: 'create' },
      { ...fundingConfig(fundedSources, 25000), idempotencyKey: 'funded-key-debug', currentMonth: month }
    );
    assert.strictEqual(fundedDecision.approved, true, `current-month funding decision is approved (${fundedDecision.status}: ${fundedDecision.reason || 'no reason'}; allocation=${JSON.stringify(fundedDecision.preview && fundedDecision.preview.allocation)})`);
    const funded = await investmentService.createInvestment({
      familyId: FAMILY_ID, userId: USER_ID, investmentName: 'Funded', category: 'MutualFund',
      amountInvested: 250, currentValue: 250, frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z',
      idempotencyKey: 'funded-key',
      fundingConfig: { ...fundingConfig(fundedSources, 25000), idempotencyKey: 'funded-key', currentMonth: month }
    });
    assert.ok(funded._id, 'funded investment succeeds only after ledger append');
    assert.strictEqual(ledgerEntries.length, 1, 'single-source funding appends one consumption entry');
    assert.strictEqual(String(ledgerEntries[0].investmentId), String(funded._id), 'consumption references created investment');

    ledgerFailure = true;
    let failedError;
    try {
      await investmentService.createInvestment({
        familyId: FAMILY_ID, userId: USER_ID, investmentName: 'Append failure', category: 'Stocks',
        amountInvested: 100, currentValue: 100, frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z',
        idempotencyKey: 'append-failure-key',
        fundingConfig: { ...fundingConfig(fundedSources, 10000), idempotencyKey: 'append-failure-key', currentMonth: month }
      });
    } catch (error) {
      failedError = error;
    }
    assert.ok(failedError, 'ledger append failure is returned to caller');
    assert.ok(failedError.fundingOperation, 'failed operation metadata is attached');
    assert.strictEqual(failedError.fundingOperation.state, 'FAILED', 'operation state is explicitly failed');
    assert.ok(failedError.fundingOperation.investmentId, 'failed operation retains investment ID for recovery');

    ledgerFailure = false;
    const operation = investmentService.fundingOperationRepository.get(FAMILY_ID, 'append-failure-key');
    assert.strictEqual(operation.state, 'FAILED', 'failed operation remains identifiable');

    const retryPayload = {
      familyId: FAMILY_ID, userId: USER_ID, investmentName: 'Append failure retry', category: 'Stocks',
      amountInvested: 100, currentValue: 100, frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z',
      idempotencyKey: 'append-failure-key',
      fundingConfig: { ...fundingConfig(fundedSources, 10000), idempotencyKey: 'append-failure-key', currentMonth: month }
    };

    const retry = await investmentService.createInvestment(retryPayload);
    assert.ok(retry._id, 'retry reuses existing recoverable operation lifecycle');
    assert.strictEqual(ledgerEntries.filter((entry) => String(entry.idempotencyKey).startsWith('append-failure-key:')).length, 1, 'retry appends exactly one consumption entry');

    await assert.rejects(
      () => investmentService.createInvestment({ ...retryPayload, investmentName: 'Sequential duplicate' }),
      /already been processed|Idempotency/i,
      'sequential duplicate key is rejected'
    );

    const concurrentKey = 'concurrent-identical';
    const concurrentPayload = {
      familyId: FAMILY_ID, userId: USER_ID, investmentName: 'Concurrent identical', category: 'Stocks',
      amountInvested: 80, currentValue: 80, frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z',
      idempotencyKey: concurrentKey,
      fundingConfig: { ...fundingConfig(fundedSources, 8000), idempotencyKey: concurrentKey }
    };
    const concurrentResults = await Promise.allSettled([
      investmentService.createInvestment({ ...concurrentPayload }),
      investmentService.createInvestment({ ...concurrentPayload })
    ]);
    assert.strictEqual(concurrentResults.filter((result) => result.status === 'fulfilled').length, 1, 'in-memory lock allows only one identical concurrent operation to complete');

    const lowBalanceSources = [source({ sourceId: 'shared-source', amountPaise: 10000, remainingEligiblePaise: 10000, consumedPaise: 0 })];
    mockRemaining.set(`${FAMILY_ID}:shared-source`, 10000);
    const firstKey = 'shared-balance-a';
    const secondKey = 'shared-balance-b';
    const baseA = {
      familyId: FAMILY_ID, userId: USER_ID, category: 'Stocks', amountInvested: 70, currentValue: 70,
      frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z', investmentName: 'Shared A', idempotencyKey: firstKey,
      fundingConfig: { ...fundingConfig(lowBalanceSources, 7000), idempotencyKey: firstKey, currentMonth: month }
    };
    const baseB = {
      familyId: FAMILY_ID, userId: USER_ID, category: 'Stocks', amountInvested: 70, currentValue: 70,
      frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z', investmentName: 'Shared B', idempotencyKey: secondKey,
      fundingConfig: { ...fundingConfig(lowBalanceSources, 7000), idempotencyKey: secondKey, currentMonth: month }
    };
    const sharedResults = await Promise.allSettled([
      investmentService.createInvestment(baseA),
      investmentService.createInvestment(baseB)
    ]);
    assert.strictEqual(sharedResults.filter((result) => result.status === 'fulfilled').length <= 1, true, 'different keys cannot both consume the same mock balance');

    const originalFind = Investment.find;
    const parent = {
      _id: 'parent-1', familyId: FAMILY_ID, userId: USER_ID, investmentName: 'Parent', category: 'Stocks',
      amountInvested: 500, currentValue: 500, frequency: 'Monthly', purchaseDate: '2026-10-01T00:00:00Z',
      async save() { return this; },
      toObject() { return { _id: this._id, familyId: this.familyId, userId: this.userId, investmentName: this.investmentName, category: this.category, amountInvested: this.amountInvested, currentValue: this.currentValue, frequency: this.frequency, purchaseDate: this.purchaseDate }; }
    };
    Investment.findOne = async () => parent;

    const duplicate = await investmentService.duplicateInvestment('507f1f77bcf86cd799439099', FAMILY_ID, USER_ID, {
      idempotencyKey: 'duplicate-funded-key',
      fundingConfig: fundingConfig(fundedSources, 50000)
    });
    assert.ok(duplicate._id, 'duplicate investment is funded through shared create workflow');

    const contribution = await investmentService.addContribution('507f1f77bcf86cd799439099', FAMILY_ID, USER_ID, {
      amountInvested: 50,
      idempotencyKey: 'contribution-funded-key',
      fundingConfig: fundingConfig(fundedSources, 5000)
    });
    assert.ok(contribution._id, 'contribution creates a child investment through shared workflow');

    const priorOnlySnapshot = snapshot([
      source({ sourceId: 'prior-confirm', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-10T00:00:00Z', amountPaise: 30000, remainingEligiblePaise: 30000 })
    ]);
    const priorPreview = buildFundingPreview({ requestedAmountPaise: 20000, snapshot: priorOnlySnapshot, currentMonth: month });

    const confirmationRequired = await investmentService._resolveFundingDecision(
      { familyId: FAMILY_ID, userId: USER_ID, amountInvested: 200, operationType: 'create' },
      { snapshot: priorOnlySnapshot, familyMembership: { role: 'owner', userId: USER_ID }, preview: priorPreview, currentMonth: month, historicalConfirmation: false }
    );
    assert.strictEqual(confirmationRequired.status, 'CONFIRMATION_REQUIRED', 'previous-period funding requires explicit confirmation');

    const confirmationAccepted = await investmentService._resolveFundingDecision(
      { familyId: FAMILY_ID, userId: USER_ID, amountInvested: 200, operationType: 'create' },
      { snapshot: priorOnlySnapshot, familyMembership: { role: 'owner', userId: USER_ID }, preview: priorPreview, currentMonth: month, historicalConfirmation: true }
    );
    assert.strictEqual(confirmationAccepted.approved, true, 'owner can confirm previous-period funding');

    await assert.rejects(
      () => investmentService._resolveFundingDecision(
        { familyId: FAMILY_ID, userId: USER_ID, amountInvested: 200, operationType: 'create' },
        { snapshot: priorOnlySnapshot, familyMembership: { role: 'owner', userId: USER_ID }, preview: { ...priorPreview, snapshotFingerprint: 'tampered' }, currentMonth: month, historicalConfirmation: true }
      ),
      /stale|changed|fingerprint/i,
      'tampered preview fingerprint is rejected'
    );

    await assert.rejects(
      () => investmentService._resolveFundingDecision(
        { familyId: FAMILY_ID, userId: USER_ID, amountInvested: 200, operationType: 'create' },
        { snapshot: priorOnlySnapshot, familyMembership: { role: 'owner', userId: USER_ID }, preview: { ...priorPreview, expiresAt: new Date(Date.now() - 60000).toISOString() }, currentMonth: month, historicalConfirmation: true }
      ),
      /expired/i,
      'expired preview is rejected'
    );

    const multiSources = [
      source({ sourceId: 'current-source', sourcePeriod: month, amountPaise: 10000, remainingEligiblePaise: 10000 }),
      source({ sourceId: 'earlier-a', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-10T00:00:00Z', amountPaise: 15000, remainingEligiblePaise: 15000 }),
      source({ sourceId: 'earlier-b', sourcePeriod: '2026-08', verifiedSourceStartDate: '2026-08-10T00:00:00Z', amountPaise: 20000, remainingEligiblePaise: 20000 })
    ];
    mockRemaining.set(`${FAMILY_ID}:current-source`, 10000);
    mockRemaining.set(`${FAMILY_ID}:earlier-a`, 15000);
    mockRemaining.set(`${FAMILY_ID}:earlier-b`, 20000);
    const multiConfig = fundingConfig(multiSources, 40000, 'owner', { idempotencyKey: 'multi-source-key', currentMonth: month, historicalConfirmation: true });
    const beforeLedgerCount = ledgerEntries.length;
    const multi = await investmentService.createInvestment({
      familyId: FAMILY_ID, userId: USER_ID, investmentName: 'Multi source', category: 'Stocks',
      amountInvested: 400, currentValue: 400, frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z',
      idempotencyKey: 'multi-source-key', fundingConfig: multiConfig
    });
    assert.ok(multi._id, 'multiple-source funded investment succeeds');
    const added = ledgerEntries.slice(beforeLedgerCount);
    assert.strictEqual(added.length, 3, 'multiple source allocation creates one entry per source line');

    const remainingBySource = new Map();
    for (const entry of added) {
      remainingBySource.set(entry.sourceId, entry.amountPaise);
    }
    assert.strictEqual(mockRemaining.get(`${FAMILY_ID}:earlier-b`), 0, 'earlier-b remaining balance is zero after consuming 20000 paise');

    await assert.rejects(
      () => investmentService.createInvestment({
        familyId: FAMILY_ID, userId: USER_ID, investmentName: 'No duplicate retry', category: 'Stocks',
        amountInvested: 400, currentValue: 400, frequency: 'OneTime', purchaseDate: '2026-10-05T00:00:00Z',
        idempotencyKey: 'multi-source-key', fundingConfig: multiConfig
      }),
      /already been processed|Idempotency/i,
      'retry cannot append duplicate consumption entries'
    );

    process.env.INVESTMENT_FUNDING_ENABLED = 'false';
    const disabledDuplicate = await investmentService.duplicateInvestment('507f1f77bcf86cd799439099', FAMILY_ID, USER_ID, {});
    assert.ok(disabledDuplicate._id, 'duplicate remains legacy-compatible when disabled');
    const disabledContribution = await investmentService.addContribution('507f1f77bcf86cd799439099', FAMILY_ID, USER_ID, { amountInvested: 25 });
    assert.ok(disabledContribution._id, 'contribution remains legacy-compatible when disabled');

    Investment.find = originalFind;
    console.log('investment funding local integration tests passed');
  } finally {
    process.env.INVESTMENT_FUNDING_ENABLED = 'false';
    Investment.prototype.save = originalSave;
    Investment.prototype.populate = originalPopulate;
    FundingLedgerRepository.prototype.findByIdempotencyKey = originalFindKey;
    FundingLedgerRepository.prototype.createEntry = originalCreateEntry;
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
