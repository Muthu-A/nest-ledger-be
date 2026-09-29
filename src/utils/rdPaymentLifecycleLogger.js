const crypto = require('crypto');

function hashValue(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function sanitizeEvent(eventName, fields = {}) {
  const payload = {
    event: eventName,
    timestamp: new Date().toISOString(),
    requestId: fields.requestId || fields.correlationId || null,
    userId: fields.userId ? String(fields.userId) : null,
    familyId: fields.familyId ? String(fields.familyId) : null,
    investmentId: fields.investmentId ? String(fields.investmentId) : null,
    rdPaymentId: fields.rdPaymentId ? String(fields.rdPaymentId) : null,
    outcome: fields.outcome || null,
    errorCode: fields.errorCode || null,
    finalState: fields.finalState || null,
    idempotencyKeyHash: fields.idempotencyKey ? hashValue(fields.idempotencyKey) : null,
    requestFingerprintHash: fields.requestFingerprint ? hashValue(fields.requestFingerprint) : null
  };

  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== null && value !== undefined));
}

function emitRDPaymentLifecycleEvent(eventName, fields = {}) {
  const safePayload = sanitizeEvent(eventName, fields);
  console.info('[RDPAYMENT_LIFECYCLE]', JSON.stringify(safePayload));
  return safePayload;
}

module.exports = {
  emitRDPaymentLifecycleEvent,
  hashValue,
  sanitizeEvent
};
