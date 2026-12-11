declare class PeriodValidationError extends Error {
  readonly code: "INVALID_PERIOD" | "FUTURE_PERIOD_NOT_ALLOWED";

  constructor(
    code?: string,
    message?: string
  );
}

export = PeriodValidationError;
