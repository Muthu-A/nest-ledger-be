"use strict";

const PeriodValidationError = require("../errors/PeriodValidationError");

const TIME_ZONE = "Asia/Kolkata";
const ASIA_KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const REPORTING_MONTH_PATTERN = /^([0-9]{4})-(0[1-9]|1[0-2])$/;
const businessMonthFormatter = new Intl.DateTimeFormat("en-US-u-nu-latn", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit"
});

function validateDate(now) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new PeriodValidationError("INVALID_PERIOD");
  }
}

function validateCanonicalReportingMonth(month) {
  if (typeof month !== "string") {
    throw new PeriodValidationError("INVALID_PERIOD");
  }

  const match = REPORTING_MONTH_PATTERN.exec(month);
  if (!match || match[0] !== month) {
    throw new PeriodValidationError("INVALID_PERIOD");
  }

  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (year < 1000 || year > 9999) {
    throw new PeriodValidationError("INVALID_PERIOD");
  }

  return { month, year, monthNumber };
}

function getCurrentBusinessMonth(now) {
  validateDate(now);
  const parts = businessMonthFormatter.formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const currentMonth = `${year}-${month}`;
  validateCanonicalReportingMonth(currentMonth);
  return currentMonth;
}

function getPeriodStatus(month, now = new Date()) {
  validateDate(now);

  const reportingMonth =
    month === null || month === undefined
      ? getCurrentBusinessMonth(now)
      : validateCanonicalReportingMonth(month).month;
  const currentMonth = getCurrentBusinessMonth(now);

  if (reportingMonth > currentMonth) {
    throw new PeriodValidationError("FUTURE_PERIOD_NOT_ALLOWED");
  }

  return reportingMonth === currentMonth ? "current" : "historical";
}

function normalizeReportingMonth(month, now) {
  if (month === null || month === undefined) {
    return getCurrentBusinessMonth(now);
  }

  return validateCanonicalReportingMonth(month).month;
}

function parseReportingMonth(month, now = new Date()) {
  const reportingMonth = normalizeReportingMonth(month, now);
  getPeriodStatus(reportingMonth, now);
  return reportingMonth;
}

function getMonthStartUtc(month) {
  const { year, monthNumber } = validateCanonicalReportingMonth(month);
  return new Date(
    Date.UTC(year, monthNumber - 1, 1, 0, 0, 0, 0) -
      ASIA_KOLKATA_OFFSET_MS
  );
}

function getMonthEndExclusiveUtc(month) {
  const { year, monthNumber } = validateCanonicalReportingMonth(month);
  return new Date(
    Date.UTC(year, monthNumber, 1, 0, 0, 0, 0) -
      ASIA_KOLKATA_OFFSET_MS
  );
}

function getPreviousMonth(month) {
  const { year, monthNumber } = validateCanonicalReportingMonth(month);
  if (year === 1000 && monthNumber === 1) {
    return null;
  }

  if (monthNumber === 1) {
    return `${year - 1}-12`;
  }

  return `${year}-${String(monthNumber - 1).padStart(2, "0")}`;
}

function getYearToDateStartUtc(month) {
  const { year } = validateCanonicalReportingMonth(month);
  return new Date(
    Date.UTC(year, 0, 1, 0, 0, 0, 0) - ASIA_KOLKATA_OFFSET_MS
  );
}

function isCurrentBusinessMonth(month, now = new Date()) {
  return getPeriodStatus(month, now) === "current";
}

function isPartialPeriod(month, now = new Date()) {
  return getPeriodStatus(month, now) === "current";
}

function createPeriodRecord(month, status, previousPeriod) {
  const previousMonth = getPreviousMonth(month);
  return {
    month,
    timezone: TIME_ZONE,
    status,
    start: getMonthStartUtc(month),
    endExclusive: getMonthEndExclusiveUtc(month),
    previousMonth,
    previousPeriod,
    yearToDateStart: getYearToDateStartUtc(month)
  };
}

function buildReportingPeriod(month, now = new Date()) {
  const reportingMonth = normalizeReportingMonth(month, now);
  const status = getPeriodStatus(reportingMonth, now);
  const previousMonth = getPreviousMonth(reportingMonth);
  const previousPeriod =
    previousMonth === null
      ? null
      : createPeriodRecord(
          previousMonth,
          getPeriodStatus(previousMonth, now),
          null
        );

  return createPeriodRecord(reportingMonth, status, previousPeriod);
}

module.exports = {
  parseReportingMonth,
  getMonthStartUtc,
  getMonthEndExclusiveUtc,
  getPreviousMonth,
  getYearToDateStartUtc,
  isCurrentBusinessMonth,
  isPartialPeriod,
  buildReportingPeriod
};
