const investmentService = require("../services/investment.service");
const socketService = require("../services/socketService");
const { makeActivityMessage } = require("../socket/socketEvents");
const InvestmentCategory = require("../models/InvestmentCategory");
const goldPriceService = require("../services/goldPrice.service");
const postOfficeRateService = require("../services/postOfficeRate.service");
const postOfficeCalculationService = require("../services/postOfficeCalculation.service");
const investmentCalculationsService = require("../services/investmentCalculations.service");
const { calculateNextPurchaseDate } = require("../utils/recurringDate.util");
const FamilyMember = require("../models/FamilyMember");
const { isInvestmentFundingEnabled, validateInvestmentFunding } = require("../services/investmentFunding.service");
const { FundingLedgerRepository, buildPersistedPreviewSnapshotProvider } = require("../services/fundingLedger.service");

const CATEGORY_MAP = {
  gold: "Gold",
  mutualfund: "MutualFund",
  "mutual fund": "MutualFund",
  sip: "SIP",
  stocks: "Stocks",
  fd: "FD",
  rd: "RD",
  ppf: "PPF",
  savings: "SAVINGS_ACCOUNT",
  "savings account": "SAVINGS_ACCOUNT",
  "savings_account": "SAVINGS_ACCOUNT",
  "savingsaccount": "SAVINGS_ACCOUNT",
  "treasury bill": "T_BILL",
  "treasury_bill": "T_BILL",
  "t bill": "T_BILL",
  "t_bill": "T_BILL",
  "t-bill": "T_BILL",
  epf: "EPF",
  crypto: "Crypto",
  realestate: "RealEstate",
  "real estate": "RealEstate",
  emergencyfund: "EmergencyFund",
  "emergency fund": "EmergencyFund",
  postoffice: "postOffice",
  "post office": "postOffice",
  others: "Others"
};

const FREQUENCY_MAP = {
  onetime: "OneTime",
  "one time": "OneTime",
  "one-time": "OneTime",
  monthly: "Monthly",
  quarterly: "Quarterly",
  halfyearly: "HalfYearly",
  "half-yearly": "HalfYearly",
  "half yearly": "HalfYearly",
  yearly: "Yearly"
};

function normalizeCategory(category) {
  if (category === undefined || category === null) return null;
  const normalized = category.toString().trim();
  const key = normalized.toLowerCase().replace(/\s+/g, " ");
  return CATEGORY_MAP[key] || normalized;
}

function normalizeFrequency(frequency) {
  if (frequency === undefined || frequency === null) return null;
  const normalized = frequency.toString().trim();
  const key = normalized.toLowerCase().replace(/\s+/g, " ");
  return FREQUENCY_MAP[key] || normalized;
}

function parseBoolean(value) {
  return value === true || value === "true" || value === "1" || value === 1 || value === "on" || value === "yes";
}

function normalizeReminderDate(value, purchaseDate) {
  if (value === undefined || value === null || value === "") return null;

  const normalizedValue = String(value).trim();
  const dayOnly = /^([1-9]|[12]\d|3[01])$/.test(normalizedValue)
    ? Number(normalizedValue)
    : null;

  if (dayOnly) {
    const start = purchaseDate ? new Date(purchaseDate) : new Date();
    if (isNaN(start.getTime())) return null;

    const lastDay = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
    start.setHours(0, 0, 0, 0);
    start.setDate(Math.min(dayOnly, lastDay));
    return start;
  }

  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

async function enrichGoldInvestmentResponse(investment) {
  if (!investment) return investment;
  if (investment.category !== "Gold" && investment.category !== "gold") {
    return investment;
  }

  // Prefer aggregated goldWeightGrams (set by grouping) for grouped/category rows.
  const goldWeightGrams = investment.goldWeightGrams ?? investment.gold?.actualWeightGrams ?? investment.gold?.weightGrams ?? null;
  const purity = investment.gold?.purity || investment.goldPurity || "24K";
  const storedRatePerGram = investment.gold?.ratePerGram ?? investment.storedRatePerGram ?? null;

  let currentRatePerGram = null;
  let liveCurrentValue = Number(investment.currentValue ?? investment.amountInvested ?? 0);
  let valueAtPurchase = Number(investment.amountInvested ?? 0);

  // Calculate value at purchase using stored rate if available
  if (goldWeightGrams != null && storedRatePerGram != null) {
    valueAtPurchase = Number(goldWeightGrams) * Number(storedRatePerGram);
  } else {
    valueAtPurchase = Number(investment.amountInvested ?? 0);
  }

  try {
    if (goldWeightGrams != null && Number(goldWeightGrams) > 0) {
      const priceInfo = await goldPriceService.getGoldRate(purity, "INR");
      currentRatePerGram = Number(priceInfo.ratePerGram);
      liveCurrentValue = Number(goldWeightGrams) * currentRatePerGram;
    } else {
      // no weight recorded; fallback to invested amount
      liveCurrentValue = Number(investment.amountInvested ?? 0);
    }
  } catch (error) {
    console.error("Failed to compute live gold value:", error.message || error);
    liveCurrentValue = Number(investment.currentValue ?? investment.amountInvested ?? 0);
  }

  const investedAmount = Number(investment.amountInvested ?? 0);
  const gainLoss = liveCurrentValue - investedAmount;
  const gainLossPercentage = investedAmount > 0 ? (gainLoss / investedAmount) * 100 : 0;

  return {
    ...investment,
    currentValue: Number(liveCurrentValue.toFixed(2)),
    goldWeightGrams,
    goldPurity: purity,
    storedRatePerGram: storedRatePerGram != null ? Number(storedRatePerGram) : null,
    currentRatePerGram: currentRatePerGram != null ? Number(currentRatePerGram) : null,
    valueAtPurchase: Number(valueAtPurchase.toFixed(2)),
    gainLoss: Number(gainLoss.toFixed(2)),
    gainLossPercentage: Number(gainLossPercentage.toFixed(2))
  };
}

async function enrichPostOfficeInvestmentResponse(investment) {
  if (!investment) return investment;
  const category = String(investment.category || "").toLowerCase();
  if (category !== "postoffice") return investment;

  const investmentDate = investment.investmentDate || investment.purchaseDate || investment.accountOpeningDate || null;
  const rateSnapshot = investment.rateSnapshot || null;
  return {
    ...investment,
    investmentDate,
    interestRate: investment.interestRate != null ? Number(investment.interestRate) : (rateSnapshot ? Number(rateSnapshot.rate) : null),
    maturityDate: investment.maturityDate || null,
    maturityValue: investment.maturityValue != null ? Number(investment.maturityValue) : null,
    currentValue: investment.currentValue != null ? Number(investment.currentValue) : 0,
    scheme: investment.scheme || null,
    currency: investment.currency || "INR",
    rateSnapshot: rateSnapshot ? {
      rate: Number(rateSnapshot.rate),
      effectiveFrom: rateSnapshot.effectiveFrom || null,
      effectiveTo: rateSnapshot.effectiveTo || null,
      source: rateSnapshot.source || null
    } : null
  };
}

async function enrichFDOrRDInvestmentResponse(investment) {
  if (!investment) return investment;
  try {
    const dayjs = require("dayjs");
    const fdCalcService = require("../services/fdCalculation.service");
    const rdCalcService = require("../services/rdCalculation.service");

    const cat = String(investment.category || "").toLowerCase();

    if (cat === "fd" || investment.fd) {
      const terms = investment.fd || {};
      let calc = null;
      try {
        calc = fdCalcService.calculate({
          principalAmount: terms.principalAmount,
          interestRate: terms.interestRate,
          tenureValue: terms.tenureValue,
          tenureUnit: terms.tenureUnit,
          compoundingFrequency: terms.compoundingFrequency,
          startDate: terms.startDate || investment.purchaseDate
        });
      } catch (e) {
        calc = null;
      }

      const tenureMonths = (calc && calc.tenureMonths) || terms.tenureMonths || 0;
      const start = (calc && calc.startDate) || terms.startDate || investment.purchaseDate;
      const startDay = start ? dayjs(start).startOf('day') : dayjs(investment.purchaseDate).startOf('day');
      const now = dayjs().startOf('day');
      let monthsElapsed = now.diff(startDay, 'month');
      if (monthsElapsed < 0) monthsElapsed = 0;
      const tenurePaid = Math.min(monthsElapsed, tenureMonths);
      const tenurePending = Math.max(0, tenureMonths - tenurePaid);

      const principal = (calc && calc.principalAmount) || terms.principalAmount || investment.amountInvested;
      const maturityAmount = (calc && calc.maturityAmount) || terms.maturityAmount || investment.currentValue || principal;
      const totalInterest = (calc && calc.totalInterest) || terms.totalInterest || (maturityAmount - principal);
      const gainLoss = maturityAmount - principal;
      const gainLossPercentage = principal > 0 ? Number(((gainLoss / principal) * 100).toFixed(2)) : null;

      investment.fdSummary = {
        principalAmount: principal,
        interestRate: (calc && calc.interestRate) || terms.interestRate || null,
        tenureMonths,
        tenurePaidMonths: tenurePaid,
        tenurePendingMonths: tenurePending,
        maturityDate: (calc && calc.maturityDate) || terms.maturityDate || null,
        totalInterest: totalInterest != null ? Number(Number(totalInterest).toFixed(2)) : null,
        maturityAmount: maturityAmount != null ? Number(Number(maturityAmount).toFixed(2)) : null,
        gainLoss: Number(gainLoss.toFixed(2)),
        gainLossPercentage
      };

      delete investment.gold;
      delete investment.goldWeightGrams;
      delete investment.goldPurity;

    } else if (cat === "rd" || investment.rd) {
      const terms = investment.rd || {};
      const snapshot = rdCalcService.calculatePortfolioSnapshot({
        monthlyInstallment: terms.monthlyInstallment,
        interestRate: terms.interestRate,
        tenureValue: terms.tenureValue,
        tenureUnit: terms.tenureUnit,
        compoundingFrequency: terms.compoundingFrequency,
        startDate: terms.startDate || investment.purchaseDate,
        paidInstallments: terms.paidInstallments != null ? terms.paidInstallments : undefined,
        asOfDate: new Date()
      });

      const totalInstallments = Number(snapshot.totalInstallments || terms.totalInstallments || 0);
      const paidInstallments = Number(snapshot.paidInstallments || 0);
      const pendingInstallments = Math.max(0, totalInstallments - paidInstallments);

      investment.amountInvested = Number(Number(snapshot.amountInvested).toFixed(2));
      investment.currentValue = Number(Number(snapshot.currentValue).toFixed(2));
      investment.maturityValue = Number(Number(snapshot.maturityValue).toFixed(2));
      investment.rdSummary = {
        monthlyInstallment: Number(snapshot.monthlyInstallment),
        interestRate: snapshot.interestRate != null ? Number(snapshot.interestRate) : null,
        tenureMonths: Number(snapshot.tenureMonths || terms.tenureMonths || 0),
        paidInstallments,
        totalInstallments,
        pendingInstallments,
        maturityDate: snapshot.maturityDate || terms.maturityDate || null,
        totalDeposited: snapshot.totalDepositedAtMaturity != null ? Number(Number(snapshot.totalDepositedAtMaturity).toFixed(2)) : null,
        totalDepositedAtMaturity: snapshot.totalDepositedAtMaturity != null ? Number(Number(snapshot.totalDepositedAtMaturity).toFixed(2)) : null,
        totalInterest: snapshot.totalInterest != null ? Number(Number(snapshot.totalInterest).toFixed(2)) : null,
        maturityAmount: snapshot.maturityValue != null ? Number(Number(snapshot.maturityValue).toFixed(2)) : null,
        maturityValue: snapshot.maturityValue != null ? Number(Number(snapshot.maturityValue).toFixed(2)) : null,
        amountInvested: Number(Number(snapshot.amountInvested).toFixed(2)),
        currentValue: Number(Number(snapshot.currentValue).toFixed(2)),
        profitLoss: Number(Number(snapshot.profitLoss).toFixed(2)),
        gainLoss: Number(Number(snapshot.profitLoss).toFixed(2)),
        gainLossPercentage: snapshot.amountInvested > 0 ? Number((((snapshot.currentValue - snapshot.amountInvested) / snapshot.amountInvested) * 100).toFixed(2)) : null
      };

      if (investment.rd) {
        investment.rd.paidInstallments = paidInstallments;
        investment.rd.totalInstallments = totalInstallments;
        investment.rd.totalDeposited = snapshot.totalDepositedAtMaturity;
        investment.rd.maturityAmount = snapshot.maturityValue;
      }

      delete investment.gold;
      delete investment.goldWeightGrams;
      delete investment.goldPurity;
    }
  } catch (e) {
    // swallow
  }
  return investment;
}

/**
 * Create a new investment
 */
exports.previewInvestmentFunding = async (req, res) => {
  try {
    if (!isInvestmentFundingEnabled()) {
      return res.json({ success: true, enabled: false, status: 'DISABLED', data: null });
    }

    const familyId = req.user && req.user.familyId;
    const userId = req.user && (req.user._id || req.user.id);
    if (!familyId) return res.status(400).json({ success: false, code: 'FAMILY_REQUIRED', message: 'User is not associated with a family' });

    const membership = await FamilyMember.findOne({ familyId, userId });
    if (!membership) return res.status(403).json({ success: false, code: 'NOT_FAMILY_MEMBER', message: 'Not a family member' });

    const amountInvested = req.body && req.body.amountInvested;
    if (amountInvested === undefined || amountInvested === null) {
      return res.status(400).json({ success: false, code: 'AMOUNT_REQUIRED', message: 'amountInvested is required' });
    }

    const repository = new FundingLedgerRepository();
    const snapshotProvider = buildPersistedPreviewSnapshotProvider({ familyId: String(familyId), repository });
    const decision = await validateInvestmentFunding({
      familyId: String(familyId),
      amountInvested,
      snapshotProvider,
      requesterUserId: String(userId),
      familyMembership: { role: membership.role, userId: String(userId) },
      preview: null,
      idempotencyKey: req.body.idempotencyKey || null
    });

    if (decision.status === 'CONFIRMATION_REQUIRED') {
      return res.status(409).json({
        success: false,
        code: 'HISTORICAL_CONFIRMATION_REQUIRED',
        message: decision.reason,
        preview: decision.preview,
        data: {
          investmentAmountPaise: decision.preview.requestedAmountPaise,
          totalAvailableEligiblePaise: decision.preview.totalEligiblePaise,
          currentMonthAllocatedPaise: decision.preview.allocation
            .filter((line) => String(line.sourcePeriod) === String(decision.preview.businessMonth))
            .reduce((sum, line) => sum + Number(line.allocatedPaise || 0), 0),
          previousPeriodAllocatedPaise: decision.preview.allocation
            .filter((line) => String(line.sourcePeriod) !== String(decision.preview.businessMonth))
            .reduce((sum, line) => sum + Number(line.allocatedPaise || 0), 0),
          requiresHistoricalConfirmation: true,
          allocation: decision.preview.allocation,
          previewFingerprint: decision.preview.snapshotFingerprint,
          snapshotVersion: decision.preview.snapshotVersion,
          expiresAt: decision.preview.expiresAt
        }
      });
    }

    if (decision.status === 'REJECTED') {
      const insufficient = decision.reason && /insufficient/i.test(decision.reason);
      return res.status(insufficient ? 409 : 403).json({
        success: false,
        status: 'REJECTED',
        eligibleAmountPaise: decision.preview.totalEligiblePaise,
        errors: decision.preview.errors || [{
          code: insufficient ? 'INSUFFICIENT_ELIGIBLE_FUNDS' : 'FUNDING_REJECTED',
          message: decision.reason
        }]
      });
    }

    return res.json({
      success: true,
      enabled: true,
      status: decision.status,
      data: {
        investmentAmountPaise: decision.preview.requestedAmountPaise,
        totalAvailableEligiblePaise: decision.preview.totalEligiblePaise,
        currentMonthAllocatedPaise: decision.preview.allocation
          .filter((line) => String(line.sourcePeriod) === String(decision.preview.businessMonth))
          .reduce((sum, line) => sum + Number(line.allocatedPaise || 0), 0),
        previousPeriodAllocatedPaise: decision.preview.allocation
          .filter((line) => String(line.sourcePeriod) !== String(decision.preview.businessMonth))
          .reduce((sum, line) => sum + Number(line.allocatedPaise || 0), 0),
        requiresHistoricalConfirmation: decision.requiresHistoricalApproval,
        allocation: decision.preview.allocation,
        previewFingerprint: decision.preview.snapshotFingerprint,
        snapshotVersion: decision.preview.snapshotVersion,
        expiresAt: decision.preview.expiresAt,
        previewPolicy: decision.preview.previewPolicy,
        guarantee: decision.preview.guarantee
      }
    });
  } catch (error) {
    if (/expired/i.test(error.message)) {
      return res.status(410).json({ success: false, code: 'PREVIEW_EXPIRED', message: error.message });
    }
    if (/stale|changed|fingerprint|version/i.test(error.message)) {
      return res.status(409).json({ success: false, code: 'PREVIEW_STALE', message: error.message });
    }
    return res.status(400).json({ success: false, code: 'FUNDING_PREVIEW_REJECTED', message: error.message });
  }
};

exports.createInvestment = async (req, res) => {
  try {
    const { investmentName, category, amountInvested, currentValue, platform, frequency, purchaseDate, reminderEnabled: reminderEnabledRaw, reminderDate, notes, isAutoMark, existingInvestmentId, recurringPeriodMonths, recurringEntryCount, recurringEndDate, autopayEnabled: autopayEnabledRaw, autopayEnabledAt } = req.body;

    const normalizedCategory = normalizeCategory(category);
    const normalizedFrequency = normalizeFrequency(frequency);
    const reminderEnabled = parseBoolean(reminderEnabledRaw);

    // Validation
    const isFD = String(normalizedCategory).toLowerCase() === "fd";
    const isRD = String(normalizedCategory).toLowerCase() === "rd";
    const isPostOffice = String(normalizedCategory).toLowerCase() === "postoffice";
    const isPPF = String(normalizedCategory).toUpperCase() === "PPF";
    const isSavingsAccount = String(normalizedCategory).toUpperCase() === "SAVINGS_ACCOUNT";
    const isTBill = String(normalizedCategory).toUpperCase() === "T_BILL";
    const calculatedCategories = [isFD, isRD, isPostOffice, isPPF, isSavingsAccount, isTBill];
    // For interest-bearing investments the calculation logic may set currentValue based on terms, so allow currentValue to be omitted for those categories.
    if (!investmentName || !normalizedCategory || amountInvested == null || (!calculatedCategories.some(Boolean) && currentValue == null) || !normalizedFrequency || !purchaseDate) {
      return res.status(400).json({
        message: "investmentName, category, amountInvested, currentValue, frequency, and purchaseDate are required"
      });
    }

    if (amountInvested < 0 || (currentValue != null && currentValue < 0)) {
      return res.status(400).json({
        message: "Amount values cannot be negative"
      });
    }

    if (isNaN(new Date(purchaseDate).getTime())) {
      return res.status(400).json({
        message: "Invalid purchaseDate format"
      });
    }

    if (reminderEnabled && !reminderDate) {
      return res.status(400).json({
        message: "reminderDate is required when reminderEnabled is true"
      });
    }

    const normalizedReminderDate = normalizeReminderDate(reminderDate, purchaseDate);
    if (reminderDate && !normalizedReminderDate) {
      return res.status(400).json({
        message: "Invalid reminderDate format"
      });
    }

    const payload = {
      familyId: req.user.familyId,
      userId: req.user._id,
      investmentName: investmentName.trim(),
      category: normalizedCategory,
      amountInvested,
      currentValue,
      platform: platform?.trim() || null,
      frequency: normalizedFrequency,
      purchaseDate: new Date(purchaseDate),
      reminderEnabled,
      reminderDate: reminderEnabled ? normalizedReminderDate : null,
      reminderDayOfMonth: reminderEnabled && normalizedReminderDate
        ? (/^([1-9]|[12]\d|3[01])$/.test(String(reminderDate).trim())
          ? Number(String(reminderDate).trim())
          : normalizedReminderDate.getDate())
        : null,
      notes: notes?.trim() || null,
      status: "ACTIVE",
      autopayEnabled: Boolean(autopayEnabled),
      autopayEnabledAt: autopayEnabled ? new Date(autopayEnabledAt || purchaseDate) : null,
      autopayDisabledAt: autopayEnabled ? null : (req.body.autopayDisabledAt ? new Date(req.body.autopayDisabledAt) : null),
      autopayUpdatedBy: req.user._id,
      autopayVersion: autopayEnabled ? 1 : 0,
      recurringPeriodMonths: recurringPeriodMonths != null ? Number(recurringPeriodMonths) : null,
      recurringEntryCount: recurringEntryCount != null ? Number(recurringEntryCount) : null,
      recurringEndDate: recurringEndDate ? new Date(recurringEndDate) : null,
      existingInvestmentId: existingInvestmentId || null
    };

    if (isInvestmentFundingEnabled()) {
      const membership = await FamilyMember.findOne({ familyId: req.user.familyId, userId: req.user._id });
      if (!membership) {
        return res.status(403).json({ success: false, code: 'NOT_FAMILY_MEMBER', message: 'Not a family member' });
      }

      const fundingPreview = req.body.fundingPreview || req.body.preview || null;
      const historicalConfirmation = req.body.confirmHistoricalFunds === true;
      const idempotencyKey = req.body.idempotencyKey || null;
      payload.fundingConfig = {
        snapshotProvider: buildPersistedPreviewSnapshotProvider({
          familyId: String(req.user.familyId),
          repository: new FundingLedgerRepository()
        }),
        familyMembership: { role: membership.role, userId: String(req.user._id) },
        preview: fundingPreview,
        historicalConfirmation,
        idempotencyKey
      };
      if (idempotencyKey) payload.idempotencyKey = idempotencyKey;
    }

    // FD / RD / Post Office specific handling
    const lowerCat = String(normalizedCategory).toLowerCase();
    if (lowerCat === "postoffice") {
      const postOfficeInput = req.body.postOffice || req.body;
      const scheme = String(postOfficeInput.scheme || req.body.scheme || "").trim().toUpperCase();
      if (!postOfficeRateService.getSupportedSchemes().includes(scheme)) {
        return res.status(400).json({ message: "Invalid Post Office scheme" });
      }

      const amountValue = Number(postOfficeInput.amountInvested ?? req.body.amountInvested ?? 0);
      const investmentDateValue = postOfficeInput.investmentDate || req.body.investmentDate || purchaseDate;
      if (!investmentDateValue || isNaN(new Date(investmentDateValue).getTime())) {
        return res.status(400).json({ message: "Post Office investmentDate is required and must be a valid date" });
      }
      if (amountValue <= 0) {
        return res.status(400).json({ message: "Post Office amountInvested must be > 0" });
      }
      if (postOfficeInput.currency || req.body.currency) {
        payload.currency = String(postOfficeInput.currency || req.body.currency || "INR");
      }

      const tableRateSnapshot = postOfficeRateService.getApplicableRate(scheme, investmentDateValue);
      const userRateRaw = postOfficeInput.interestRate ?? req.body.interestRate;
      const hasUserRate = userRateRaw !== undefined && userRateRaw !== null && String(userRateRaw).trim() !== "";
      const resolvedRate = Number(hasUserRate ? userRateRaw : tableRateSnapshot.rate ?? 0);
      if (!Number.isFinite(resolvedRate) || Number(resolvedRate) < 0) {
        return res.status(400).json({ message: "Invalid Post Office interestRate" });
      }

      const baseInvestment = {
        scheme,
        amountInvested: amountValue,
        interestRate: Number(resolvedRate),
        investmentDate: new Date(investmentDateValue),
        purchaseDate: new Date(investmentDateValue),
        // store a rateSnapshot that reflects user-provided rate when given, otherwise store the table rate
        rateSnapshot: hasUserRate ? {
          rate: Number(userRateRaw),
          effectiveFrom: new Date(investmentDateValue),
          effectiveTo: new Date(investmentDateValue),
          source: "User Provided"
        } : tableRateSnapshot,
        accountOpeningDate: postOfficeInput.accountOpeningDate || req.body.accountOpeningDate || new Date(investmentDateValue),
        maturityDate: postOfficeInput.maturityDate || req.body.maturityDate || null,
        maturityMonths: postOfficeInput.maturityMonths || req.body.maturityMonths || null,
        tenureYears: postOfficeInput.tenureYears || req.body.tenureYears || null,
        contributions: Array.isArray(postOfficeInput.contributions || req.body.contributions) ? (postOfficeInput.contributions || req.body.contributions) : (scheme === "PPF" || scheme === "SSA" ? [] : undefined),
        status: (postOfficeInput.status || req.body.status || "active").toUpperCase()
      };

      const rateSnapshot = baseInvestment.rateSnapshot || tableRateSnapshot;

      if (baseInvestment.status && !["ACTIVE", "CLOSED", "PAUSED"].includes(baseInvestment.status)) {
        return res.status(400).json({ message: "Invalid Post Office status" });
      }

      if ((scheme === "PPF" || scheme === "SSA") && (!Array.isArray(baseInvestment.contributions) || baseInvestment.contributions.length === 0)) {
        return res.status(400).json({ message: `${scheme} requires at least one contribution entry` });
      }
      if ((scheme === "PPF" || scheme === "SSA") && Array.isArray(baseInvestment.contributions)) {
        const seen = new Set();
        for (const contribution of baseInvestment.contributions) {
          const date = new Date(contribution.date);
          if (Number.isNaN(date.getTime())) {
            return res.status(400).json({ message: "Invalid contribution date" });
          }
          const amount = Number(contribution.amount);
          if (!Number.isFinite(amount) || amount <= 0) {
            return res.status(400).json({ message: "Contribution amount must be > 0" });
          }
          const key = `${date.toISOString()}::${amount}`;
          if (seen.has(key)) {
            return res.status(400).json({ message: "Duplicate contribution entries are not allowed" });
          }
          seen.add(key);
        }
      }

      const calculation = postOfficeCalculationService.calculate(baseInvestment);
      payload.scheme = scheme;
      payload.amountInvested = Number(calculation.amountInvested ?? amountValue);
      payload.currentValue = Number(calculation.currentValue ?? amountValue);
      payload.interestRate = Number(calculation.interestRate ?? rateSnapshot.rate);
      payload.investmentDate = new Date(investmentDateValue);
      payload.purchaseDate = new Date(investmentDateValue);
      payload.maturityDate = calculation.maturityDate ? new Date(calculation.maturityDate) : null;
      payload.maturityValue = calculation.maturityValue != null ? Number(calculation.maturityValue) : null;
      payload.maturityMonths = calculation.maturityMonths ?? (baseInvestment.maturityMonths != null ? Number(baseInvestment.maturityMonths) : null);
      // Persist tenureYears when present (user-provided or calculated)
      payload.tenureYears = calculation.tenureYears != null ? Number(calculation.tenureYears) : (baseInvestment.tenureYears != null ? Number(baseInvestment.tenureYears) : null);
      payload.monthlyInterest = calculation.monthlyInterest != null ? Number(calculation.monthlyInterest) : null;
      payload.quarterlyInterest = calculation.quarterlyInterest != null ? Number(calculation.quarterlyInterest) : null;
      payload.status = baseInvestment.status || "ACTIVE";
      payload.currency = String(payload.currency || "INR");
      payload.rateSnapshot = {
        rate: Number(rateSnapshot.rate),
        effectiveFrom: new Date(rateSnapshot.effectiveFrom),
        effectiveTo: new Date(rateSnapshot.effectiveTo),
        source: rateSnapshot.source
      };
      payload.contributions = Array.isArray(baseInvestment.contributions) ? baseInvestment.contributions.map((entry) => ({
        date: new Date(entry.date),
        amount: Number(entry.amount)
      })) : [];
      if (calculation.totalContributed != null) payload.totalContributed = Number(calculation.totalContributed);
      if (calculation.projectedMaturityValue != null) payload.projectedMaturityValue = Number(calculation.projectedMaturityValue);
      if (calculation.interestEarned != null) payload.interestEarned = Number(calculation.interestEarned);
      if (calculation.monthlyInterest != null) payload.monthlyInterest = Number(calculation.monthlyInterest);
      if (calculation.quarterlyInterest != null) payload.quarterlyInterest = Number(calculation.quarterlyInterest);
      if (calculation.amountInvested != null) payload.amountInvested = Number(calculation.amountInvested);
      if (calculation.accountOpeningDate) payload.accountOpeningDate = new Date(calculation.accountOpeningDate);
      payload.frequency = "OneTime";
      payload.nextPurchaseDate = null;
    } else if (isPPF || lowerCat === "ppf") {
      const ppfInput = req.body.ppf || req.body;
      const investmentDateValue = ppfInput.investmentDate || req.body.investmentDate || purchaseDate;
      const contributions = Array.isArray(ppfInput.contributions || req.body.contributions) ? (ppfInput.contributions || req.body.contributions) : [];

      if (!investmentDateValue || isNaN(new Date(investmentDateValue).getTime())) {
        return res.status(400).json({ message: "PPF investmentDate is required and must be a valid date" });
      }
      if (!Array.isArray(contributions) || contributions.length === 0) {
        return res.status(400).json({ message: "PPF requires at least one contribution entry" });
      }

      const normalizedContributions = contributions.map((entry) => {
        const parsedAmount = Number(entry.amount ?? entry.amountInvested ?? 0);
        const parsedDate = new Date(entry.date ?? entry.contributionDate ?? investmentDateValue);
        if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
          throw new Error("PPF contribution amount must be > 0");
        }
        if (Number.isNaN(parsedDate.getTime())) {
          throw new Error("PPF contribution date is invalid");
        }
        return { amount: Number(parsedAmount), date: parsedDate };
      });

      const explicitRate = ppfInput.interestRate ?? req.body.interestRate ?? req.body.rate ?? null;
      if (explicitRate == null || Number(explicitRate) < 0) {
        return res.status(400).json({ message: "PPF interestRate is required and must be >= 0" });
      }
      const resolvedRate = Number(explicitRate);
      const maturityDateValue = ppfInput.maturityDate || req.body.maturityDate || new Date(new Date(investmentDateValue).setFullYear(new Date(investmentDateValue).getFullYear() + 15));
      const calculation = investmentCalculationsService.calculatePPF({
        investmentDate: new Date(investmentDateValue),
        contributions: normalizedContributions,
        rateSnapshot: {
          rate: resolvedRate,
          effectiveFrom: new Date(investmentDateValue),
          effectiveTo: null,
          source: "User Provided"
        },
        maturityDate: new Date(maturityDateValue),
        asOfDate: new Date()
      });

      payload.category = "PPF";
      payload.amountInvested = Number(calculation.totalContributed);
      payload.currentValue = Number(calculation.currentValue);
      payload.investmentDate = new Date(investmentDateValue);
      payload.purchaseDate = new Date(purchaseDate);
      payload.maturityDate = new Date(calculation.maturityDate);
      payload.maturityValue = Number(calculation.projectedMaturityValue);
      payload.interestRate = Number(calculation.rate);
      payload.totalContributed = Number(calculation.totalContributed);
      payload.interestEarned = Number(calculation.interestEarned);
      payload.maturityProfit = Number(calculation.projectedMaturityValue - calculation.totalContributed);
      payload.projectedMaturityValue = Number(calculation.projectedMaturityValue);
      payload.rateSnapshot = calculation.rateSnapshot;
      payload.contributions = normalizedContributions.map((entry) => ({ amount: Number(entry.amount), date: new Date(entry.date) }));
      payload.frequency = "OneTime";
      payload.nextPurchaseDate = null;
    } else if (isSavingsAccount || lowerCat === "savings_account") {
      const savingsInput = req.body.savingsAccount || req.body;
      const investmentDateValue = savingsInput.investmentDate || req.body.investmentDate || purchaseDate;
      const principalAmountValue = Number(savingsInput.principalAmount ?? savingsInput.amountInvested ?? req.body.principalAmount ?? req.body.amountInvested ?? amountInvested ?? 0);
      const explicitRate = savingsInput.interestRate ?? req.body.interestRate ?? null;
      if (explicitRate == null || Number(explicitRate) < 0) {
        return res.status(400).json({ message: "Savings Account interestRate is required and must be >= 0" });
      }
      const interestRateValue = Number(explicitRate);

      if (!investmentDateValue || isNaN(new Date(investmentDateValue).getTime())) {
        return res.status(400).json({ message: "Savings Account investmentDate is required and must be a valid date" });
      }
      if (!Number.isFinite(principalAmountValue) || principalAmountValue <= 0) {
        return res.status(400).json({ message: "Savings Account principalAmount must be > 0" });
      }
      if (!Number.isFinite(interestRateValue) || interestRateValue < 0) {
        return res.status(400).json({ message: "Savings Account interestRate must be >= 0" });
      }

      const manualBalance = savingsInput.balance ?? req.body.balance ?? currentValue ?? null;
      const calculation = investmentCalculationsService.calculateSavingsAccount({
        principalAmount: principalAmountValue,
        interestRate: interestRateValue,
        investmentDate: new Date(investmentDateValue),
        balance: manualBalance != null ? Number(manualBalance) : null,
        asOfDate: new Date()
      });

      payload.category = "SAVINGS_ACCOUNT";
      payload.amountInvested = Number(calculation.principalAmount);
      payload.currentValue = Number(calculation.currentValue);
      payload.investmentDate = new Date(investmentDateValue);
      payload.purchaseDate = new Date(purchaseDate);
      payload.principalAmount = Number(calculation.principalAmount);
      payload.institutionName = (savingsInput.institutionName || req.body.institutionName || null)?.trim() || null;
      payload.accountName = (savingsInput.accountName || req.body.accountName || null)?.trim() || null;
      payload.accountNumberLast4 = (savingsInput.accountNumberLast4 || req.body.accountNumberLast4 || null)?.toString().trim() || null;
      payload.interestRate = Number(calculation.interestRate);
      payload.interestEarned = Number(calculation.interestEarned);
      payload.lastUpdated = new Date();
      payload.maturityProfit = Number(Math.max(0, calculation.currentValue - calculation.principalAmount));
      payload.rateSnapshot = { rate: Number(calculation.interestRate), effectiveFrom: new Date(investmentDateValue), effectiveTo: null, source: "Configured" };
      payload.frequency = "OneTime";
      payload.nextPurchaseDate = null;
    } else if (isTBill || lowerCat === "t_bill") {
      const tBillInput = req.body.tBill || req.body;
      const investmentDateValue = tBillInput.investmentDate || req.body.investmentDate || purchaseDate;
      const tenureDaysValue = Number(tBillInput.tenureDays ?? req.body.tenureDays ?? 0);
      const faceValueValue = Number(tBillInput.faceValue ?? req.body.faceValue ?? 0);
      const purchasePriceValue = tBillInput.purchasePrice != null ? Number(tBillInput.purchasePrice) : (req.body.purchasePrice != null ? Number(req.body.purchasePrice) : null);
      const yieldRateValue = tBillInput.yieldRate != null ? Number(tBillInput.yieldRate) : (req.body.yieldRate != null ? Number(req.body.yieldRate) : null);

      if (!investmentDateValue || isNaN(new Date(investmentDateValue).getTime())) {
        return res.status(400).json({ message: "T-Bill investmentDate is required and must be a valid date" });
      }
      if (![91, 182, 364].includes(tenureDaysValue)) {
        return res.status(400).json({ message: "T-Bill tenureDays must be one of 91, 182, or 364" });
      }
      if (!Number.isFinite(faceValueValue) || faceValueValue <= 0) {
        return res.status(400).json({ message: "T-Bill faceValue must be > 0" });
      }
      if (purchasePriceValue != null && (!Number.isFinite(purchasePriceValue) || purchasePriceValue <= 0 || purchasePriceValue > faceValueValue)) {
        return res.status(400).json({ message: "T-Bill purchasePrice must be > 0 and <= faceValue" });
      }
      if (yieldRateValue == null && purchasePriceValue == null) {
        return res.status(400).json({ message: "T-Bill requires either yieldRate or purchasePrice" });
      }
      if (yieldRateValue != null && (!Number.isFinite(yieldRateValue) || yieldRateValue < 0)) {
        return res.status(400).json({ message: "T-Bill yieldRate must be >= 0" });
      }

      if (yieldRateValue == null || Number(yieldRateValue) < 0) {
        return res.status(400).json({ message: "T-Bill yieldRate is required and must be >= 0" });
      }
      const effectiveYieldRate = Number(yieldRateValue);
      const calculation = investmentCalculationsService.calculateTBill({
        investmentDate: new Date(investmentDateValue),
        tenureDays: tenureDaysValue,
        faceValue: faceValueValue,
        purchasePrice: purchasePriceValue,
        yieldRate: effectiveYieldRate,
        rateSnapshot: {
          rate: effectiveYieldRate,
          effectiveFrom: new Date(investmentDateValue),
          effectiveTo: null,
          source: "User Provided"
        },
        currentDate: new Date()
      });

      payload.category = "T_BILL";
      payload.amountInvested = Number(calculation.purchasePrice);
      payload.currentValue = Number(calculation.currentValue);
      payload.investmentDate = new Date(investmentDateValue);
      payload.purchaseDate = new Date(purchaseDate);
      payload.tenureDays = Number(calculation.tenureDays);
      payload.faceValue = Number(calculation.faceValue);
      payload.purchasePrice = Number(calculation.purchasePrice);
      payload.yieldRate = Number(calculation.yieldRate);
      payload.interestRate = Number(calculation.yieldRate);
      payload.maturityDate = new Date(calculation.maturityDate);
      payload.maturityValue = Number(calculation.maturityValue);
      payload.maturityProfit = Number(calculation.expectedProfit);
      payload.profitLoss = Number(calculation.profitLoss);
      payload.rateSnapshot = calculation.rateSnapshot;
      payload.frequency = "OneTime";
      payload.nextPurchaseDate = null;
    } else if (lowerCat === "fd") {
      const fdInput = req.body.fd || {};
      // Validate required fields
      const { principalAmount, interestRate, tenureValue, tenureUnit, compoundingFrequency, startDate, bankName, accountNumber, autoRenewal } = fdInput;
      if (principalAmount == null || isNaN(Number(principalAmount)) || Number(principalAmount) <= 0) {
        return res.status(400).json({ message: "fd.principalAmount must be > 0" });
      }
      if (interestRate == null || isNaN(Number(interestRate)) || Number(interestRate) < 0) {
        return res.status(400).json({ message: "fd.interestRate must be >= 0" });
      }
      if (tenureValue == null || isNaN(Number(tenureValue)) || Number(tenureValue) <= 0) {
        return res.status(400).json({ message: "fd.tenureValue must be > 0" });
      }
      if (!tenureUnit || !["months", "years"].includes(String(tenureUnit).toLowerCase())) {
        return res.status(400).json({ message: "fd.tenureUnit must be 'months' or 'years'" });
      }
      if (!compoundingFrequency || !["monthly", "quarterly", "half-yearly", "yearly"].includes(String(compoundingFrequency).toLowerCase())) {
        return res.status(400).json({ message: "fd.compoundingFrequency must be one of monthly, quarterly, half-yearly, yearly" });
      }
      if (!startDate || isNaN(new Date(startDate).getTime())) {
        return res.status(400).json({ message: "fd.startDate is required and must be a valid date" });
      }

      // Calculate FD using service
      const fdCalcService = require("../services/fdCalculation.service");
      const calc = fdCalcService.calculate({
        principalAmount: Number(principalAmount),
        interestRate: Number(interestRate),
        tenureValue: Number(tenureValue),
        tenureUnit: String(tenureUnit).toLowerCase(),
        compoundingFrequency: String(compoundingFrequency).toLowerCase(),
        startDate: new Date(startDate)
      });

      payload.fd = {
        principalAmount: calc.principalAmount,
        interestRate: calc.interestRate,
        tenureValue: calc.tenureValue,
        tenureUnit: calc.tenureUnit,
        tenureMonths: calc.tenureMonths,
        compoundingFrequency: calc.compoundingFrequency,
        bankName: bankName || null,
        accountNumber: accountNumber || null,
        autoRenewal: !!autoRenewal,
        startDate: calc.startDate,
        maturityDate: calc.maturityDate,
        totalInterest: calc.totalInterest,
        maturityAmount: calc.maturityAmount,
        calculationVersion: calc.calculationVersion
      };

      // Set top-level amountInvested/currentValue so legacy UI shows something meaningful
      payload.amountInvested = Number(calc.principalAmount);
      payload.currentValue = Number(calc.maturityAmount);
    } else if (lowerCat === "rd") {
      const rdInput = req.body.rd || {};
      const { monthlyInstallment, interestRate, tenureValue, tenureUnit, compoundingFrequency, startDate, bankName, accountNumber, autoRenewal, paidInstallments } = rdInput;
      if (monthlyInstallment == null || isNaN(Number(monthlyInstallment)) || Number(monthlyInstallment) <= 0) {
        return res.status(400).json({ message: "rd.monthlyInstallment must be > 0" });
      }
      if (interestRate == null || isNaN(Number(interestRate)) || Number(interestRate) < 0) {
        return res.status(400).json({ message: "rd.interestRate must be >= 0" });
      }
      if (tenureValue == null || isNaN(Number(tenureValue)) || Number(tenureValue) <= 0) {
        return res.status(400).json({ message: "rd.tenureValue must be > 0" });
      }
      if (!tenureUnit || !["months", "years"].includes(String(tenureUnit).toLowerCase())) {
        return res.status(400).json({ message: "rd.tenureUnit must be 'months' or 'years'" });
      }
      if (!compoundingFrequency || !["monthly", "quarterly", "half-yearly", "yearly"].includes(String(compoundingFrequency).toLowerCase())) {
        return res.status(400).json({ message: "rd.compoundingFrequency must be one of monthly, quarterly, half-yearly, yearly" });
      }
      if (!startDate || isNaN(new Date(startDate).getTime())) {
        return res.status(400).json({ message: "rd.startDate is required and must be a valid date" });
      }

      const rdCalcService = require("../services/rdCalculation.service");
      const calc = rdCalcService.calculate({
        monthlyInstallment: Number(monthlyInstallment),
        interestRate: Number(interestRate),
        tenureValue: Number(tenureValue),
        tenureUnit: String(tenureUnit).toLowerCase(),
        compoundingFrequency: String(compoundingFrequency).toLowerCase(),
        startDate: new Date(startDate)
      });

      payload.rd = {
        monthlyInstallment: calc.monthlyInstallment,
        interestRate: calc.interestRate,
        tenureValue: calc.tenureValue,
        tenureUnit: calc.tenureUnit,
        tenureMonths: calc.tenureMonths,
        compoundingFrequency: calc.compoundingFrequency,
        bankName: bankName || null,
        accountNumber: accountNumber || null,
        autoRenewal: !!autoRenewal,
        startDate: calc.startDate,
        maturityDate: calc.maturityDate,
        totalInstallments: calc.totalInstallments,
        paidInstallments: paidInstallments != null && !Number.isNaN(Number(paidInstallments)) ? Math.max(0, Math.min(calc.totalInstallments, Number(paidInstallments))) : 0,
        totalDeposited: calc.totalDeposited,
        totalInterest: calc.totalInterest,
        maturityAmount: calc.maturityAmount,
        calculationVersion: calc.calculationVersion
      };

      const liveRD = rdCalcService.calculatePortfolioSnapshot({
        monthlyInstallment: Number(monthlyInstallment),
        interestRate: Number(interestRate),
        tenureValue: Number(tenureValue),
        tenureUnit: String(tenureUnit).toLowerCase(),
        compoundingFrequency: String(compoundingFrequency).toLowerCase(),
        startDate: new Date(startDate),
        paidInstallments: paidInstallments != null && !Number.isNaN(Number(paidInstallments)) ? Number(paidInstallments) : 0,
        asOfDate: new Date()
      });

      payload.amountInvested = Number(Number(liveRD.amountInvested).toFixed(2));
      payload.currentValue = Number(Number(liveRD.currentValue).toFixed(2));
    }

    // Gold-specific handling: fetch rate, calculate estimated weight and attach gold snapshot
    if (normalizedCategory === "Gold") {
      const goldInput = req.body || {};
      if (!goldInput || !goldInput.purity) {
        return res.status(400).json({ message: "gold.purity is required for Gold investments" });
      }

      const purity = String(goldInput.purity).toUpperCase();
      try {
        const entryDate = reminderEnabled && normalizedReminderDate
          ? normalizedReminderDate
          : new Date(purchaseDate);
        const goldRate = await goldPriceService.getGoldRate(purity, "INR");
        const weight = goldPriceService.calculateWeight(amountInvested, goldRate.ratePerGram);
        const computedCurrentValue = Number(currentValue) > 0 ? Number(currentValue) : weight * goldRate.ratePerGram;

        payload.currentValue = computedCurrentValue;
        payload.gold = {
          purity,
          ratePerGram: goldRate.ratePerGram,
          weightGrams: weight,
          actualWeightGrams: null,
          currency: goldRate.currency || "INR",
          rateTimestamp: entryDate,
          rateSource: goldRate.source,
          isEstimatedWeight: true
        };
      } catch (err) {
        console.error("Gold rate fetch error:", err);
        return res.status(502).json({ message: "Unable to fetch gold rate", error: err.message });
      }

      // If recurring, schedule from the reminder date/day or purchase date.
      if (payload.frequency && payload.frequency !== "OneTime") {
        const nextPurchaseDate = reminderEnabled && normalizedReminderDate
          ? new Date(normalizedReminderDate)
          : calculateNextPurchaseDate(payload.purchaseDate, payload.frequency);

        if (reminderEnabled && normalizedReminderDate) {
          const purchase = new Date(payload.purchaseDate);
          const reminderDay = payload.reminderDayOfMonth || normalizedReminderDate.getDate();
          const target = new Date(purchase.getFullYear(), purchase.getMonth() + (normalizedReminderDate <= purchase ? 1 : 0), 1);
          const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
          target.setDate(Math.min(reminderDay, lastDay));
          payload.nextPurchaseDate = target;
        } else {
          payload.nextPurchaseDate = nextPurchaseDate;
        }
      }
    }

    if (payload.existingInvestmentId) {
      const parent = await investmentService.getInvestmentById(payload.existingInvestmentId, req.user.familyId);
      if (!parent) {
        return res.status(404).json({ success: false, code: 'INVESTMENT_NOT_FOUND', message: 'Existing investment not found' });
      }

      payload.recurringParentId = parent._id;
      payload.recurringCycleKey = `contribution:${String(parent._id)}:${new Date(purchaseDate).toISOString().slice(0, 10)}`;
      delete payload.existingInvestmentId;
    }

    const investment = await investmentService.createInvestment(payload);

    const actor = { id: req.user._id, name: req.user.name };

    socketService.emitToFamily(
      req.user.familyId.toString(),
      "investment:created",
      {
        investment,
        actor
      }
    );

    socketService.emitToFamily(
      req.user.familyId.toString(),
      "activity-created",
      {
        message: makeActivityMessage(req.user.name, "created", investment.investmentName, investment.amountInvested),
        meta: { type: "investment", investmentId: investment._id },
        actor
      }
    );

    if (isInvestmentFundingEnabled()) {
      const fundingState = investmentService.fundingOperationRepository && investmentService.fundingOperationRepository.get
        ? investmentService.fundingOperationRepository.get(req.user.familyId, req.body.idempotencyKey || null)
        : null;
      return res.status(201).json({
        success: true,
        code: 'INVESTMENT_FUNDED',
        message: 'Investment created and funding confirmed successfully',
        data: { investment, fundingOperationState: fundingState ? fundingState.state : 'COMPLETED' }
      });
    }

    res.status(201).json({
      message: "Investment created successfully"
    });
  } catch (error) {
    console.error(error);
    if (isInvestmentFundingEnabled()) {
      if (error.code === 'FUNDING_IDEMPOTENCY_REJECTED') {
        return res.status(409).json({ success: false, code: 'DUPLICATE_FUNDING_REQUEST', message: error.message });
      }
      if (error.fundingOperation) {
        return res.status(500).json({ success: false, code: 'FUNDING_OPERATION_FAILED', message: error.message, operation: error.fundingOperation });
      }
      if (/stale|changed|fingerprint|version/i.test(error.message)) {
        return res.status(409).json({ success: false, code: 'PREVIEW_STALE', message: error.message });
      }
      if (/expired/i.test(error.message)) {
        return res.status(410).json({ success: false, code: 'PREVIEW_EXPIRED', message: error.message });
      }
      if (/Insufficient|exceeds total eligible/i.test(error.message)) {
        return res.status(409).json({ success: false, code: 'INSUFFICIENT_FUNDS', message: error.message });
      }
      if (/Historical funding|Explicit confirmation|previous-period/i.test(error.message)) {
        return res.status(409).json({ success: false, code: 'HISTORICAL_CONFIRMATION_REQUIRED', message: error.message });
      }
    }
    res.status(500).json({ message: error.message || "Failed to create investment" });
  }
};

exports.getPostOfficeRates = async (req, res) => {
  try {
    const rates = postOfficeRateService.getAllRates();
    return res.json({ success: true, data: rates, message: "Post Office rates fetched successfully" });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ success: false, message: error.message || "Failed to fetch Post Office rates" });
  }
};

/**
 * Get all investments with pagination, search, sorting, filtering
 */
exports.getInvestments = async (req, res) => {
  try {
    const { page, limit, search, category, status, frequency, sortBy, order, raw } = req.query;

    const query = {};
    if (page) query.page = parseInt(page);
    if (limit) query.limit = parseInt(limit);
    if (search) query.search = search;
    if (category) query.category = normalizeCategory(category);
    if (status) query.status = status;
    if (frequency) query.frequency = normalizeFrequency(frequency);
    if (sortBy) query.sortBy = sortBy;
    if (order) query.order = order;

    const result = await investmentService.getInvestments(req.user.familyId, query, raw === "true");

    if (result && Array.isArray(result.investments)) {
      result.investments = await Promise.all(result.investments.map(async (inv) => {
        const enrichedGold = await enrichGoldInvestmentResponse(inv);
        const enrichedFD = await enrichFDOrRDInvestmentResponse(enrichedGold);
        const enriched = await enrichPostOfficeInvestmentResponse(enrichedFD);
        return enriched;
      }));
    }

    res.json({
      message: "Investments fetched successfully",
      ...result
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch investments" });
  }
};

/**
 * Get investment history for a category
 */
exports.getInvestmentHistory = async (req, res) => {
  try {
    const { category, page, limit, search, frequency, status, sortBy, order } = req.query;

    if (!category) {
      return res.status(400).json({ message: "category is required" });
    }

    const query = {};
    if (page) query.page = parseInt(page);
    if (limit) query.limit = parseInt(limit);
    if (search) query.search = search;
    if (frequency) query.frequency = normalizeFrequency(frequency);
    if (status) query.status = status;
    if (sortBy) query.sortBy = sortBy;
    if (order) query.order = order;

    const normalizedCategory = normalizeCategory(category);
    const result = await investmentService.getInvestmentHistory(req.user.familyId, normalizedCategory, query);

    if (result && Array.isArray(result.investments)) {
      result.investments = await Promise.all(result.investments.map(async (inv) => {
        const enrichedGold = await enrichGoldInvestmentResponse(inv);
        const enrichedFD = await enrichFDOrRDInvestmentResponse(enrichedGold);
        const enriched = await enrichPostOfficeInvestmentResponse(enrichedFD);
        return enriched;
      }));
    }

    res.json({
      message: "Investment history fetched successfully",
      ...result
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch investment history" });
  }
};

exports.getInvestmentHistoryById = async (req, res) => {
  try {
    const { id } = req.params;
    const { page, limit, search, frequency, status, sortBy, order } = req.query;

    const query = {};
    if (page) query.page = parseInt(page);
    if (limit) query.limit = parseInt(limit);
    if (search) query.search = search;
    if (frequency) query.frequency = normalizeFrequency(frequency);
    if (status) query.status = status;
    if (sortBy) query.sortBy = sortBy;
    if (order) query.order = order;

    const result = await investmentService.getInvestmentHistoryById(id, req.user.familyId, query);

    const investments = await Promise.all((result.investments || []).map(async (inv) => {
      let enriched = await enrichGoldInvestmentResponse(inv);
      enriched = await enrichFDOrRDInvestmentResponse(enriched);
      enriched = await enrichPostOfficeInvestmentResponse(enriched);

      // For FD/RD show the fdSummary/rdSummary fields instead of gold details
      if (enriched.fdSummary) {
        return {
          category: enriched.category,
          purchaseDate: enriched.purchaseDate,
          principalAmount: enriched.fdSummary.principalAmount,
          maturityAmount: enriched.fdSummary.maturityAmount,
          totalInterest: enriched.fdSummary.totalInterest,
          interestRate: enriched.fdSummary.interestRate,
          tenureMonths: enriched.fdSummary.tenureMonths,
          tenurePaidMonths: enriched.fdSummary.tenurePaidMonths,
          tenurePendingMonths: enriched.fdSummary.tenurePendingMonths,
          maturityDate: enriched.fdSummary.maturityDate,
        gainLoss: enriched.fdSummary.gainLoss,
        gainLossPercentage: enriched.fdSummary.gainLossPercentage,
        createdBy: enriched.userId ? { id: enriched.userId._id || enriched.userId.id || enriched.userId, name: enriched.userId.name || null } : null,
        };
      }

      if (enriched.rdSummary) {
        return {
          category: enriched.category,
          purchaseDate: enriched.purchaseDate,
          monthlyInstallment: enriched.rdSummary.monthlyInstallment,
          maturityAmount: enriched.rdSummary.maturityAmount,
          totalDeposited: enriched.rdSummary.totalDeposited,
          totalInterest: enriched.rdSummary.totalInterest,
          interestRate: enriched.rdSummary.interestRate,
          tenureMonths: enriched.rdSummary.tenureMonths,
          tenurePaidMonths: enriched.rdSummary.tenurePaidMonths,
          tenurePendingMonths: enriched.rdSummary.tenurePendingMonths,
          maturityDate: enriched.rdSummary.maturityDate,
          gainLoss: enriched.rdSummary.gainLoss,
          gainLossPercentage: enriched.rdSummary.gainLossPercentage,
          createdBy: enriched.userId ? { id: enriched.userId._id || enriched.userId.id || enriched.userId, name: enriched.userId.name || null } : null,
        };
      }

      return {
        category: enriched.category,
        purchaseDate: enriched.purchaseDate,
        amountInvested: enriched.amountInvested,
        currentValue: enriched.currentValue,
        goldPurity: enriched.goldPurity,
        goldWeightGrams: enriched.goldWeightGrams,
        gainLoss: enriched.gainLoss,
        gainLossPercentage: enriched.gainLossPercentage,
        recurringPeriodMonths: enriched.category === "Gold" ? enriched.recurringPeriodMonths : undefined,
        recurringEntryCount: enriched.category === "Gold" ? enriched.recurringEntryCount : undefined,
        recurringMonthsPaid: enriched.category === "Gold" ? enriched.recurringMonthsPaid : undefined,
        paidMonths: enriched.category === "Gold" ? enriched.paidMonths : undefined,
        remainingMonths: enriched.category === "Gold" ? enriched.remainingMonths : undefined,
        recurringEndDate: enriched.category === "Gold" ? enriched.recurringEndDate : undefined,
        endingDate: enriched.category === "Gold" ? enriched.endingDate : undefined,
        remainderDate: enriched.category === "Gold" ? (enriched.recurringEndDate || enriched.endingDate || null) : undefined,
        remainingEndDate: enriched.category === "Gold" ? (enriched.recurringEndDate || enriched.endingDate || null) : undefined,
        recurringNextEntryDate: enriched.category === "Gold" ? (enriched.nextRemainderDate || enriched.nextReminderDate || null) : undefined,
        nextRemainderDate: enriched.category === "Gold" ? (enriched.nextRemainderDate || null) : undefined,
        createdBy: enriched.userId ? { id: enriched.userId._id || enriched.userId.id || enriched.userId, name: enriched.userId.name || null } : null,
      };
    }));

    res.json({
      message: "Investment history fetched successfully",
      investments,
      pagination: result.pagination,
    });
  } catch (error) {
    console.error(error);
    if (error.message.includes("not found") || error.message.includes("Invalid investment ID")) {
      return res.status(404).json({ message: error.message });
    }
    res.status(500).json({ message: error.message || "Failed to fetch investment history" });
  }
};

/**
 * Add a contribution for an investment (creates a history entry)
 */
exports.addContribution = async (req, res) => {
  try {
    const { id } = req.params;
    const { amountInvested, amount, currentValue, purchaseDate, date, notes } = req.body;
    const normalizedAmount = amountInvested != null ? amountInvested : amount;

    // Basic validation
    if (normalizedAmount == null || isNaN(Number(normalizedAmount))) {
      return res.status(400).json({ message: "amount is required and must be a number" });
    }
    // currentValue is optional for contributions. If provided, validate it.
    if (currentValue != null && isNaN(Number(currentValue))) {
      return res.status(400).json({ message: "currentValue must be a number when provided" });
    }

    const payload = {
      amountInvested: Number(normalizedAmount),
      amount: Number(normalizedAmount),
      purchaseDate: purchaseDate ? new Date(purchaseDate) : (date ? new Date(date) : new Date()),
      notes: notes != null ? String(notes) : undefined
    };

    if (req.body.fundingConfig) payload.fundingConfig = req.body.fundingConfig;
    if (req.body.idempotencyKey) payload.idempotencyKey = req.body.idempotencyKey;

    if (currentValue != null) {
      payload.currentValue = Number(currentValue);
    }

    // Accept purity either as top-level 'purity' or as payload.gold.purity
    const purityFromBody = req.body.purity || (req.body.gold && req.body.gold.purity);
    if (purityFromBody) {
      payload.gold = payload.gold || {};
      payload.gold.purity = purityFromBody;
    }

    const contribution = await investmentService.addContribution(id, req.user.familyId, req.user._id, payload);

    const actor = { id: req.user._id, name: req.user.name };

    try {
      socketService.emitToFamily(
        req.user.familyId.toString(),
        "investment:contribution:created",
        { contribution, actor }
      );

      socketService.emitToFamily(
        req.user.familyId.toString(),
        "activity-created",
        {
          message: makeActivityMessage(req.user.name, "contributed to", contribution.investmentName, contribution.amountInvested),
          meta: { type: "investment", investmentId: id },
          actor
        }
      );
    } catch (e) {
      // ignore socket emission errors
    }

    res.status(201).json({ message: "Contribution added successfully", contribution });
  } catch (error) {
    console.error(error);
    if (error.message && (error.message.includes("Invalid investment ID") || error.message.includes("Investment not found"))) {
      return res.status(404).json({ message: error.message });
    }
    res.status(500).json({ message: error.message || "Failed to add contribution" });
  }
};

exports.updateSavingsAccountBalance = async (req, res) => {
 try {
   const { id } = req.params;
   const { balance } = req.body;

   if (balance == null || Number.isNaN(Number(balance)) || Number(balance) < 0) {
     return res.status(400).json({ message: "balance must be a number >= 0" });
   }

   const investment = await investmentService.getInvestmentById(id, req.user.familyId);
   if (!investment) {
     return res.status(404).json({ message: "Investment not found" });
   }
   if (String(investment.category).toUpperCase() !== "SAVINGS_ACCOUNT") {
     return res.status(400).json({ message: "Balance update is only supported for SAVINGS_ACCOUNT investments" });
   }

   const updated = await investmentService.updateBalance(id, req.user.familyId, req.user._id, {
     balance: Number(balance)
   });

   res.json({
     message: "Savings account balance updated successfully",
     investment: updated
   });
 } catch (error) {
   console.error(error);
   if (error.message && (error.message.includes("Invalid investment ID") || error.message.includes("Investment not found"))) {
     return res.status(404).json({ message: error.message });
   }
   res.status(500).json({ message: error.message || "Failed to update savings account balance" });
 }
};

/**
 * Get single investment by ID
 */
exports.getInvestmentById = async (req, res) => {
  try {
    const { id } = req.params;

    const investment = await investmentService.getInvestmentById(id, req.user.familyId);

    res.json({
      message: "Investment fetched successfully",
      investment
    });
  } catch (error) {
    console.error(error);
    if (error.message.includes("not found")) {
      return res.status(404).json({ message: error.message });
    }
    res.status(500).json({ message: error.message || "Failed to fetch investment" });
  }
};

/**
 * Return calculation details for FD/RD using stored terms (recalculation uses stored terms)
 */
exports.getInvestmentCalculation = async (req, res) => {
  try {
    const { id } = req.params;
    const investment = await investmentService.getInvestmentById(id, req.user.familyId);

    if (!investment) return res.status(404).json({ message: "Investment not found" });

    const category = String(investment.category || "").toLowerCase();
    if (category === "fd" || category === "fd".toLowerCase() || investment.fd) {
      // Use stored fd terms to recalculate (if needed)
      const fdCalcService = require("../services/fdCalculation.service");
      const terms = investment.fd || {};
      if (!terms.principalAmount) return res.status(400).json({ message: "FD terms not stored on this investment" });
      const calc = fdCalcService.calculate({
        principalAmount: terms.principalAmount,
        interestRate: terms.interestRate,
        tenureValue: terms.tenureValue,
        tenureUnit: terms.tenureUnit,
        compoundingFrequency: terms.compoundingFrequency,
        startDate: terms.startDate || investment.purchaseDate
      });
      return res.json({ success: true, data: { investment, calculation: calc }, message: "FD calculation fetched" });
    } else if (category === "rd" || investment.rd) {
      const rdCalcService = require("../services/rdCalculation.service");
      const terms = investment.rd || {};
      if (!terms.monthlyInstallment) return res.status(400).json({ message: "RD terms not stored on this investment" });
      const calc = rdCalcService.calculate({
        monthlyInstallment: terms.monthlyInstallment,
        interestRate: terms.interestRate,
        tenureValue: terms.tenureValue,
        tenureUnit: terms.tenureUnit,
        compoundingFrequency: terms.compoundingFrequency,
        startDate: terms.startDate || investment.purchaseDate
      });
      return res.json({ success: true, data: { investment, calculation: calc }, message: "RD calculation fetched" });
    } else if (category === "ppf" || String(investment.category).toUpperCase() === "PPF") {
      const calc = investmentCalculationsService.calculatePPF({
        investmentDate: investment.investmentDate || investment.purchaseDate,
        contributions: Array.isArray(investment.contributions) ? investment.contributions.map((entry) => ({ amount: Number(entry.amount || 0), date: entry.date || investment.investmentDate || investment.purchaseDate })) : [],
        rateSnapshot: investment.rateSnapshot || { rate: Number(investment.interestRate || 0) },
        maturityDate: investment.maturityDate || new Date(new Date(investment.investmentDate || investment.purchaseDate).setFullYear(new Date(investment.investmentDate || investment.purchaseDate).getFullYear() + 15)),
        asOfDate: new Date()
      });
      return res.json({ success: true, data: { investment, calculation: calc }, message: "PPF calculation fetched" });
    } else if (category === "savings_account" || String(investment.category).toUpperCase() === "SAVINGS_ACCOUNT") {
      const calc = investmentCalculationsService.calculateSavingsAccount({
        principalAmount: Number(investment.principalAmount ?? investment.amountInvested ?? 0),
        interestRate: Number(investment.interestRate ?? investment.rateSnapshot?.rate ?? 0),
        investmentDate: investment.investmentDate || investment.purchaseDate,
        balance: investment.currentValue != null ? Number(investment.currentValue) : null,
        asOfDate: new Date()
      });
      return res.json({ success: true, data: { investment, calculation: calc }, message: "Savings Account calculation fetched" });
    } else if (category === "t_bill" || String(investment.category).toUpperCase() === "T_BILL") {
      const calc = investmentCalculationsService.calculateTBill({
        investmentDate: investment.investmentDate || investment.purchaseDate,
        tenureDays: Number(investment.tenureDays || 91),
        faceValue: Number(investment.faceValue || investment.amountInvested || 0),
        purchasePrice: investment.purchasePrice != null ? Number(investment.purchasePrice) : null,
        yieldRate: Number(investment.yieldRate ?? investment.interestRate ?? 0),
        rateSnapshot: investment.rateSnapshot || { rate: Number(investment.yieldRate ?? investment.interestRate ?? 0) },
        currentDate: new Date()
      });
      return res.json({ success: true, data: { investment, calculation: calc }, message: "T-Bill calculation fetched" });
    }

    return res.status(400).json({ message: "No supported calculation available for this investment" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch calculation" });
  }
};

/**
 * Update investment
 */
exports.updateInvestment = async (req, res) => {
  try {
    const { id } = req.params;
    const { investmentName, category, amountInvested, currentValue, platform, frequency, purchaseDate, reminderEnabled: reminderEnabledRaw, reminderDate, notes, status, isGrouped } = req.body;

    const normalizedCategory = category ? normalizeCategory(category) : null;
    const normalizedFrequency = frequency ? normalizeFrequency(frequency) : null;
    const reminderEnabled = reminderEnabledRaw !== undefined && reminderEnabledRaw !== null ? parseBoolean(reminderEnabledRaw) : null;

    // Validation
    if (amountInvested != null && amountInvested < 0) {
      return res.status(400).json({
        message: "Amount values cannot be negative"
      });
    }

    if (currentValue != null && currentValue < 0) {
      return res.status(400).json({
        message: "Current value cannot be negative"
      });
    }

    if (purchaseDate && isNaN(new Date(purchaseDate).getTime())) {
      return res.status(400).json({
        message: "Invalid purchaseDate format"
      });
    }

    if (reminderEnabled && !reminderDate) {
      return res.status(400).json({
        message: "reminderDate is required when reminderEnabled is true"
      });
    }

    const normalizedReminderDate = normalizeReminderDate(reminderDate, purchaseDate);
    if (reminderDate && !normalizedReminderDate) {
      return res.status(400).json({
        message: "Invalid reminderDate format"
      });
    }

    const updates = {};
    if (investmentName) updates.investmentName = investmentName.trim();
    if (normalizedCategory) updates.category = normalizedCategory;
    if (amountInvested != null) updates.amountInvested = amountInvested;
    if (currentValue != null) updates.currentValue = currentValue;
    if (isGrouped != null) updates.isGrouped = Boolean(isGrouped);
    if (platform) updates.platform = platform.trim();
    if (normalizedFrequency) updates.frequency = normalizedFrequency;
    if (purchaseDate) updates.purchaseDate = new Date(purchaseDate);
    if (reminderEnabled !== null) {
      updates.reminderEnabled = reminderEnabled;
      if (!reminderEnabled) {
        updates.reminderDate = null;
        updates.reminderDayOfMonth = null;
      }
    }
    if (reminderDate) {
      updates.reminderDate = normalizedReminderDate;
      updates.reminderDayOfMonth = /^([1-9]|[12]\d|3[01])$/.test(String(reminderDate).trim())
        ? Number(String(reminderDate).trim())
        : normalizedReminderDate.getDate();
    }
    if (notes != null) updates.notes = notes.trim();
    if (status) updates.status = status;

    const investment = await investmentService.updateInvestment(id, req.user.familyId, req.user._id, updates);

    const actor = { id: req.user._id, name: req.user.name };

    socketService.emitToFamily(
      req.user.familyId.toString(),
      "investment:updated",
      {
        investment,
        actor
      }
    );

    socketService.emitToFamily(
      req.user.familyId.toString(),
      "activity-created",
      {
        message: makeActivityMessage(req.user.name, "updated", investment.investmentName, investment.amountInvested),
        meta: { type: "investment", investmentId: investment._id },
        actor
      }
    );

    res.json({
      message: "Investment updated successfully",
      investment
    });
  } catch (error) {
    console.error(error);
    if (error.message.includes("not found")) {
      return res.status(404).json({ message: error.message });
    }
    if (error.message.includes("Unauthorized")) {
      return res.status(403).json({ message: error.message });
    }
    res.status(500).json({ message: error.message || "Failed to update investment" });
  }
};

/**
 * Delete investment (soft delete)
 */
exports.deleteInvestment = async (req, res) => {
  try {
    const { id } = req.params;

    const result = await investmentService.deleteInvestment(id, req.user.familyId, req.user._id);

    const actor = { id: req.user._id, name: req.user.name };

    socketService.emitToFamily(
      req.user.familyId.toString(),
      "investment:deleted",
      {
        investmentId: id,
        actor
      }
    );

    socketService.emitToFamily(
      req.user.familyId.toString(),
      "activity-created",
      {
        message: makeActivityMessage(req.user.name, "deleted", "investment"),
        meta: { type: "investment", investmentId: id },
        actor
      }
    );

    res.json(result);
  } catch (error) {
    console.error(error);
    if (error.message.includes("not found")) {
      return res.status(404).json({ message: error.message });
    }
    if (error.message.includes("Unauthorized")) {
      return res.status(403).json({ message: error.message });
    }
    res.status(500).json({ message: error.message || "Failed to delete investment" });
  }
};

/**
 * Deactivate an investment category for the family (invested amounts remain intact)
 */
exports.deactivateCategory = async (req, res) => {
  try {
    const { category } = req.body;
    if (!category || String(category).trim() === "") {
      return res.status(400).json({ message: "category is required" });
    }
    const familyId = req.user.familyId;
    const name = category.toString().trim();

    const updated = await InvestmentCategory.findOneAndUpdate(
      { familyId, name },
      { $set: { active: false } },
      { upsert: true, new: true }
    );

    // Optionally emit socket event to family about category deactivation
    try {
      socketService.emitToFamily(familyId.toString(), 'investment:category:deactivated', { category: name });
    } catch (e) {
      // ignore socket errors
    }

    return res.json({ message: 'Category deactivated', category: { name: updated.name, active: updated.active } });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || 'Failed to deactivate category' });
  }
};

/**
 * Activate an investment category for the family
 */
exports.activateCategory = async (req, res) => {
  try {
    const { category } = req.body;
    if (!category || String(category).trim() === "") {
      return res.status(400).json({ message: "category is required" });
    }
    const familyId = req.user.familyId;
    const name = category.toString().trim();

    const updated = await InvestmentCategory.findOneAndUpdate(
      { familyId, name },
      { $set: { active: true } },
      { upsert: true, new: true }
    );

    try {
      socketService.emitToFamily(familyId.toString(), 'investment:category:activated', { category: name });
    } catch (e) {}

    return res.json({ message: 'Category activated', category: { name: updated.name, active: updated.active } });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || 'Failed to activate category' });
  }
};

/**
 * Get dashboard metrics
 */
exports.getDashboard = async (req, res) => {
  try {
    const metrics = await investmentService.getDashboardMetrics(req.user.familyId);

    res.json({
      message: "Dashboard metrics fetched successfully",
      ...metrics
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch dashboard metrics" });
  }
};

/**
 * Get allocation by category
 */
exports.getAllocation = async (req, res) => {
  try {
    const allocation = await investmentService.getAllocation(req.user.familyId);

    res.json({
      message: "Allocation fetched successfully",
      allocation
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch allocation" });
  }
};

/**
 * Get monthly trend
 */
exports.getMonthlyTrend = async (req, res) => {
  try {
    const { months = 12, debug = 'false', onlyMonth = 'false' } = req.query;

    const debugFlag = String(debug).toLowerCase() === 'true';

    if (String(onlyMonth).toLowerCase() === 'true') {
      const result = await investmentService.getMonthlyInvestedAmount(req.user.familyId, parseInt(months));
      return res.json({
        message: "Monthly invested amount fetched successfully",
        month: result.month,
        amount: result.amount
      });
    }

    const trend = await investmentService.getMonthlyTrend(req.user.familyId, parseInt(months), debugFlag);
    res.json({
      message: "Monthly trend fetched successfully",
      trend
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch monthly trend" });
  }
};

/**
 * Get recent investments
 */
exports.getRecentInvestments = async (req, res) => {
  try {
    const { limit = 10 } = req.query;

    const investments = await investmentService.getRecentInvestments(req.user.familyId, parseInt(limit));

    res.json({
      message: "Recent investments fetched successfully",
      investments
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch recent investments" });
  }
};

/**
 * Get upcoming reminders
 */
exports.getUpcomingReminders = async (req, res) => {
  try {
    const reminders = await investmentService.getUpcomingReminders(req.user.familyId);

    res.json({
      message: "Upcoming reminders fetched successfully",
      reminders
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch upcoming reminders" });
  }
};

/**
 * Get statistics
 */
exports.getStatistics = async (req, res) => {
  try {
    const statistics = await investmentService.getStatistics(req.user.familyId);

    res.json({
      message: "Statistics fetched successfully",
      statistics
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: error.message || "Failed to fetch statistics" });
  }
};

/**
 * Duplicate investment
 */
exports.duplicateInvestment = async (req, res) => {
  try {
    const { id } = req.params;

    const duplicatePayload = {
      fundingConfig: req.body && req.body.fundingConfig ? req.body.fundingConfig : null,
      idempotencyKey: req.body && req.body.idempotencyKey ? req.body.idempotencyKey : null
    };
    const investment = await investmentService.duplicateInvestment(id, req.user.familyId, req.user._id, duplicatePayload);

    const actor = { id: req.user._id, name: req.user.name };

    socketService.emitToFamily(
      req.user.familyId.toString(),
      "investment:duplicated",
      {
        investment,
        actor
      }
    );

    socketService.emitToFamily(
      req.user.familyId.toString(),
      "activity-created",
      {
        message: makeActivityMessage(req.user.name, "created", `${investment.investmentName} (duplicate)`, investment.amountInvested),
        meta: { type: "investment", investmentId: investment._id, duplicatedFrom: id },
        actor
      }
    );

    res.status(201).json({
      message: "Investment duplicated successfully",
      investment
    });
  } catch (error) {
    console.error(error);
    if (error.message.includes("not found")) {
      return res.status(404).json({ message: error.message });
    }
    res.status(500).json({ message: error.message || "Failed to duplicate investment" });
  }
};
