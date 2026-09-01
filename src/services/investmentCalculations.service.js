const dayjs = require("dayjs");

function roundToCurrency(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return 0;
  }
  return Number(Number(value).toFixed(2));
}

function roundToRate(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return 0;
  }
  return Number(Number(value).toFixed(4));
}

function normalizeDate(value) {
  const parsed = dayjs(value).startOf("day");
  return parsed.isValid() ? parsed : null;
}

function calculatePPF({ investmentDate, contributions, rateSnapshot, maturityDate, asOfDate = new Date() }) {
  if (!Array.isArray(contributions) || contributions.length === 0) {
    throw new Error("PPF contributions are required");
  }

  const startDate = normalizeDate(investmentDate) || normalizeDate(contributions[0]?.date) || dayjs().startOf("day");
  const maturityMoment = normalizeDate(maturityDate) || startDate.add(15, "year");
  const now = normalizeDate(asOfDate) || dayjs().startOf("day");

  const rate = Number(rateSnapshot && rateSnapshot.rate != null ? rateSnapshot.rate : 0);
  if (!Number.isFinite(rate) || rate < 0) {
    throw new Error("Invalid PPF rate");
  }

  let totalContributed = 0;
  let currentValue = 0;
  let projectedMaturityValue = 0;

  contributions.forEach((contribution) => {
    const amount = Number(contribution.amount || 0);
    const contributionDate = normalizeDate(contribution.date);
    if (!contributionDate || amount <= 0) {
      throw new Error("Each PPF contribution must include a valid amount and date");
    }

    totalContributed += amount;
    const monthsElapsed = Math.max(0, now.diff(contributionDate, "month"));
    const monthsToMaturity = Math.max(0, maturityMoment.diff(contributionDate, "month"));
    const monthlyRate = rate / 100 / 12;

    currentValue += amount * Math.pow(1 + monthlyRate, monthsElapsed);
    projectedMaturityValue += amount * Math.pow(1 + monthlyRate, monthsToMaturity);
  });

  const interestEarned = currentValue - totalContributed;

  return {
    totalContributed: roundToCurrency(totalContributed),
    currentValue: roundToCurrency(currentValue),
    interestEarned: roundToCurrency(interestEarned),
    projectedMaturityValue: roundToCurrency(projectedMaturityValue),
    maturityDate: maturityMoment.toDate(),
    rate: roundToRate(rate),
    rateSnapshot: rateSnapshot ? {
      rate: roundToRate(rate),
      effectiveFrom: rateSnapshot.effectiveFrom ? new Date(rateSnapshot.effectiveFrom) : startDate.toDate(),
      effectiveTo: rateSnapshot.effectiveTo ? new Date(rateSnapshot.effectiveTo) : null,
      source: rateSnapshot.source || "Configured"
    } : {
      rate: roundToRate(rate),
      effectiveFrom: startDate.toDate(),
      effectiveTo: null,
      source: "Configured"
    }
  };
}

function calculateSavingsAccount({ principalAmount, interestRate, investmentDate, balance, asOfDate = new Date() }) {
  const principal = Number(principalAmount || 0);
  const rate = Number(interestRate || 0);
  if (!Number.isFinite(principal) || principal < 0) {
    throw new Error("Invalid principalAmount for savings account");
  }
  if (!Number.isFinite(rate) || rate < 0) {
    throw new Error("Invalid interestRate for savings account");
  }

  const startDate = normalizeDate(investmentDate) || dayjs().startOf("day");
  const now = normalizeDate(asOfDate) || dayjs().startOf("day");
  const elapsedDays = Math.max(0, now.diff(startDate, "day"));
  const estimatedInterest = principal * (rate / 100) * (elapsedDays / 365);
  const manualBalance = balance != null ? Number(balance) : null;
  const currentValue = manualBalance != null ? manualBalance : principal + estimatedInterest;
  const interestEarned = manualBalance != null ? Math.max(0, currentValue - principal) : estimatedInterest;

  return {
    principalAmount: roundToCurrency(principal),
    currentValue: roundToCurrency(currentValue),
    interestEarned: roundToCurrency(interestEarned),
    interestRate: roundToRate(rate),
    estimatedInterest: roundToCurrency(estimatedInterest),
    lastUpdated: now.toDate(),
    balanceSource: manualBalance != null ? "manual" : "estimated"
  };
}

function calculateTBill({ investmentDate, tenureDays, faceValue, purchasePrice, yieldRate, rateSnapshot, currentDate = new Date() }) {
  const supportedTenures = new Set([91, 182, 364]);
  const tenure = Number(tenureDays);
  if (!supportedTenures.has(tenure)) {
    throw new Error("Unsupported T-Bill tenureDays. Supported values are 91, 182, or 364");
  }

  const startDate = normalizeDate(investmentDate);
  if (!startDate) {
    throw new Error("T-Bill investmentDate is required and must be valid");
  }

  const face = Number(faceValue);
  if (!Number.isFinite(face) || face <= 0) {
    throw new Error("T-Bill faceValue must be > 0");
  }

  const rate = Number(yieldRate != null ? yieldRate : (rateSnapshot && rateSnapshot.rate != null ? rateSnapshot.rate : 0));
  if (!Number.isFinite(rate) || rate < 0) {
    throw new Error("Invalid T-Bill yieldRate");
  }

  let purchase = purchasePrice != null ? Number(purchasePrice) : null;
  if (purchase == null) {
    purchase = face / (1 + (rate / 100) * (tenure / 365));
  }

  if (!Number.isFinite(purchase) || purchase <= 0 || purchase > face) {
    throw new Error("Invalid T-Bill purchasePrice");
  }

  const maturityDate = startDate.add(tenure, "day").toDate();
  const maturityValue = face;
  const expectedProfit = face - purchase;
  const now = normalizeDate(currentDate) || dayjs().startOf("day");
  const elapsedDays = Math.min(Math.max(0, now.diff(startDate, "day")), tenure);
  const accruedProfit = expectedProfit * (elapsedDays / tenure);
  const currentValue = now.isAfter(dayjs(maturityDate).startOf("day")) ? maturityValue : purchase + accruedProfit;
  const profitLoss = currentValue - purchase;

  return {
    tenureDays: tenure,
    faceValue: roundToCurrency(face),
    purchasePrice: roundToCurrency(purchase),
    yieldRate: roundToRate(rate),
    currentValue: roundToCurrency(currentValue),
    maturityValue: roundToCurrency(maturityValue),
    profitLoss: roundToCurrency(profitLoss),
    expectedProfit: roundToCurrency(expectedProfit),
    maturityDate,
    rateSnapshot: {
      rate: roundToRate(rate),
      effectiveFrom: rateSnapshot && rateSnapshot.effectiveFrom ? new Date(rateSnapshot.effectiveFrom) : startDate.toDate(),
      effectiveTo: rateSnapshot && rateSnapshot.effectiveTo ? new Date(rateSnapshot.effectiveTo) : null,
      source: rateSnapshot && rateSnapshot.source ? rateSnapshot.source : "Configured"
    }
  };
}

module.exports = {
  calculatePPF,
  calculateSavingsAccount,
  calculateTBill
};
