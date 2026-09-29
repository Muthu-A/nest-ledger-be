const MIGRATION_NAME = 'WEALTH_CANONICAL_VALUATION';
const MIGRATION_VERSION = 'V1';
const MIGRATION_ID = `${MIGRATION_NAME}_${MIGRATION_VERSION}`; // WEALTH_CANONICAL_VALUATION_V1

function getMigrationName() {
  return MIGRATION_NAME;
}

function getMigrationVersion() {
  return MIGRATION_VERSION;
}

function getMigrationId() {
  return MIGRATION_ID;
}

function getMigrationKey(investmentId, migrationName = MIGRATION_NAME, migrationVersion = MIGRATION_VERSION) {
  return `${String(investmentId)}:${String(migrationName)}:${String(migrationVersion)}`;
}

function normalizeRevisionForCompatibility(revision) {
  if (revision === null || revision === undefined || revision === '') {
    return 1;
  }

  const parsed = Number(revision);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Revision must be a positive integer; received ${String(revision)}`);
  }

  return parsed;
}

function getMigrationRevisionId({
  investmentId,
  migrationName = MIGRATION_NAME,
  migrationVersion = MIGRATION_VERSION,
  revision = null
} = {}) {
  if (investmentId === null || investmentId === undefined || investmentId === '') {
    throw new Error('investmentId is required to build a migration revision ID');
  }

  const normalizedRevision = normalizeRevisionForCompatibility(revision);
  return `${String(investmentId)}:${String(migrationName)}:${String(migrationVersion)}:revision:${normalizedRevision}`;
}

module.exports = {
  MIGRATION_NAME,
  MIGRATION_VERSION,
  MIGRATION_ID,
  getMigrationName,
  getMigrationVersion,
  getMigrationId,
  getMigrationKey,
  normalizeRevisionForCompatibility,
  getMigrationRevisionId
};
