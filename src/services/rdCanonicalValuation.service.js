const dayjs = require("dayjs");
const rdCalculationService = require("./rdCalculation.service");
const rdPaymentService = require("./rdPayment.service");

function safeNumber(value, fallback = 0) {
  const numericValue = Number(value ?? fallback);
  return Number.isFinite(numericValue) ? numericValue : Number(fallback);
}

function asDate(value, fallback = new Date()) {
  const candidate = new Date(value ?? fallback);
  return Number.isNaN(candidate.getTime()) ? new Date(fallback) : candidate;
}

function buildScheduleFromInvestment(investment) {
  const draft = investment && investment.rd ? investment.rd : investment || {};
  const monthlyInstallment = safeNumber(draft.monthlyInstallment ?? draft.installmentAmount ?? investment?.monthlyInstallment ?? 0, 0);
  const tenureValue = safeNumber(draft.tenureValue ?? draft.tenureMonths ?? investment?.tenureValue ?? investment?.tenureMonths ?? 12, 12);
  const tenureUnit = draft.tenureUnit ?? investment?.tenureUnit ?? "months";
  const startDate = draft.startDate ?? investment?.startDate ?? investment?.purchaseDate ?? investment?.investmentDate ?? new Date();
  const totalInstallments = Number(draft.totalInstallments ?? draft.totalInstallments ?? tenureValue ?? 0);

  const normalizedTenure = Number(tenureValue || 0);
  const schedule = [];
  for (let index = 0; index < normalizedTenure; index += 1) {
    const dueDate = dayjs(startDate).add(index, tenureUnit.startsWith("month") ? "month" : "day").toDate();
    schedule.push({
      installmentNumber: index + 1,
      dueDate,
      amountDue: monthlyInstallment,
      source: "CONTRACT",
      status: "SCHEDULED"
    });
  }

  if (schedule.length === 0 && totalInstallments > 0) {
    for (let index = 0; index < totalInstallments; index += 1) {
      const dueDate = dayjs(startDate).add(index, "month").toDate();
      schedule.push({
        installmentNumber: index + 1,
        dueDate,
        amountDue: monthlyInstallment,
        source: "CONTRACT",
        status: "SCHEDULED"
      });
    }
  }

  return schedule;
}

function derivePaymentLedgerState(summary) {
  if (!summary || summary.paymentEvents === 0) {
    return "NO_PAYMENTS";
  }

  if (summary.partialInstallments > 0 && summary.paidInstallments > 0) {
    return "MIXED";
  }

  if (summary.partialInstallments > 0) {
    return "PARTIAL";
  }

  if (summary.paidInstallments > 0) {
    return "CONFIRMED";
  }

  return "UNRESOLVED";
}

function calculateRDCanonicalValuation({ investment, asOfDate = new Date(), paymentEvents = [] } = {}) {
  const effectiveAsOf = asDate(asOfDate, new Date());
  const draft = investment && investment.rd ? investment.rd : investment || {};
  const monthlyInstallment = safeNumber(draft.monthlyInstallment ?? draft.installmentAmount ?? investment?.monthlyInstallment ?? 0, 0);
  const totalInstallments = Number(draft.totalInstallments ?? draft.tenureMonths ?? draft.tenureValue ?? investment?.rd?.totalInstallments ?? investment?.tenureMonths ?? 12);
  const plannedPrincipal = Number((monthlyInstallment * totalInstallments).toFixed(2));
  const schedule = buildScheduleFromInvestment(investment);
  const summary = rdPaymentService.summarizeRDPayments({ schedule, payments: paymentEvents, asOfDate: effectiveAsOf });

  const actualDeposited = Number(summary.actualDeposited.toFixed(2));
  const paidInstallments = Number(summary.paidInstallments || 0);
  const partialInstallments = Number(summary.partialInstallments || 0);
  const missedInstallments = Number(summary.missedInstallments || 0);
  const remainingDue = Number(summary.remainingDue.toFixed(2));
  const excessPayment = Number(summary.excessPayment.toFixed(2));

  const legacyMaturityAmount = safeNumber(draft.maturityAmount ?? draft.maturityValue ?? investment?.maturityValue ?? 0, 0);
  const legacyCurrentValue = safeNumber(investment?.currentValue ?? draft.currentValue ?? 0, 0);
  const legacyAmountInvested = safeNumber(investment?.amountInvested ?? draft.totalDeposited ?? 0, 0);

  const currentValue = (() => {
    if (paymentEvents.length === 0) {
      return 0;
    }

    const snapshot = rdCalculationService.calculatePortfolioSnapshot({
      monthlyInstallment,
      interestRate: safeNumber(draft.interestRate ?? investment?.interestRate ?? 0, 0),
      tenureValue: safeNumber(draft.tenureValue ?? draft.tenureMonths ?? investment?.tenureValue ?? investment?.tenureMonths ?? totalInstallments, totalInstallments),
      tenureUnit: draft.tenureUnit ?? investment?.tenureUnit ?? "months",
      compoundingFrequency: draft.compoundingFrequency ?? investment?.compoundingFrequency ?? "quarterly",
      startDate: draft.startDate ?? investment?.startDate ?? investment?.purchaseDate ?? investment?.investmentDate ?? new Date(),
      paidInstallments,
      asOfDate: effectiveAsOf
    });

    return Number(Number(snapshot.currentValue || 0).toFixed(2));
  })();

  const maturityAmount = (() => {
    const derived = rdCalculationService.calculate({
      monthlyInstallment,
      interestRate: safeNumber(draft.interestRate ?? investment?.interestRate ?? 0, 0),
      tenureValue: safeNumber(draft.tenureValue ?? draft.tenureMonths ?? investment?.tenureValue ?? investment?.tenureMonths ?? totalInstallments, totalInstallments),
      tenureUnit: draft.tenureUnit ?? investment?.tenureUnit ?? "months",
      compoundingFrequency: draft.compoundingFrequency ?? investment?.compoundingFrequency ?? "quarterly",
      startDate: draft.startDate ?? investment?.startDate ?? investment?.purchaseDate ?? investment?.investmentDate ?? new Date()
    });

    return Number(Number(derived.maturityAmount || legacyMaturityAmount || 0).toFixed(2));
  })();

  const profitLoss = Number((currentValue - actualDeposited).toFixed(2));

  return {
    plannedPrincipal,
    actualDeposited,
    currentValue,
    profitLoss,
    maturityAmount,
    paidInstallments,
    partialInstallments,
    missedInstallments,
    remainingDue,
    excessPayment,
    paymentLedgerState: derivePaymentLedgerState(summary),
    legacyAmountInvested,
    legacyCurrentValue,
    legacyMaturityAmount,
    asOfDate: effectiveAsOf,
    scheduleLength: schedule.length,
    paymentEventCount: paymentEvents.length,
    totalInstallments
  };
}

module.exports = {
  buildScheduleFromInvestment,
  derivePaymentLedgerState,
  calculateRDCanonicalValuation
};
