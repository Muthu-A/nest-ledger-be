const rdCanonical = require("./rdCanonicalValuation.service");
const rdPaymentService = require("./rdPayment.service");
const dayjs = require("dayjs");

function buildRDPaymentCapturePreview({ investment, asOfDate = new Date(), paymentEvents = [] } = {}) {
  if (!investment) {
    throw new Error("investment is required");
  }

  const effectiveAsOf = new Date(asOfDate);
  const schedule = rdCanonical.buildScheduleFromInvestment(investment);

  // Build per-installment view
  const installments = schedule.map((s) => {
    const installmentNumber = Number(s.installmentNumber || 0);
    const dueDate = s.dueDate ? new Date(s.dueDate) : null;
    const amountDue = Number(s.amountDue || 0);

    // Determine confirmed amounts from in-memory paymentEvents
    const relatedPayments = (Array.isArray(paymentEvents) ? paymentEvents : [])
      .map(rdPaymentService.normalizeEvent)
      .filter(Boolean)
      .filter((p) => Number(p.installmentNumber || 0) === installmentNumber);

    const netConfirmed = relatedPayments.reduce((sum, ev) => sum + rdPaymentService.getNetEventAmount(ev, effectiveAsOf), 0);
    const confirmedAmount = Number(Math.max(0, netConfirmed).toFixed(2));

    let historicalStatus = "UNKNOWN"; // default when no explicit confirmed cash evidence

    if (dueDate && dueDate.getTime() > effectiveAsOf.getTime()) {
      historicalStatus = "SCHEDULED"; // future installment
    }

    if (relatedPayments.length > 0) {
      // If there are confirmed cash events (excluding schedule-derived) evaluate partial/full
      if (confirmedAmount >= amountDue) {
        historicalStatus = "CONFIRMED";
      } else if (confirmedAmount > 0 && confirmedAmount < amountDue) {
        historicalStatus = "PARTIAL";
      }
    } else {
      // No confirmed payments: keep UNKNOWN for past/due installments (do not mark MISSED)
      if (dueDate && dueDate.getTime() > effectiveAsOf.getTime()) {
        historicalStatus = "SCHEDULED";
      } else {
        historicalStatus = "UNKNOWN";
      }
    }

    return {
      installmentNumber,
      dueDate: dueDate ? dueDate.toISOString().slice(0, 10) : null,
      amountDue,
      historicalStatus,
      confirmedAmount,
      paidDate: relatedPayments.length > 0 ? (relatedPayments[relatedPayments.length - 1].paidDate || null) : null,
      remainingDue: Number(Math.max(0, amountDue - confirmedAmount).toFixed(2))
    };
  });

  const canonical = rdCanonical.calculateRDCanonicalValuation({ investment, asOfDate: effectiveAsOf, paymentEvents });

  return {
    investmentId: investment._id || investment.investmentId || null,
    familyId: investment.familyId || null,
    plannedPrincipal: canonical.plannedPrincipal,
    monthlyInstallment: Number((investment.rd && investment.rd.monthlyInstallment) || 0),
    totalInstallments: Number((investment.rd && investment.rd.totalInstallments) || canonical.totalInstallments || 0),
    startDate: investment.rd && investment.rd.startDate ? new Date(investment.rd.startDate).toISOString().slice(0, 10) : null,
    maturityDate: investment.rd && investment.rd.maturityDate ? new Date(investment.rd.maturityDate).toISOString().slice(0, 10) : null,
    installments,
    summary: {
      asOfDate: effectiveAsOf.toISOString().slice(0, 10),
      actualDeposited: canonical.actualDeposited,
      paidInstallments: canonical.paidInstallments,
      partialInstallments: canonical.partialInstallments,
      missedInstallments: canonical.missedInstallments,
      remainingDue: canonical.remainingDue,
      excessPayment: canonical.excessPayment,
      paymentLedgerState: canonical.paymentLedgerState
    }
  };
}

module.exports = {
  buildRDPaymentCapturePreview
};
