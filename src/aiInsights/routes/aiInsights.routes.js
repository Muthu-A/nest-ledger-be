const express = require("express");
const router = express.Router();
const authMiddleware = require("../../middlewares/auth.middleware");
const { getAiInsights } = require("../controllers/aiInsights.controller");

router.get("/", authMiddleware, getAiInsights);

module.exports = router;
