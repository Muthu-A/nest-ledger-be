const { buildFundingPreview } = require('../funding/preview');
const { currentBusinessMonth } = require('../funding/businessCalendar');
const { rejectInvalidPaisa, toPaisa } = require('../funding/money');
const { ENTRY_TYPES } = require('../models/FundingLedgerEntry');

function getFeatureFlagValue(env = process.env) {
  const value = env.INVESTMENT_FUNDING_ENABLED ?? env.ENABLE_INVESTMENT_FUNDING ?? env.FUNDING_ENABLED ?? 'false';
  return String(value).trim().toLowerCase();
}

function isInvestmentFundingEnabled(env = process.env) {
  const value = getFeatureFlagValue(env);
  return value === 'true' || value === '1' || value === 'yes';
}

function normalizePreviewFingerprint(preview) {
  if (!preview || typeof preview !== 'object') return null;
  return preview.snapshotFingerprint || preview.fingerprint || null;
}

function normalizeMembershipRole(role) {
  return (role || 'viewer').toString().trim().toLowerCase();
}

function isHistoricalFundingAuthorized(familyMembership) {
  const role = normalizeMembershipRole(familyMembership && familyMembership.role ? familyMembership.role : 'viewer');
  return role === 'owner' || role === 'editor';
}

async function resolveSnapshot({ snapshot, snapshotProvider, familyId } = {}) {
  if (snapshot !== undefined && snapshot !== null) {
    return snapshot;
  }

  if (typeof snapshotProvider === 'function') {
    const providerValue = await snapshotProvider();
    if (providerValue !== undefined && providerValue !== null) {
      return providerValue;
    }
  }

  if (familyId) {
    return { familyId, sources: [] };
  }

  return null;
}

function normalizeIdempotencyKey(value) {
  if (value === undefined || value === null || value === '') return null;
  return String(value).trim();
}

async function validateInvestmentFunding({
  familyId,
  amountInvested,
  snapshot,
  snapshotProvider,
  requesterUserId,
  familyMembership,
  currentMonth = currentBusinessMonth(),
  previewWindowMs = 15 * 60 * 1000,
  preview,
  previewVersion = 1,
  idempotencyKey,
  historicalConfirmation = false
} = {}) {
  if (!isInvestmentFundingEnabled()) {
    return {
      enabled: false,
      status: 'DISABLED',
      approved: false,
      skipped: true,
      reason: 'Investment funding is disabled by default.'
    };
  }

  if (!familyId) {
    throw new Error('familyId is required for investment funding validation');
  }

  const requestedPaise = toPaisa(amountInvested, { allowZero: false });
  const resolvedSnapshot = await resolveSnapshot({ snapshot, snapshotProvider, familyId });
  if (!resolvedSnapshot || typeof resolvedSnapshot !== 'object') {
    throw new Error('Funding snapshot must be provided when investment funding is enabled');
  }

  if (!resolvedSnapshot.familyId) {
    resolvedSnapshot.familyId = String(familyId);
  }

  if (String(resolvedSnapshot.familyId) !== String(familyId)) {
    throw new Error('Funding snapshot familyId does not match the request family');
  }

  const fundingPreview = buildFundingPreview({
    requestedAmountPaise: requestedPaise,
    snapshot: resolvedSnapshot,
    currentMonth,
    previewWindowMs,
    previewVersion
  });

  if (fundingPreview.status !== 'APPROVED') {
    const firstError = fundingPreview.errors && fundingPreview.errors[0]
      ? fundingPreview.errors[0].message
      : 'Funding preview rejected';
    return {
      enabled: true,
      approved: false,
      status: 'REJECTED',
      preview: fundingPreview,
      reason: firstError,
      requiresHistoricalApproval: fundingPreview.allocation.some((line) => String(line.sourcePeriod) !== String(currentMonth))
    };
  }

  const historicalAllocationRequired = fundingPreview.allocation.some((line) => String(line.sourcePeriod) !== String(currentMonth));

  if (historicalAllocationRequired && !isHistoricalFundingAuthorized(familyMembership)) {
    return {
      enabled: true,
      approved: false,
      status: 'REJECTED',
      preview: fundingPreview,
      reason: 'Historical funding requires owner/editor permissions.',
      requiresHistoricalApproval: true
    };
  }

  if (historicalAllocationRequired && historicalConfirmation !== true) {
    return {
      enabled: true,
      approved: false,
      status: 'CONFIRMATION_REQUIRED',
      preview: fundingPreview,
      reason: 'Explicit confirmation is required before using previous-period funding.',
      requiresHistoricalApproval: true
    };
  }

  if (preview) {
    const previewFingerprint = normalizePreviewFingerprint(preview);
    const currentFingerprint = fundingPreview.snapshotFingerprint;
    if (previewFingerprint && previewFingerprint !== currentFingerprint) {
      throw new Error('Funding preview is stale or changed');
    }
    if (preview.expiresAt && new Date(preview.expiresAt).getTime() < Date.now()) {
      throw new Error('Funding preview has expired');
    }
    if (preview.snapshotVersion !== undefined && preview.snapshotVersion !== fundingPreview.snapshotVersion) {
      throw new Error('Funding preview version mismatch');
    }
  }

  const normalizedIdempotencyKey = normalizeIdempotencyKey(idempotencyKey);

  return {
    enabled: true,
    approved: true,
    status: 'APPROVED',
    preview: fundingPreview,
    requiresHistoricalApproval: historicalAllocationRequired,
    allocation: fundingPreview.allocation,
    totalAllocatedPaise: fundingPreview.totalAllocatedPaise,
    familyId: String(familyId),
    requesterUserId: requesterUserId || null,
    idempotencyKey: normalizedIdempotencyKey,
    snapshotFingerprint: fundingPreview.snapshotFingerprint,
    snapshotVersion: fundingPreview.snapshotVersion,
    expiresAt: fundingPreview.expiresAt
  };
}

function createFundingConfirmation({
  familyId,
  amountInvested,
  snapshot,
  snapshotProvider,
  familyMembership,
  preview,
  currentMonth = currentBusinessMonth(),
  idempotencyKey,
  historicalConfirmation = false
} = {}) {
  return validateInvestmentFunding({
    familyId,
    amountInvested,
    snapshot,
    snapshotProvider,
    familyMembership,
    currentMonth,
    preview,
    idempotencyKey,
    historicalConfirmation
  });
}

async function applyFundingConsumption({
  familyId,
  investmentId,
  investmentReference,
  amountInvested,
  allocation,
  preview,
  snapshot,
  snapshotProvider,
  familyMembership,
  currentMonth = currentBusinessMonth(),
  idempotencyKey,
  ledgerRepository,
  requesterUserId,
  historicalConfirmation = false,
  createdAt = new Date()
} = {}) {
  if (!ledgerRepository || typeof ledgerRepository.createEntry !== 'function') {
    throw new Error('Funding ledger repository is required for consumption records');
  }

  if (!familyId) {
    throw new Error('familyId is required for funding consumption');
  }

  if (!investmentId && !investmentReference) {
    throw new Error('investmentId or investmentReference is required for funding consumption');
  }

  const confirmation = await createFundingConfirmation({
    familyId,
    amountInvested,
    snapshot,
    snapshotProvider,
    familyMembership,
    preview,
    currentMonth,
    idempotencyKey,
    historicalConfirmation
  });

  if (!confirmation || confirmation.status !== 'APPROVED') {
    const reason = confirmation && confirmation.reason ? confirmation.reason : 'Funding confirmation rejected';
    const error = new Error(reason);
    error.code = 'FUNDING_REJECTED';
    throw error;
  }

  const normalizedAllocation = Array.isArray(allocation) && allocation.length > 0 ? allocation : confirmation.allocation || [];
  const persisted = [];

  for (const line of normalizedAllocation) {
    const entry = {
      familyId,
      entryType: ENTRY_TYPES.FUNDING_CONSUMPTION,
      amountPaise: Number(line.allocatedPaise || 0),
      sourceId: line.sourceId,
      sourceLineageId: line.sourceId || String(investmentId || investmentReference || 'funding-consumption'),
      sourcePeriod: line.sourcePeriod || currentMonth,
      verifiedSourceStartDate: line.verifiedSourceStartDate || null,
      approvalTimestamp: new Date(createdAt),
      approvedBy: requesterUserId || familyMembership && familyMembership.userId || null,
      relatedEntryIds: [String(investmentId || investmentReference || 'funding-consumption')],
      investmentId: String(investmentId || investmentReference || ''),
      investmentReference: String(investmentId || investmentReference || ''),
      recordedAt: new Date(createdAt),
      idempotencyKey: normalizeIdempotencyKey(idempotencyKey)
        ? `${normalizeIdempotencyKey(idempotencyKey)}:${line.sourceId}:${line.allocatedPaise}`
        : `${String(familyId)}:${String(investmentId || investmentReference || 'funding')}:${line.sourceId}`,
      auditNote: `Funding consumed for investment ${String(investmentId || investmentReference || '')}`
    };

    const created = await ledgerRepository.createEntry(entry);
    persisted.push(created);
  }

  return {
    enabled: true,
    approved: true,
    ledgerEntries: persisted,
    allocation: normalizedAllocation,
    totalAllocatedPaise: confirmation.totalAllocatedPaise,
    familyId: String(familyId),
    idempotencyKey: normalizeIdempotencyKey(idempotencyKey),
    confirmation
  };
}

module.exports = {
  isInvestmentFundingEnabled,
  validateInvestmentFunding,
  createFundingConfirmation,
  applyFundingConsumption,
  getFeatureFlagValue
};
