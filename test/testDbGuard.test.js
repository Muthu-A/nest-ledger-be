const assert = require('assert');
const mongoose = require('mongoose');
const {
  parseTestMongoUri,
  validateTestMongoConfig,
  ALLOWED_LOCAL_TEST_DB_NAME,
  APPROVED_TEST_URI,
  verifyTestDbIsolation
} = require('../src/config/testDbGuard');
const { getValidatedTestMongoUri } = require('./testMongoPreflight');

function run() {
  const approved = parseTestMongoUri(APPROVED_TEST_URI);
  assert.strictEqual(approved.ok, true, 'approved URI is accepted');
  assert.strictEqual(approved.dbName, ALLOWED_LOCAL_TEST_DB_NAME, 'approved DB name is preserved');

  const rejectedUris = [
    'mongodb://localhost:27018/nestledger_funding_test',
    'mongodb://[::1]:27018/nestledger_funding_test',
    'mongodb://127.0.0.1:27017/nestledger_funding_test',
    'mongodb://127.0.0.1:27018/',
    'mongodb://127.0.0.1:27018/nestledger_test',
    'mongodb://127.0.0.1:27018/%6e%65%73%74%6c%65%64%67%65%72%5f%66%75%6e%64%69%6e%67%5f%74%65%73%74',
    'mongodb://example.com:27018/nestledger_funding_test',
    'mongodb+srv://127.0.0.1/nestledger_funding_test',
    'mongodb://user:pass@127.0.0.1:27018/nestledger_funding_test',
    'mongodb://127.0.0.1:27018/nestledger_funding_test?authSource=admin',
    'mongodb://127.0.0.1:27018/nestledger_funding_test#fragment',
    'mongodb://127.0.0.1/nestledger_funding_test',
    'mongodb://127.0.0.1:27018',
    'mongodb://0.0.0.0:27018/nestledger_funding_test',
    'not-a-uri',
    ''
  ];

  for (const uri of rejectedUris) {
    const parsed = parseTestMongoUri(uri);
    assert.strictEqual(parsed.ok, false, `rejected URI form should fail closed: ${uri}`);
  }

  const malformedEncoded = parseTestMongoUri('mongodb://127.0.0.1:27018/%E0%A4%A');
  assert.strictEqual(malformedEncoded.ok, false, 'malformed path escape fails closed');

  const validConfig = validateTestMongoConfig({ env: { NODE_ENV: 'test', ALLOW_RD_PERSIST_TEST: 'true', MONGO_TEST_URI: APPROVED_TEST_URI } });
  assert.strictEqual(validConfig.ok, true, 'valid test config passes preflight');

  const helperValidUri = getValidatedTestMongoUri({ env: { NODE_ENV: 'test', ALLOW_RD_PERSIST_TEST: 'true', MONGO_TEST_URI: APPROVED_TEST_URI } });
  assert.strictEqual(helperValidUri, APPROVED_TEST_URI, 'helper returns the validated approved URI');

  let helperRejected = false;
  try {
    getValidatedTestMongoUri({ env: { NODE_ENV: 'test', ALLOW_RD_PERSIST_TEST: 'true', MONGO_TEST_URI: 'mongodb://127.0.0.1:27018/nestledger_test' } });
  } catch (error) {
    helperRejected = true;
  }
  assert.strictEqual(helperRejected, true, 'helper rejects invalid config before client connection');

  const invalidConfigHost = validateTestMongoConfig({ env: { NODE_ENV: 'test', ALLOW_RD_PERSIST_TEST: 'true', MONGO_TEST_URI: 'mongodb://localhost:27018/nestledger_funding_test' } });
  assert.strictEqual(invalidConfigHost.ok, false, 'wrong host fails preflight');

  const invalidConfigPort = validateTestMongoConfig({ env: { NODE_ENV: 'test', ALLOW_RD_PERSIST_TEST: 'true', MONGO_TEST_URI: 'mongodb://127.0.0.1:27017/nestledger_funding_test' } });
  assert.strictEqual(invalidConfigPort.ok, false, 'wrong port fails preflight');

  const invalidConfigMissingFlag = validateTestMongoConfig({ env: { NODE_ENV: 'test', MONGO_TEST_URI: APPROVED_TEST_URI } });
  assert.strictEqual(invalidConfigMissingFlag.ok, false, 'missing opt-in fails preflight');

  const invalidConfigWrongEnv = validateTestMongoConfig({ env: { NODE_ENV: 'development', ALLOW_RD_PERSIST_TEST: 'true', MONGO_TEST_URI: APPROVED_TEST_URI } });
  assert.strictEqual(invalidConfigWrongEnv.ok, false, 'wrong NODE_ENV fails preflight');

  console.log('testDbGuard validation tests passed');
}

async function runEnvironmentChecks() {
  const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ALLOW_RD_PERSIST_TEST: process.env.ALLOW_RD_PERSIST_TEST,
    MONGO_TEST_URI: process.env.MONGO_TEST_URI,
    MONGO_URI: process.env.MONGO_URI
  };
  const originalConnection = mongoose.connection;
  const connectDB = require('../src/config/db');

  try {
    delete process.env.NODE_ENV;
    delete process.env.ALLOW_RD_PERSIST_TEST;
    delete process.env.MONGO_TEST_URI;
    delete process.env.MONGO_URI;

    Object.defineProperty(mongoose, 'connection', {
      value: { readyState: 1, db: { databaseName: ALLOWED_LOCAL_TEST_DB_NAME } },
      configurable: true,
      writable: true
    });

    const noEnv = await verifyTestDbIsolation();
    assert.strictEqual(noEnv.ok, false, 'guard rejects missing env state');
    assert.strictEqual(noEnv.reason, 'NODE_ENV_NOT_TEST', 'missing NODE_ENV is reported after connection check');

    process.env.NODE_ENV = 'test';
    const missingOptIn = await verifyTestDbIsolation();
    assert.strictEqual(missingOptIn.ok, false, 'guard rejects missing explicit opt-in');
    assert.strictEqual(missingOptIn.reason, 'ALLOW_RD_PERSIST_TEST_NOT_ENABLED', 'missing opt-in is reported');

    process.env.ALLOW_RD_PERSIST_TEST = 'true';
    const missingUri = await verifyTestDbIsolation();
    assert.strictEqual(missingUri.ok, false, 'guard rejects missing MONGO_TEST_URI');
    assert.strictEqual(missingUri.reason, 'MONGO_TEST_URI_NOT_CONFIGURED', 'missing test URI is reported');

    process.env.MONGO_TEST_URI = APPROVED_TEST_URI;
    Object.defineProperty(mongoose, 'connection', {
      value: { readyState: 0 },
      configurable: true,
      writable: true
    });
    const disconnected = await verifyTestDbIsolation();
    assert.strictEqual(disconnected.ok, false, 'guard rejects disconnected Mongoose state');
    assert.strictEqual(disconnected.reason, 'MONGOOSE_NOT_CONNECTED', 'disconnected state is reported');

    Object.defineProperty(mongoose, 'connection', {
      value: { readyState: 1, db: { databaseName: 'other_db_name' } },
      configurable: true,
      writable: true
    });
    const mismatchedDb = await verifyTestDbIsolation();
    assert.strictEqual(mismatchedDb.ok, false, 'guard rejects mismatched connected database name');
    assert.strictEqual(mismatchedDb.reason, 'CONNECTED_DB_NAME_DOES_NOT_MATCH_CONFIGURED_TEST_DB', 'mismatch is reported');

    const originalConnect = mongoose.connect;
    let connectCalled = false;
    mongoose.connect = async function(uri, opts) {
      connectCalled = true;
      assert.strictEqual(uri, APPROVED_TEST_URI, 'valid config reaches mongoose.connect');
      return Promise.resolve();
    };

    process.env.NODE_ENV = 'test';
    process.env.ALLOW_RD_PERSIST_TEST = 'true';
    process.env.MONGO_TEST_URI = APPROVED_TEST_URI;
    delete process.env.MONGO_URI;
    await connectDB({ forceTest: true });
    assert.strictEqual(connectCalled, true, 'valid test config reaches mongoose.connect');

    mongoose.connect = async function() {
      throw new Error('connect should not be called for invalid config');
    };
    delete process.env.ALLOW_RD_PERSIST_TEST;
    await assert.rejects(async () => connectDB({ forceTest: true }), /ALLOW_RD_PERSIST_TEST_NOT_ENABLED|MONGO_TEST_URI_NOT_CONFIGURED|NODE_ENV_NOT_TEST/,
      'invalid test config rejects before mongoose.connect');

    console.log('testDbGuard environment gating tests passed');
  } finally {
    Object.defineProperty(mongoose, 'connection', {
      value: originalConnection,
      configurable: true,
      writable: true
    });
    if (originalEnv.NODE_ENV === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalEnv.NODE_ENV;
    if (originalEnv.ALLOW_RD_PERSIST_TEST === undefined) delete process.env.ALLOW_RD_PERSIST_TEST; else process.env.ALLOW_RD_PERSIST_TEST = originalEnv.ALLOW_RD_PERSIST_TEST;
    if (originalEnv.MONGO_TEST_URI === undefined) delete process.env.MONGO_TEST_URI; else process.env.MONGO_TEST_URI = originalEnv.MONGO_TEST_URI;
    if (originalEnv.MONGO_URI === undefined) delete process.env.MONGO_URI; else process.env.MONGO_URI = originalEnv.MONGO_URI;
  }
}

(async function main() {
  try {
    run();
    await runEnvironmentChecks();
    console.log('testDbGuard validation tests passed');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
})();
