const mongoose = require("mongoose");
const dotenv = require("dotenv");

dotenv.config();

const Payment = require("./src/models/Payment");
const Expense = require("./src/models/Expense");
const Bill = require("./src/models/Bill");

async function migrate() {
  if (!process.env.MONGO_URI) {
    console.error("MONGO_URI not set in environment");
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGO_URI);
  console.log("Connected to MongoDB");

  // find payments that don't have a corresponding expense
  const cursor = Payment.find().cursor();
  let created = 0;
  for (let payment = await cursor.next(); payment != null; payment = await cursor.next()) {
    try {
      const exists = await Expense.findOne({ source: "BILL", billPaymentId: payment._id }).lean();
      if (exists) continue;

      const bill = await Bill.findById(payment.billId).lean();
      const categoryLower = bill?.category ? String(bill.category).toLowerCase() : undefined;

      const payload = {
        category: categoryLower,
        amount: payment.amount,
        date: payment.paidDate,
        notes: bill?.title || payment.notes || undefined,
        familyId: payment.familyId,
        createdBy: payment.createdBy,
        source: "BILL",
        billId: payment.billId,
        billPaymentId: payment._id
      };

      // Use upsert to make idempotent
      await Expense.findOneAndUpdate(
        { source: "BILL", billPaymentId: payment._id },
        { $setOnInsert: payload },
        { upsert: true, new: true }
      );
      created++;
    } catch (err) {
      console.error("Failed to migrate payment", payment._id, err);
    }
  }

  console.log(`Migration complete. Created ${created} expenses.`);
  await mongoose.disconnect();
  process.exit(0);
}

migrate().catch(err => {
  console.error(err);
  process.exit(1);
});
