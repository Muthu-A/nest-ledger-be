const mongoose = require("mongoose");

const InvestmentCategoryEnum = [
  "Gold",
  "MutualFund",
  "SIP",
  "Stocks",
  "FD",
  "RD",
  "PPF",
  "SAVINGS_ACCOUNT",
  "T_BILL",
  "EPF",
  "Crypto",
  "RealEstate",
  "EmergencyFund",
  "Others",
  "postOffice"
];

const FrequencyEnum = [
  "OneTime",
  "Monthly",
  "Quarterly",
  "HalfYearly",
  "Yearly"
];

const StatusEnum = [
  "ACTIVE",
  "CLOSED",
  "PAUSED"
];

const investmentSchema = new mongoose.Schema(
  {
    familyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Family",
      required: true,
      index: true
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true
    },
    investmentName: {
      type: String,
      required: true,
      trim: true
    },
    category: {
      type: String,
      enum: InvestmentCategoryEnum,
      required: true
    },
    amountInvested: {
      type: Number,
      required: true,
      min: 0
    },
    currentValue: {
      type: Number,
      required: true,
      min: 0
    },
    scheme: {
      type: String,
      enum: ["TD", "NSC", "KVP", "MIS", "PPF", "SCSS", "SSA"],
      default: null
    },
    interestRate: {
      type: Number,
      default: null
    },
    investmentDate: {
      type: Date,
      default: null
    },
    maturityDate: {
      type: Date,
      default: null
    },
    maturityValue: {
      type: Number,
      default: null
    },
    profitLoss: {
      type: Number,
      default: null
    },
    maturityProfit: {
      type: Number,
      default: null
    },
    maturityMonths: {
      type: Number,
      default: null
    },
    principalAmount: {
      type: Number,
      default: null
    },
    institutionName: {
      type: String,
      default: null,
      trim: true
    },
    accountName: {
      type: String,
      default: null,
      trim: true
    },
    accountNumberLast4: {
      type: String,
      default: null,
      trim: true
    },
    yieldRate: {
      type: Number,
      default: null
    },
    tenureDays: {
      type: Number,
      default: null
    },
    faceValue: {
      type: Number,
      default: null
    },
    purchasePrice: {
      type: Number,
      default: null
    },
    lastUpdated: {
      type: Date,
      default: null
    },
    monthlyInterest: {
      type: Number,
      default: null
    },
    quarterlyInterest: {
      type: Number,
      default: null
    },
    totalContributed: {
      type: Number,
      default: null
    },
    interestEarned: {
      type: Number,
      default: null
    },
    projectedMaturityValue: {
      type: Number,
      default: null
    },
    currency: {
      type: String,
      default: "INR"
    },
    rateSnapshot: {
      rate: { type: Number, default: null },
      effectiveFrom: { type: Date, default: null },
      effectiveTo: { type: Date, default: null },
      source: { type: String, default: null }
    },
    contributions: [{
      date: { type: Date },
      amount: { type: Number }
    }],
    platform: {
      type: String,
      trim: true
    },
    frequency: {
      type: String,
      enum: FrequencyEnum,
      required: true
    },
    purchaseDate: {
      type: Date,
      required: true
    },
    accountOpeningDate: {
      type: Date,
      default: null
    },
    // For recurring investments: when the next purchase should occur
    nextPurchaseDate: {
      type: Date,
      default: null,
      index: true
    },
    // Gold-specific snapshot data for historical transactions and estimated weights
    gold: {
      purity: {
        type: String,
        enum: ["24K", "22K", "21K", "20K", "18K", "16K", "14K", "10K"]
      },
      ratePerGram: { type: Number },
      weightGrams: { type: Number },
      actualWeightGrams: { type: Number, default: null },
      currency: { type: String, default: "INR" },
      rateTimestamp: { type: Date },
      rateSource: { type: String },
      isEstimatedWeight: { type: Boolean, default: false }
    },

    // Fixed Deposit (FD) details
    fd: {
      principalAmount: { type: Number },
      interestRate: { type: Number },
      tenureValue: { type: Number },
      tenureUnit: { type: String, enum: ["months", "years"] },
      tenureMonths: { type: Number },
      compoundingFrequency: { type: String, enum: ["monthly", "quarterly", "half-yearly", "yearly"] },
      bankName: { type: String },
      accountNumber: { type: String },
      autoRenewal: { type: Boolean },
      startDate: { type: Date },
      maturityDate: { type: Date },
      totalInterest: { type: Number },
      maturityAmount: { type: Number },
      calculationVersion: { type: String }
    },

    // Recurring Deposit (RD) details
    rd: {
      monthlyInstallment: { type: Number },
      interestRate: { type: Number },
      tenureValue: { type: Number },
      tenureUnit: { type: String, enum: ["months", "years"] },
      tenureMonths: { type: Number },
      compoundingFrequency: { type: String, enum: ["monthly", "quarterly", "half-yearly", "yearly"] },
      bankName: { type: String },
      accountNumber: { type: String },
      autoRenewal: { type: Boolean },
      startDate: { type: Date },
      maturityDate: { type: Date },
      totalInstallments: { type: Number },
      paidInstallments: { type: Number, default: 0 },
      totalDeposited: { type: Number },
      totalInterest: { type: Number },
      maturityAmount: { type: Number },
      calculationVersion: { type: String }
    },
    // Recurring-related fields to avoid double processing
    recurringParentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Investment",
      index: true
    },
    recurringCycleKey: {
      type: String,
      index: true
    },
    lastProcessedAt: {
      type: Date,
      default: null
    },
    recurringPeriodMonths: {
      type: Number,
      default: null,
      min: 1
    },
    recurringEntryCount: {
      type: Number,
      default: null,
      min: 1
    },
    recurringEndDate: {
      type: Date,
      default: null
    },
    reminderEnabled: {
      type: Boolean,
      default: false
    },
    reminderDate: {
      type: Date
    },
    reminderDayOfMonth: {
      type: Number,
      min: 1,
      max: 31,
      default: null
    },
    autopayEnabled: {
      type: Boolean,
      default: false,
      index: true
    },
    autopayEnabledAt: {
      type: Date,
      default: null
    },
    autopayDisabledAt: {
      type: Date,
      default: null
    },
    autopayUpdatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true
    },
    autopayVersion: {
      type: Number,
      default: 0,
      min: 0
    },
    notes: {
      type: String,
      trim: true
    },
    status: {
      type: String,
      enum: StatusEnum,
      default: "ACTIVE"
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true
    }
  },
  {
    timestamps: true
  }
);

// Compound index for efficient queries
investmentSchema.index({ familyId: 1, isDeleted: 1 });
investmentSchema.index({ userId: 1, isDeleted: 1 });
investmentSchema.index({ familyId: 1, category: 1, isDeleted: 1 });
investmentSchema.index({ reminderDate: 1, reminderEnabled: 1, status: 1 });

// Prevent duplicate recurring-cycle transactions for the same parent investment
investmentSchema.index({ recurringParentId: 1, recurringCycleKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model("Investment", investmentSchema);
