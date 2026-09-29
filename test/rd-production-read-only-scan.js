require('dotenv').config();

const mongoose = require('mongoose');
const Investment = require('../src/models/Investment');
const RDPayment = require('../src/models/RDPayment');
const { parseDbNameFromUri } = require('../src/config/db');

const REQUIRED_DB_NAME = 'nestledger_prod';

function fail(why) {
  console.error('RD_PRODUCTION_READ_ONLY_SCAN_ABORTED');
  console.error(why);
  process.exit(1);
}

function safeNumber(value, fallback = 0) {
  const numeric = Number(value ?? fallback);
  return Number.isFinite(numeric) ? numeric : Number(fallback);
}

async function ensureAuthorizedProductionAccess() {
  const mode = process.env.RD_MIGRATION_MODE;
  const readOnly = process.env.RD_MIGRATION_READ_ONLY;
  const authorized = process.env.RD_PRODUCTION_READ_AUTHORIZED;
  const uri = process.env.MONGO_URI;

  if (mode !== 'DRY_RUN') {
    fail('RD_MIGRATION_MODE must be DRY_RUN');
  }
  if (readOnly !== 'true') {
    fail('RD_MIGRATION_READ_ONLY must be true');
  }
  if (authorized !== 'true') {
    fail('RD_PRODUCTION_READ_AUTHORIZED must be true');
  }
  if (!uri) {
    fail('MONGO_URI is required for production read-only scan');
  }

  const dbName = parseDbNameFromUri(uri);
  if (!dbName) {
    fail('Unable to parse Mongo database name from MONGO_URI; fail closed before querying.');
  }
  if (dbName !== REQUIRED_DB_NAME) {
    fail(`Production target does not match required database: expected ${REQUIRED_DB_NAME}, got ${dbName}`);
  }

  console.log('DATABASE_TARGET =', dbName);
  console.log('MIGRATION_MODE = DRY_RUN');
  console.log('READ_ONLY = true');
}

async function runReadOnlyScan() {
  await ensureAuthorizedProductionAccess();
  try {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000, maxPoolSize: 5 });
  } catch (err) {
    console.log('PRODUCTION_DB_ACCESSED = 0');
    fail(`Production database connection failed: ${err && err.message ? err.message : err}`);
  }

  const rdInvestments = await Investment.find({ category: 'RD' }).lean();
  const report = {
    DATABASE_TARGET: REQUIRED_DB_NAME,
    MIGRATION_MODE: 'DRY_RUN',
    READ_ONLY: true,
    RD_INVESTMENTS_SCANNED: rdInvestments.length,
    RD_INVESTMENTS_ALREADY_CANONICAL: 0,
    RD_INVESTMENTS_WITH_VERIFIED_PAYMENT_EVIDENCE: 0,
    RD_INVESTMENTS_CONTRACTUAL_ONLY: 0,
    RD_INVESTMENTS_AMBIGUOUS: 0,
    TOTAL_CONTRACTUAL_PRINCIPAL: 0,
    TOTAL_EXISTING_CANONICAL_PAYMENTS: 0,
    TOTAL_VERIFIED_HISTORICAL_PAYMENTS: 0,
    TOTAL_VERIFIED_HISTORICAL_PAYMENT_AMOUNT: 0,
    TOTAL_AMBIGUOUS_AMOUNT: 0,
    TOTAL_PROPOSED_PAYMENT_EVENTS: 0,
    TOTAL_PROJECTED_ACTUAL_DEPOSITED: 0,
    TOTAL_CONTRACTUAL_REMAINING_DUE: 0,
    investments: []
  };

  for (const investment of rdInvestments) {
    const invId = String(investment._id || investment.investmentId || '');
    const familyId = String(investment.familyId || '');
    const rd = investment.rd || {};
    const legacyAmountInvested = safeNumber(investment.amountInvested || 0, 0);
    const legacyTotalDeposited = safeNumber(rd.totalDeposited || 0, 0);
    const monthlyInstallment = safeNumber(rd.monthlyInstallment || 0, 0);
    const totalInstallments = safeNumber(rd.totalInstallments || 0, 0);
    const contractualPrincipal = Number((monthlyInstallment * totalInstallments).toFixed(2));

    const existingPayments = await RDPayment.find({ investmentId: investment._id }).lean();
    const existingCanonicalPaymentCount = existingPayments.length;
    const existingCanonicalConfirmedAmount = existingPayments.reduce((sum, p) => sum + safeNumber(p.amountPaid || 0, 0), 0);

    const item = {
      investmentId: invId,
      familyId,
      classification: 'CONTRACTUAL_ONLY',
      legacyAmountInvested,
      legacyTotalDeposited,
      monthlyInstallment,
      totalInstallments,
      contractualPrincipal,
      existingCanonicalPaymentCount,
      verifiedHistoricalPaymentCount: 0,
      verifiedHistoricalPaymentAmount: 0,
      ambiguousLegacyAmount: 0,
      proposedPaymentEvents: 0,
      projectedActualDeposited: existingCanonicalConfirmedAmount,
      contractualRemainingDue: Math.max(0, Number((contractualPrincipal - existingCanonicalConfirmedAmount).toFixed(2))),
      warnings: ['read-only assessment only; no writes attempted'],
      evidence: []
    };

    if (existingCanonicalPaymentCount > 0) {
      item.classification = 'ALREADY_CANONICAL';
      report.RD_INVESTMENTS_ALREADY_CANONICAL += 1;
    } else {
      report.RD_INVESTMENTS_CONTRACTUAL_ONLY += 1;
    }

    report.TOTAL_CONTRACTUAL_PRINCIPAL += contractualPrincipal;
    report.TOTAL_EXISTING_CANONICAL_PAYMENTS += existingCanonicalPaymentCount;
    report.TOTAL_PROJECTED_ACTUAL_DEPOSITED += item.projectedActualDeposited;
    report.TOTAL_CONTRACTUAL_REMAINING_DUE += item.contractualRemainingDue;

    report.investments.push(item);
  }

  console.log(JSON.stringify(report, null, 2));
  console.log('RD_PRODUCTION_READ_ONLY_SCAN_COMPLETE');
}

async function main() {
  try {
    await runReadOnlyScan();
  } catch (err) {
    fail(`Unexpected error during production read-only scan: ${err && err.message ? err.message : err}`);
  } finally {
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
  }
}

main();
