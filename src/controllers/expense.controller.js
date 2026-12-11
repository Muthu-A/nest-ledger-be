const mongoose = require("mongoose");
const Expense = require("../models/Expense");
const socketService = require("../services/socketService");
const { makeActivityMessage } = require("../socket/socketEvents");
const { getAllSubcategories } = require("../utils/expenseCategories");
const {
  getMonthEndExclusiveUtc,
  getMonthStartUtc,
  getPreviousMonth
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

function offsetReportingMonth(monthKey, offset) {
  const [year, month] = monthKey.split("-").map(Number);
  const monthIndex = year * 12 + month - 1 + offset;
  const minimumMonthIndex = 1000 * 12;
  if (monthIndex < minimumMonthIndex) return null;
  const targetYear = Math.floor(monthIndex / 12);
  const targetMonth = (monthIndex % 12) + 1;
  return `${targetYear}-${String(targetMonth).padStart(2, "0")}`;
}

exports.getExpenses = async (req, res) => {
  try {
    // Apply a range only when the caller supplied a reporting month.
    const { monthRange } = req;
    const match = {};
    // require auth: show only for user's family
    const familyId = req.user && req.user.familyId ? req.user.familyId : null;
    if (familyId) match.familyId = familyId;
    if (monthRange && monthRange.startDate && monthRange.endDate) {
      match.date = { $gte: monthRange.startDate, $lt: monthRange.endDate };
    }

    // Fetch expense documents first and populate bill title when available
    const expenses = await Expense.find(match)
      .sort({ date: -1 })
      .populate("createdBy", "name")
      .populate("billId", "title")
      .lean();

    // Build response entries from expenses, including billTitle when available
    const expensesWithCreator = expenses.map((expense) => ({
      ...expense,
      createdByName: expense.createdBy?.name || null,
      billTitle: expense.billId?.title || null
    }));

    // Additionally, include any Payments (bill payments) in the same date range that do not yet have an Expense record
    // This ensures the Expenses API lists bill payments even before a migration or expense-generation has run.
    try {
      const Payment = require("../models/Payment");

      // Find all billPaymentIds already represented as expenses
      const representedPaymentIds = expenses
        .filter(e => e.source === "BILL" && e.billPaymentId)
        .map(e => String(e.billPaymentId));

      // Build payment query matching family and paidDate range; exclude those already represented
      const paymentQuery = {};
      if (familyId) paymentQuery.familyId = familyId;
      if (monthRange && monthRange.startDate && monthRange.endDate) {
        paymentQuery.paidDate = { $gte: monthRange.startDate, $lt: monthRange.endDate };
      }
      if (representedPaymentIds.length > 0) paymentQuery._id = { $nin: representedPaymentIds };

      const unmatchedPayments = await Payment.find(paymentQuery)
        .sort({ paidDate: -1 })
        .populate("createdBy", "name")
        .populate("billId", "title")
        .lean();

      // Map payments into expense-like objects (non-persistent)
      const paymentAsExpenses = unmatchedPayments.map(p => ({
        _id: `payment-${p._id}`,
        category: undefined,
        subCategory: undefined,
        amount: p.amount,
        date: p.paidDate,
        notes: p.notes || undefined,
        familyId: p.familyId,
        createdBy: p.createdBy,
        createdByName: p.createdBy?.name || null,
        source: "BILL",
        billId: p.billId || null,
        billPaymentId: p._id,
        billTitle: p.billId?.title || null,
        // mark as synthetic so callers can tell it's not stored in expenses collection
        _syntheticPayment: true
      }));

      // Merge and sort by date descending
      const merged = [...expensesWithCreator, ...paymentAsExpenses].sort((a, b) => {
        const da = new Date(a.date || a.paidDate || 0).getTime();
        const db = new Date(b.date || b.paidDate || 0).getTime();
        return db - da;
      });

      return res.json(merged);
    } catch (innerErr) {
      // If payments can't be fetched for any reason, fall back to returning stored expenses only
      console.error("Error while fetching payments for expense merge:", innerErr);
      return res.json(expensesWithCreator);
    }
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to fetch expenses" });
  }
};

exports.createExpense = async (req, res) => {
  try {
    const { category, subCategory, amount, date, notes } = req.body;

    if (!category || amount == null || !date) {
      return res.status(400).json({
        message: "category, amount, and date are required"
      });
    }

    // Convert category to lowercase for consistency
    const categoryLowercase = category.toLowerCase();

    // Validate category
    const subcategories = getAllSubcategories();
    if (!subcategories[categoryLowercase]) {
      return res.status(400).json({
        message: `Invalid category: ${category}. Please use a valid expense subcategory.`,
        validCategories: Object.keys(subcategories)
      });
    }

    const payload = {
      category: categoryLowercase,
      subCategory,
      amount,
      date: new Date(date),
      notes
    };

    // attach familyId and createdBy when available
    if (req.user && req.user.familyId) payload.familyId = req.user.familyId;
    if (req.user && req.user.id) payload.createdBy = req.user.id;

    const expense = await Expense.create(payload);

    // Emit to family via socket service
    if (payload.familyId) {
      const actor = { id: req.user ? req.user.id : null, name: req.user ? req.user.name : null };
      socketService.emitToFamily(payload.familyId, "expense-created", { data: expense, actor });
      // activity message
      const msg = makeActivityMessage(req.user ? req.user.name : "Someone", "added", categoryLowercase, amount);
      socketService.emitToFamily(payload.familyId, "activity-created", { message: msg, meta: { type: "expense", expenseId: expense._id }, actor });
    }

    res.status(201).json(expense);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to create expense" });
  }
};

exports.updateExpense = async (req, res) => {
  try {
    const { id } = req.params;
    
    if (!req.user) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    // allow null req.user.familyId (personal context)

    // Only allow specific fields to be updated
    const allowedFields = ['category', 'subCategory', 'amount', 'date', 'notes'];
    const updates = {};
    
    allowedFields.forEach(field => {
      if (field in req.body) {
        updates[field] = req.body[field];
      }
    });

    // Special handling for date field
    if (updates.date) {
      updates.date = new Date(updates.date);
    }

    // Verify ownership: expense must belong to user's family
    const expense = await Expense.findOneAndUpdate(
      { _id: id, familyId: req.user.familyId },
      updates,
      { new: true }
    );
    
    if (!expense) return res.status(404).json({ message: "Expense not found" });

    // emit
    const familyId = req.user.familyId;
    if (familyId) {
      const actor = { id: req.user ? req.user.id : null, name: req.user ? req.user.name : null };
      socketService.emitToFamily(familyId, "expense-updated", { data: expense, actor });
      const msg = makeActivityMessage(req.user ? req.user.name : "Someone", "updated", expense.category || "expense", expense.amount);
      socketService.emitToFamily(familyId, "activity-created", { message: msg, meta: { type: "expense", expenseId: expense._id }, actor });
    }

    res.json(expense);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to update expense" });
  }
};

exports.deleteExpense = async (req, res) => {
  try {
    const { id } = req.params;
    
    if (!req.user) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    // allow null req.user.familyId (personal context)

    // Verify ownership: expense must belong to user's family
    const expense = await Expense.findOneAndDelete({ _id: id, familyId: req.user.familyId });
    
    if (!expense) return res.status(404).json({ message: "Expense not found" });

    const familyId = req.user.familyId;
    if (familyId) {
      const actor = { id: req.user ? req.user.id : null, name: req.user ? req.user.name : null };
      socketService.emitToFamily(familyId, "expense-deleted", { id: expense._id, actor });
      const msg = makeActivityMessage(req.user ? req.user.name : "Someone", "deleted", expense.category || "expense", expense.amount);
      socketService.emitToFamily(familyId, "activity-created", { message: msg, meta: { type: "expense", expenseId: expense._id }, actor });
    }

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to delete expense" });
  }
};

// Expense Dashboard: Returns aggregated expense analytics for the selected month
exports.getExpenseDashboard = async (req, res) => {
  try {
    const { monthRange } = req;
    if (!monthRange) {
      return res.status(400).json({
        success: false,
        message: "Month parameter is required"
      });
    }

    const familyId = req.user?.familyId;
    if (familyId === undefined) {
      return res.status(403).json({
        success: false,
        message: "Family ID is required"
      });
    }

    // familyMatch is either an ObjectId (for family) or null (personal context)
    const familyMatch = familyId ? new mongoose.Types.ObjectId(familyId) : null;

    const { year, monthKey, startDate, endDate } = monthRange;
    const previousMonth = getPreviousMonth(monthKey);
    const rollingThreeMonthStart = offsetReportingMonth(monthKey, -2);
    const previousThreeMonthStart = offsetReportingMonth(monthKey, -3);
    const threeMonthSourceCoverageKnown = false;
    const averageMonthlyExpenseStatus =
      rollingThreeMonthStart && threeMonthSourceCoverageKnown
        ? "available"
        : "unavailable";
    const averageChangePercentageStatus =
      rollingThreeMonthStart &&
      previousThreeMonthStart &&
      threeMonthSourceCoverageKnown
        ? "available"
        : "unavailable";

    // Get current month expenses
    const currentMonthExpenses = await Expense.aggregate([
      {
        $match: {
          familyId: familyMatch,
          date: { $gte: startDate, $lt: endDate }
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: "$amount" },
          count: { $sum: 1 },
          maxExpense: { $max: "$amount" }
        }
      }
    ]);

    const currentTotal = currentMonthExpenses[0]?.total || 0;
    const currentCount = currentMonthExpenses[0]?.count || 0;

    // Get previous month expenses
    const prevMonthExpenses = previousMonth
      ? await Expense.aggregate([
          {
            $match: {
              familyId: familyMatch,
              date: {
                $gte: getMonthStartUtc(previousMonth),
                $lt: getMonthEndExclusiveUtc(previousMonth)
              }
            }
          },
          {
            $group: {
              _id: null,
              total: { $sum: "$amount" }
            }
          }
        ])
      : [];
    const prevTotal =
      previousMonth === null ? null : prevMonthExpenses[0]?.total || 0;

    // Calculate percentage change month-over-month
    const expenseChangePercentage =
      prevTotal === null
        ? null
        : prevTotal === 0
          ? currentTotal === 0
            ? 0
            : 100
          : Math.round(((currentTotal - prevTotal) / prevTotal) * 1000) / 10;

    // Get highest expense
    const highestExpenseDoc = await Expense.findOne({
      familyId: familyMatch,
      date: { $gte: startDate, $lt: endDate }
    }).sort({ amount: -1 }).lean();

    const highestExpense = highestExpenseDoc ? {
      amount: highestExpenseDoc.amount,
      category: highestExpenseDoc.category || "Unknown",
      date: highestExpenseDoc.date
    } : {
      amount: 0,
      category: "N/A",
      date: null
    };

    // Get all 12 months for the selected year
    const yearStartDate = getMonthStartUtc(`${year}-01`);
    const yearEndExclusive = getMonthEndExclusiveUtc(`${year}-12`);
    const yearExpenses = await Expense.aggregate([
      {
        $match: {
          familyId: familyMatch,
          date: { $gte: yearStartDate, $lt: yearEndExclusive }
        }
      },
      {
        $group: {
          _id: {
            month: { $month: { date: "$date", timezone: "Asia/Kolkata" } }
          },
          total: { $sum: "$amount" },
          count: { $sum: 1 }
        }
      },
      { $sort: { "_id.month": 1 } }
    ]);

    const monthlyTrendMap = new Map();
    yearExpenses.forEach((item) => {
      monthlyTrendMap.set(item._id.month, {
        expense: item.total || 0,
        transactions: item.count || 0
      });
    });

    const monthlyTrend = MONTH_LABELS.map((label, idx) => {
      const trendData = monthlyTrendMap.get(idx + 1) || { expense: 0, transactions: 0 };
      return {
        month: label,
        expense: trendData.expense,
        transactions: trendData.transactions
      };
    });

    // Get category breakdown for current month
    const categoryBreakdown = await Expense.aggregate([
      {
        $match: {
          familyId: familyMatch,
          date: { $gte: startDate, $lt: endDate }
        }
      },
      {
        $group: {
          _id: "$category",
          amount: { $sum: "$amount" }
        }
      },
      { $sort: { amount: -1 } }
    ]);

    const categoryBreakdownData = categoryBreakdown.map(item => ({
      category: item._id || "Uncategorized",
      amount: item.amount || 0,
      percentage: currentTotal > 0 ? Math.round((item.amount / currentTotal) * 100 * 100) / 100 : 0
    }));

    res.json({
      success: true,
      data: {
        summary: {
          totalExpenses: currentTotal,
          expenseChangePercentage,
          averageMonthlyExpense: null,
          averageMonthlyExpenseStatus,
          averageChangePercentage: null,
          averageChangePercentageStatus,
          highestExpense,
          totalTransactions: currentCount
        },
        monthlyTrend,
        categoryBreakdown: categoryBreakdownData
      }
    });
  } catch (error) {
    console.error("Error in getExpenseDashboard:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch expense dashboard"
    });
  }
};
