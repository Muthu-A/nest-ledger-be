const express = require("express");
const router = express.Router();

const {
  getIncomes,
  createIncome,
  updateIncome,
  deleteIncome
} = require("../controllers/income.controller");
const auth = require("../middlewares/auth.middleware");
const {
  rejectExplicitDateRange,
  monthCompatibilityMiddleware
} = require("../middlewares/month.middleware");

router.get(
  "/",
  auth,
  rejectExplicitDateRange,
  monthCompatibilityMiddleware,
  getIncomes
);
router.post("/", auth, createIncome);
router.put("/:id", auth, updateIncome);
router.delete("/:id", auth, deleteIncome);

module.exports = router;
