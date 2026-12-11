const { rejectInvalidPaisa } = require('./money');

const ENTRY_TYPES = {
  SOURCE_CREDIT: 'SOURCE_CREDIT',
  SOURCE_CARRY_FORWARD: 'SOURCE_CARRY_FORWARD',
  SOURCE_INVALIDATION: 'SOURCE_INVALIDATION',
  SOURCE_SUPERSESSION: 'SOURCE_SUPERSESSION',
  FUNDING_CONSUMPTION: 'FUNDING_CONSUMPTION',
  NEGATIVE_ADJUSTMENT: 'NEGATIVE_ADJUSTMENT',
  RETURNED_CASH: 'RETURNED_CASH',
  AUDIT: 'AUDIT'
};

function ensureEntryShape(entry) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Ledger entry is required');
  }
  if (!entry.id) {
    throw new Error('Ledger entry id is required');
  }
  if (!entry.familyId) {
    throw new Error('Ledger entry familyId is required');
  }
  if (!entry.entryType || !ENTRY_TYPES[entry.entryType]) {
    throw new Error('Ledger entry type is invalid');
  }

  if (entry.amountPaise === undefined || entry.amountPaise === null) {
    throw new Error('Ledger entry amountPaise is required');
  }
  rejectInvalidPaisa(entry.amountPaise, { allowZero: true });

  if (entry.recordedAt === undefined || entry.recordedAt === null) {
    entry.recordedAt = new Date();
  }

  return {
    ...entry,
    amountPaise: Number(entry.amountPaise),
    recordedAt: new Date(entry.recordedAt)
  };
}

class FundingLedger {
  constructor(entries = []) {
    this.entries = entries.map((entry) => ensureEntryShape(entry));
  }

  append(entry) {
    const normalized = ensureEntryShape(entry);
    this.entries.push(normalized);
    return normalized;
  }

  getSnapshot() {
    return this.entries.map((entry) => ({ ...entry }));
  }

  getTotalForType(entryType) {
    return this.entries
      .filter((entry) => entry.entryType === entryType)
      .reduce((sum, entry) => sum + Number(entry.amountPaise || 0), 0);
  }
}

module.exports = {
  ENTRY_TYPES,
  FundingLedger,
  ensureEntryShape
};
