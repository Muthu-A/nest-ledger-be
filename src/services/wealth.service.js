const Investment = require('../models/Investment');
const Loan = require('../models/Loan');
const Family = require('../models/Family');
const FamilyMember = require('../models/FamilyMember');
const User = require('../models/User');
const WealthSnapshot = require('../models/WealthSnapshot');
const investmentService = require('./investment.service');
const investmentCalculationsService = require('./investmentCalculations.service');
const fdCalcService = require('./fdCalculation.service');
const postOfficeCalc = require('./postOfficeCalculation.service');
const tBillCalc = investmentCalculationsService.calculateTBill ? investmentCalculationsService : null;
const goldPriceService = require('./goldPrice.service');
const Income = require('../models/Income');
const Expense = require('../models/Expense');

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

    const monthStart = new Date(asOfDate.getFullYear(), asOfDate.getMonth(), 1, 0, 0, 0, 0);
    const monthEnd = new Date(asOfDate.getFullYear(), asOfDate.getMonth() + 1, 0, 23, 59, 59, 999);

    const [investments, loans, monthIncomes, monthExpenses] = await Promise.all([
      Investment.find({ familyId: familyId, isDeleted: false, status: 'ACTIVE' }).lean(),
      Loan.find({ familyId: familyId }).lean(),
      Income.find({ familyId, date: { $gte: monthStart, $lte: monthEnd } }).lean(),
      Expense.find({ familyId, date: { $gte: monthStart, $lte: monthEnd } }).lean()
    ]);

    // holdings by category aggregator
    const holdingsByCategoryMap = new Map();

    let totalInvestments = 0; // sum of currentValue of investment instruments
    let liquidBalance = 0;
    let otherAssets = 0;

    const monthIncome = monthIncomes.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const monthExpense = monthExpenses.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const currentMonth = `${asOfDate.getFullYear()}-${String(asOfDate.getMonth() + 1).padStart(2, '0')}`;
    const monthInvestmentOutflow = investments.reduce((sum, item) => {
      const purchaseDate = item.purchaseDate || item.investmentDate;
      if (!purchaseDate) return sum;
      const date = new Date(purchaseDate);
      const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      return monthKey === currentMonth ? sum + Number(item.amountInvested || 0) : sum;
    }, 0);

    const availableCash = safeMoneyValue(monthIncome - monthExpense - monthInvestmentOutflow);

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

    liquidBalance = safeMoneyValue(liquidBalance + availableCash);

    const totalAssets = safeMoneyValue(liquidBalance + totalInvestments + otherAssets);
    const netWorth = safeMoneyValue(totalAssets - totalLiabilities);

    // Build composition groups
    const composition = {};
    // initialize groups
    const groups = ['REAL_ESTATE','MARKET_LINKED','LIQUID_CASH','GOVT_SCHEMES','PRECIOUS_METALS','DEPOSITS','OTHER'];
    groups.forEach(g => composition[g] = 0);
    composition.LIQUID_CASH = safeMoneyValue(availableCash);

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

    if (availableCash !== 0) {
      holdingsByCategory.unshift({
        category: 'LIQUID_CASH',
        label: 'Available Cash',
        group: 'LIQUID_CASH',
        invested: availableCash,
        currentValue: availableCash,
        gainLoss: 0,
        gainAmount: 0,
        gainLossPercentage: 0,
        lastValuationAt: asOfDate,
        valuationStatus: 'CURRENT'
      });
    }

    // member contribution
    const familyMembers = await FamilyMember.find({ familyId }).lean();
    const memberIds = familyMembers.map((m) => m.userId).filter(Boolean);
    const users = memberIds.length > 0
      ? await User.find({ _id: { $in: memberIds } }).select('_id name').lean()
      : [];
    const userNames = new Map(users.map((user) => [String(user._id), user.name || null]));
    const memberContribution = [];
    let ownershipAvailable = true;
    if (!familyMembers || familyMembers.length === 0) ownershipAvailable = false;

    if (ownershipAvailable) {
      const liquidPerMember = familyMembers.length > 0
        ? safeMoneyValue(availableCash / familyMembers.length)
        : 0;
      for (const m of familyMembers) {
        const uid = String(m.userId && (m.userId._id || m.userId.id || m.userId));
        const assetsVal = safeMoneyValue((memberAssets.get(uid) || 0) + liquidPerMember);
        const liabilitiesVal = safeMoneyValue(memberLiabilities.get(uid) || 0);
        const net = safeMoneyValue(assetsVal - liabilitiesVal);
        memberContribution.push({
          memberId: uid,
          name: userNames.get(uid) || (m.userId && m.userId.name) || m.name || null,
          assets: assetsVal,
          liabilities: liabilitiesVal,
          netWorthContribution: net
        });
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

    const trendData = (last12 || []).map(s => ({ month: s.snapshotDate, label: s.snapshotDate.split('-')[1] || s.snapshotDate, netWorth: safeMoneyValue(s.netWorth), liquid: safeMoneyValue(s.liquidBalance), investments: safeMoneyValue(s.totalInvestments) })).reverse();
    if (trendData.length === 0) {
      trendData.push({
        month: currentMonthKey,
        label: currentMonthKey,
        netWorth: calc.netWorth,
        liquid: calc.liquidBalance,
        investments: calc.totalInvestments
      });
    }

    const netWorthGrowth = {
      historyAvailable: trendData.length > 0,
      period: '12M',
      data: trendData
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
