const GOLD_PRICE_API = "https://api.goldprice.dev/v1/carat";
const CACHE_TTL = 60 * 1000; // 60 seconds
const cache = new Map();
const SUPPORTED_PURITIES = ["24K", "22K", "21K", "20K", "18K", "16K", "14K", "10K"];

class GoldPriceService {
  validatePurity(purity) {
    const normalized = String(purity || "").toUpperCase();
    if (!SUPPORTED_PURITIES.includes(normalized)) {
      throw new Error(`Unsupported gold purity. Supported values: ${SUPPORTED_PURITIES.join(", ")}`);
    }
    return normalized;
  }

  async fetchRates(currency = "INR") {
    const normalizedCurrency = String(currency).toUpperCase();
    const cached = cache.get(normalizedCurrency);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL) {
      return cached.data;
    }

    const url = `${GOLD_PRICE_API}?currency=${encodeURIComponent(normalizedCurrency)}`;

    // Use global fetch if available (Node 18+). Fallback to node-fetch if not.
    let fetchFn = global.fetch;
    if (!fetchFn) {
      try {
        // eslint-disable-next-line global-require
        fetchFn = require("node-fetch");
      } catch (err) {
        throw new Error("Global fetch is not available and node-fetch is not installed");
      }
    }

    const response = await fetchFn(url);
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Gold price API failed: ${response.status} ${errorText}`);
    }

    const data = await response.json();
    if (!data || typeof data.price_gram_24k === "undefined") {
      throw new Error("Invalid response received from gold price API");
    }

    const result = {
      currency: data.currency || normalizedCurrency,
      timestamp: data.timestamp || new Date().toISOString(),
      rates: {
        "24K": Number(data.price_gram_24k),
        "22K": Number(data.price_gram_22k),
        "21K": Number(data.price_gram_21k),
        "20K": Number(data.price_gram_20k),
        "18K": Number(data.price_gram_18k),
        "16K": Number(data.price_gram_16k),
        "14K": Number(data.price_gram_14k),
        "10K": Number(data.price_gram_10k)
      }
    };

    cache.set(normalizedCurrency, { fetchedAt: Date.now(), data: result });
    return result;
  }

  async getAllRates(currency = "INR") {
    return this.fetchRates(currency);
  }

  async getGoldRate(purity = "24K", currency = "INR") {
    const normalizedPurity = this.validatePurity(purity);
    const data = await this.fetchRates(currency);
    const ratePerGram = data.rates[normalizedPurity];
    if (typeof ratePerGram !== "number" || Number.isNaN(ratePerGram)) {
      throw new Error(`Rate for purity ${normalizedPurity} not available`);
    }
    return {
      source: "goldprice.dev",
      currency: data.currency,
      timestamp: data.timestamp,
      ratePerGram
    };
  }

  calculateWeight(amount, ratePerGram) {
    if (!ratePerGram || Number(ratePerGram) === 0) return 0;
    return Number(amount) / Number(ratePerGram);
  }
}

module.exports = new GoldPriceService();
