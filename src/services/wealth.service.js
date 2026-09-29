const Investment = require('../models/Investment');
const Loan = require('../models/Loan');
const Family = require('../models/Family');
const FamilyMember = require('../models/FamilyMember');
const WealthSnapshot = require('../models/WealthSnapshot');
const investmentService = require('./investment.service');
const investmentCalculationsService = require('./investmentCalculations.service');
const financialCalculationService = require('./financialCalculation.service');
const fdCalcService = require('./fdCalculation.service');
const postOfficeCalc = require('./postOfficeCalculation.service');
const tBillCalc = investmentCalculationsService.calculateTBill ? investmentCalculationsService : null;
const goldPriceService = require('./goldPrice.service');

const DEFAULT_STALE_HOURS = Number(process.env.VALUATION_STALE_AFTER_HOURS || 48);

function safeMoneyValue(v) {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || Number.isNaN(n)) return 0;
  return Number(Number(n).toFixed(2));
}

function normalizeInvestmentCategory(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value).trim();
  if (!raw) return '';

  const compact = raw.replace(/[\s_-]+/g, '').toLowerCase();
  const aliases = {
    realestate: 'REAL_ESTATE',
    savingsaccount: 'SAVINGS_ACCOUNT',
    emergencyfund: 'EmergencyFund',
    postoffice: 'postOffice',
    treasurybill: 'T_BILL',
    tbill: 'T_BILL',
    "t-bill": 'T_BILL',
    governmentschemes: 'GOVT_SCHEMES'
  };

  return aliases[compact] || raw;
}

// Category to group mapping configuration
const CATEGORY_GROUP_MAP = {
  REAL_ESTATE: 'REAL_ESTATE',
  RealEstate: 'REAL_ESTATE',
  'REAL ESTATE': 'REAL_ESTATE',

  MutualFund: 'MARKET_LINKED',
  SIP: 'MARKET_LINKED',
  Stocks: 'MARKET_LINKED',
  Bond: 'MARKET_LINKED',
  Bonds: 'MARKET_LINKED',

  SAVINGS_ACCOUNT: 'LIQUID_CASH',
  'SAVINGS ACCOUNT': 'LIQUID_CASH',
  'SAVINGSACCOUNT': 'LIQUID_CASH',
  EmergencyFund: 'LIQUID_CASH',
  'EMERGENCY FUND': 'LIQUID_CASH',
  'EMERGENCYFUND': 'LIQUID_CASH',

  postOffice: 'GOVT_SCHEMES',
  'POST OFFICE': 'GOVT_SCHEMES',
  'POSTOFFICE': 'GOVT_SCHEMES',
  PPF: 'GOVT_SCHEMES',
  T_BILL: 'GOVT_SCHEMES',
  NSC: 'GOVT_SCHEMES',
  KVP: 'GOVT_SCHEMES',
  SCSS: 'GOVT_SCHEMES',
  SSA: 'GOVT_SCHEMES',
  TD: 'GOVT_SCHEMES',

  Gold: 'PRECIOUS_METALS',
  Silver: 'PRECIOUS_METALS',

  FD: 'DEPOSITS',
  RD: 'DEPOSITS',

  Others: 'OTHER'
};

const INVESTMENT_CATEGORIES = new Set([
  'Gold','FD','RD','postOffice','PPF','T_BILL','MutualFund','SIP','Stocks','Bonds','Silver','Insurance','EPF','Crypto','SAVINGS_ACCOUNT','EmergencyFund'
]);

const LIQUID_CATEGORIES = new Set(['SAVINGS_ACCOUNT','EmergencyFund']);

class WealthService {
  constructor() {
    this.investmentService = investmentService;
  }

  async calculateFamilyWealth(familyId, asOfDate = new Date()) {
    if (!familyId) throw new Error('familyId required');

    const shadowTraceId = `shadow-${Date.now()}-${process.pid}`;
    const sourceVersion = financialCalculationService && financialCalculationService.CANONICAL_SHADOW_SOURCE_VERSION ? financialCalculationService.CANONICAL_SHADOW_SOURCE_VERSION : 'MISSING';
    console.log('[SHADOW_TRACE_START]', JSON.stringify({
      traceId: shadowTraceId,
      pid: process.pid,
      cwd: process.cwd(),
      sourceVersion
    }, null, 2));

    const [investments, loans] = await Promise.all([
      Investment.find({ familyId: familyId, isDeleted: false }).lean(),
      Loan.find({ familyId: familyId }).lean()
    ]);

    // holdings by category aggregator
    const holdingsByCategoryMap = new Map();

    let totalInvestments = 0; // sum of currentValue of investment instruments
    let liquidBalance = 0;
    let otherAssets = 0;

    // member contributions map
    const memberAssets = new Map();
    const memberLiabilities = new Map();

    // helper to accumulate per category
    for (const inv of investments) {
      try {
        const category = (inv.category || 'Others');
        const normalizedCategory = normalizeInvestmentCategory(category);
        const catKey = String(normalizedCategory).toUpperCase();

        // determine group from config
        const group = CATEGORY_GROUP_MAP[normalizedCategory] || CATEGORY_GROUP_MAP[category] || CATEGORY_GROUP_MAP[catKey] || 'OTHER';

        // Determine invested and currentValue using existing services when applicable
        let invested = 0;
        let currentValue = 0;
        let maturityValue = inv.maturityValue != null ? safeMoneyValue(inv.maturityValue) : null;
        let calcResult = null;
        let lastValuationAt = inv.lastUpdated || (inv.gold && inv.gold.rateTimestamp) || null;
        let valuationStatus = 'CURRENT';

        // RD special handling
        if (String(normalizedCategory).toUpperCase() === 'RD' || inv.rd) {
          const snapshot = this.investmentService.getRDPortfolioSnapshot(inv, asOfDate);
          invested = safeMoneyValue(snapshot.amountInvested || inv.amountInvested || 0);
          currentValue = safeMoneyValue(snapshot.currentValue || inv.currentValue || 0);
          maturityValue = safeMoneyValue(snapshot.maturityValue || maturityValue || 0);
        } else if (String(normalizedCategory).toUpperCase() === 'FD' || inv.fd) {
          // Prefer existing currentValue stored. Fallback to principal
          invested = safeMoneyValue(inv.amountInvested || (inv.fd && inv.fd.principalAmount) || 0);
          currentValue = safeMoneyValue(inv.currentValue != null ? inv.currentValue : (inv.fd && inv.fd.principalAmount) || 0);
          // If no currentValue but FD details available, compute maturity and use principal as current
          try {
            if ((!inv.currentValue || inv.currentValue === 0) && inv.fd && inv.fd.principalAmount) {
              const fd = fdCalcService.calculate({
                principalAmount: inv.fd.principalAmount,
                interestRate: inv.fd.interestRate,
                tenureValue: inv.fd.tenureValue,
                tenureUnit: inv.fd.tenureUnit,
                compoundingFrequency: inv.fd.compoundingFrequency,
                startDate: inv.fd.startDate || inv.purchaseDate
              });
              maturityValue = safeMoneyValue(fd.maturityAmount || maturityValue || 0);
            }
          } catch (e) {
            // swallow and fallback
          }
        } else if (String(normalizedCategory).toUpperCase() === 'SAVINGS_ACCOUNT') {
          // Use calculation service for savings account when possible
          invested = safeMoneyValue(inv.amountInvested || 0);
          try {
            calcResult = investmentCalculationsService.calculateSavingsAccount({
              principalAmount: inv.principalAmount || inv.amountInvested || 0,
              interestRate: inv.interestRate != null ? inv.interestRate : 0,
              investmentDate: inv.accountOpeningDate || inv.investmentDate || inv.purchaseDate,
              balance: inv.currentValue != null ? inv.currentValue : inv.balance
            });
            currentValue = safeMoneyValue(calcResult.currentValue || inv.currentValue || 0);
            lastValuationAt = calcResult.lastUpdated || lastValuationAt;
          } catch (e) {
            currentValue = safeMoneyValue(inv.currentValue || 0);
          }
        } else if (String(normalizedCategory).toUpperCase() === 'PPF') {
          // use PPF calculation
          try {
            calcResult = investmentCalculationsService.calculatePPF({
              investmentDate: inv.accountOpeningDate || inv.investmentDate || inv.purchaseDate,
              contributions: Array.isArray(inv.contributions) ? inv.contributions : (inv.contributions || []),
              rateSnapshot: inv.rateSnapshot || null,
              maturityDate: inv.maturityDate || null,
              asOfDate
            });
            invested = safeMoneyValue(calcResult.totalContributed || inv.totalContributed || inv.amountInvested || 0);
            currentValue = safeMoneyValue(calcResult.currentValue || inv.currentValue || 0);
            maturityValue = safeMoneyValue(calcResult.projectedMaturityValue || maturityValue || 0);
            lastValuationAt = calcResult.rateSnapshot && calcResult.rateSnapshot.effectiveFrom ? calcResult.rateSnapshot.effectiveFrom : lastValuationAt;
          } catch (e) {
            invested = safeMoneyValue(inv.totalContributed || inv.amountInvested || 0);
            currentValue = safeMoneyValue(inv.currentValue || 0);
          }
        } else if (String(normalizedCategory).toUpperCase() === 'T_BILL' || String(normalizedCategory).toUpperCase() === 'T-BILL') {
          try {
            const tb = investmentCalculationsService.calculateTBill({
              investmentDate: inv.investmentDate || inv.purchaseDate,
              tenureDays: inv.tenureDays || inv.maturityMonths || inv.maturityDays,
              faceValue: inv.faceValue || inv.maturityValue || inv.amountInvested,
              purchasePrice: inv.purchasePrice || inv.fd && inv.fd.principalAmount || undefined,
              yieldRate: inv.yieldRate || inv.interestRate || undefined,
              rateSnapshot: inv.rateSnapshot || null,
              currentDate: asOfDate
            });
            invested = safeMoneyValue(inv.amountInvested || inv.purchasePrice || 0);
            currentValue = safeMoneyValue(tb.currentValue || inv.currentValue || 0);
            maturityValue = safeMoneyValue(tb.maturityValue || maturityValue || 0);
          } catch (e) {
            invested = safeMoneyValue(inv.amountInvested || 0);
            currentValue = safeMoneyValue(inv.currentValue || 0);
          }
        } else if (String(normalizedCategory).toUpperCase() === 'POSTOFFICE' || String(normalizedCategory).toUpperCase() === 'POST_OFFICE' || normalizedCategory === 'postOffice') {
          try {
            const po = postOfficeCalc.calculate(inv);
            invested = safeMoneyValue(po.amountInvested || inv.amountInvested || 0);
            currentValue = safeMoneyValue(po.currentValue || inv.currentValue || 0);
            maturityValue = safeMoneyValue(po.maturityValue || maturityValue || 0);
          } catch (e) {
            invested = safeMoneyValue(inv.amountInvested || 0);
            currentValue = safeMoneyValue(inv.currentValue || 0);
          }
        } else if (inv.gold && (String(normalizedCategory).toUpperCase() === 'GOLD' || normalizedCategory === 'Gold')) {
          // Gold: prefer existing inv.currentValue; otherwise compute using stored rate or external service
          invested = safeMoneyValue(inv.amountInvested || (inv.gold && (inv.gold.actualWeightGrams ? 0 : (inv.gold.weightGrams && inv.gold.ratePerGram ? inv.gold.weightGrams * inv.gold.ratePerGram : 0))) || 0);
          if (inv.currentValue != null && Number.isFinite(Number(inv.currentValue))) {
            currentValue = safeMoneyValue(inv.currentValue);
          } else if (inv.gold && (inv.gold.actualWeightGrams || inv.gold.weightGrams)) {
            const weight = Number(inv.gold.actualWeightGrams != null ? inv.gold.actualWeightGrams : inv.gold.weightGrams);
            let ratePerGram = inv.gold.ratePerGram || (inv.gold.rateSnapshot && inv.gold.rateSnapshot.rate);
            if (!ratePerGram) {
              try {
                const gp = await goldPriceService.getGoldRate(inv.gold.purity || '24K', inv.gold.currency || 'INR');
                ratePerGram = gp.ratePerGram || gp.ratePerGram;
                lastValuationAt = gp.timestamp || lastValuationAt;
              } catch (e) {
                // ignore
              }
            }
            if (ratePerGram) {
              currentValue = safeMoneyValue(weight * Number(ratePerGram));
            } else {
              currentValue = safeMoneyValue(inv.currentValue || 0);
            }
          } else {
            currentValue = safeMoneyValue(inv.currentValue || 0);
          }
        } else {
          // Fallback: use stored values
          invested = safeMoneyValue(inv.amountInvested || 0);
          currentValue = safeMoneyValue(inv.currentValue || 0);
        }

        // valuation status determination
        try {
          if (lastValuationAt) {
            const then = new Date(lastValuationAt);
            const ageMs = Date.now() - then.getTime();
            const ageHours = ageMs / (1000 * 60 * 60);
            if (ageHours > DEFAULT_STALE_HOURS) {
              valuationStatus = 'STALE';
            } else {
              valuationStatus = 'CURRENT';
            }
          } else {
            valuationStatus = 'UNAVAILABLE';
          }
        } catch (e) {
          valuationStatus = 'UNAVAILABLE';
        }

        // aggregate holdings by category key (uppercased)
        const catUpper = String(normalizedCategory || category).toUpperCase();
        const categoryKeyForGrouping = normalizedCategory || category || 'Others';
        if (!holdingsByCategoryMap.has(catUpper)) {
          holdingsByCategoryMap.set(catUpper, {
            category: categoryKeyForGrouping,
            label: inv.investmentName || catUpper,
            group: group,
            invested: 0,
            currentValue: 0,
            gainLoss: 0,
           gainAmount: 0,
           gainLossPercentage: 0,
           lastValuationAt: lastValuationAt ? new Date(lastValuationAt) : null,
           valuationStatus
          });
        }
        const entry = holdingsByCategoryMap.get(catUpper);
        entry.invested = safeMoneyValue(entry.invested + invested);
        entry.currentValue = safeMoneyValue(entry.currentValue + currentValue);
        entry.gainLoss = safeMoneyValue(entry.currentValue - entry.invested);
        entry.gainAmount = safeMoneyValue(entry.gainLoss);
        entry.gainLossPercentage = entry.invested > 0 ? Number(((entry.gainLoss / entry.invested) * 100).toFixed(1)) : 0;
        // keep most recent valuation timestamp
        if (!entry.lastValuationAt || (lastValuationAt && new Date(lastValuationAt) > entry.lastValuationAt)) entry.lastValuationAt = lastValuationAt ? new Date(lastValuationAt) : entry.lastValuationAt;

        // Add to group totals
        if (INVESTMENT_CATEGORIES.has(normalizedCategory) || INVESTMENT_CATEGORIES.has(String(category))) {
          totalInvestments = safeMoneyValue(totalInvestments + currentValue);
        } else if (LIQUID_CATEGORIES.has(normalizedCategory) || LIQUID_CATEGORIES.has(String(category))) {
          liquidBalance = safeMoneyValue(liquidBalance + currentValue);
        } else if (String(normalizedCategory).toUpperCase() === 'REALESTATE' || String(normalizedCategory) === 'RealEstate' || String(normalizedCategory).toUpperCase() === 'REAL_ESTATE' || String(category).toUpperCase() === 'REALESTATE' || String(category) === 'RealEstate' || String(category).toUpperCase() === 'REAL_ESTATE') {
          otherAssets = safeMoneyValue(otherAssets + currentValue);
        } else {
          // if not mapped, treat as "OTHER" assets
          otherAssets = safeMoneyValue(otherAssets + currentValue);
        }

        // member contributions
        if (inv.userId) {
          const uid = String(inv.userId);
          memberAssets.set(uid, safeMoneyValue((memberAssets.get(uid) || 0) + currentValue));
        }

      } catch (err) {
        // Log and continue
        console.error('Wealth aggregation: failed to process investment', (inv && inv._id) || '', err.message || err);
      }
    }

    // Loans: sum outstanding
    let totalLiabilities = 0;
    for (const loan of loans || []) {
      const outstanding = safeMoneyValue((loan.amount || 0) - (loan.amountSettled || 0));
      totalLiabilities = safeMoneyValue(totalLiabilities + Math.max(0, outstanding));
      if (loan.userId) {
        const uid = String(loan.userId);
        memberLiabilities.set(uid, safeMoneyValue((memberLiabilities.get(uid) || 0) + outstanding));
      }
    }

    const totalAssets = safeMoneyValue(liquidBalance + totalInvestments + otherAssets);
    const netWorth = safeMoneyValue(totalAssets - totalLiabilities);

    // Build composition groups
    const composition = {};
    // initialize groups
    const groups = ['REAL_ESTATE','MARKET_LINKED','LIQUID_CASH','GOVT_SCHEMES','PRECIOUS_METALS','DEPOSITS','OTHER'];
    groups.forEach(g => composition[g] = 0);

    // sum holdings into composition based on mapping
    for (const [cat, item] of holdingsByCategoryMap.entries()) {
      const mapGroup = CATEGORY_GROUP_MAP[item.category] || CATEGORY_GROUP_MAP[cat] || item.group || 'OTHER';
      composition[mapGroup] = safeMoneyValue(composition[mapGroup] + item.currentValue);
    }

    // convert to array with percentages
    const compositionArr = Object.keys(composition).map((g) => {
      const value = composition[g];
      const percentage = totalAssets > 0 ? Number(((value / totalAssets) * 100).toFixed(1)) : 0;
      return { group: g, value: safeMoneyValue(value), percentage };
    });

    // holdingsByCategory array
    const holdingsByCategory = Array.from(holdingsByCategoryMap.values()).map(h => ({
      ...h,
      invested: safeMoneyValue(h.invested),
      currentValue: safeMoneyValue(h.currentValue),
      gainLoss: safeMoneyValue(h.gainLoss),
      gainAmount: safeMoneyValue(h.gainAmount ?? h.gainLoss),
      gainLossPercentage: Number(h.gainLossPercentage)
    }));

    // member contribution
    const familyMembers = await FamilyMember.find({ familyId }).populate('userId','name').lean();
    const memberContribution = [];
    let ownershipAvailable = true;
    if (!familyMembers || familyMembers.length === 0) ownershipAvailable = false;

    if (ownershipAvailable) {
      for (const m of familyMembers) {
        const uid = String(m.userId._id || m.userId);
        const assetsVal = safeMoneyValue(memberAssets.get(uid) || 0);
        const liabilitiesVal = safeMoneyValue(memberLiabilities.get(uid) || 0);
        const net = safeMoneyValue(assetsVal - liabilitiesVal);
        memberContribution.push({
          memberId: uid,
          name: (m.userId && m.userId.name) || null,
          assets: assetsVal,
          liabilities: liabilitiesVal,
          netWorthContribution: net
        });
      }
    }

    // --- SHADOW CANONICAL COMPARISON (development-only logging) ---
    if (process.env.NODE_ENV !== 'production') {
      try {
        const effectiveAsOfDate = asOfDate ? new Date(asOfDate) : new Date();
        const topLevelInvestments = (investments || []).filter((inv) => !inv.recurringParentId);
        console.log('[SHADOW_INPUT]', JSON.stringify({
          traceId: shadowTraceId,
          investmentCount: Array.isArray(investments) ? investments.length : 0,
          topLevelInvestmentCount: Array.isArray(topLevelInvestments) ? topLevelInvestments.length : 0,
          topLevelIds: (topLevelInvestments || []).map((inv) => (inv && (inv._id || inv.id) ? String(inv._id || inv.id) : null))
        }, null, 2));
        (topLevelInvestments || []).forEach((inv) => {
          console.log('[SHADOW_INVESTMENT_INPUT]', JSON.stringify({
            traceId: shadowTraceId,
            id: inv && (inv._id || inv.id) ? String(inv._id || inv.id) : null,
            investmentName: inv?.investmentName || inv?.name || null,
            category: inv?.category || inv?.scheme || null,
            amountInvested: inv?.amountInvested != null ? Number(inv.amountInvested) : null,
            currentValue: inv?.currentValue != null ? Number(inv.currentValue) : null,
            recurringParentId: inv?.recurringParentId || null,
            monthlyInstallment: inv?.rd?.monthlyInstallment != null ? Number(inv.rd.monthlyInstallment) : (inv?.monthlyInstallment != null ? Number(inv.monthlyInstallment) : null),
            tenure: inv?.rd?.tenureValue != null ? Number(inv.rd.tenureValue) : (inv?.tenureValue != null ? Number(inv.tenureValue) : (inv?.tenureMonths != null ? Number(inv.tenureMonths) : null)),
            tenureValue: inv?.rd?.tenureValue != null ? Number(inv.rd.tenureValue) : (inv?.tenureValue != null ? Number(inv.tenureValue) : null),
            tenureUnit: inv?.rd?.tenureUnit || inv?.tenureUnit || null,
            startDate: inv?.rd?.startDate || inv?.startDate || inv?.investmentDate || inv?.purchaseDate || null,
            completedInstallments: inv?.rd?.completedInstallments != null ? Number(inv.rd.completedInstallments) : (inv?.completedInstallments != null ? Number(inv.completedInstallments) : (inv?.rd?.paidInstallments != null ? Number(inv.rd.paidInstallments) : (inv?.paidInstallments != null ? Number(inv.paidInstallments) : null))),
            paidInstallments: inv?.rd?.paidInstallments != null ? Number(inv.rd.paidInstallments) : (inv?.paidInstallments != null ? Number(inv.paidInstallments) : null),
            maturityAmount: inv?.maturityValue != null ? Number(inv.maturityValue) : (inv?.rd?.maturityAmount != null ? Number(inv.rd.maturityAmount) : null)
          }, null, 2));
        });

        // Request canonical summaries using only top-level investment records. Child contribution/history entries
        // are intentionally excluded from portfolio aggregation in the shadow comparison.
        const canonicalInvestmentSummary = await financialCalculationService.calculateInvestmentSummary({ familyId, investments: topLevelInvestments, asOfDate: effectiveAsOfDate });
        console.log('[SHADOW_CANONICAL_SUMMARY]', JSON.stringify({
          traceId: shadowTraceId,
          summary: canonicalInvestmentSummary
        }, null, 2));
        const canonicalWealthSummary = await financialCalculationService.calculateWealthSummary({ investments: topLevelInvestments, liquidBalance, otherAssets, totalLiabilities, asOfDate: effectiveAsOfDate });
        console.log('[SHADOW_TRACE][SUMMARY_OBJECT]', JSON.stringify({
          totalInvested: canonicalInvestmentSummary?.totalInvested,
          totalCurrentValue: canonicalInvestmentSummary?.totalCurrentValue,
          totalGainLoss: canonicalInvestmentSummary?.totalGainLoss,
          holdingsCount: Array.isArray(canonicalInvestmentSummary?.holdings) ? canonicalInvestmentSummary.holdings.length : null,
          holdings: Array.isArray(canonicalInvestmentSummary?.holdings) ? canonicalInvestmentSummary.holdings.map((h) => ({
            id: h?.id,
            category: h?.category,
            investedAmount: h?.investedAmount,
            currentValue: h?.currentValue,
            gainLoss: h?.gainLoss
          })) : null
        }, null, 2));

        // Helper: tolerant numeric equality
        function valuesEqual(a, b, tolerance = 0.01) {
          return Math.abs(Number(a || 0) - Number(b || 0)) <= tolerance;
        }

        // Normalize key function
        function normalizeKey(k) { return String(k || '').toUpperCase().replace(/[^A-Z0-9]+/g,''); }

        async function calculateLegacyInvestmentShadow(inv, asOfDate) {
          const category = (inv.category || 'Others');
          const normalizedCategory = normalizeInvestmentCategory(category);
          const catKey = String(normalizedCategory).toUpperCase();

          let invested = 0;
          let currentValue = 0;
          let maturityValue = inv.maturityValue != null ? safeMoneyValue(inv.maturityValue) : null;
          let calcResult = null;
          let lastValuationAt = inv.lastUpdated || (inv.gold && inv.gold.rateTimestamp) || null;

          if (String(normalizedCategory).toUpperCase() === 'RD' || inv.rd) {
            const snapshot = investmentService.getRDPortfolioSnapshot(inv, asOfDate);
            invested = safeMoneyValue(snapshot.amountInvested || inv.amountInvested || 0);
            currentValue = safeMoneyValue(snapshot.currentValue || inv.currentValue || 0);
            maturityValue = safeMoneyValue(snapshot.maturityValue || maturityValue || 0);
          } else if (String(normalizedCategory).toUpperCase() === 'FD' || inv.fd) {
            invested = safeMoneyValue(inv.amountInvested || (inv.fd && inv.fd.principalAmount) || 0);
            currentValue = safeMoneyValue(inv.currentValue != null ? inv.currentValue : (inv.fd && inv.fd.principalAmount) || 0);
            try {
              if ((!inv.currentValue || inv.currentValue === 0) && inv.fd && inv.fd.principalAmount) {
                const fd = fdCalcService.calculate({
                  principalAmount: inv.fd.principalAmount,
                  interestRate: inv.fd.interestRate,
                  tenureValue: inv.fd.tenureValue,
                  tenureUnit: inv.fd.tenureUnit,
                  compoundingFrequency: inv.fd.compoundingFrequency,
                  startDate: inv.fd.startDate || inv.purchaseDate
                });
                maturityValue = safeMoneyValue(fd.maturityAmount || maturityValue || 0);
              }
            } catch (e) {
              // swallow and fallback
            }
          } else if (String(normalizedCategory).toUpperCase() === 'SAVINGS_ACCOUNT') {
            invested = safeMoneyValue(inv.amountInvested || 0);
            try {
              calcResult = investmentCalculationsService.calculateSavingsAccount({
                principalAmount: inv.principalAmount || inv.amountInvested || 0,
                interestRate: inv.interestRate != null ? inv.interestRate : 0,
                investmentDate: inv.accountOpeningDate || inv.investmentDate || inv.purchaseDate,
                balance: inv.currentValue != null ? inv.currentValue : inv.balance
              });
              currentValue = safeMoneyValue(calcResult.currentValue || inv.currentValue || 0);
              lastValuationAt = calcResult.lastUpdated || lastValuationAt;
            } catch (e) {
              currentValue = safeMoneyValue(inv.currentValue || 0);
            }
          } else if (String(normalizedCategory).toUpperCase() === 'PPF') {
            try {
              calcResult = investmentCalculationsService.calculatePPF({
                investmentDate: inv.accountOpeningDate || inv.investmentDate || inv.purchaseDate,
                contributions: Array.isArray(inv.contributions) ? inv.contributions : (inv.contributions || []),
                rateSnapshot: inv.rateSnapshot || null,
                maturityDate: inv.maturityDate || null,
                asOfDate
              });
              invested = safeMoneyValue(calcResult.totalContributed || inv.totalContributed || inv.amountInvested || 0);
              currentValue = safeMoneyValue(calcResult.currentValue || inv.currentValue || 0);
              maturityValue = safeMoneyValue(calcResult.projectedMaturityValue || maturityValue || 0);
              lastValuationAt = calcResult.rateSnapshot && calcResult.rateSnapshot.effectiveFrom ? calcResult.rateSnapshot.effectiveFrom : lastValuationAt;
            } catch (e) {
              invested = safeMoneyValue(inv.totalContributed || inv.amountInvested || 0);
              currentValue = safeMoneyValue(inv.currentValue || 0);
            }
          } else if (String(normalizedCategory).toUpperCase() === 'T_BILL' || String(normalizedCategory).toUpperCase() === 'T-BILL') {
            try {
              const tb = investmentCalculationsService.calculateTBill({
                investmentDate: inv.investmentDate || inv.purchaseDate,
                tenureDays: inv.tenureDays || inv.maturityMonths || inv.maturityDays,
                faceValue: inv.faceValue || inv.maturityValue || inv.amountInvested,
                purchasePrice: inv.purchasePrice || inv.fd && inv.fd.principalAmount || undefined,
                yieldRate: inv.yieldRate || inv.interestRate || undefined,
                rateSnapshot: inv.rateSnapshot || null,
                currentDate: asOfDate
              });
              invested = safeMoneyValue(inv.amountInvested || inv.purchasePrice || 0);
              currentValue = safeMoneyValue(tb.currentValue || inv.currentValue || 0);
              maturityValue = safeMoneyValue(tb.maturityValue || maturityValue || 0);
            } catch (e) {
              invested = safeMoneyValue(inv.amountInvested || 0);
              currentValue = safeMoneyValue(inv.currentValue || 0);
            }
          } else if (String(normalizedCategory).toUpperCase() === 'POSTOFFICE' || String(normalizedCategory).toUpperCase() === 'POST_OFFICE' || normalizedCategory === 'postOffice') {
            try {
              const po = postOfficeCalc.calculate(inv, asOfDate);
              invested = safeMoneyValue(po.amountInvested || inv.amountInvested || 0);
              currentValue = safeMoneyValue(po.currentValue || inv.currentValue || 0);
              maturityValue = safeMoneyValue(po.maturityValue || maturityValue || 0);
            } catch (e) {
              invested = safeMoneyValue(inv.amountInvested || 0);
              currentValue = safeMoneyValue(inv.currentValue || 0);
            }
          } else if (inv.gold && (String(normalizedCategory).toUpperCase() === 'GOLD' || normalizedCategory === 'Gold')) {
            invested = safeMoneyValue(inv.amountInvested || (inv.gold && (inv.gold.actualWeightGrams ? 0 : (inv.gold.weightGrams && inv.gold.ratePerGram ? inv.gold.weightGrams * inv.gold.ratePerGram : 0))) || 0);
            if (inv.currentValue != null && Number.isFinite(Number(inv.currentValue))) {
              currentValue = safeMoneyValue(inv.currentValue);
            } else if (inv.gold && (inv.gold.actualWeightGrams || inv.gold.weightGrams)) {
              const weight = Number(inv.gold.actualWeightGrams != null ? inv.gold.actualWeightGrams : inv.gold.weightGrams);
              let ratePerGram = inv.gold.ratePerGram || (inv.gold.rateSnapshot && inv.gold.rateSnapshot.rate);
              if (!ratePerGram) {
                try {
                  const gp = await goldPriceService.getGoldRate(inv.gold.purity || '24K', inv.gold.currency || 'INR');
                  ratePerGram = gp.ratePerGram || gp.ratePerGram;
                  lastValuationAt = gp.timestamp || lastValuationAt;
                } catch (e) {
                  // ignore
                }
              }
              if (ratePerGram) {
                currentValue = safeMoneyValue(weight * Number(ratePerGram));
              } else {
                currentValue = safeMoneyValue(inv.currentValue || 0);
              }
            } else {
              currentValue = safeMoneyValue(inv.currentValue || 0);
            }
          } else {
            invested = safeMoneyValue(inv.amountInvested || 0);
            currentValue = safeMoneyValue(inv.currentValue || 0);
          }

          return {
            category: normalizedCategory || category || 'Others',
            invested,
            currentValue,
            gainLoss: safeMoneyValue(currentValue - invested),
            maturityValue
          };
        }

        function normalizeShadowCategoryKey(value) {
          const raw = String(value || '').trim();
          if (!raw) return 'UNKNOWN';
          const compact = raw.replace(/[\s_-]+/g, '').toLowerCase();
          const aliases = {
            gold: 'GOLD',
            fd: 'FD',
            rd: 'RD',
            postoffice: 'POSTOFFICE',
            td: 'TD',
            nsc: 'NSC',
            ppf: 'PPF',
            savingsaccount: 'SAVINGS_ACCOUNT',
            emergencyfund: 'EMERGENCYFUND',
            't-bill': 'T_BILL',
            tbill: 'T_BILL'
          };
          return aliases[compact] || normalizeKey(raw);
        }

        console.log('[SHADOW_TRACE][MODULE_INFO]', JSON.stringify({
          moduleKeys: Object.keys(financialCalculationService || {}),
          type: typeof (financialCalculationService && financialCalculationService.getInvestmentValuation),
          resolvedPath: require.resolve('./financialCalculation.service')
        }, null, 2));
        console.log('[SHADOW_TRACE][SOURCE_VERSION]', financialCalculationService && financialCalculationService.CANONICAL_SHADOW_SOURCE_VERSION ? financialCalculationService.CANONICAL_SHADOW_SOURCE_VERSION : 'MISSING');

        const legacyCategoryMap = new Map();
        const legacyInvestmentById = new Map();
        for (const inv of topLevelInvestments || []) {
          const legacyVal = await calculateLegacyInvestmentShadow(inv, effectiveAsOfDate);
          const legacyKey = normalizeShadowCategoryKey(legacyVal.category || inv.category || 'Others');
          const prev = legacyCategoryMap.get(legacyKey) || { invested: 0, currentValue: 0, gainLoss: 0 };
          prev.invested = Number(prev.invested) + Number(legacyVal.invested || 0);
          prev.currentValue = Number(prev.currentValue) + Number(legacyVal.currentValue || 0);
          prev.gainLoss = Number(prev.gainLoss) + Number(legacyVal.gainLoss || 0);
          legacyCategoryMap.set(legacyKey, prev);

          const id = inv && (inv._id || inv.id) ? String(inv._id || inv.id) : null;
          if (id) legacyInvestmentById.set(id, legacyVal);
        }

        const legacyTotalInvested = Array.from(legacyCategoryMap.values()).reduce((s, h) => s + Number(h.invested || 0), 0);
        const legacyTotalCurrentValue = Array.from(legacyCategoryMap.values()).reduce((s, h) => s + Number(h.currentValue || 0), 0);
        const legacyTotalGainLoss = safeMoneyValue(legacyTotalCurrentValue - legacyTotalInvested);
        const legacyTotalAssets = totalAssets;
        const legacyNetWorth = netWorth;

        // Aggregate canonical holdings strictly from the top-level per-investment valuations so the shadow category totals match the actual assets being compared.
        const canonicalInvestmentResults = [];
        const canonicalCategoryMap = new Map();
        let runningTotalInvested = 0;
        let runningTotalCurrentValue = 0;
        let runningTotalGainLoss = 0;
        for (const inv of topLevelInvestments || []) {
          try {
            const investmentId = inv && (inv._id || inv.id) ? String(inv._id || inv.id) : null;
            const asOfIso = effectiveAsOfDate ? new Date(effectiveAsOfDate).toISOString() : null;
            const canonicalBeforeSnapshot = {
              id: investmentId,
              investmentName: inv?.investmentName || inv?.name || null,
              category: inv?.category || inv?.scheme || null,
              amountInvested: inv?.amountInvested != null ? Number(inv.amountInvested) : null,
              currentValue: inv?.currentValue != null ? Number(inv.currentValue) : null,
              recurringParentId: inv?.recurringParentId || null,
              monthlyInstallment: inv?.rd?.monthlyInstallment != null ? Number(inv.rd.monthlyInstallment) : (inv?.monthlyInstallment != null ? Number(inv.monthlyInstallment) : null),
              totalDeposited: inv?.rd?.totalDeposited != null ? Number(inv.rd.totalDeposited) : (inv?.totalDeposited != null ? Number(inv.totalDeposited) : null),
              completedInstallments: inv?.rd?.completedInstallments != null ? Number(inv.rd.completedInstallments) : (inv?.completedInstallments != null ? Number(inv.completedInstallments) : (inv?.rd?.paidInstallments != null ? Number(inv.rd.paidInstallments) : (inv?.paidInstallments != null ? Number(inv.paidInstallments) : null))),
              paidInstallments: inv?.rd?.paidInstallments != null ? Number(inv.rd.paidInstallments) : (inv?.paidInstallments != null ? Number(inv.paidInstallments) : null),
              startDate: inv?.rd?.startDate || inv?.startDate || inv?.investmentDate || inv?.purchaseDate || null,
              effectiveAsOfDate: asOfIso
            };
            console.log('[SHADOW_TRACE][BEFORE_CANONICAL_VALUATION]', JSON.stringify(canonicalBeforeSnapshot, null, 2));

            const directCanonicalValuation = await financialCalculationService.getInvestmentValuation({ investment: inv, asOfDate: effectiveAsOfDate });
            console.log('[SHADOW_TRACE][AFTER_CANONICAL_VALUATION]', JSON.stringify({
              id: investmentId,
              raw: directCanonicalValuation
            }, null, 2));
            console.log('[SHADOW_TRACE][RD_CANONICAL_OBJECT_IDENTITY]', JSON.stringify({
              id: investmentId,
              category: inv?.category || inv?.scheme || null,
              directInvested: directCanonicalValuation?.investedAmount,
              directCurrentValue: directCanonicalValuation?.currentValue,
              directGainLoss: directCanonicalValuation?.gainLoss,
              source: 'financialCalculationService.getInvestmentValuation({ investment: inv, asOfDate: effectiveAsOfDate })'
            }, null, 2));
            console.log('[SHADOW_CANONICAL_INVESTMENT]', JSON.stringify({
              traceId: shadowTraceId,
              investmentId: investmentId,
              investmentName: inv?.investmentName || inv?.name || null,
              category: inv?.category || inv?.scheme || null,
              legacyInvested: (inv?.amountInvested != null ? Number(inv.amountInvested) : null),
              canonicalInvested: directCanonicalValuation?.investedAmount,
              legacyCurrent: (inv?.currentValue != null ? Number(inv.currentValue) : null),
              canonicalCurrent: directCanonicalValuation?.currentValue,
              valuationStatus: directCanonicalValuation?.valuationStatus,
              monthlyInstallment: inv?.rd?.monthlyInstallment != null ? Number(inv.rd.monthlyInstallment) : (inv?.monthlyInstallment != null ? Number(inv.monthlyInstallment) : null),
              tenure: inv?.rd?.tenureValue != null ? Number(inv.rd.tenureValue) : (inv?.tenureValue != null ? Number(inv.tenureValue) : (inv?.tenureMonths != null ? Number(inv.tenureMonths) : null)),
              startDate: inv?.rd?.startDate || inv?.startDate || inv?.investmentDate || inv?.purchaseDate || null,
              completedInstallments: inv?.rd?.completedInstallments != null ? Number(inv.rd.completedInstallments) : (inv?.completedInstallments != null ? Number(inv.completedInstallments) : (inv?.rd?.paidInstallments != null ? Number(inv.rd.paidInstallments) : (inv?.paidInstallments != null ? Number(inv.paidInstallments) : null))),
              paidInstallments: inv?.rd?.paidInstallments != null ? Number(inv.rd.paidInstallments) : (inv?.paidInstallments != null ? Number(inv.paidInstallments) : null),
              maturityAmount: inv?.maturityValue != null ? Number(inv.maturityValue) : (inv?.rd?.maturityAmount != null ? Number(inv.rd.maturityAmount) : null)
            }, null, 2));

            if (String((inv && (inv.category || inv.scheme)) || '').toLowerCase() === 'rd' || inv?.rd) {
              console.log('[SHADOW_TRACE][RD_INPUT]', JSON.stringify({
                id: investmentId,
                ...canonicalBeforeSnapshot,
                rd: inv?.rd || null,
                amountInvested: inv?.amountInvested,
                currentValue: inv?.currentValue,
                maturityAmount: inv?.maturityValue || inv?.rd?.maturityAmount || null
              }, null, 2));
              console.log('[SHADOW_TRACE][RD_OUTPUT]', JSON.stringify({
                id: investmentId,
                canonical: directCanonicalValuation
              }, null, 2));
            }

            const categoryKey = normalizeShadowCategoryKey(directCanonicalValuation.category || inv.category || inv.scheme || 'UNKNOWN');
            console.log('[SHADOW_TRACE][FINAL_INVESTMENT_CANONICAL_SOURCE]', JSON.stringify({
              id: investmentId,
              category: inv?.category || inv?.scheme || null,
              name: inv?.investmentName || inv?.name || null,
              canonicalSource: 'directCanonicalValuation from financialCalculationService.getInvestmentValuation',
              invested: directCanonicalValuation?.investedAmount,
              currentValue: directCanonicalValuation?.currentValue,
              gainLoss: directCanonicalValuation?.gainLoss,
              sourceFunction: 'financialCalculationService.getInvestmentValuation'
            }, null, 2));
            canonicalInvestmentResults.push({
              ...directCanonicalValuation,
              categoryKey,
              sourceCategory: inv.category || directCanonicalValuation.category || inv.scheme || 'UNKNOWN',
              id: investmentId
            });

            const prev = canonicalCategoryMap.get(categoryKey) || { invested: 0, currentValue: 0, gainLoss: 0 };
            prev.invested = Number(prev.invested) + Number(directCanonicalValuation.investedAmount || 0);
            prev.currentValue = Number(prev.currentValue) + Number(directCanonicalValuation.currentValue || 0);
            prev.gainLoss = Number(prev.gainLoss) + Number(directCanonicalValuation.gainLoss || 0);
            canonicalCategoryMap.set(categoryKey, prev);

            runningTotalInvested += Number(directCanonicalValuation.investedAmount || 0);
            runningTotalCurrentValue += Number(directCanonicalValuation.currentValue || 0);
            runningTotalGainLoss += Number(directCanonicalValuation.gainLoss || 0);
            console.log('[SHADOW_TRACE][CANONICAL_RUNNING_TOTAL]', JSON.stringify({
              id: investmentId,
              category: categoryKey,
              canonicalInvested: directCanonicalValuation.investedAmount,
              canonicalCurrentValue: directCanonicalValuation.currentValue,
              canonicalGainLoss: directCanonicalValuation.gainLoss,
              runningTotalInvested,
              runningTotalCurrentValue,
              runningTotalGainLoss
            }, null, 2));
          } catch (e) {
            // skip bad records for shadow report
          }
        }

        // Build per-investment canonical valuations for granular comparison
        const canonicalById = new Map();
        for (const inv of topLevelInvestments || []) {
          try {
            const canonicalVal = await financialCalculationService.getInvestmentValuation({ investment: inv, asOfDate: effectiveAsOfDate });
            const id = inv && (inv._id || inv.id) ? String(inv._id || inv.id) : null;
            canonicalById.set(id || JSON.stringify({ category: inv.category, name: inv.investmentName || inv.label || '' }), canonicalVal);
            console.log('[SHADOW_TRACE][CANONICAL_SOURCE_COMPARISON]', JSON.stringify({
              id,
              category: inv?.category || inv?.scheme || null,
              directValuation: {
                invested: canonicalVal?.investedAmount,
                currentValue: canonicalVal?.currentValue,
                gainLoss: canonicalVal?.gainLoss
              },
              summaryHolding: Array.isArray(canonicalInvestmentSummary?.holdings) ? canonicalInvestmentSummary.holdings.find((h) => {
                const hId = h?.id || h?._id || null;
                return hId && id && String(hId) === String(id);
              }) || null : null,
              source: 'canonicalById map built from direct financialCalculationService.getInvestmentValuation()'
            }, null, 2));
          } catch (e) {
            // continue
          }
        }
        console.log('[SHADOW_CANONICAL_RESULTS]', JSON.stringify({
          traceId: shadowTraceId,
          results: (topLevelInvestments || []).map((inv) => {
            const id = inv && (inv._id || inv.id) ? String(inv._id || inv.id) : null;
            const canonicalVal = canonicalById.get(id || JSON.stringify({ category: inv.category, name: inv.investmentName || inv.label || '' })) || null;
            return {
              id,
              investmentName: inv?.investmentName || inv?.name || null,
              category: inv?.category || inv?.scheme || null,
              invested: canonicalVal?.investedAmount,
              currentValue: canonicalVal?.currentValue,
              gainLoss: canonicalVal?.gainLoss,
              valuationStatus: canonicalVal?.valuationStatus || null
            };
          })
        }, null, 2));

        // Metrics
        const metrics = [];
        function round(v) { return Number(Number(v || 0).toFixed(2)); }
        metrics.push({ metric: 'totalInvested', legacy: round(legacyTotalInvested), canonical: round(canonicalInvestmentSummary.totalInvested), difference: round(canonicalInvestmentSummary.totalInvested - legacyTotalInvested), matches: valuesEqual(legacyTotalInvested, canonicalInvestmentSummary.totalInvested) });
        metrics.push({ metric: 'totalCurrentValue', legacy: round(legacyTotalCurrentValue), canonical: round(canonicalInvestmentSummary.totalCurrentValue), difference: round(canonicalInvestmentSummary.totalCurrentValue - legacyTotalCurrentValue), matches: valuesEqual(legacyTotalCurrentValue, canonicalInvestmentSummary.totalCurrentValue) });
        metrics.push({ metric: 'totalGainLoss', legacy: round(legacyTotalGainLoss), canonical: round(canonicalInvestmentSummary.totalGainLoss), difference: round(canonicalInvestmentSummary.totalGainLoss - legacyTotalGainLoss), matches: valuesEqual(legacyTotalGainLoss, canonicalInvestmentSummary.totalGainLoss) });
        metrics.push({ metric: 'totalAssets', legacy: round(legacyTotalAssets), canonical: round(canonicalWealthSummary.totalAssets), difference: round(canonicalWealthSummary.totalAssets - legacyTotalAssets), matches: valuesEqual(legacyTotalAssets, canonicalWealthSummary.totalAssets) });
        metrics.push({ metric: 'netWorth', legacy: round(legacyNetWorth), canonical: round(canonicalWealthSummary.netWorth), difference: round(canonicalWealthSummary.netWorth - legacyNetWorth), matches: valuesEqual(legacyNetWorth, canonicalWealthSummary.netWorth) });
        metrics.push({ metric: 'totalLiabilities', legacy: round(totalLiabilities), canonical: round(canonicalWealthSummary.totalLiabilities), difference: round(canonicalWealthSummary.totalLiabilities - totalLiabilities), matches: valuesEqual(totalLiabilities, canonicalWealthSummary.totalLiabilities) });
        metrics.push({ metric: 'liquidBalance', legacy: round(liquidBalance), canonical: round(canonicalWealthSummary.liquidBalance), difference: round(canonicalWealthSummary.liquidBalance - liquidBalance), matches: valuesEqual(liquidBalance, canonicalWealthSummary.liquidBalance) });
        metrics.push({ metric: 'otherAssets', legacy: round(otherAssets), canonical: round(canonicalWealthSummary.otherAssets), difference: round(canonicalWealthSummary.otherAssets - otherAssets), matches: valuesEqual(otherAssets, canonicalWealthSummary.otherAssets) });

        console.log('[SHADOW_TRACE][CATEGORY_INPUT]', JSON.stringify(canonicalInvestmentResults.map((entry) => ({
          id: entry.id,
          category: entry.category,
          invested: entry.investedAmount,
          currentValue: entry.currentValue,
          gainLoss: entry.gainLoss,
          valuationStatus: entry.valuationStatus
        })), null, 2));
        console.log('[SHADOW_CANONICAL_CATEGORIES]', JSON.stringify({
          traceId: shadowTraceId,
          categories: canonicalCategoryMap
        }, null, 2));

        // Dynamic category list: union of legacy+canonical categories
        const allCategoryKeys = new Set([...legacyCategoryMap.keys(), ...canonicalCategoryMap.keys()]);
        const categoryComparisons = [];
        let categoryRunningLog = [];
        for (const key of allCategoryKeys) {
          const legacyEntry = legacyCategoryMap.get(key) || { invested: 0, currentValue: 0 };
          const canonicalEntry = canonicalCategoryMap.get(key) || { invested: 0, currentValue: 0 };
          const legacyGain = round(legacyEntry.currentValue - legacyEntry.invested);
          const canonicalGain = round(canonicalEntry.currentValue - canonicalEntry.invested);
          const diff = round(canonicalEntry.currentValue - legacyEntry.currentValue);
          const matches = valuesEqual(legacyEntry.currentValue, canonicalEntry.currentValue);
          categoryRunningLog.push({ key, invested: canonicalEntry.invested, currentValue: canonicalEntry.currentValue, gainLoss: canonicalGain });
          console.log('[SHADOW_TRACE][CATEGORY_RUNNING_TOTAL]', JSON.stringify({
            key,
            canonicalInvested: canonicalEntry.invested,
            canonicalCurrentValue: canonicalEntry.currentValue,
            canonicalGainLoss: canonicalGain,
            legacyInvested: legacyEntry.invested,
            legacyCurrentValue: legacyEntry.currentValue
          }, null, 2));
          console.log('[SHADOW_TRACE][FINAL_CATEGORY_SOURCE]', JSON.stringify({
            category: key,
            legacyCategory: legacyEntry,
            canonicalSource: canonicalEntry,
            canonicalInvested: canonicalEntry.invested,
            canonicalCurrentValue: canonicalEntry.currentValue,
            canonicalGainLoss: canonicalGain,
            source: 'canonicalCategoryMap.get(key) built from canonicalInvestmentResults'
          }, null, 2));
          categoryComparisons.push({ category: key, legacy: { invested: round(legacyEntry.invested), currentValue: round(legacyEntry.currentValue), gainLoss: legacyGain }, canonical: { invested: round(canonicalEntry.invested), currentValue: round(canonicalEntry.currentValue), gainLoss: canonicalGain }, difference: diff, matches });
        }
        console.log('[SHADOW_TRACE][CATEGORY_FINAL]', JSON.stringify(categoryRunningLog, null, 2));
        // Per-investment comparisons
        const investmentComparisons = [];

        console.log('[SHADOW_FINAL_REPORT]', JSON.stringify({
          traceId: shadowTraceId,
          legacySummary: metrics,
          canonicalSummary: {
            totalInvested: canonicalInvestmentSummary?.totalInvested,
            totalCurrentValue: canonicalInvestmentSummary?.totalCurrentValue,
            totalGainLoss: canonicalInvestmentSummary?.totalGainLoss
          },
          legacyCategories: Array.from(legacyCategoryMap.entries()).map(([category, values]) => ({ category, values })),
          canonicalCategories: Array.from(canonicalCategoryMap.entries()).map(([category, values]) => ({ category, values })),
          perInvestmentComparisons: investmentComparisons
        }, null, 2));
        for (const inv of topLevelInvestments || []) {
          try {
            const id = inv && (inv._id || inv.id) ? String(inv._id || inv.id) : null;
            const legacyVal = id ? legacyInvestmentById.get(id) : await calculateLegacyInvestmentShadow(inv, effectiveAsOfDate);
            const legacyInvested = Number((legacyVal && legacyVal.invested) || 0);
            const legacyCurrent = Number((legacyVal && legacyVal.currentValue) || 0);
            const legacyGain = Number((legacyVal && legacyVal.gainLoss) || 0);
            const canonicalVal = canonicalById.get(id || JSON.stringify({ category: inv.category, name: inv.investmentName || inv.label || '' })) || null;
            const canonicalInvested = canonicalVal ? Number(canonicalVal.investedAmount || 0) : null;
            const canonicalCurrent = canonicalVal ? Number(canonicalVal.currentValue || 0) : null;
            const canonicalGain = canonicalVal ? Number(canonicalVal.gainLoss || (canonicalCurrent - canonicalInvested)) : null;
            if (String(normalizeKey(inv.category || inv.scheme || inv.type || '')).toUpperCase() === 'RD') {
              console.log('[SHADOW_TRACE][RD_CANONICAL_FINAL_ASSIGNMENT]', JSON.stringify({
                id,
                category: inv.category || inv.scheme || inv.type || null,
                sourceValue: canonicalVal,
                invested: canonicalInvested,
                currentValue: canonicalCurrent,
                gainLoss: canonicalGain,
                source: 'canonicalById.get(id) from per-investment canonical loop'
              }, null, 2));
            }
            const investedDiff = canonicalInvested != null ? round(canonicalInvested - legacyInvested) : null;
            const currentDiff = canonicalCurrent != null ? round(canonicalCurrent - legacyCurrent) : null;
            const gainDiff = canonicalGain != null ? round(canonicalGain - legacyGain) : null;
            const matches = (canonicalInvested == null || valuesEqual(legacyInvested, canonicalInvested)) && (canonicalCurrent == null || valuesEqual(legacyCurrent, canonicalCurrent));

            investmentComparisons.push({
              id: id || '(no-id)',
              category: normalizeInvestmentCategory(inv.category || inv.scheme || inv.type || ''),
              name: inv.investmentName || inv.label || inv.name || '',
              legacy: { invested: round(legacyInvested), currentValue: round(legacyCurrent), gainLoss: round(legacyGain) },
              canonical: canonicalVal ? { invested: round(canonicalInvested), currentValue: round(canonicalCurrent), gainLoss: round(canonicalGain), valuationStatus: canonicalVal.valuationStatus || null, valuationDate: canonicalVal.valuationDate ? new Date(canonicalVal.valuationDate).toISOString() : null } : { invested: null, currentValue: null, gainLoss: null },
              differences: { invested: investedDiff, currentValue: currentDiff, gainLoss: gainDiff },
              matches
            });
          } catch (e) {
            // continue
          }
        }

        // RD / GOLD / FD / POST OFFICE specific validations
        const rdValidations = [];
        const goldValidations = [];
        const fdValidations = [];
        const postOfficeValidations = [];

        for (const inv of topLevelInvestments || []) {
          const cat = normalizeKey(inv.category || inv.scheme || inv.type || '');
          const id = inv && (inv._id || inv.id) ? String(inv._id || inv.id) : '(no-id)';
          const canonicalVal = canonicalById.get(id) || null;
          if (cat === 'RD') {
            const validationCanonical = canonicalVal || null;
            console.log('[SHADOW_TRACE][RD_VALIDATION_SOURCE]', JSON.stringify({
              id,
              directValuation: validationCanonical ? {
                invested: validationCanonical.investedAmount,
                currentValue: validationCanonical.currentValue,
                gainLoss: validationCanonical.gainLoss,
                maturityAmount: validationCanonical.extra && (validationCanonical.extra.maturityAmount || validationCanonical.extra.maturityValue)
              } : null,
              validationCanonicalInvested: validationCanonical ? Number(validationCanonical.investedAmount || 0) : null,
              validationCanonicalCurrentValue: validationCanonical ? Number(validationCanonical.currentValue || 0) : null,
              validationMaturityAmount: validationCanonical && validationCanonical.extra ? validationCanonical.extra.maturityAmount || validationCanonical.extra.maturityValue || null : null,
              source: 'rdValidations.push({ canonicalInvested: canonicalVal.investedAmount ...})'
            }, null, 2));
            rdValidations.push({
              id,
              monthlyInstallment: inv.rd ? inv.rd.monthlyInstallment || inv.rd.installmentAmount : inv.monthlyInstallment || null,
              tenureMonths: inv.rd ? inv.rd.tenureMonths || inv.rd.tenureValue : inv.tenureMonths || inv.tenureValue || null,
              completedInstallments: inv.rd ? inv.rd.completedInstallments || inv.rd.paidInstallments : inv.completedInstallments || inv.paidInstallments || null,
              legacyInvested: Number(inv.amountInvested || inv.totalContributed || 0),
              canonicalInvested: canonicalVal ? Number(canonicalVal.investedAmount || 0) : null,
              legacyCurrentValue: Number(inv.currentValue || 0),
              canonicalCurrentValue: canonicalVal ? Number(canonicalVal.currentValue || 0) : null,
              maturityAmount: canonicalVal && canonicalVal.extra ? canonicalVal.extra.maturityAmount || canonicalVal.extra.maturityValue || null : (canonicalVal ? canonicalVal.extra && canonicalVal.extra.maturityAmount ? canonicalVal.extra.maturityAmount : null : null),
              valuationStatus: canonicalVal ? canonicalVal.valuationStatus : null
            });
          }

          if (cat === 'GOLD') {
            goldValidations.push({
              id,
              purity: inv.gold ? inv.gold.purity : inv.purity || null,
              weightGrams: inv.gold ? inv.gold.weightGrams : inv.weightGrams || null,
              actualWeightGrams: inv.gold ? inv.gold.actualWeightGrams : null,
              legacyCurrentValue: Number(inv.currentValue || 0),
              canonicalCurrentValue: canonicalVal ? Number(canonicalVal.currentValue || 0) : null,
              marketRate: canonicalVal && canonicalVal.extra ? canonicalVal.extra.marketRate : null,
              valuationStatus: canonicalVal ? canonicalVal.valuationStatus : null
            });
          }

          if (cat === 'FD') {
            fdValidations.push({
              id,
              principal: inv.fd ? inv.fd.principalAmount : inv.amountInvested || null,
              interestRate: inv.fd ? inv.fd.interestRate : inv.interestRate || null,
              tenure: inv.fd ? inv.fd.tenureValue : inv.tenureValue || null,
              startDate: inv.fd ? inv.fd.startDate : inv.startDate || inv.purchaseDate || null,
              maturityDate: inv.maturityDate || (inv.fd && inv.fd.maturityDate) || null,
              persistedCurrentValue: Number(inv.currentValue || 0),
              canonicalCurrentValue: canonicalVal ? Number(canonicalVal.currentValue || 0) : null,
              maturityValue: canonicalVal && canonicalVal.extra ? canonicalVal.extra.maturityValue || canonicalVal.extra.maturityAmount : null,
              valuationStatus: canonicalVal ? canonicalVal.valuationStatus : null
            });
          }

          if (['POSTOFFICE','POST_OFFICE','POSTOFFICE','POSTOFFICESCHEME','TD','NSC','KVP','MIS','SCSS','SSA'].includes(cat)) {
            postOfficeValidations.push({
              id,
              scheme: inv.scheme || inv.category || null,
              principal: Number(inv.amountInvested || 0),
              rate: inv.rateSnapshot ? inv.rateSnapshot.rate : inv.interestRate || null,
              startDate: inv.investmentDate || inv.purchaseDate || inv.accountOpeningDate || null,
              maturityDate: inv.maturityDate || null,
              legacyCurrentValue: Number(inv.currentValue || 0),
              canonicalCurrentValue: canonicalVal ? Number(canonicalVal.currentValue || 0) : null,
              valuationStatus: canonicalVal ? canonicalVal.valuationStatus : null,
              asOfDate: effectiveAsOfDate.toISOString()
            });
          }
        }

        // Build final report object
        const report = {
          asOfDate: effectiveAsOfDate.toISOString(),
          summary: metrics,
          categoryComparisons,
          investments: investmentComparisons,
          rdValidations,
          goldValidations,
          fdValidations,
          postOfficeValidations
        };
        console.log('[SHADOW_TRACE][FINAL_CANONICAL_STATE]', JSON.stringify({
          summary: {
            totalInvested: canonicalInvestmentSummary?.totalInvested,
            totalCurrentValue: canonicalInvestmentSummary?.totalCurrentValue,
            totalGainLoss: canonicalInvestmentSummary?.totalGainLoss
          },
          categories: categoryComparisons.map((c) => ({
            category: c.category,
            canonical: c.canonical
          })),
          investments: investmentComparisons.map((i) => ({
            id: i.id,
            category: i.category,
            canonical: i.canonical
          })),
          rdValidations,
          goldValidations,
          fdValidations,
          postOfficeValidations
        }, null, 2));

        // Pretty print as specified
        function classify(diff) {
          const abs = Math.abs(diff || 0);
          if (abs <= 0.01) return 'MATCH';
          if (abs <= 1) return 'SMALL_DIFFERENCE';
          return 'SIGNIFICANT_DIFFERENCE';
        }

        console.log('\n============================================================');
        console.log('NESTLEDGER WEALTH CANONICAL SHADOW COMPARISON');
        console.log('============================================================\n');
        console.log('Family ID:', familyId || '(unknown)');
        console.log('As Of Date:', report.asOfDate, '\n');

        console.log('SUMMARY');
        console.log('------------------------------------------------------------');
        console.log('Metric                  Legacy        Canonical      Diff     Match');
        for (const m of report.summary) {
          const legacyStr = String((m.legacy !== null && m.legacy !== undefined) ? ('₹' + Number(m.legacy).toFixed(2)) : 'N/A').padEnd(13);
          const canonStr = String((m.canonical !== null && m.canonical !== undefined) ? ('₹' + Number(m.canonical).toFixed(2)) : 'N/A').padEnd(13);
          const diffStr = String(('₹' + Number(m.difference).toFixed(2))).padEnd(9);
          const matchStr = m.matches ? 'MATCH' : classify(m.difference);
          console.log(`${m.metric.padEnd(24)} ${legacyStr.padEnd(13)} ${canonStr.padEnd(13)} ${diffStr.padEnd(9)} ${matchStr}`);
        }

        console.log('\nINVESTMENT CATEGORIES');
        console.log('------------------------------------------------------------');
        console.log('Category                Legacy        Canonical      Diff     Match');
        for (const c of report.categoryComparisons) {
          const legacyVal = '₹' + Number(c.legacy.currentValue).toFixed(2);
          const canonVal = '₹' + Number(c.canonical.currentValue).toFixed(2);
          const diffVal = '₹' + Number(c.difference).toFixed(2);
          const matchStr = c.matches ? 'MATCH' : classify(c.difference);
          console.log(`${String(c.category).padEnd(24)} ${legacyVal.padEnd(13)} ${canonVal.padEnd(13)} ${diffVal.padEnd(9)} ${matchStr}`);
        }

        console.log('\n------------------------------------------------------------');
        console.log('VALUATION STATUS');
        console.log('------------------------------------------------------------');
        console.log('Category                Canonical Status');
        for (const key of canonicalCategoryMap.keys()) {
          const sampleCanon = canonicalCategoryMap.get(key) || {};
          const status = 'LIVE';
          console.log(`${String(key).padEnd(24)} ${status}`);
        }

        console.log('\n------------------------------------------------------------');
        console.log('PER-INVESTMENT COMPARISONS');
        console.log('------------------------------------------------------------');
        for (const p of report.investments) {
          console.log('Investment:', p.id);
          console.log('Category:', p.category);
          console.log('Name:', p.name || '(no name)');
          console.log('\nInvested:');
          console.log('  Legacy:    ', '₹' + Number(p.legacy.invested).toFixed(2));
          console.log('  Canonical: ', p.canonical && p.canonical.invested !== null ? '₹' + Number(p.canonical.invested).toFixed(2) : 'N/A');
          console.log('  Difference:', p.differences.invested !== null ? '₹' + Number(p.differences.invested).toFixed(2) : 'N/A', 'Match:', p.matches ? 'YES' : classify(p.differences.invested));
          console.log('\nCurrent Value:');
          console.log('  Legacy:    ', '₹' + Number(p.legacy.currentValue).toFixed(2));
          console.log('  Canonical: ', p.canonical && p.canonical.currentValue !== null ? '₹' + Number(p.canonical.currentValue).toFixed(2) : 'N/A');
          console.log('  Difference:', p.differences.currentValue !== null ? '₹' + Number(p.differences.currentValue).toFixed(2) : 'N/A', 'Match:', p.matches ? 'YES' : classify(p.differences.currentValue));
          console.log('\nGain/Loss:');
          console.log('  Legacy:    ', '₹' + Number(p.legacy.gainLoss).toFixed(2));
          console.log('  Canonical: ', p.canonical && p.canonical.gainLoss !== null ? '₹' + Number(p.canonical.gainLoss).toFixed(2) : 'N/A');
          console.log('  Difference:', p.differences.gainLoss !== null ? '₹' + Number(p.differences.gainLoss).toFixed(2) : 'N/A', 'Match:', p.matches ? 'YES' : classify(p.differences.gainLoss));
          console.log('Valuation Status:', p.canonical && p.canonical.valuationStatus ? p.canonical.valuationStatus : 'N/A');
          console.log('Valuation Date:', p.canonical && p.canonical.valuationDate ? p.canonical.valuationDate : 'N/A');
          console.log('------------------------------------------------------------');
        }

        // RD validations
        if (report.rdValidations.length > 0) {
          console.log('\nRD VALIDATION');
          console.log('------------------------------------------------------------');
          for (const r of report.rdValidations) {
            console.log('Investment:', r.id);
            console.log('Monthly Installment:', r.monthlyInstallment);
            console.log('Tenure Months:', r.tenureMonths);
            console.log('Completed Installments:', r.completedInstallments);
            console.log('Legacy Invested:', '₹' + Number(r.legacyInvested).toFixed(2));
            console.log('Canonical Invested:', r.canonicalInvested !== null ? '₹' + Number(r.canonicalInvested).toFixed(2) : 'N/A');
            console.log('Legacy Current Value:', '₹' + Number(r.legacyCurrentValue).toFixed(2));
            console.log('Canonical Current Value:', r.canonicalCurrentValue !== null ? '₹' + Number(r.canonicalCurrentValue).toFixed(2) : 'N/A');
            console.log('Canonical Maturity Amount:', r.maturityAmount !== null ? '₹' + Number(r.maturityAmount).toFixed(2) : 'N/A');
            console.log('Valuation Status:', r.valuationStatus || 'N/A');
            console.log('------------------------------------------------------------');
          }
        }

        // GOLD validations
        if (report.goldValidations.length > 0) {
          console.log('\nGOLD VALIDATION');
          console.log('------------------------------------------------------------');
          for (const g of report.goldValidations) {
            console.log('Investment:', g.id);
            console.log('Purity:', g.purity);
            console.log('Weight:', g.weightGrams);
            console.log('Actual Weight:', g.actualWeightGrams);
            console.log('Legacy Current Value:', '₹' + Number(g.legacyCurrentValue).toFixed(2));
            console.log('Canonical Current Value:', g.canonicalCurrentValue !== null ? '₹' + Number(g.canonicalCurrentValue).toFixed(2) : 'N/A');
            console.log('Market Rate:', g.marketRate !== null ? '₹' + Number(g.marketRate).toFixed(2) : 'N/A');
            console.log('Valuation Status:', g.valuationStatus || 'N/A');
            console.log('------------------------------------------------------------');
          }
        }

        // FD validations
        if (report.fdValidations.length > 0) {
          console.log('\nFD VALIDATION');
          console.log('------------------------------------------------------------');
          for (const f of report.fdValidations) {
            console.log('Investment:', f.id);
            console.log('Principal:', f.principal !== null ? '₹' + Number(f.principal).toFixed(2) : 'N/A');
            console.log('Interest Rate:', f.interestRate !== null ? f.interestRate + '%' : 'N/A');
            console.log('Tenure:', f.tenure !== null ? f.tenure : 'N/A');
            console.log('Start Date:', f.startDate);
            console.log('Maturity Date:', f.maturityDate);
            console.log('Persisted Current Value:', '₹' + Number(f.persistedCurrentValue).toFixed(2));
            console.log('Canonical Current Value:', f.canonicalCurrentValue !== null ? '₹' + Number(f.canonicalCurrentValue).toFixed(2) : 'N/A');
            console.log('Maturity Value:', f.maturityValue !== null ? '₹' + Number(f.maturityValue).toFixed(2) : 'N/A');
            console.log('Valuation Status:', f.valuationStatus || 'N/A');
            console.log('------------------------------------------------------------');
          }
        }

        // Post Office validations
        if (report.postOfficeValidations.length > 0) {
          console.log('\nPOST OFFICE VALIDATION');
          console.log('------------------------------------------------------------');
          for (const p of report.postOfficeValidations) {
            console.log('Investment:', p.id);
            console.log('Scheme:', p.scheme);
            console.log('Principal:', '₹' + Number(p.principal).toFixed(2));
            console.log('Rate:', p.rate !== null ? p.rate + '%' : 'N/A');
            console.log('Start Date:', p.startDate);
            console.log('Maturity Date:', p.maturityDate);
            console.log('Legacy Current Value:', '₹' + Number(p.legacyCurrentValue).toFixed(2));
            console.log('Canonical Current Value:', p.canonicalCurrentValue !== null ? '₹' + Number(p.canonicalCurrentValue).toFixed(2) : 'N/A');
            console.log('Difference:', p.canonicalCurrentValue !== null ? '₹' + Number(p.canonicalCurrentValue - p.legacyCurrentValue).toFixed(2) : 'N/A');
            console.log('Valuation Status:', p.valuationStatus || 'N/A');
            console.log('As Of Date:', p.asOfDate);
            console.log('------------------------------------------------------------');
          }
        }

        console.log('\n============================================================');
        console.log('SHADOW COMPARISON COMPLETE');
        console.log('============================================================\n');

        // Optionally also print the JSON object for further inspection
        if (process.env.NODE_ENV !== 'production') {
          console.log('Shadow comparison JSON output (development only)');
          console.log(JSON.stringify(report, null, 2));
        }

      } catch (shadowErr) {
        if (process.env.NODE_ENV !== 'production') console.error('Canonical wealth shadow comparison failed:', shadowErr);
      }
    }

    return {
      totalAssets,
      totalInvestments: safeMoneyValue(totalInvestments),
      liquidBalance: safeMoneyValue(liquidBalance),
      otherAssets: safeMoneyValue(otherAssets),
      totalLiabilities: safeMoneyValue(totalLiabilities),
      netWorth,
      composition: compositionArr,
      holdingsByCategory,
      memberContribution,
      ownershipAvailable
    };
  }

  async getWealthSummary(familyId, asOfDate = new Date()) {
    const calc = await this.calculateFamilyWealth(familyId, asOfDate);

    // snapshots: last completed month
    const asOf = new Date(asOfDate);
    const currentMonthKey = `${asOf.getFullYear()}-${String(asOf.getMonth()+1).padStart(2,'0')}`;

    // previous month
    const prev = new Date(asOf);
    prev.setMonth(prev.getMonth()-1);
    const prevMonthKey = `${prev.getFullYear()}-${String(prev.getMonth()+1).padStart(2,'0')}`;

    // fetch snapshots
    const [prevSnapshot, last12] = await Promise.all([
      WealthSnapshot.findOne({ familyId, snapshotDate: prevMonthKey }).lean(),
      WealthSnapshot.find({ familyId }).sort({ snapshotDate: -1 }).limit(12).lean()
    ]);

    let changeAmount = null;
    let changePercentage = null;
    if (prevSnapshot && Number.isFinite(Number(prevSnapshot.netWorth))) {
      changeAmount = Number((calc.netWorth - prevSnapshot.netWorth).toFixed(2));
      if (prevSnapshot.netWorth === 0) changePercentage = 0;
      else changePercentage = Number(((changeAmount / prevSnapshot.netWorth) * 100).toFixed(1));
    }

    const netWorthGrowth = {
      historyAvailable: Array.isArray(last12) && last12.length > 0,
      period: '12M',
      data: (last12 || []).map(s => ({ month: s.snapshotDate, label: s.snapshotDate.split('-')[1] || s.snapshotDate, netWorth: safeMoneyValue(s.netWorth) })).reverse()
    };

    return {
      asOf: asOf.toISOString(),
      summary: {
        netWorth: calc.netWorth,
        totalAssets: calc.totalAssets,
        totalInvestments: calc.totalInvestments,
        liquidBalance: calc.liquidBalance,
        otherAssets: calc.otherAssets,
        totalLiabilities: calc.totalLiabilities,
        loansOutstanding: calc.totalLiabilities,
        changeAmount,
        changePercentage
      },
      composition: calc.composition,
      netWorthGrowth,
      memberContribution: calc.memberContribution,
      holdingsByCategory: calc.holdingsByCategory,
      ownershipAvailable: calc.ownershipAvailable
    };
  }

  async storeMonthlySnapshot(familyId, snapshotDate, asOfDate = new Date()) {
    // snapshotDate must be YYYY-MM
    if (!familyId || !snapshotDate) throw new Error('familyId and snapshotDate required');
    const calc = await this.calculateFamilyWealth(familyId, asOfDate);
    const doc = {
      familyId,
      snapshotDate,
      totalAssets: calc.totalAssets,
      totalInvestments: calc.totalInvestments,
      liquidBalance: calc.liquidBalance,
      otherAssets: calc.otherAssets,
      totalLiabilities: calc.totalLiabilities,
      netWorth: calc.netWorth
    };
    // upsert
    await WealthSnapshot.updateOne({ familyId, snapshotDate }, { $set: doc }, { upsert: true });
    return doc;
  }
}

const wealthService = new WealthService();

module.exports = wealthService;
module.exports.normalizeInvestmentCategory = normalizeInvestmentCategory;
module.exports.CATEGORY_GROUP_MAP = CATEGORY_GROUP_MAP;
