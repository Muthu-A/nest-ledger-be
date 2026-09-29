const dayjs = require("dayjs");
const RDPayment = require('../models/RDPayment');

function safeNumber(value, fallback = 0) {
  const numericValue = Number(value ?? fallback);
  return Number.isFinite(numericValue) ? numericValue : Number(fallback);
}

function asDate(value, fallback = new Date()) {
  const candidate = new Date(value ?? fallback);
  return Number.isNaN(candidate.getTime()) ? new Date(fallback) : candidate;
}

function toPaidDateDateOnly(value) {
  const date = asDate(value, new Date());
  const utcDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  return utcDate;
}

function normalizeEvent(event) {
  if (!event || typeof event !== "object") {
    return null;
  }

  const normalized = {
    ...event,
    installmentNumber: Number(event.installmentNumber ?? event.installment ?? 0),
    amountDue: safeNumber(event.amountDue ?? event.amount ?? 0, 0),
    amountPaid: safeNumber(event.amountPaid ?? event.amount ?? 0, 0),
    paidDate: event.paidDate ?? event.date ?? null,
    dueDate: event.dueDate ?? event.expectedDate ?? null,
    source: event.source ?? "MANUAL",
    status: event.status ?? "PAID"
  };

  if (!normalized.installmentNumber || normalized.installmentNumber <= 0) {
    normalized.installmentNumber = 0;
  }

  return normalized;
}

function getNetEventAmount(event, asOfDate = new Date()) {
  const normalized = normalizeEvent(event);
  if (!normalized) {
    return 0;
  }

  const paidOn = asDate(normalized.paidDate, null);
  if (!normalized.paidDate || Number.isNaN(paidOn.getTime())) {
    return 0;
  }

  const effectiveAsOf = asDate(asOfDate, new Date());
  if (paidOn.getTime() > effectiveAsOf.getTime()) {
    return 0;
  }

  if (normalized.source === "SCHEDULE_DERIVED") {
    return 0;
  }

  let effectiveAmount = 0;

  if (normalized.status === "REFUNDED") {
    effectiveAmount = -safeNumber(normalized.amountPaid, 0);
  } else if (normalized.status === "PARTIAL") {
    effectiveAmount = safeNumber(normalized.amountPaid, 0);
  } else if (normalized.status === "EXTRA") {
    effectiveAmount = safeNumber(normalized.amountPaid, 0);
  } else if (normalized.amountPaid > 0) {
    effectiveAmount = safeNumber(normalized.amountPaid, 0);
  }

  return effectiveAmount;
}

function buildScheduleMap(schedule = []) {
  const map = new Map();
  for (const entry of schedule) {
    const normalized = normalizeEvent(entry);
    if (!normalized) {
      continue;
    }

    const key = Number(normalized.installmentNumber || 0);
    if (!key) {
      continue;
    }

    map.set(key, {
      installmentNumber: key,
      dueDate: normalized.dueDate || null,
      amountDue: safeNumber(normalized.amountDue, 0),
      source: normalized.source || "MANUAL"
    });
  }

  return map;
}

function summarizeRDPayments({ schedule = [], payments = [], asOfDate = new Date() } = {}) {
  const effectiveAsOf = asDate(asOfDate, new Date());
  const normalizedSchedule = Array.isArray(schedule) ? schedule : [];
  const normalizedPayments = Array.isArray(payments) ? payments.map(normalizeEvent).filter(Boolean) : [];
  const scheduleMap = buildScheduleMap(normalizedSchedule);
  const installmentTotals = new Map();

  for (const payment of normalizedPayments) {
    const netAmount = getNetEventAmount(payment, effectiveAsOf);
    const installmentNumber = Number(payment.installmentNumber || 0);
    if (!installmentNumber) {
      continue;
    }

    const current = installmentTotals.get(installmentNumber) || { netConfirmedAmount: 0, events: [] };
    current.netConfirmedAmount = Math.max(0, current.netConfirmedAmount + netAmount);
    current.events.push(payment);
    installmentTotals.set(installmentNumber, current);
  }

  let actualDeposited = 0;
  let paidInstallments = 0;
  let partialInstallments = 0;
  let missedInstallments = 0;
  let remainingDue = 0;
  let excessPayment = 0;
  const installmentStatuses = [];

  for (const entry of normalizedSchedule) {
    const normalizedEntry = normalizeEvent(entry);
    if (!normalizedEntry) {
      continue;
    }

    const installmentNumber = Number(normalizedEntry.installmentNumber || 0);
    if (!installmentNumber) {
      continue;
    }

    const dueDate = normalizedEntry.dueDate ? asDate(normalizedEntry.dueDate) : null;
    const amountDue = safeNumber(normalizedEntry.amountDue, 0);
    const netConfirmedAmount = installmentTotals.get(installmentNumber)?.netConfirmedAmount || 0;
    actualDeposited += netConfirmedAmount;

    if (dueDate && dueDate.getTime() <= effectiveAsOf.getTime()) {
      if (netConfirmedAmount >= amountDue) {
        paidInstallments += 1;
      } else if (netConfirmedAmount > 0 && netConfirmedAmount < amountDue) {
        partialInstallments += 1;
      } else {
        missedInstallments += 1;
      }

      installmentStatuses.push({
        installmentNumber,
        dueDate: dueDate ? dueDate.toISOString() : null,
        amountDue,
        netConfirmedAmount,
        remainingDue: Math.max(0, amountDue - netConfirmedAmount),
        status: netConfirmedAmount >= amountDue ? "PAID" : (netConfirmedAmount > 0 ? "PARTIAL" : "MISSED")
      });
    }
  }

  for (const [installmentNumber, totals] of installmentTotals.entries()) {
    const scheduleEntry = scheduleMap.get(installmentNumber);
    const amountDue = safeNumber(scheduleEntry?.amountDue || 0, 0);
    const netConfirmedAmount = safeNumber(totals.netConfirmedAmount || 0, 0);
    remainingDue += Math.max(0, amountDue - netConfirmedAmount);
    excessPayment += Math.max(0, netConfirmedAmount - amountDue);
  }

  const scheduledPaymentsOnly = normalizedPayments.filter((payment) => payment.source === "SCHEDULE_DERIVED");
  const confirmedCashEvents = normalizedPayments.filter((payment) => payment.source !== "SCHEDULE_DERIVED");
  const netConfirmedPaymentAmount = Math.max(0, confirmedCashEvents.reduce((sum, payment) => sum + getNetEventAmount(payment, effectiveAsOf), 0));

  return {
    actualDeposited: Number(netConfirmedPaymentAmount.toFixed(2)),
    netConfirmedPaymentAmount: Number(netConfirmedPaymentAmount.toFixed(2)),
    paidInstallments,
    partialInstallments,
    missedInstallments,
    remainingDue: Number(remainingDue.toFixed(2)),
    excessPayment: Number(excessPayment.toFixed(2)),
    totalDue: Number(normalizedSchedule.reduce((sum, entry) => sum + safeNumber(normalizeEvent(entry)?.amountDue || 0, 0), 0).toFixed(2)),
    scheduleSize: normalizedSchedule.length,
    paymentEvents: normalizedPayments.length,
    scheduleDerivedEvents: scheduledPaymentsOnly.length,
    installmentStatuses,
    scheduleMap: Object.fromEntries(scheduleMap.entries())
  };
}

function isPotentialDuplicate(candidate, existingEntries = []) {
  if (!Array.isArray(existingEntries)) {
    return false;
  }

  const normalizedCandidate = normalizeEvent(candidate);
  if (!normalizedCandidate) {
    return false;
  }

  if (!normalizedCandidate.investmentId || !normalizedCandidate.installmentNumber || !normalizedCandidate.paidDate) {
    return false;
  }

  return existingEntries.some((entry) => {
    const normalizedEntry = normalizeEvent(entry);
    if (!normalizedEntry) {
      return false;
    }

    if (String(normalizedCandidate.investmentId) !== String(normalizedEntry.investmentId)) {
      return false;
    }

    if (Number(normalizedCandidate.installmentNumber) !== Number(normalizedEntry.installmentNumber)) {
      return false;
    }

    if (!normalizedCandidate.paidDate || !normalizedEntry.paidDate) {
      return false;
    }

    const sameDate = dayjs(asDate(normalizedCandidate.paidDate)).isSame(dayjs(asDate(normalizedEntry.paidDate)), "day");
    const sameAmount = safeNumber(normalizedCandidate.amountPaid, 0) === safeNumber(normalizedEntry.amountPaid, 0);
    const sameStatus = (normalizedCandidate.status || "PAID") === (normalizedEntry.status || "PAID");
    return sameDate && sameAmount && sameStatus;
  });
}

function invalidRequest(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = "INVALID_REQUEST";
  return error;
}

function validateRDPaymentInput({ investment, investmentId, familyId, installmentNumber, dueDate, paidDate, amountDue, amountPaid, status, source, createdBy, notes, existingPayments = [] } = {}) {
  if (!investment && !investmentId) {
    throw invalidRequest("Investment identifier is required");
  }

  const resolvedInvestment = investment || {};
  const assetCategory = String(resolvedInvestment.category || "").toUpperCase();
  const resolvedInvestmentId = String(investmentId || resolvedInvestment._id || resolvedInvestment.investmentId || "");
  const resolvedFamilyId = String(familyId || resolvedInvestment.familyId || "");
  const resolvedAmountDue = safeNumber(amountDue, 0);
  const resolvedAmountPaid = safeNumber(amountPaid, 0);
  const resolvedInstallment = Number(installmentNumber ?? 0);
  const resolvedStatus = String(status || "PAID").toUpperCase();
  const resolvedSource = String(source || "MANUAL").toUpperCase();

  if (!resolvedInvestmentId) {
    throw invalidRequest("investmentId is required");
  }

  if (!resolvedFamilyId) {
    throw invalidRequest("familyId is required");
  }

  if (assetCategory !== "RD") {
    throw invalidRequest("Only RD investments can accept historical RD payment records");
  }

  if (resolvedInvestment.familyId && String(resolvedInvestment.familyId) !== resolvedFamilyId) {
    throw invalidRequest("familyId does not match the investment metadata");
  }

  if (!Number.isInteger(resolvedInstallment) || resolvedInstallment <= 0) {
    throw invalidRequest("installmentNumber must be a positive integer");
  }

  if (resolvedAmountDue < 0 || resolvedAmountPaid < 0) {
    throw invalidRequest("amountDue and amountPaid must be non-negative");
  }

  const parsedDueDate = new Date(dueDate);
  if (!dueDate || Number.isNaN(parsedDueDate.getTime())) {
    throw invalidRequest("dueDate is required and must be a valid date");
  }

  const parsedPaidDate = new Date(paidDate);
  if (!paidDate || Number.isNaN(parsedPaidDate.getTime())) {
    throw invalidRequest("paidDate is required and must be a valid date");
  }

  if (resolvedStatus !== "PAID" && resolvedStatus !== "PARTIAL" && resolvedStatus !== "EXTRA" && resolvedStatus !== "REFUNDED") {
    throw invalidRequest("Unsupported RD payment status");
  }

  if (resolvedSource !== "MANUAL" && resolvedSource !== "IMPORT" && resolvedSource !== "AUTO" && resolvedSource !== "LEGACY" && resolvedSource !== "SCHEDULE_DERIVED") {
    throw invalidRequest("Unsupported RD payment source");
  }

  if (resolvedStatus === "REFUNDED" && resolvedAmountPaid <= 0) {
    throw invalidRequest("Refund events require a positive amountPaid");
  }

  if (resolvedAmountPaid === 0) {
    throw invalidRequest("amountPaid must be greater than zero for a confirmed payment event");
  }

  if (resolvedAmountDue <= 0 && resolvedStatus !== "EXTRA") {
    throw invalidRequest("amountDue must be positive for a confirmed installment payment");
  }

  const paidDateValue = asDate(paidDate);
  const candidate = {
    investmentId: resolvedInvestmentId,
    familyId: resolvedFamilyId,
    installmentNumber: resolvedInstallment,
    dueDate: asDate(dueDate),
    paidDate: paidDateValue,
    paidDateDateOnly: toPaidDateDateOnly(paidDateValue),
    amountDue: resolvedAmountDue,
    amountPaid: resolvedAmountPaid,
    status: resolvedStatus,
    source: resolvedSource,
    notes: notes ?? null,
    createdBy: createdBy ?? null
  };

  if (Array.isArray(existingPayments) && isPotentialDuplicate(candidate, existingPayments)) {
    const duplicateError = new Error("Duplicate payment event detected");
    duplicateError.status = 409;
    duplicateError.code = "DUPLICATE_PAYMENT";
    throw duplicateError;
  }

  return candidate;
}

function createConfirmedPayment({
  investment,
  investmentId,
  familyId,
  installmentNumber,
  dueDate,
  paidDate,
  amountDue,
  amountPaid,
  status = "PAID",
  source = "MANUAL",
  createdBy = null,
  notes = null,
  existingPayments = [],
  persist = null
} = {}) {
  const candidate = validateRDPaymentInput({
    investment,
    investmentId,
    familyId,
    installmentNumber,
    dueDate,
    paidDate,
    amountDue,
    amountPaid,
    status,
    source,
    createdBy,
    notes,
    existingPayments
  });

  const createdPayment = {
    ...candidate,
    _id: candidate.investmentId + ":" + candidate.installmentNumber + ":" + new Date(candidate.paidDate).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  if (typeof persist === "function") {
    const persisted = persist(createdPayment);
    return persisted || createdPayment;
  }

  return createdPayment;
}

async function persistRDPaymentCandidate(candidate) {
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('RDPayment candidate is required');
  }

  try {
    return await RDPayment.create(candidate);
  } catch (error) {
    if (error && (error.code === 11000 || /duplicate key/.test(error.message || ''))) {
      return { duplicate: true, error };
    }
    throw error;
  }
}

function getInstallmentRemainingAmount({
  investment,
  installmentNumber,
  paymentEvents = [],
  asOfDate = new Date()
} = {}) {
  if (!investment || !installmentNumber) {
    return 0;
  }

  const paymentRows = Array.isArray(paymentEvents) ? paymentEvents : [];
  const dueValue = Number(investment?.rd?.monthlyInstallment ?? investment?.monthlyInstallment ?? 0);
  const relevant = paymentRows.filter((payment) => {
    const eventNumber = Number(payment?.installmentNumber ?? payment?.installment ?? 0);
    if (Number(eventNumber) !== Number(installmentNumber)) {
      return false;
    }
    const paidAt = payment?.paidDate ? new Date(payment.paidDate) : null;
    if (!paidAt || Number.isNaN(paidAt.getTime())) {
      return false;
    }
    return paidAt.getTime() <= new Date(asOfDate).getTime();
  });

  const confirmedNet = relevant.reduce((sum, payment) => sum + getNetEventAmount(payment, asOfDate), 0);
  const remaining = Math.max(0, dueValue - confirmedNet);
  return Number(remaining.toFixed(2));
}

module.exports = {
  asDate,
  safeNumber,
  normalizeEvent,
  getNetEventAmount,
  buildScheduleMap,
  summarizeRDPayments,
  isPotentialDuplicate,
  validateRDPaymentInput,
  createConfirmedPayment,
  persistRDPaymentCandidate,
  getInstallmentRemainingAmount
};
