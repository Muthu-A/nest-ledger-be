const { BUSINESS_TIMEZONE, isFuturePeriod, currentBusinessMonth } = require('./businessCalendar');

function normalizeDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function asIsoDate(value) {
  const date = normalizeDate(value);
  return date ? new Date(date).toISOString() : null;
}

function validateSource(source, currentMonth = currentBusinessMonth()) {
  if (!source || typeof source !== 'object') {
    return { valid: false, reasons: ['source is required'] };
  }

  const reasons = [];

  if (!source.familyId) reasons.push('familyId is required');
  if (!source.sourceId) reasons.push('sourceId is required');
  if (!source.verifiedSourceStartDate) reasons.push('verifiedSourceStartDate is required');
  if (!source.sourcePeriod) reasons.push('sourcePeriod is required');
  if (!source.approvedBy) reasons.push('approvedBy is required');
  if (source.amountPaise === undefined || source.amountPaise === null) reasons.push('amountPaise is required');
  if (source.amountPaise !== undefined && source.amountPaise !== null && !Number.isInteger(source.amountPaise)) {
    reasons.push('amountPaise must be an integer');
  }
  if (source.amountPaise !== undefined && source.amountPaise !== null && source.amountPaise < 0) {
    reasons.push('amountPaise cannot be negative');
  }

  const verifiedDate = normalizeDate(source.verifiedSourceStartDate);
  if (!verifiedDate) reasons.push('verifiedSourceStartDate is invalid');

  if (source.sourcePeriod && !/^\d{4}-\d{2}$/.test(String(source.sourcePeriod))) {
    reasons.push('sourcePeriod must be YYYY-MM');
  }

  if (source.sourcePeriod && isFuturePeriod(source.sourcePeriod, currentMonth)) {
    reasons.push('future-period source is ineligible');
  }

  if (!source.sourcePeriod || !source.verifiedSourceStartDate || !source.approvedBy) {
    reasons.push('source is not sufficiently specified for funding eligibility');
  }

  if (source.invalidatedAt || source.invalidatedBy || source.invalidatedReason) {
    reasons.push('source is explicitly invalidated');
  }

  if (source.supersededBySourceId) {
    reasons.push('source is superseded and not independently eligible');
  }

  if (source.duplicateOfSourceId) {
    reasons.push('source duplicates an existing source');
  }

  if (source.overlapWithSourceId) {
    reasons.push('source overlaps another approved source');
  }

  if (source.ambiguousEvidence === true) {
    reasons.push('source evidence is ambiguous');
  }

  if (source.sourcePeriod && source.verifiedSourceStartDate) {
    const actual = new Date(source.verifiedSourceStartDate);
    const actualBucket = `${actual.getFullYear()}-${String(actual.getMonth() + 1).padStart(2, '0')}`;
    if (String(source.sourcePeriod) !== actualBucket) {
      reasons.push('sourcePeriod does not align with verifiedSourceStartDate in Asia/Kolkata');
    }
  }

  return {
    valid: reasons.length === 0,
    reasons,
    businessTimezone: BUSINESS_TIMEZONE,
    sourcePeriod: source.sourcePeriod || null,
    verifiedSourceStartDate: asIsoDate(source.verifiedSourceStartDate),
    currentMonth
  };
}

function filterEligibleSources(sources, currentMonth = currentBusinessMonth()) {
  const normalized = Array.isArray(sources) ? sources : [];
  const eligible = normalized.filter((source) => {
    const result = validateSource(source, currentMonth);
    return result.valid;
  });

  return eligible.sort((a, b) => {
    const aCurrent = String(a.sourcePeriod) === String(currentMonth);
    const bCurrent = String(b.sourcePeriod) === String(currentMonth);
    if (aCurrent !== bCurrent) return aCurrent ? -1 : 1;

    const aDate = new Date(a.verifiedSourceStartDate).getTime();
    const bDate = new Date(b.verifiedSourceStartDate).getTime();
    if (aDate !== bDate) return aDate - bDate;

    return String(a.sourceId).localeCompare(String(b.sourceId));
  });
}

module.exports = {
  validateSource,
  filterEligibleSources,
  normalizeDate,
  asIsoDate
};
