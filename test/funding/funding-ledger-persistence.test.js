const assert = require('assert');
const FundingLedgerEntryModel = require('../../src/models/FundingLedgerEntry');
const { FundingLedgerRepository, ENTRY_TYPES, normalizeEntryForCreate, buildPersistedPreviewSnapshotProvider } = require('../../src/services/fundingLedger.service');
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
  const validEntry = normalizeEntryForCreate({
    entryId: 'entry-valid-1',
    familyId: '507f1f77bcf86cd799439011',
    entryType: ENTRY_TYPES.SOURCE_CREDIT,
    amountPaise: 10000,
    sourceId: 'src-001',
    sourceLineageId: 'lineage-001',
    sourcePeriod: currentMonth,
    verifiedSourceStartDate: '2026-10-01T00:00:00.000Z',
    evidenceReference: 'invoice-1',
    approvalTimestamp: '2026-10-02T00:00:00.000Z',
    approvedBy: '507f1f77bcf86cd799439012',
    recordedAt: '2026-10-03T00:00:00.000Z'
  });

  assert.strictEqual(validEntry.entryType, ENTRY_TYPES.SOURCE_CREDIT, 'valid source entry accepted');
  assert.strictEqual(validEntry.amountPaise, 10000, 'integer paise preserved');

  assert.throws(() => normalizeEntryForCreate({
    entryId: 'bad-entry',
    familyId: '507f1f77bcf86cd799439011',
    entryType: ENTRY_TYPES.SOURCE_CARRY_FORWARD,
    amountPaise: 10,
    sourceId: 'carry-src',
    sourceLineageId: 'lineage-1',
    carriedForwardOfSourceId: 'origin-1',
    recordedAt: '2026-10-03T00:00:00.000Z'
  }), /SOURCE_CARRY_FORWARD amountPaise must be zero/, 'carry-forward amount zero enforced');

  const repo = new FundingLedgerRepository({ model: {
    create: async (doc) => doc,
    find: async () => [
      { ...validEntry, _id: 'doc-1', familyId: validEntry.familyId }
    ],
    sort: () => ({})
  } });

  const snapshot = await repo.getSnapshot({ familyId: validEntry.familyId });
  assert.strictEqual(snapshot.familyId, String(validEntry.familyId), 'family-scoped snapshot is stable');
  assert.ok(Array.isArray(snapshot.sources), 'snapshot sources are returned as array');

  const familyScopedRepo = new FundingLedgerRepository({
    model: {
      find: async ({ familyId }) => [
        { familyId: 'fam-1', sourceId: 'family-1-source', amountPaise: 9000, sourcePeriod: currentMonth, verifiedSourceStartDate: '2026-10-01T00:00:00.000Z', approvalTimestamp: '2026-10-02T00:00:00.000Z', approvedBy: 'user-1', recordedAt: '2026-10-03T00:00:00.000Z', entryId: 'family-1-entry', entryType: ENTRY_TYPES.SOURCE_CREDIT },
        { familyId: 'fam-2', sourceId: 'family-2-source', amountPaise: 10000, sourcePeriod: currentMonth, verifiedSourceStartDate: '2026-10-01T00:00:00.000Z', approvalTimestamp: '2026-10-02T00:00:00.000Z', approvedBy: 'user-2', recordedAt: '2026-10-03T00:00:00.000Z', entryId: 'family-2-entry', entryType: ENTRY_TYPES.SOURCE_CREDIT }
      ].filter((entry) => String(entry.familyId) === String(familyId))
    }
  });
  const crossFamilySnapshot = await familyScopedRepo.getSnapshot({ familyId: 'fam-1' });
  assert.deepStrictEqual(crossFamilySnapshot.sources.map((entry) => entry.familyId), ['fam-1'], 'family snapshots exclude cross-family entries');

  const provider = buildPersistedPreviewSnapshotProvider({ familyId: String(validEntry.familyId), repository: repo });
  const persistedSnapshot = await provider();
  const persistedPreview = buildFundingPreview({
    requestedAmountPaise: 5000,
    snapshot: persistedSnapshot,
    currentMonth
  });
  assert.strictEqual(persistedPreview.status, 'APPROVED', 'persisted snapshot preview remains deterministic and read-only');

  const asyncProviderPreview = await buildFundingPreview({
    requestedAmountPaise: 4000,
    snapshotProvider: async () => ({
      familyId: 'fam-1',
      sources: [
        makeSource({ sourceId: 'async-src', sourcePeriod: currentMonth, amountPaise: 5000, remainingEligiblePaise: 5000 })
      ]
    }),
    currentMonth
  });
  assert.strictEqual(asyncProviderPreview.status, 'APPROVED', 'async snapshot providers are awaited before previewing');

  const compositeIndex = FundingLedgerEntryModel.schema.indexes().find((indexDefinition) => {
    const key = indexDefinition[0] || {};
    return Object.keys(key).length === 4 && key.familyId === 1 && key.entryType === 1 && key.recordedAt === 1 && key.entryId === 1;
  });
  assert.ok(compositeIndex, 'family/date/type/entry composite index exists');
  assert.strictEqual(Boolean(compositeIndex[1] && compositeIndex[1].unique), false, 'composite family/date/type/index is non-unique');

  const idempotencyIndex = FundingLedgerEntryModel.schema.indexes().find((indexDefinition) => {
    const key = indexDefinition[0] || {};
    return key.familyId === 1 && key.idempotencyKey === 1;
  });
  assert.ok(idempotencyIndex, 'family-scoped idempotency index exists');
  assert.strictEqual(Boolean(idempotencyIndex[1] && idempotencyIndex[1].unique), true, 'family-scoped idempotency index remains unique');
  assert.strictEqual(Boolean(idempotencyIndex[1] && idempotencyIndex[1].sparse), true, 'family-scoped idempotency index remains sparse');

  assert.rejects(() => repo.updateEntry(), /append-only/i, 'unsupported update rejected');
  assert.rejects(() => repo.deleteEntry(), /append-only/i, 'unsupported delete rejected');

  const emptyRepo = new FundingLedgerRepository({ model: { create: async (doc) => doc, find: async () => [], sort: () => ({}) } });
  const emptySnapshot = await emptyRepo.getSnapshot({ familyId: 'fam-empty' });
  assert.deepStrictEqual(emptySnapshot.sources, [], 'empty family ledger returns empty source list');

  const previewFromSnapshot = buildFundingPreview({
    requestedAmountPaise: 20000,
    snapshot: {
      familyId: 'fam-1',
      sources: [
        makeSource({ sourceId: 'cm1', sourcePeriod: currentMonth, remainingEligiblePaise: 15000, amountPaise: 15000 }),
        makeSource({ sourceId: 'p1', sourcePeriod: '2026-09', verifiedSourceStartDate: '2026-09-15T00:00:00.000Z', amountPaise: 20000, remainingEligiblePaise: 20000 })
      ]
    },
    currentMonth
  });
  assert.strictEqual(previewFromSnapshot.status, 'APPROVED', 'snapshot-based preview remains compatible with model shape');

  const duplicate = new FundingLedgerEntryModel({
    entryId: 'entry-dup-1',
    familyId: '507f1f77bcf86cd799439011',
    entryType: ENTRY_TYPES.SOURCE_CREDIT,
    amountPaise: 2500,
    sourceId: 'src-dup',
    sourceLineageId: 'lineage-dup',
    sourcePeriod: currentMonth,
    verifiedSourceStartDate: '2026-10-06T00:00:00.000Z',
    evidenceReference: 'evidence-dup',
    approvalTimestamp: '2026-10-07T00:00:00.000Z',
    approvedBy: '507f1f77bcf86cd799439013',
    recordedAt: '2026-10-08T00:00:00.000Z',
    idempotencyKey: 'dup-1'
  });
  assert.strictEqual(duplicate.entryId, 'entry-dup-1', 'model preserves entry identity');
  assert.strictEqual(duplicate.amountPaise, 2500, 'numeric paise is stored as integer');

  console.log('funding-ledger-persistence tests passed');
}

try {
  run();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
