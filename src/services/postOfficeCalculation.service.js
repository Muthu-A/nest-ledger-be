const dayjs = require("dayjs");
const { getApplicableRate } = require("./postOfficeRate.service");

function toNumber(value, label) {
  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`${label} must be a valid number`);
  }
  return parsed;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function addMonths(dateValue, months) {
  return dayjs(dateValue).add(months, "month").toDate();
}

function addYears(dateValue, years) {
  return dayjs(dateValue).add(years, "year").toDate();
}

function getYearsElapsed(fromDate, toDate) {
  const from = dayjs(fromDate).startOf("day");
  const to = dayjs(toDate).startOf("day");
  const days = Math.max(0, to.diff(from, "day"));
  return clamp(days / 365.25, 0, Number.MAX_SAFE_INTEGER);
}

function getMonthsElapsed(fromDate, toDate) {
  const from = dayjs(fromDate).startOf("day");
  const to = dayjs(toDate).startOf("day");
  return Math.max(0, to.diff(from, "month"));
}

function calculateTermValue(principal, rate, years) {
  return principal * Math.pow(1 + rate / 100, years);
}

function calculateCurrentValue(principal, rate, startDate, maturityDate, asOfDate = new Date()) {
  const start = dayjs(startDate).startOf("day");
  const mat = dayjs(maturityDate).startOf("day");
  const now = dayjs(asOfDate).startOf("day");
  if (now.isAfter(mat)) return calculateTermValue(principal, rate, Math.max(0, mat.diff(start, "day") / 365.25));
  const elapsedYears = clamp(now.diff(start, "day") / 365.25, 0, Number.MAX_SAFE_INTEGER);
  return principal * Math.pow(1 + rate / 100, elapsedYears);
}

function calculateContributionValues(contributions, rate, startDate, maturityDate, asOfDate = new Date()) {
  const normalized = Array.isArray(contributions) ? contributions : [];
  const monthlyRate = rate / 100 / 12;
  const maturityMoment = dayjs(maturityDate).startOf("day");
  const now = dayjs(asOfDate).startOf("day");

  let totalContributed = 0;
  let currentValue = 0;
  let projectedMaturityValue = 0;

  normalized.forEach((contribution) => {
    const amount = Number(contribution.amount || 0);
    if (Number.isNaN(amount) || amount < 0) {
      throw new Error("Contribution amounts must be valid non-negative numbers");
    }
    totalContributed += amount;

    const contributionDate = dayjs(contribution.date).startOf("day");
    const elapsedMonths = Math.max(0, now.diff(contributionDate, "month"));
    const maturityMonths = Math.max(0, maturityMoment.diff(contributionDate, "month"));

    currentValue += amount * Math.pow(1 + monthlyRate, elapsedMonths);
    projectedMaturityValue += amount * Math.pow(1 + monthlyRate, maturityMonths);
  });

  return {
    totalContributed: Number(totalContributed.toFixed(2)),
    currentValue: Number(currentValue.toFixed(2)),
    projectedMaturityValue: Number(projectedMaturityValue.toFixed(2)),
    interestEarned: Number((currentValue - totalContributed).toFixed(2))
  };
}

class PostOfficeCalculationService {
  resolveRateSnapshot(investment) {
    // Prefer an explicitly stored numeric interestRate (user-provided) if present
    if (investment && investment.interestRate != null && Number.isFinite(Number(investment.interestRate))) {
      return {
        rate: Number(investment.interestRate),
        effectiveFrom: investment.rateSnapshot?.effectiveFrom || investment.investmentDate || investment.purchaseDate || investment.accountOpeningDate || new Date(),
        effectiveTo: investment.rateSnapshot?.effectiveTo || null,
        source: investment.rateSnapshot?.source || "User Provided"
      };
    }

    // Next, prefer an explicit stored rateSnapshot on the document
    if (investment.rateSnapshot && Number(investment.rateSnapshot.rate) >= 0) {
      return {
        rate: Number(investment.rateSnapshot.rate),
        effectiveFrom: investment.rateSnapshot.effectiveFrom,
        effectiveTo: investment.rateSnapshot.effectiveTo,
        source: investment.rateSnapshot.source
      };
    }

    // Fallback to table-defined rates
    const resolved = getApplicableRate(investment.scheme, investment.investmentDate || investment.purchaseDate || investment.accountOpeningDate || new Date());
    return resolved;
  }

  calculateTD(investment, asOfDate) {
    const effectiveAsOfDate = asOfDate ? new Date(asOfDate) : new Date();
    const amountInvested = toNumber(investment.amountInvested, "amountInvested");
    if (!(amountInvested > 0)) throw new Error("amountInvested must be > 0");

    const tenureYears = Number(investment.tenureYears || 0);
    if (![1, 2, 3, 5].includes(tenureYears)) {
      throw new Error("TD tenureYears must be one of 1, 2, 3, or 5");
    }

    const rateSnapshot = this.resolveRateSnapshot(investment);
    const rate = Number(rateSnapshot.rate);
    const investmentDate = investment.investmentDate || investment.purchaseDate;
    const maturityDate = addYears(investmentDate, tenureYears);
    const maturityValue = calculateTermValue(amountInvested, rate, tenureYears);
    const currentValue = calculateCurrentValue(amountInvested, rate, investmentDate, maturityDate, effectiveAsOfDate);

    return {
      amountInvested: Number(amountInvested.toFixed(2)),
      currentValue: Number(currentValue.toFixed(2)),
      maturityValue: Number(maturityValue.toFixed(2)),
      interestRate: Number(rate.toFixed(2)),
      maturityDate
    };
  }

  calculateNSC(investment, asOfDate) {
    const effectiveAsOfDate = asOfDate ? new Date(asOfDate) : new Date();
    const amountInvested = toNumber(investment.amountInvested, "amountInvested");
    const rateSnapshot = this.resolveRateSnapshot(investment);
    const rate = Number(rateSnapshot.rate);
    const investmentDate = investment.investmentDate || investment.purchaseDate;
    // Allow user-provided tenureYears to override default NSC tenure (default 5 years)
    const tenureYears = Number(investment.tenureYears != null ? investment.tenureYears : 5);
    if (!Number.isFinite(tenureYears) || tenureYears <= 0) {
      throw new Error("NSC tenureYears must be a positive number");
    }
    const maturityDate = addYears(investmentDate, tenureYears);
    const maturityValue = calculateTermValue(amountInvested, rate, tenureYears);
    const currentValue = calculateCurrentValue(amountInvested, rate, investmentDate, maturityDate, effectiveAsOfDate);

    return {
      amountInvested: Number(amountInvested.toFixed(2)),
      currentValue: Number(currentValue.toFixed(2)),
      maturityValue: Number(maturityValue.toFixed(2)),
      interestRate: Number(rate.toFixed(2)),
      maturityDate,
      tenureYears,
      rateSnapshot
    };
  }

  calculateKVP(investment, asOfDate) {
    const effectiveAsOfDate = asOfDate ? new Date(asOfDate) : new Date();
    const amountInvested = toNumber(investment.amountInvested, "amountInvested");
    const rateSnapshot = this.resolveRateSnapshot(investment);
    const rate = Number(rateSnapshot.rate);
    const investmentDate = investment.investmentDate || investment.purchaseDate;
    const maturityMonths = Number(investment.maturityMonths || 115);
    const maturityDate = addMonths(investmentDate, maturityMonths);
    const maturityValue = calculateTermValue(amountInvested, rate, maturityMonths / 12);
    const currentValue = calculateCurrentValue(amountInvested, rate, investmentDate, maturityDate, effectiveAsOfDate);

    return {
      amountInvested: Number(amountInvested.toFixed(2)),
      currentValue: Number(currentValue.toFixed(2)),
      maturityValue: Number(maturityValue.toFixed(2)),
      interestRate: Number(rate.toFixed(2)),
      maturityDate,
      maturityMonths,
      rateSnapshot
    };
  }

  calculateMIS(investment, asOfDate) {
    const effectiveAsOfDate = asOfDate ? new Date(asOfDate) : new Date();
    const amountInvested = toNumber(investment.amountInvested, "amountInvested");
    const rateSnapshot = this.resolveRateSnapshot(investment);
    const rate = Number(rateSnapshot.rate);
    const investmentDate = investment.investmentDate || investment.purchaseDate;
    // allow user-provided tenureYears to override default 5 years
    const tenureYears = Number(investment.tenureYears != null ? investment.tenureYears : 5);
    if (!Number.isFinite(tenureYears) || tenureYears <= 0) {
      throw new Error("MIS tenureYears must be a positive number");
    }
    const maturityDate = addYears(investmentDate, tenureYears);
    const maturityMonths = Math.max(0, tenureYears * 12);
    const monthlyInterest = (amountInvested * rate) / 100 / 12;
    const elapsedMonths = getMonthsElapsed(investmentDate, effectiveAsOfDate);
    const paidMonths = Math.min(elapsedMonths, maturityMonths);
    // Per product rules, monthly interest is paid out and should NOT be added to principal/currentValue
    const currentValue = amountInvested;
    const accruedInterest = monthlyInterest * paidMonths;
    const maturityValue = amountInvested + monthlyInterest * maturityMonths; // projected total cash including interest over term

    return {
      amountInvested: Number(amountInvested.toFixed(2)),
      currentValue: Number(currentValue.toFixed(2)),
      maturityValue: Number(maturityValue.toFixed(2)),
      interestRate: Number(rate.toFixed(2)),
      monthlyInterest: Number(monthlyInterest.toFixed(2)),
      accruedInterest: Number(accruedInterest.toFixed(2)),
      interestEarned: Number(accruedInterest.toFixed(2)),
      maturityDate,
      tenureYears,
      rateSnapshot
    };
  }

  calculatePPF(investment, asOfDate) {
    const effectiveAsOfDate = asOfDate ? new Date(asOfDate) : new Date();
    const amountInvested = toNumber(investment.amountInvested, "amountInvested");
    if (!Array.isArray(investment.contributions) || investment.contributions.length === 0) {
      throw new Error("PPF contributions are required");
    }

    const rateSnapshot = this.resolveRateSnapshot(investment);
    const rate = Number(rateSnapshot.rate);
    const maturityDate = investment.maturityDate || addYears(investment.accountOpeningDate || investment.investmentDate || investment.purchaseDate, 15);
    const contributionMetrics = calculateContributionValues(investment.contributions, rate, investment.accountOpeningDate || investment.investmentDate || investment.purchaseDate, maturityDate, effectiveAsOfDate);

    return {
      amountInvested: Number(amountInvested.toFixed(2)),
      totalContributed: contributionMetrics.totalContributed,
      currentValue: contributionMetrics.currentValue,
      interestEarned: contributionMetrics.interestEarned,
      projectedMaturityValue: contributionMetrics.projectedMaturityValue,
      maturityDate,
      interestRate: Number(rate.toFixed(2)),
      rateSnapshot
    };
  }

  calculateSCSS(investment, asOfDate) {
    const effectiveAsOfDate = asOfDate ? new Date(asOfDate) : new Date();
    const amountInvested = toNumber(investment.amountInvested, "amountInvested");
    const rateSnapshot = this.resolveRateSnapshot(investment);
    const rate = Number(rateSnapshot.rate);
    const investmentDate = investment.investmentDate || investment.purchaseDate;
    // allow user-provided tenureYears to override default 5 years
    const tenureYears = Number(investment.tenureYears != null ? investment.tenureYears : 5);
    if (!Number.isFinite(tenureYears) || tenureYears <= 0) {
      throw new Error("SCSS tenureYears must be a positive number");
    }
    const maturityDate = investment.maturityDate || addYears(investmentDate, tenureYears);
    const maturityMonths = Math.max(0, tenureYears * 12);
    const quarterlyInterest = (amountInvested * rate) / 100 / 4;
    const elapsedMonths = getMonthsElapsed(investmentDate, effectiveAsOfDate);
    const paidQuarters = Math.floor(Math.min(elapsedMonths, maturityMonths) / 3);
    // Quarterly interest is paid out and should NOT be added to principal/currentValue
    const currentValue = amountInvested;
    const accruedInterest = quarterlyInterest * paidQuarters;
    const maturityValue = amountInvested + quarterlyInterest * (maturityMonths / 3);

    return {
      amountInvested: Number(amountInvested.toFixed(2)),
      currentValue: Number(currentValue.toFixed(2)),
      maturityValue: Number(maturityValue.toFixed(2)),
      interestRate: Number(rate.toFixed(2)),
      quarterlyInterest: Number(quarterlyInterest.toFixed(2)),
      accruedInterest: Number(accruedInterest.toFixed(2)),
      interestEarned: Number(accruedInterest.toFixed(2)),
      maturityDate,
      tenureYears,
      rateSnapshot
    };
  }

  calculateSSA(investment, asOfDate) {
    const effectiveAsOfDate = asOfDate ? new Date(asOfDate) : new Date();
    const amountInvested = toNumber(investment.amountInvested, "amountInvested");
    if (!Array.isArray(investment.contributions) || investment.contributions.length === 0) {
      throw new Error("SSA contributions are required");
    }

    const rateSnapshot = this.resolveRateSnapshot(investment);
    const rate = Number(rateSnapshot.rate);
    const accountOpeningDate = investment.accountOpeningDate || investment.investmentDate || investment.purchaseDate;
    const maturityDate = investment.maturityDate || addYears(accountOpeningDate, 21);
    const contributionMetrics = calculateContributionValues(investment.contributions, rate, accountOpeningDate, maturityDate, effectiveAsOfDate);

    return {
      amountInvested: Number(amountInvested.toFixed(2)),
      totalContributed: contributionMetrics.totalContributed,
      currentValue: contributionMetrics.currentValue,
      interestEarned: contributionMetrics.interestEarned,
      projectedMaturityValue: contributionMetrics.projectedMaturityValue,
      maturityDate,
      interestRate: Number(rate.toFixed(2)),
      rateSnapshot
    };
  }

  calculate(investment, asOfDate) {
    if (!investment || !investment.scheme) {
      throw new Error("Investment scheme is required");
    }

    const scheme = String(investment.scheme).toUpperCase();
    switch (scheme) {
      case "TD":
        return this.calculateTD(investment, asOfDate);
      case "NSC":
        return this.calculateNSC(investment, asOfDate);
      case "KVP":
        return this.calculateKVP(investment, asOfDate);
      case "MIS":
        return this.calculateMIS(investment, asOfDate);
      case "PPF":
        return this.calculatePPF(investment, asOfDate);
      case "SCSS":
        return this.calculateSCSS(investment, asOfDate);
      case "SSA":
        return this.calculateSSA(investment, asOfDate);
      default:
        throw new Error("Unsupported Post Office scheme");
    }
  }
}

module.exports = new PostOfficeCalculationService();
