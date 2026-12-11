const assert = require('assert');
const { buildFundingPreview } = require('../../src/funding/preview');
const { currentBusinessMonth } = require('../../src/funding/businessCalendar');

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

async function run() {
  const snapshot = {
    familyId: 'fam-1',
    sources: [
      makeSource({ sourceId: 'cm1', sourcePeriod: currentMonth, remainingEligiblePaise: 30000, amountPaise: 30000 }),
      makeSource({ sourceId: 'p1', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-15T00:00:00.000Z', amountPaise: 20000, remainingEligiblePaise: 20000 }),
      makeSource({ sourceId: 'p2', sourcePeriod: '2026-08', verifiedSourceStartDate: '2026-08-06T00:00:00.000Z', amountPaise: 15000, remainingEligiblePaise: 15000 })
    ]
  };

  const preview = buildFundingPreview({ requestedAmountPaise: 25000, snapshot, currentMonth });
  assert.strictEqual(preview.status, 'APPROVED', 'current-period-first preview should allocate successfully');
  assert.strictEqual(preview.totalAllocatedPaise, 25000, 'preview allocates exact requested paise');
  assert.strictEqual(preview.allocation[0].sourceId, 'cm1', 'current-month source allocated first');
  assert.strictEqual(preview.allocation[0].allocatedPaise, 25000, 'preview allocation uses exact paise');

  const earlierSnapshot = {
    familyId: 'fam-1',
    sources: [
      makeSource({ sourceId: 'src-b', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-27T00:00:00.000Z', amountPaise: 25000, remainingEligiblePaise: 25000 }),
      makeSource({ sourceId: 'src-a', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-15T00:00:00.000Z', amountPaise: 25000, remainingEligiblePaise: 25000 })
    ]
  };
  const earlierPreview = buildFundingPreview({ requestedAmountPaise: 30000, snapshot: earlierSnapshot, currentMonth });
  assert.strictEqual(earlierPreview.allocation[0].sourceId, 'src-a', 'earlier-period ordering uses verified start date then stable source id');
  assert.strictEqual(earlierPreview.totalAllocatedPaise, 30000, 'earlier-period preview allocates exact amount');

  const futureSnapshot = {
    familyId: 'fam-1',
    sources: [makeSource({ sourceId: 'future-src', sourcePeriod: '2026-11', verifiedSourceStartDate: '2026-11-01T00:00:00.000Z' })]
  };
  const futurePreview = buildFundingPreview({ requestedAmountPaise: 1000, snapshot: futureSnapshot, currentMonth });
  assert.strictEqual(futurePreview.status, 'REJECTED', 'future-period sources are excluded');
  assert.ok(futurePreview.rejectedSources.some((entry) => entry.sourceId === 'future-src'), 'rejected future source is reported');

  const invalidSnapshot = {
    familyId: 'fam-1',
    sources: [
      makeSource({ sourceId: 'bad-date', verifiedSourceStartDate: 'not-a-date' }),
      makeSource({ sourceId: 'ambiguous', ambiguousEvidence: true }),
      makeSource({ sourceId: 'dup', duplicateOfSourceId: 'src-100' })
    ]
  };
  const invalidPreview = buildFundingPreview({ requestedAmountPaise: 1000, snapshot: invalidSnapshot, currentMonth });
  assert.strictEqual(invalidPreview.status, 'REJECTED', 'invalid sources should not preview a successful result');
  assert.ok(invalidPreview.rejectedSources.length >= 3, 'invalid sources are listed with reasons');

  const supersededSnapshot = {
    familyId: 'fam-1',
    sources: [
      makeSource({ sourceId: 'sup-1', sourcePeriod: currentMonth, amountPaise: 50000, remainingEligiblePaise: 50000 }),
      makeSource({ sourceId: 'sup-2', sourcePeriod: currentMonth, amountPaise: 40000, remainingEligiblePaise: 40000, supersededBySourceId: 'sup-1' })
    ]
  };
  const supersededPreview = buildFundingPreview({ requestedAmountPaise: 45000, snapshot: supersededSnapshot, currentMonth });
  assert.strictEqual(supersededPreview.status, 'APPROVED', 'valid supersession target remains funded');
  assert.strictEqual(supersededPreview.allocation[0].sourceId, 'sup-1', 'superseded source is excluded but replacement source remains eligible when valid');

  const insufficientSnapshot = {
    familyId: 'fam-1',
    sources: [makeSource({ sourceId: 'small', sourcePeriod: currentMonth, amountPaise: 30000, remainingEligiblePaise: 30000 })]
  };
  const insufficientPreview = buildFundingPreview({ requestedAmountPaise: 30001, snapshot: insufficientSnapshot, currentMonth });
  assert.strictEqual(insufficientPreview.status, 'REJECTED', 'insufficient funds should reject the entire preview');
  assert.deepStrictEqual(insufficientPreview.allocation, [], 'preview does not produce a partial successful allocation');

  const malformedSnapshot = {
    familyId: 'fam-1',
    sources: [makeSource({ sourceId: 'ok', sourcePeriod: currentMonth, amountPaise: 1000, remainingEligiblePaise: 1000 })]
  };
  assert.throws(() => buildFundingPreview({ requestedAmountPaise: '123.456', snapshot: malformedSnapshot, currentMonth }), /Paisa value must be an integer|more than two decimal places|Malformed/, 'malformed paise input is rejected');
  assert.throws(() => buildFundingPreview({ requestedAmountPaise: -1, snapshot: malformedSnapshot, currentMonth }), /cannot be negative|must be greater than zero/, 'negative paise input is rejected');
  assert.throws(() => buildFundingPreview({ requestedAmountPaise: 1000, snapshot: null, currentMonth }), /snapshot is required|must be an object/, 'missing snapshot rejected');

  const snapshotBefore = JSON.parse(JSON.stringify(snapshot));
  const previewForMutationCheck = buildFundingPreview({ requestedAmountPaise: 20000, snapshot, currentMonth });
  assert.deepStrictEqual(snapshot, snapshotBefore, 'input snapshot is preserved after preview');
  assert.strictEqual(previewForMutationCheck.totalAllocatedPaise, 20000, 'preview result totals remain exact');

  const samePreviewOne = buildFundingPreview({ requestedAmountPaise: 15000, snapshot, currentMonth });
  const samePreviewTwo = buildFundingPreview({ requestedAmountPaise: 15000, snapshot, currentMonth });
  assert.deepStrictEqual(samePreviewOne.allocation, samePreviewTwo.allocation, 'identical inputs produce identical allocation results');
  assert.strictEqual(samePreviewOne.status, 'APPROVED', 'same preview from same snapshot should still approve');

  const snapshotA = {
    familyId: 'fam-1',
    sources: [
      { ...makeSource({ sourceId: 'alpha', sourcePeriod: currentMonth, amountPaise: 45000, remainingEligiblePaise: 45000 }), x: 1 },
      { ...makeSource({ sourceId: 'beta', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-12T00:00:00.000Z', amountPaise: 20000, remainingEligiblePaise: 20000 }), y: 2 }
    ]
  };
  const snapshotB = {
    sources: [
      { ...makeSource({ sourceId: 'alpha', sourcePeriod: currentMonth, amountPaise: 45000, remainingEligiblePaise: 45000 }), x: 1 },
      { ...makeSource({ sourceId: 'beta', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-12T00:00:00.000Z', amountPaise: 20000, remainingEligiblePaise: 20000 }), y: 2 }
    ],
    familyId: 'fam-1'
  };
  const previewA = buildFundingPreview({ requestedAmountPaise: 15000, snapshot: snapshotA, currentMonth });
  const previewB = buildFundingPreview({ requestedAmountPaise: 15000, snapshot: snapshotB, currentMonth });
  assert.strictEqual(previewA.snapshotFingerprint, previewB.snapshotFingerprint, 'snapshot fingerprint is canonicalized independent of object-key insertion order');

  const mutatedSnapshot = JSON.parse(JSON.stringify(snapshot));
  mutatedSnapshot.sources[0].amountPaise = 60000;
  const mutatedFingerprint = buildFundingPreview({ requestedAmountPaise: 15000, snapshot: mutatedSnapshot, currentMonth }).snapshotFingerprint;
  assert.notStrictEqual(previewA.snapshotFingerprint, mutatedFingerprint, 'changing a source amount changes the snapshot fingerprint');

  const arrayOrderChangesFingerprint = buildFundingPreview({
    requestedAmountPaise: 15000,
    snapshot: {
      familyId: 'fam-1',
      sources: [
        { ...makeSource({ sourceId: 'beta', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-12T00:00:00.000Z', amountPaise: 20000, remainingEligiblePaise: 20000 }), y: 2 },
        { ...makeSource({ sourceId: 'alpha', sourcePeriod: currentMonth, amountPaise: 45000, remainingEligiblePaise: 45000 }), x: 1 }
      ]
    },
    currentMonth
  }).snapshotFingerprint;
  assert.notStrictEqual(previewA.snapshotFingerprint, arrayOrderChangesFingerprint, 'array order remains significant when canonicalizing snapshots');

  const foreignSourcePreview = buildFundingPreview({
    requestedAmountPaise: 1000,
    snapshot: {
      familyId: 'fam-1',
      sources: [
        makeSource({ sourceId: 'in-scope', sourcePeriod: currentMonth, amountPaise: 20000, remainingEligiblePaise: 20000 }),
        { ...makeSource({ sourceId: 'out-of-scope', familyId: 'fam-2', sourcePeriod: currentMonth, amountPaise: 20000, remainingEligiblePaise: 20000 }) }
      ]
    },
    currentMonth
  });
  assert.strictEqual(foreignSourcePreview.outOfScopeSources.length, 1, 'cross-family sources are excluded from preview eligibility');

  assert.throws(() => buildFundingPreview({ requestedAmountPaise: 0, snapshot, currentMonth }), /Paisa value must be greater than zero|must be greater than zero/, 'zero requested amount is rejected by preview contract');

  await assert.rejects(async () => {
    await buildFundingPreview({
      requestedAmountPaise: 1000,
      snapshotProvider: async () => { throw new Error('provider boom'); },
      currentMonth
    });
  }, /provider boom/, 'async snapshot provider rejection is surfaced');

  const asyncProviderReturnsObject = await buildFundingPreview({
    requestedAmountPaise: 1000,
    snapshotProvider: async () => ({ familyId: 'fam-1', sources: [makeSource({ sourceId: 'async-ok', sourcePeriod: currentMonth, amountPaise: 2000, remainingEligiblePaise: 2000 })] }),
    currentMonth
  });
  assert.strictEqual(asyncProviderReturnsObject.status, 'APPROVED', 'async providers are awaited and processed');

  console.log('funding-preview tests passed');
}


try {
  run();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
