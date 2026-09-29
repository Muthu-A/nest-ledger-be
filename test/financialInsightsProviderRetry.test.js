const assert = require("assert");
const financialInsightsService = require("../src/aiInsights/services/financialInsights.service");

function createTransient503Error() {
  const error = new Error(
    '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}',
  );
  error.status = 503;
  error.code = undefined;
  return error;
}

async function testRetrySucceeds() {
  const originalProvider = financialInsightsService.provider;

  try {
    let callCount = 0;
    financialInsightsService.provider = {
      async generate() {
        callCount += 1;
        if (callCount === 1) {
          throw createTransient503Error();
        }
        return "```json\n{\"summary\":{\"financialHealthScore\":80},\"recommendations\":[],\"budgetInsights\":[],\"spendingInsights\":[],\"goalInsights\":[],\"investmentInsights\":[],\"emergencyFundInsights\":[],\"billAlerts\":[],\"savingsTips\":[],\"achievements\":[],\"risks\":[],\"monthlyForecast\":{},\"investmentSuggestions\":[],\"goalSuggestions\":[]}\n```";
      },
    };

    const result = await financialInsightsService.generateWithRetry("test prompt");
    assert.strictEqual(callCount, 2, "503 should trigger one retry and then succeed");
    assert.ok(result.includes("financialHealthScore"), "Retry result should be returned");
  } finally {
    financialInsightsService.provider = originalProvider;
  }
}

async function testRetryFallsBackAfterSecond503() {
  const originalProvider = financialInsightsService.provider;
  const originalCalculationService = financialInsightsService.calculationService;
  const originalPromptBuilder = financialInsightsService.promptBuilder;

  try {
    let callCount = 0;
    financialInsightsService.provider = {
      async generate() {
        callCount += 1;
        throw createTransient503Error();
      },
    };

    financialInsightsService.calculationService = {
      buildAIContext() {
        return {
          financialHealth: { financialHealthScore: 70, overallStatus: "Moderate" },
          spending: { savingsRate: 12, savings: 12000, expenseRatio: 70 },
          emergencyFund: {
            hasEmergencyFundGoal: false,
            emergencyFundTarget: 0,
            emergencyFundCurrent: 0,
            emergencyFundStatus: "NOT_STARTED",
          },
          budget: { overspentCategories: [] },
          goals: { goals: [] },
          investments: { profitLoss: 0 },
          bills: { overdueBills: 0, upcomingBills: 0, totalUpcomingAmount: 0 },
          risks: { issues: [] },
          achievements: { details: [] },
        };
      },
    };

    financialInsightsService.promptBuilder = {
      build() {
        return "test prompt";
      },
    };

    const response = await financialInsightsService.getFinancialInsights(null, "user-1", "2026-01-01");
    assert.strictEqual(callCount, 2, "Two transient 503 failures should yield exactly two attempts");
    assert.ok(response && response.summary, "Fallback response should still be returned");
  } finally {
    financialInsightsService.provider = originalProvider;
    financialInsightsService.calculationService = originalCalculationService;
    financialInsightsService.promptBuilder = originalPromptBuilder;
  }
}

async function run() {
  await testRetrySucceeds();
  await testRetryFallsBackAfterSecond503();
  console.log("FinancialInsights provider retry tests passed");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
