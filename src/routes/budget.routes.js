const express = require("express");
const router = express.Router();

const {
  createBudget,
  updateBudget,
  deleteBudget,
  getBudgetList,
  getBudgetSummary
} = require("../controllers/budget.controller");
const auth = require("../middlewares/auth.middleware");
const monthCompatibilityMiddleware =
  require("../middlewares/month.middleware").monthCompatibilityMiddleware;

router.post("/", auth, createBudget);
router.put("/:budgetId", auth, updateBudget);
router.delete("/:budgetId", auth, deleteBudget);
router.get("/", auth, monthCompatibilityMiddleware, getBudgetList);
router.get("/summary", auth, monthCompatibilityMiddleware, getBudgetSummary);

module.exports = router;
