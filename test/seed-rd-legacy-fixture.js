require('dotenv').config();

const mongoose = require('mongoose');
const Investment = require('../src/models/Investment');
const RDPayment = require('../src/models/RDPayment');
const { verifyTestDbIsolation } = require('../src/config/testDbGuard');
const { parseDbNameFromUri } = require('../src/config/db');
const { getValidatedTestMongoUri } = require('./testMongoPreflight');

const FAMILY_ID = '6a31a3baad464c94bb12e278';
const INVESTMENT_ID = '6a87547252695ebdd29dbaf9';

const EXPECTED = {
  _id: new mongoose.Types.ObjectId(INVESTMENT_ID),
  familyId: new mongoose.Types.ObjectId(FAMILY_ID),
  userId: new mongoose.Types.ObjectId('000000000000000000000001'),
  investmentName: 'Synthetic RD Legacy Fixture',
  category: 'RD',
  amountInvested: 60000,
  currentValue: 60000,
  frequency: 'Monthly',
  purchaseDate: new Date('2026-08-20T00:00:00.000Z'),
  maturityDate: new Date('2027-08-20T00:00:00.000Z'),
  rd: {
    monthlyInstallment: 5000,
    totalInstallments: 12,
    paidInstallments: 0,
    totalDeposited: 60000,
    startDate: new Date('2026-08-20T00:00:00.000Z'),
    maturityDate: new Date('2027-08-20T00:00:00.000Z')
  },
  status: 'ACTIVE'
};

async function ensureConnected() {
  const targetUri = getValidatedTestMongoUri();
  await mongoose.connect(targetUri, { serverSelectionTimeoutMS: 10000 });

  const isolation = await verifyTestDbIsolation({ allowEnvVar: 'ALLOW_RD_PERSIST_TEST' });
  if (!isolation.ok) {
    console.error('Test DB isolation check failed:', isolation.reason);
    process.exit(1);
  }

  console.log('DATABASE_TARGET =', isolation.dbName || parseDbNameFromUri(targetUri));
  console.log('PRODUCTION_DATABASE = NOT USED');
  console.log('SEED_MODE = TEST_ONLY');
}

async function seed() {
  await ensureConnected();

  // Count RDPayments for before-check
  const beforeCount = await RDPayment.countDocuments({ investmentId: EXPECTED._id });

  // Check existing investment
  const existing = await Investment.findById(EXPECTED._id).lean();

  if (existing) {
    // verify fields
    const mismatches = [];
    if (String(existing.familyId) !== String(EXPECTED.familyId)) mismatches.push('familyId');
    if (existing.category !== EXPECTED.category) mismatches.push('category');
    if (Number(existing.amountInvested || 0) !== EXPECTED.amountInvested) mismatches.push('amountInvested');
    const existingMonthly = existing.rd && existing.rd.monthlyInstallment ? Number(existing.rd.monthlyInstallment) : 0;
    if (existingMonthly !== EXPECTED.rd.monthlyInstallment) mismatches.push('rd.monthlyInstallment');
    const existingTotalInst = existing.rd && existing.rd.totalInstallments ? Number(existing.rd.totalInstallments) : 0;
    if (existingTotalInst !== EXPECTED.rd.totalInstallments) mismatches.push('rd.totalInstallments');

    if (mismatches.length === 0) {
      console.log('Investment already exists and matches expected fixture. No changes made.');
    } else {
      console.log('Investment exists but mismatches fields:', mismatches.join(', '));
      console.log('Patching only the synthetic fixture document (allowed for test DB).');
      // Restrict modifications to this single document
      await Investment.updateOne({ _id: EXPECTED._id }, {
        $set: {
          familyId: EXPECTED.familyId,
          userId: EXPECTED.userId,
          investmentName: EXPECTED.investmentName,
          category: EXPECTED.category,
          amountInvested: EXPECTED.amountInvested,
          currentValue: EXPECTED.currentValue,
          frequency: EXPECTED.frequency,
          purchaseDate: EXPECTED.purchaseDate,
          maturityDate: EXPECTED.maturityDate,
          rd: EXPECTED.rd,
          status: EXPECTED.status,
          isDeleted: false
        }
      });
      console.log('Patch complete.');
    }
  } else {
    // Insert new document
    const toInsert = Object.assign({}, EXPECTED);
    // Ensure timestamps handled by schema
    await Investment.create(toInsert);
    console.log('Inserted synthetic RD investment fixture.');
  }

  const afterCount = await RDPayment.countDocuments({ investmentId: EXPECTED._id });

  // Verify investment fields
  const seeded = await Investment.findById(EXPECTED._id).lean();

  console.log('\n=== SEED VERIFICATION ===');
  console.log('INVESTMENT_EXISTS =', seeded ? 1 : 0);
  console.log('category =', seeded ? seeded.category : null);
  console.log('monthlyInstallment =', seeded && seeded.rd ? seeded.rd.monthlyInstallment : null);
  console.log('totalInstallments =', seeded && seeded.rd ? seeded.rd.totalInstallments : null);
  console.log('amountInvested =', seeded ? seeded.amountInvested : null);
  console.log('rd.totalDeposited =', seeded && seeded.rd ? seeded.rd.totalDeposited : null);
  console.log('startDate =', seeded && seeded.rd ? seeded.rd.startDate : null);
  console.log('maturityDate =', seeded && seeded.rd ? seeded.rd.maturityDate : null);
  console.log('RDPAYMENT_COUNT =', afterCount);

  // Ensure no accidental writes to payments
  if (beforeCount !== afterCount) {
    console.error('Unexpected change in RDPayment count during seeding. Aborting.');
    process.exit(1);
  }

  await mongoose.disconnect();

  return {
    beforeCount,
    afterCount,
    seeded
  };
}

if (require.main === module) {
  seed().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
}
