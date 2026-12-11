const mongoose = require('mongoose');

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

const fundingLedgerEntrySchema = new mongoose.Schema(
  {
    entryId: {
      type: String,
      required: true,
      trim: true,
      unique: true,
      index: true
    },
    familyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Family',
      required: true,
      index: true
    },
    entryType: {
      type: String,
      required: true,
      enum: Object.values(ENTRY_TYPES),
      index: true
    },
    amountPaise: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator(value) {
          return Number.isInteger(value);
        },
        message: 'amountPaise must be an integer paise value'
      }
    },
    sourceId: {
      type: String,
      trim: true,
      default: null,
      index: true
    },
    sourceLineageId: {
      type: String,
      trim: true,
      default: null,
      index: true
    },
    sourcePeriod: {
      type: String,
      trim: true,
      match: /^\d{4}-\d{2}$/,
      default: null,
      index: true
    },
    verifiedSourceStartDate: {
      type: Date,
      default: null
    },
    evidenceReference: {
      type: String,
      trim: true,
      default: null
    },
    evidenceFingerprint: {
      type: String,
      trim: true,
      default: null
    },
    approvalTimestamp: {
      type: Date,
      default: null
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    effectiveDate: {
      type: Date,
      default: null
    },
    recordedAt: {
      type: Date,
      default: Date.now,
      required: true,
      index: true
    },
    relatedEntryIds: {
      type: [String],
      default: []
    },
    invalidatesEntryId: {
      type: String,
      trim: true,
      default: null
    },
    supersedesEntryId: {
      type: String,
      trim: true,
      default: null
    },
    replacementSourceId: {
      type: String,
      trim: true,
      default: null
    },
    carriedForwardOfSourceId: {
      type: String,
      trim: true,
      default: null
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: null,
      index: true,
      sparse: true
    },
    auditNote: {
      type: String,
      trim: true,
      default: null
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  {
    collection: 'funding_ledger_entries',
    timestamps: false
  }
);

fundingLedgerEntrySchema.index({ familyId: 1, idempotencyKey: 1 }, { unique: true, sparse: true });
fundingLedgerEntrySchema.index({ familyId: 1, entryType: 1, recordedAt: 1, entryId: 1 });
fundingLedgerEntrySchema.index({ familyId: 1, sourceId: 1, sourcePeriod: 1, recordedAt: 1 });

fundingLedgerEntrySchema.pre('validate', function validateFundingEntryShape() {
  const { entryType } = this;

  if (!entryType || !ENTRY_TYPES[entryType]) {
    throw new Error('entryType is invalid');
  }

  if (this.amountPaise === undefined || this.amountPaise === null) {
    throw new Error('amountPaise is required');
  }

  if (!Number.isInteger(this.amountPaise) || this.amountPaise < 0) {
    throw new Error('amountPaise must be a non-negative integer');
  }

  const requireString = (value, fieldName) => {
    if (!value || !String(value).trim()) {
      throw new Error(`${fieldName} is required for ${entryType}`);
    }
  };

  switch (entryType) {
    case ENTRY_TYPES.SOURCE_CREDIT:
      requireString(this.familyId, 'familyId');
      requireString(this.sourceId, 'sourceId');
      requireString(this.sourceLineageId, 'sourceLineageId');
      requireString(this.sourcePeriod, 'sourcePeriod');
      if (!this.verifiedSourceStartDate) throw new Error('verifiedSourceStartDate is required for SOURCE_CREDIT');
      if (!this.approvalTimestamp) throw new Error('approvalTimestamp is required for SOURCE_CREDIT');
      if (!this.approvedBy) throw new Error('approvedBy is required for SOURCE_CREDIT');
      if (!this.evidenceReference && !this.evidenceFingerprint) {
        throw new Error('evidenceReference or evidenceFingerprint is required for SOURCE_CREDIT');
      }
      break;
    case ENTRY_TYPES.SOURCE_CARRY_FORWARD:
      requireString(this.sourceId, 'sourceId');
      requireString(this.sourceLineageId, 'sourceLineageId');
      requireString(this.carriedForwardOfSourceId || this.relatedEntryIds[0], 'carriedForwardOfSourceId');
      if (this.amountPaise !== 0) throw new Error('SOURCE_CARRY_FORWARD amountPaise must be zero');
      break;
    case ENTRY_TYPES.SOURCE_INVALIDATION:
      if (!this.invalidatesEntryId && !this.relatedEntryIds.length) {
        throw new Error('invalidatesEntryId or relatedEntryIds is required for SOURCE_INVALIDATION');
      }
      break;
    case ENTRY_TYPES.SOURCE_SUPERSESSION:
      if (!this.supersedesEntryId && !this.relatedEntryIds.length) {
        throw new Error('supersedesEntryId or relatedEntryIds is required for SOURCE_SUPERSESSION');
      }
      requireString(this.replacementSourceId, 'replacementSourceId');
      if (this.amountPaise !== 0) throw new Error('SOURCE_SUPERSESSION amountPaise must be zero');
      break;
    case ENTRY_TYPES.FUNDING_CONSUMPTION:
      requireString(this.sourceId, 'sourceId');
      if (!this.relatedEntryIds.length && !this.invalidatesEntryId) {
        throw new Error('relatedEntryIds or invalidatesEntryId is required for FUNDING_CONSUMPTION');
      }
      break;
    case ENTRY_TYPES.NEGATIVE_ADJUSTMENT:
      requireString(this.sourceId, 'sourceId');
      if (!this.relatedEntryIds.length && !this.invalidatesEntryId) {
        throw new Error('relatedEntryIds or invalidatesEntryId is required for NEGATIVE_ADJUSTMENT');
      }
      break;
    case ENTRY_TYPES.RETURNED_CASH:
      requireString(this.sourceId, 'sourceId');
      if (!this.approvalTimestamp) throw new Error('approvalTimestamp is required for RETURNED_CASH');
      if (!this.approvedBy) throw new Error('approvedBy is required for RETURNED_CASH');
      break;
    case ENTRY_TYPES.AUDIT:
      if (!this.auditNote) throw new Error('auditNote is required for AUDIT');
      break;
    default:
      throw new Error(`Unsupported entryType: ${entryType}`);
  }
});

module.exports = mongoose.model('FundingLedgerEntry', fundingLedgerEntrySchema);
module.exports.ENTRY_TYPES = ENTRY_TYPES;
