const mongoose = require("mongoose");
const { URL } = require('url');

/**
 * Connect to MongoDB.
 * - In test runs, strict fail-closed behavior requires MONGO_TEST_URI to be set.
 * - Production behavior remains unchanged when not in test mode.
 */
const connectDB = async (opts = {}) => {
  const preferTest = process.env.NODE_ENV === 'test' || opts.forceTest === true;
  const testUri = process.env.MONGO_TEST_URI;
  const prodUri = process.env.MONGO_URI;

  if (preferTest) {
    const { validateTestMongoConfig } = require('./testDbGuard');
    const configCheck = validateTestMongoConfig({ env: process.env, allowEnvVar: 'ALLOW_RD_PERSIST_TEST' });
    if (!configCheck.ok) {
      throw new Error(configCheck.reason);
    }
  }

  if (preferTest && !testUri) {
    throw new Error('MONGO_TEST_URI is required when NODE_ENV=test');
  }

  const uri = preferTest ? testUri : prodUri;
  if (!uri) {
    console.error('MongoDB connection error: no MONGO_URI or MONGO_TEST_URI configured');
    process.exit(1);
  }

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
  } catch (error) {
    console.error("MongoDB connection error:", error);
    process.exit(1);
  }
};

module.exports = connectDB;
