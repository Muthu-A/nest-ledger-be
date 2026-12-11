const express = require("express");
const router = express.Router();
const authMiddleware = require("../../middlewares/auth.middleware");
const financialPeriodMiddleware =
  require("../../middlewares/financialPeriod.middleware").financialPeriodMiddleware;
const { getFinancialInsights } = require("../controllers/financialInsights.controller");

router.get(
  "/",
  authMiddleware,
  financialPeriodMiddleware,
  getFinancialInsights
);

module.exports = router;
