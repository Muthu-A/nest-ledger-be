const express = require("express");
const router = express.Router();
const { getPlannerData } = require("../controllers/financial.controller");
const monthCompatibilityMiddleware =
  require("../middlewares/month.middleware").monthCompatibilityMiddleware;

router.get("/planner", monthCompatibilityMiddleware, getPlannerData);

module.exports = router;
