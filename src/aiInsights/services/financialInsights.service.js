const mongoose = require("mongoose");
const Income = require("../../models/Income");
const Expense = require("../../models/Expense");
const Budget = require("../../models/Budget");
const Goal = require("../../models/Goal");
const Investment = require("../../models/Investment");
const Bill = require("../../models/Bill");
const Family = require("../../models/Family");
const Loan = require("../../models/Loan");
const wealthService = require("../../services/wealth.service");
const { createAIProvider } = require("./providerFactory");
const FinancialInsightsPromptBuilder = require("./financialInsightsPromptBuilder");
const FinancialCalculationService = require("./financialCalculation.service");
const { validateResponse } = require("./financialInsightsValidator");

const isDebug = process.env.NODE_ENV !== "production";
const approximateTokenCount = (text) =>
  Math.max(0, Math.ceil((text || "").length / 4));

class FinancialInsightsService {
  constructor() {
    this.provider = createAIProvider();
    this.promptBuilder = new FinancialInsightsPromptBuilder();
    this.calculationService = new FinancialCalculationService();
  }

  async getFinancialInsights(familyId, userId = null, month = null) {
    const safeFamilyId =
      familyId && mongoose.Types.ObjectId.isValid(String(familyId))
        ? String(familyId)
        : null;
    const now = month ? new Date(month) : new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const yearStart = new Date(now.getFullYear(), 0, 1);
    const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevMonthEnd = new Date(now.getFullYear(), now.getMonth(), 1);

    let currentMonthIncome = [];
    let previousMonthIncome = [];
    let yearlyIncomeData = [];
    let expenseData = [];
    let previousMonthExpenseData = [];
    let budgetData = [];
    let goalData = [];
    let investmentData = [];
    let billData = [];
    let family = null;
    let wealthData = null;
    let liabilitiesData = [];

    if (safeFamilyId) {
      const familyPromise = Family.findById(safeFamilyId).lean();
      const wealthPromise = wealthService.getWealthSummary(safeFamilyId, now);
      const liabilitiesPromise = Loan.find({ familyId: safeFamilyId }).lean();
      const baseQuery = { familyId: safeFamilyId };

      [
        currentMonthIncome,
        previousMonthIncome,
        yearlyIncomeData,
        expenseData,
        previousMonthExpenseData,
        budgetData,
        goalData,
        investmentData,
        billData,
        family,
        wealthData,
        liabilitiesData,
      ] = await Promise.all([
        Income.find({
          ...baseQuery,
          date: { $gte: monthStart, $lt: monthEnd },
        }).lean(),
        Income.find({
          ...baseQuery,
          date: { $gte: prevMonthStart, $lt: prevMonthEnd },
        }).lean(),
        Income.find({
          ...baseQuery,
          date: { $gte: yearStart, $lt: monthEnd },
        }).lean(),
        Expense.find({
          ...baseQuery,
          date: { $gte: monthStart, $lt: monthEnd },
        }).lean(),
        Expense.find({
          ...baseQuery,
          date: { $gte: prevMonthStart, $lt: prevMonthEnd },
        }).lean(),
        Budget.find(baseQuery).lean(),
        Goal.find({ ...baseQuery, status: { $ne: "ARCHIVED" } }).lean(),
        Investment.find({ ...baseQuery, isDeleted: false }).lean(),
        Bill.find(baseQuery).lean(),
        familyPromise,
        wealthPromise,
        liabilitiesPromise,
      ]);
    } else if (familyId) {
      console.warn(
        "AI financial insights skipped because familyId is missing or invalid.",
      );
    }

    const aiContext = this.calculationService.buildAIContext({
      currentMonthIncome,
      previousMonthIncome,
      yearlyIncomeData,
      expenseData,
      previousMonthExpenseData,
      budgetData,
      goalData,
      investmentData,
      billData,
      family,
      familyId: safeFamilyId,
      userId,
      month: monthStart,
      wealthData,
      liabilitiesData,
    });

    const prompt = this.promptBuilder.build(aiContext);

    let parsed = null;
    let responseText = null;
    try {
      responseText = await this.generateWithRetry(prompt);
      parsed = this.parseResponse(responseText);
    } catch (error) {
      if (!error?.retryExhausted) {
        console.warn("AI provider failed on first attempt; falling back if available.");
      }
    }

    if (parsed) {
      parsed = this.sanitizeParsedResponse(parsed, aiContext);
      const validation = validateResponse(parsed);
      if (validation.success) return this.normalizeResponse(parsed, aiContext);

      try {
        const retryPrompt = [
          "The previous response did not validate against the expected schema.",
          `Validation errors: ${JSON.stringify(validation.errors)}`,
          "Please return ONLY valid JSON that conforms to the required structure. Use the supplied data and do not invent any numbers.",
          "\naiContext:",
          JSON.stringify(aiContext, null, 2),
        ].join("\n");

        const retryText = await this.provider.generate(retryPrompt);
        const retryParsed = this.parseResponse(retryText);
        if (retryParsed) {
          const sanitizedRetryParsed = this.sanitizeParsedResponse(
            retryParsed,
            aiContext,
          );
          const retryValidation = validateResponse(sanitizedRetryParsed);
          if (retryValidation.success)
            return this.normalizeResponse(sanitizedRetryParsed, aiContext);
        }
      } catch (err) {
        console.warn("AI provider failed on retry; using fallback response.");
      }
    }

    return this.buildFallbackResponse(aiContext);
  }

  getTransientStatusCode(error) {
    const candidates = [
      error?.status,
      error?.statusCode,
      error?.code,
      error?.error?.status,
      error?.error?.code,
      error?.response?.status,
      error?.response?.data?.error?.status,
      error?.response?.data?.error?.code,
      error?.cause?.status,
      error?.cause?.code,
    ];

    if (typeof error?.message === "string") {
      try {
        const parsedMessage = JSON.parse(error.message);
        if (parsedMessage && typeof parsedMessage === "object") {
          candidates.push(parsedMessage?.error?.code, parsedMessage?.error?.status);
        }
      } catch (errorParsing) {
        // Ignore JSON parse failures for non-JSON error text.
      }
    }

    for (const candidate of candidates) {
      const numericValue = Number(candidate);
      if ([429, 500, 502, 503, 504].includes(numericValue)) return numericValue;
    }

    const lowerMessage = String(error?.message || "").toLowerCase();
    if (
      [
        "rate limit",
        "too many requests",
        "temporarily unavailable",
        "unavailable",
        "timeout",
        "timed out",
        "econnreset",
        "econnrefused",
        "enotfound",
        "network",
        "fetch failed",
      ].some((keyword) => lowerMessage.includes(keyword))
    ) {
      return error?.status || error?.statusCode || error?.code || null;
    }

    return null;
  }

  isTransientAiError(error) {
    return this.getTransientStatusCode(error) !== null;
  }

  async generateWithRetry(prompt) {
    let attempt = 0;
    while (attempt < 2) {
      try {
        return await this.provider.generate(prompt);
      } catch (error) {
        const retryStatus = this.getTransientStatusCode(error);
        if (!this.isTransientAiError(error) || attempt >= 1) {
          if (attempt >= 1) {
            error.retryExhausted = true;
            error.retryStatus = retryStatus || error?.status;
            console.warn("AI provider retry failed after transient retry window.");
          }
          throw error;
        }

        console.warn("AI provider transient failure; retrying once.");

        await new Promise((resolve) => setTimeout(resolve, 1000));
        attempt += 1;
      }
    }

    throw new Error("AI provider retry failed without a provider result.");
  }

  parseResponse(raw) {
    const text = (raw || "").trim();
    if (!text) return null;
    const match = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    const body = match ? match[1] : text;
    try {
      return JSON.parse(body);
    } catch (error) {
      return null;
    }
  }

  sanitizeParsedResponse(parsed, aiContext) {
    if (!parsed || typeof parsed !== "object") return parsed;
    const sanitized = { ...parsed };

    if (Array.isArray(parsed.recommendations)) {
      sanitized.recommendations = parsed.recommendations.filter((item) => {
        const text =
          `${item.title || ""} ${item.description || ""} ${item.action || ""}`.toLowerCase();
        if (
          aiContext.emergencyFund.emergencyFundStatus === "COMPLETED" &&
          text.includes("emergency")
        )
          return false;
        if (
          aiContext.emergencyFund.emergencyFundStatus !== "NOT_CREATED" &&
          text.includes("create") &&
          text.includes("emergency")
        )
          return false;
        if (
          text.includes("₹0") ||
          text.includes("0 monthly") ||
          text.includes("0/month") ||
          text.includes("0 per month")
        )
          return false;
        return true;
      });
    }

    if (Array.isArray(parsed.goalSuggestions)) {
      sanitized.goalSuggestions = parsed.goalSuggestions.filter((item) => {
        const text =
          `${item.goal || ""} ${item.description || ""}`.toLowerCase();
        if (
          text.includes("₹0") ||
          text.includes("0 monthly") ||
          text.includes("0/month") ||
          text.includes("0 per month")
        )
          return false;
        if (
          aiContext.emergencyFund.emergencyFundStatus !== "NOT_CREATED" &&
          text.includes("emergency fund") &&
          text.includes("create")
        )
          return false;
        return true;
      });
    }

    return sanitized;
  }

  normalizeResponse(parsed, aiContext) {
    const fallback = this.buildFallbackResponse(aiContext);
    return {
      summary: {
        financialHealthScore:
          parsed?.summary?.financialHealthScore ||
          fallback.summary.financialHealthScore,
        overallStatus:
          parsed?.summary?.overallStatus || fallback.summary.overallStatus,
        message: parsed?.summary?.message || fallback.summary.message,
      },
      recommendations: Array.isArray(parsed?.recommendations)
        ? parsed.recommendations
        : fallback.recommendations,
      budgetInsights: Array.isArray(parsed?.budgetInsights)
        ? parsed.budgetInsights
        : fallback.budgetInsights,
      spendingInsights: Array.isArray(parsed?.spendingInsights)
        ? parsed.spendingInsights
        : fallback.spendingInsights,
      goalInsights: Array.isArray(parsed?.goalInsights)
        ? parsed.goalInsights
        : fallback.goalInsights,
      investmentInsights: Array.isArray(parsed?.investmentInsights)
        ? parsed.investmentInsights
        : fallback.investmentInsights,
      emergencyFundInsights: Array.isArray(parsed?.emergencyFundInsights)
        ? parsed.emergencyFundInsights
        : fallback.emergencyFundInsights,
      billAlerts: Array.isArray(parsed?.billAlerts)
        ? parsed.billAlerts
        : fallback.billAlerts,
      savingsTips: Array.isArray(parsed?.savingsTips)
        ? parsed.savingsTips
        : fallback.savingsTips,
      achievements: Array.isArray(parsed?.achievements)
        ? parsed.achievements
        : fallback.achievements,
      risks: Array.isArray(parsed?.risks) ? parsed.risks : fallback.risks,
      monthlyForecast: parsed?.monthlyForecast || fallback.monthlyForecast,
      investmentSuggestions: Array.isArray(parsed?.investmentSuggestions)
        ? parsed.investmentSuggestions
        : fallback.investmentSuggestions,
      goalSuggestions: Array.isArray(parsed?.goalSuggestions)
        ? parsed.goalSuggestions
        : fallback.goalSuggestions,
    };
  }

  buildFallbackResponse(aiContext) {
    const recommendations = [];
    const budgetInsights = [];
    const spendingInsights = [];
    const goalInsights = [];
    const investmentInsights = [];
    const emergencyFundInsights = [];
    const achievements = [];
    const risks = [];
    const billAlerts = [];
    const savingsTips = [];
    const goalSuggestions = [];
    const investmentSuggestions = [];

    if (aiContext.spending.savingsRate < 20) {
      recommendations.push({
        type: "savings-rate",
        priority: "high",
        title: "Savings Rate Warning",
        description: `Savings rate is ${aiContext.spending.savingsRate.toFixed(1)}%. Increase your savings rate to strengthen financial resilience.`,
        action: "Reduce discretionary spending",
        icon: "wallet",
      });
    }

    if (aiContext.spending.expenseRatio > 70) {
      recommendations.push({
        type: "expense-control",
        priority: "high",
        title: "Expense Control",
        description:
          "Expenses are consuming a large share of income. Review recurring subscriptions and non-essential spending.",
        action: "Cut non-essential spending",
        icon: "chart",
      });
    }

    if (!aiContext.emergencyFund.hasEmergencyFundGoal) {
      const emergencyFundTarget = Number(aiContext.emergencyFund.emergencyFundTarget);
      const emergencyFundDescription =
        Number.isFinite(emergencyFundTarget) && emergencyFundTarget > 0
          ? `You have not yet created an emergency fund goal. A target of ₹${Math.round(emergencyFundTarget).toLocaleString()} is recommended.`
          : "You have not yet created an emergency fund goal. Consider creating one based on your essential monthly expenses and financial situation.";

      recommendations.push({
        type: "emergency-fund",
        priority: "high",
        title: "Build Emergency Fund",
        description: emergencyFundDescription,
        action: "Create Emergency Fund Goal",
        icon: "shield",
      });
    } else if (aiContext.emergencyFund.emergencyFundStatus === "IN_PROGRESS") {
      recommendations.push({
        type: "emergency-fund",
        priority: "medium",
        title: "Continue Emergency Fund",
        description: `You have saved ₹${Math.round(aiContext.emergencyFund.emergencyFundCurrent).toLocaleString()} of your recommended ₹${Math.round(aiContext.emergencyFund.emergencyFundTarget).toLocaleString()} emergency fund.`,
        action: "Continue Monthly Contributions",
        icon: "shield",
      });
    } else if (aiContext.emergencyFund.emergencyFundStatus === "COMPLETED") {
      achievements.push({
        title: "Emergency Fund Completed",
        description:
          "Your family has successfully built the recommended emergency fund.",
        icon: "shield-check",
      });
    }

    aiContext.budget.overspentCategories.forEach((item) => {
      budgetInsights.push({
        category: item.category,
        message: `${item.category} spending exceeded budget by ₹${Math.round(item.spentAmount - item.budgetAmount).toLocaleString()}.`,
      });
    });

    spendingInsights.push({
      title: "Current savings and spending",
      description: `You have ₹${Math.round(aiContext.spending.savings).toLocaleString()} available after expenses.`,
    });

    aiContext.goals.goals.slice(0, 3).forEach((goal) => {
      if (goal.remainingAmount === 0) {
        goalInsights.push({
          goalName: goal.goalName,
          description: "This goal has already been achieved.",
          status: "Completed",
        });
      } else {
        goalInsights.push({
          goalName: goal.goalName,
          description: `Goal status is ${goal.goalStatus}. Required contribution is ${goal.requiredMonthlyContribution !== null ? `₹${Math.round(goal.requiredMonthlyContribution).toLocaleString()}` : "not determined"}.`,
        });
      }

      if (
        goal.requiredMonthlyContribution !== null &&
        goal.remainingAmount > 0
      ) {
        goalSuggestions.push({
          goal: goal.goalName,
          description: `Aim to contribute ₹${Math.round(goal.requiredMonthlyContribution).toLocaleString()} monthly to stay on track.`,
        });
      }
    });

    if (aiContext.investments.profitLoss > 0) {
      investmentInsights.push({
        title: "Investment growth",
        description: `Investments are currently up by ₹${Math.round(aiContext.investments.profitLoss).toLocaleString()}.`,
      });
    }

    emergencyFundInsights.push({
      title: `Emergency fund ${aiContext.emergencyFund.emergencyFundStatus.toLowerCase()}`,
      description: `Current emergency fund is ₹${Math.round(aiContext.emergencyFund.emergencyFundCurrent).toLocaleString()} compared to a target of ₹${Math.round(aiContext.emergencyFund.emergencyFundTarget).toLocaleString()}.`,
    });

    if (aiContext.risks.issues.length > 0) {
      aiContext.risks.issues.forEach((issue) => risks.push(issue));
    }

    if (aiContext.achievements.details.length > 0) {
      aiContext.achievements.details.forEach((achievement) =>
        achievements.push(achievement),
      );
    }

    if (aiContext.bills.overdueBills > 0) {
      billAlerts.push({
        title: "Overdue Bills",
        description: `${aiContext.bills.overdueBills} bill(s) are overdue. Take action to avoid penalties.`,
      });
    }

    if (aiContext.bills.upcomingBills > 0) {
      billAlerts.push({
        title: "Upcoming Bills",
        description: `${aiContext.bills.upcomingBills} bill(s) are due soon with ₹${Math.round(aiContext.bills.totalUpcomingAmount).toLocaleString()} due.`,
      });
    }

    if (aiContext.spending.savings > 0) {
      savingsTips.push({
        title: "Boost savings",
        description: `Use part of your ₹${Math.round(aiContext.spending.savings).toLocaleString()} monthly savings to build emergency savings or investments.`,
      });
    }

    return {
      summary: {
        financialHealthScore: aiContext.financialHealth.financialHealthScore,
        overallStatus: aiContext.financialHealth.overallStatus,
        message: `Financial health is ${aiContext.financialHealth.overallStatus.toLowerCase()} with a score of ${aiContext.financialHealth.financialHealthScore}.`,
      },
      recommendations,
      budgetInsights,
      spendingInsights,
      goalInsights,
      investmentInsights,
      emergencyFundInsights,
      billAlerts,
      savingsTips,
      achievements,
      risks,
      monthlyForecast: aiContext.forecast,
      investmentSuggestions,
      goalSuggestions,
    };
  }
}

module.exports = new FinancialInsightsService();
