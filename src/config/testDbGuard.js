const mongoose = require('mongoose');

const ALLOWED_LOCAL_TEST_DB_NAME = 'nestledger_funding_test';
const ALLOWED_TEST_HOST = '127.0.0.1';
const ALLOWED_TEST_PORT = 27018;
const APPROVED_TEST_URI = `mongodb://${ALLOWED_TEST_HOST}:${ALLOWED_TEST_PORT}/${ALLOWED_LOCAL_TEST_DB_NAME}`;

function parseDbNameFromUri(uri) {
 if (!uri) return null;
 try {
   const withScheme = uri.startsWith('mongodb+srv://') ? uri.replace('mongodb+srv://', 'mongodb://') : uri;
   const parsed = new URL(withScheme);
   const pathname = parsed.pathname || '';
   if (pathname.length > 1) return decodeURIComponent(pathname.replace(/^\//, ''));
   return null;
 } catch (e) {
   return null;
 }
}

function parseTestMongoUri(uri) {
 if (!uri || typeof uri !== 'string') {
   return { ok: false, reason: 'MONGO_TEST_URI_NOT_CONFIGURED' };
 }

 const trimmed = uri.trim();
 if (!trimmed) {
   return { ok: false, reason: 'MONGO_TEST_URI_NOT_CONFIGURED' };
 }

 let parsed;
 try {
   parsed = new URL(trimmed);
 } catch (error) {
   return { ok: false, reason: 'MONGO_TEST_URI_INVALID' };
 }

 if (parsed.protocol !== 'mongodb:') {
   return { ok: false, reason: 'MONGO_TEST_URI_SCHEME_NOT_ALLOWED' };
 }

 if (parsed.username || parsed.password) {
   return { ok: false, reason: 'MONGO_TEST_URI_CREDENTIALS_NOT_ALLOWED' };
 }

 if (parsed.search || parsed.hash) {
   return { ok: false, reason: 'MONGO_TEST_URI_QUERY_OR_FRAGMENT_NOT_ALLOWED' };
 }

 if (parsed.hostname !== ALLOWED_TEST_HOST) {
   return { ok: false, reason: 'MONGO_TEST_URI_HOST_NOT_ALLOWED' };
 }

 if (parsed.port !== String(ALLOWED_TEST_PORT)) {
   return { ok: false, reason: 'MONGO_TEST_URI_PORT_NOT_ALLOWED' };
 }

 const pathname = parsed.pathname || '';
 if (!pathname || pathname === '/' || pathname.includes('//')) {
   return { ok: false, reason: 'MONGO_TEST_URI_MISSING_DATABASE_NAME' };
 }

 if (pathname !== `/${ALLOWED_LOCAL_TEST_DB_NAME}`) {
   return { ok: false, reason: 'MONGO_TEST_URI_DATABASE_NAME_NOT_ALLOWED' };
 }

 try {
   const decoded = decodeURIComponent(pathname);
   if (decoded !== `/${ALLOWED_LOCAL_TEST_DB_NAME}`) {
     return { ok: false, reason: 'MONGO_TEST_URI_DATABASE_NAME_NOT_ALLOWED' };
   }
 } catch (error) {
   return { ok: false, reason: 'MONGO_TEST_URI_INVALID' };
 }

 if (parsed.host !== `${ALLOWED_TEST_HOST}:${ALLOWED_TEST_PORT}`) {
   return { ok: false, reason: 'MONGO_TEST_URI_HOST_NOT_ALLOWED' };
 }

 if (trimmed !== APPROVED_TEST_URI) {
   return { ok: false, reason: 'MONGO_TEST_URI_NOT_APPROVED_FOR_LOCAL_TEST_ONLY' };
 }

 return { ok: true, dbName: ALLOWED_LOCAL_TEST_DB_NAME, uri: trimmed };
}

function validateTestMongoConfig({ env = process.env, allowEnvVar = 'ALLOW_RD_PERSIST_TEST' } = {}) {
 if (env.NODE_ENV !== 'test') {
   return { ok: false, reason: 'NODE_ENV_NOT_TEST' };
 }

 if (env[allowEnvVar] !== 'true') {
   return { ok: false, reason: 'ALLOW_RD_PERSIST_TEST_NOT_ENABLED' };
 }

 if (!env.MONGO_TEST_URI) {
   return { ok: false, reason: 'MONGO_TEST_URI_NOT_CONFIGURED' };
 }

 const testUriCheck = parseTestMongoUri(env.MONGO_TEST_URI);
 if (!testUriCheck.ok) {
   return { ok: false, reason: testUriCheck.reason };
 }

 return { ok: true, dbName: testUriCheck.dbName, uri: testUriCheck.uri };
}

function isAllowedLocalTestHost(hostname) {
 return hostname === ALLOWED_TEST_HOST;
}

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
  const testConfig = validateTestMongoConfig({ env: process.env, allowEnvVar });

  if (!testConfig.ok) {
    result.reason = testConfig.reason;
    return result;
  }

  const testUriCheck = parseTestMongoUri(configuredTestUri);
  if (!testUriCheck.ok) {
    result.reason = testUriCheck.reason;
    return result;
  }

  if (!dbName) {
    result.reason = 'CONNECTED_DB_NAME_UNAVAILABLE';
    return result;
  }

  if (dbName !== testUriCheck.dbName) {
    result.reason = 'CONNECTED_DB_NAME_DOES_NOT_MATCH_CONFIGURED_TEST_DB';
    return result;
  }

  if (dbName !== ALLOWED_LOCAL_TEST_DB_NAME) {
    if (configuredProdDb && configuredProdDb === dbName) {
      result.reason = 'CONNECTED_DB_APPEARS_TO_BE_PRODUCTION_DB';
      return result;
    }
    result.reason = 'CONNECTED_DB_NAME_NOT_TEST_LIKE';
    return result;
  }

  result.ok = true;
  return result;
}
 
module.exports = {
  ALLOWED_LOCAL_TEST_DB_NAME,
  ALLOWED_TEST_HOST: ALLOWED_TEST_HOST,
  ALLOWED_TEST_HOSTS: new Set([ALLOWED_TEST_HOST]),
  APPROVED_TEST_URI,
  isAllowedLocalTestHost,
  parseDbNameFromUri,
  parseTestMongoUri,
  validateTestMongoConfig,
  verifyTestDbIsolation
};