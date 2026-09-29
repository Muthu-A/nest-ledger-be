const RDAutoPayAudit = require('../models/RDAutoPayAudit');

function normalizeDateOnly(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) {
    return new Date();
  }

  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function buildAutoPayAuditEntry({
  familyId,
  investmentId,
  installmentNumber,
  dueDate,
  executionDate = new Date(),
  action,
  result,
  amountAttempted = 0,
  amountCaptured = 0,
  paymentId = null,
  automationRunId = null,
  autopayVersion = 0,
  reason = null,
  errorCode = null,
  errorMessage = null
} = {}) {
  const safeExecutionDate = executionDate ? new Date(executionDate) : new Date();

  const normalizedInstallment = installmentNumber == null ? null : Number(installmentNumber);
  const normalizedDueDate = dueDate ? new Date(dueDate) : null;

  return {
    familyId,
    investmentId,
    installmentNumber: normalizedInstallment,
    dueDate: normalizedDueDate,
    executionDate: safeExecutionDate,
    executionDateDateOnly: normalizeDateOnly(safeExecutionDate),
    action,
    result,
    amountAttempted: Number(amountAttempted || 0),
    amountCaptured: Number(amountCaptured || 0),
    paymentId,
    automationRunId,
    autopayVersion: Number(autopayVersion || 0),
    reason,
    errorCode,
    errorMessage
  };
}

async function recordAutoPayAudit(entry) {
  const payload = buildAutoPayAuditEntry(entry);
  return RDAutoPayAudit.create(payload);
}

async function applyAutoPayToggle({
  investment,
  userId,
  enabled,
  executionDate = new Date(),
  reason,
  automationRunId = null,
  action = enabled ? 'AUTOPAY_ENABLED' : 'AUTOPAY_DISABLED',
  result = 'SUCCESS'
} = {}) {
  if (!investment || !investment._id) {
    throw new Error('Investment is required for AutoPay toggle');
  }

  const previousVersion = Number(investment.autopayVersion || 0);
  const nextVersion = previousVersion + 1;
  const safeReason = reason || (enabled ? 'USER_ENABLED' : 'USER_DISABLED');
  const update = {
    autopayEnabled: Boolean(enabled),
    autopayEnabledAt: enabled ? new Date(executionDate) : (investment.autopayEnabledAt || null),
    autopayDisabledAt: enabled ? null : new Date(executionDate),
    autopayUpdatedBy: userId || investment.autopayUpdatedBy || null,
    autopayVersion: nextVersion
  };

  investment.autopayEnabled = update.autopayEnabled;
  investment.autopayEnabledAt = update.autopayEnabledAt;
  investment.autopayDisabledAt = update.autopayDisabledAt;
  investment.autopayUpdatedBy = update.autopayUpdatedBy;
  investment.autopayVersion = nextVersion;

  const auditEntry = buildAutoPayAuditEntry({
    familyId: investment.familyId,
    investmentId: investment._id,
    installmentNumber: null,
    dueDate: null,
    executionDate,
    action,
    result,
    amountAttempted: 0,
    amountCaptured: 0,
    automationRunId,
    autopayVersion: nextVersion,
    reason: safeReason
  });

  const audit = await recordAutoPayAudit(auditEntry);

  return {
    update,
    audit,
    autopayVersion: nextVersion
  };
}

module.exports = {
  normalizeDateOnly,
  buildAutoPayAuditEntry,
  recordAutoPayAudit,
  applyAutoPayToggle
};
