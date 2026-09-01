const wealthService = require('../services/wealth.service');

/**
 * Run monthly snapshot for all families. This job can be scheduled by the external scheduler.
 * For safety this file exports functions that can be used by crons.
 */

async function storeSnapshotForFamily(familyId, snapshotDate, asOfDate = new Date()) {
  return wealthService.storeMonthlySnapshot(familyId, snapshotDate, asOfDate);
}

module.exports = {
  storeSnapshotForFamily
};
