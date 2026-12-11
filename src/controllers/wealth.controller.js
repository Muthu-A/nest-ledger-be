const wealthService = require('../services/wealth.service');
const wealthResponseMapper = require('../services/wealthResponse.mapper');
const FamilyMember = require('../models/FamilyMember');
const Family = require('../models/Family');
const PeriodValidationError = require('../errors/PeriodValidationError');

// GET /api/wealth/summary
async function getWealthSummary(req, res) {
  try {
    const user = req.user;
    if (!user) return res.status(401).json({ success: false, message: 'Unauthorized' });

    // find family membership
    const membership = await FamilyMember.findOne({ userId: user._id }).lean();
    if (!membership) return res.status(403).json({ success: false, message: 'User not part of any family' });

    const family = await Family.findById(membership.familyId).lean();
    if (!family) return res.status(404).json({ success: false, message: 'Family not found' });

    const memberCount = await FamilyMember.countDocuments({ familyId: family._id });
    const result = await wealthService.getWealthSummary(
      membership.familyId,
      new Date(),
      req.query?.month
    );
    const response = wealthResponseMapper.mapWealthSummaryToFamilyWealth(
      {
        name: family.name,
        memberCount
      },
      result
    );

    return res.json(response);
  } catch (err) {
    if (err instanceof PeriodValidationError) {
      return res.status(400).json({
        success: false,
        code: err.code,
        message: err.message
      });
    }
    console.error('Wealth summary error:', err.message || err);
    return res.status(500).json({ success: false, message: 'Failed to fetch wealth summary' });
  }
}

module.exports = {
  getWealthSummary
};
