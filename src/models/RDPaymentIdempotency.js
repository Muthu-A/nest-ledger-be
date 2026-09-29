const mongoose = require("mongoose");

const rdPaymentIdempotencySchema = new mongoose.Schema(
  {
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true
    },
    familyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Family",
      default: null,
      index: true
    },
    investmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Investment",
      required: true,
      index: true
    },
    requestFingerprint: {
      type: String,
      required: true,
      trim: true
    },
    paymentIdentity: {
      type: String,
      default: null,
      trim: true
    },
    responseStatus: {
      type: Number,
      default: 0
    },
    responseBody: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    responseBodyHash: {
      type: String,
      default: null,
      trim: true
    },
    finalState: {
      type: String,
      enum: ["PENDING", "COMPLETED", "REJECTED", "CONFLICT", "EXPIRED"],
      default: "PENDING"
    },
    rdPaymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RDPayment",
      default: null,
      index: true
    },
    createdAt: {
      type: Date,
      default: Date.now
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    }
  },
  {
    timestamps: true
  }
);

rdPaymentIdempotencySchema.index(
  {
    idempotencyKey: 1,
    userId: 1,
    investmentId: 1
  },
  { unique: true }
);

rdPaymentIdempotencySchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0 }
);

module.exports = mongoose.model("RDPaymentIdempotency", rdPaymentIdempotencySchema);
