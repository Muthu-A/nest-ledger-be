require('dotenv').config();

const mongoose = require('mongoose');
const Investment = require('../src/models/Investment');
const RDPayment = require('../src/models/RDPayment');
const rdCanonicalValuationService = require('../src/services/rdCanonicalValuation.service');
const rdPaymentService = require('../src/services/rdPayment.service');
const { verifyTestDbIsolation } = require('../src/config/testDbGuard');
const { parseDbNameFromUri } = require('../src/config/db');
const { getValidatedTestMongoUri } = require('./testMongoPreflight');

const MIGRATION_NAME = 'RD_LEGACY_TO_CANONICAL';
const MIGRATION_VERSION = 'V1';
const MIGRATION_ID = 'RD_LEGACY_TO_CANONICAL_V1';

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
  console.log('READ_ONLY = true');
  console.log('DRY_RUN = true');
}

function safeNumber(value, fallback = 0) {
  const numericValue = Number(value ?? fallback);
  return Number.isFinite(numericValue) ? numericValue : Number(fallback);
}

function classifyInvestment(investment, existingPayments) {
  const inv = investment || {};
  const rd = inv.rd || {};
  const monthlyInstallment = safeNumber(rd.monthlyInstallment ?? inv.monthlyInstallment ?? 0, 0);
  const totalInstallments = safeNumber(rd.totalInstallments ?? rd.tenureMonths ?? rd.tenureValue ?? inv.tenureMonths ?? inv.tenureValue ?? 12, 12);
  const contractualPrincipal = Number((monthlyInstallment * totalInstallments).toFixed(2));
  const legacyAmountInvested = safeNumber(inv.amountInvested ?? 0, 0);
  const legacyTotalDeposited = safeNumber(rd.totalDeposited ?? inv.totalContributed ?? 0, 0);

  const normalizedEvents = Array.isArray(existingPayments) ? existingPayments.map((p) => ({ ...p })) : [];
  const paymentEvents = normalizedEvents;
  const valuation = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: inv, asOfDate: new Date(), paymentEvents });

  const existingCanonicalPaymentCount = paymentEvents.length;
  const projectedActualDeposited = safeNumber(valuation.actualDeposited ?? 0, 0);
  const contractualRemainingDue = Math.max(0, Number((contractualPrincipal - projectedActualDeposited).toFixed(2)));

  const evidence = [];
  const warnings = [];

  if (existingCanonicalPaymentCount > 0) {
    return {
      investmentId: String(inv._id || inv.investmentId),
      familyId: String(inv.familyId || ''),
      category: inv.category,
      migrationId: MIGRATION_ID,
      migrationVersion: MIGRATION_VERSION,
      classification: 'ALREADY_CANONICAL',
      contractualPrincipal,
      legacyAmountInvested,
      legacyTotalDeposited,
      existingCanonicalPaymentCount,
      verifiedHistoricalPaymentCount: 0,
      verifiedHistoricalPaymentAmount: 0,
      ambiguousLegacyAmount: 0,
      proposedPaymentEvents: [],
      proposedPaymentEventsCount: 0,
      projectedActualDeposited,
      contractualRemainingDue,
      currentCanonicalSummary: {
        plannedPrincipal: valuation.plannedPrincipal,
        actualDeposited: valuation.actualDeposited,
        remainingDue: valuation.remainingDue,
        excessPayment: valuation.excessPayment,
        paymentLedgerState: valuation.paymentLedgerState
      },
      warnings,
      evidence
    };
  }

  // Explicit legacy payment evidence is not allowed to be fabricated.
  const hasExplicitPaymentEvidence = false;
  if (hasExplicitPaymentEvidence) {
    return {
      investmentId: String(inv._id || inv.investmentId),
      familyId: String(inv.familyId || ''),
      category: inv.category,
      migrationId: MIGRATION_ID,
      migrationVersion: MIGRATION_VERSION,
      classification: 'VERIFIED_PAYMENT_EVIDENCE',
      contractualPrincipal,
      legacyAmountInvested,
      legacyTotalDeposited,
      existingCanonicalPaymentCount,
      verifiedHistoricalPaymentCount: 0,
      verifiedHistoricalPaymentAmount: 0,
      ambiguousLegacyAmount: 0,
      proposedPaymentEvents: [],
      proposedPaymentEventsCount: 0,
      projectedActualDeposited,
      contractualRemainingDue,
      currentCanonicalSummary: {
        plannedPrincipal: valuation.plannedPrincipal,
        actualDeposited: valuation.actualDeposited,
        remainingDue: valuation.remainingDue,
        excessPayment: valuation.excessPayment,
        paymentLedgerState: valuation.paymentLedgerState
      },
      warnings,
      evidence
    };
  }

  // Contract-only legacy values are allowed, but they are not cash evidence.
  evidence.push({
    field: 'rd.totalDeposited',
    reason: 'summary value only; not explicit historical payment ledger evidence'
  });
  evidence.push({
    field: 'amountInvested',
    reason: 'contractual/legacy summary value; not accepted as verified cash without explicit payment evidence'
  });

  return {
    investmentId: String(inv._id || inv.investmentId),
    familyId: String(inv.familyId || ''),
    category: inv.category,
    migrationId: MIGRATION_ID,
    migrationVersion: MIGRATION_VERSION,
    classification: 'CONTRACTUAL_ONLY',
    contractualPrincipal,
    legacyAmountInvested,
    legacyTotalDeposited,
    existingCanonicalPaymentCount,
    verifiedHistoricalPaymentCount: 0,
    verifiedHistoricalPaymentAmount: 0,
    ambiguousLegacyAmount: 0,
    proposedPaymentEvents: [],
    proposedPaymentEventsCount: 0,
    projectedActualDeposited,
    contractualRemainingDue,
    currentCanonicalSummary: {
      plannedPrincipal: valuation.plannedPrincipal,
      actualDeposited: valuation.actualDeposited,
      remainingDue: valuation.remainingDue,
      excessPayment: valuation.excessPayment,
      paymentLedgerState: valuation.paymentLedgerState
    },
    warnings: ['legacy summary fields remain contractual and are not treated as verified historical cash'],
    evidence
  };
}

async function buildProposal() {
  await ensureConnected();

  const investments = await Investment.find({ category: 'RD' }).lean();
  const report = {
    MIGRATION_NAME,
    MIGRATION_VERSION,
    MIGRATION_ID,
    READ_ONLY: true,
    DRY_RUN: true,
    RD_INVESTMENTS_SCANNED: investments.length,
    ALREADY_CANONICAL: 0,
    VERIFIED_PAYMENT_EVIDENCE: 0,
    CONTRACTUAL_ONLY: 0,
    AMBIGUOUS: 0,
    TOTAL_CONTRACTUAL_PRINCIPAL: 0,
    TOTAL_VERIFIED_HISTORICAL_PAYMENTS: 0,
    TOTAL_AMBIGUOUS_AMOUNT: 0,
    TOTAL_EXISTING_CANONICAL_PAYMENTS: 0,
    TOTAL_PROPOSED_PAYMENT_EVENTS: 0,
    TOTAL_PROJECTED_ACTUAL_DEPOSITED: 0,
    TOTAL_CONTRACTUAL_REMAINING_DUE: 0,
    investments: []
  };

  for (const investment of investments) {
    const existingPayments = await RDPayment.find({ investmentId: investment._id }).lean();
    const proposal = classifyInvestment(investment, existingPayments);

    if (proposal.classification === 'ALREADY_CANONICAL') report.ALREADY_CANONICAL += 1;
    if (proposal.classification === 'VERIFIED_PAYMENT_EVIDENCE') report.VERIFIED_PAYMENT_EVIDENCE += 1;
    if (proposal.classification === 'CONTRACTUAL_ONLY') report.CONTRACTUAL_ONLY += 1;
    if (proposal.classification === 'AMBIGUOUS') report.AMBIGUOUS += 1;

    report.TOTAL_CONTRACTUAL_PRINCIPAL += proposal.contractualPrincipal;
    report.TOTAL_VERIFIED_HISTORICAL_PAYMENTS += proposal.verifiedHistoricalPaymentAmount || 0;
    report.TOTAL_AMBIGUOUS_AMOUNT += proposal.ambiguousLegacyAmount || 0;
    report.TOTAL_EXISTING_CANONICAL_PAYMENTS += proposal.existingCanonicalPaymentCount || 0;
    report.TOTAL_PROPOSED_PAYMENT_EVENTS += proposal.proposedPaymentEventsCount || 0;
    report.TOTAL_PROJECTED_ACTUAL_DEPOSITED += proposal.projectedActualDeposited || 0;
    report.TOTAL_CONTRACTUAL_REMAINING_DUE += proposal.contractualRemainingDue || 0;

    report.investments.push(proposal);
  }

  return report;
}

async function run() {
  try {
    const proposal = await buildProposal();
    console.log('\n=== RD MIGRATION PROPOSAL ===');
    console.log(JSON.stringify(proposal, null, 2));
    console.log('\nRD_LEGACY_MIGRATION_PROPOSAL_READY');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

run();
