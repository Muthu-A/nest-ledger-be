const Income = require("../models/Income");
const Expense = require("../models/Expense");
const Loan = require("../models/Loan");
const Investment = require("../models/Investment");
const FundingLedgerEntry = require("../models/FundingLedgerEntry");
const { EXPENSE_CATEGORIES, getCategoryInfo } = require("../utils/expenseCategories");
const {
  getMonthEndExclusiveUtc,
  getMonthStartUtc,
  parseReportingMonth
} = require("../utils/businessPeriod");

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec"
];

const toMonthKey = (year, month) => `${year}-${String(month).padStart(2, "0")}`;

exports.getDashboardSummary = async (req, res) => {
  try {
    const { monthRange } = req;
    
    // Verify family context
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    
    const familyId = req.user.familyId;
    
    const incomeData = await Income.aggregate([
      {
        $match: { familyId: familyId }
      },
      {
        $group: {
          _id: {
            year: { $year: { date: "$date", timezone: "Asia/Kolkata" } },
            month: { $month: { date: "$date", timezone: "Asia/Kolkata" } }
          },
          total: { $sum: "$amount" }
        }
      }
    ]);

    const expenseData = await Expense.aggregate([
      {
        $match: { familyId: familyId }
      },
      {
        $group: {
          _id: {
            year: { $year: { date: "$date", timezone: "Asia/Kolkata" } },
            month: { $month: { date: "$date", timezone: "Asia/Kolkata" } },
            category: "$category"
          },
          total: { $sum: "$amount" }
        }
      }
    ]);

    const monthlyIncomeMap = new Map();
    incomeData.forEach((item) => {
      const key = toMonthKey(item._id.year, item._id.month);
      monthlyIncomeMap.set(key, item.total);
    });

    const monthlyExpensesMap = new Map();
    const monthlySubcategoryMap = new Map();

    expenseData.forEach((item) => {
      const key = toMonthKey(item._id.year, item._id.month);
      monthlyExpensesMap.set(key, (monthlyExpensesMap.get(key) || 0) + item.total);

      // Get subcategory from the category info
      const categoryInfo = getCategoryInfo(item._id.category || "Other");
      const subcategory = categoryInfo.subCategory;
      
      const subcategoryList = monthlySubcategoryMap.get(key) || [];
      const existingItem = subcategoryList.find(c => c.label === subcategory);
      
      if (existingItem) {
        existingItem.amount += item.total;
      } else {
        subcategoryList.push({ label: subcategory, amount: item.total });
      }
      monthlySubcategoryMap.set(key, subcategoryList);
    });

    const ledgerEntries = await FundingLedgerEntry.find({
      familyId,
      entryType: {
        $in: [
          FundingLedgerEntry.ENTRY_TYPES.SOURCE_CREDIT,
          FundingLedgerEntry.ENTRY_TYPES.SOURCE_INVALIDATION,
          FundingLedgerEntry.ENTRY_TYPES.FUNDING_CONSUMPTION
        ]
      }
    }).sort({ recordedAt: 1, entryId: 1 }).lean();

    const invalidatedEntryIds = new Set();
    for (const entry of ledgerEntries) {
      if (entry.entryType === FundingLedgerEntry.ENTRY_TYPES.SOURCE_INVALIDATION) {
        if (entry.invalidatesEntryId) invalidatedEntryIds.add(String(entry.invalidatesEntryId));
        for (const relatedId of entry.relatedEntryIds || []) invalidatedEntryIds.add(String(relatedId));
      }
    }

    const validSourceIds = new Set(
      ledgerEntries
        .filter((entry) => entry.entryType === FundingLedgerEntry.ENTRY_TYPES.SOURCE_CREDIT)
        .filter((entry) => !invalidatedEntryIds.has(String(entry.entryId)))
        .map((entry) => String(entry.sourceId))
    );

    const activeInvestments = await Investment.find({
      familyId,
      isDeleted: false,
      status: "ACTIVE"
    }).select("_id").lean();
    const activeInvestmentIds = new Set(activeInvestments.map((investment) => String(investment._id)));

    const fundingConsumptionData = await FundingLedgerEntry.aggregate([
      {
        $match: {
          familyId,
          entryType: FundingLedgerEntry.ENTRY_TYPES.FUNDING_CONSUMPTION,
          sourcePeriod: { $type: "string" },
          sourceId: { $in: Array.from(validSourceIds) },
          investmentId: { $in: Array.from(activeInvestmentIds) }
        }
      },
      {
        $group: {
          _id: "$sourcePeriod",
          totalInvestedPaise: { $sum: "$amountPaise" }
        }
      }
    ]);

    const legacyInvestmentData = await Investment.aggregate([
      {
        $match: {
          familyId,
          isDeleted: false,
          status: "ACTIVE"
        }
      },
      {
        $project: {
          investmentDate: { $ifNull: ["$purchaseDate", "$investmentDate"] },
          amountInvested: 1
        }
      },
      {
        $match: { investmentDate: { $ne: null } }
      },
      {
        $group: {
          _id: {
            year: { $year: { date: "$investmentDate", timezone: "Asia/Kolkata" } },
            month: { $month: { date: "$investmentDate", timezone: "Asia/Kolkata" } }
          },
          totalInvested: { $sum: "$amountInvested" }
        }
      }
    ]);

    const monthlyInvestmentsMap = new Map();
    if (fundingConsumptionData.length === 0) {
      legacyInvestmentData.forEach((item) => {
        const key = toMonthKey(item._id.year, item._id.month);
        monthlyInvestmentsMap.set(key, item.totalInvested || 0);
      });
    }

    const investmentPortfolioData = await Investment.aggregate([
      {
        $match: {
          familyId,
          isDeleted: false,
          status: "ACTIVE"
        }
      },
      {
        $project: {
          investmentDate: { $ifNull: ["$purchaseDate", "$investmentDate"] },
          currentValue: 1
        }
      },
      {
        $match: { investmentDate: { $ne: null } }
      },
      {
        $group: {
          _id: {
            year: { $year: { date: "$investmentDate", timezone: "Asia/Kolkata" } },
            month: { $month: { date: "$investmentDate", timezone: "Asia/Kolkata" } }
          },
          totalCurrentValue: { $sum: "$currentValue" }
        }
      }
    ]);

    legacyInvestmentData.forEach((item) => {
      const key = toMonthKey(item._id.year, item._id.month);
      monthlyInvestmentsMap.set(key, item.totalInvested || 0);
    });

    const monthlyCurrentValueMap = new Map();
    investmentPortfolioData.forEach((item) => {
      const key = toMonthKey(item._id.year, item._id.month);
      monthlyCurrentValueMap.set(key, item.totalCurrentValue || 0);
    });

    const loanTotals = await Loan.aggregate([
      {
        $project: {
          type: 1,
          amount: 1,
          amountSettled: 1,
          remaining: { $subtract: ["$amount", { $ifNull: ["$amountSettled", 0] }] }
        }
      },
      {
        $group: {
          _id: null,
          pendingLent: {
            $sum: {
              $cond: [
                { $eq: ["$type", "lent"] },
                { $max: ["$remaining", 0] },
                0
              ]
            }
          },
          pendingBorrowed: {
            $sum: {
              $cond: [
                { $eq: ["$type", "borrowed"] },
                { $max: ["$remaining", 0] },
                0
              ]
            }
          }
        }
      }
    ]);

    const pendingLent = loanTotals[0]?.pendingLent || 0;
    const pendingBorrowed = loanTotals[0]?.pendingBorrowed || 0;
    const loanAdjustment = pendingBorrowed - pendingLent;

    const getPreviousMonthKey = (year, month) => {
      const date = new Date(Date.UTC(year, month - 1, 1));
      date.setUTCMonth(date.getUTCMonth() - 1);
      return toMonthKey(date.getUTCFullYear(), date.getUTCMonth() + 1);
    };

    const getPercentChange = (previous, current) => {
      if (previous === 0) {
        return current === 0 ? 0 : 100;
      }
      return Math.round(((current - previous) / previous) * 1000) / 10;
    };

    const monthKeys = monthRange
      ? new Set([monthRange.monthKey])
      : new Set([
          ...monthlyIncomeMap.keys(),
          ...monthlyExpensesMap.keys(),
          ...monthlyInvestmentsMap.keys(),
          ...monthlyCurrentValueMap.keys()
        ]);

    const monthlySummary = Array.from(monthKeys)
      .sort()
      .map((key) => {
        const [year, monthString] = key.split("-");
        const income = monthlyIncomeMap.get(key) || 0;
        const expense = monthlyExpensesMap.get(key) || 0;
        const investment = monthlyInvestmentsMap.get(key) || 0;
        const investmentCurrentValue = monthlyCurrentValueMap.get(key) || 0;
        const availableBalance = income - expense - investment + loanAdjustment;
        const balance = availableBalance;
        const netWorth = availableBalance + investmentCurrentValue;

        const prevKey = getPreviousMonthKey(Number(year), Number(monthString));
        const previousIncome = monthlyIncomeMap.get(prevKey) || 0;
        const previousExpense = monthlyExpensesMap.get(prevKey) || 0;
        const previousInvestment = monthlyInvestmentsMap.get(prevKey) || 0;
        const previousCurrentValue = monthlyCurrentValueMap.get(prevKey) || 0;
        const previousAvailableBalance = previousIncome - previousExpense - previousInvestment + loanAdjustment;
        const previousSavings = previousAvailableBalance;
        const previousBalance = previousAvailableBalance;
        const previousNetWorth = previousAvailableBalance + previousCurrentValue;

        const categories = (monthlySubcategoryMap.get(key) || [])
          .filter((item) => item.amount > 0)
          .sort((a, b) => b.amount - a.amount);

        const totalCategoryAmount = categories.reduce((sum, item) => sum + item.amount, 0);

        const breakdown = totalCategoryAmount > 0
          ? categories.map((item) => ({
              label: item.label,
              amount: item.amount,
              percent: Math.round((item.amount / totalCategoryAmount) * 100),
              color: "#38bdf8"
            }))
          : [];

        const incomeDiff = income - previousIncome;
        const expenseDiff = expense - previousExpense;
        const investmentDiff = investment - previousInvestment;
        const savingsDiff = balance - previousSavings;
        const balanceDiff = balance - previousBalance;
        const availableBalanceDiff = availableBalance - previousAvailableBalance;
        const netWorthDiff = netWorth - previousNetWorth;

        return {
          month: key,
          income,
          expense,
          investment,
          investmentCurrentValue,
          availableBalance,
          netWorth,
          savings: balance,
          balance,
          loanAdjustment,
          breakdown,
          previousMonth: {
            income: previousIncome,
            expense: previousExpense,
            investment: previousInvestment,
            investmentCurrentValue: previousCurrentValue,
            availableBalance: previousAvailableBalance,
            netWorth: previousNetWorth,
            savings: previousSavings,
            balance: previousBalance
          },
          diffs: {
            incomeDiff,
            expenseDiff,
            investmentDiff,
            savingsDiff,
            balanceDiff,
            availableBalanceDiff,
            netWorthDiff
          },
          changes: {
              income: getPercentChange(previousIncome, income),
              expense: getPercentChange(previousExpense, expense),
              investment: getPercentChange(previousInvestment, investment),
              availableBalance: getPercentChange(previousAvailableBalance, availableBalance),
              netWorth: getPercentChange(previousNetWorth, netWorth),
              savings: getPercentChange(previousSavings, balance),
              balance: getPercentChange(previousBalance, balance)
            }
        };
      });

      // Build monthlyExpenses array for the requested year (or current year)
      const currentBusinessYear = Number(
        parseReportingMonth(null).slice(0, 4)
      );
      const yearForMonthly = monthRange
        ? monthRange.year
        : currentBusinessYear;
      const monthlyExpenses = MONTH_LABELS.map((label, idx) => {
        const key = toMonthKey(yearForMonthly, idx + 1);
        return {
          month: label,
          expenses: monthlyExpensesMap.get(key) || 0,
          income: monthlyIncomeMap.get(key) || 0
        };
      });

      res.json({ monthlySummary, monthlyExpenses });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to fetch dashboard summary" });
  }
};

exports.getRecentTransactions = async (req, res) => {
  try {
    // Verify family context
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    
    // Determine if client explicitly passed a `month` query parameter.
    const monthProvided = (req.originalUrl || req.url || "").includes("month=");

    const filter = { familyId: req.user.familyId };
    if (monthProvided && req.monthRange) {
      filter.date = { $gte: req.monthRange.startDate, $lt: req.monthRange.endDate };
    }

    const expenses = await Expense.find(filter).sort({ date: -1 }).limit(10).lean();

    const recentTransactions = expenses.map((item) => ({
      id: item._id,
      title: item.category || "Expense",
      description: item.subCategory || item.notes || "Expense transaction",
      amount: item.amount,
      type: "expense",
      date: item.date
    }));

    res.json({ recentTransactions });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to fetch recent transactions" });
  }
};

// Returns monthly expense totals for a given year (default: current year).
// If client supplies `?year=YYYY` the API returns data for that year.
exports.getMonthlyExpenses = async (req, res) => {
  try {
    // Verify family context
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    
    const yearParam = req.query.year;
    const defaultYear = Number(parseReportingMonth(null).slice(0, 4));
    const parsedYear =
      typeof yearParam === "string" && /^[0-9]{4}$/.test(yearParam)
        ? Number(yearParam)
        : NaN;
    const year =
      Number.isInteger(parsedYear) && parsedYear >= 1000 && parsedYear <= 9999
        ? parsedYear
        : defaultYear;

    const startOfYear = getMonthStartUtc(`${year}-01`);
    const endOfYearExclusive = getMonthEndExclusiveUtc(`${year}-12`);

    const expenseAgg = await Expense.aggregate([
      { $match: { familyId: req.user.familyId, date: { $gte: startOfYear, $lt: endOfYearExclusive } } },
      {
        $group: {
          _id: {
            month: { $month: { date: "$date", timezone: "Asia/Kolkata" } }
          },
          total: { $sum: "$amount" }
        }
      },
      { $project: { _id: 0, month: "$_id.month", total: 1 } }
    ]);

    const incomeAgg = await Income.aggregate([
      { $match: { familyId: req.user.familyId, date: { $gte: startOfYear, $lt: endOfYearExclusive } } },
      {
        $group: {
          _id: {
            month: { $month: { date: "$date", timezone: "Asia/Kolkata" } }
          },
          total: { $sum: "$amount" }
        }
      },
      { $project: { _id: 0, month: "$_id.month", total: 1 } }
    ]);

    const expenseTotals = new Array(12).fill(0);
    expenseAgg.forEach((item) => {
      if (item.month >= 1 && item.month <= 12) expenseTotals[item.month - 1] = item.total;
    });

    const incomeTotals = new Array(12).fill(0);
    incomeAgg.forEach((item) => {
      if (item.month >= 1 && item.month <= 12) incomeTotals[item.month - 1] = item.total;
    });

    const monthlyLedgerEntries = await FundingLedgerEntry.find({
      familyId: req.user.familyId,
      entryType: {
        $in: [
          FundingLedgerEntry.ENTRY_TYPES.SOURCE_CREDIT,
          FundingLedgerEntry.ENTRY_TYPES.SOURCE_INVALIDATION,
          FundingLedgerEntry.ENTRY_TYPES.FUNDING_CONSUMPTION
        ]
      }
    }).sort({ recordedAt: 1, entryId: 1 }).lean();

    const monthlyInvalidatedEntryIds = new Set();
    for (const entry of monthlyLedgerEntries) {
      if (entry.entryType === FundingLedgerEntry.ENTRY_TYPES.SOURCE_INVALIDATION) {
        if (entry.invalidatesEntryId) monthlyInvalidatedEntryIds.add(String(entry.invalidatesEntryId));
        for (const relatedId of entry.relatedEntryIds || []) monthlyInvalidatedEntryIds.add(String(relatedId));
      }
    }

    const monthlyValidSourceIds = new Set(
      monthlyLedgerEntries
        .filter((entry) => entry.entryType === FundingLedgerEntry.ENTRY_TYPES.SOURCE_CREDIT)
        .filter((entry) => !monthlyInvalidatedEntryIds.has(String(entry.entryId)))
        .map((entry) => String(entry.sourceId))
    );

    const activeInvestments = await Investment.find({
      familyId: req.user.familyId,
      isDeleted: false,
      status: "ACTIVE"
    }).select("_id").lean();
    const activeInvestmentIds = new Set(activeInvestments.map((investment) => String(investment._id)));

    const investmentAgg = await FundingLedgerEntry.aggregate([
      {
        $match: {
          familyId: req.user.familyId,
          entryType: FundingLedgerEntry.ENTRY_TYPES.FUNDING_CONSUMPTION,
          sourcePeriod: { $regex: `^${year}-` },
          sourceId: { $in: Array.from(monthlyValidSourceIds) },
          investmentId: { $in: Array.from(activeInvestmentIds) }
        }
      },
      {
        $group: {
          _id: "$sourcePeriod",
          investmentPaise: { $sum: "$amountPaise" }
        }
      }
    ]);

    const investmentCurrentAgg = await Investment.aggregate([
      {
        $match: {
          familyId: req.user.familyId,
          isDeleted: false,
          status: "ACTIVE",
          $expr: {
            $and: [
              { $gte: [{ $ifNull: ["$purchaseDate", "$investmentDate"] }, startOfYear] },
              { $lt: [{ $ifNull: ["$purchaseDate", "$investmentDate"] }, endOfYearExclusive] }
            ]
          }
        }
      },
      {
        $group: {
          _id: {
            month: {
              $month: {
                date: { $ifNull: ["$purchaseDate", "$investmentDate"] },
                timezone: "Asia/Kolkata"
              }
            }
          },
          currentValue: { $sum: "$currentValue" }
        }
      }
    ]);

    const investmentTotals = new Array(12).fill(0);

    const activeInvestmentCashAgg = await Investment.aggregate([
      {
        $match: {
          familyId: req.user.familyId,
          isDeleted: false,
          status: "ACTIVE",
          $expr: {
            $and: [
              { $gte: [{ $ifNull: ["$purchaseDate", "$investmentDate"] }, startOfYear] },
              { $lt: [{ $ifNull: ["$purchaseDate", "$investmentDate"] }, endOfYearExclusive] }
            ]
          }
        }
      },
      {
        $group: {
          _id: {
            month: {
              $month: {
                date: { $ifNull: ["$purchaseDate", "$investmentDate"] },
                timezone: "Asia/Kolkata"
              }
            }
          },
          investment: { $sum: "$amountInvested" }
        }
      }
    ]);

    activeInvestmentCashAgg.forEach((item) => {
      if (item._id.month >= 1 && item._id.month <= 12) {
        investmentTotals[item._id.month - 1] = item.investment || 0;
      }
    });

    // Consumption entries are retained for audit, but active dashboard cash flow
    // is derived from active investment records so deleted investments are excluded.

    const investmentCurrentValueTotals = new Array(12).fill(0);
    investmentCurrentAgg.forEach((item) => {
      if (item._id.month >= 1 && item._id.month <= 12) {
        investmentCurrentValueTotals[item._id.month - 1] = item.currentValue || 0;
      }
    });

    const monthlyExpenses = MONTH_LABELS.map((month, idx) => {
      const expense = expenseTotals[idx] || 0;
      const income = incomeTotals[idx] || 0;
      const investment = investmentTotals[idx] || 0;
      const investmentCurrentValue = investmentCurrentValueTotals[idx] || 0;
      const availableBalance = income - expense - investment;
      return {
        month,
        expenses: expense,
        income,
        investment,
        investmentCurrentValue,
        availableBalance,
        netWorth: availableBalance + investmentCurrentValue,
        savings: availableBalance
      };
    });

    res.json({ year, monthlyExpenses });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to fetch monthly expenses" });
  }
};
