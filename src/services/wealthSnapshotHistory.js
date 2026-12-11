"use strict";

const mongoose = require("mongoose");

const FINANCIAL_SUMMARY_FIELDS = [
  "netWorth",
  "totalAssets",
  "totalInvestments",
  "liquidBalance",
  "otherAssets",
  "totalLiabilities"
];
const STRICT_ISO_DATE_PATTERN =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,3}))?(Z|[+-][0-9]{2}:[0-9]{2})$/;
const MAX_DATE_MILLISECONDS = 8640000000000000;

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1) return false;
  const daysByMonth = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31
  ];
  return day <= daysByMonth[month - 1];
}

function isValidIsoOffset(offset) {
  if (offset === "Z") return true;
  const match = /^([+-])([0-9]{2}):([0-9]{2})$/.exec(offset);
  if (!match) return false;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  return (
    hours <= 14 &&
    minutes <= 59 &&
    (hours !== 14 || minutes === 0)
  );
}

function normalizeUpdatedAt(value) {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }

  if (typeof value === "number") {
    return Number.isFinite(value) &&
      Math.abs(value) <= MAX_DATE_MILLISECONDS
      ? value
      : null;
  }

  if (typeof value !== "string") return null;
  const match = STRICT_ISO_DATE_PATTERN.exec(value);
  if (!match || match[0] !== value) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    !isValidCalendarDate(year, month, day) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    !isValidIsoOffset(match[8])
  ) {
    return null;
  }

  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

function normalizeSnapshotId(value) {
  if (value instanceof mongoose.Types.ObjectId) {
    return { type: "objectid", value: value.toHexString().toLowerCase() };
  }

  if (typeof value !== "string" || value.length === 0) return null;
  if (/^[0-9a-fA-F]{24}$/.test(value)) {
    return { type: "objectid", value: value.toLowerCase() };
  }
  return { type: "string", value };
}

function isEligibleSnapshotCandidate(candidate, familyId, requestedMonth) {
  return Boolean(
    candidate &&
      candidate.invalid !== true &&
      candidate.ambiguous !== true &&
      candidate.familyId !== null &&
      candidate.familyId !== undefined &&
      String(candidate.familyId) === String(familyId) &&
      candidate.snapshotDate === requestedMonth
  );
}

function compareSnapshotIds(left, right) {
  const leftId = normalizeSnapshotId(left?._id);
  const rightId = normalizeSnapshotId(right?._id);
  if (!leftId || !rightId || leftId.type !== rightId.type) return null;
  if (leftId.value === rightId.value) return 0;
  return leftId.value > rightId.value ? 1 : -1;
}

function haveEqualFinancialSummaries(left, right) {
  const leftSummary = normalizeFinancialSummary(left);
  const rightSummary = normalizeFinancialSummary(right);
  return Boolean(
    leftSummary &&
      rightSummary &&
      FINANCIAL_SUMMARY_FIELDS.every(
        (field) => leftSummary[field] === rightSummary[field]
      )
  );
}

function resolveWealthSnapshotDuplicate(
  candidates,
  familyId,
  requestedMonth
) {
  const eligible = Array.isArray(candidates)
    ? candidates.filter((candidate) =>
        isEligibleSnapshotCandidate(candidate, familyId, requestedMonth)
      )
    : [];
  if (eligible.length === 0) {
    return { status: "missing", snapshot: null };
  }
  if (eligible.length === 1) {
    return { status: "resolved", snapshot: eligible[0] };
  }

  const timestamps = eligible.map((candidate) => ({
    candidate,
    time: normalizeUpdatedAt(candidate.updatedAt)
  }));
  const validTimestamps = timestamps.filter((entry) => entry.time !== null);
  let highestPriority;
  let tied;

  if (validTimestamps.length > 0) {
    highestPriority = Math.max(...validTimestamps.map((entry) => entry.time));
    tied = validTimestamps
      .filter((entry) => entry.time === highestPriority)
      .map((entry) => entry.candidate);
  } else {
    tied = eligible;
  }

  if (tied.length === 1) {
    return { status: "resolved", snapshot: tied[0] };
  }

  let winner = tied[0];
  for (let index = 1; index < tied.length; index += 1) {
    const comparison = compareSnapshotIds(tied[index], winner);
    if (comparison === null) {
      return { status: "ambiguous", snapshot: null };
    }
    if (comparison > 0) {
      winner = tied[index];
    } else if (
      comparison === 0 &&
      !haveEqualFinancialSummaries(winner, tied[index])
    ) {
      return { status: "ambiguous", snapshot: null };
    }
  }

  return { status: "resolved", snapshot: winner };
}

function normalizeFinancialSummary(snapshot) {
  if (!snapshot) return null;
  const normalized = {};
  for (const field of FINANCIAL_SUMMARY_FIELDS) {
    const value = snapshot[field];
    let numericValue;
    if (typeof value === "number") {
      numericValue = value;
    } else if (typeof value === "string") {
      const trimmed = value.trim();
      if (
        trimmed === "" ||
        !/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(
          trimmed
        )
      ) {
        return null;
      }
      numericValue = Number(trimmed);
    } else {
      return null;
    }
    if (!Number.isFinite(numericValue)) return null;
    normalized[field] = numericValue;
  }
  return normalized;
}

function isSummaryValidSnapshot(snapshot, familyId, requestedMonth) {
  return (
    isEligibleSnapshotCandidate(snapshot, familyId, requestedMonth) &&
    normalizeFinancialSummary(snapshot) !== null
  );
}

function getExpectedTrendMonths(selectedMonth) {
  const [selectedYear, selectedMonthNumber] = selectedMonth
    .split("-")
    .map(Number);
  let year = selectedYear;
  let month = selectedMonthNumber;
  const result = [];

  for (let count = 0; count < 12; count += 1) {
    if (year < 1000) break;
    result.push(`${year}-${String(month).padStart(2, "0")}`);
    month -= 1;
    if (month === 0) {
      year -= 1;
      month = 12;
    }
  }

  return result.reverse();
}

function getMonthLabel(monthKey) {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-US", {
    month: "short",
    timeZone: "UTC"
  });
}

function buildSnapshotTrend(candidates, familyId, selectedMonth) {
  const expectedMonths = getExpectedTrendMonths(selectedMonth);
  const grouped = new Map(expectedMonths.map((month) => [month, []]));
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (grouped.has(candidate.snapshotDate)) {
      grouped.get(candidate.snapshotDate).push(candidate);
    }
  }

  const resolvedByMonth = new Map();
  const data = [];
  for (const month of expectedMonths) {
    const resolution = resolveWealthSnapshotDuplicate(
      grouped.get(month),
      familyId,
      month
    );
    if (resolution.status !== "resolved") continue;
    const snapshot = resolution.snapshot;
    const summary = normalizeFinancialSummary(snapshot);
    if (!summary) continue;

    resolvedByMonth.set(month, { snapshot, summary });
    data.push({
      month,
      label: getMonthLabel(month),
      netWorth: summary.netWorth,
      liquid: summary.liquidBalance,
      investments: summary.totalInvestments
    });
  }

  const status =
    data.length === 0
      ? "unavailable"
      : data.length === expectedMonths.length
        ? "available"
        : "partial";
  return {
    historyAvailable: status !== "unavailable",
    status,
    period: "12M",
    data,
    resolvedByMonth
  };
}

function calculateHistoricalChange(
  selectedSnapshot,
  previousSnapshot,
  selectedMonth,
  previousMonth,
  familyId
) {
  if (
    !previousMonth ||
    !isSummaryValidSnapshot(selectedSnapshot, familyId, selectedMonth) ||
    !isSummaryValidSnapshot(previousSnapshot, familyId, previousMonth)
  ) {
    return { changeAmount: null, changePercentage: null };
  }

  const selectedNetWorth = Number(selectedSnapshot.netWorth);
  const previousNetWorth = Number(previousSnapshot.netWorth);
  const changeAmount = Number(
    (selectedNetWorth - previousNetWorth).toFixed(2)
  );
  const changePercentage =
    previousNetWorth === 0
      ? null
      : Number(((changeAmount / previousNetWorth) * 100).toFixed(1));

  return { changeAmount, changePercentage };
}

module.exports = {
  normalizeUpdatedAt,
  normalizeSnapshotId,
  isEligibleSnapshotCandidate,
  resolveWealthSnapshotDuplicate,
  normalizeFinancialSummary,
  isSummaryValidSnapshot,
  getExpectedTrendMonths,
  buildSnapshotTrend,
  calculateHistoricalChange
};
