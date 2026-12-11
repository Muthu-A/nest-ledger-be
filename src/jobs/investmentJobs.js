const cron = require("node-cron");
const investmentService = require("../services/investment.service");
const NotificationToken = require("../models/NotificationToken");
const { sendNotification } = require("../services/notification.service");
const socketService = require("../services/socketService");
const Investment = require("../models/Investment");
const goldPriceService = require("../services/goldPrice.service");
const { calculateNextPurchaseDate, getRecurringCycleKey } = require("../utils/recurringDate.util");

function calculateNextClampedMonth(date, dayOfMonth) {
  const base = new Date(date);
  if (Number.isNaN(base.getTime())) return null;
  const target = new Date(base.getFullYear(), base.getMonth() + 1, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(Number(dayOfMonth) || base.getDate(), lastDay));
  target.setHours(0, 0, 0, 0);
  return target;
}

/**
 * Send investment reminders for investments due today
 */
const sendInvestmentReminders = async () => {
  try {
    const investments = await investmentService.getInvestmentsNeedingReminderToday();

    for (const investment of investments) {
      try {
        // Get user notification tokens
        const tokens = await NotificationToken.find({
          userId: investment.userId._id
        }).distinct("token");

        const title = "Investment Reminder";
        const body = `Reminder: ${investment.investmentName} - ${investment.frequency} investment due today. Amount: ₹${investment.amountInvested}`;

        if (tokens.length > 0) {
          await sendNotification(tokens, title, body, {
            investmentId: investment._id.toString(),
            type: "investment_reminder"
          });

          // Emit socket event
          socketService.emitToFamily(
            investment.familyId.toString(),
            "investment:reminder",
            {
              investment: {
                _id: investment._id,
                investmentName: investment.investmentName,
                amountInvested: investment.amountInvested,
                frequency: investment.frequency
              },
              message: `Reminder: ${investment.investmentName} investment due today`
            }
          );

          console.log(`Investment reminder sent for: ${investment.investmentName}`);
        } else {
          console.log(`No notification tokens for investment ${investment._id}. Advancing reminder date without sending push.`);
        }

        const nextReminderDate = await investmentService.advanceInvestmentReminder(investment);
        console.log(`Advanced reminder for ${investment._id} to ${nextReminderDate || "none"}`);
      } catch (error) {
        console.error(`Failed to send reminder for investment ${investment._id}:`, error);
      }
    }
  } catch (error) {
    console.error("Failed to send investment reminders:", error);
  }
};

/**
 * Process recurring gold investments that are due
 */
const processGoldRecurringInvestments = async () => {
  try {
    const now = new Date();
    const frequencies = ["Monthly", "Quarterly", "HalfYearly", "Yearly"];

    const investments = await Investment.find({
      category: "Gold",
      frequency: { $in: frequencies },
      status: "ACTIVE",
      nextPurchaseDate: { $lte: now }
    }).lean();

    console.log(`Found ${investments.length} recurring gold investments to process`);

    for (const inv of investments) {
      try {
        // Compute cycle key to avoid duplicate processing for same cycle
        const cycleKey = getRecurringCycleKey(inv.nextPurchaseDate || inv.purchaseDate, inv.frequency);

        // Fetch rate
        const purity = inv.gold && inv.gold.purity ? inv.gold.purity : "24K";
        const goldRate = await goldPriceService.getGoldRate(purity, "INR");
        const weight = goldPriceService.calculateWeight(inv.amountInvested, goldRate.ratePerGram);

        if (inv.recurringEndDate && inv.nextPurchaseDate && new Date(inv.nextPurchaseDate) > new Date(inv.recurringEndDate)) {
          await Investment.updateOne({ _id: inv._id }, { status: "CLOSED", nextPurchaseDate: null });
          continue;
        }

        if (inv.recurringEntryCount != null) {
          const completedCount = await Investment.countDocuments({ recurringParentId: inv._id, isDeleted: false });
          if (completedCount >= inv.recurringEntryCount) {
            await Investment.updateOne({ _id: inv._id }, { status: "CLOSED", nextPurchaseDate: null });
            continue;
          }
        }

        const scheduledDate = inv.nextPurchaseDate ? new Date(inv.nextPurchaseDate) : new Date(inv.purchaseDate);

        // Create historical transaction payload
        const payload = {
          familyId: inv.familyId,
          userId: inv.userId,
          investmentName: inv.investmentName || "Recurring Gold Investment",
          category: "Gold",
          amountInvested: inv.amountInvested,
          currentValue: inv.amountInvested || 0,
          platform: inv.platform || null,
          frequency: "OneTime",
          purchaseDate: scheduledDate,
          reminderEnabled: false,
          reminderDate: null,
          notes: `Recurring gold investment for cycle ${cycleKey}`,
          status: "ACTIVE",
          gold: {
            purity,
            ratePerGram: goldRate.ratePerGram,
            weightGrams: weight,
            currency: "INR",
            rateTimestamp: scheduledDate,
            rateSource: goldRate.source,
            isEstimatedWeight: true
          },
          recurringParentId: inv._id,
          recurringCycleKey: cycleKey
        };

        try {
          // Use the shared investment workflow, which preserves the disabled legacy path
          // and applies funding policy when locally enabled. The recurring cycle key remains
          // the idempotency key for this application-level attempt.
          payload.operationType = 'recurring-gold';
          payload.idempotencyKey = `recurring-gold:${String(inv._id)}:${cycleKey}`;
          const created = await investmentService.createInvestment(payload);

          // Notify family via sockets
          socketService.emitToFamily(inv.familyId.toString(), "investment:created", { investment: created });
          console.log(`Created recurring gold transaction for parent ${inv._id} cycle ${cycleKey}`);
        } catch (err) {
          // Duplicate key or other save error - log and continue
          if (err && err.code === 11000) {
            console.log(`Skipping duplicate recurring transaction for parent ${inv._id} cycle ${cycleKey}`);
          } else {
            console.error(`Failed to create recurring transaction for ${inv._id}:`, err.message || err);
          }
        }

        // Update parent investment nextPurchaseDate and lastProcessedAt
        const nextDate = inv.frequency === "Monthly"
          ? calculateNextClampedMonth(
              inv.nextPurchaseDate || inv.purchaseDate,
              inv.reminderDayOfMonth || (inv.reminderDate ? new Date(inv.reminderDate).getDate() : new Date(inv.purchaseDate).getDate())
            )
          : (calculateNextPurchaseDate(inv.nextPurchaseDate || inv.purchaseDate, inv.frequency) || null);
        await Investment.updateOne({ _id: inv._id }, { nextPurchaseDate: nextDate, lastProcessedAt: new Date() });
      } catch (err) {
        console.error(`Error processing recurring gold investment ${inv._id}:`, err.message || err);
      }
    }
  } catch (error) {
    console.error("Recurring gold investment job failed:", error);
  }
};

/**
 * Start all investment scheduled jobs
 */
const checkPostOfficeMaturityReminders = async () => {
  try {
    const investments = await Investment.find({
      category: { $in: ["postOffice", "PPF", "T_BILL"] },
      status: "ACTIVE",
      maturityDate: { $ne: null },
      isDeleted: false
    }).populate("userId", "name email").lean();

    const today = new Date();
    for (const investment of investments) {
      if (!investment.maturityDate) continue;
      const maturityDate = new Date(investment.maturityDate);
      const diffDays = Math.ceil((maturityDate - today) / (1000 * 60 * 60 * 24));
      if (diffDays < 0 || diffDays > 30) continue;

      const tokens = await NotificationToken.find({ userId: investment.userId && investment.userId._id ? investment.userId._id : investment.userId }).distinct("token");
      const label = investment.category === "T_BILL" ? "T-Bill" : investment.category === "PPF" ? "PPF" : (investment.scheme || "Post Office");
      const title = `${label} maturity reminder`;
      const body = `${investment.investmentName} (${label}) matures in ${diffDays} day(s).`;
      if (tokens.length > 0) {
        await sendNotification(tokens, title, body, {
          investmentId: investment._id.toString(),
          type: "maturity_reminder"
        });
      }
    }
  } catch (error) {
    console.error("Maturity reminder job failed:", error.message || error);
  }
};

const startInvestmentJobs = () => {
  // Run investment reminders every day at 8:00 AM
  cron.schedule("0 8 * * *", () => {
    console.log("Running daily investment reminder job...");
    sendInvestmentReminders();
  });

  cron.schedule("0 9 * * *", () => {
    console.log("Running daily post office maturity reminder job...");
    checkPostOfficeMaturityReminders();
  });

  // Run recurring gold processing once a day at 02:00 AM
  cron.schedule("0 2 * * *", () => {
    console.log("Running daily recurring gold investment job...");
    processGoldRecurringInvestments();
  });

  console.log("Investment scheduled jobs started");
};

module.exports = {
  sendInvestmentReminders,
  startInvestmentJobs,
  processGoldRecurringInvestments,
  checkPostOfficeMaturityReminders
};
