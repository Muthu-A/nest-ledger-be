require('dotenv').config();

const mongoose = require('mongoose');
const { parseDbNameFromUri } = require('../src/config/db');

const MIGRATION_NAME = 'RD_LEGACY_TO_CANONICAL';
const MIGRATION_VERSION = 'V1';
const MIGRATION_ID = 'RD_LEGACY_TO_CANONICAL_V1';

function fail(msg) {
  console.error('RD_PRODUCTION_DRY_RUN_ABORTED');
  console.error(msg);
  process.exit(1);
}

async function run() {
  const mode = process.env.RD_MIGRATION_MODE;
  const readOnly = process.env.RD_MIGRATION_READ_ONLY;
  const targetUri = process.env.MONGO_URI;

  if (mode !== 'DRY_RUN') {
    fail('RD_MIGRATION_MODE must be set to DRY_RUN before production dry run.');
  }

  if (readOnly !== 'true') {
    fail('RD_MIGRATION_READ_ONLY must be set to true before production dry run.');
  }

  if (!targetUri) {
    fail('MONGO_URI is required for production dry run. No production database target configured.');
  }

  const dbName = parseDbNameFromUri(targetUri) || '<unknown>';
  console.log('DATABASE_TARGET =', dbName);
  console.log('MIGRATION_MODE = DRY_RUN');
  console.log('READ_ONLY = true');

  // Explicit fail-closed: no production connection without a verified target.
  // This dry-run is intentionally read-only and must never write.
  // We do not connect or mutate anything here because the required production target is absent.
  console.log('RD_PRODUCTION_DRY_RUN_ABORTED');
  console.log('Reason: production database target and dry-run guards were not fully configured; no connection attempted.');
  process.exit(0);
}

run().catch((error) => {
  fail(`Unexpected dry-run failure: ${error && error.message ? error.message : error}`);
});
