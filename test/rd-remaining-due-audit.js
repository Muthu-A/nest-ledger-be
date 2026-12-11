require('dotenv').config();

const mongoose = require('mongoose');
const Investment = require('../src/models/Investment');
const rdCanonicalValuationService = require('../src/services/rdCanonicalValuation.service');
const { verifyTestDbIsolation } = require('../src/config/testDbGuard');
const { parseDbNameFromUri } = require('../src/config/db');
const { getValidatedTestMongoUri } = require('./testMongoPreflight');

const INVESTMENT_ID = '6a87547252695ebdd29dbaf9';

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
  console.log('WRITE_MODE = READ_ONLY');
}

async function run() {
  await ensureConnected();

  const inv = await Investment.findById(INVESTMENT_ID).lean();
  if (!inv) {
    console.error('Investment not found:', INVESTMENT_ID);
    process.exit(1);
  }

  const valuation = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: inv, asOfDate: new Date(), paymentEvents: [] });

  console.log('\n=== VALUATION OUTPUT ===');
  console.log('plannedPrincipal =', valuation.plannedPrincipal);
  console.log('actualDeposited =', valuation.actualDeposited);
  console.log('remainingDue =', valuation.remainingDue);
  console.log('excessPayment =', valuation.excessPayment);
  console.log('\nfull valuation object:\n', JSON.stringify(valuation, null, 2));

  await mongoose.disconnect();
}

run().catch(err => { console.error(err); process.exit(1); });
