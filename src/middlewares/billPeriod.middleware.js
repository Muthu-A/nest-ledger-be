"use strict";

const {
  buildReportingPeriod,
  parseReportingMonth
} = require("../utils/businessPeriod");
const PeriodValidationError = require("../errors/PeriodValidationError");

const MONTH_PATTERN = /^(?:[1-9]|1[0-2])$/;
const YEAR_PATTERN = /^[0-9]{4}$/;

function invalidPeriod(message) {
  return new PeriodValidationError("INVALID_PERIOD", message);
}

function billPeriodMiddleware(req, res, next) {
  try {
    const now = new Date();
    const currentMonth = parseReportingMonth(null, now);
    const [currentYear, currentMonthNumber] = currentMonth
      .split("-")
      .map(Number);
    const monthValue = req.query?.month;
    const yearValue = req.query?.year;

    let month = currentMonthNumber;
    let year = currentYear;

    if (monthValue !== undefined && monthValue !== null) {
      const monthMatch =
        typeof monthValue === "string" ? MONTH_PATTERN.exec(monthValue) : null;
      if (!monthMatch || monthMatch[0] !== monthValue) {
        throw invalidPeriod("Invalid month format. Use 1 through 12.");
      }
      month = Number(monthValue);
    }

    if (yearValue !== undefined && yearValue !== null) {
      if (
        typeof yearValue !== "string" ||
        yearValue.length !== 4 ||
        !YEAR_PATTERN.test(yearValue)
      ) {
        throw invalidPeriod("Invalid year format. Use YYYY between 1000 and 9999.");
      }
      year = Number(yearValue);
      if (year < 1000 || year > 9999) {
        throw invalidPeriod("Invalid year format. Use YYYY between 1000 and 9999.");
      }
    }

    const period = buildReportingPeriod(
      `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`,
      now
    );
    req.billPeriod = {
      ...period,
      year,
      monthNumber: month
    };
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

module.exports = billPeriodMiddleware;
module.exports.billPeriodMiddleware = billPeriodMiddleware;
