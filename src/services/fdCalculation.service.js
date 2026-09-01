const { normalizeTenureToMonths } = require("../utils/tenure.util");
const dayjs = require("dayjs");

const FREQUENCY_MAP = {
  monthly: 12,
  quarterly: 4,
  "half-yearly": 2,
  yearly: 1
};

class FDCalculationService {
  calculate({ principalAmount, interestRate, tenureValue, tenureUnit, compoundingFrequency, startDate }) {
    if (principalAmount == null || isNaN(Number(principalAmount))) throw new Error("principalAmount is required");
    if (Number(principalAmount) <= 0) throw new Error("principalAmount must be > 0");
    if (interestRate == null || isNaN(Number(interestRate))) throw new Error("interestRate is required");
    if (Number(interestRate) < 0) throw new Error("interestRate must be >= 0");
    if (tenureValue == null || isNaN(Number(tenureValue))) throw new Error("tenureValue is required");
    if (Number(tenureValue) <= 0) throw new Error("tenureValue must be > 0");
    if (!compoundingFrequency) throw new Error("compoundingFrequency is required");

    const tenureMonths = normalizeTenureToMonths(tenureValue, tenureUnit);
    if (!tenureMonths) throw new Error("Invalid tenure");

    const n = FREQUENCY_MAP[String(compoundingFrequency).toLowerCase()];
    if (!n) throw new Error("Invalid compoundingFrequency");

    const P = Number(principalAmount);
    const r = Number(interestRate) / 100;
    const t = tenureMonths / 12;

    const A = P * Math.pow(1 + r / n, n * t);

    const totalInterest = A - P;

    // maturity date: add tenureMonths to startDate using dayjs
    const sd = startDate ? dayjs(startDate) : dayjs();
    const maturityDate = sd.add(tenureMonths, "month").toDate();

    return {
      principalAmount: Number(P.toFixed(2)),
      interestRate: Number(Number(interestRate).toFixed(2)),
      tenureValue: Number(tenureValue),
      tenureUnit: tenureUnit,
      tenureMonths: Number(tenureMonths),
      compoundingFrequency,
      startDate: sd.toDate(),
      maturityDate,
      totalInterest: Number(totalInterest.toFixed(2)),
      maturityAmount: Number(A.toFixed(2)),
      calculationVersion: "v1",
      calculationMethod: "compound"
    };
  }
}

module.exports = new FDCalculationService();
