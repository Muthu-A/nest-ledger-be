"use strict";

const { buildReportingPeriod } = require("../utils/businessPeriod");
const PeriodValidationError = require("../errors/PeriodValidationError");

function financialPeriodMiddleware(req, res, next) {
  try {
    if (
      Object.prototype.hasOwnProperty.call(req.query || {}, "startDate") ||
      Object.prototype.hasOwnProperty.call(req.query || {}, "endDate")
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PERIOD",
        message:
          "Explicit startDate and endDate are not supported for this route."
      });
    }

    req.period = buildReportingPeriod(req.query?.month ?? null);
    return next();
  } catch (error) {
    if (error instanceof PeriodValidationError) {
      return res.status(400).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    return next(error);
  }
}

module.exports = financialPeriodMiddleware;
module.exports.financialPeriodMiddleware = financialPeriodMiddleware;
