const assert = require('assert');
const { currentBusinessMonth } = require('../../src/funding/businessCalendar');
const { allocateEligibleFunds, InsufficientFundsError } = require('../../src/funding/allocation');
const { filterEligibleSources, validateSource } = require('../../src/funding/eligibility');
const { FundingLedger, ENTRY_TYPES } = require('../../src/funding/ledger');
const { toPaisa, rejectInvalidMoney } = require('../../src/funding/money');

const currentMonth = currentBusinessMonth(new Date('2026-10-15T12:00:00Z'));

function makeSource(overrides = {}) {
  return {
    familyId: 'fam-1',
    sourceId: 'src-100',
    sourceType: 'SOURCE_CREDIT',
    sourcePeriod: currentMonth,
    verifiedSourceStartDate: '2026-10-02T00:00:00.000Z',
    approvalTimestamp: '2026-10-03T00:00:00.000Z',
    approvedBy: 'user-1',
    amountPaise: 100000,
    remainingEligiblePaise: 100000,
    consumedPaise: 0,
    recordedAt: '2026-10-04T00:00:00.000Z',
    ...overrides
  };
}

function run() {
  // money validation
  assert.strictEqual(toPaisa('123.45'), 12345, 'string decimal converts to paise');
  assert.strictEqual(toPaisa(123.45), 12345, 'number decimal converts to paise');
  assert.strictEqual(toPaisa('0.01'), 1, 'small positive amount is converted to paise');
  assert.strictEqual(toPaisa('0.00'), 0, 'zero is allowed when permitted');
  assert.throws(() => rejectInvalidMoney('123.456'), /more than two decimal places|Malformed money value/, 'rejects >2dp');
  assert.throws(() => rejectInvalidMoney('NaN'), /Money value must be finite/, 'rejects NaN');
  assert.throws(() => rejectInvalidMoney('-1'), /cannot be negative/, 'rejects negatives');
  assert.throws(() => rejectInvalidMoney('Infinity'), /must be finite/, 'rejects Infinity');
  assert.throws(() => toPaisa(Number.MAX_SAFE_INTEGER), /Money value exceeds safe integer range|exceeds safe integer range/, 'rejects safe-integer overflow');
  assert.throws(() => rejectInvalidMoney('1.234'), /more than two decimal places|Malformed money value/, 'rejects unsupported precision');

  // business calendar basics
  assert.strictEqual(currentBusinessMonth(new Date('2026-10-15T12:00:00Z')), '2026-10', 'current month in Asia/Kolkata');
  assert.strictEqual(currentBusinessMonth(new Date('2026-04-01T00:30:00+05:30')), '2026-04', 'month boundary remains stable in Asia/Kolkata');
  assert.strictEqual(currentBusinessMonth(new Date('2026-12-31T19:00:00Z')), '2027-01', 'year rollover in Asia/Kolkata');
  assert.throws(() => currentBusinessMonth(new Date('not-a-date')), /Invalid date value/, 'invalid date rejected');
  const malformedPeriodCheck = validateSource({ ...makeSource(), sourcePeriod: '2026-1' }, currentMonth);
  assert.strictEqual(malformedPeriodCheck.valid, false, 'malformed period rejected');
  assert.ok(malformedPeriodCheck.reasons.includes('sourcePeriod must be YYYY-MM'), 'malformed period is explicitly reported');

  // source validation
  const validSource = makeSource();
  const validCheck = validateSource(validSource, currentMonth);
  assert.strictEqual(validCheck.valid, true, 'valid source should pass');

  const futureSource = makeSource({ sourceId: 'future-src', sourcePeriod: '2026-11', verifiedSourceStartDate: '2026-11-01T00:00:00.000Z' });
  const futureCheck = validateSource(futureSource, currentMonth);
  assert.strictEqual(futureCheck.valid, false, 'future source rejected');

  const ambiguousSource = makeSource({ sourceId: 'ambiguous-src', sourcePeriod: '2026-10', verifiedSourceStartDate: '2026-10-15T00:00:00.000Z', ambiguousEvidence: true });
  const ambiguousCheck = validateSource(ambiguousSource, currentMonth);
  assert.strictEqual(ambiguousCheck.valid, false, 'ambiguous source rejected');

  const mismatchSource = makeSource({
    sourceId: 'mismatch-src',
    sourcePeriod: '2026-09',
    verifiedSourceStartDate: '2026-10-20T00:00:00.000Z'
  });
  assert.strictEqual(validateSource(mismatchSource, currentMonth).valid, false, 'sourcePeriod/verifiedStart mismatch is rejected');

  const crossFamilySource = makeSource({ sourceId: 'cross-family', familyId: 'fam-999' });
  assert.strictEqual(validateSource(crossFamilySource, currentMonth).valid, true, 'family validation is not applied at source validation time');

  // current month first allocation
  const currentMonthSource = makeSource({ sourceId: 'cm1', sourcePeriod: currentMonth, remainingEligiblePaise: 30000, amountPaise: 30000, consumedPaise: 0 });
  const earlierSource = makeSource({ sourceId: 'p1', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-15T00:00:00.000Z', amountPaise: 20000, remainingEligiblePaise: 20000, consumedPaise: 0 });
  const result = allocateEligibleFunds(25000, [currentMonthSource, earlierSource], currentMonth);
  assert.strictEqual(result.totalAllocatedPaise, 25000, 'requested amount allocated');
  assert.strictEqual(result.allocation[0].sourceId, 'cm1', 'current month source allocated first');

  // earlier-period ordering by source start date then identifier
  const earlierA = makeSource({ sourceId: 'src-b', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-27T00:00:00.000Z', amountPaise: 25000, remainingEligiblePaise: 25000, consumedPaise: 0 });
  const earlierB = makeSource({ sourceId: 'src-a', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-15T00:00:00.000Z', amountPaise: 25000, remainingEligiblePaise: 25000, consumedPaise: 0 });
  const ordered = filterEligibleSources([earlierA, earlierB], currentMonth);
  assert.strictEqual(ordered[0].sourceId, 'src-a', 'earlier source date ordering');
  assert.strictEqual(ordered[1].sourceId, 'src-b', 'tie-breaker by source ID');

  // no fixed historical lookback limit means older eligible period still counted
  const oldSource = makeSource({ sourceId: 'old-1', sourcePeriod: '2025-01', verifiedSourceStartDate: '2025-01-10T00:00:00.000Z', amountPaise: 50000, remainingEligiblePaise: 50000, consumedPaise: 0 });
  const noLimitResult = allocateEligibleFunds(40000, [oldSource], currentMonth);
  assert.strictEqual(noLimitResult.totalAllocatedPaise, 40000, 'older eligible source can fund without fixed lookback');

  // insufficient funds rejects whole request
  assert.throws(() => allocateEligibleFunds(30001, [makeSource({ remainingEligiblePaise: 30000, amountPaise: 30000 })], currentMonth), InsufficientFundsError, 'insufficient funds rejected');

  // partial source consumption across separate investments
  const partialSource = makeSource({ sourceId: 'partial-1', amountPaise: 20000, remainingEligiblePaise: 12000, consumedPaise: 8000 });
  const partialResult = allocateEligibleFunds(12000, [partialSource], currentMonth);
  assert.strictEqual(partialResult.totalAllocatedPaise, 12000, 'partial source consumed exactly remaining remainder');

  // duplicate/overlap detection should reject source entitlements
  const duplicate = makeSource({ sourceId: 'dup-a', duplicateOfSourceId: 'src-100', amountPaise: 5000, remainingEligiblePaise: 5000 });
  const overlap = makeSource({ sourceId: 'ov-a', overlapWithSourceId: 'src-100', amountPaise: 5000, remainingEligiblePaise: 5000 });
  assert.strictEqual(validateSource(duplicate, currentMonth).valid, false, 'duplicate source rejected');
  assert.strictEqual(validateSource(overlap, currentMonth).valid, false, 'overlap source rejected');

  // carry-forward does not create money
  const carryForwardEntry = {
    id: 'entry-carry-1',
    familyId: 'fam-1',
    sourceId: 'carry-src',
    sourceLineageId: 'lineage-1',
    entryType: ENTRY_TYPES.SOURCE_CARRY_FORWARD,
    amountPaise: 0,
    sourcePeriod: currentMonth,
    verifiedSourceStartDate: '2026-10-20T00:00:00.000Z',
    approvalTimestamp: '2026-10-21T00:00:00.000Z',
    approvedBy: 'user-1',
    carryForwardOfSourceId: 'src-origin',
    recordedAt: '2026-10-21T00:00:00.000Z'
  };
  const ledger = new FundingLedger();
  ledger.append(carryForwardEntry);
  assert.strictEqual(ledger.entries[0].amountPaise, 0, 'carry-forward preserves source identity without creating money');
  assert.strictEqual(ledger.getTotalForType(ENTRY_TYPES.SOURCE_CARRY_FORWARD), 0, 'carry-forward adds no spendable amount');

  // supersession does not double count remainder
  const replacementSource = makeSource({ sourceId: 'sup-2', sourcePeriod: currentMonth, amountPaise: 40000, remainingEligiblePaise: 40000, supersededBySourceId: 'sup-1' });
  assert.strictEqual(validateSource(replacementSource, currentMonth).valid, false, 'superseded source is not independently eligible');

  // returned cash counted once when approved
  const approvedReturnedCash = {
    id: 'cash-1',
    familyId: 'fam-1',
    sourceId: 'returned-cash-1',
    sourceLineageId: 'lineage-returned',
    entryType: ENTRY_TYPES.RETURNED_CASH,
    amountPaise: 50000,
    sourcePeriod: currentMonth,
    verifiedSourceStartDate: '2026-10-20T00:00:00.000Z',
    approvalTimestamp: '2026-10-21T00:00:00.000Z',
    approvedBy: 'user-1',
    recordedAt: '2026-10-21T00:00:00.000Z'
  };
  const returnedLedger = new FundingLedger([approvedReturnedCash]);
  assert.strictEqual(returnedLedger.getTotalForType(ENTRY_TYPES.RETURNED_CASH), 50000, 'approved returned cash counts once');

  // Example G regression scenario compatibility
  const replacement = makeSource({ sourceId: 'g-1', amountPaise: 40000, remainingEligiblePaise: 40000, consumedPaise: 0, sourcePeriod: currentMonth });
  const returnedCash = makeSource({ sourceId: 'cash-g', amountPaise: 50000, remainingEligiblePaise: 50000, consumedPaise: 0, sourcePeriod: currentMonth, sourceType: 'RETURNED_CASH' });
  const gResult = allocateEligibleFunds(45000, [replacement, returnedCash], currentMonth);
  assert.strictEqual(gResult.totalAllocatedPaise, 45000, 'Example G result is preserved');

  // Deterministic identity and append-only invariants
  const ledgerA = new FundingLedger();
  ledgerA.append({ id: 'e-1', familyId: 'fam-1', entryType: ENTRY_TYPES.SOURCE_CREDIT, amountPaise: 1000, sourceId: 'source-1', recordedAt: '2026-10-01T00:00:00.000Z' });
  const ledgerB = new FundingLedger();
  ledgerB.append({ id: 'e-1', familyId: 'fam-1', entryType: ENTRY_TYPES.SOURCE_CREDIT, amountPaise: 1000, sourceId: 'source-1', recordedAt: '2026-10-01T00:00:00.000Z' });
  assert.deepStrictEqual(ledgerA.getSnapshot(), ledgerB.getSnapshot(), 'append-only ledger snapshots are deterministic for identical inputs');

  console.log('funding-ledger-foundation tests passed');
}

try {
  run();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
