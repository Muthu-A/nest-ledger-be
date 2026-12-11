const express = require("express");
const router = express.Router();
const {
  createInvestment,
  getInvestments,
  getInvestmentById,
  getInvestmentCalculation,
  updateInvestment,
  deleteInvestment,
  getDashboard,
  getAllocation,
  getMonthlyTrend,
  getRecentInvestments,
  getUpcomingReminders,
  getStatistics,
  getInvestmentHistory,
  getInvestmentHistoryById,
  addContribution,
  updateSavingsAccountBalance,
  deactivateCategory,
  activateCategory,
  duplicateInvestment,
  getPostOfficeRates,
  previewInvestmentFunding
} = require("../controllers/investment.controller");
const auth = require("../middlewares/auth.middleware");

// Dashboard routes (must be before /:id routes)
router.get("/dashboard", auth, getDashboard);
router.get("/allocation", auth, getAllocation);
router.get("/monthly-trend", auth, getMonthlyTrend);
router.get("/recent", auth, getRecentInvestments);
router.get("/reminders", auth, getUpcomingReminders);
router.get("/statistics", auth, getStatistics);

// CRUD routes
router.get("/", auth, getInvestments);
router.get("/history", auth, getInvestmentHistory);
router.get("/history/:id", auth, getInvestmentHistoryById);
router.get("/post-office/rates", auth, getPostOfficeRates);
router.post("/", auth, createInvestment);
router.post("/funding/preview", auth, previewInvestmentFunding);

// RD payment capture routes
router.post("/:investmentId/rd/payments/preview", auth, rdPaymentController.previewPayment);
router.post("/:investmentId/rd/payments", auth, rdPaymentController.confirmPayment);
router.get("/:investmentId/rd/payments", auth, rdPaymentController.listPayments);
router.get("/:investmentId/rd/summary", auth, rdPaymentController.getSummary);

router.get("/:id", auth, getInvestmentById);
// Calculation endpoint for FD/RD
router.get("/:id/calculation", auth, getInvestmentCalculation);
router.put("/:id", auth, updateInvestment);
router.delete("/:id", auth, deleteInvestment);

// Duplicate route
router.post("/:id/duplicate", auth, duplicateInvestment);

// Contributions (history) - add individual contribution for an investment
router.post("/:id/contributions", auth, addContribution);
router.patch("/:id/balance", auth, updateSavingsAccountBalance);

// Category activation/deactivation
router.post("/categories/deactivate", auth, deactivateCategory);
router.post("/categories/activate", auth, activateCategory);

module.exports = router;
