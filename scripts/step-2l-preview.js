// Step 2L preview script - read-only
const dotenv = require('dotenv');
dotenv.config();

const mongoose = require('mongoose');
const ObjectId = (id) => new mongoose.Types.ObjectId(id);

const connectDB = require('../src/config/db');
const Investment = require('../src/models/Investment');
const previewService = require('../src/services/wealthMigrationPreview.service');
const ledgerMapper = require('../src/utils/migrationLedgerMapper');
const migrationSafety = require('../src/utils/migrationSafety');
const migrationIdentity = require('../src/utils/migrationIdentity');

const FAMILY_ID = '6a31a3baad464c94bb12e278';

async function safeHello() {
  try {
    const admin = mongoose.connection.db.admin();
    // Use hello if available, fallback to isMaster
    try {
      return await admin.command({ hello: 1 });
    } catch (e) {
      return await admin.command({ isMaster: 1 });
    }
  } catch (err) {
    return null;
  }
}

function approxEqual(a, b, tol = 0.5) {
  return Math.abs((Number(a) || 0) - (Number(b) || 0)) <= tol;
}

(async () => {
  console.log('Starting Step 2L preview script (read-only)');
  try {
    await connectDB();
  } catch (err) {
    console.error('Could not connect to DB:', err && err.message);
    process.exit(2);
  }

  // Fetch active investments for family (not deleted)
  let investments;
  try {
    investments = await Investment.find({ familyId: ObjectId(FAMILY_ID), isDeleted: false }).lean();
  } catch (err) {
    console.error('DB query failed:', err && err.message);
    await mongoose.disconnect();
    process.exit(2);
  }

  console.log(`Found ${investments.length} investments for family ${FAMILY_ID}`);

  const familyPreview = await previewService.generateFamilyPreview(FAMILY_ID, investments, { asOfDate: new Date() });

  // Only process the six active investments expected; list them concisely
  const previews = familyPreview.previews || [];

  console.log('\nFamily preview summary:');
  console.log('Total invested:', familyPreview.summary.totalInvested);
  console.log('Total current canonical:', familyPreview.summary.totalCurrentValue);
  console.log('Total gain/loss:', familyPreview.summary.totalGainLoss);

  // Map previews to ledger entries (in-memory)
  const ledgers = previews.map((p) => ledgerMapper.buildMigrationLedgerEntry(p));

  // Validate identities & uniqueness
  const identities = new Set();
  let identityUnique = true;
  for (const l of ledgers) {
    const key = `${String(l.investmentId)}|${String(l.migrationName)}|${String(l.migrationVersion)}`;
    if (identities.has(key)) {
      identityUnique = false;
    }
    identities.add(key);
  }

  // Run mapping twice and compare hashes
  const ledgers2 = previews.map((p) => ledgerMapper.buildMigrationLedgerEntry(p));

  const hashesStable = ledgers.every((l, idx) => {
    const l2 = ledgers2[idx];
    return l.migrationKey === l2.migrationKey && l.beforeHash === l2.beforeHash && l.afterHash === l2.afterHash;
  });

  // Modify a before value in-memory for first ledger and recompute hashes
  const modifiedLedgers = JSON.parse(JSON.stringify(ledgers));
  if (modifiedLedgers[0] && modifiedLedgers[0].beforeValues) {
    // tweak a migration-relevant field
    if (typeof modifiedLedgers[0].beforeValues.currentValue === 'number') {
      modifiedLedgers[0].beforeValues.currentValue = modifiedLedgers[0].beforeValues.currentValue + 1;
    } else {
      modifiedLedgers[0].beforeValues.amountInvested = (modifiedLedgers[0].beforeValues.amountInvested || 0) + 1;
    }
  }
  const newBeforeHash = migrationSafety.createStableHash(modifiedLedgers[0].beforeValues);

  // Perform specific validation checks per investment categories
  const summaryRows = [];
  for (const p of previews) {
    summaryRows.push({
      investmentId: p.investmentId,
      category: p.category,
      investedLegacy: p.before?.amountInvested ?? 'UNAVAILABLE',
      currentCanonical: p.valuation?.currentValue ?? 'UNAVAILABLE',
      classification: p.classification
    });
  }

  console.log('\nConcise investment summary (investmentId, category, investedLegacy, currentCanonical, classification):');
  summaryRows.forEach((r) => console.log('-', r.investmentId, r.category, r.investedLegacy, r.currentCanonical, r.classification));

  // Gold parent/child separation check: look for investments with recurringParentId
  const golds = investments.filter((inv) => (String(inv.category || inv.scheme || inv.type || '').toLowerCase().includes('gold')));

  console.log('\nGold investments discovered (concise):');
  golds.forEach((g) => console.log('-', g._id, 'amountInvested=', g.amountInvested, 'recurringParentId=', g.recurringParentId || 'NONE'));

  // FD, RD, PostOffice checks: find previews and print relevant fields
  const findByCat = (cat) => previews.find((x) => String(x.category).toUpperCase() === cat);
  const goldParentPreview = previews.find((x) => x.before && x.before.amountInvested && approxEqual(x.before.amountInvested, 17000, 500));

  console.log('\nPer-investment detailed checks (selected):');
  for (const p of previews) {
    console.log('\nInvestment:', p.investmentId, 'Category:', p.category);
    console.log('  invested legacy:', p.before?.amountInvested);
    console.log('  canonical current:', p.valuation?.currentValue);
    console.log('  gain/loss:', p.valuation?.gainLoss);
    console.log('  classification:', p.classification);
    console.log('  changes:', p.changes.map((c) => ({ field: c.field, action: c.action, reason: c.reason })));
    console.log('  rollback.available:', p.rollback?.available);
    // ensure rd rollback fields exist when category RD
    if (String(p.category).toUpperCase() === 'RD') {
      console.log('  rd before snapshot:', p.before.rd);
    }
    // fd: check before.fd.principalAmount
    if (String(p.category).toUpperCase() === 'FD') {
      console.log('  fd before principalAmount:', p.before.fd?.principalAmount);
    }
  }

  // Print ledger identity validations
  console.log('\nIdentity uniqueness across ledgers:', identityUnique ? 'OK' : 'DUPLICATES_FOUND');

  console.log('\nStable hashes across two mapping runs:', hashesStable ? 'OK' : 'MISMATCH');
  console.log('Before-hash changed after in-memory modification for first ledger:', ledgers[0] && ledgers[0].beforeHash !== newBeforeHash ? 'OK' : 'NO_CHANGE');

  // Validate that every ledger has required identity fields
  let identityFieldsOk = true;
  for (const l of ledgers) {
    if (!l.investmentId || String(l.familyId) !== FAMILY_ID || l.migrationName !== migrationIdentity.MIGRATION_NAME || l.migrationVersion !== migrationIdentity.MIGRATION_VERSION || l.migrationId !== migrationIdentity.MIGRATION_ID) {
      identityFieldsOk = false;
      break;
    }
  }
  console.log('\nIdentity fields validation:', identityFieldsOk ? 'OK' : 'FAIL');

  // Check rollback completeness using migrationSafety.validateMigrationSafety
  const rollbackIssues = [];
  for (const p of previews) {
    const vs = migrationSafety.validateMigrationSafety({ changes: p.changes, rollback: p.rollback?.beforeValues || p.rollback?.before || p.rollback || {}, category: p.category, requiresReview: p.requiresReview });
    if (!vs.valid) rollbackIssues.push({ investmentId: p.investmentId, missing: vs.missing });
  }
  console.log('\nRollback validation issues count:', rollbackIssues.length);
  rollbackIssues.forEach((i) => console.log(' -', i.investmentId, i.missing));

  // Compute classification counts
  const counts = { SAFE_TO_MIGRATE: 0, MINOR_DIFFERENCES_REQUIRE_REVIEW: 0, BLOCKED: 0 };
  for (const p of previews) {
    counts[p.classification] = (counts[p.classification] || 0) + 1;
  }
  console.log('\nClassification counts:', counts);

  // Family reconciliation views
  const legacyTotals = { invested: 0, currentValue: 0 };
  const canonicalTotals = { invested: 0, currentValue: 0 };
  const proposedAfterTotals = { invested: 0, currentValue: 0 };
  for (const p of previews) {
    legacyTotals.invested += Number(p.before?.amountInvested || 0);
    legacyTotals.currentValue += Number(p.before?.currentValue || 0);
    canonicalTotals.invested += Number(p.valuation?.investedAmount || 0);
    canonicalTotals.currentValue += Number(p.valuation?.currentValue || 0);
    proposedAfterTotals.invested += Number(p.after?.amountInvested || 0);
    proposedAfterTotals.currentValue += Number(p.after?.currentValue || 0);
  }
  console.log('\nFamily reconciliation:');
  console.log(' Legacy totals:', legacyTotals);
  console.log(' Canonical totals:', canonicalTotals);
  console.log(' Proposed after-values totals:', proposedAfterTotals);

  // Mongo topology / transaction capability
  const hello = await safeHello();
  let transactionSupport = 'TRANSACTION_SUPPORT_UNKNOWN';
  if (hello) {
    // modern hello response contains logicalSessionTimeoutMinutes and repl? or setName
    const hasSessions = hello.logicalSessionTimeoutMinutes != null;
    const isReplica = hello.setName != null || hello.msg === 'isdbgrid' || hello.ismaster === true;
    const serverVersion = hello.version || hello.maxWireVersion || null;
    if (hasSessions && (hello.setName || hello.msg === 'isdbgrid')) {
      // transactions require replica set or sharded cluster with sessions
      transactionSupport = 'TRANSACTION_SUPPORTED';
    } else if (!hasSessions) {
      transactionSupport = 'TRANSACTION_NOT_SUPPORTED';
    } else {
      transactionSupport = 'TRANSACTION_SUPPORT_UNKNOWN';
    }
    console.log('\nMongo hello/isMaster response (selected fields):', { setName: hello.setName, msg: hello.msg, logicalSessionTimeoutMinutes: hello.logicalSessionTimeoutMinutes, version: hello.version });
  } else {
    console.log('\nCould not determine Mongo topology via admin command');
  }

  // Final summary object to stdout (json)
  const final = {
    classificationCounts: counts,
    investmentsProcessed: previews.length,
    identityUnique,
    hashesStable,
    beforeHashChangedAfterMutation: ledgers[0] && ledgers[0].beforeHash !== newBeforeHash,
    rollbackIssues,
    legacyTotals,
    canonicalTotals,
    proposedAfterTotals,
    mongoHello: hello ? { setName: hello.setName, msg: hello.msg, logicalSessionTimeoutMinutes: hello.logicalSessionTimeoutMinutes, version: hello.version } : null,
    transactionSupport
  };

  console.log('\nFINAL_SUMMARY_JSON_START');
  console.log(JSON.stringify(final, null, 2));
  console.log('FINAL_SUMMARY_JSON_END\n');

  await mongoose.disconnect();
  process.exit(0);
})();
