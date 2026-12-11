"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const PeriodValidationError = require("../src/errors/PeriodValidationError");
const businessPeriod = require("../src/utils/businessPeriod");

const referenceNow = new Date("2026-12-11T00:00:00.000Z");

test("PeriodValidationError normalizes codes and preserves non-empty messages", () => {
  const unknown = new PeriodValidationError("NOT_PUBLIC");
  assert.equal(unknown.name, "PeriodValidationError");
  assert.equal(unknown.code, "INVALID_PERIOD");
  assert.equal(unknown.message, "Invalid month format. Use YYYY-MM.");
  assert.ok(unknown instanceof Error);

  const custom = new PeriodValidationError(
    "FUTURE_PERIOD_NOT_ALLOWED",
    "custom explanation"
  );
  assert.equal(custom.code, "FUTURE_PERIOD_NOT_ALLOWED");
  assert.equal(custom.message, "custom explanation");
  assert.equal(
    new PeriodValidationError("INVALID_PERIOD", "  ").message,
    "Invalid month format. Use YYYY-MM."
  );
});

test("parseReportingMonth applies strict syntax, defaults, and future validation", () => {
  assert.equal(
    businessPeriod.parseReportingMonth(null, referenceNow),
    "2026-12"
  );
  assert.equal(
    businessPeriod.parseReportingMonth(undefined, referenceNow),
    "2026-12"
  );
  assert.equal(
    businessPeriod.parseReportingMonth("2026-11", referenceNow),
    "2026-11"
  );
  for (const invalid of ["", " ", "2026-1", "2026-13", "0999-12", "10000-01", " 2026-12", "2026-12\n"]) {
    assert.throws(
      () => businessPeriod.parseReportingMonth(invalid, referenceNow),
      { code: "INVALID_PERIOD" }
    );
  }
  assert.throws(
    () => businessPeriod.parseReportingMonth("2027-01", referenceNow),
    { code: "FUTURE_PERIOD_NOT_ALLOWED" }
  );
  assert.throws(
    () => businessPeriod.parseReportingMonth("2026-11", new Date(NaN)),
    { code: "INVALID_PERIOD" }
  );
});

test("business-month boundaries use inclusive Kolkata start and exclusive end", () => {
  assert.equal(
    businessPeriod.getMonthStartUtc("2026-01").toISOString(),
    "2025-12-31T18:30:00.000Z"
  );
  assert.equal(
    businessPeriod.getMonthEndExclusiveUtc("2026-01").toISOString(),
    "2026-01-31T18:30:00.000Z"
  );
  assert.equal(
    businessPeriod.getMonthEndExclusiveUtc("9999-12").toISOString(),
    "9999-12-31T18:30:00.000Z"
  );
  assert.equal(
    businessPeriod.getYearToDateStartUtc("1000-06").toISOString(),
    "0999-12-31T18:30:00.000Z"
  );
  assert.equal(businessPeriod.getPreviousMonth("1000-01"), null);
  assert.equal(businessPeriod.getPreviousMonth("1000-02"), "1000-01");
  assert.equal(
    businessPeriod.getMonthStartUtc("9999-12").toISOString(),
    "9999-11-30T18:30:00.000Z"
  );
  assert.doesNotThrow(() => businessPeriod.getMonthStartUtc("9999-12"));
  assert.throws(
    () => businessPeriod.getMonthStartUtc("10000-01"),
    { code: "INVALID_PERIOD" }
  );
});

test("buildReportingPeriod returns a one-level previous period", () => {
  const period = businessPeriod.buildReportingPeriod("2026-01", referenceNow);
  assert.deepEqual(
    {
      month: period.month,
      timezone: period.timezone,
      status: period.status,
      previousMonth: period.previousMonth,
      previousPeriodMonth: period.previousPeriod.month,
      previousPeriodPreviousMonth: period.previousPeriod.previousMonth,
      previousPeriodPreviousPeriod: period.previousPeriod.previousPeriod,
      previousPeriodYtd: period.previousPeriod.yearToDateStart.toISOString()
    },
    {
      month: "2026-01",
      timezone: "Asia/Kolkata",
      status: "historical",
      previousMonth: "2025-12",
      previousPeriodMonth: "2025-12",
      previousPeriodPreviousMonth: "2025-11",
      previousPeriodPreviousPeriod: null,
      previousPeriodYtd: "2024-12-31T18:30:00.000Z"
    }
  );
  assert.equal(
    businessPeriod.buildReportingPeriod("1000-01", referenceNow).previousPeriod,
    null
  );
  const feb1000 = businessPeriod.buildReportingPeriod("1000-02", referenceNow);
  assert.equal(feb1000.previousPeriod.month, "1000-01");
  assert.equal(feb1000.previousPeriod.previousMonth, null);
  assert.equal(feb1000.previousPeriod.previousPeriod, null);
  assert.equal(feb1000.previousPeriod.yearToDateStart.toISOString(), "0999-12-31T18:30:00.000Z");
});

test("current-period predicates share current business-month semantics", () => {
  assert.equal(
    businessPeriod.isCurrentBusinessMonth("2026-12", referenceNow),
    true
  );
  assert.equal(businessPeriod.isPartialPeriod("2026-12", referenceNow), true);
  assert.equal(
    businessPeriod.isCurrentBusinessMonth("2026-11", referenceNow),
    false
  );
  assert.equal(businessPeriod.isPartialPeriod("2026-11", referenceNow), false);
  assert.equal(
    businessPeriod.isCurrentBusinessMonth(null, referenceNow),
    true
  );
});

test("buildReportingPeriod uses the business-month status across a UTC year boundary", () => {
  const now = new Date("2026-12-31T20:00:00.000Z");
  const period = businessPeriod.buildReportingPeriod(null, now);

  assert.equal(period.month, "2027-01");
  assert.equal(period.status, "current");
  assert.equal(period.previousPeriod.month, "2026-12");
  assert.throws(
    () => businessPeriod.buildReportingPeriod("2027-02", now),
    { code: "FUTURE_PERIOD_NOT_ALLOWED" }
  );
});

test("isPartialPeriod is true at the exact Asia/Kolkata month start", () => {
  const start = businessPeriod.getMonthStartUtc("2027-01");
  assert.equal(start.toISOString(), "2026-12-31T18:30:00.000Z");
  assert.equal(businessPeriod.isPartialPeriod("2027-01", start), true);
});
