const financialCalculationService = require('./financialCalculation.service');
const { buildCanonicalMigrationSourceSnapshot } = require('../utils/migrationLedgerMapper');

const MIGRATION_NAME = 'wealth-canonicalization';
const MIGRATION_VERSION = 'WEALTH_CANONICAL_VALUATION_V1';
const MONEY_TOLERANCE = 0.01;

function safeNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === '') {
    return Number(fallback);
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Number(parsed) : Number(fallback);
}

function roundMoney(value) {
  return Number(Number(safeNumber(value, 0)).toFixed(2));
}

function normalizeRouteCategory(investment) {
  const rawCategory = investment?.category || investment?.scheme || investment?.type || 'UNKNOWN';
  const compact = String(rawCategory).trim();
  if (!compact) return 'UNKNOWN';
  const normalized = compact.replace(/[\s_-]+/g, '').toLowerCase();
  const aliases = {
    gold: 'GOLD',
    fd: 'FD',
    rd: 'RD',
    postoffice: 'POST_OFFICE',
    td: 'TD',
    nsc: 'NSC',
    kvp: 'KVP',
    mis: 'MIS',
    scss: 'SCSS',
    ssa: 'SSA',
    ppf: 'PPF',
    savingsaccount: 'SAVINGS_ACCOUNT',
    emergencyfund: 'EMERGENCY_FUND',
    treasurybill: 'T_BILL',
    tbill: 'T_BILL',
    't-bill': 'T_BILL'
  };
  return aliases[normalized] || String(rawCategory).toUpperCase();
}

function getLegacyCurrentValue(investment) {
  if (!investment) return 0;
  return roundMoney(investment.currentValue ?? investment.marketValue ?? investment.amountInvested ?? 0);
}

function getLegacyInvestedAmount(investment) {
  if (!investment) return 0;
  return roundMoney(investment.amountInvested ?? investment.totalInvested ?? 0);
}

function buildRollbackBeforeValues(investment) {
  const rollback = {
    amountInvested: investment?.amountInvested != null ? roundMoney(investment.amountInvested) : null,
    currentValue: investment?.currentValue != null ? roundMoney(investment.currentValue) : null,
    maturityValue: investment?.maturityValue != null ? roundMoney(investment.maturityValue) : null,
    profitLoss: investment?.profitLoss != null ? roundMoney(investment.profitLoss) : null,
    scheme: investment?.scheme != null ? investment.scheme : null,
    category: investment?.category != null ? investment.category : null,
    rd: investment?.rd ? {
      monthlyInstallment: investment.rd.monthlyInstallment != null ? roundMoney(investment.rd.monthlyInstallment) : null,
      totalDeposited: investment.rd.totalDeposited != null ? roundMoney(investment.rd.totalDeposited) : null,
      maturityAmount: investment.rd.maturityAmount != null ? roundMoney(investment.rd.maturityAmount) : null,
      paidInstallments: investment.rd.paidInstallments != null ? Number(investment.rd.paidInstallments) : null,
      completedInstallments: investment.rd.completedInstallments != null ? Number(investment.rd.completedInstallments) : null
    } : null,
    fd: investment?.fd ? {
      principalAmount: investment.fd.principalAmount != null ? roundMoney(investment.fd.principalAmount) : null,
      maturityAmount: investment.fd.maturityAmount != null ? roundMoney(investment.fd.maturityAmount) : null
    } : null,
    gold: investment?.gold ? {
      purity: investment.gold.purity || null,
      ratePerGram: investment.gold.ratePerGram != null ? roundMoney(investment.gold.ratePerGram) : null,
      weightGrams: investment.gold.weightGrams != null ? roundMoney(investment.gold.weightGrams) : null
    } : null
  };
  return rollback;
}

class WealthMigrationPreviewService {
  constructor({ calculationService = financialCalculationService } = {}) {
    this.calculationService = calculationService;
  }

  getMigrationName() {
    return MIGRATION_NAME;
  }

  getMigrationVersion() {
    return MIGRATION_VERSION;
  }

  getIdempotencySnapshot(investment) {
    const migrationState = investment?.migrationMeta || investment?.migration || investment?.migrationState || investment?.migrationStatus;
    if (migrationState) {
      const versionMatch = migrationState.migrationVersion === MIGRATION_VERSION || migrationState.version === MIGRATION_VERSION;
      const migrated = migrationState.status === 'MIGRATED' || migrationState.migrated === true || versionMatch;
      if (migrated) {
        return { eligible: false, reason: 'ALREADY_MIGRATED' };
      }
    }
    return { eligible: true, reason: 'NO_MIGRATION_MARKER_FOUND' };
  }

  async generateInvestmentPreview(investment, options = {}) {
    const asOfDate = options.asOfDate || new Date();
    const investmentId = investment?._id || investment?.id || null;
    const familyId = investment?.familyId || null;
    const category = normalizeRouteCategory(investment);
    const before = {
      amountInvested: getLegacyInvestedAmount(investment),
      currentValue: getLegacyCurrentValue(investment),
      maturityValue: investment?.maturityValue != null ? roundMoney(investment.maturityValue) : null,
      profitLoss: investment?.profitLoss != null ? roundMoney(investment.profitLoss) : null,
      category: investment?.category || null,
      scheme: investment?.scheme || null,
      rd: investment?.rd ? {
        monthlyInstallment: investment.rd.monthlyInstallment != null ? roundMoney(investment.rd.monthlyInstallment) : null,
        totalDeposited: investment.rd.totalDeposited != null ? roundMoney(investment.rd.totalDeposited) : null,
        maturityAmount: investment.rd.maturityAmount != null ? roundMoney(investment.rd.maturityAmount) : null,
        paidInstallments: investment.rd.paidInstallments != null ? Number(investment.rd.paidInstallments) : null,
        completedInstallments: investment.rd.completedInstallments != null ? Number(investment.rd.completedInstallments) : null
      } : null,
      fd: investment?.fd ? {
        principalAmount: investment.fd.principalAmount != null ? roundMoney(investment.fd.principalAmount) : null,
        maturityAmount: investment.fd.maturityAmount != null ? roundMoney(investment.fd.maturityAmount) : null
      } : null,
      gold: investment?.gold ? {
        purity: investment.gold.purity || null,
        weightGrams: investment.gold.weightGrams != null ? roundMoney(investment.gold.weightGrams) : null,
        actualWeightGrams: investment.gold.actualWeightGrams != null ? roundMoney(investment.gold.actualWeightGrams) : null,
        ratePerGram: investment.gold.ratePerGram != null ? roundMoney(investment.gold.ratePerGram) : null
      } : null
    };

    const idempotency = this.getIdempotencySnapshot(investment);
    const rollback = { available: true, beforeValues: buildRollbackBeforeValues(investment) };

    if (!investment) {
      return {
        investmentId: null,
        familyId,
        category: 'UNKNOWN',
        migrationName: MIGRATION_NAME,
        migrationVersion: MIGRATION_VERSION,
        status: 'BLOCKED',
        classification: 'BLOCKED',
        requiresReview: true,
        before,
        after: before,
        changes: [],
        rollback: { available: false, beforeValues: {} },
        idempotency,
        valuation: { investedAmount: 0, currentValue: 0, gainLoss: 0 },
        errors: [{ code: 'UNKNOWN_CATEGORY', message: 'Investment is absent or malformed' }]
      };
    }

    if (!investmentId) {
      return {
        investmentId: null,
        familyId,
        category,
        migrationName: MIGRATION_NAME,
        migrationVersion: MIGRATION_VERSION,
        status: 'BLOCKED',
        classification: 'BLOCKED',
        requiresReview: true,
        before,
        after: before,
        changes: [],
        rollback: { available: false, beforeValues: {} },
        idempotency,
        valuation: { investedAmount: 0, currentValue: 0, gainLoss: 0 },
        errors: [{ code: 'INVALID_REQUIRED_DATA', message: 'Investment ID is required for migration preview' }]
      };
    }

    let valuation;
    let errors = [];
    try {
      // For canonical preview we must avoid accidentally trusting persisted 'currentValue' for sensitive categories.
      // FD semantics require canonical accrued/current valuation; ignore persisted currentValue when generating canonical FD preview.
      let valuationInput = investment;
      if (category === 'FD') {
        valuationInput = { ...investment };
        // remove any persisted current/maturity markers to force live canonical calculation
        delete valuationInput.currentValue;
        if (valuationInput.fd && typeof valuationInput.fd === 'object') {
          delete valuationInput.fd.currentValue;
        }
      }

      valuation = await this.calculationService.getInvestmentValuation({ investment: valuationInput, asOfDate });
    } catch (error) {
      return {
        investmentId,
        familyId,
        category,
        migrationName: MIGRATION_NAME,
        migrationVersion: MIGRATION_VERSION,
        status: 'BLOCKED',
        classification: 'BLOCKED',
        requiresReview: true,
        before,
        after: before,
        changes: [],
        rollback,
        idempotency,
        valuation: { investedAmount: 0, currentValue: 0, gainLoss: 0 },
        errors: [{ code: 'VALUATION_ERROR', message: error.message || 'Canonical valuation failed' }]
      };
    }

    const canonicalInvestedAmount = roundMoney(valuation?.investedAmount ?? 0);
    const canonicalCurrentValue = roundMoney(valuation?.currentValue ?? 0);
    const canonicalGainLoss = roundMoney(valuation?.gainLoss ?? (canonicalCurrentValue - canonicalInvestedAmount));
    const routeCategory = valuation?.category || category || 'UNKNOWN';

    const after = {
      amountInvested: canonicalInvestedAmount,
      currentValue: canonicalCurrentValue,
      gainLoss: canonicalGainLoss,
      maturityValue: roundMoney(valuation?.extra?.maturityValue ?? investment?.maturityValue ?? 0),
      category: routeCategory,
      scheme: investment?.scheme || null
    };

    const changes = [];
    const routeLower = String(routeCategory).toUpperCase();
    let classification = 'SAFE_TO_MIGRATE';
    let status = 'SAFE';
    let requiresReview = false;

    const maybeAddChange = ({ field, legacyValue, canonicalValue, action, reason }) => {
      const legacyNumber = safeNumber(legacyValue, 0);
      const canonicalNumber = safeNumber(canonicalValue, 0);
      if (Math.abs(legacyNumber - canonicalNumber) <= MONEY_TOLERANCE) {
        return;
      }
      changes.push({ field, legacyValue, canonicalValue, action, reason });
    };

    if (routeLower === 'GOLD') {
      maybeAddChange({
        field: 'currentValue',
        legacyValue: before.currentValue,
        canonicalValue: canonicalCurrentValue,
        action: 'UPDATE',
        reason: 'LEGACY_STORED_VALUE_VS_LIVE_MARKET_VALUE'
      });
      maybeAddChange({
        field: 'amountInvested',
        legacyValue: before.amountInvested,
        canonicalValue: canonicalInvestedAmount,
        action: 'KEEP',
        reason: 'ACTUAL_USER_INVESTMENT_MUST_BE_PRESERVED'
      });
      if (changes.some((change) => change.reason === 'LEGACY_STORED_VALUE_VS_LIVE_MARKET_VALUE')) {
        classification = 'MINOR_DIFFERENCES_REQUIRE_REVIEW';
        status = 'REQUIRES_REVIEW';
        requiresReview = true;
      }
    } else if (routeLower === 'FD') {
      maybeAddChange({
        field: 'currentValue',
        legacyValue: before.currentValue,
        canonicalValue: canonicalCurrentValue,
        action: 'UPDATE',
        reason: 'LEGACY_PRINCIPAL_VS_ACCRUED_VALUE'
      });
      maybeAddChange({
        field: 'amountInvested',
        legacyValue: before.amountInvested,
        canonicalValue: canonicalInvestedAmount,
        action: 'KEEP',
        reason: 'PRINCIPAL_REMAINS_SOURCE_OF_TRUTH'
      });
      if (changes.some((change) => change.reason === 'LEGACY_PRINCIPAL_VS_ACCRUED_VALUE')) {
        classification = 'MINOR_DIFFERENCES_REQUIRE_REVIEW';
        status = 'REQUIRES_REVIEW';
        requiresReview = true;
      }
    } else if (routeLower === 'RD') {
      maybeAddChange({
        field: 'amountInvested',
        legacyValue: before.amountInvested,
        canonicalValue: canonicalInvestedAmount,
        action: 'REVIEW',
        reason: 'LEGACY_MATURITY_SEMANTICS_VS_ACTUAL_DEPOSITED'
      });
      maybeAddChange({
        field: 'currentValue',
        legacyValue: before.currentValue,
        canonicalValue: canonicalCurrentValue,
        action: 'REVIEW',
        reason: 'LEGACY_MATURITY_SEMANTICS_VS_ACTUAL_DEPOSITED'
      });
      maybeAddChange({
        field: 'rd.totalDeposited',
        legacyValue: before.rd?.totalDeposited ?? before.amountInvested,
        canonicalValue: canonicalInvestedAmount,
        action: 'REVIEW',
        reason: 'LEGACY_MATURITY_SEMANTICS_VS_ACTUAL_DEPOSITED'
      });
      maybeAddChange({
        field: 'rd.maturityAmount',
        legacyValue: before.rd?.maturityAmount ?? before.maturityValue,
        canonicalValue: after.maturityValue,
        action: 'PRESERVE',
        reason: 'PROJECTED_MATURITY_MUST_BE_KEPT_SEPARATE_FROM_CURRENT_DEPOSIT'
      });
      classification = 'MINOR_DIFFERENCES_REQUIRE_REVIEW';
      status = 'REQUIRES_REVIEW';
      requiresReview = true;
    } else if (['TD', 'NSC', 'KVP', 'MIS', 'SCSS', 'SSA', 'POST_OFFICE'].includes(routeLower)) {
      maybeAddChange({
        field: 'currentValue',
        legacyValue: before.currentValue,
        canonicalValue: canonicalCurrentValue,
        action: 'UPDATE',
        reason: 'ROUNDING_OR_LIVE_VALUATION'
      });
      if (changes.length > 0) {
        classification = 'MINOR_DIFFERENCES_REQUIRE_REVIEW';
        status = 'REQUIRES_REVIEW';
        requiresReview = true;
      }
    } else if (routeLower === 'UNKNOWN' || routeLower === 'UNSUPPORTED') {
      errors.push({ code: 'UNKNOWN_CATEGORY', message: `Unknown class for category=${category}` });
      classification = 'BLOCKED';
      status = 'BLOCKED';
      requiresReview = true;
    }

    if (idempotency.eligible === false) {
      classification = 'SAFE_TO_MIGRATE';
      status = 'SKIPPED';
      requiresReview = false;
    }

    if (!investment?.amountInvested && routeLower !== 'GOLD' && routeLower !== 'RD' && routeLower !== 'FD' && !['TD', 'NSC', 'KVP', 'MIS', 'SCSS', 'SSA', 'POST_OFFICE'].includes(routeLower)) {
      errors.push({ code: 'INVALID_REQUIRED_DATA', message: 'Investment is missing required monetary source data' });
      classification = 'BLOCKED';
      status = 'BLOCKED';
      requiresReview = true;
    }

    if (routeLower === 'RD' && Number(investment?.rd?.monthlyInstallment || investment?.monthlyInstallment || 0) <= 0) {
      errors.push({ code: 'INVALID_REQUIRED_DATA', message: 'RD requires positive monthlyInstallment when routed as RD' });
      classification = 'BLOCKED';
      status = 'BLOCKED';
      requiresReview = true;
    }

    if (routeLower === 'TD' && Number(investment?.amountInvested || 0) <= 0) {
      errors.push({ code: 'INVALID_REQUIRED_DATA', message: 'Post Office TD requires positive principal' });
      classification = 'BLOCKED';
      status = 'BLOCKED';
      requiresReview = true;
    }

    if (routeLower === 'UNKNOWN' || category === 'UNKNOWN') {
      errors.push({ code: 'UNKNOWN_CATEGORY', message: `Unsupported category ${category}` });
      classification = 'BLOCKED';
      status = 'BLOCKED';
      requiresReview = true;
    }

    if (valuation && (!Number.isFinite(Number(valuation.investedAmount)) || !Number.isFinite(Number(valuation.currentValue)))) {
      errors.push({ code: 'VALUATION_ERROR', message: 'Canonical valuation produced non-finite values' });
      classification = 'BLOCKED';
      status = 'BLOCKED';
      requiresReview = true;
    }

    const sourceSnapshot = buildCanonicalMigrationSourceSnapshot(investment);

    const preview = {
      investmentId,
      familyId,
      category: routeCategory,
      migrationName: MIGRATION_NAME,
      migrationVersion: MIGRATION_VERSION,
      status,
      classification,
      requiresReview,
      before,
      sourceSnapshot,
      after,
      changes,
      rollback,
      idempotency,
      valuation: {
        investedAmount: canonicalInvestedAmount,
        currentValue: canonicalCurrentValue,
        gainLoss: canonicalGainLoss
      },
      errors
    };

    return preview;
  }

  async generateFamilyPreview(familyId, investments, options = {}) {
    const list = Array.isArray(investments) ? investments : [];
    const previews = await Promise.all(list.map((investment) => this.generateInvestmentPreview(investment, { ...options, asOfDate: options.asOfDate || new Date() })));

    let totalInvested = 0;
    let totalCurrentValue = 0;
    let totalGainLoss = 0;
    const categorySummary = new Map();

    for (const preview of previews) {
      totalInvested += safeNumber(preview.valuation.investedAmount, 0);
      totalCurrentValue += safeNumber(preview.valuation.currentValue, 0);
      totalGainLoss += safeNumber(preview.valuation.gainLoss, 0);

      const key = String(preview.category || 'UNKNOWN');
      const current = categorySummary.get(key) || { invested: 0, currentValue: 0, gainLoss: 0 };
      current.invested += safeNumber(preview.valuation.investedAmount, 0);
      current.currentValue += safeNumber(preview.valuation.currentValue, 0);
      current.gainLoss += safeNumber(preview.valuation.gainLoss, 0);
      categorySummary.set(key, current);
    }

    const safeCount = previews.filter((preview) => preview.classification === 'SAFE_TO_MIGRATE').length;
    const reviewCount = previews.filter((preview) => preview.classification === 'MINOR_DIFFERENCES_REQUIRE_REVIEW').length;
    const blockedCount = previews.filter((preview) => preview.classification === 'BLOCKED').length;

    return {
      familyId,
      migrationName: MIGRATION_NAME,
      migrationVersion: MIGRATION_VERSION,
      dryRun: true,
      databaseWrites: 0,
      recordsModified: 0,
      summary: {
        totalInvested: roundMoney(totalInvested),
        totalCurrentValue: roundMoney(totalCurrentValue),
        totalGainLoss: roundMoney(totalGainLoss)
      },
      categorySummary: Object.fromEntries(Array.from(categorySummary.entries()).map(([key, value]) => [key, {
        invested: roundMoney(value.invested),
        currentValue: roundMoney(value.currentValue),
        gainLoss: roundMoney(value.gainLoss)
      }])),
      previews,
      counts: {
        safe: safeCount,
        review: reviewCount,
        blocked: blockedCount
      }
    };
  }
}

module.exports = new WealthMigrationPreviewService();
module.exports.WealthMigrationPreviewService = WealthMigrationPreviewService;
module.exports.MIGRATION_VERSION = MIGRATION_VERSION;
