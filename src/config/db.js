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

  if (preferTest && !testUri) {
    throw new Error('MONGO_TEST_URI is required when NODE_ENV=test');
  }

  const uri = preferTest ? testUri : prodUri;
  if (!uri) {
    console.error('MongoDB connection error: no MONGO_URI or MONGO_TEST_URI configured');
    process.exit(1);
  }

  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  } catch (error) {
    console.error("MongoDB connection error:", error && error.message ? error.message : error);
    process.exit(1);
  }
};

/**
 * Safely parse a Mongo URI to extract the database name when present.
 * Returns null if it cannot be determined.
 */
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

module.exports = connectDB;
module.exports.parseDbNameFromUri = parseDbNameFromUri;
