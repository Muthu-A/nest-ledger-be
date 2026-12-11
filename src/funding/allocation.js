const { filterEligibleSources } = require('./eligibility');
const { comparePeriodKeys, isCurrentPeriod } = require('./businessCalendar');

class InsufficientFundsError extends Error {
  constructor(message = 'Insufficient eligible funds') {
    super(message);
    this.name = 'InsufficientFundsError';
  }
}

function resolveRemainingEligible(source) {
  if (source.remainingEligiblePaise !== undefined && source.remainingEligiblePaise !== null) {
    return Number(source.remainingEligiblePaise);
  }                                   
  const consumed = Number(source.consumedPaise || 0);
  const total = Number(source.amountPaise || 0);
  return Math.max(0, total - consumed);
}

function allocateEligibleFunds(requestedPaise, sources, currentMonth) {
  if (!Number.isInteger(requestedPaise) || requestedPaise < 0) {
    throw new Error('Requested amount must be a non-negative integer paise');
  }

  if (requestedPaise === 0) {
    return { allocation: [], totalAllocatedPaise: 0, totalEligiblePaise: 0 };
  }

  const eligible = filterEligibleSources(sources, currentMonth);
  const ordered = [].concat(eligible);
  let totalEligible = 0;
  for (const source of ordered) {
    const remaining = resolveRemainingEligible(source);
    totalEligible += remaining;
  }

  if (totalEligible < requestedPaise) {
    throw new InsufficientFundsError('Requested amount exceeds total eligible funding');
  }

  const allocation = [];
  let remainingRequest = requestedPaise;

  for (const source of ordered) {
    const remaining = resolveRemainingEligible(source);
    if (remaining <= 0) continue;

    const toTake = Math.min(remaining, remainingRequest);
    if (toTake > 0) {
      allocation.push({
        sourceId: source.sourceId,
        sourcePeriod: source.sourcePeriod,
        verifiedSourceStartDate: source.verifiedSourceStartDate,
        allocatedPaise: toTake,
        sourceOrder: isCurrentPeriod(source.sourcePeriod, currentMonth) ? 0 : 1,
        sourceDateSortKey: new Date(source.verifiedSourceStartDate).getTime()
      });
      remainingRequest -= toTake;
    }

    if (remainingRequest === 0) break;
  }

  if (remainingRequest !== 0) {
    throw new InsufficientFundsError('Requested amount exceeds eligible funding after ordering');
  }

  return {
    allocation,
    totalAllocatedPaise: requestedPaise,
    totalEligiblePaise: totalEligible,
    currentMonth,
    ordering: ordered.map((source) => ({
      sourceId: source.sourceId,
      sourcePeriod: source.sourcePeriod,
      verifiedSourceStartDate: source.verifiedSourceStartDate
    }))
  };
}

module.exports = {
  InsufficientFundsError,
  allocateEligibleFunds,
  resolveRemainingEligible
};
