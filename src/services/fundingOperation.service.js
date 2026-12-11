'use strict';

const { isInvestmentFundingEnabled } = require('./investmentFunding.service');

const OPERATION_STATES = Object.freeze({
  PENDING: 'PENDING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED'
});

class InMemoryFundingOperationRepository {
  constructor() {
    this.operations = new Map();
    this.locks = new Map();
    this.reservedByFamilySource = new Map();
  }

  operationKey(familyId, idempotencyKey) {
    if (!familyId || !idempotencyKey) return null;
    return `${String(familyId)}:${String(idempotencyKey)}`;
  }

  get(familyId, idempotencyKey) {
    const key = this.operationKey(familyId, idempotencyKey);
    return key ? this.operations.get(key) || null : null;
  }

  createPending({ familyId, idempotencyKey, operationType, requestedAmountPaise, payloadFingerprint }) {
    const key = this.operationKey(familyId, idempotencyKey);
    if (!key) return null;

    const existing = this.operations.get(key);
    if (existing) {
      if (existing.requestedAmountPaise !== requestedAmountPaise || existing.payloadFingerprint !== payloadFingerprint) {
        const error = new Error('Idempotency key is already used for a different funding request');
        error.code = 'FUNDING_IDEMPOTENCY_REJECTED';
        throw error;
      }
      return existing;
    }

    const operation = {
      key,
      familyId: String(familyId),
      idempotencyKey: String(idempotencyKey),
      operationType,
      requestedAmountPaise,
      payloadFingerprint,
      state: OPERATION_STATES.PENDING,
      investmentId: null,
      ledgerEntryIds: [],
      error: null,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    this.operations.set(key, operation);
    return operation;
  }

  markInvestmentCreated(operation, investmentId) {
    if (!operation) return;
    operation.investmentId = String(investmentId);
    operation.updatedAt = new Date();
  }

  markCompleted(operation, ledgerEntryIds = []) {
    if (!operation) return;
    operation.state = OPERATION_STATES.COMPLETED;
    operation.ledgerEntryIds = ledgerEntryIds.map((entry) => String(entry.entryId || entry._id || entry.id || ''))
      .filter(Boolean);
    operation.error = null;
    operation.updatedAt = new Date();
  }

  markFailed(operation, error) {
    if (!operation) return;
    operation.state = OPERATION_STATES.FAILED;
    operation.error = error && error.message ? String(error.message) : 'Funding operation failed';
    operation.updatedAt = new Date();
  }

  reserveSources(familyId, allocation, availableBySource) {
    const reservations = [];
    for (const line of Array.isArray(allocation) ? allocation : []) {
      const sourceId = String(line.sourceId);
      const key = `${String(familyId)}:${sourceId}`;
      const available = Number(availableBySource && availableBySource[sourceId] != null
        ? availableBySource[sourceId]
        : 100000000000);
      const reserved = Number(this.reservedByFamilySource.get(key) || 0);
      const amountPaise = Number(line.allocatedPaise || 0);
      if (amountPaise > available - reserved) {
        const error = new Error('Funding source balance is no longer available');
        error.code = 'FUNDING_BALANCE_CHANGED';
        throw error;
      }
      reservations.push({ key, amountPaise });
    }

    for (const reservation of reservations) {
      const reserved = Number(this.reservedByFamilySource.get(reservation.key) || 0);
      this.reservedByFamilySource.set(reservation.key, reserved + reservation.amountPaise);
    }
    return reservations;
  }

  releaseSources(familyId, allocation) {
    for (const line of Array.isArray(allocation) ? allocation : []) {
      const key = `${String(familyId)}:${String(line.sourceId)}`;
      const reserved = Number(this.reservedByFamilySource.get(key) || 0);
      this.reservedByFamilySource.set(key, Math.max(0, reserved - Number(line.allocatedPaise || 0)));
    }
  }

  async withFamilyLock(familyId, idempotencyKey, task) {
    const key = this.operationKey(familyId, idempotencyKey) || `family:${String(familyId)}:unknown`;
    const previous = this.locks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    this.locks.set(key, previous.then(() => current));

    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.locks.get(key) === previous.then(() => current)) {
        this.locks.delete(key);
      }
    }
  }
}

function fingerprintPayload(payload) {
  const normalized = {
    familyId: payload && payload.familyId != null ? String(payload.familyId) : null,
    userId: payload && payload.userId != null ? String(payload.userId) : null,
    amountInvested: payload && payload.amountInvested != null ? Number(payload.amountInvested) : null,
    operationType: payload && payload.operationType ? String(payload.operationType) : null,
    sourceId: payload && payload.sourceId != null ? String(payload.sourceId) : null
  };
  return JSON.stringify(normalized);
}

module.exports = {
  OPERATION_STATES,
  InMemoryFundingOperationRepository,
  fingerprintPayload,
  isInvestmentFundingEnabled
};
