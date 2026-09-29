const InvestmentMigrationAudit = require('../models/InvestmentMigrationAudit');
const { MIGRATION_NAME, MIGRATION_VERSION } = require('../utils/migrationIdentity');
const ledgerMapper = require('../utils/migrationLedgerMapper');
const { canTransitionMigrationStatus, createStableHash, stableStringify } = require('../utils/migrationSafety');

function getComparableSourceState(investment) {
  if (!investment || typeof investment !== 'object') return {};
  return ledgerMapper.buildCanonicalMigrationSourceSnapshot(investment);
}

function isRDLedger(ledger) {
  if (!ledger || typeof ledger !== 'object') return false;

  const categoryCandidates = [
    ledger?.category,
    ledger?.beforeValues?.category,
    ledger?.afterValues?.category,
    ledger?.rollbackData?.category,
    ledger?.scheme,
    ledger?.beforeValues?.scheme,
    ledger?.afterValues?.scheme,
    ledger?.rollbackData?.scheme
  ].filter((value) => typeof value === 'string' && value.trim().length > 0);

  const effectiveCategory = categoryCandidates.map((value) => String(value).trim().toUpperCase()).find(Boolean) || null;
  if (effectiveCategory && effectiveCategory !== 'RD') {
    // Category-first routing is required: TD/NSC/Post Office nested stub objects are not RD records.
    // Only actual RD values with meaningful amounts should trigger the RD hard gate.
  }

  const rdLikePaths = [
    ledger?.beforeValues?.rd,
    ledger?.afterValues?.rd,
    ledger?.rollbackData?.rd
  ].filter((value) => value && typeof value === 'object');

  for (const rd of rdLikePaths) {
    const numericIndicators = [
      Number(rd.monthlyInstallment),
      Number(rd.totalDeposited),
      Number(rd.maturityAmount),
      Number(rd.paidInstallments),
      Number(rd.completedInstallments)
    ];

    const hasMeaningfulRDData = numericIndicators.some((value) => Number.isFinite(value) && value > 0);
    const hasRDKeySet = ['monthlyInstallment', 'totalDeposited', 'maturityAmount', 'paidInstallments', 'completedInstallments'].some((key) => key in rd);

    if (effectiveCategory === 'RD') {
      return hasRDKeySet || hasMeaningfulRDData;
    }

    if (hasRDKeySet && hasMeaningfulRDData) {
      return true;
    }
  }

  return false;
}

function buildApprovalConflictResult(message, ledger = null) {
  return {
    status: 'APPROVAL_CONFLICT',
    result: 'APPROVAL_CONFLICT',
    message,
    ledger
  };
}

async function approveMigrationLedgerEntry({
  investmentId,
  migrationName = MIGRATION_NAME,
  migrationVersion = MIGRATION_VERSION,
  approvedBy = null,
  approvalNote = null,
  sourceInvestment = null,
  expectedStatus = null,
  session = null
} = {}) {
  if (!investmentId) {
    return {
      status: 'APPROVAL_CONFLICT',
      result: 'APPROVAL_CONFLICT',
      message: 'investmentId is required for approval'
    };
  }

  const query = {
    investmentId,
    migrationName,
    migrationVersion
  };

  const queryResult = await InvestmentMigrationAudit.findOne(query, null, session ? { session } : undefined);
  const existing = queryResult && typeof queryResult.lean === 'function' ? await queryResult.lean() : queryResult;
  if (!existing) {
    return buildApprovalConflictResult('No migration ledger found for approval', null);
  }

  if (expectedStatus && existing.status !== expectedStatus) {
    return buildApprovalConflictResult(`Ledger status conflict: expected ${expectedStatus} but found ${existing.status}`, existing);
  }

  if (sourceInvestment) {
    const sourceState = getComparableSourceState(sourceInvestment);
    const persistedState = existing.beforeValues || {};
    const normalizedSourceState = {};
    for (const key of Object.keys(persistedState)) {
      if (key in sourceState) normalizedSourceState[key] = sourceState[key];
    }
    const sourceSnapshot = stableStringify(normalizedSourceState);
    const persistedSnapshot = stableStringify(persistedState);
    if (sourceSnapshot !== persistedSnapshot) {
      return {
        status: 'STALE_SOURCE_DATA',
        result: 'STALE_SOURCE_DATA',
        message: 'source investment no longer matches the persisted ledger snapshot',
        ledger: existing,
        expectedBeforeValues: persistedState,
        currentBeforeValues: normalizedSourceState
      };
    }
  }

  if (existing.status === 'BLOCKED' || existing.status === 'FAILED' || existing.status === 'MIGRATED' || existing.status === 'ROLLED_BACK' || existing.status === 'SKIPPED') {
    return {
      status: 'INVALID_APPROVAL_STATE',
      result: 'INVALID_APPROVAL_STATE',
      message: `Approval is not permitted while ledger status is ${existing.status}`,
      ledger: existing
    };
  }

  const transitionAllowed = canTransitionMigrationStatus(existing.status, 'APPROVED');
  if (!transitionAllowed) {
    return {
      status: 'INVALID_APPROVAL_STATE',
      result: 'INVALID_APPROVAL_STATE',
      message: `Status transition ${existing.status}->APPROVED is not allowed`,
      ledger: existing
    };
  }

  if (existing.eligibleForMigration === false || isRDLedger(existing)) {
    return {
      status: 'RD_SEMANTICS_REVIEW_REQUIRED',
      result: 'RD_SEMANTICS_REVIEW_REQUIRED',
      message: 'RD semantics require explicit review before migration approval can be considered',
      ledger: existing
    };
  }

  const updateFilter = {
    _id: existing._id,
    status: existing.status
  };

  const update = {
    $set: {
      status: 'APPROVED',
      approvedAt: new Date(),
      approvedBy: approvedBy || null,
      approvalNote: approvalNote || null,
      migrationNotes: approvalNote || existing.migrationNotes || null
    }
  };

  const updated = await InvestmentMigrationAudit.findOneAndUpdate(updateFilter, update, {
    new: true,
    runValidators: true,
    session
  });

  if (!updated) {
    return buildApprovalConflictResult('Approval conflict: ledger changed before approval was applied', existing);
  }

  return {
    status: 'APPROVED',
    result: 'APPROVED',
    message: 'Ledger entry approved explicitly',
    ledger: updated,
    approvedBy,
    approvalNote
  };
}

module.exports = {
  approveMigrationLedgerEntry,
  getComparableSourceState,
  isRDLedger
};
