const assert = require("assert");
const service = require("../src/aiInsights/services/financialInsights.service");

function buildAiContext(overrides = {}) {
  return {
    financialHealth: {
      financialHealthScore: 70,
      overallStatus: "Moderate",
      ...overrides.financialHealth,
    },
    spending: {
      savingsRate: 12,
      expenseRatio: 80,
      savings: 15000,
      ...overrides.spending,
    },
    emergencyFund: {
      hasEmergencyFundGoal: false,
      emergencyFundTarget: 0,
      emergencyFundCurrent: 0,
      emergencyFundStatus: "NOT_STARTED",
      ...overrides.emergencyFund,
    },
    budget: {
      overspentCategories: [],
      ...overrides.budget,
    },
    goals: {
      goals: [],
      ...overrides.goals,
    },
    investments: {
      profitLoss: 0,
      ...overrides.investments,
    },
    bills: {
      upcomingBills: 0,
      overdueBills: 0,
      totalUpcomingAmount: 0,
      ...overrides.bills,
    },
    risks: {
      issues: [],
      ...overrides.risks,
    },
    achievements: {
      details: [],
      ...overrides.achievements,
    },
    ...overrides,
  };
}

function run() {
  const zeroTargetResponse = service.buildFallbackResponse(
    buildAiContext({
      emergencyFund: {
        hasEmergencyFundGoal: false,
        emergencyFundTarget: 0,
        emergencyFundCurrent: 0,
        emergencyFundStatus: "NOT_STARTED",
      },
    }),
  );

  const zeroTargetRecommendation = zeroTargetResponse.recommendations.find(
    (item) => item.type === "emergency-fund",
  );
  assert.ok(zeroTargetRecommendation, "Emergency fund fallback recommendation should exist");
  assert.ok(!/₹0/.test(zeroTargetRecommendation.description), "Zero target recommendation must not display ₹0");
  assert.ok(
    !/A target of ₹0 is recommended\./.test(zeroTargetRecommendation.description),
    "Zero target recommendation must not claim ₹0 is recommended",
  );
  assert.ok(
    zeroTargetRecommendation.description.includes("Consider creating one based on your essential monthly expenses and financial situation."),
    "Zero target recommendation should use the neutral fallback wording",
  );

  const positiveTargetResponse = service.buildFallbackResponse(
    buildAiContext({
      emergencyFund: {
        hasEmergencyFundGoal: false,
        emergencyFundTarget: 20000,
        emergencyFundCurrent: 0,
        emergencyFundStatus: "NOT_STARTED",
      },
    }),
  );
  const positiveTargetRecommendation = positiveTargetResponse.recommendations.find(
    (item) => item.type === "emergency-fund",
  );
  assert.ok(
    positiveTargetRecommendation.description.includes("₹20,000"),
    "Positive target fallback should still show the target amount",
  );

  const hasGoalResponse = service.buildFallbackResponse(
    buildAiContext({
      emergencyFund: {
        hasEmergencyFundGoal: true,
        emergencyFundTarget: 20000,
        emergencyFundCurrent: 5000,
        emergencyFundStatus: "IN_PROGRESS",
      },
    }),
  );
  const hasGoalRecommendation = hasGoalResponse.recommendations.find(
    (item) => item.type === "emergency-fund" && item.title === "Build Emergency Fund",
  );
  assert.strictEqual(
    hasGoalRecommendation,
    undefined,
    "Existing emergency fund goals should not create a create-goal recommendation",
  );

  const unrelatedResponse = service.buildFallbackResponse(
    buildAiContext({
      emergencyFund: {
        hasEmergencyFundGoal: false,
        emergencyFundTarget: 0,
        emergencyFundCurrent: 0,
        emergencyFundStatus: "NOT_STARTED",
      },
      budget: {
        overspentCategories: [{ category: "Groceries", spentAmount: 7000, budgetAmount: 5000 }],
      },
      goals: {
        goals: [{ goalName: "Vacation", goalStatus: "ON_TRACK", remainingAmount: 2000, requiredMonthlyContribution: 1000 }],
      },
    }),
  );
  assert.ok(Array.isArray(unrelatedResponse.budgetInsights), "Budget insights should remain unchanged");
  assert.ok(Array.isArray(unrelatedResponse.goalInsights), "Goal insights should remain unchanged");

  console.log("FinancialInsights fallback emergency fund tests passed");
}

run();
