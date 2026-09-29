const mongoose = require('mongoose');

const MigrationStatusEnum = [
  'PREVIEWED',
  'REQUIRES_REVIEW',
  'APPROVED',
  'IN_PROGRESS',
  'MIGRATED',
  'FAILED',
  'ROLLED_BACK',
  'BLOCKED',
  'SKIPPED'
];

const migrationAuditSchema = new mongoose.Schema(
  {
    investmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Investment', required: true, index: true },
    familyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Family', required: true, index: true },

    migrationName: { type: String, required: true },
    migrationVersion: { type: String, required: true },
    migrationId: { type: String, required: true },
    migrationKey: { type: String, default: null },

    // Revision-aware identity for future fresh previews and re-approvals.
    // The legal migration identity stays as investmentId + migrationName + migrationVersion.
    // The revision dimension distinguishes historical evidence from fresh preview cycles.
    revision: { type: Number, min: 1, default: null },
    revisionId: { type: String, default: null },

    status: { type: String, enum: MigrationStatusEnum, required: true, default: 'PREVIEWED' },

    classification: { type: String, default: null },
    requiresReview: { type: Boolean, default: false },

    // lifecycle timestamps
    previewedAt: { type: Date, default: Date.now },
    approvedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    rolledBackAt: { type: Date, default: null },
    approvalNote: { type: String, default: null },

    // actor metadata
    previewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    executedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    executedWorkerId: { type: String, default: null },

    // idempotency and diffs
    beforeHash: { type: String, default: null },
    afterHash: { type: String, default: null },

    beforeValues: { type: Object, default: {} },
    afterValues: { type: Object, default: {} },

    // change records: field-level explanation
    changes: [
      {
        field: { type: String },
        legacyValue: { type: mongoose.Schema.Types.Mixed },
        canonicalValue: { type: mongoose.Schema.Types.Mixed },
        action: { type: String },
        reason: { type: String }
      }
    ],

    // rollbackData: minimal subset required to restore
    rollbackData: { type: Object, default: {} },

    // structured error information for failures
    error: {
      code: { type: String, default: null },
      message: { type: String, default: null },
      stack: { type: String, default: null },
      details: { type: Object, default: null }
    },

    attempts: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },

    eligibleForMigration: { type: Boolean, default: false },
    migrationNotes: { type: String, default: null }
  },
  {
    timestamps: true
  }
);

// Target revision-aware unique row identity for future deployment.
// Existing older rows may be interpreted as revision 1 during compatibility reads only.
// Do not create or drop indexes at runtime in this stage.
migrationAuditSchema.index({ investmentId: 1, migrationName: 1, migrationVersion: 1, revision: 1 }, { unique: true, sparse: true });

// Operational indexes (definition only – do not create at runtime here)
migrationAuditSchema.index({ status: 1, migrationVersion: 1 });
migrationAuditSchema.index({ familyId: 1, migrationVersion: 1 });
migrationAuditSchema.index({ beforeHash: 1 });
migrationAuditSchema.index({ afterHash: 1 });
migrationAuditSchema.index({ createdAt: 1 });

module.exports = mongoose.model('InvestmentMigrationAudit', migrationAuditSchema);
module.exports.MigrationStatusEnum = MigrationStatusEnum;
