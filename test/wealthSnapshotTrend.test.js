"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const {
  buildSnapshotTrend,
  calculateHistoricalChange,
  getExpectedTrendMonths,
  isSummaryValidSnapshot,
  normalizeSnapshotId,
  normalizeUpdatedAt,
  resolveWealthSnapshotDuplicate
} = require("../src/services/wealthSnapshotHistory");
const {
  mapWealthSummaryToFamilyWealth
} = require("../src/services/wealthResponse.mapper");
const wealthService = require("../src/services/wealth.service");
const WealthSnapshot = require("../src/models/WealthSnapshot");
const Investment = require("../src/models/Investment");
const Loan = require("../src/models/Loan");
const Income = require("../src/models/Income");
const Expense = require("../src/models/Expense");
const FamilyMember = require("../src/models/FamilyMember");

function snapshot(overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    familyId: "family-1",
    snapshotDate: "2026-10",
    updatedAt: new Date("2026-11-01T00:00:00.000Z"),
    netWorth: 1250000,
    totalAssets: 1500000,
    totalInvestments: 900000,
    liquidBalance: 300000,
    otherAssets: 300000,
    totalLiabilities: 250000,
    ...overrides
  };
}

function snapshotQuery(result) {
  return {
    sort() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => result
  };
}

test("snapshot candidate normalization strictly validates timestamp and ObjectId forms", () => {
  assert.equal(normalizeUpdatedAt(new Date("2026-10-01T00:00:00.000Z")), 1790812800000);
  assert.equal(normalizeUpdatedAt("2026-02-31T00:00:00Z"), null);
  assert.equal(normalizeUpdatedAt("2026-10-01"), null);
  assert.equal(normalizeUpdatedAt("2026-10-01T00:00:00Z\n"), null);
  assert.equal(normalizeUpdatedAt("2026-10-01T00:00:00+15:00"), null);
  assert.equal(normalizeUpdatedAt("1790812800000"), null);
  assert.equal(normalizeUpdatedAt(1790812800000), 1790812800000);

  const id = new mongoose.Types.ObjectId();
  assert.deepEqual(normalizeSnapshotId(id), {
    type: "objectid",
    value: id.toHexString()
  });
  assert.deepEqual(normalizeSnapshotId(id.toHexString()), {
    type: "objectid",
    value: id.toHexString()
  });
  assert.deepEqual(normalizeSnapshotId("legacy-id"), {
    type: "string",
    value: "legacy-id"
  });
  assert.equal(
    normalizeSnapshotId({ toHexString: () => id.toHexString() }),
    null
  );
});

test("duplicate resolution prefers latest updatedAt and ObjectId tie-breaks", () => {
  const older = snapshot({
    updatedAt: "2026-10-01T00:00:00Z",
    _id: new mongoose.Types.ObjectId("000000000000000000000001")
  });
  const newer = snapshot({
    updatedAt: "2026-11-01T00:00:00Z",
    _id: new mongoose.Types.ObjectId("000000000000000000000002")
  });
  assert.equal(
    resolveWealthSnapshotDuplicate([older, newer], "family-1", "2026-10").snapshot,
    newer
  );

  const tieWinner = snapshot({
    updatedAt: "2026-11-01T00:00:00Z",
    _id: new mongoose.Types.ObjectId("000000000000000000000003")
  });
  assert.equal(
    resolveWealthSnapshotDuplicate([newer, tieWinner], "family-1", "2026-10").snapshot,
    tieWinner
  );

  const mixedIdTie = resolveWealthSnapshotDuplicate(
    [
      snapshot({ updatedAt: "2026-11-01T00:00:00Z" }),
      snapshot({ _id: "legacy-id", updatedAt: "2026-11-01T00:00:00Z" })
    ],
    "family-1",
    "2026-10"
  );
  assert.equal(mixedIdTie.status, "ambiguous");

  const ambiguous = resolveWealthSnapshotDuplicate(
    [
      snapshot({ _id: undefined, updatedAt: undefined }),
      snapshot({ _id: undefined, updatedAt: undefined })
    ],
    "family-1",
    "2026-10"
  );
  assert.equal(ambiguous.status, "ambiguous");
  assert.equal(ambiguous.snapshot, null);
});

test("duplicate normalized IDs resolve only when all normalized summary values match", () => {
  const id = new mongoose.Types.ObjectId("000000000000000000000123");
  const timestamp = "2026-11-01T00:00:00Z";
  const sameObjectId = snapshot({ _id: id, updatedAt: timestamp });
  const equivalentHexId = snapshot({
    _id: id.toHexString(),
    updatedAt: timestamp,
    netWorth: "1250000.00"
  });

  const equalResult = resolveWealthSnapshotDuplicate(
    [sameObjectId, equivalentHexId],
    "family-1",
    "2026-10"
  );
  assert.equal(equalResult.status, "resolved");

  const conflictResult = resolveWealthSnapshotDuplicate(
    [
      sameObjectId,
      snapshot({
        _id: id.toHexString(),
        updatedAt: timestamp,
        totalLiabilities: 250001
      })
    ],
    "family-1",
    "2026-10"
  );
  assert.equal(conflictResult.status, "ambiguous");
  assert.equal(conflictResult.snapshot, null);
});

test("invalid winning snapshot does not fall back to an older valid candidate", () => {
  const olderValid = snapshot({
    _id: new mongoose.Types.ObjectId("000000000000000000000001"),
    updatedAt: "2026-10-01T00:00:00Z"
  });
  const newerInvalid = snapshot({
    _id: new mongoose.Types.ObjectId("000000000000000000000002"),
    updatedAt: "2026-11-01T00:00:00Z",
    totalAssets: null
  });

  const result = resolveWealthSnapshotDuplicate(
    [olderValid, newerInvalid],
    "family-1",
    "2026-10"
  );
  assert.equal(result.status, "resolved");
  assert.equal(result.snapshot, newerInvalid);
  assert.deepEqual(
    buildSnapshotTrend(
      [olderValid, newerInvalid],
      "family-1",
      "2026-10"
    ).data,
    []
  );
});

test("missing and invalid timestamps use comparable identifiers; a lone candidate needs neither", () => {
  const timestampedLowerId = snapshot({
    _id: new mongoose.Types.ObjectId("000000000000000000000001"),
    updatedAt: "2026-10-01T00:00:00Z"
  });
  const missingHigherId = snapshot({
    _id: new mongoose.Types.ObjectId("000000000000000000000002"),
    updatedAt: undefined
  });
  const timestampPriorityResult = resolveWealthSnapshotDuplicate(
    [timestampedLowerId, missingHigherId],
    "family-1",
    "2026-10"
  );
  assert.equal(timestampPriorityResult.status, "resolved");
  assert.equal(timestampPriorityResult.snapshot, timestampedLowerId);

  const lowerId = snapshot({
    _id: new mongoose.Types.ObjectId("000000000000000000000001"),
    updatedAt: "not-an-iso-timestamp"
  });
  const higherId = snapshot({
    _id: new mongoose.Types.ObjectId("000000000000000000000002"),
    updatedAt: undefined
  });
  const timestampResult = resolveWealthSnapshotDuplicate(
    [lowerId, higherId],
    "family-1",
    "2026-10"
  );
  assert.equal(timestampResult.status, "resolved");
  assert.equal(timestampResult.snapshot, higherId);

  const loneCandidate = snapshot({ _id: undefined, updatedAt: undefined });
  const loneResult = resolveWealthSnapshotDuplicate(
    [loneCandidate],
    "family-1",
    "2026-10"
  );
  assert.equal(loneResult.status, "resolved");
  assert.equal(loneResult.snapshot, loneCandidate);
});

test("snapshot summary validity requires the matching family, month, and all finite fields", () => {
  assert.equal(
    isSummaryValidSnapshot(snapshot(), "family-1", "2026-10"),
    true
  );
  assert.equal(
    isSummaryValidSnapshot(
      snapshot({ totalAssets: null }),
      "family-1",
      "2026-10"
    ),
    false
  );
  assert.equal(
    isSummaryValidSnapshot(
      snapshot({ totalAssets: "0x10" }),
      "family-1",
      "2026-10"
    ),
    false
  );
  assert.equal(
    isSummaryValidSnapshot(
      snapshot({ totalAssets: true }),
      "family-1",
      "2026-10"
    ),
    false
  );
  assert.equal(
    isSummaryValidSnapshot(snapshot(), "other-family", "2026-10"),
    false
  );
});

test("historical change requires both valid snapshots and a nonzero previous baseline", () => {
  const selected = snapshot();
  const previous = snapshot({
    snapshotDate: "2026-09",
    netWorth: 1200000
  });
  assert.deepEqual(
    calculateHistoricalChange(selected, previous, "2026-10", "2026-09", "family-1"),
    { changeAmount: 50000, changePercentage: 4.2 }
  );
  assert.deepEqual(
    calculateHistoricalChange(selected, null, "2026-10", "2026-09", "family-1"),
    { changeAmount: null, changePercentage: null }
  );
  assert.deepEqual(
    calculateHistoricalChange(
      selected,
      snapshot({
        snapshotDate: "2026-09",
        netWorth: 1200000,
        totalAssets: null
      }),
      "2026-10",
      "2026-09",
      "family-1"
    ),
    { changeAmount: null, changePercentage: null }
  );
  assert.deepEqual(
    calculateHistoricalChange(
      selected,
      snapshot({ snapshotDate: "2026-09", netWorth: 0 }),
      "2026-10",
      "2026-09",
      "family-1"
    ),
    { changeAmount: 1250000, changePercentage: null }
  );
});

test("snapshot trend contains only valid stored months and reports coverage status", () => {
  assert.deepEqual(getExpectedTrendMonths("1000-02"), ["1000-01", "1000-02"]);
  const trend = buildSnapshotTrend(
    [
      snapshot({ snapshotDate: "2026-09" }),
      snapshot({ snapshotDate: "2026-10" }),
      snapshot({ snapshotDate: "2026-11" })
    ],
    "family-1",
    "2026-10"
  );
  assert.equal(trend.status, "partial");
  assert.equal(trend.historyAvailable, true);
  assert.deepEqual(
    trend.data.map((entry) => entry.month),
    ["2026-09", "2026-10"]
  );
  assert.equal(trend.data[1].label, "Oct");
  assert.equal(
    buildSnapshotTrend([], "family-1", "2026-10").status,
    "unavailable"
  );
  assert.deepEqual(buildSnapshotTrend([], "family-1", "2026-10").data, []);

  const completeTrend = buildSnapshotTrend(
    getExpectedTrendMonths("2026-10").map((month) =>
      snapshot({ snapshotDate: month })
    ),
    "family-1",
    "2026-10"
  );
  assert.equal(completeTrend.status, "available");
  assert.equal(completeTrend.historyAvailable, true);
  assert.equal(completeTrend.data.length, 12);
});

test("historical mapper preserves nulls and mirrors trend entries", () => {
  const mapped = mapWealthSummaryToFamilyWealth(
    { name: "Household", memberCount: 2 },
    {
      asOf: "2026-10",
      asOfType: "snapshot_context",
      selectedPeriod: "2026-10",
      snapshotDate: null,
      summary: {
        netWorth: null,
        totalAssets: null,
        totalInvestments: null,
        liquidBalance: null,
        otherAssets: null,
        totalLiabilities: null,
        changeAmount: null,
        changePercentage: null
      },
      netWorthGrowth: {
        historyAvailable: false,
        status: "unavailable",
        period: "12M",
        data: []
      }
    }
  );
  const data = mapped.data;
  assert.equal(data.selectedPeriod, "2026-10");
  assert.equal(data.snapshotDate, null);
  assert.equal(data.asOfType, "snapshot_context");
  assert.equal(data.family.totals.netWorth, null);
  assert.equal(data.family.totals.liquidBalance, null);
  assert.equal(data.family.totals.outstandingLoans, null);
  assert.equal(data.family.netWorthGrowth.historyAvailable, false);
  assert.equal(data.family.netWorthGrowth.status, "unavailable");
  assert.equal(data.family.trend, data.family.netWorthGrowth.data);
  assert.deepEqual(data.family.trend, []);
});

test("historical mapper keeps snapshot trend shape and maps totalLiabilities", () => {
  const mapped = mapWealthSummaryToFamilyWealth(
    { name: "Household" },
    {
      asOf: "2026-10",
      asOfType: "snapshot_context",
      selectedPeriod: "2026-10",
      snapshotDate: "2026-10",
      summary: {
        netWorth: 1250000,
        totalAssets: 1500000,
        totalInvestments: 900000,
        liquidBalance: 300000,
        otherAssets: 300000,
        totalLiabilities: 250000
      },
      netWorthGrowth: {
        historyAvailable: true,
        status: "partial",
        period: "12M",
        data: [
          {
            month: "2026-10",
            label: "Oct",
            netWorth: 1250000,
            liquid: 300000,
            investments: 900000
          }
        ]
      }
    }
  );

  assert.equal(mapped.data.family.totals.outstandingLoans, 250000);
  assert.deepEqual(mapped.data.family.trend, [
    {
      month: "2026-10",
      label: "Oct",
      netWorth: 1250000,
      liquid: 300000,
      investments: 900000
    }
  ]);
  assert.equal(mapped.data.family.trend, mapped.data.family.netWorthGrowth.data);
  assert.equal(mapped.data.family.netWorthGrowth.status, "partial");
});

test("current mapper keeps the valuation instant and omits historical metadata", () => {
  const mapped = mapWealthSummaryToFamilyWealth(
    { name: "Household" },
    {
      asOf: "2026-12-11T00:00:00.000Z",
      summary: { netWorth: 100, liquidBalance: 20 },
      netWorthGrowth: {
        historyAvailable: true,
        period: "12M",
        data: [
          {
            month: "2026-10",
            label: "10",
            netWorth: 100,
            liquid: 20,
            investments: 30
          }
        ]
      }
    }
  );
  assert.equal(mapped.data.asOf, "2026-12-11T00:00:00.000Z");
  assert.equal(Object.hasOwn(mapped.data, "asOfType"), false);
  assert.equal(Object.hasOwn(mapped.data, "selectedPeriod"), false);
  assert.equal(Object.hasOwn(mapped.data, "snapshotDate"), false);
  assert.deepEqual(mapped.data.family.trend, [
    {
      month: new Date("2026-10-01T00:00:00.000Z").toLocaleString("en-US", {
        month: "short"
      }),
      netWorth: 100,
      liquid: 20,
      investments: 30
    }
  ]);
  assert.equal(Object.hasOwn(mapped.data.family.trend[0], "label"), false);
  assert.equal(Object.hasOwn(mapped.data.family, "netWorthGrowth"), false);
});

test("wealth service preserves historical nulls and restores the current synthetic trend", async () => {
  const originalFind = WealthSnapshot.find;
  const originalFindOne = WealthSnapshot.findOne;
  const originalCalculate = wealthService.calculateFamilyWealth;
  WealthSnapshot.find = () => snapshotQuery([]);
  WealthSnapshot.findOne = () => ({ lean: async () => null });
  wealthService.calculateFamilyWealth = async () => ({
    netWorth: 100,
    totalAssets: 100,
    totalInvestments: 50,
    liquidBalance: 50,
    otherAssets: 0,
    totalLiabilities: 0,
    composition: [],
    memberContribution: [],
    holdingsByCategory: [],
    ownershipAvailable: true
  });

  try {
    const now = new Date("2026-12-11T00:00:00.000Z");
    const historical = await wealthService.getWealthSummary(
      "family-1",
      now,
      "2026-10"
    );
    assert.equal(historical.selectedPeriod, "2026-10");
    assert.equal(historical.asOfType, "snapshot_context");
    assert.equal(historical.snapshotDate, null);
    assert.equal(historical.selectedMonthResolved, false);
    assert.equal(historical.summary.netWorth, null);
    assert.equal(historical.netWorthGrowth.status, "unavailable");
    assert.deepEqual(historical.netWorthGrowth.data, []);

    const current = await wealthService.getWealthSummary("family-1", now);
    assert.equal(current.asOf, now.toISOString());
    assert.equal(Object.hasOwn(current, "selectedPeriod"), false);
    assert.equal(Object.hasOwn(current, "asOfType"), false);
    assert.deepEqual(current.netWorthGrowth, {
      historyAvailable: true,
      period: "12M",
      data: [
        {
          month: "2026-12",
          label: "2026-12",
          netWorth: 100,
          liquid: 50,
          investments: 50
        }
      ]
    });
  } finally {
    WealthSnapshot.find = originalFind;
    WealthSnapshot.findOne = originalFindOne;
    wealthService.calculateFamilyWealth = originalCalculate;
  }
});

test("unresolved historical selections suppress earlier-month trend data", async () => {
  const originalFind = WealthSnapshot.find;
  const previousSnapshot = snapshot({ snapshotDate: "2026-09" });
  const cases = [
    {
      name: "missing selected snapshot",
      candidates: [previousSnapshot]
    },
    {
      name: "invalid selected snapshot",
      candidates: [
        previousSnapshot,
        snapshot({ totalAssets: null })
      ]
    },
    {
      name: "ambiguous selected snapshot",
      candidates: [
        previousSnapshot,
        snapshot({ _id: undefined }),
        snapshot({ _id: undefined, netWorth: 1250001 })
      ]
    }
  ];

  try {
    for (const testCase of cases) {
      WealthSnapshot.find = () => snapshotQuery(testCase.candidates);
      const historical = await wealthService.getWealthSummary(
        "family-1",
        new Date("2026-12-11T00:00:00.000Z"),
        "2026-10"
      );

      assert.equal(historical.selectedMonthResolved, false, testCase.name);
      assert.equal(historical.snapshotDate, null, testCase.name);
      assert.deepEqual(
        historical.netWorthGrowth,
        {
          historyAvailable: false,
          status: "unavailable",
          period: "12M",
          data: []
        },
        testCase.name
      );
      assert.deepEqual(
        {
          netWorth: historical.summary.netWorth,
          totalAssets: historical.summary.totalAssets,
          totalInvestments: historical.summary.totalInvestments,
          liquidBalance: historical.summary.liquidBalance,
          otherAssets: historical.summary.otherAssets,
          totalLiabilities: historical.summary.totalLiabilities,
          changeAmount: historical.summary.changeAmount,
          changePercentage: historical.summary.changePercentage
        },
        {
          netWorth: null,
          totalAssets: null,
          totalInvestments: null,
          liquidBalance: null,
          otherAssets: null,
          totalLiabilities: null,
          changeAmount: null,
          changePercentage: null
        },
        testCase.name
      );

      const mapped = mapWealthSummaryToFamilyWealth(
        { name: "Household", memberCount: 2 },
        historical
      );
      assert.deepEqual(mapped.data.family.trend, [], testCase.name);
      assert.equal(mapped.data.family.netWorthGrowth.historyAvailable, false);
      assert.equal(mapped.data.family.netWorthGrowth.status, "unavailable");
      assert.deepEqual(mapped.data.family.netWorthGrowth.data, []);
      assert.equal(
        mapped.data.family.trend,
        mapped.data.family.netWorthGrowth.data
      );
      assert.deepEqual(mapped.data.family.allocation, []);
      assert.deepEqual(mapped.data.members, []);
      assert.deepEqual(mapped.data.holdingsByCategory, []);
      assert.equal(mapped.data.family.totals.netWorth, null);
      assert.equal(mapped.data.family.changeVsLastMonth.amount, null);
      assert.equal(mapped.data.family.changeVsLastMonth.percent, null);
      assert.equal(Object.hasOwn(mapped.data, "selectedMonthResolved"), false);
    }
  } finally {
    WealthSnapshot.find = originalFind;
  }
});

test("wealth service preserves current and historical zero-baseline behavior", async () => {
  const originalFind = WealthSnapshot.find;
  const originalFindOne = WealthSnapshot.findOne;
  const originalCalculate = wealthService.calculateFamilyWealth;
  const previousCurrent = snapshot({
    snapshotDate: "2026-11",
    netWorth: 0
  });
  const selectedHistorical = snapshot({
    snapshotDate: "2026-10",
    netWorth: 150
  });
  const previousHistorical = snapshot({
    snapshotDate: "2026-09",
    netWorth: 0
  });
  WealthSnapshot.find = () =>
    snapshotQuery([previousCurrent, selectedHistorical, previousHistorical]);
  WealthSnapshot.findOne = () => ({
    lean: async () => previousCurrent
  });
  wealthService.calculateFamilyWealth = async () => ({
    netWorth: 100,
    totalAssets: 100,
    totalInvestments: 50,
    liquidBalance: 50,
    otherAssets: 0,
    totalLiabilities: 0,
    composition: [],
    memberContribution: [],
    holdingsByCategory: [],
    ownershipAvailable: true
  });

  try {
    const now = new Date("2026-12-11T00:00:00.000Z");
    const current = await wealthService.getWealthSummary("family-1", now);
    assert.equal(current.summary.changeAmount, 100);
    assert.equal(current.summary.changePercentage, 0);

    const historical = await wealthService.getWealthSummary(
      "family-1",
      now,
      "2026-10"
    );
    assert.equal(historical.selectedMonthResolved, true);
    assert.equal(historical.summary.changeAmount, 150);
    assert.equal(historical.summary.changePercentage, null);
    assert.equal(historical.netWorthGrowth.historyAvailable, true);
    assert.equal(historical.netWorthGrowth.status, "partial");
    assert.deepEqual(
      historical.netWorthGrowth.data.map((item) => item.month),
      ["2026-09", "2026-10"]
    );
    const mappedHistorical = mapWealthSummaryToFamilyWealth(
      { name: "Household" },
      historical
    );
    assert.deepEqual(
      mappedHistorical.data.family.trend.map((item) => item.month),
      ["2026-09", "2026-10"]
    );
    assert.equal(
      mappedHistorical.data.family.netWorthGrowth.status,
      "partial"
    );
  } finally {
    WealthSnapshot.find = originalFind;
    WealthSnapshot.findOne = originalFindOne;
    wealthService.calculateFamilyWealth = originalCalculate;
  }
});

test("current change accepts a finite previous netWorth with incomplete summaries", async () => {
  const originalFind = WealthSnapshot.find;
  const originalFindOne = WealthSnapshot.findOne;
  const originalCalculate = wealthService.calculateFamilyWealth;
  const previousSnapshot = snapshot({
    snapshotDate: "2026-11",
    netWorth: 75,
    totalAssets: null
  });
  let previousFilter;
  let trendFilter;
  let sortOptions;
  let limit;
  WealthSnapshot.findOne = (filter) => {
    previousFilter = filter;
    return { lean: async () => previousSnapshot };
  };
  WealthSnapshot.find = (filter) => {
    trendFilter = filter;
    return {
      sort(options) {
        sortOptions = options;
        return this;
      },
      limit(value) {
        limit = value;
        return this;
      },
      lean: async () => []
    };
  };
  wealthService.calculateFamilyWealth = async () => ({
    netWorth: 125,
    totalAssets: 125,
    totalInvestments: 50,
    liquidBalance: 75,
    otherAssets: 0,
    totalLiabilities: 0,
    composition: [],
    memberContribution: [],
    holdingsByCategory: [],
    ownershipAvailable: true
  });

  try {
    const current = await wealthService.getWealthSummary(
      "family-1",
      new Date("2026-12-11T00:00:00.000Z")
    );
    assert.deepEqual(current.summary, {
      netWorth: 125,
      totalAssets: 125,
      totalInvestments: 50,
      liquidBalance: 75,
      otherAssets: 0,
      totalLiabilities: 0,
      loansOutstanding: 0,
      changeAmount: 50,
      changePercentage: 66.7
    });
    assert.deepEqual(previousFilter, {
      familyId: "family-1",
      snapshotDate: "2026-11"
    });
    assert.deepEqual(trendFilter, { familyId: "family-1" });
    assert.deepEqual(sortOptions, { snapshotDate: -1 });
    assert.equal(limit, 12);
  } finally {
    WealthSnapshot.find = originalFind;
    WealthSnapshot.findOne = originalFindOne;
    wealthService.calculateFamilyWealth = originalCalculate;
  }
});

test("current change ignores invalid or non-finite previous netWorth values", async () => {
  const originalFind = WealthSnapshot.find;
  const originalFindOne = WealthSnapshot.findOne;
  const originalCalculate = wealthService.calculateFamilyWealth;
  let previousSnapshot;
  WealthSnapshot.findOne = () => ({
    lean: async () => previousSnapshot
  });
  WealthSnapshot.find = () => snapshotQuery([]);
  wealthService.calculateFamilyWealth = async () => ({
    netWorth: 125,
    totalAssets: 125,
    totalInvestments: 50,
    liquidBalance: 75,
    otherAssets: 0,
    totalLiabilities: 0,
    composition: [],
    memberContribution: [],
    holdingsByCategory: [],
    ownershipAvailable: true
  });

  try {
    for (const netWorth of ["not-a-number", Infinity, undefined]) {
      previousSnapshot = snapshot({
        snapshotDate: "2026-11",
        netWorth
      });
      const current = await wealthService.getWealthSummary(
        "family-1",
        new Date("2026-12-11T00:00:00.000Z")
      );
      assert.equal(current.summary.changeAmount, null);
      assert.equal(current.summary.changePercentage, null);
    }
  } finally {
    WealthSnapshot.find = originalFind;
    WealthSnapshot.findOne = originalFindOne;
    wealthService.calculateFamilyWealth = originalCalculate;
  }
});

test("wealth calculation skips an invalid investment purchase date", async () => {
  const originals = {
    investmentFind: Investment.find,
    loanFind: Loan.find,
    incomeFind: Income.find,
    expenseFind: Expense.find,
    familyMemberFind: FamilyMember.find
  };
  const asLeanQuery = (result) => ({ lean: async () => result });
  Investment.find = () =>
    asLeanQuery([
      {
        _id: new mongoose.Types.ObjectId(),
        category: "Others",
        purchaseDate: "not-a-valid-date",
        amountInvested: 100,
        currentValue: 25
      }
    ]);
  Loan.find = () => asLeanQuery([]);
  Income.find = () => asLeanQuery([]);
  Expense.find = () => asLeanQuery([]);
  FamilyMember.find = () => asLeanQuery([]);

  try {
    const result = await wealthService.calculateFamilyWealth(
      "family-1",
      new Date("2026-12-11T00:00:00.000Z")
    );
    assert.equal(result.otherAssets, 25);
    assert.equal(result.netWorth, 25);
  } finally {
    Investment.find = originals.investmentFind;
    Loan.find = originals.loanFind;
    Income.find = originals.incomeFind;
    Expense.find = originals.expenseFind;
    FamilyMember.find = originals.familyMemberFind;
  }
});
