const dayjs = require("dayjs");
const rdCalculationService = require("./rdCalculation.service");
const fdCalculationService = require("./fdCalculation.service");
const postOfficeCalculationService = require("./postOfficeCalculation.service");
const investmentCalculationsService = require("./investmentCalculations.service");
const goldPriceService = require("./goldPrice.service");

function roundMoney(value) {
  const numericValue = Number(value ?? 0);
  if (!Number.isFinite(numericValue)) {
    return 0;
  }
  return Number(numericValue.toFixed(2));
}

function roundPercent(value) {
  const numericValue = Number(value ?? 0);
  if (!Number.isFinite(numericValue)) {
    return 0;
  }
  return Number(numericValue.toFixed(2));
}

function asDate(dateValue) {
  const parsed = dateValue ? new Date(dateValue) : new Date();
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function normalizeCategory(rawCategory) {
  if (rawCategory === null || rawCategory === undefined) {
    return "UNKNOWN";
  }

  const compact = String(rawCategory).trim();
  if (!compact) {
    return "UNKNOWN";
  }

  const normalized = compact.replace(/[\s_-]+/g, "").toLowerCase();
  const aliases = {
    gold: "GOLD",
    fd: "FD",
    rd: "RD",
    postoffice: "POST_OFFICE",
    ppf: "PPF",
    savingsaccount: "SAVINGS_ACCOUNT",
    emergencyfund: "EMERGENCY_FUND",
    treasurybill: "T_BILL",
    tbill: "T_BILL",
    "t-bill": "T_BILL",
    td: "TD",
    nsc: "NSC",
    kvp: "KVP",
    mis: "MIS",
    scss: "SCSS",
    ssa: "SSA"
  };

  return aliases[normalized] || String(rawCategory).toUpperCase();
}

function asNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === "") {
    return Number(fallback);
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number(fallback);
}

function calculateGainLoss(currentValue, investedAmount) {
  return roundMoney(asNumber(currentValue, 0) - asNumber(investedAmount, 0));
}

function calculateGainLossPercentage(currentValue, investedAmount) {
  const invested = asNumber(investedAmount, 0);
  if (invested === 0) {
    return 0;
  }

  const current = asNumber(currentValue, 0);
  const gainLoss = current - invested;
  return roundPercent((gainLoss / invested) * 100);
}

const CANONICAL_SHADOW_SOURCE_VERSION = "STEP_2C_CURRENT_RD_FIX";

function buildNormalizedValuation({
  category,
  investedAmount,
  currentValue,
  valuationDate,
  valuationStatus = "LIVE",
  extra = {}
}) {
  const invested = roundMoney(investedAmount);
  const current = roundMoney(currentValue);
  const gainLoss = calculateGainLoss(current, invested);

  return {
    category,
    investedAmount: invested,
    currentValue: current,
    gainLoss,
    gainLossPercentage: calculateGainLossPercentage(current, invested),
    valuationDate: valuationDate ? new Date(valuationDate) : new Date(),
    valuationStatus,
    ...extra
  };
}

class FinancialCalculationService {
  getNormalizedInvestmentValue(investment) {
    const fallbackValue = asNumber(investment?.currentValue ?? investment?.marketValue ?? investment?.amountInvested ?? 0, 0);
    return roundMoney(fallbackValue);
  }

  calculateIncomeSummary() {
    return {
      status: "NOT_IMPLEMENTED",
      message: "Income summary migration deferred for Stage 2"
    };
  }

  calculateExpenseSummary() {
    return {
      status: "NOT_IMPLEMENTED",
      message: "Expense summary migration deferred for Stage 2"
    };
  }

  calculateBillSummary() {
    return {
      status: "NOT_IMPLEMENTED",
      message: "Bill summary migration deferred for Stage 2"
    };
  }

  calculateBudgetSummary() {
    return {
      status: "NOT_IMPLEMENTED",
      message: "Budget summary migration deferred for Stage 2"
    };
  }

  calculateGoalSummary() {
    return {
      status: "NOT_IMPLEMENTED",
      message: "Goal summary migration deferred for Stage 2"
    };
  }

  calculateLiabilitySummary() {
    return {
      status: "NOT_IMPLEMENTED",
      message: "Liability summary migration deferred for Stage 2"
    };
  }

  async calculateGoldValuation({ investment, asOfDate, marketRate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const gold = investment?.gold || {};
    const investmentAmount = asNumber(investment?.amountInvested ?? investment?.totalInvested ?? 0, 0);
    const purity = (gold.purity || investment?.purity || "24K").toString().toUpperCase();
    const weightGrams = asNumber(gold.actualWeightGrams ?? gold.weightGrams ?? investment?.weightGrams ?? investment?.weight ?? 0, 0);

    let resolvedMarketRate = asNumber(marketRate, null);
    let valuationStatus = "LIVE";

    if (!resolvedMarketRate && goldPriceService && typeof goldPriceService.getGoldRate === "function") {
      try {
        const rateResult = await goldPriceService.getGoldRate(purity, "INR");
        resolvedMarketRate = asNumber(rateResult?.ratePerGram ?? rateResult?.rate ?? 0, 0);
      } catch (error) {
        resolvedMarketRate = null;
      }
    }

    const currentValue = resolvedMarketRate && weightGrams > 0
      ? roundMoney(weightGrams * resolvedMarketRate)
      : this.getNormalizedInvestmentValue(investment);

    if (!resolvedMarketRate || weightGrams <= 0) {
      valuationStatus = "UNAVAILABLE";
    }

    return buildNormalizedValuation({
      category: "GOLD",
      investedAmount: investmentAmount,
      currentValue,
      valuationDate: effectiveAsOfDate,
      valuationStatus,
      extra: {
        marketRate: resolvedMarketRate ? roundMoney(resolvedMarketRate) : null,
        purity,
        weightGrams: roundMoney(weightGrams)
      }
    });
  }

  calculateFDValuation({ investment, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const fd = investment?.fd || investment || {};
    const principalAmount = asNumber(fd.principalAmount ?? fd.amountInvested ?? investment?.amountInvested ?? 0, 0);
    const calculation = fdCalculationService && typeof fdCalculationService.calculate === "function"
      ? fdCalculationService.calculate({
          principalAmount,
          interestRate: fd.interestRate ?? investment?.interestRate ?? 0,
          tenureValue: fd.tenureValue ?? investment?.tenureValue ?? 1,
          tenureUnit: fd.tenureUnit ?? investment?.tenureUnit ?? "years",
          compoundingFrequency: fd.compoundingFrequency ?? investment?.compoundingFrequency ?? "yearly",
          startDate: fd.startDate ?? investment?.purchaseDate ?? investment?.investmentDate ?? new Date()
        })
      : { maturityAmount: principalAmount };

    const maturityValue = asNumber(calculation?.maturityAmount ?? calculation?.currentValue ?? principalAmount, principalAmount);
    const fallbackCurrentValue = asNumber(investment?.currentValue ?? maturityValue, maturityValue);
    const currentValue = investment?.currentValue != null ? asNumber(investment.currentValue, maturityValue) : maturityValue;
    const valuationStatus = investment?.currentValue != null ? "CURRENT" : "MATURITY_BASED";

    return buildNormalizedValuation({
      category: "FD",
      investedAmount: principalAmount,
      currentValue,
      valuationDate: effectiveAsOfDate,
      valuationStatus,
      extra: {
        maturityValue: roundMoney(maturityValue)
      }
    });
  }

  calculateRDValuation({ investment, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const rd = investment?.rd || investment || {};
    const monthlyInstallment = asNumber(rd.monthlyInstallment ?? rd.installmentAmount ?? investment?.monthlyInstallment ?? 0, 0);
    const interestRate = asNumber(rd.interestRate ?? investment?.interestRate ?? 0, 0);
    const tenureValue = asNumber(rd.tenureValue ?? rd.tenureMonths ?? investment?.tenureValue ?? investment?.tenureMonths ?? 12, 12);
    const tenureUnit = rd.tenureUnit ?? investment?.tenureUnit ?? "months";
    const compoundingFrequency = rd.compoundingFrequency ?? investment?.compoundingFrequency ?? "monthly";
    const startDate = rd.startDate ?? investment?.startDate ?? investment?.investmentDate ?? investment?.purchaseDate ?? new Date();
    const rawPaidInstallments = rd.completedInstallments ?? rd.paidInstallments ?? investment?.completedInstallments ?? investment?.paidInstallments;
    const paidInstallments = rawPaidInstallments == null || Number.isNaN(Number(rawPaidInstallments))
      ? undefined
      : Number(rawPaidInstallments);

    const snapshot = rdCalculationService && typeof rdCalculationService.calculatePortfolioSnapshot === "function"
      ? rdCalculationService.calculatePortfolioSnapshot({
          monthlyInstallment,
          interestRate,
          tenureValue,
          tenureUnit,
          compoundingFrequency,
          startDate,
          paidInstallments,
          asOfDate: effectiveAsOfDate
        })
      : {
          amountInvested: monthlyInstallment * Math.max(0, Number(paidInstallments ?? 0)),
          currentValue: asNumber(investment?.currentValue ?? 0, 0),
          maturityValue: asNumber(investment?.maturityValue ?? 0, 0),
          paidInstallments: paidInstallments ?? 0
        };

    const persistedLegacyInvestedAmount = asNumber(
      investment?.amountInvested ?? rd.totalDeposited ?? rd.amountInvested ?? 0,
      0
    );
    const persistedLegacyCurrentValue = asNumber(investment?.currentValue ?? rd.currentValue ?? 0, 0);
    const persistedLegacyMaturityAmount = asNumber(rd.maturityAmount ?? rd.maturityValue ?? investment?.maturityValue ?? 0, 0);
    const snapshotInvestedAmount = asNumber(snapshot?.amountInvested ?? snapshot?.actualDeposited ?? 0, 0);
    const currentValue = asNumber(snapshot?.currentValue ?? persistedLegacyCurrentValue ?? 0, 0);
    const maturityAmount = asNumber(snapshot?.maturityValue ?? snapshot?.maturityAmount ?? persistedLegacyMaturityAmount ?? 0, 0);
    const completedInstallments = asNumber(snapshot?.paidInstallments ?? paidInstallments ?? 0, 0);
    const scheduledContribution = asNumber(
      snapshot?.totalDepositedAtMaturity ?? snapshot?.totalDeposited ?? (monthlyInstallment * Math.max(0, Number(tenureValue || 0))),
      0
    );

    const shouldUseScheduleDerivedInvestmentValue =
      completedInstallments < Math.max(1, Number(tenureValue || 0)) &&
      persistedLegacyInvestedAmount >= scheduledContribution &&
      snapshotInvestedAmount > 0;

    const investedAmount = shouldUseScheduleDerivedInvestmentValue
      ? snapshotInvestedAmount
      : (snapshotInvestedAmount > 0 ? snapshotInvestedAmount : persistedLegacyInvestedAmount);

    const normalizedRdLog = {
      investmentId: investment?._id || investment?.id || null,
      persistedAmountInvested: persistedLegacyInvestedAmount,
      persistedCurrentValue: persistedLegacyCurrentValue,
      persistedTotalDeposited: asNumber(rd.totalDeposited ?? 0, 0),
      maturityAmount: persistedLegacyMaturityAmount,
      monthlyInstallment,
      tenureValue,
      startDate: startDate ? new Date(startDate).toISOString() : null,
      asOfDate: effectiveAsOfDate.toISOString(),
      completedInstallments,
      calculatedActualDeposited: snapshotInvestedAmount,
      canonicalInvestedAmount: investedAmount,
      canonicalCurrentValue: currentValue,
      scheduledContribution
    };

    console.log('[CANONICAL_RD_NORMALIZATION]', JSON.stringify(normalizedRdLog, null, 2));

    const rdCanonicalResult = buildNormalizedValuation({
      category: "RD",
      investedAmount,
      currentValue,
      valuationDate: effectiveAsOfDate,
      valuationStatus: "LIVE",
      extra: {
        totalDeposited: roundMoney(investedAmount),
        maturityAmount: roundMoney(maturityAmount),
        completedInstallments: Number(completedInstallments)
      }
    });

    console.log('[SHADOW_TRACE][RD_CANONICAL_SERVICE_RESULT]', JSON.stringify({
      id: investment?._id || investment?.id || null,
      category: investment?.category || 'RD',
      monthlyInstallment,
      tenureValue,
      tenureUnit,
      startDate: startDate ? new Date(startDate).toISOString() : null,
      paidInstallments: completedInstallments,
      completedInstallments,
      investedAmount: rdCanonicalResult.investedAmount,
      currentValue: rdCanonicalResult.currentValue,
      maturityAmount: rdCanonicalResult.maturityAmount,
      raw: rdCanonicalResult
    }, null, 2));

    return rdCanonicalResult;
  }

  calculatePostOfficeValuation({ investment, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const normalizedScheme = normalizeCategory(investment?.scheme || investment?.category || "");

    try {
      const result = postOfficeCalculationService && typeof postOfficeCalculationService.calculate === "function"
        ? postOfficeCalculationService.calculate(investment, effectiveAsOfDate)
        : null;

      if (!result) {
        return buildNormalizedValuation({
          category: normalizedScheme || "POST_OFFICE",
          investedAmount: asNumber(investment?.amountInvested ?? 0, 0),
          currentValue: asNumber(investment?.currentValue ?? investment?.amountInvested ?? 0, 0),
          valuationDate: effectiveAsOfDate,
          valuationStatus: "UNAVAILABLE",
          extra: {
            maturityValue: roundMoney(asNumber(investment?.maturityValue ?? 0, 0))
          }
        });
      }

      const investedAmount = asNumber(result.amountInvested ?? investment?.amountInvested ?? 0, 0);
      const currentValue = asNumber(result.currentValue ?? result.maturityValue ?? investment?.currentValue ?? investedAmount, investedAmount);
      const maturityValue = asNumber(result.maturityValue ?? result.projectedMaturityValue ?? investment?.maturityValue ?? currentValue, currentValue);

      return buildNormalizedValuation({
        category: normalizedScheme || "POST_OFFICE",
        investedAmount,
        currentValue,
        valuationDate: effectiveAsOfDate,
        valuationStatus: "LIVE",
        extra: {
          maturityValue: roundMoney(maturityValue)
        }
      });
    } catch (error) {
      return buildNormalizedValuation({
        category: normalizedScheme || "POST_OFFICE",
        investedAmount: asNumber(investment?.amountInvested ?? 0, 0),
        currentValue: asNumber(investment?.currentValue ?? investment?.amountInvested ?? 0, 0),
        valuationDate: effectiveAsOfDate,
        valuationStatus: "UNAVAILABLE",
        extra: {
          maturityValue: roundMoney(asNumber(investment?.maturityValue ?? 0, 0))
        }
      });
    }
  }

  calculatePPFValuation({ investment, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const inputs = {
      investmentDate: investment?.investmentDate ?? investment?.accountOpeningDate ?? investment?.purchaseDate ?? new Date(),
      contributions: Array.isArray(investment?.contributions) ? investment.contributions : [],
      rateSnapshot: investment?.rateSnapshot || null,
      maturityDate: investment?.maturityDate || null,
      asOfDate: effectiveAsOfDate
    };

    try {
      const result = investmentCalculationsService && typeof investmentCalculationsService.calculatePPF === "function"
        ? investmentCalculationsService.calculatePPF(inputs)
        : null;

      if (!result) {
        return buildNormalizedValuation({
          category: "PPF",
          investedAmount: asNumber(investment?.amountInvested ?? investment?.totalContributed ?? 0, 0),
          currentValue: asNumber(investment?.currentValue ?? investment?.amountInvested ?? 0, 0),
          valuationDate: effectiveAsOfDate,
          valuationStatus: "UNAVAILABLE",
          extra: {
            maturityValue: roundMoney(asNumber(investment?.maturityValue ?? 0, 0))
          }
        });
      }

      const investedAmount = asNumber(result.totalContributed ?? investment?.amountInvested ?? 0, 0);
      const currentValue = asNumber(result.currentValue ?? investment?.currentValue ?? investedAmount, investedAmount);
      const maturityValue = asNumber(result.projectedMaturityValue ?? investment?.maturityValue ?? currentValue, currentValue);
      return buildNormalizedValuation({
        category: "PPF",
        investedAmount,
        currentValue,
        valuationDate: effectiveAsOfDate,
        valuationStatus: "LIVE",
        extra: {
          maturityValue: roundMoney(maturityValue)
        }
      });
    } catch (error) {
      return buildNormalizedValuation({
        category: "PPF",
        investedAmount: asNumber(investment?.amountInvested ?? investment?.totalContributed ?? 0, 0),
        currentValue: asNumber(investment?.currentValue ?? investment?.amountInvested ?? 0, 0),
        valuationDate: effectiveAsOfDate,
        valuationStatus: "UNAVAILABLE",
        extra: {
          maturityValue: roundMoney(asNumber(investment?.maturityValue ?? 0, 0))
        }
      });
    }
  }

  calculateSavingsValuation({ investment, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const principalAmount = asNumber(investment?.principalAmount ?? investment?.amountInvested ?? investment?.balance ?? 0, 0);
    const rate = asNumber(investment?.interestRate ?? 0, 0);

    try {
      const result = investmentCalculationsService && typeof investmentCalculationsService.calculateSavingsAccount === "function"
        ? investmentCalculationsService.calculateSavingsAccount({
            principalAmount,
            interestRate: rate,
            investmentDate: investment?.investmentDate ?? investment?.accountOpeningDate ?? investment?.purchaseDate ?? new Date(),
            balance: investment?.currentValue ?? investment?.balance ?? principalAmount,
            asOfDate: effectiveAsOfDate
          })
        : null;

      const currentValue = result ? asNumber(result.currentValue ?? principalAmount, principalAmount) : asNumber(investment?.currentValue ?? principalAmount, principalAmount);
      return buildNormalizedValuation({
        category: "SAVINGS_ACCOUNT",
        investedAmount: principalAmount,
        currentValue,
        valuationDate: effectiveAsOfDate,
        valuationStatus: result ? "LIVE" : "UNAVAILABLE",
        extra: {
          maturityValue: roundMoney(asNumber(investment?.maturityValue ?? currentValue, currentValue))
        }
      });
    } catch (error) {
      return buildNormalizedValuation({
        category: "SAVINGS_ACCOUNT",
        investedAmount: principalAmount,
        currentValue: asNumber(investment?.currentValue ?? principalAmount, principalAmount),
        valuationDate: effectiveAsOfDate,
        valuationStatus: "UNAVAILABLE",
        extra: {
          maturityValue: roundMoney(asNumber(investment?.maturityValue ?? principalAmount, principalAmount))
        }
      });
    }
  }

  calculateTBillValuation({ investment, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    try {
      const result = investmentCalculationsService && typeof investmentCalculationsService.calculateTBill === "function"
        ? investmentCalculationsService.calculateTBill({
            investmentDate: investment?.investmentDate ?? investment?.purchaseDate ?? new Date(),
            tenureDays: investment?.tenureDays ?? investment?.maturityDays ?? 91,
            faceValue: investment?.faceValue ?? investment?.amountInvested ?? 0,
            purchasePrice: investment?.purchasePrice ?? investment?.amountInvested ?? 0,
            yieldRate: investment?.yieldRate ?? investment?.interestRate ?? 0,
            rateSnapshot: investment?.rateSnapshot || null,
            currentDate: effectiveAsOfDate
          })
        : null;

      const investedAmount = asNumber(investment?.amountInvested ?? investment?.purchasePrice ?? 0, 0);
      const currentValue = asNumber(result?.currentValue ?? investment?.currentValue ?? investedAmount, investedAmount);
      return buildNormalizedValuation({
        category: "T_BILL",
        investedAmount,
        currentValue,
        valuationDate: effectiveAsOfDate,
        valuationStatus: result ? "LIVE" : "UNAVAILABLE",
        extra: {
          maturityValue: roundMoney(asNumber(result?.maturityValue ?? investment?.maturityValue ?? currentValue, currentValue))
        }
      });
    } catch (error) {
      return buildNormalizedValuation({
        category: "T_BILL",
        investedAmount: asNumber(investment?.amountInvested ?? 0, 0),
        currentValue: asNumber(investment?.currentValue ?? 0, 0),
        valuationDate: effectiveAsOfDate,
        valuationStatus: "UNAVAILABLE",
        extra: {
          maturityValue: roundMoney(asNumber(investment?.maturityValue ?? 0, 0))
        }
      });
    }
  }

  async getInvestmentValuation({ investment, asOfDate }) {
    if (!investment) {
      return buildNormalizedValuation({
        category: "UNKNOWN",
        investedAmount: 0,
        currentValue: 0,
        valuationDate: asDate(asOfDate),
        valuationStatus: "UNAVAILABLE"
      });
    }

    const category = normalizeCategory(investment.category || investment.scheme || investment.type || "");

    if (category === "GOLD") {
      return this.calculateGoldValuation({ investment, asOfDate });
    }

    if (category === "FD") {
      return this.calculateFDValuation({ investment, asOfDate });
    }

    if (category === "RD") {
      return this.calculateRDValuation({ investment, asOfDate });
    }

    if (category === "PPF") {
      return this.calculatePPFValuation({ investment, asOfDate });
    }

    if (category === "SAVINGS_ACCOUNT" || category === "EMERGENCY_FUND") {
      return this.calculateSavingsValuation({ investment, asOfDate });
    }

    if (category === "T_BILL") {
      return this.calculateTBillValuation({ investment, asOfDate });
    }

    if (["TD", "NSC", "KVP", "MIS", "SCSS", "SSA", "POST_OFFICE"].includes(category)) {
      return this.calculatePostOfficeValuation({ investment, asOfDate });
    }

    const investedAmount = asNumber(investment.amountInvested ?? investment.totalInvested ?? 0, 0);
    const currentValue = asNumber(investment.currentValue ?? investment.marketValue ?? investedAmount, investedAmount);

    return buildNormalizedValuation({
      category,
      investedAmount,
      currentValue,
      valuationDate: asDate(asOfDate),
      valuationStatus: "LIVE"
    });
  }

  async calculateInvestmentSummary({ familyId, investments, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const list = Array.isArray(investments) ? investments : [];

    let totalInvested = 0;
    let totalCurrentValue = 0;
    const holdings = [];

    for (const investment of list) {
      try {
        const valuation = await this.getInvestmentValuation({ investment, asOfDate: effectiveAsOfDate });
        const investedAmount = asNumber(valuation?.investedAmount ?? 0, 0);
        const currentValue = asNumber(valuation?.currentValue ?? 0, 0);

        totalInvested += investedAmount;
        totalCurrentValue += currentValue;

        holdings.push({
          ...valuation,
          familyId: familyId || investment?.familyId || null
        });
      } catch (error) {
        const fallbackValue = this.getNormalizedInvestmentValue(investment);
        totalInvested += fallbackValue;
        totalCurrentValue += fallbackValue;

        holdings.push({
          category: normalizeCategory(investment?.category || investment?.scheme || "UNKNOWN"),
          investedAmount: fallbackValue,
          currentValue: fallbackValue,
          gainLoss: 0,
          gainLossPercentage: 0,
          valuationDate: effectiveAsOfDate,
          valuationStatus: "UNAVAILABLE",
          familyId: familyId || investment?.familyId || null
        });
      }
    }

    const totalGainLoss = totalCurrentValue - totalInvested;
    const totalGainLossPercentage = totalInvested === 0 ? 0 : (totalGainLoss / totalInvested) * 100;

    const rawSummary = {
      asOfDate: effectiveAsOfDate,
      totalInvested: roundMoney(totalInvested),
      totalCurrentValue: roundMoney(totalCurrentValue),
      totalGainLoss: roundMoney(totalGainLoss),
      totalGainLossPercentage: roundPercent(totalGainLossPercentage),
      holdings
    };

    console.log('[SHADOW_TRACE][CANONICAL_SUMMARY_RAW]', JSON.stringify(rawSummary, null, 2));

    return rawSummary;
  }

  async calculateWealthSummary({ investments, liquidBalance = 0, otherAssets = 0, totalLiabilities = 0, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const investmentSummary = await this.calculateInvestmentSummary({ investments, asOfDate: effectiveAsOfDate });

    const totalInvestments = asNumber(investmentSummary?.totalCurrentValue ?? 0, 0);
    const totalAssets = totalInvestments + asNumber(liquidBalance, 0) + asNumber(otherAssets, 0);
    const netWorth = totalAssets - asNumber(totalLiabilities, 0);

    return {
      asOfDate: effectiveAsOfDate,
      totalAssets: roundMoney(totalAssets),
      totalInvestments: roundMoney(totalInvestments),
      liquidBalance: roundMoney(asNumber(liquidBalance, 0)),
      otherAssets: roundMoney(asNumber(otherAssets, 0)),
      totalLiabilities: roundMoney(asNumber(totalLiabilities, 0)),
      netWorth: roundMoney(netWorth)
    };
  }

  async calculateFamilyWealth({ investments, liquidBalance = 0, otherAssets = 0, totalLiabilities = 0, asOfDate }) {
    const effectiveAsOfDate = asDate(asOfDate);
    const investmentSummary = await this.calculateInvestmentSummary({ investments, asOfDate: effectiveAsOfDate });
    const summary = await this.calculateWealthSummary({
      investments,
      liquidBalance,
      otherAssets,
      totalLiabilities,
      asOfDate: effectiveAsOfDate
    });

    return {
      asOfDate: effectiveAsOfDate,
      summary,
      holdings: investmentSummary.holdings || []
    };
  }

  compareLegacyAndCanonical({ legacyInvestedAmount, canonicalInvestedAmount, legacyCurrentValue, canonicalCurrentValue, label = "comparison" }) {
    const comparison = {
      label,
      legacyInvestedAmount: roundMoney(legacyInvestedAmount),
      canonicalInvestedAmount: roundMoney(canonicalInvestedAmount),
      investedDifference: roundMoney(roundMoney(canonicalInvestedAmount) - roundMoney(legacyInvestedAmount)),
      legacyCurrentValue: roundMoney(legacyCurrentValue),
      canonicalCurrentValue: roundMoney(canonicalCurrentValue),
      currentValueDifference: roundMoney(roundMoney(canonicalCurrentValue) - roundMoney(legacyCurrentValue))
    };

    if (process.env.NODE_ENV !== "production") {
      console.log(JSON.stringify({ comparison }, null, 2));
    }

    return comparison;
  }
}

module.exports = new FinancialCalculationService();
module.exports.FinancialCalculationService = FinancialCalculationService;
module.exports.CANONICAL_SHADOW_SOURCE_VERSION = CANONICAL_SHADOW_SOURCE_VERSION;
