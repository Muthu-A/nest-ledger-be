const dayjs = require("dayjs");

const POST_OFFICE_RATES = {
  TD: [
    { scheme: "TD", rate: 6.8, effectiveFrom: "2025-04-01", effectiveTo: "2025-06-30", source: "Government of India" },
    { scheme: "TD", rate: 7.0, effectiveFrom: "2025-07-01", effectiveTo: "2025-09-30", source: "Government of India" },
    { scheme: "TD", rate: 7.1, effectiveFrom: "2025-10-01", effectiveTo: "2026-03-31", source: "Government of India" },
    { scheme: "TD", rate: 7.1, effectiveFrom: "2026-04-01", effectiveTo: "2026-06-30", source: "Government of India" },
    { scheme: "TD", rate: 7.2, effectiveFrom: "2026-07-01", effectiveTo: "2026-09-30", source: "Government of India" }
  ],
  NSC: [
    { scheme: "NSC", rate: 7.5, effectiveFrom: "2025-07-01", effectiveTo: "2025-09-30", source: "Government of India" },
    { scheme: "NSC", rate: 7.7, effectiveFrom: "2025-10-01", effectiveTo: "2026-03-31", source: "Government of India" },
    { scheme: "NSC", rate: 7.7, effectiveFrom: "2026-07-01", effectiveTo: "2026-09-30", source: "Government of India" }
  ],
  KVP: [
    { scheme: "KVP", rate: 7.2, effectiveFrom: "2025-07-01", effectiveTo: "2025-09-30", source: "Government of India" },
    { scheme: "KVP", rate: 7.3, effectiveFrom: "2025-10-01", effectiveTo: "2026-03-31", source: "Government of India" },
    { scheme: "KVP", rate: 7.5, effectiveFrom: "2026-07-01", effectiveTo: "2026-09-30", source: "Government of India" }
  ],
  MIS: [
    { scheme: "MIS", rate: 7.1, effectiveFrom: "2025-07-01", effectiveTo: "2025-09-30", source: "Government of India" },
    { scheme: "MIS", rate: 7.4, effectiveFrom: "2025-10-01", effectiveTo: "2026-03-31", source: "Government of India" },
    { scheme: "MIS", rate: 7.4, effectiveFrom: "2026-07-01", effectiveTo: "2026-09-30", source: "Government of India" }
  ],
  PPF: [
    { scheme: "PPF", rate: 7.1, effectiveFrom: "2025-07-01", effectiveTo: "2025-09-30", source: "Government of India" },
    { scheme: "PPF", rate: 7.1, effectiveFrom: "2025-10-01", effectiveTo: "2026-03-31", source: "Government of India" },
    { scheme: "PPF", rate: 7.1, effectiveFrom: "2026-04-01", effectiveTo: "2026-06-30", source: "Government of India" }
  ],
  SCSS: [
    { scheme: "SCSS", rate: 8.2, effectiveFrom: "2025-07-01", effectiveTo: "2025-09-30", source: "Government of India" },
    { scheme: "SCSS", rate: 8.2, effectiveFrom: "2025-10-01", effectiveTo: "2026-03-31", source: "Government of India" },
    { scheme: "SCSS", rate: 8.2, effectiveFrom: "2026-07-01", effectiveTo: "2026-09-30", source: "Government of India" }
  ],
  SSA: [
    { scheme: "SSA", rate: 8.0, effectiveFrom: "2025-07-01", effectiveTo: "2025-09-30", source: "Government of India" },
    { scheme: "SSA", rate: 8.2, effectiveFrom: "2025-10-01", effectiveTo: "2026-03-31", source: "Government of India" },
    { scheme: "SSA", rate: 8.2, effectiveFrom: "2026-07-01", effectiveTo: "2026-09-30", source: "Government of India" }
  ]
};

const SUPPORTED_SCHEMES = Object.keys(POST_OFFICE_RATES);

function normalizeDate(dateValue) {
  const value = dayjs(dateValue);
  if (!value.isValid()) {
    throw new Error("Invalid date");
  }
  return value.startOf("day");
}

function getSupportedSchemes() {
  return [...SUPPORTED_SCHEMES];
}

function getAllRates() {
  return Object.fromEntries(
    Object.entries(POST_OFFICE_RATES).map(([scheme, entries]) => [
      scheme,
      entries.map((entry) => ({
        ...entry,
        effectiveFrom: entry.effectiveFrom,
        effectiveTo: entry.effectiveTo
      }))
    ])
  );
}

function getApplicableRate(scheme, investmentDate, tenureDays = null) {
  const normalizedScheme = String(scheme || "").trim().toUpperCase();
  if (!SUPPORTED_SCHEMES.includes(normalizedScheme)) {
    throw new Error(`Unsupported Post Office scheme: ${scheme}`);
  }

  const referenceDate = normalizeDate(investmentDate);
  const entries = POST_OFFICE_RATES[normalizedScheme] || [];
  const match = entries.find((entry) => {
    const from = normalizeDate(entry.effectiveFrom);
    const to = normalizeDate(entry.effectiveTo);
    const startsWithinPeriod = referenceDate.isAfter(from) || referenceDate.isSame(from, "day");
    const endsWithinPeriod = referenceDate.isBefore(to) || referenceDate.isSame(to, "day");
    return startsWithinPeriod && endsWithinPeriod;
  });

  if (!match) {
    throw new Error(`No applicable rate configuration found for ${normalizedScheme} on ${referenceDate.format("YYYY-MM-DD")}`);
  }

  return {
    scheme: match.scheme,
    rate: Number(match.rate),
    effectiveFrom: match.effectiveFrom,
    effectiveTo: match.effectiveTo,
    source: match.source
  };
}

module.exports = {
  POST_OFFICE_RATES,
  SUPPORTED_SCHEMES,
  getSupportedSchemes,
  getAllRates,
  getApplicableRate
};
