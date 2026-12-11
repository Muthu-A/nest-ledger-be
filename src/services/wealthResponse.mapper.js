const GROUP_ORDER = ['REAL_ESTATE', 'MARKET_LINKED', 'LIQUID_CASH', 'GOVT_SCHEMES', 'PRECIOUS_METALS', 'DEPOSITS', 'OTHER'];

function safeNumber(value, fallback = 0) {
  if (value === null || value === undefined || Number.isNaN(value) || !Number.isFinite(Number(value))) {
    return fallback;
  }
  const num = Number(value);
  return Number(num.toFixed(2));
}

function roundPercentage(value, digits = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(digits));
}

function toStringId(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value.toString === 'function') return value.toString();
  return String(value);
}

function toDateIso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function getCurrency() {
  return process.env.DEFAULT_CURRENCY || process.env.CURRENCY || 'INR';
}

function monthLabel(value) {
  if (!value) return '';
  const raw = String(value).trim();
  const date = raw.includes('-') ? new Date(raw.includes('T') ? raw : `${raw}-01T00:00:00Z`) : new Date(raw);
  if (Number.isNaN(date.getTime())) {
    if (raw.length >= 3 && raw.length <= 4) return raw;
    return raw;
  }
  return date.toLocaleString('en-US', { month: 'short' });
}

function sumValues(items, key) {
  return (Array.isArray(items) ? items : []).reduce((total, item) => {
    const value = item && item[key] != null ? Number(item[key]) : 0;
    return total + (Number.isFinite(value) ? value : 0);
  }, 0);
}

function normalizeComposition(rawComposition) {
  if (!Array.isArray(rawComposition) || rawComposition.length === 0) {
    return GROUP_ORDER.map((group) => ({ group, value: 0, percentage: 0 }));
  }

  const lookup = new Map();
  for (const item of rawComposition) {
    const group = item && item.group ? String(item.group) : 'OTHER';
    lookup.set(group, {
      group,
      value: safeNumber(item && item.value != null ? item.value : 0),
      percentage: roundPercentage(item && item.percentage != null ? item.percentage : 0, 1)
    });
  }

  const ordered = GROUP_ORDER.map((group) => {
    const existing = lookup.get(group);
    if (existing) return existing;
    return { group, value: 0, percentage: 0 };
  });

  return ordered;
}

function normalizeTrend(rawData) {
  if (!Array.isArray(rawData)) return [];

  return rawData.map((item) => {
    const month = monthLabel(item && (item.month || item.snapshotDate || item.label));
    const netWorth = safeNumber(item && item.netWorth != null ? item.netWorth : 0);
    const liquid = safeNumber(item && item.liquid != null ? item.liquid : 0);
    const investments = safeNumber(item && item.investments != null ? item.investments : netWorth);

    return {
      month,
      netWorth,
      liquid,
      investments
    };
  });
}

function normalizeMember(member) {
  if (!member) return null;
  return {
    memberId: toStringId(member.memberId || member._id || member.userId || member.id),
    name: member.name || null,
    assets: safeNumber(member.assets),
    liabilities: safeNumber(member.liabilities),
    netWorthContribution: safeNumber(member.netWorthContribution)
  };
}

function normalizeHolding(holding) {
  if (!holding) return null;
  const gainLoss = safeNumber(holding.gainLoss != null ? holding.gainLoss : (Number(holding.currentValue || 0) - Number(holding.invested || 0)));
  return {
    category: holding.category || null,
    label: holding.label || null,
    group: holding.group || null,
    invested: safeNumber(holding.invested),
    currentValue: safeNumber(holding.currentValue),
    gainLoss,
    gainAmount: safeNumber(holding.gainAmount != null ? holding.gainAmount : gainLoss),
    gainLossPercentage: roundPercentage(holding.gainLossPercentage, 1),
    lastValuationAt: toDateIso(holding.lastValuationAt),
    valuationStatus: holding.valuationStatus || 'UNAVAILABLE'
  };
}

function mapWealthSummaryToFamilyWealth(family, raw) {
  const summary = raw && raw.summary ? raw.summary : {};
  const holdings = Array.isArray(raw && raw.holdingsByCategory) ? raw.holdingsByCategory : [];
  const investmentHoldings = holdings.filter((holding) => {
    const group = String(holding.group || '').toUpperCase();
    const category = String(holding.category || '').toUpperCase();
    return group !== 'LIQUID_CASH' && category !== 'LIQUID_CASH';
  });
  const investedAmount = safeNumber(sumValues(investmentHoldings, 'invested'));
  const investmentCurrentValue = safeNumber(sumValues(investmentHoldings, 'currentValue'));
  const unrealisedGain = safeNumber(investmentCurrentValue - investedAmount);
  const liquidBalance = safeNumber(summary.liquidBalance);
  const otherAssets = safeNumber(summary.otherAssets);
  const outstandingLoans = safeNumber(summary.loansOutstanding != null ? summary.loansOutstanding : summary.totalLiabilities);
  const netWorth = safeNumber(summary.netWorth);

  const changeAmount = summary.changeAmount == null || Number.isNaN(Number(summary.changeAmount)) ? null : safeNumber(summary.changeAmount);
  const changePercentage = summary.changePercentage == null || Number.isNaN(Number(summary.changePercentage)) ? null : roundPercentage(summary.changePercentage, 1);

  const familyResponse = {
    name: family && family.name ? family.name : null,
    memberCount: Number(family && family.memberCount != null ? family.memberCount : 0),
    totals: {
      liquidBalance,
      investedAmount,
      investmentCurrentValue,
      unrealisedGain,
      outstandingLoans,
      netWorth
    },
    changeVsLastMonth: {
      amount: changeAmount,
      percent: changePercentage
    },
    allocation: normalizeComposition(raw && raw.composition),
    trend: normalizeTrend(raw && raw.netWorthGrowth && raw.netWorthGrowth.data)
  };

  const members = Array.isArray(raw && raw.memberContribution)
    ? raw.memberContribution.map(normalizeMember).filter(Boolean)
    : [];

  const holdingsByCategory = Array.isArray(raw && raw.holdingsByCategory)
    ? raw.holdingsByCategory.map(normalizeHolding).filter(Boolean)
    : [];

  return {
    success: true,
    data: {
      asOf: raw && raw.asOf ? raw.asOf : null,
      currency: getCurrency(),
      family: familyResponse,
      members,
      holdingsByCategory
    }
  };
}

module.exports = {
  mapWealthSummaryToFamilyWealth,
  safeNumber,
  roundPercentage,
  GROUP_ORDER
};
