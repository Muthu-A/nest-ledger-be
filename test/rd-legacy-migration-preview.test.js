require('dotenv').config();

const mongoose = require('mongoose');
const Investment = require('../src/models/Investment');
const RDPayment = require('../src/models/RDPayment');
const rdCanonicalValuationService = require('../src/services/rdCanonicalValuation.service');
const { verifyTestDbIsolation } = require('../src/config/testDbGuard');
const { parseDbNameFromUri } = require('../src/config/db');
const { getValidatedTestMongoUri } = require('./testMongoPreflight');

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

function toINR(n) {
  return typeof n === 'number' ? `₹${Math.round(n).toLocaleString()}` : n;
}

async function buildPreview() {
  await ensureConnected();

  const investments = await Investment.find({ category: 'RD' }).lean();

  const report = {
    MIGRATION_NAME: 'RD_LEGACY_TO_CANONICAL',
    MIGRATION_VERSION: 'V1',
    MIGRATION_ID: 'RD_LEGACY_TO_CANONICAL_V1',
    RD_INVESTMENTS_SCANNED: investments.length,
    RD_INVESTMENTS_WITH_VERIFIED_PAYMENTS: 0,
    RD_INVESTMENTS_CONTRACTUAL_ONLY: 0,
    RD_INVESTMENTS_AMBIGUOUS: 0,
    ALREADY_CANONICAL: 0,
    PROPOSED_PAYMENT_EVENTS: 0,
    investments: []
  };

  let totals = {
    TOTAL_CONTRACTUAL_PRINCIPAL: 0,
    TOTAL_VERIFIED_HISTORICAL_PAYMENTS: 0,
    TOTAL_AMBIGUOUS_AMOUNT: 0,
    PROJECTED_ACTUAL_DEPOSITED: 0
  };

  for (const inv of investments) {
    const investmentId = inv._id;
    const familyId = inv.familyId;
    const monthlyInstallment = Number(inv.rd && inv.rd.monthlyInstallment ? inv.rd.monthlyInstallment : inv.rdMonthlyInstallment || 0);
    const totalInstallments = Number(inv.rd && inv.rd.totalInstallments ? inv.rd.totalInstallments : inv.rdTotalInstallments || 0);
    const contractualPrincipal = monthlyInstallment * (totalInstallments || 0);
    totals.TOTAL_CONTRACTUAL_PRINCIPAL += contractualPrincipal;

    const legacyAmountInvested = inv.amountInvested || 0;
    const legacyTotalDeposited = inv.rd && inv.rd.totalDeposited ? inv.rd.totalDeposited : (inv.totalContributed || 0);
    const legacyPaidInstallments = inv.rd && inv.rd.paidInstallments ? inv.rd.paidInstallments : 0;
    const contributions = Array.isArray(inv.contributions) ? inv.contributions : [];

    // canonical payments existing
    const existingPayments = await RDPayment.find({ investmentId: investmentId }).lean();
    const verifiedFromCanonical = existingPayments.filter(rp => rp && rp.amountPaid > 0).length;
    const verifiedAmountFromCanonical = existingPayments.reduce((s, r) => s + (r.amountPaid || 0), 0);

    // Contributions: may be explicit evidence but we cannot map to canonical installment without installmentNumber/dueDate
    const contributionsWithDateAndAmount = contributions.filter(c => c && c.date && c.amount && Number(c.amount) > 0);
    const contributionsSum = contributionsWithDateAndAmount.reduce((s, c) => s + Number(c.amount || 0), 0);

    // Classification logic
    let classification = 'CONTRACTUAL_ONLY';
    let verifiedPaymentCount = 0;
    let verifiedPaymentAmount = 0;
    let ambiguousAmount = 0;
    let proposedCanonicalEvents = [];

    if (existingPayments.length > 0) {
      classification = 'ALREADY_CANONICAL';
      verifiedPaymentCount = verifiedFromCanonical;
      verifiedPaymentAmount = verifiedAmountFromCanonical;
      report.RD_INVESTMENTS_WITH_VERIFIED_PAYMENTS += 1;
      report.ALREADY_CANONICAL += 1;
    } else if (contributionsWithDateAndAmount.length > 0) {
      // contributions exist but lack installmentNumber/dueDate -> ambiguous mapping
      classification = 'AMBIGUOUS_REQUIRES_REVIEW';
      ambiguousAmount = contributionsSum;
      report.RD_INVESTMENTS_AMBIGUOUS += 1;
    } else if (contractualPrincipal > 0) {
      classification = 'CONTRACTUAL_ONLY';
      report.RD_INVESTMENTS_CONTRACTUAL_ONLY += 1;
    }

    // Projected canonical valuation using only existing canonical payments (none will be created here)
    const paymentEvents = existingPayments.map(p => ({ ...p }));
    const valuation = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: inv, asOfDate: new Date(), paymentEvents });
    const contractualRemainingDue = Math.max(0, Number((valuation.plannedPrincipal - valuation.actualDeposited).toFixed(2)));

    totals.TOTAL_VERIFIED_HISTORICAL_PAYMENTS += verifiedPaymentAmount;
    totals.TOTAL_AMBIGUOUS_AMOUNT += ambiguousAmount;
    totals.PROJECTED_ACTUAL_DEPOSITED += valuation.actualDeposited || 0;

    // Build per-investment entry
    report.investments.push({
      investmentId: String(investmentId),
      familyId: String(familyId),
      category: inv.category,
      monthlyInstallment: monthlyInstallment,
      totalInstallments: totalInstallments,
      contractualPrincipal: contractualPrincipal,
      legacyAmountInvested: legacyAmountInvested,
      legacyTotalDeposited: legacyTotalDeposited,
      legacyPaidInstallments: legacyPaidInstallments,
      contributionsCount: contributionsWithDateAndAmount.length,
      contributionsSum: contributionsSum,
      verifiedPaymentCount: verifiedPaymentCount,
      verifiedPaymentAmount: verifiedPaymentAmount,
      ambiguousAmount: ambiguousAmount,
      proposedCanonicalEvents: proposedCanonicalEvents, // empty unless strict mapping possible
      projectedActualDeposited: valuation.actualDeposited || 0,
      projectedCurrentValue: valuation.currentValue || inv.currentValue || 0,
      projectedProfitLoss: valuation.profitLoss || inv.profitLoss || 0,
      remainingDue: valuation.remainingDue || 0,
      contractualRemainingDue,
      remainingDueMeaning: 'unpaid amount on installments that already have at least one payment event',
      contractualRemainingDueMeaning: 'contractual principal not satisfied by confirmed payment evidence',
      migrationClassification: classification,
      warnings: []
    });
  }

  report.TOTAL_CONTRACTUAL_PRINCIPAL = totals.TOTAL_CONTRACTUAL_PRINCIPAL;
  report.TOTAL_VERIFIED_HISTORICAL_PAYMENTS = totals.TOTAL_VERIFIED_HISTORICAL_PAYMENTS;
  report.TOTAL_AMBIGUOUS_AMOUNT = totals.TOTAL_AMBIGUOUS_AMOUNT;
  report.PROJECTED_ACTUAL_DEPOSITED = totals.PROJECTED_ACTUAL_DEPOSITED;

  // Summary counts already populated; ensure consistency
  report.PROPOSED_PAYMENT_EVENTS = 0; // per rules, none proposed unless unambiguous

  return report;
}

async function run() {
  try {
    const report = await buildPreview();
    console.log('\nMIGRATION PREVIEW REPORT');
    console.log(JSON.stringify(report, null, 2));
    console.log('\nRD_LEGACY_MIGRATION_PREVIEW_READY');
  } catch (err) {
    console.error('Migration preview failed:', err);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

run();
