const mongoose = require('mongoose');
const { parseDbNameFromUri } = require('./db');

/**
 * Verify that the active mongoose connection is an isolated test database and that
 * test persistence is explicitly allowed via environment variables.
 *
 * Returns an object: { ok: boolean, reason?: string, dbName?: string }
 * - ok: true only when all checks pass
 */
async function verifyTestDbIsolation({ allowEnvVar = 'ALLOW_RD_PERSIST_TEST' } = {}) {
  const result = { ok: false };

  if (!mongoose || !mongoose.connection) {
    result.reason = 'NO_MONGOOSE_CONNECTION_OBJECT';
    return result;
  }

  const ready = mongoose.connection.readyState === 1;
  if (!ready) {
    result.reason = 'MONGOOSE_NOT_CONNECTED';
    return result;
  }

  let dbName = null;
  try {
    if (mongoose.connection.db && mongoose.connection.db.databaseName) dbName = mongoose.connection.db.databaseName;
  } catch (e) {
    // ignore
  }

  result.dbName = dbName || null;

  const configuredTestUri = process.env.MONGO_TEST_URI;
  const configuredProdUri = process.env.MONGO_URI;
  const configuredTestDb = parseDbNameFromUri(configuredTestUri);
  const configuredProdDb = parseDbNameFromUri(configuredProdUri);

  if (process.env.NODE_ENV !== 'test') {
    result.reason = 'NODE_ENV_NOT_TEST';
    return result;
  }

  if (process.env[allowEnvVar] !== 'true') {
    result.reason = 'ALLOW_RD_PERSIST_TEST_NOT_ENABLED';
    return result;
  }

  if (!configuredTestUri) {
    result.reason = 'MONGO_TEST_URI_NOT_CONFIGURED';
    return result;
  }

  if (configuredTestDb && dbName && configuredTestDb !== dbName) {
    result.reason = 'CONNECTED_DB_NAME_DOES_NOT_MATCH_CONFIGURED_TEST_DB';
    return result;
  }

  if (dbName) {
    const lowered = dbName.toLowerCase();
    const looksLikeTest = lowered.includes('test') || lowered.endsWith('_test') || lowered.includes('ci');
    if (!looksLikeTest) {
      if (configuredProdDb && configuredProdDb === dbName) {
        result.reason = 'CONNECTED_DB_APPEARS_TO_BE_PRODUCTION_DB';
        return result;
      }
      result.reason = 'CONNECTED_DB_NAME_NOT_TEST_LIKE';
      return result;
    }
  }

  result.ok = true;
  return result;
}

module.exports = { verifyTestDbIsolation };