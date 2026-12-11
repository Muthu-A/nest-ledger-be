const mongoose = require("mongoose");
const Income = require("../models/Income");
const Expense = require("../models/Expense");
const FamilyMember = require("../models/FamilyMember");
const socketService = require("../services/socketService");
const { makeActivityMessage } = require("../socket/socketEvents");
const { filterAllowedFields, getFamilyIdAndVerifyOwnership } = require("../utils/validation");
const { FundingLedgerRepository, ENTRY_TYPES } = require("../services/fundingLedger.service");
const {
  getMonthEndExclusiveUtc,
  getMonthStartUtc,
  parseReportingMonth
} = require("../utils/businessPeriod");

async function invalidateIncomeFundingCredit(income, familyId, actorUserId) {
  if (!income || !familyId || !income._id) return;

  const repository = new FundingLedgerRepository();
  const idempotencyKey = `income-invalidate:${String(income._id)}`;
  await repository.createEntry({
    entryId: `income-invalidation-${String(income._id)}`,
    familyId: String(familyId),
    entryType: ENTRY_TYPES.SOURCE_INVALIDATION,
    amountPaise: 0,
    sourceId: `income-${String(income._id)}`,
    invalidatesEntryId: `income-credit-${String(income._id)}`,
    relatedEntryIds: [`income-credit-${String(income._id)}`],
    approvalTimestamp: new Date(),
    approvedBy: actorUserId || null,
    invalidatedBy: actorUserId || null,
    invalidatedReason: 'Income record changed or deleted',
    recordedAt: new Date(),
    idempotencyKey
  });
}

async function syncIncomeFundingCredit(income, familyId, actorUserId) {
  if (!income || !familyId || !income._id) return;

  const amountPaise = Math.round(Number(income.amount || 0) * 100);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) return;

  const incomeDate = new Date(income.date);
  if (Number.isNaN(incomeDate.getTime())) return;

  const sourcePeriod = `${incomeDate.getFullYear()}-${String(incomeDate.getMonth() + 1).padStart(2, "0")}`;
  const sourceId = `income-${String(income._id)}`;
  const repository = new FundingLedgerRepository();
  const idempotencyKey = `income-source:${String(income._id)}`;

  await repository.createEntry({
    entryId: `income-credit-${String(income._id)}`,
    familyId: String(familyId),
    entryType: ENTRY_TYPES.SOURCE_CREDIT,
    amountPaise,
    sourceId,
    sourceLineageId: sourceId,
    sourcePeriod,
    verifiedSourceStartDate: incomeDate,
    evidenceReference: `Income:${String(income._id)}`,
    approvalTimestamp: new Date(),
    approvedBy: actorUserId || income.createdBy || null,
    effectiveDate: incomeDate,
    recordedAt: new Date(),
    idempotencyKey,
    investmentId: null,
    investmentReference: null
  });
}

exports.getIncomes = async (req, res) => {
  try {
    const { monthRange } = req;
    
    const familyId = await getFamilyIdAndVerifyOwnership(req, FamilyMember);
    if (familyId === undefined) {
      return res.status(403).json({ message: "Family context required" });
    }
    
    const familyObjectId = new mongoose.Types.ObjectId(familyId);
    const match = { familyId: familyObjectId };
    if (monthRange && monthRange.startDate && monthRange.endDate) {
      match.date = { $gte: monthRange.startDate, $lt: monthRange.endDate };
    }
    const incomes = await Income.find(match).sort({ date: -1 }).populate("createdBy", "name").lean();

    // totalIncome = sum of all incomes in current month (from returned incomes)
    const currentMonthTotal = incomes.reduce((sum, inc) => sum + (inc.amount || 0), 0);
    const totalIncome = Math.round(currentMonthTotal * 100) / 100;

    const expenseMatch = { familyId: familyObjectId };
    if (monthRange && monthRange.startDate && monthRange.endDate) {
      expenseMatch.date = { $gte: monthRange.startDate, $lt: monthRange.endDate };
    }

    const currentMonthExpenseAgg = await Expense.aggregate([
      { $match: expenseMatch },
      { $group: { _id: null, total: { $sum: "$amount" } } },
      { $project: { _id: 0, total: 1 } }
    ]);
    const currentMonthExpense = currentMonthExpenseAgg.length ? currentMonthExpenseAgg[0].total : 0;
    const currentMonthSavings = Math.round((totalIncome - currentMonthExpense) * 100) / 100;

    // For yearly/monthly based stats, use current year (or monthRange.year if present)
    const statsMonth = monthRange
      ? monthRange.monthKey
      : parseReportingMonth(null);
    const yearForStats = Number(statsMonth.slice(0, 4));
    const startOfYear = getMonthStartUtc(`${yearForStats}-01`);
    const endOfYear = getMonthEndExclusiveUtc(`${yearForStats}-12`);

    const monthlyAgg = await Income.aggregate([
      {
        $match: {
          familyId: familyObjectId,
          date: { $gte: startOfYear, $lt: endOfYear }
        }
      },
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

    const monthlyTotals = new Array(12).fill(0);
    monthlyAgg.forEach((m) => {
      if (m.month >= 1 && m.month <= 12) monthlyTotals[m.month - 1] = m.total;
    });

    const yearlyTotal = Math.round(monthlyTotals.reduce((s, v) => s + v, 0) * 100) / 100;
    const averageIncome = Math.round((yearlyTotal / 12) * 100) / 100; // average per month across 12 months
    const highestIncome = Math.round(Math.max(...monthlyTotals) * 100) / 100; // highest monthly total

    // highestEntry = largest single income record in the returned set
    const highestEntry = incomes.reduce((max, inc) => Math.max(max, inc.amount || 0), 0);
    const incomeSourcesCount = new Set(incomes.map((inc) => inc.source)).size;

    res.json({
      incomes,
      stats: {
        totalIncome,
        averageIncome,
        highestIncome,
        highestEntry,
        incomeSourcesCount,
        currentMonthExpense: Math.round(currentMonthExpense * 100) / 100,
        currentMonthSavings
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to fetch incomes" });
  }
};

exports.createIncome = async (req, res) => {
  try {
    const { amount, source, date, notes } = req.body;

    if (amount == null || !source || !date) {
      return res.status(400).json({
        message: "amount, source, and date are required"
      });
    }

    const payload = { amount, source, date: new Date(date), notes };
    if (req.user && req.user.familyId) payload.familyId = req.user.familyId;
    if (req.user && (req.user.id || req.user._id)) payload.createdBy = req.user.id || req.user._id;

    const createdIncome = await Income.create(payload);
    const income = await Income.findById(createdIncome._id).populate("createdBy", "name").lean();

    await syncIncomeFundingCredit(income, payload.familyId, req.user ? (req.user.id || req.user._id) : null);

    if (payload.familyId) {
      const actor = { id: req.user ? req.user.id : null, name: req.user ? req.user.name : null };
      socketService.emitToFamily(payload.familyId, "income-created", { data: income, actor });
      const msg = makeActivityMessage(req.user ? req.user.name : "Someone", "added", source, amount);
      socketService.emitToFamily(payload.familyId, "activity-created", { message: msg, meta: { type: "income", incomeId: createdIncome._id }, actor });
    }

    res.status(201).json(income);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to create income" });
  }
};

exports.updateIncome = async (req, res) => {
  try {
    const { id } = req.params;
    
    const familyId = await getFamilyIdAndVerifyOwnership(req, FamilyMember);
    if (familyId === undefined) {
      return res.status(403).json({ message: "Family context required" });
    }

    // Only allow specific fields to be updated
    const allowedFields = ['amount', 'source', 'date', 'notes'];
    const updateData = {};
    
    allowedFields.forEach(field => {
      if (field in req.body) {
        updateData[field] = req.body[field];
      }
    });

    // Special handling for date field
    if (updateData.date) {
      updateData.date = new Date(updateData.date);
    }

    // Verify ownership: the income must belong to the user's family
    const updatedIncome = await Income.findOneAndUpdate(
      { _id: id, familyId },
      updateData,
      { new: true }
    ).populate("createdBy", "name");

    if (!updatedIncome) {
      return res.status(404).json({ message: "Income not found" });
    }

    await invalidateIncomeFundingCredit(updatedIncome, familyId, req.user ? (req.user.id || req.user._id) : null);
    await syncIncomeFundingCredit(updatedIncome, familyId, req.user ? (req.user.id || req.user._id) : null);

    // emit
    if (familyId) {
      const actor = { id: req.user ? req.user.id : null, name: req.user ? req.user.name : null };
      socketService.emitToFamily(familyId, "income-updated", { data: updatedIncome, actor });
      const msg = makeActivityMessage(req.user ? req.user.name : "Someone", "updated", updatedIncome.source, updatedIncome.amount);
      socketService.emitToFamily(familyId, "activity-created", { message: msg, meta: { type: "income", incomeId: updatedIncome._id }, actor });
    }

    res.json(updatedIncome);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to update income" });
  }
};

exports.deleteIncome = async (req, res) => {
  try {
    const { id } = req.params;
    
    if (!req.user) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    // allow null req.user.familyId (personal context)

    // Verify ownership: only delete income belonging to user's family
    const deletedIncome = await Income.findOneAndDelete({ _id: id, familyId: req.user.familyId });

    if (!deletedIncome) {
      return res.status(404).json({ message: "Income not found" });
    }

    await invalidateIncomeFundingCredit(deletedIncome, req.user.familyId, req.user.id || req.user._id);

    // Deleting income must not delete unrelated expense records.

    const familyId = deletedIncome.familyId;
    if (familyId) {
      const actor = { id: req.user ? req.user.id : null, name: req.user ? req.user.name : null };
      socketService.emitToFamily(familyId, "income-deleted", { id: deletedIncome._id, actor });
      const msg = makeActivityMessage(req.user ? req.user.name : "Someone", "deleted", deletedIncome.source, deletedIncome.amount);
      socketService.emitToFamily(familyId, "activity-created", { message: msg, meta: { type: "income", incomeId: deletedIncome._id }, actor });
    }

    res.json({ message: "Income deleted" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to delete income" });
  }
};
