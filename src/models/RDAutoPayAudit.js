const mongoose = require("mongoose");

const AUTO_PAY_ACTIONS = [
  "CAPTURE_ATTEMPT",
  "CAPTURED",
  "SKIPPED",
  "RETRY",
  "FAILED",
  "AUTOPAY_ENABLED",
  "AUTOPAY_DISABLED"
];

const AUTO_PAY_RESULTS = [
  "SUCCESS",
  "DUPLICATE",
  "SKIPPED",
  "FAILED"
];

const rdAutoPayAuditSchema = new mongoose.Schema(
  {
    familyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Family",
      required: true,
      index: true
    },
    investmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Investment",
      required: true,
      index: true
    },
    installmentNumber: {
      type: Number,
      default: null,
      min: 1
    },
    dueDate: {
      type: Date,
      default: null
    },
    executionDate: {
      type: Date,
      required: true
    },
    executionDateDateOnly: {
      type: Date,
      required: true,
      index: true
    },
    action: {
      type: String,
      enum: AUTO_PAY_ACTIONS,
      required: true,
      trim: true
    },
    result: {
      type: String,
      enum: AUTO_PAY_RESULTS,
      required: true,
      trim: true
    },
    amountAttempted: {
      type: Number,
      default: 0,
      min: 0
    },
    amountCaptured: {
      type: Number,
      default: 0,
      min: 0
    },
    paymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RDPayment",
      default: null
    },
    automationRunId: {
      type: String,
      trim: true,
      default: null
    },
    autopayVersion: {
      type: Number,
      default: 0,
      min: 0
    },
    reason: {
      type: String,
      trim: true,
      default: null
    },
    errorCode: {
      type: String,
      trim: true,
      default: null
    },
    errorMessage: {
      type: String,
      trim: true,
      default: null
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    timestamps: false
  }
);

rdAutoPayAuditSchema.index({ investmentId: 1, createdAt: -1 });
rdAutoPayAuditSchema.index({ investmentId: 1, installmentNumber: 1, createdAt: -1 });
rdAutoPayAuditSchema.index({ automationRunId: 1 });

module.exports = mongoose.model("RDAutoPayAudit", rdAutoPayAuditSchema);
