const express = require("express");
const router = express.Router();
const {
  getExpenses,
  createExpense,
  updateExpense,
  deleteExpense,
  getExpenseDashboard
} = require("../controllers/expense.controller");
const auth = require("../middlewares/auth.middleware");
const {
  expenseDashboardPeriodMiddleware,
  rejectExplicitDateRange,
  monthCompatibilityMiddleware
} = require("../middlewares/month.middleware");

router.get(
  "/dashboard",
  auth,
  expenseDashboardPeriodMiddleware,
  getExpenseDashboard
);
router.get(
  "/",
  auth,
  rejectExplicitDateRange,
  monthCompatibilityMiddleware,
  getExpenses
);
router.post("/", auth, createExpense);
router.put("/:id", auth, updateExpense);
router.delete("/:id", auth, deleteExpense);

module.exports = router;
