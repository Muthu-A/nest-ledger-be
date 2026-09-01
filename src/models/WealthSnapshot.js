const mongoose = require('mongoose');

const wealthSnapshotSchema = new mongoose.Schema(
  {
    familyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Family', required: true, index: true },
    snapshotDate: { type: String, required: true }, // YYYY-MM (month snapshot)
    totalAssets: { type: Number, required: true },
    totalInvestments: { type: Number, required: true },
    liquidBalance: { type: Number, required: true },
    otherAssets: { type: Number, required: true },
    totalLiabilities: { type: Number, required: true },
    netWorth: { type: Number, required: true }
  },
  { timestamps: true }
);

// unique index for family + month snapshot
wealthSnapshotSchema.index({ familyId: 1, snapshotDate: 1 }, { unique: true });

module.exports = mongoose.model('WealthSnapshot', wealthSnapshotSchema);
