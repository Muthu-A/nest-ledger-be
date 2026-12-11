"use strict";

const DEFAULT_MESSAGES = {
  INVALID_PERIOD: "Invalid month format. Use YYYY-MM.",
  FUTURE_PERIOD_NOT_ALLOWED: "Future reporting months are not supported."
};

class PeriodValidationError extends Error {
  constructor(code = "INVALID_PERIOD", message) {
    const normalizedCode = Object.prototype.hasOwnProperty.call(
      DEFAULT_MESSAGES,
      code
    )
      ? code
      : "INVALID_PERIOD";
    const customMessage =
      typeof message === "string" && message.trim() !== ""
        ? message
        : DEFAULT_MESSAGES[normalizedCode];

    super(customMessage);
    this.name = "PeriodValidationError";
    this.code = normalizedCode;
  }
}

module.exports = PeriodValidationError;
