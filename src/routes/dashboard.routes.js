const express = require("express");
const router = express.Router();
const { getDashboardSummary, getRecentTransactions, getMonthlyExpenses } = require("../controllers/dashboard.controller");
const auth = require("../middlewares/auth.middleware");
const monthCompatibilityMiddleware =
  require("../middlewares/month.middleware").monthCompatibilityMiddleware;

router.get("/summary", auth, monthCompatibilityMiddleware, getDashboardSummary);
router.get("/recent", auth, monthCompatibilityMiddleware, getRecentTransactions);
router.get("/monthly-expenses", auth, getMonthlyExpenses);

module.exports = router;
