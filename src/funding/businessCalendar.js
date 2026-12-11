const BUSINESS_TIMEZONE = 'Asia/Kolkata';

function monthBucketFromDate(dateValue, timezone = BUSINESS_TIMEZONE) {
  const value = new Date(dateValue);
  if (Number.isNaN(value.getTime())) {
    throw new Error('Invalid date value');
  }

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit'
  });

  const parts = formatter.formatToParts(value);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }

  const year = Number(map.year || 0);
  const month = Number(map.month || 1);
  return `${year}-${String(month).padStart(2, '0')}`;
}

function currentBusinessMonth(now = new Date(), timezone = BUSINESS_TIMEZONE) {
  return monthBucketFromDate(now, timezone);
}

function comparePeriodKeys(a, b) {
  if (!a || !b) return 0;
  return String(a).localeCompare(String(b));
}

function isCurrentPeriod(sourcePeriod, currentMonth) {
  return String(sourcePeriod) === String(currentMonth);
}

function isPriorPeriod(sourcePeriod, currentMonth) {
  return Boolean(sourcePeriod && currentMonth && String(sourcePeriod) < String(currentMonth));
}

function isFuturePeriod(sourcePeriod, currentMonth) {
  return Boolean(sourcePeriod && currentMonth && String(sourcePeriod) > String(currentMonth));
}

module.exports = {
  BUSINESS_TIMEZONE,
  monthBucketFromDate,
  currentBusinessMonth,
  comparePeriodKeys,
  isCurrentPeriod,
  isPriorPeriod,
  isFuturePeriod
};
