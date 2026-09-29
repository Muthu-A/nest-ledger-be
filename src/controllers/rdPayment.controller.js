const mongoose = require("mongoose");
const Investment = require("../models/Investment");
const FamilyMember = require("../models/FamilyMember");
const RDPayment = require("../models/RDPayment");
const RDPaymentIdempotency = require("../models/RDPaymentIdempotency");
const { getFamilyIdAndVerifyOwnership } = require("../utils/validation");
const rdCanonical = require("../services/rdCanonicalValuation.service");
const rdPaymentPreview = require("../services/rdPaymentPreview.service");
const rdPaymentService = require("../services/rdPayment.service");
const rdPaymentLifecycleLogger = require("../utils/rdPaymentLifecycleLogger");

const VALID_STATUSES = new Set(["PAID", "PARTIAL", "EXTRA", "REFUNDED"]);
const VALID_SOURCES = new Set(["MANUAL", "IMPORT", "AUTO", "LEGACY", "SCHEDULE_DERIVED"]);

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: code,
    message
  });
}

function normalizeStatus(value) {
  return String(value || "").trim().toUpperCase();
}

function safeNumber(value, fallback = 0) {
  const numeric = Number(value ?? fallback);
  return Number.isFinite(numeric) ? numeric : Number(fallback);
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function invalidRequest(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = "INVALID_REQUEST";
  return error;
}

function ensureValidInstallmentNumber(value) {
  const asNumber = Number(value);
  if (!Number.isInteger(asNumber) || asNumber <= 0) {
    throw invalidRequest("installmentNumber must be a positive integer");
  }
  return asNumber;
}

function ensureValidAmount(value, fieldName) {
  const numeric = safeNumber(value, 0);
  if (numeric < 0) {
    throw invalidRequest(`${fieldName} must be non-negative`);
  }
  return numeric;
}

function toISODate(value) {
  const parsed = parseDate(value);
  if (!parsed) return null;
  return parsed.toISOString();
}

function canonicalDateOnly(value) {
  const parsed = parseDate(value);
  if (!parsed) return null;
  return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate())).toISOString();
}

function buildRequestFingerprint({ investmentId, installmentNumber, paidDate, amountPaid, status }) {
  return JSON.stringify({
    investmentId: String(investmentId || ""),
    installmentNumber: Number(installmentNumber || 0),
    paidDate: canonicalDateOnly(paidDate),
    amountPaid: safeNumber(amountPaid, 0),
    status: normalizeStatus(status || "PAID")
  });
}

function extractIdempotencyKey(req) {
  const headers = req?.headers || {};
  const headerValue = req?.get ? req.get("Idempotency-Key") : null;
  const headerFromObject = headers["idempotency-key"] || headers["Idempotency-Key"] || headers.idempotencyKey || headers.IdempotencyKey;
  const bodyValue = req?.body && (req.body.idempotencyKey || req.body.IdempotencyKey || req.body.idempotency_key);
  const raw = String(headerValue ?? headerFromObject ?? bodyValue ?? "").trim();
  if (!raw) {
    throw { status: 400, code: "MISSING_IDEMPOTENCY_KEY", message: "Idempotency-Key header is required" };
  }

  const normalized = raw.toLowerCase();
  if (normalized.length > 128) {
    throw { status: 400, code: "INVALID_IDEMPOTENCY_KEY", message: "Idempotency-Key must be 128 characters or fewer" };
  }

  if (!/^[a-z0-9._:-]+$/.test(normalized)) {
    throw { status: 400, code: "INVALID_IDEMPOTENCY_KEY", message: "Idempotency-Key contains invalid characters" };
  }

  return normalized;
}

function isDuplicateKeyError(error) {
  return !!(error && (error.code === 11000 || /duplicate key/.test(error.message || "")));
}

async function settleIdempotencyRecord({ req, investment, candidate, fingerprint }) {
  const idempotencyKey = extractIdempotencyKey(req);
  const filter = {
    idempotencyKey,
    userId: req.user._id,
    investmentId: investment._id
  };

  const baseRecord = {
    idempotencyKey,
    userId: req.user._id,
    familyId: investment.familyId,
    investmentId: investment._id,
    requestFingerprint: fingerprint,
    finalState: "PENDING",
    createdAt: new Date(),
    expiresAt: null
  };

  let record = await RDPaymentIdempotency.findOne(filter).lean();
  if (!record) {
    try {
      record = await RDPaymentIdempotency.create(baseRecord);
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      record = await RDPaymentIdempotency.findOne(filter).lean();
      if (!record) {
        throw error;
      }
    }
  }

  const recordObject = record && record.toObject ? record.toObject() : record;
  if (recordObject.requestFingerprint && recordObject.requestFingerprint !== fingerprint) {
    await RDPaymentIdempotency.updateOne(
      filter,
      { $set: { finalState: "CONFLICT", responseStatus: 409, responseBody: { error: "IDEMPOTENCY_KEY_CONFLICT", message: "Idempotency key reused with different payload" } } },
      { upsert: false }
    );
    throw { status: 409, code: "IDEMPOTENCY_KEY_CONFLICT", message: "Idempotency key reused with different payload" };
  }

  if (recordObject.finalState === "COMPLETED" && recordObject.rdPaymentId) {
    const original = await RDPayment.findById(recordObject.rdPaymentId).lean();
    if (original) {
      return { replay: true, payment: original, idempotency: recordObject };
    }
  }

  if (recordObject.finalState === "PENDING" && recordObject.rdPaymentId) {
    const original = await RDPayment.findById(recordObject.rdPaymentId).lean();
    if (original) {
      await RDPaymentIdempotency.updateOne({ _id: recordObject._id }, { $set: { finalState: "COMPLETED", responseStatus: 201, rdPaymentId: original._id } });
      return { replay: true, payment: original, idempotency: { ...recordObject, finalState: "COMPLETED", rdPaymentId: original._id } };
    }
  }

  if (recordObject.finalState === "REJECTED" || recordObject.finalState === "CONFLICT") {
    throw { status: 409, code: recordObject.finalState === "CONFLICT" ? "IDEMPOTENCY_KEY_CONFLICT" : "IDEMPOTENCY_REJECTED", message: "Idempotency request cannot be retried with a different payload" };
  }

  const updatedRecord = await RDPaymentIdempotency.findOneAndUpdate(
    filter,
    {
      $set: {
        requestFingerprint: fingerprint,
        familyId: investment.familyId,
        paymentIdentity: `${String(candidate.investmentId)}:${candidate.installmentNumber}:${candidate.paidDateDateOnly ? new Date(candidate.paidDateDateOnly).toISOString() : ""}:${candidate.amountPaid}:${candidate.status}`,
        finalState: "PENDING",
        responseStatus: 0,
        responseBody: null,
        responseBodyHash: null,
        expiresAt: null
      }
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).lean();

  return { replay: false, payment: null, idempotency: updatedRecord };
}

function deriveScheduleValues(investment, body = {}) {
  const schedule = rdCanonical.buildScheduleFromInvestment(investment);
  const installmentNumber = ensureValidInstallmentNumber(body.installmentNumber ?? body.installment ?? 1);
  const scheduleEntry = schedule.find((entry) => Number(entry.installmentNumber) === installmentNumber) || schedule[0] || null;

  if (!scheduleEntry) {
    throw invalidRequest("No valid RD schedule entry found for the requested installment");
  }

  const dueDateValue = scheduleEntry && scheduleEntry.dueDate ? scheduleEntry.dueDate : null;
  const amountDueValue = scheduleEntry ? safeNumber(scheduleEntry.amountDue, 0) : 0;

  if (!dueDateValue) {
    throw invalidRequest("dueDate is required and must be a valid date");
  }

  const parsedDueDate = parseDate(dueDateValue);
  if (!parsedDueDate) {
    throw invalidRequest("dueDate is required and must be a valid date");
  }

  const paidDateValue = body.paidDate || parsedDueDate;
  const parsedPaidDate = parseDate(paidDateValue);
  if (!parsedPaidDate) {
    throw invalidRequest("paidDate is required and must be a valid date");
  }

  return {
    installmentNumber,
    dueDate: parsedDueDate,
    amountDue: ensureValidAmount(amountDueValue, "amountDue"),
    paidDate: parsedPaidDate,
    amountPaid: ensureValidAmount(body.amountPaid, "amountPaid"),
    status: normalizeStatus(body.status || "PAID"),
    source: "MANUAL",
    notes: body.notes ?? null
  };
}

async function requireAuthorizedRD(req) {
  if (!req.user) {
    throw { status: 401, code: "UNAUTHORIZED", message: "Unauthorized" };
  }

  const investmentId = req.params.investmentId;
  if (!investmentId) {
    throw { status: 400, code: "INVALID_REQUEST", message: "investmentId is required" };
  }

  const investment = await Investment.findById(investmentId).lean();
  if (!investment) {
    throw { status: 404, code: "INVESTMENT_NOT_FOUND", message: "Investment not found" };
  }

  if (String(investment.category || "").toUpperCase() !== "RD") {
    throw { status: 400, code: "INVALID_INVESTMENT_TYPE", message: "Investment is not an RD" };
  }

  const familyContext = await getFamilyIdAndVerifyOwnership(req, FamilyMember);
  const userFamilyId = req.user.familyId ? String(req.user.familyId) : null;
  const investmentFamilyId = investment.familyId ? String(investment.familyId) : null;

  if (!investmentFamilyId) {
    throw { status: 403, code: "FORBIDDEN", message: "Investment is not associated with a family" };
  }

  if (familyContext && String(familyContext) !== investmentFamilyId) {
    throw { status: 403, code: "FORBIDDEN", message: "User is not authorized for this family" };
  }

  if (userFamilyId && String(userFamilyId) !== investmentFamilyId) {
    throw { status: 403, code: "FORBIDDEN", message: "User is not authorized for this investment family" };
  }

  const membership = await FamilyMember.findOne({ familyId: investmentFamilyId, userId: req.user._id });
  if (!membership) {
    throw { status: 403, code: "FORBIDDEN", message: "User is not a member of this family" };
  }

  return { investment, membership };
}

function buildSummaryPayload(investment, paymentEvents, asOfDate = new Date()) {
  const summary = rdCanonical.calculateRDCanonicalValuation({
    investment,
    asOfDate: asOfDate || new Date(),
    paymentEvents
  });

  return {
    plannedPrincipal: Number(summary.plannedPrincipal || 0),
    actualDeposited: Number(summary.actualDeposited || 0),
    currentValue: Number(summary.currentValue || 0),
    profitLoss: Number(summary.profitLoss || 0),
    paidInstallments: Number(summary.paidInstallments || 0),
    partialInstallments: Number(summary.partialInstallments || 0),
    missedInstallments: Number(summary.missedInstallments || 0),
    remainingDue: Number(summary.remainingDue || 0),
    excessPayment: Number(summary.excessPayment || 0),
    maturityAmount: Number(summary.maturityAmount || 0),
    paymentLedgerState: summary.paymentLedgerState,
    paymentEventCount: Number(summary.paymentEventCount || 0),
    asOfDate: toISODate(asOfDate || new Date())
  };
}

async function listExistingPayments(investmentId) {
  const rows = await RDPayment.find({ investmentId }).sort({ paidDate: 1, installmentNumber: 1 }).lean();
  return rows.map((row) => ({
    ...row,
    _id: row._id ? String(row._id) : row._id,
    investmentId: row.investmentId ? String(row.investmentId) : row.investmentId,
    familyId: row.familyId ? String(row.familyId) : row.familyId,
    createdBy: row.createdBy ? String(row.createdBy) : row.createdBy,
    dueDate: row.dueDate ? new Date(row.dueDate) : null,
    paidDate: row.paidDate ? new Date(row.paidDate) : null,
    createdAt: row.createdAt ? new Date(row.createdAt) : null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt) : null
  }));
}

async function previewPayment(req, res) {
  try {
    const { investment } = await requireAuthorizedRD(req);
    const paymentEvents = await listExistingPayments(investment._id);
    const body = req.body || {};
    const scheduleCandidate = deriveScheduleValues(investment, body);

    if (!VALID_STATUSES.has(scheduleCandidate.status)) {
      throw invalidRequest("Unsupported RD payment status");
    }

    if (scheduleCandidate.status === "REFUNDED") {
      const membershipRole = (await FamilyMember.findOne({ familyId: investment.familyId, userId: req.user._id }))?.role || "viewer";
      if (!['owner', 'editor'].includes(membershipRole)) {
        return sendError(res, 403, "FORBIDDEN", "Refunds require owner/editor permissions");
      }
    }

    const candidate = {
      investmentId: String(investment._id),
      familyId: String(investment.familyId),
      installmentNumber: scheduleCandidate.installmentNumber,
      dueDate: scheduleCandidate.dueDate,
      paidDate: scheduleCandidate.paidDate,
      amountDue: scheduleCandidate.amountDue,
      amountPaid: scheduleCandidate.amountPaid,
      status: scheduleCandidate.status,
      source: "MANUAL",
      notes: scheduleCandidate.notes,
      createdBy: req.user._id
    };

    const effectiveAsOfDate = req.body?.asOfDate ? new Date(req.body.asOfDate) : (candidate.paidDate || new Date());

    const preview = rdPaymentPreview.buildRDPaymentCapturePreview({
      investment,
      asOfDate: effectiveAsOfDate,
      paymentEvents: [...paymentEvents, candidate]
    });

    const warnings = [];
    if (candidate.amountPaid > candidate.amountDue && candidate.status !== "REFUNDED") {
      warnings.push("amountPaid exceeds amountDue; excess amount will be treated as excessPayment");
    }
    if (candidate.paidDate.getTime() > candidate.dueDate.getTime()) {
      warnings.push("paidDate is after dueDate; payment is treated as late");
    }

    return res.status(200).json({
      success: true,
      preview,
      warnings
    });
  } catch (error) {
    const err = error && error.status ? error : { status: 500, code: "SERVER_ERROR", message: error?.message || "Unexpected server error" };
    if (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 400 || err.status === 409 || err.status === 422) {
      return sendError(res, err.status, err.code || "ERROR", err.message || "Request failed");
    }
    console.error("[rdPayment.preview]", err);
    return sendError(res, 500, "SERVER_ERROR", "Unexpected server error");
  }
}

async function confirmPayment(req, res) {
  try {
    const requestId = req?.headers?.['x-request-id'] || req?.id || `rd-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const { investment, membership } = await requireAuthorizedRD(req);
    const body = req.body || {};
    const membershipRole = membership?.role || "viewer";

    const paymentEvents = await listExistingPayments(investment._id);
    const scheduleCandidate = deriveScheduleValues(investment, body);

    if (!VALID_STATUSES.has(scheduleCandidate.status)) {
      rdPaymentLifecycleLogger.emitRDPaymentLifecycleEvent('PAYMENT_VALIDATION_FAILED', {
        requestId,
        userId: req.user?._id,
        familyId: investment?.familyId,
        investmentId: investment?._id,
        outcome: 'FAILED',
        errorCode: 'INVALID_REQUEST'
      });
      throw invalidRequest("Unsupported RD payment status");
    }

    if (!['owner', 'editor'].includes(membershipRole)) {
      rdPaymentLifecycleLogger.emitRDPaymentLifecycleEvent('PAYMENT_AUTHORIZATION_DENIED', {
        requestId,
        userId: req.user?._id,
        familyId: investment?.familyId,
        investmentId: investment?._id,
        outcome: 'DENIED',
        errorCode: 'FORBIDDEN'
      });
      return sendError(res, 403, "FORBIDDEN", "Payment creation requires owner/editor permissions");
    }

    if (scheduleCandidate.status === "REFUNDED") {
      if (!['owner', 'editor'].includes(membershipRole)) {
        rdPaymentLifecycleLogger.emitRDPaymentLifecycleEvent('PAYMENT_AUTHORIZATION_DENIED', {
          requestId,
          userId: req.user?._id,
          familyId: investment?.familyId,
          investmentId: investment?._id,
          outcome: 'DENIED',
          errorCode: 'FORBIDDEN'
        });
        return sendError(res, 403, "FORBIDDEN", "Refunds require owner/editor permissions");
      }
    }

    const candidate = rdPaymentService.validateRDPaymentInput({
      investment,
      investmentId: String(investment._id),
      familyId: String(investment.familyId),
      installmentNumber: scheduleCandidate.installmentNumber,
      dueDate: scheduleCandidate.dueDate,
      paidDate: scheduleCandidate.paidDate,
      amountDue: scheduleCandidate.amountDue,
      amountPaid: scheduleCandidate.amountPaid,
      status: scheduleCandidate.status,
      source: "MANUAL",
      createdBy: req.user._id,
      notes: scheduleCandidate.notes,
      existingPayments: paymentEvents
    });

    const idempotencyKey = extractIdempotencyKey(req);
    const requestFingerprint = buildRequestFingerprint({
      investmentId: candidate.investmentId,
      installmentNumber: candidate.installmentNumber,
      paidDate: candidate.paidDate,
      amountPaid: candidate.amountPaid,
      status: candidate.status
    });

    const idempotencyFilter = {
      idempotencyKey,
      userId: req.user._id,
      investmentId: investment._id
    };

    const existingIdempotencyRecord = await RDPaymentIdempotency.findOne(idempotencyFilter).lean();
    if (existingIdempotencyRecord) {
      rdPaymentLifecycleLogger.emitRDPaymentLifecycleEvent(existingIdempotencyRecord.finalState === 'COMPLETED' ? 'IDEMPOTENCY_REPLAY' : 'IDEMPOTENCY_PENDING', {
        requestId,
        userId: req.user?._id,
        familyId: investment?.familyId,
        investmentId: investment?._id,
        rdPaymentId: existingIdempotencyRecord.rdPaymentId,
        outcome: existingIdempotencyRecord.finalState === 'COMPLETED' ? 'REPLAY' : 'PENDING',
        finalState: existingIdempotencyRecord.finalState,
        idempotencyKey: idempotencyKey,
        requestFingerprint
      });
      if (existingIdempotencyRecord.requestFingerprint && existingIdempotencyRecord.requestFingerprint !== requestFingerprint) {
        await RDPaymentIdempotency.updateOne(idempotencyFilter, { $set: { finalState: "CONFLICT", responseStatus: 409, responseBody: { error: "IDEMPOTENCY_KEY_CONFLICT", message: "Idempotency key reused with different payload" } } });
        rdPaymentLifecycleLogger.emitRDPaymentLifecycleEvent('IDEMPOTENCY_CONFLICT', {
          requestId,
          userId: req.user?._id,
          familyId: investment?.familyId,
          investmentId: investment?._id,
          outcome: 'CONFLICT',
          errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
          finalState: 'CONFLICT',
          idempotencyKey: idempotencyKey,
          requestFingerprint
        });
        throw { status: 409, code: "IDEMPOTENCY_KEY_CONFLICT", message: "Idempotency key reused with different payload" };
      }

      if (existingIdempotencyRecord.finalState === "COMPLETED" && existingIdempotencyRecord.rdPaymentId) {
        const originalPayment = await RDPayment.findById(existingIdempotencyRecord.rdPaymentId).lean();
        if (originalPayment) {
          const refreshedEvents = await listExistingPayments(investment._id);
          const rdSummary = buildSummaryPayload(investment, refreshedEvents, new Date(originalPayment.paidDate || Date.now()));
          const paymentPayload = originalPayment;
          if (paymentPayload.dueDate) paymentPayload.dueDate = new Date(paymentPayload.dueDate).toISOString();
          if (paymentPayload.paidDate) paymentPayload.paidDate = new Date(paymentPayload.paidDate).toISOString();
          if (paymentPayload.createdAt) paymentPayload.createdAt = new Date(paymentPayload.createdAt).toISOString();
          if (paymentPayload.updatedAt) paymentPayload.updatedAt = new Date(paymentPayload.updatedAt).toISOString();
          return res.status(200).json({ success: true, payment: paymentPayload, rdSummary, idempotent: true });
        }
      }

      if (existingIdempotencyRecord.finalState === "PENDING" && existingIdempotencyRecord.rdPaymentId) {
        const originalPayment = await RDPayment.findById(existingIdempotencyRecord.rdPaymentId).lean();
        if (originalPayment) {
          await RDPaymentIdempotency.updateOne(idempotencyFilter, {
            $set: {
              finalState: "COMPLETED",
              responseStatus: 200,
              responseBody: { payment: originalPayment },
              responseBodyHash: requestFingerprint,
              rdPaymentId: originalPayment._id
            }
          });
          const refreshedEvents = await listExistingPayments(investment._id);
          const rdSummary = buildSummaryPayload(investment, refreshedEvents, new Date(originalPayment.paidDate || Date.now()));
          const paymentPayload = originalPayment;
          if (paymentPayload.dueDate) paymentPayload.dueDate = new Date(paymentPayload.dueDate).toISOString();
          if (paymentPayload.paidDate) paymentPayload.paidDate = new Date(paymentPayload.paidDate).toISOString();
          if (paymentPayload.createdAt) paymentPayload.createdAt = new Date(paymentPayload.createdAt).toISOString();
          if (paymentPayload.updatedAt) paymentPayload.updatedAt = new Date(paymentPayload.updatedAt).toISOString();
          return res.status(200).json({ success: true, payment: paymentPayload, rdSummary, idempotent: true });
        }
      }
    }

    try {
      await RDPaymentIdempotency.create({
        ...idempotencyFilter,
        familyId: investment.familyId,
        requestFingerprint,
        paymentIdentity: `${String(candidate.investmentId)}:${candidate.installmentNumber}:${candidate.paidDateDateOnly ? new Date(candidate.paidDateDateOnly).toISOString() : ""}:${candidate.amountPaid}:${candidate.status}`,
        responseStatus: 0,
        responseBody: null,
        responseBodyHash: null,
        finalState: "PENDING",
        rdPaymentId: null,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      });
      rdPaymentLifecycleLogger.emitRDPaymentLifecycleEvent('IDEMPOTENCY_PENDING', {
        requestId,
        userId: req.user?._id,
        familyId: investment?.familyId,
        investmentId: investment?._id,
        outcome: 'PENDING',
        errorCode: null,
        finalState: 'PENDING',
        idempotencyKey: idempotencyKey,
        requestFingerprint
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const rerunRecord = await RDPaymentIdempotency.findOne(idempotencyFilter).lean();
        if (rerunRecord && rerunRecord.requestFingerprint === requestFingerprint && rerunRecord.finalState === "COMPLETED" && rerunRecord.rdPaymentId) {
          const originalPayment = await RDPayment.findById(rerunRecord.rdPaymentId).lean();
          if (originalPayment) {
            const refreshedEvents = await listExistingPayments(investment._id);
            const rdSummary = buildSummaryPayload(investment, refreshedEvents, new Date(originalPayment.paidDate || Date.now()));
            const paymentPayload = originalPayment;
            if (paymentPayload.dueDate) paymentPayload.dueDate = new Date(paymentPayload.dueDate).toISOString();
            if (paymentPayload.paidDate) paymentPayload.paidDate = new Date(paymentPayload.paidDate).toISOString();
            if (paymentPayload.createdAt) paymentPayload.createdAt = new Date(paymentPayload.createdAt).toISOString();
            if (paymentPayload.updatedAt) paymentPayload.updatedAt = new Date(paymentPayload.updatedAt).toISOString();
            return res.status(200).json({ success: true, payment: paymentPayload, rdSummary, idempotent: true });
          }
        }
      }
      throw error;
    }

    let createdPayment;
    try {
      createdPayment = await RDPayment.create(candidate);
      await RDPaymentIdempotency.updateOne(
        { idempotencyKey, userId: req.user._id, investmentId: investment._id },
        {
          $set: {
            finalState: 'COMPLETED',
            rdPaymentId: createdPayment._id,
            responseStatus: 201,
            responseBody: { payment: createdPayment.toObject ? createdPayment.toObject() : createdPayment },
            responseBodyHash: requestFingerprint,
            paymentIdentity: `${String(candidate.investmentId)}:${candidate.installmentNumber}:${candidate.paidDateDateOnly ? new Date(candidate.paidDateDateOnly).toISOString() : ''}:${candidate.amountPaid}:${candidate.status}`,
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
          }
        }
      );
      rdPaymentLifecycleLogger.emitRDPaymentLifecycleEvent('PAYMENT_CREATED', {
        requestId,
        userId: req.user?._id,
        familyId: investment?.familyId,
        investmentId: investment?._id,
        rdPaymentId: createdPayment?._id,
        outcome: 'CREATED',
        finalState: 'COMPLETED',
        idempotencyKey: idempotencyKey,
        requestFingerprint
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const existing = await RDPayment.findOne({
          investmentId: candidate.investmentId,
          installmentNumber: candidate.installmentNumber,
          paidDateDateOnly: candidate.paidDateDateOnly,
          amountPaid: candidate.amountPaid,
          status: candidate.status
        }).lean();

        if (existing) {
          await RDPaymentIdempotency.updateOne(
            { idempotencyKey, userId: req.user._id, investmentId: investment._id },
            {
              $set: {
                finalState: 'COMPLETED',
                rdPaymentId: existing._id,
                responseStatus: 200,
                responseBody: { payment: existing },
                responseBodyHash: requestFingerprint,
                paymentIdentity: `${String(candidate.investmentId)}:${candidate.installmentNumber}:${candidate.paidDateDateOnly ? new Date(candidate.paidDateDateOnly).toISOString() : ''}:${candidate.amountPaid}:${candidate.status}`,
                expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
              }
            }
          );
          rdPaymentLifecycleLogger.emitRDPaymentLifecycleEvent('PAYMENT_DUPLICATE', {
            requestId,
            userId: req.user?._id,
            familyId: investment?.familyId,
            investmentId: investment?._id,
            rdPaymentId: existing?._id,
            outcome: 'DUPLICATE',
            errorCode: 'DUPLICATE_PAYMENT',
            finalState: 'COMPLETED',
            idempotencyKey: idempotencyKey,
            requestFingerprint
          });

          const refreshedEvents = await listExistingPayments(investment._id);
          const rdSummary = buildSummaryPayload(investment, refreshedEvents, candidate.paidDate || new Date());
          const paymentPayload = existing;
          if (paymentPayload.dueDate) paymentPayload.dueDate = new Date(paymentPayload.dueDate).toISOString();
          if (paymentPayload.paidDate) paymentPayload.paidDate = new Date(paymentPayload.paidDate).toISOString();
          if (paymentPayload.createdAt) paymentPayload.createdAt = new Date(paymentPayload.createdAt).toISOString();
          if (paymentPayload.updatedAt) paymentPayload.updatedAt = new Date(paymentPayload.updatedAt).toISOString();
          return res.status(200).json({ success: true, payment: paymentPayload, rdSummary, idempotent: true });
        }
      }
      throw error;
    }

    const refreshedEvents = await listExistingPayments(investment._id);
    const rdSummary = buildSummaryPayload(investment, refreshedEvents, candidate.paidDate || new Date());

    const paymentPayload = createdPayment.toObject ? createdPayment.toObject() : createdPayment;
    if (paymentPayload.dueDate) paymentPayload.dueDate = new Date(paymentPayload.dueDate).toISOString();
    if (paymentPayload.paidDate) paymentPayload.paidDate = new Date(paymentPayload.paidDate).toISOString();
    if (paymentPayload.createdAt) paymentPayload.createdAt = new Date(paymentPayload.createdAt).toISOString();
    if (paymentPayload.updatedAt) paymentPayload.updatedAt = new Date(paymentPayload.updatedAt).toISOString();

    return res.status(201).json({ success: true, payment: paymentPayload, rdSummary, idempotent: false });
  } catch (error) {
    const err = error && error.status ? error : { status: 500, code: "SERVER_ERROR", message: error?.message || "Unexpected server error" };
    if (isDuplicateKeyError(error)) {
      if (/rdpayments/i.test(error.message || "")) {
        return sendError(res, 409, "DUPLICATE_PAYMENT", "Duplicate payment event detected");
      }
      if (/rdpaymentidempotencies/i.test(error.message || "")) {
        return sendError(res, 409, "IDEMPOTENCY_KEY_CONFLICT", "Idempotency key reused with different payload");
      }
    }
    if (error && error.message && /Duplicate payment event detected/.test(error.message)) {
      return sendError(res, 409, "DUPLICATE_PAYMENT", "Duplicate payment event detected");
    }
    if (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 400 || err.status === 409 || err.status === 422) {
      return sendError(res, err.status, err.code || "ERROR", err.message || "Request failed");
    }
    console.error("[rdPayment.confirm]", err);
    return sendError(res, 500, "SERVER_ERROR", "Unexpected server error");
  }
}

async function listPayments(req, res) {
  try {
    const { investment } = await requireAuthorizedRD(req);
    const asOfDate = parseDate(req.query?.asOfDate) || new Date();
    const paymentEvents = await listExistingPayments(investment._id);
    const summary = buildSummaryPayload(investment, paymentEvents, asOfDate);

    return res.status(200).json({
      success: true,
      payments: paymentEvents,
      summary
    });
  } catch (error) {
    const err = error && error.status ? error : { status: 500, code: "SERVER_ERROR", message: error?.message || "Unexpected server error" };
    if (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 400 || err.status === 409 || err.status === 422) {
      return sendError(res, err.status, err.code || "ERROR", err.message || "Request failed");
    }
    console.error("[rdPayment.list]", err);
    return sendError(res, 500, "SERVER_ERROR", "Unexpected server error");
  }
}

async function getSummary(req, res) {
  try {
    const { investment } = await requireAuthorizedRD(req);
    const asOfDate = parseDate(req.query?.asOfDate) || new Date();
    const paymentEvents = await listExistingPayments(investment._id);
    const summary = buildSummaryPayload(investment, paymentEvents, asOfDate);

    return res.status(200).json({
      success: true,
      summary
    });
  } catch (error) {
    const err = error && error.status ? error : { status: 500, code: "SERVER_ERROR", message: error?.message || "Unexpected server error" };
    if (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 400 || err.status === 409 || err.status === 422) {
      return sendError(res, err.status, err.code || "ERROR", err.message || "Request failed");
    }
    console.error("[rdPayment.summary]", err);
    return sendError(res, 500, "SERVER_ERROR", "Unexpected server error");
  }
}

module.exports = {
  previewPayment,
  confirmPayment,
  listPayments,
  getSummary,
  requireAuthorizedRD,
  deriveScheduleValues,
  buildSummaryPayload
};
