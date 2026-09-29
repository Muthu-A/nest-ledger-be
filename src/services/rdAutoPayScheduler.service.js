const crypto = require('crypto');
const Investment = require('../models/Investment');
const RDPayment = require('../models/RDPayment');
const RDAutoPayAudit = require('../models/RDAutoPayAudit');
const rdCanonical = require('./rdCanonicalValuation.service');
const rdPaymentService = require('./rdPayment.service');
const rdAutoPayAuditService = require('./rdAutoPayAudit.service');

const IST_TIMEZONE = 'Asia/Kolkata';

function randomRunId(prefix = 'rd-autopay') {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

function getIstDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const parts = formatter.formatToParts(date);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }

  return {
    year: Number(map.year || 0),
    month: Number(map.month || 1),
    day: Number(map.day || 1)
  };
}

function asIstDateKey(date = new Date()) {
  const { year, month, day } = getIstDateParts(date);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseBusinessDateKey(key) {
  if (!key) return null;
  const [year, month, day] = String(key).split('-').map(Number);
  if (!year || !month || !day) return null;
  return new Date(Date.UTC(year, month - 1, day));
}

function getBusinessDateFor(date = new Date()) {
  return parseBusinessDateKey(asIstDateKey(date));
}

function getActivationDateKey(investment) {
  if (!investment || !investment.autopayEnabledAt) {
    return null;
  }
  return asIstDateKey(new Date(investment.autopayEnabledAt));
}

function isBeforeActivation({ dueDate, activationDateKey }) {
  if (!activationDateKey) {
    return false;
  }
  const dueKey = asIstDateKey(dueDate);
  return dueKey < activationDateKey;
}

function isFutureInstallment({ dueDate, businessDateKey }) {
  return asIstDateKey(dueDate) > businessDateKey;
}

function isEligibleInstallment({ entry, businessDateKey, activationDateKey }) {
  if (!entry || !entry.dueDate) {
    return false;
  }
  const dueKey = asIstDateKey(entry.dueDate);
  if (dueKey > businessDateKey) {
    return false;
  }
  if (activationDateKey && dueKey < activationDateKey) {
    return false;
  }
  return true;
}

function resolveSystemUserId(investment) {
  if (investment && investment.autopayUpdatedBy) {
    return investment.autopayUpdatedBy;
  }
  if (investment && investment.userId) {
    return investment.userId;
  }
  return process.env.AUTOPAY_SYSTEM_USER_ID || null;
}

function getScheduleEntryByInstallment(scheduleEntries, installmentNumber) {
  return scheduleEntries.find((entry) => Number(entry.installmentNumber) === Number(installmentNumber)) || null;
}

function normalizePaymentEvent(event) {
  if (!event) return null;
  return {
    ...event,
    installmentNumber: Number(event.installmentNumber ?? event.installment ?? 0),
    amountDue: Number(event.amountDue ?? event.amount ?? 0),
    amountPaid: Number(event.amountPaid ?? event.amount ?? 0),
    paidDate: event.paidDate ? new Date(event.paidDate) : null,
    source: event.source || 'MANUAL',
    status: event.status || 'PAID'
  };
}

function getInstallmentRemainingAmount({ entry, paymentEvents = [], asOfDate = new Date() } = {}) {
  if (!entry) {
    return 0;
  }

  const amountDue = Number(entry.amountDue || 0);
  const installmentNumber = Number(entry.installmentNumber || 0);
  if (!installmentNumber) {
    return 0;
  }

  const relevant = (paymentEvents || []).filter((event) => {
    const normalized = normalizePaymentEvent(event);
    if (!normalized) return false;
    if (Number(normalized.installmentNumber) !== installmentNumber) return false;
    if (!normalized.paidDate || Number.isNaN(normalized.paidDate.getTime())) return false;
    if (normalized.paidDate.getTime() > new Date(asOfDate).getTime()) return false;
    if (normalized.source === 'SCHEDULE_DERIVED') return false;
    return true;
  });

  const confirmedNet = relevant.reduce((sum, event) => sum + rdPaymentService.getNetEventAmount(event, asOfDate), 0);
  return Math.max(0, Number((amountDue - confirmedNet).toFixed(2)));
}

async function createAuditRecord({
  investment,
  action,
  result,
  reason,
  amountAttempted = 0,
  amountCaptured = 0,
  paymentId = null,
  automationRunId,
  errorCode = null,
  errorMessage = null,
  installmentNumber = null,
  dueDate = null,
  executionDate = new Date(),
  autopayVersion = 0
}) {
  const entry = rdAutoPayAuditService.buildAutoPayAuditEntry({
    familyId: investment && investment.familyId,
    investmentId: investment && investment._id,
    installmentNumber,
    dueDate,
    executionDate,
    action,
    result,
    amountAttempted,
    amountCaptured,
    paymentId,
    automationRunId,
    autopayVersion,
    reason,
    errorCode,
    errorMessage
  });

  return RDAutoPayAudit.create(entry);
}

async function persistPaymentThroughService({ candidate, automationRunId, investment }) {
  const persisted = await rdPaymentService.persistRDPaymentCandidate(candidate);
  if (persisted && persisted.duplicate === true) {
    return { duplicate: true, persisted: null, error: persisted.error };
  }

  return { duplicate: false, persisted };
}

async function runRDAutoPayScheduler({
  now = new Date(),
  runId = randomRunId(),
  InvestmentModel = Investment,
  RDPaymentModel = RDPayment,
  AuditModel = RDAutoPayAudit
} = {}) {
  const businessDateKey = asIstDateKey(now);
  const investments = await InvestmentModel.find({
    category: 'RD',
    autopayEnabled: true,
    isDeleted: false
  }).lean();

  const results = [];

  for (const investment of investments) {
    const paymentEvents = await RDPaymentModel.find({ investmentId: investment._id }).sort({ paidDate: 1, installmentNumber: 1 }).lean();
    const schedule = rdCanonical.buildScheduleFromInvestment(investment);
    const activationDateKey = getActivationDateKey(investment);

    for (const entry of schedule) {
      const dueDate = entry && entry.dueDate ? new Date(entry.dueDate) : null;
      if (!dueDate || Number.isNaN(dueDate.getTime())) {
        continue;
      }

      const dueKey = asIstDateKey(dueDate);
      if (dueKey > businessDateKey) {
        continue;
      }
      if (activationDateKey && dueKey < activationDateKey) {
        await createAuditRecord({
          investment,
          action: 'SKIPPED',
          result: 'SKIPPED',
          reason: 'HISTORICAL_BEFORE_AUTOPAY',
          amountAttempted: 0,
          amountCaptured: 0,
          automationRunId: runId,
          installmentNumber: Number(entry.installmentNumber || 0),
          dueDate,
          executionDate: now,
          autopayVersion: Number(investment.autopayVersion || 0)
        });
        continue;
      }

      const remainingAmount = getInstallmentRemainingAmount({
        entry,
        paymentEvents,
        asOfDate: now
      });

      if (remainingAmount <= 0) {
        await createAuditRecord({
          investment,
          action: 'SKIPPED',
          result: 'SKIPPED',
          reason: 'ALREADY_SATISFIED',
          amountAttempted: 0,
          amountCaptured: 0,
          automationRunId: runId,
          installmentNumber: Number(entry.installmentNumber || 0),
          dueDate,
          executionDate: now,
          autopayVersion: Number(investment.autopayVersion || 0)
        });
        continue;
      }

      const systemUserId = resolveSystemUserId(investment);
      const candidate = rdPaymentService.validateRDPaymentInput({
        investment,
        investmentId: investment._id,
        familyId: investment.familyId,
        installmentNumber: entry.installmentNumber,
        dueDate: entry.dueDate,
        paidDate: now,
        amountDue: Number(entry.amountDue || 0),
        amountPaid: remainingAmount,
        status: 'PAID',
        source: 'AUTO',
        createdBy: systemUserId,
        notes: 'AutoPay scheduled capture',
        existingPayments: paymentEvents
      });

      await createAuditRecord({
        investment,
        action: 'CAPTURE_ATTEMPT',
        result: 'SUCCESS',
        reason: 'CAPTURE_REQUESTED',
        amountAttempted: Number(candidate.amountPaid || 0),
        amountCaptured: 0,
        automationRunId: runId,
        installmentNumber: Number(candidate.installmentNumber || 0),
        dueDate: candidate.dueDate,
        executionDate: now,
        autopayVersion: Number(investment.autopayVersion || 0)
      });

      const { duplicate, persisted } = await persistPaymentThroughService({
        candidate,
        automationRunId: runId,
        investment
      });

      if (duplicate) {
        await createAuditRecord({
          investment,
          action: 'SKIPPED',
          result: 'DUPLICATE',
          reason: 'DUPLICATE_PAYMENT',
          amountAttempted: Number(candidate.amountPaid || 0),
          amountCaptured: 0,
          paymentId: null,
          automationRunId: runId,
          installmentNumber: Number(candidate.installmentNumber || 0),
          dueDate: candidate.dueDate,
          executionDate: now,
          autopayVersion: Number(investment.autopayVersion || 0)
        });
        results.push({ investmentId: investment._id, installmentNumber: candidate.installmentNumber, status: 'duplicate' });
        continue;
      }

      const paymentDoc = persisted && persisted.toObject ? persisted.toObject() : persisted;
      await createAuditRecord({
        investment,
        action: 'CAPTURED',
        result: 'SUCCESS',
        reason: 'CAPTURE_SUCCESS',
        amountAttempted: Number(candidate.amountPaid || 0),
        amountCaptured: Number(paymentDoc.amountPaid || candidate.amountPaid || 0),
        paymentId: paymentDoc && paymentDoc._id,
        automationRunId: runId,
        installmentNumber: Number(candidate.installmentNumber || 0),
        dueDate: candidate.dueDate,
        executionDate: now,
        autopayVersion: Number(investment.autopayVersion || 0)
      });

      results.push({
        investmentId: investment._id,
        installmentNumber: candidate.installmentNumber,
        paymentId: paymentDoc && paymentDoc._id,
        amountPaid: candidate.amountPaid,
        status: 'captured'
      });
    }
  }

  return {
    runId,
    businessDateKey,
    results,
    investmentCount: investments.length
  };
}

module.exports = {
  randomRunId,
  getIstDateParts,
  asIstDateKey,
  getBusinessDateFor,
  getActivationDateKey,
  isBeforeActivation,
  isFutureInstallment,
  isEligibleInstallment,
  getInstallmentRemainingAmount,
  createAuditRecord,
  runRDAutoPayScheduler
};
