const mongoose = require("mongoose");

const expenseSchema = new mongoose.Schema(
  {
    category: String,
    subCategory: String,
    amount: Number,
    date: Date,
    notes: String,
    familyId: { type: mongoose.Schema.Types.ObjectId, ref: "Family", index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

    // Source of expense: MANUAL (created via /api/expenses) or BILL (created from a bill payment)
    source: {
      type: String,
      enum: ["MANUAL", "BILL"],
      default: "MANUAL",
      index: true
    },

    // Reference to originating Bill (if any)
    billId: { type: mongoose.Schema.Types.ObjectId, ref: "Bill", default: null, index: true },

    // Reference to Payment created when a bill was paid
    billPaymentId: { type: mongoose.Schema.Types.ObjectId, ref: "Payment", default: null, index: true }
  },
  {
    timestamps: true
  }
);

// Unique partial index to prevent duplicate expenses created for the same bill payment
expenseSchema.index(
  { source: 1, billPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      source: "BILL",
      billPaymentId: { $exists: true }
    }
  }
);

module.exports = mongoose.model("Expense", expenseSchema);
