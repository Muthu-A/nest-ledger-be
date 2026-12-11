"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const middleware = require("../src/middlewares/month.middleware");
const financialPeriodMiddleware = require("../src/middlewares/financialPeriod.middleware");
const billPeriodMiddleware = require("../src/middlewares/billPeriod.middleware");
const businessPeriod = require("../src/utils/businessPeriod");
const Expense = require("../src/models/Expense");
const Payment = require("../src/models/Payment");
const Bill = require("../src/models/Bill");
const Income = require("../src/models/Income");
const Loan = require("../src/models/Loan");
const Investment = require("../src/models/Investment");
const FundingLedgerEntry = require("../src/models/FundingLedgerEntry");
const dashboardController = require("../src/controllers/dashboard.controller");
const expenseController = require("../src/controllers/expense.controller");
const incomeController = require("../src/controllers/income.controller");
const billController = require("../src/controllers/bill.controller");
const reportController = require("../src/controllers/report.controller");
const mongoose = require("mongoose");

const workspace = path.join(__dirname, "..");

function response() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

function invoke(handler, req) {
  const res = response();
  let nextCalled = false;
  let nextError;
  handler(req, res, (error) => {
    nextCalled = true;
    nextError = error;
  });
  return { req, res, nextCalled, nextError };
}

test("month compatibility skips missing month without mutating query", () => {
  const query = { startDate: "preserved" };
  const result = invoke(middleware, { query });
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.monthRange, undefined);
  assert.deepEqual(query, { startDate: "preserved" });
});

test("month compatibility assigns a half-open range without changing query", () => {
  const query = { month: "2026-10", endDate: "explicit" };
  const result = invoke(middleware, { query });
  assert.equal(result.nextCalled, true);
  assert.deepEqual(query, { month: "2026-10", endDate: "explicit" });
  assert.equal(result.req.monthRange.monthKey, "2026-10");
  assert.equal(
    result.req.monthRange.endDate.toISOString(),
    "2026-10-31T18:30:00.000Z"
  );
});

test("month compatibility rejects empty and future months with public codes", () => {
  for (const month of ["", " ", "9999-12"]) {
    const result = invoke(middleware, { query: { month } });
    assert.equal(result.nextCalled, false);
    assert.equal(result.res.statusCode, 400);
    assert.equal(
      result.res.body.code,
      month === "9999-12" ? "FUTURE_PERIOD_NOT_ALLOWED" : "INVALID_PERIOD"
    );
  }
});

test("Income and Expense date guards reject before range assignment", () => {
  for (const query of [
    { startDate: "2026-10-01" },
    { endDate: "2026-10-31" },
    { month: "2026-10", startDate: "2026-10-01", endDate: "2026-10-31" }
  ]) {
    const req = { query: { ...query } };
    const originalQuery = { ...req.query };
    const res = response();
    const dateResult = invoke(middleware.rejectExplicitDateRange, req);
    assert.equal(dateResult.nextCalled, false);
    assert.equal(dateResult.res.statusCode, 400);
    assert.equal(req.monthRange, undefined);
    assert.deepEqual(req.query, originalQuery);
  }
});

test("Financial Insights middleware defaults missing month and preserves query", () => {
  const query = { filter: "unchanged" };
  const result = invoke(financialPeriodMiddleware, { query });
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.period.timezone, "Asia/Kolkata");
  assert.equal(result.req.monthRange, undefined);
  assert.deepEqual(query, { filter: "unchanged" });
});

test("Financial Insights middleware rejects explicit dates and invalid months", () => {
  for (const query of [
    { startDate: "" },
    { month: "2026-13" }
  ]) {
    const result = invoke(financialPeriodMiddleware, { query });
    assert.equal(result.nextCalled, false);
    assert.equal(result.res.statusCode, 400);
    assert.equal(result.req.period, undefined);
  }
});

test("Financial Insights accepts an explicit month without mutating query", () => {
  const query = { month: "2026-10" };
  const result = invoke(financialPeriodMiddleware, { query });
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.period.month, "2026-10");
  assert.deepEqual(query, { month: "2026-10" });
});

test("period middleware forwards unexpected errors to Express", () => {
  const unexpected = new Error("unexpected query accessor");
  const req = Object.defineProperty({}, "query", {
    get() {
      throw unexpected;
    }
  });
  for (const handler of [middleware, financialPeriodMiddleware, billPeriodMiddleware]) {
    const result = invoke(handler, req);
    assert.equal(result.nextCalled, true);
    assert.equal(result.nextError, unexpected);
  }
});

test("Bill period parser accepts canonical numeric values and rejects malformed values", () => {
  const valid = invoke(billPeriodMiddleware, {
    query: { month: "1", year: "1000" }
  });
  assert.equal(valid.nextCalled, true);
  assert.equal(valid.req.billPeriod.start.toISOString(), "0999-12-31T18:30:00.000Z");
  assert.equal(valid.req.billPeriod.endExclusive.toISOString(), "1000-01-31T18:30:00.000Z");

  for (const query of [
    { month: "01" },
    { month: "2026-10" },
    { month: "0" },
    { month: "13" },
    { month: " 1" },
    { month: "1\n" },
    { month: "1.0" },
    { year: "0999" },
    { year: "10000" },
    { year: "2026 " },
    { year: "2026\n" }
  ]) {
    const result = invoke(billPeriodMiddleware, { query });
    assert.equal(result.nextCalled, false);
    assert.equal(result.res.statusCode, 400);
    assert.equal(result.res.body.code, "INVALID_PERIOD");
  }

  const future = invoke(billPeriodMiddleware, {
    query: { month: "12", year: "9999" }
  });
  assert.equal(future.res.statusCode, 400);
  assert.equal(future.res.body.code, "FUTURE_PERIOD_NOT_ALLOWED");
});

test("Bill period defaults missing inputs to the business month and returns exact errors", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-31T20:00:00.000Z")
  });

  try {
    const expectedMonth = "2027-01";
    const expectedStart = businessPeriod.getMonthStartUtc(expectedMonth);
    const expectedEnd = businessPeriod.getMonthEndExclusiveUtc(expectedMonth);
    for (const query of [{}, { year: "2027" }, { month: "1" }]) {
      const result = invoke(billPeriodMiddleware, { query });
      assert.equal(result.nextCalled, true);
      assert.equal(result.req.billPeriod.month, expectedMonth);
      assert.equal(result.req.billPeriod.year, 2027);
      assert.equal(result.req.billPeriod.start.getTime(), expectedStart.getTime());
      assert.equal(
        result.req.billPeriod.endExclusive.getTime(),
        expectedEnd.getTime()
      );
    }

    const invalidMonth = invoke(billPeriodMiddleware, {
      query: { month: "01", year: "2027" }
    });
    assert.equal(invalidMonth.res.statusCode, 400);
    assert.deepEqual(invalidMonth.res.body, {
      success: false,
      code: "INVALID_PERIOD",
      message: "Invalid month format. Use 1 through 12."
    });

    const invalidYear = invoke(billPeriodMiddleware, {
      query: { month: "1", year: "0999" }
    });
    assert.equal(invalidYear.res.statusCode, 400);
    assert.deepEqual(invalidYear.res.body, {
      success: false,
      code: "INVALID_PERIOD",
      message: "Invalid year format. Use YYYY between 1000 and 9999."
    });

    const future = invoke(billPeriodMiddleware, {
      query: { month: "2", year: "2027" }
    });
    assert.equal(future.res.statusCode, 400);
    assert.deepEqual(future.res.body, {
      success: false,
      code: "FUTURE_PERIOD_NOT_ALLOWED",
      message: "Future reporting months are not supported."
    });
  } finally {
    t.mock.timers.reset();
  }
});

test("route declarations cover direct mounts and keep legacy AI routes separate", () => {
  const server = fs.readFileSync(path.join(workspace, "src/server.js"), "utf8");
  const dashboardRoutes = fs.readFileSync(
    path.join(workspace, "src/routes/dashboard.routes.js"),
    "utf8"
  );
  const legacyAiRoutes = fs.readFileSync(
    path.join(workspace, "src/aiInsights/routes/aiInsights.routes.js"),
    "utf8"
  );
  const modernAiRoutes = fs.readFileSync(
    path.join(workspace, "src/aiInsights/routes/financialInsights.routes.js"),
    "utf8"
  );
  const reportRoutes = fs.readFileSync(
    path.join(workspace, "src/routes/report.routes.js"),
    "utf8"
  );
  const financialRoutes = fs.readFileSync(
    path.join(workspace, "src/routes/financial.routes.js"),
    "utf8"
  );
  const billRoutes = fs.readFileSync(
    path.join(workspace, "src/routes/bill.routes.js"),
    "utf8"
  );
  const expenseRoutes = fs.readFileSync(
    path.join(workspace, "src/routes/expense.routes.js"),
    "utf8"
  );

  assert.doesNotMatch(server, /app\.use\(monthMiddleware\)/);
  assert.match(server, /app\.get\(\s*"\/api\/summary",\s*auth,\s*monthCompatibilityMiddleware/);
  assert.match(server, /app\.get\(\s*"\/api\/recent",\s*auth,\s*monthCompatibilityMiddleware/);
  assert.match(dashboardRoutes, /router\.get\("\/summary", auth, monthCompatibilityMiddleware/);
  assert.match(dashboardRoutes, /router\.get\("\/recent", auth, monthCompatibilityMiddleware/);
  assert.match(server, /app\.use\("\/api\/financial-insights", financialInsightsRoutes\)/);
  assert.match(server, /app\.use\("\/api\/ai-insights\/financial-insights", financialInsightsRoutes\)/);
  assert.match(server, /app\.use\("\/ai\/financial-insights", financialInsightsRoutes\)/);
  assert.match(modernAiRoutes, /authMiddleware,\s*financialPeriodMiddleware,\s*getFinancialInsights/);
  assert.match(server, /app\.use\("\/api\/ai-insights", aiInsightsRoutes\)/);
  assert.match(server, /app\.use\("\/ai", aiInsightsRoutes\)/);
  assert.match(reportRoutes, /router\.get\("\/summary", auth, getReportSummary\)/);
  assert.match(financialRoutes, /router\.get\("\/planner", monthCompatibilityMiddleware, getPlannerData\)/);
  assert.match(billRoutes, /router\.get\("\/calendar", auth, billPeriodMiddleware, getBillCalendar\)/);
  assert.match(billRoutes, /router\.get\("\/summary", auth, billPeriodMiddleware, getBillSummary\)/);
  assert.match(billRoutes, /router\.get\("\/dashboard", auth, getBillDashboard\)/);
  assert.match(billRoutes, /router\.get\("\/", auth, getBills\)/);
  assert.equal(
    (expenseRoutes.match(/router\.get\(\s*"\/dashboard"/g) || []).length,
    1
  );
  assert.match(expenseRoutes, /"\/dashboard",\s*auth,\s*expenseDashboardPeriodMiddleware,\s*getExpenseDashboard/);
  assert.doesNotMatch(legacyAiRoutes, /financial-insights/);
});

test("Expense list and bill-payment queries use half-open ranges only for explicit months", async () => {
  const originalExpenseFind = Expense.find;
  const originalPaymentFind = Payment.find;
  const expenseFilters = [];
  const paymentFilters = [];
  Expense.find = (filter) => {
    expenseFilters.push(filter);
    return {
      sort() { return this; },
      populate() { return this; },
      lean: async () => []
    };
  };
  Payment.find = (filter) => {
    paymentFilters.push(filter);
    return {
      sort() { return this; },
      populate() { return this; },
      lean: async () => []
    };
  };

  try {
    const period = businessPeriod.buildReportingPeriod("2026-10", new Date("2026-12-11T00:00:00Z"));
    const res = response();
    await expenseController.getExpenses(
      { query: { month: "2026-10" }, user: { familyId: new mongoose.Types.ObjectId() }, monthRange: {
        startDate: period.start,
        endDate: period.endExclusive
      } },
      res
    );
    assert.deepEqual(expenseFilters[0].date, {
      $gte: period.start,
      $lt: period.endExclusive
    });
    assert.deepEqual(paymentFilters[0].paidDate, {
      $gte: period.start,
      $lt: period.endExclusive
    });

    await expenseController.getExpenses(
      { query: {}, user: { familyId: new mongoose.Types.ObjectId() } },
      response()
    );
    assert.equal(Object.hasOwn(expenseFilters[1], "date"), false);
    assert.equal(Object.hasOwn(paymentFilters[1], "paidDate"), false);
  } finally {
    Expense.find = originalExpenseFind;
    Payment.find = originalPaymentFind;
  }
});

test("Income list leaves missing month unfiltered and uses half-open ranges when supplied", async () => {
  const originalIncomeFind = Income.find;
  const originalIncomeAggregate = Income.aggregate;
  const originalExpenseAggregate = Expense.aggregate;
  const filters = [];
  Income.find = (filter) => {
    filters.push(filter);
    return {
      sort() { return this; },
      populate() { return this; },
      lean: async () => []
    };
  };
  Income.aggregate = async (pipeline) => {
    filters.push(pipeline[0].$match);
    return [];
  };
  Expense.aggregate = async (pipeline) => {
    filters.push(pipeline[0].$match);
    return [];
  };

  try {
    const familyId = new mongoose.Types.ObjectId();
    const period = businessPeriod.buildReportingPeriod("2026-10", new Date("2026-12-11T00:00:00Z"));
    await incomeController.getIncomes(
      { query: {}, user: { familyId } },
      response()
    );
    assert.equal(Object.hasOwn(filters[0], "date"), false);
    assert.equal(Object.hasOwn(filters[1], "date"), false);

    filters.length = 0;
    await incomeController.getIncomes(
      {
        query: { month: "2026-10" },
        user: { familyId },
        monthRange: {
          startDate: period.start,
          endDate: period.endExclusive,
          monthKey: period.month,
          year: 2026
        }
      },
      response()
    );
    assert.deepEqual(filters[0].date, {
      $gte: period.start,
      $lt: period.endExclusive
    });
    assert.deepEqual(filters[1].date, {
      $gte: period.start,
      $lt: period.endExclusive
    });
  } finally {
    Income.find = originalIncomeFind;
    Income.aggregate = originalIncomeAggregate;
    Expense.aggregate = originalExpenseAggregate;
  }
});

test("Bill calendar and summary use half-open reporting ranges", async () => {
  const originalBillFind = Bill.find;
  const originalBillAggregate = Bill.aggregate;
  let calendarFilter;
  let summaryFilter;
  Bill.find = (filter) => {
    calendarFilter = filter;
    return {
      sort() { return this; },
      lean: async () => []
    };
  };
  Bill.aggregate = async (pipeline) => {
    summaryFilter = pipeline[0].$match;
    return [];
  };

  try {
    const period = businessPeriod.buildReportingPeriod("2026-10", new Date("2026-12-11T00:00:00Z"));
    const req = {
      query: { month: "10", year: "2026" },
      user: { familyId: new mongoose.Types.ObjectId() },
      billPeriod: period
    };
    await billController.getBillCalendar(req, response());
    await billController.getBillSummary(req, response());
    for (const dateRange of [calendarFilter.dueDate, summaryFilter.dueDate]) {
      assert.deepEqual(dateRange, {
        $gte: period.start,
        $lt: period.endExclusive
      });
    }
  } finally {
    Bill.find = originalBillFind;
    Bill.aggregate = originalBillAggregate;
  }
});

test("Custom Reports keep explicit-date requirement after global middleware removal", async () => {
  const res = response();
  await reportController.getReportSummary({ query: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Invalid or missing startDate/endDate");
});

test("Expense Dashboard leaves three-month metrics unavailable without discarded aggregations", async () => {
  const originalAggregate = Expense.aggregate;
  const originalFindOne = Expense.findOne;
  const matchFilters = [];
  const nonzeroThreeMonthAggregates = [];
  const threeMonthStarts = new Set([
    businessPeriod.getMonthStartUtc("2026-10").getTime(),
    businessPeriod.getMonthStartUtc("2026-09").getTime()
  ]);
  Expense.aggregate = async (pipeline) => {
    const match = pipeline[0].$match;
    matchFilters.push(match);
    if (threeMonthStarts.has(match.date?.$gte?.getTime())) {
      nonzeroThreeMonthAggregates.push(match);
      return [{ _id: null, total: 98765 }];
    }
    return [];
  };
  Expense.findOne = () => ({
    sort() { return this; },
    lean: async () => null
  });

  try {
    const now = new Date("2026-12-11T00:00:00Z");
    const familyId = new mongoose.Types.ObjectId();
    const runDashboard = async (monthKey) => {
      const period = businessPeriod.buildReportingPeriod(monthKey, now);
      const res = response();
      await expenseController.getExpenseDashboard(
        {
          query: {},
          user: { familyId },
          monthRange: {
            year: Number(monthKey.slice(0, 4)),
            month: Number(monthKey.slice(5, 7)),
            monthKey: period.month,
            startDate: period.start,
            endDate: period.endExclusive
          }
        },
        res
      );
      assert.equal(res.body.data.summary.averageMonthlyExpense, null);
      assert.equal(res.body.data.summary.averageMonthlyExpenseStatus, "unavailable");
      assert.equal(res.body.data.summary.averageChangePercentage, null);
      assert.equal(res.body.data.summary.averageChangePercentageStatus, "unavailable");
      return period;
    };

    await runDashboard("1000-01");
    assert.equal(matchFilters.some((match) =>
      Object.values(match.date || {}).some((boundary) => boundary === null)
    ), false);
    for (const match of matchFilters) {
      if (match.date) {
        assert.ok(match.date.$gte instanceof Date);
        assert.ok(match.date.$lt instanceof Date);
        assert.equal(Object.hasOwn(match.date, "$lte"), false);
      }
    }

    matchFilters.length = 0;
    const march = await runDashboard("1000-03");
    const januaryStart = businessPeriod.getMonthStartUtc("1000-01");
    assert.equal(matchFilters.some((match) =>
      match.date?.$gte.getTime() === januaryStart.getTime() &&
      match.date?.$lt.getTime() === march.endExclusive.getTime()
    ), false);

    matchFilters.length = 0;
    const april = await runDashboard("1000-04");
    assert.equal(matchFilters.some((match) =>
      match.date?.$gte.getTime() === januaryStart.getTime() &&
      match.date?.$lt.getTime() === april.start.getTime()
    ), false);

    matchFilters.length = 0;
    const december = await runDashboard("2026-12");
    assert.equal(nonzeroThreeMonthAggregates.length, 0);
  } finally {
    Expense.aggregate = originalAggregate;
    Expense.findOne = originalFindOne;
  }
});

test("Dashboard defaults its annual output to the Asia/Kolkata business year", async (t) => {
  const originals = {
    incomeAggregate: Income.aggregate,
    expenseAggregate: Expense.aggregate,
    loanAggregate: Loan.aggregate,
    investmentFind: Investment.find,
    investmentAggregate: Investment.aggregate,
    ledgerFind: FundingLedgerEntry.find,
    ledgerAggregate: FundingLedgerEntry.aggregate
  };
  const originalTimezone = process.env.TZ;
  process.env.TZ = "UTC";
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-31T20:00:00.000Z")
  });

  Income.aggregate = async () => [
    { _id: { year: 2027, month: 1 }, total: 123 }
  ];
  Expense.aggregate = async () => [];
  Loan.aggregate = async () => [];
  Investment.find = () => ({
    select() { return this; },
    lean: async () => []
  });
  Investment.aggregate = async () => [];
  FundingLedgerEntry.find = () => ({
    sort() { return this; },
    lean: async () => []
  });
  FundingLedgerEntry.aggregate = async () => [];

  try {
    const familyId = new mongoose.Types.ObjectId();
    const currentResponse = response();
    await dashboardController.getDashboardSummary(
      { user: { familyId } },
      currentResponse
    );
    assert.equal(currentResponse.body.monthlyExpenses[0].income, 123);

    const selectedResponse = response();
    await dashboardController.getDashboardSummary(
      {
        user: { familyId },
        monthRange: { monthKey: "2026-12", year: 2026 }
      },
      selectedResponse
    );
    assert.equal(selectedResponse.body.monthlyExpenses[0].income, 0);
  } finally {
    Income.aggregate = originals.incomeAggregate;
    Expense.aggregate = originals.expenseAggregate;
    Loan.aggregate = originals.loanAggregate;
    Investment.find = originals.investmentFind;
    Investment.aggregate = originals.investmentAggregate;
    FundingLedgerEntry.find = originals.ledgerFind;
    FundingLedgerEntry.aggregate = originals.ledgerAggregate;
    if (originalTimezone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTimezone;
    }
    t.mock.timers.reset();
  }
});

test("Dashboard summary uses the aggregate fallback without month and selects an explicit month", async () => {
  const originals = {
    incomeAggregate: Income.aggregate,
    expenseAggregate: Expense.aggregate,
    loanAggregate: Loan.aggregate,
    investmentFind: Investment.find,
    investmentAggregate: Investment.aggregate,
    ledgerFind: FundingLedgerEntry.find,
    ledgerAggregate: FundingLedgerEntry.aggregate
  };
  const legacyInvestmentData = [
    { _id: { year: 2026, month: 10 }, totalInvested: 300 },
    { _id: { year: 2026, month: 11 }, totalInvested: 500 }
  ];
  const investmentPortfolioData = [
    { _id: { year: 2026, month: 10 }, totalCurrentValue: 350 },
    { _id: { year: 2026, month: 11 }, totalCurrentValue: 600 }
  ];
  let investmentAggregateCalls = 0;

  Income.aggregate = async () => [
    { _id: { year: 2026, month: 10 }, total: 100 },
    { _id: { year: 2026, month: 11 }, total: 200 }
  ];
  Expense.aggregate = async () => [];
  Loan.aggregate = async () => [];
  Investment.find = () => ({
    select() { return this; },
    lean: async () => []
  });
  Investment.aggregate = async () => {
    const data = investmentAggregateCalls % 2 === 0
      ? legacyInvestmentData
      : investmentPortfolioData;
    investmentAggregateCalls += 1;
    return data;
  };
  FundingLedgerEntry.find = () => ({
    sort() { return this; },
    lean: async () => []
  });
  FundingLedgerEntry.aggregate = async () => [];

  try {
    const familyId = new mongoose.Types.ObjectId();
    const missingRequest = {
      query: {},
      originalUrl: "/api/dashboard/summary",
      user: { familyId }
    };
    const missingMiddleware = invoke(middleware, missingRequest);
    assert.equal(missingMiddleware.nextCalled, true);
    assert.equal(missingMiddleware.req.monthRange, undefined);

    const missingResponse = response();
    await dashboardController.getDashboardSummary(
      missingMiddleware.req,
      missingResponse
    );
    assert.deepEqual(
      missingResponse.body.monthlySummary.map((item) => item.month),
      ["2026-10", "2026-11"]
    );
    assert.deepEqual(
      {
        investment: missingResponse.body.monthlySummary[0].investment,
        investmentCurrentValue:
          missingResponse.body.monthlySummary[0].investmentCurrentValue,
        availableBalance:
          missingResponse.body.monthlySummary[0].availableBalance,
        netWorth: missingResponse.body.monthlySummary[0].netWorth
      },
      {
        investment: 300,
        investmentCurrentValue: 350,
        availableBalance: -200,
        netWorth: 150
      }
    );

    const selectedRequest = {
      query: { month: "2026-10" },
      originalUrl: "/api/dashboard/summary?month=2026-10",
      user: { familyId }
    };
    const selectedMiddleware = invoke(middleware, selectedRequest);
    assert.equal(selectedMiddleware.nextCalled, true);
    assert.equal(selectedMiddleware.req.monthRange.monthKey, "2026-10");

    const selectedResponse = response();
    await dashboardController.getDashboardSummary(
      selectedMiddleware.req,
      selectedResponse
    );
    assert.deepEqual(
      selectedResponse.body.monthlySummary.map((item) => item.month),
      ["2026-10"]
    );
    assert.equal(selectedResponse.body.monthlySummary[0].income, 100);
    assert.equal(selectedResponse.body.monthlySummary[0].investment, 300);
    assert.equal(
      selectedResponse.body.monthlySummary[0].investmentCurrentValue,
      350
    );
  } finally {
    Income.aggregate = originals.incomeAggregate;
    Expense.aggregate = originals.expenseAggregate;
    Loan.aggregate = originals.loanAggregate;
    Investment.find = originals.investmentFind;
    Investment.aggregate = originals.investmentAggregate;
    FundingLedgerEntry.find = originals.ledgerFind;
    FundingLedgerEntry.aggregate = originals.ledgerAggregate;
  }
});

test("Dashboard recent transactions are unfiltered without month and half-open when selected", async () => {
  const originalExpenseFind = Expense.find;
  const filters = [];
  Expense.find = (filter) => {
    filters.push(filter);
    return {
      sort() { return this; },
      limit() { return this; },
      lean: async () => []
    };
  };

  try {
    const familyId = new mongoose.Types.ObjectId();
    const missingRequest = {
      query: {},
      originalUrl: "/api/dashboard/recent",
      user: { familyId }
    };
    const missingMiddleware = invoke(middleware, missingRequest);
    assert.equal(missingMiddleware.nextCalled, true);
    assert.equal(missingMiddleware.req.monthRange, undefined);
    await dashboardController.getRecentTransactions(
      missingMiddleware.req,
      response()
    );
    assert.deepEqual(filters[0], { familyId });

    const selectedRequest = {
      query: { month: "2026-10" },
      originalUrl: "/api/dashboard/recent?month=2026-10",
      user: { familyId }
    };
    const selectedMiddleware = invoke(middleware, selectedRequest);
    assert.equal(selectedMiddleware.nextCalled, true);
    const selectedPeriod = businessPeriod.buildReportingPeriod(
      "2026-10"
    );
    await dashboardController.getRecentTransactions(
      selectedMiddleware.req,
      response()
    );
    assert.deepEqual(filters[1], {
      familyId,
      date: {
        $gte: selectedPeriod.start,
        $lt: selectedPeriod.endExclusive
      }
    });
  } finally {
    Expense.find = originalExpenseFind;
  }
});

test("Dashboard compatibility middleware rejects invalid explicit months", () => {
  const result = invoke(middleware, {
    query: { month: "2026-13" }
  });

  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 400);
  assert.equal(result.res.body.code, "INVALID_PERIOD");
  assert.equal(result.req.monthRange, undefined);
});
