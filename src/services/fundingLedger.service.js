const FundingLedgerEntryModel = require('../models/FundingLedgerEntry');

const { ENTRY_TYPES } = FundingLedgerEntryModel;

function normalizeFamilyId(familyId) {
  if (familyId === undefined || familyId === null || familyId === '') {
    throw new Error('familyId is required');
  }
  return String(familyId);
}

function normalizeIdempotencyKey(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  return String(value).trim();
}

function validateEntryContract(entry) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Funding ledger entry is required');
  }

  if (!entry.entryType || !ENTRY_TYPES[entry.entryType]) {
    throw new Error('Ledger entry type is invalid');
  }

  if (entry.amountPaise === undefined || entry.amountPaise === null) {
    throw new Error('amountPaise is required');
  }

  if (!Number.isInteger(entry.amountPaise) || entry.amountPaise < 0) {
    throw new Error('amountPaise must be a non-negative integer');
  }

  const requireString = (value, fieldName) => {
    if (value === undefined || value === null || String(value).trim() === '') {
      throw new Error(`${fieldName} is required for ${entry.entryType}`);
    }
  };

  switch (entry.entryType) {
    case ENTRY_TYPES.SOURCE_CREDIT:
      requireString(entry.familyId, 'familyId');
      requireString(entry.sourceId, 'sourceId');
      requireString(entry.sourceLineageId, 'sourceLineageId');
      requireString(entry.sourcePeriod, 'sourcePeriod');
      if (!entry.verifiedSourceStartDate) throw new Error('verifiedSourceStartDate is required for SOURCE_CREDIT');
      if (!entry.approvalTimestamp) throw new Error('approvalTimestamp is required for SOURCE_CREDIT');
      if (!entry.approvedBy) throw new Error('approvedBy is required for SOURCE_CREDIT');
      if (!entry.evidenceReference && !entry.evidenceFingerprint) {
        throw new Error('evidenceReference or evidenceFingerprint is required for SOURCE_CREDIT');
      }
      break;
    case ENTRY_TYPES.SOURCE_CARRY_FORWARD:
      requireString(entry.sourceId, 'sourceId');
      requireString(entry.sourceLineageId, 'sourceLineageId');
      requireString(entry.carriedForwardOfSourceId || entry.relatedEntryIds?.[0], 'carriedForwardOfSourceId');
      if (entry.amountPaise !== 0) throw new Error('SOURCE_CARRY_FORWARD amountPaise must be zero');
      break;
    case ENTRY_TYPES.SOURCE_INVALIDATION:
      if (!entry.invalidatesEntryId && (!Array.isArray(entry.relatedEntryIds) || entry.relatedEntryIds.length === 0)) {
        throw new Error('invalidatesEntryId or relatedEntryIds is required for SOURCE_INVALIDATION');
      }
      break;
    case ENTRY_TYPES.SOURCE_SUPERSESSION:
      if (!entry.supersedesEntryId && (!Array.isArray(entry.relatedEntryIds) || entry.relatedEntryIds.length === 0)) {
        throw new Error('supersedesEntryId or relatedEntryIds is required for SOURCE_SUPERSESSION');
      }
      requireString(entry.replacementSourceId, 'replacementSourceId');
      if (entry.amountPaise !== 0) throw new Error('SOURCE_SUPERSESSION amountPaise must be zero');
      break;
    case ENTRY_TYPES.FUNDING_CONSUMPTION:
      requireString(entry.sourceId, 'sourceId');
      if (!entry.relatedEntryIds?.length && !entry.invalidatesEntryId) {
        throw new Error('relatedEntryIds or invalidatesEntryId is required for FUNDING_CONSUMPTION');
      }
      break;
    case ENTRY_TYPES.NEGATIVE_ADJUSTMENT:
      requireString(entry.sourceId, 'sourceId');
      if (!entry.relatedEntryIds?.length && !entry.invalidatesEntryId) {
        throw new Error('relatedEntryIds or invalidatesEntryId is required for NEGATIVE_ADJUSTMENT');
      }
      break;
    case ENTRY_TYPES.RETURNED_CASH:
      requireString(entry.sourceId, 'sourceId');
      if (!entry.approvalTimestamp) throw new Error('approvalTimestamp is required for RETURNED_CASH');
      if (!entry.approvedBy) throw new Error('approvedBy is required for RETURNED_CASH');
      break;
    case ENTRY_TYPES.AUDIT:
      requireString(entry.auditNote, 'auditNote');
      break;
    default:
      throw new Error(`Unsupported entryType: ${entry.entryType}`);
  }
}

function normalizeEntryForCreate(entry) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Funding ledger entry is required');
  }

  validateEntryContract(entry);

  const normalized = {
    ...entry,
    familyId: normalizeFamilyId(entry.familyId),
    entryId: entry.entryId || `entry-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    idempotencyKey: normalizeIdempotencyKey(entry.idempotencyKey),
    relatedEntryIds: Array.isArray(entry.relatedEntryIds) ? entry.relatedEntryIds.map((id) => String(id)) : []
  };

  const doc = new FundingLedgerEntryModel(normalized);
  const validationError = doc.validateSync();
  if (validationError) {
    throw validationError;
  }

  return doc.toObject({ versionKey: false });
}

function compareEntriesByRecordedAtAndId(a, b) {
  const aRecordedAt = a && a.recordedAt ? new Date(a.recordedAt).getTime() : Number.NEGATIVE_INFINITY;
  const bRecordedAt = b && b.recordedAt ? new Date(b.recordedAt).getTime() : Number.NEGATIVE_INFINITY;

  if (Number.isFinite(aRecordedAt) && Number.isFinite(bRecordedAt) && aRecordedAt !== bRecordedAt) {
    return aRecordedAt - bRecordedAt;
  }

  const aEntryId = a && a.entryId !== undefined && a.entryId !== null ? String(a.entryId) : '';
  const bEntryId = b && b.entryId !== undefined && b.entryId !== null ? String(b.entryId) : '';
  return aEntryId.localeCompare(bEntryId);
}

class FundingLedgerRepository {
  constructor({ model = FundingLedgerEntryModel } = {}) {
    this.model = model;
  }

  async createEntry(entry) {
    const normalized = normalizeEntryForCreate(entry);
    if (normalized.idempotencyKey) {
      const existing = await this.findByIdempotencyKey({ familyId: normalized.familyId, idempotencyKey: normalized.idempotencyKey });
      if (existing) {
        if (String(existing.sourceId) !== String(normalized.sourceId) || String(existing.investmentId || existing.investmentReference || '') !== String(normalized.investmentId || normalized.investmentReference || '') || String(existing.amountPaise || 0) !== String(normalized.amountPaise || 0)) {
          throw new Error('Idempotency key is already used for a different funding request');
        }
        return existing;
      }
    }
    if (this.model && typeof this.model.create === 'function') {
      return this.model.create(normalized);
    }
    return normalized;
  }

  async findByInvestmentReference({ familyId, investmentId, investmentReference } = {}) {
    const targetFamilyId = normalizeFamilyId(familyId);
    const targetInvestmentId = investmentId || investmentReference;
    if (!targetInvestmentId) return [];
    if (!this.model || typeof this.model.find !== 'function') {
      return [];
    }
    const docs = await this.model.find({ familyId: targetFamilyId, $or: [
      { investmentId: String(targetInvestmentId) },
      { investmentReference: String(targetInvestmentId) }
    ] });
    return Array.isArray(docs) ? docs : [];
  }

  async findByIdempotencyKey({ familyId, idempotencyKey } = {}) {
    const targetFamilyId = normalizeFamilyId(familyId);
    const targetKey = normalizeIdempotencyKey(idempotencyKey);
    if (!targetKey) return null;
    if (!this.model || typeof this.model.findOne !== 'function') {
      return null;
    }
    return this.model.findOne({ familyId: targetFamilyId, idempotencyKey: targetKey });
  }

  async findByFamily({ familyId, sort = { recordedAt: 1, entryId: 1 } } = {}) {
    const targetFamilyId = normalizeFamilyId(familyId);
    if (!this.model || typeof this.model.find !== 'function') {
      return [];
    }

    const docs = await this.model.find({ familyId: targetFamilyId });
    if (!Array.isArray(docs)) {
      return [];
    }

    const resolvedSort = sort || { recordedAt: 1, entryId: 1 };
    const sortEntries = (entries) => entries.slice().sort((a, b) => {
      const recordedAtSort = resolvedSort.recordedAt === -1
        ? new Date(b.recordedAt || 0).getTime() - new Date(a.recordedAt || 0).getTime()
        : new Date(a.recordedAt || 0).getTime() - new Date(b.recordedAt || 0).getTime();

      if (recordedAtSort !== 0) {
        return recordedAtSort;
      }

      const entryIdSort = resolvedSort.entryId === -1
        ? String(b.entryId || '').localeCompare(String(a.entryId || ''))
        : String(a.entryId || '').localeCompare(String(b.entryId || ''));

      if (entryIdSort !== 0) {
        return entryIdSort;
      }

      return compareEntriesByRecordedAtAndId(a, b);
    });

    return sortEntries(docs);
  }

  async getSnapshot({ familyId } = {}) {
    const targetFamilyId = normalizeFamilyId(familyId);
    const entries = await this.findByFamily({ familyId: targetFamilyId, sort: { recordedAt: 1, entryId: 1 } });
    const plainEntries = entries.map((entry) => {
      if (entry && typeof entry.toObject === 'function') {
        return entry.toObject({ versionKey: false });
      }
      return entry;
    });
    const orderedEntries = plainEntries.slice().sort(compareEntriesByRecordedAtAndId);
    const invalidatedEntryIds = new Set();
    const supersededSourceIds = new Set();
    const consumedBySourceId = new Map();

    for (const entry of orderedEntries) {
      if (entry.entryType === ENTRY_TYPES.SOURCE_INVALIDATION) {
        for (const entryId of entry.relatedEntryIds || []) invalidatedEntryIds.add(String(entryId));
        if (entry.invalidatesEntryId) invalidatedEntryIds.add(String(entry.invalidatesEntryId));
      }

      if (entry.entryType === ENTRY_TYPES.SOURCE_SUPERSESSION) {
        if (entry.supersedesEntryId) supersededSourceIds.add(String(entry.supersedesEntryId));
        for (const entryId of entry.relatedEntryIds || []) supersededSourceIds.add(String(entryId));
        if (entry.replacementSourceId) supersededSourceIds.delete(String(entry.replacementSourceId));
      }

      if (entry.entryType === ENTRY_TYPES.FUNDING_CONSUMPTION) {
        const sourceId = String(entry.sourceId || '');
        consumedBySourceId.set(sourceId, Number(consumedBySourceId.get(sourceId) || 0) + Number(entry.amountPaise || 0));
      }
    }

    const sources = orderedEntries
      .filter((entry) => entry.entryType === ENTRY_TYPES.SOURCE_CREDIT)
      .filter((entry) => !invalidatedEntryIds.has(String(entry.entryId)))
      .map((entry) => {
        const sourceId = entry.sourceId || null;
        const amountPaise = Number(entry.amountPaise || 0);
        const consumedPaise = consumedBySourceId.get(String(sourceId)) || 0;
        return {
          ...entry,
          sourceId,
          sourcePeriod: entry.sourcePeriod || null,
          amountPaise,
          remainingEligiblePaise: Math.max(0, amountPaise - consumedPaise),
          consumedPaise,
          approvedBy: entry.approvedBy || null,
          supersededBySourceId: supersededSourceIds.has(String(sourceId)) ? 'superseded' : null,
          recordedAt: entry.recordedAt || null
        };
      });

    return {
      familyId: targetFamilyId,
      sources
    };
  }

  async updateEntry() {
    throw new Error('Funding ledger entries are append-only and cannot be updated through this service');
  }

  async deleteEntry() {
    throw new Error('Funding ledger entries are append-only and cannot be deleted through this service');
  }
}

function buildPersistedPreviewSnapshotProvider({ familyId, repository } = {}) {
  if (!familyId) {
    throw new Error('familyId is required for persisted funding preview snapshot provider');
  }

  const resolvedRepository = repository || new FundingLedgerRepository();

  return async function provideSnapshot() {
    const snapshot = await resolvedRepository.getSnapshot({ familyId });
    if (!snapshot || typeof snapshot !== 'object') {
      throw new Error('Persisted funding snapshot could not be resolved');
    }
    return snapshot;
  };
}

module.exports = {
  FundingLedgerRepository,
  ENTRY_TYPES,
  normalizeFamilyId,
  normalizeEntryForCreate,
  buildPersistedPreviewSnapshotProvider
};
