const { normalizeTenureToMonths } = require("../utils/tenure.util");
const dayjs = require("dayjs");

const FREQUENCY_MAP = {
  monthly: 12,
  quarterly: 4,
  "half-yearly": 2,
  yearly: 1
};

class RDCalculationService {
  calculate({ monthlyInstallment, interestRate, tenureValue, tenureUnit, compoundingFrequency, startDate }) {
    if (monthlyInstallment == null || isNaN(Number(monthlyInstallment))) throw new Error("monthlyInstallment is required");
    if (Number(monthlyInstallment) <= 0) throw new Error("monthlyInstallment must be > 0");
    if (interestRate == null || isNaN(Number(interestRate))) throw new Error("interestRate is required");
    if (Number(interestRate) < 0) throw new Error("interestRate must be >= 0");
    if (tenureValue == null || isNaN(Number(tenureValue))) throw new Error("tenureValue is required");
    if (Number(tenureValue) <= 0) throw new Error("tenureValue must be > 0");
    if (!compoundingFrequency) throw new Error("compoundingFrequency is required");

    const tenureMonths = normalizeTenureToMonths(tenureValue, tenureUnit);
    if (!tenureMonths) throw new Error("Invalid tenure");

    const n = FREQUENCY_MAP[String(compoundingFrequency).toLowerCase()];
    if (!n) throw new Error("Invalid compoundingFrequency");

    const P = Number(monthlyInstallment);
    const totalInstallments = Number(tenureMonths);
    const totalDeposited = Number((P * totalInstallments).toFixed(2));
    const r = Number(interestRate) / 100;

    const sd = startDate ? dayjs(startDate) : dayjs();

    // For each installment, compute maturity using compound formula for the remaining time
    let maturityAmount = 0;
    const schedule = [];
    for (let i = 0; i < totalInstallments; i++) {
      const installmentDate = sd.add(i, "month");
      const remainingMonths = totalInstallments - i;
      const t = remainingMonths / 12;
      const Ai = P * Math.pow(1 + r / n, n * t);
      maturityAmount += Ai;
      schedule.push({
        installmentNumber: i + 1,
        dueDate: installmentDate.toDate(),
        amount: Number(P.toFixed(2)),
        remainingMonths
      });
    }

    const totalInterest = maturityAmount - totalDeposited;
    const maturityDate = sd.add(tenureMonths, "month").toDate();

    return {
      monthlyInstallment: Number(P.toFixed(2)),
      interestRate: Number(Number(interestRate).toFixed(2)),
      tenureValue: Number(tenureValue),
      tenureUnit,
      tenureMonths: Number(tenureMonths),
      compoundingFrequency,
      startDate: sd.toDate(),
      maturityDate,
      totalInstallments: Number(totalInstallments),
      totalDeposited: Number(totalDeposited.toFixed(2)),
      totalInterest: Number(totalInterest.toFixed(2)),
      maturityAmount: Number(maturityAmount.toFixed(2)),
      schedule,
      calculationVersion: "v1",
      calculationMethod: "compound-per-installment"
    };
  }

  calculatePortfolioSnapshot({
    monthlyInstallment,
    interestRate,
    tenureValue,
    tenureUnit,
    compoundingFrequency,
    startDate,
    paidInstallments,
    asOfDate = new Date()
  }) {
    const calc = this.calculate({
      monthlyInstallment,
      interestRate,
      tenureValue,
      tenureUnit,
      compoundingFrequency,
      startDate
    });

    const totalInstallments = Number(calc.totalInstallments || 0);
    const resolvedPaidInstallments = (() => {
      if (paidInstallments != null && !Number.isNaN(Number(paidInstallments))) {
        return Math.max(0, Math.min(totalInstallments, Number(paidInstallments)));
      }

      const asOf = dayjs(asOfDate).startOf("day");
      return calc.schedule.filter((item) => {
        const dueDate = dayjs(item.dueDate).startOf("day");
        return dueDate.isBefore(asOf) || dueDate.isSame(asOf, "day");
      }).length;
    })();

    const actualDeposited = Number((Number(monthlyInstallment) * resolvedPaidInstallments).toFixed(2));
    let currentValue = 0;

    if (resolvedPaidInstallments >= totalInstallments) {
      currentValue = Number(calc.maturityAmount);
    } else {
      const r = Number(interestRate) / 100;
      const n = FREQUENCY_MAP[String(compoundingFrequency).toLowerCase()];
      const asOf = dayjs(asOfDate).startOf("day");

      for (let i = 0; i < resolvedPaidInstallments; i++) {
        const dueDate = dayjs(calc.schedule[i].dueDate).startOf("day");
        if (asOf.isBefore(dueDate)) break;

        const elapsedMonths = Math.max(0, asOf.diff(dueDate, "month"));
        const installmentValue = Number(monthlyInstallment) * Math.pow(1 + r / n, n * (elapsedMonths / 12));
        currentValue += installmentValue;
      }

      currentValue = Number(Number(currentValue).toFixed(2));
    }

    return {
      ...calc,
      paidInstallments: resolvedPaidInstallments,
      amountInvested: actualDeposited,
      currentValue,
      maturityValue: Number(Number(calc.maturityAmount).toFixed(2)),
      totalDepositedAtMaturity: Number(Number(calc.totalDeposited).toFixed(2)),
      profitLoss: Number((currentValue - actualDeposited).toFixed(2))
    };
  }
}

module.exports = new RDCalculationService();
