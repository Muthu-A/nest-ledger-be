const { validateTestMongoConfig } = require('../src/config/testDbGuard');

function getValidatedTestMongoUri({ env = process.env, allowEnvVar = 'ALLOW_RD_PERSIST_TEST' } = {}) {
  const config = validateTestMongoConfig({ env, allowEnvVar });
  if (!config.ok) {
    throw new Error(config.reason);
  }
  return config.uri;
}

module.exports = {
  getValidatedTestMongoUri
};
