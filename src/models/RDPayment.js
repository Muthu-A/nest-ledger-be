const mongoose = require("mongoose");

const rdPaymentSchema = new mongoose.Schema(
  {
    familyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Family",
      required: true
    },
    investmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Investment",
      required: true
    },
    installmentNumber: {
      type: Number,
      required: true,
      min: 1
    },
    dueDate: {
      type: Date,
      required: true
    },
    paidDate: {
      type: Date,
      required: true
    },
    paidDateDateOnly: {
      type: Date,
      required: true,
      index: true
    },
    amountDue: {
      type: Number,
      required: true,
      min: 0
    },
    amountPaid: {
      type: Number,
      required: true,
      min: 0
    },
    status: {
      type: String,
      enum: ["PAID", "PARTIAL", "EXTRA", "REFUNDED"],
      default: "PAID"
    },
    source: {
      type: String,
      enum: ["MANUAL", "IMPORT", "AUTO", "LEGACY", "SCHEDULE_DERIVED"],
      default: "MANUAL"
    },
    notes: {
      type: String,
      trim: true,
      default: null
    },
    automationRunId: {
      type: String,
      trim: true,
      default: null,
      index: true
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null
    }
  },
  {
    timestamps: true
  }
);

rdPaymentSchema.index(
  {
    investmentId: 1,
    installmentNumber: 1,
    paidDateDateOnly: 1,
    amountPaid: 1,
    status: 1
  },
  { unique: true }
);

module.exports = mongoose.model("RDPayment", rdPaymentSchema);
