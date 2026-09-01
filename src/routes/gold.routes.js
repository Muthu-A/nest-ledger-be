const express = require("express");
const router = express.Router();
const goldPriceService = require("../services/goldPrice.service");

router.get("/rates", async (req, res) => {
  try {
    const currency = String(req.query.currency || "INR").toUpperCase();
    const rates = await goldPriceService.getAllRates(currency);
    return res.json({ success: true, data: rates });
  } catch (error) {
    console.error("Gold rates error:", error);
    return res.status(502).json({ success: false, error: "Unable to fetch gold rates", code: "GOLD_RATE_UNAVAILABLE" });
  }
});

router.get("/rates/:purity", async (req, res) => {
  try {
    const rate = await goldPriceService.getGoldRate(req.params.purity, String(req.query.currency || "INR").toUpperCase());
    return res.json({ success: true, data: rate });
  } catch (error) {
    return res.status(400).json({ success: false, error: error.message, code: "INVALID_GOLD_PURITY" });
  }
});

module.exports = router;
