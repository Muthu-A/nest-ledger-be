"use strict";

const {
  buildReportingPeriod,
  parseReportingMonth
} = require("../utils/businessPeriod");
const PeriodValidationError = require("../errors/PeriodValidationError");

function sendPeriodError(res, error) {
  return res.status(400).json({
    success: false,
    code: error.code,
    message: error.message
  });
}

function toMonthRange(period) {
  const [year, month] = period.month.split("-").map(Number);
  return {
    year,
    month,
    monthKey: period.month,
    startDate: period.start,
    endDate: period.endExclusive
  };
}

function monthCompatibilityMiddleware(req, res, next) {
  try {
    const month = req.query?.month;
    if (month === undefined || month === null) {
      return next();
    }

    req.monthRange = toMonthRange(buildReportingPeriod(month));
    return next();
  } catch (error) {
    if (error instanceof PeriodValidationError) {
      return sendPeriodError(res, error);
    }
    return next(error);
  }
}

function expenseDashboardPeriodMiddleware(req, res, next) {
  try {
    const month = parseReportingMonth(req.query?.month);
    req.monthRange = toMonthRange(buildReportingPeriod(month));
    return next();
  } catch (error) {
    if (error instanceof PeriodValidationError) {
      return sendPeriodError(res, error);
    }
    return next(error);
  }
}

function rejectExplicitDateRange(req, res, next) {
  if (
    Object.prototype.hasOwnProperty.call(req.query || {}, "startDate") ||
    Object.prototype.hasOwnProperty.call(req.query || {}, "endDate")
  ) {
    return sendPeriodError(
      res,
      new PeriodValidationError(
        "INVALID_PERIOD",
        "Explicit startDate and endDate are not supported for this route."
      )
    );
  }
  return next();
}

module.exports = monthCompatibilityMiddleware;
module.exports.monthCompatibilityMiddleware = monthCompatibilityMiddleware;
module.exports.expenseDashboardPeriodMiddleware =
  expenseDashboardPeriodMiddleware;
module.exports.rejectExplicitDateRange = rejectExplicitDateRange;
