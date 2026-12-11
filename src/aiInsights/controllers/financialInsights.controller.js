const financialInsightsService = require("../services/financialInsights.service");

async function getFinancialInsights(req, res) {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    // Pass family and user context so the aiContext is built from the latest backend data.
    const result = await financialInsightsService.getFinancialInsights(
      req.user.familyId,
      req.user._id || req.user.id,
      req.period
    );
    return res.json({ success: true, data: result });
  } catch (error) {
    console.error("getFinancialInsights error:", error);
    return res.status(500).json({ success: false, message: "Failed to generate financial insights" });
  }
}

module.exports = {
  getFinancialInsights
};
