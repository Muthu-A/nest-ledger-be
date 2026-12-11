const crypto = require('crypto');
const { currentBusinessMonth } = require('./businessCalendar');
const { allocateEligibleFunds, InsufficientFundsError } = require('./allocation');
const { validateSource, filterEligibleSources } = require('./eligibility');
const { rejectInvalidPaisa } = require('./money');

function canonicalizeSnapshot(value) {
  if (value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((entry) => canonicalizeSnapshot(entry));
  }

  if (typeof value !== 'object') {
    return value;
  }

  return Object.keys(value)
    .sort()
    .reduce((acc, key) => {
      acc[key] = canonicalizeSnapshot(value[key]);
      return acc;
    }, {});
}

function computeSnapshotFingerprint(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return null;
  }

  const canonical = JSON.stringify(canonicalizeSnapshot(snapshot));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function resolveSnapshot({ snapshot, snapshotProvider } = {}) {
  if (snapshot !== undefined && snapshot !== null) {
    return snapshot;
  }

  if (typeof snapshotProvider === 'function') {
    const provided = snapshotProvider();
    if (provided && typeof provided.then === 'function') {
      return provided;
    }
    if (provided === undefined || provided === null) {
      throw new Error('Funding preview snapshot provider returned no data');
    }
    return provided;
  }

  throw new Error('Funding preview snapshot is required');
}

function buildFundingPreview({
  requestedAmountPaise,
  snapshot,
  snapshotProvider,
  currentMonth = currentBusinessMonth(),
  previewWindowMs = 15 * 60 * 1000,
  previewVersion = 1
} = {}) {
  if (requestedAmountPaise === undefined || requestedAmountPaise === null) {
    throw new Error('Requested amount is required');
  }

  const requestedAmount = rejectInvalidPaisa(requestedAmountPaise, { allowZero: false });
  const resolvedSnapshot = resolveSnapshot({ snapshot, snapshotProvider });

  if (resolvedSnapshot && typeof resolvedSnapshot.then === 'function') {
    return resolvedSnapshot.then((snapshotValue) => buildFundingPreview({
      requestedAmountPaise: requestedAmount,
      snapshot: snapshotValue,
      currentMonth,
      previewWindowMs,
      previewVersion
    }));
  }

  if (!resolvedSnapshot || typeof resolvedSnapshot !== 'object') {
    throw new Error('Funding preview snapshot must be an object');
  }

  if (!resolvedSnapshot.familyId) {
    throw new Error('Funding preview familyId is required');
  }

  if (!Array.isArray(resolvedSnapshot.sources)) {
    throw new Error('Funding preview sources must be an array');
  }

  const snapshotFingerprint = computeSnapshotFingerprint(resolvedSnapshot);
  const rejectedSources = [];
  const outOfScopeSources = [];
  const eligibleSources = [];

  for (const source of resolvedSnapshot.sources) {
    if (!source || typeof source !== 'object') {
      rejectedSources.push({ sourceId: 'unknown', reasons: ['source entry must be an object'] });
      continue;
    }

    const sourceFamilyId = source.familyId === undefined || source.familyId === null ? null : String(source.familyId);
    const previewFamilyId = resolvedSnapshot.familyId === undefined || resolvedSnapshot.familyId === null ? null : String(resolvedSnapshot.familyId);
    if (sourceFamilyId && previewFamilyId && sourceFamilyId !== previewFamilyId) {
      outOfScopeSources.push({
        sourceId: source.sourceId || 'unknown',
        familyId: source.familyId,
        reasons: ['source familyId does not match preview familyId']
      });
      continue;
    }

    if (sourceFamilyId && previewFamilyId && sourceFamilyId !== previewFamilyId) {
      continue;
    }

    const validation = validateSource(source, currentMonth);
    if (!validation.valid) {
      rejectedSources.push({
        sourceId: source.sourceId || 'unknown',
        sourcePeriod: source.sourcePeriod || null,
        reasons: validation.reasons
      });
      continue;
    }

    eligibleSources.push(source);
  }

  const filteredEligibleSources = filterEligibleSources(eligibleSources, currentMonth);
  const preview = {
    familyId: resolvedSnapshot.familyId,
    businessMonth: currentMonth,
    requestedAmountPaise: requestedAmount,
    totalRequestedPaise: requestedAmount,
    totalEligiblePaise: 0,
    totalAllocatedPaise: 0,
    allocation: [],
    rejectedSources,
    outOfScopeSources,
    status: 'REJECTED',
    createdAt: new Date().toISOString(),
    snapshotFingerprint,
    snapshotVersion: previewVersion,
    previewPolicy: 'read-only',
    expiresAt: new Date(Date.now() + previewWindowMs).toISOString(),
    previewWindowMs,
    guarantee: 'No funds are reserved, deducted, or consumed during preview.',
    errors: []
  };

  try {
    const allocationResult = allocateEligibleFunds(requestedAmount, filteredEligibleSources, currentMonth);
    preview.totalEligiblePaise = allocationResult.totalEligiblePaise;
    preview.totalAllocatedPaise = allocationResult.totalAllocatedPaise;
    preview.allocation = allocationResult.allocation;
    preview.status = 'APPROVED';
    preview.errors = [];
    return preview;
  } catch (error) {
    if (error instanceof InsufficientFundsError) {
      preview.totalEligiblePaise = filteredEligibleSources.reduce((sum, source) => {
        const remaining = source.remainingEligiblePaise !== undefined && source.remainingEligiblePaise !== null
          ? Number(source.remainingEligiblePaise)
          : Math.max(0, Number(source.amountPaise || 0) - Number(source.consumedPaise || 0));
        return sum + remaining;
      }, 0);
      preview.errors = [{
        code: 'INSUFFICIENT_ELIGIBLE_FUNDS',
        message: error.message
      }];
      preview.status = 'REJECTED';
      return preview;
    }

    throw error;
  }
}

module.exports = {
  buildFundingPreview,
  canonicalizeSnapshot,
  computeSnapshotFingerprint,
  resolveSnapshot
};
