export type PeriodStatus = "current" | "historical";

export interface PreviousReportingPeriod {
  month: string;
  timezone: "Asia/Kolkata";
  status: PeriodStatus;
  start: Date;
  endExclusive: Date;
  previousMonth: string | null;
  previousPeriod: null;
  yearToDateStart: Date;
}

export interface ReportingPeriod {
  month: string;
  timezone: "Asia/Kolkata";
  status: PeriodStatus;
  start: Date;
  endExclusive: Date;
  previousMonth: string | null;
  previousPeriod: PreviousReportingPeriod | null;
  yearToDateStart: Date;
}

export function parseReportingMonth(
  month?: string | null,
  now?: Date
): string;

export function getMonthStartUtc(month: string): Date;

export function getMonthEndExclusiveUtc(month: string): Date;

export function getPreviousMonth(month: string): string | null;

export function getYearToDateStartUtc(month: string): Date;

export function isCurrentBusinessMonth(
  month?: string | null,
  now?: Date
): boolean;

export function isPartialPeriod(
  month?: string | null,
  now?: Date
): boolean;

export function buildReportingPeriod(
  month?: string | null,
  now?: Date
): ReportingPeriod;
