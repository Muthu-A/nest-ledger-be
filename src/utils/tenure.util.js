function normalizeTenureToMonths(tenureValue, tenureUnit) {
  if (tenureValue == null || isNaN(Number(tenureValue))) return null;
  const v = Number(tenureValue);
  if (v <= 0) return null;
  const unit = (tenureUnit || "").toString().toLowerCase();
  if (unit === "months" || unit === "month") return Math.round(v);
  if (unit === "years" || unit === "year") return Math.round(v * 12);
  return null;
}

module.exports = { normalizeTenureToMonths };
