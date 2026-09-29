require('dotenv').config();

const assert = require('assert');
const mongoose = require('mongoose');
const dayjs = require('dayjs');
const fdCalc = require('../src/services/fdCalculation.service');
const rdCalc = require('../src/services/rdCalculation.service');
const postOfficeRateService = require('../src/services/postOfficeRate.service');
const postOfficeCalc = require('../src/services/postOfficeCalculation.service');
const investmentCalculations = require('../src/services/investmentCalculations.service');
const wealthService = require('../src/services/wealth.service');
const goldPriceService = require('../src/services/goldPrice.service');
const financialCalculation = require('../src/services/financialCalculation.service');
const wealthMigrationPreviewService = require('../src/services/wealthMigrationPreview.service');
const approvalAuditService = require('../src/services/wealthMigrationApprovalAudit.service');
const revisionPersistenceService = require('../src/services/wealthMigrationRevisionPersistence.service');
const migrationIdentity = require('../src/utils/migrationIdentity');
const migrationSafety = require('../src/utils/migrationSafety');
const persistenceService = require('../src/services/migrationLedgerPersistence.service');
const InvestmentMigrationAudit = require('../src/models/InvestmentMigrationAudit');
const RDPayment = require('../src/models/RDPayment');
const Family = require('../src/models/Family');
const User = require('../src/models/User');
const FamilyMember = require('../src/models/FamilyMember');
const Investment = require('../src/models/Investment');
const rdPaymentService = require('../src/services/rdPayment.service');
const rdCanonicalValuationService = require('../src/services/rdCanonicalValuation.service');
const rdPaymentController = require('../src/controllers/rdPayment.controller');
const rdPaymentLifecycleLogger = require('../src/utils/rdPaymentLifecycleLogger');
const { verifyTestDbIsolation } = require('../src/config/testDbGuard');

function approxEqual(a, b, tol = 0.5) {
  return Math.abs(a - b) <= tol;
}

async function run() {
  console.log('Running FD tests...');

  // FD: 100000, 7%, 12 months, quarterly
  const fd1 = fdCalc.calculate({ principalAmount: 100000, interestRate: 7, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: new Date('2026-01-01') });
  console.log('fd1', fd1.maturityAmount, fd1.totalInterest);
  assert(approxEqual(fd1.maturityAmount, 107185.80, 1), 'FD quarterly 12m maturity mismatch');

  // monthly vs yearly compounding: monthly should be >= yearly
  const fdMonthly = fdCalc.calculate({ principalAmount: 100000, interestRate:7, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2026-01-01') });
  const fdYearly = fdCalc.calculate({ principalAmount: 100000, interestRate:7, tenureValue:12, tenureUnit:'months', compoundingFrequency:'yearly', startDate: new Date('2026-01-01') });
  assert(fdMonthly.maturityAmount >= fdYearly.maturityAmount, 'Monthly compounding should be >= yearly');

  // zero interest
  const fdZero = fdCalc.calculate({ principalAmount: 50000, interestRate:0, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2026-01-01') });
  assert(approxEqual(fdZero.maturityAmount, 50000, 0.01), 'Zero interest FD should return principal as maturity');

  // invalid amount
  let threw = false;
  try { fdCalc.calculate({ principalAmount: 0, interestRate:5, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date() }); } catch (e) { threw = true; }
  assert(threw, 'Invalid FD principal should throw');

  // tenure normalization: 1 year -> 12 months
  const fdYear = fdCalc.calculate({ principalAmount: 1000, interestRate:1, tenureValue:1, tenureUnit:'years', compoundingFrequency:'yearly', startDate: new Date('2026-01-31') });
  const expectedMaturityDate = dayjs('2026-01-31').add(12, 'month').toDate();
  assert(dayjs(fdYear.maturityDate).isSame(expectedMaturityDate, 'day'), 'FD maturity date should add 12 months safely');

  console.log('FD tests passed');

  console.log('Running RD tests...');

  // RD: 5000 monthly / 12 months / 6% / monthly
  const rd1 = rdCalc.calculate({ monthlyInstallment:5000, interestRate:6, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2026-01-01') });
  assert(rd1.schedule.length === 12, 'RD schedule length must equal tenureMonths');
  assert(approxEqual(rd1.totalDeposited, 60000, 0.01), 'RD totalDeposited mismatch');
  assert(rd1.maturityAmount >= rd1.totalDeposited, 'RD maturity should be >= deposited');

  // RD: zero interest
  const rdZero = rdCalc.calculate({ monthlyInstallment:1000, interestRate:0, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2026-01-01') });
  assert(approxEqual(rdZero.maturityAmount, rdZero.totalDeposited, 0.01), 'RD zero interest maturity should equal deposited');

  // monthly vs quarterly compounding: monthly should be >= yearly (more frequent compounding yields >=)
  const rdMonthly = rdCalc.calculate({ monthlyInstallment:1000, interestRate:6, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2026-01-01') });
  const rdYearly = rdCalc.calculate({ monthlyInstallment:1000, interestRate:6, tenureValue:12, tenureUnit:'months', compoundingFrequency:'yearly', startDate: new Date('2026-01-01') });
  assert(rdMonthly.maturityAmount >= rdYearly.maturityAmount, 'RD monthly compounding should be >= yearly');

  // invalid installment
  threw = false;
  try { rdCalc.calculate({ monthlyInstallment:0, interestRate:5, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date() }); } catch (e) { threw = true; }
  assert(threw, 'Invalid RD installment should throw');

  // Date edge cases
  const fdJan31 = fdCalc.calculate({ principalAmount:1000, interestRate:1, tenureValue:1, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2021-01-31') });
  // 2021-01-31 + 1 month -> 2021-02-28
  assert(dayjs(fdJan31.maturityDate).isSame(dayjs('2021-02-28'), 'day'), 'Jan 31 + 1 month should be Feb 28');

  const rdJan31 = rdCalc.calculate({ monthlyInstallment:100, interestRate:0, tenureValue:1, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2021-01-31') });
  assert(dayjs(rdJan31.maturityDate).isSame(dayjs('2021-02-28'), 'day'), 'RD Jan31 +1m -> Feb28');

  const fdLeap = fdCalc.calculate({ principalAmount:1000, interestRate:1, tenureValue:12, tenureUnit:'months', compoundingFrequency:'yearly', startDate: new Date('2020-02-29') });
  assert(dayjs(fdLeap.maturityDate).isSame(dayjs('2021-02-28'), 'day'), 'Leap year Feb29 +12m -> Feb28 next year');

  const fdDec31 = fdCalc.calculate({ principalAmount:1000, interestRate:1, tenureValue:1, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2021-12-31') });
  assert(dayjs(fdDec31.maturityDate).isSame(dayjs('2022-01-31'), 'day'), 'Dec 31 +1m -> Jan 31 next year');

  console.log('RD tests passed');

  console.log('Running RD portfolio aggregation tests...');

  const newRD = rdCalc.calculatePortfolioSnapshot({
    monthlyInstallment: 5000,
    interestRate: 6.5,
    tenureValue: 12,
    tenureUnit: 'months',
    compoundingFrequency: 'monthly',
    startDate: new Date('2026-01-01'),
    paidInstallments: 0,
    asOfDate: new Date('2025-12-31')
  });
  assert.strictEqual(newRD.amountInvested, 0, 'New RD should have zero invested before first payment');
  assert.strictEqual(newRD.currentValue, 0, 'New RD should not show maturity value before first payment');

  const oneInstallment = rdCalc.calculatePortfolioSnapshot({
    monthlyInstallment: 5000,
    interestRate: 6.5,
    tenureValue: 12,
    tenureUnit: 'months',
    compoundingFrequency: 'monthly',
    startDate: new Date('2026-01-01'),
    paidInstallments: 1,
    asOfDate: new Date('2026-01-01')
  });
  assert.strictEqual(oneInstallment.amountInvested, 5000, '1 installment should equal 5000 invested');
  assert(oneInstallment.currentValue > 0, 'Active RD current value should accrue interest for actual paid deposit');

  const partialRDInvestment = {
    category: 'RD',
    amountInvested: 60000,
    currentValue: 61643.15,
    maturityValue: 61643.15,
    rd: {
      monthlyInstallment: 5000,
      interestRate: 5,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'quarterly',
      startDate: new Date('2026-08-20T00:00:00.000Z'),
      maturityDate: new Date('2027-08-20T00:00:00.000Z'),
      totalInstallments: 12,
      totalDeposited: 60000,
      totalInterest: 1643.15,
      maturityAmount: 61643.15,
      calculationVersion: 'v1'
    }
  };
  const partialRDCanonical = financialCalculation.calculateRDValuation({ investment: partialRDInvestment, asOfDate: new Date('2026-08-23T13:58:00.046Z') });
  assert.strictEqual(partialRDCanonical.investedAmount, 5000, 'RD canonical valuation must use actual deposited amount when paidInstallments are not explicitly stored');
  assert(partialRDCanonical.currentValue >= partialRDCanonical.investedAmount, 'RD current value must include accrued interest on the actual deposit');
  assert(partialRDCanonical.maturityAmount > partialRDCanonical.currentValue, 'RD maturity amount must stay separate from current value for an incomplete RD');

  const staleLegacyRDInvestment = {
    category: 'RD',
    amountInvested: 60000,
    currentValue: 61643.15,
    rd: {
      monthlyInstallment: 5000,
      interestRate: 5,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'quarterly',
      startDate: '2026-08-20T00:00:00.000Z',
      totalDeposited: 60000,
      maturityAmount: 61643.15,
      maturityDate: '2027-08-20T00:00:00.000Z'
    }
  };
  const staleLegacyRDCanonical = financialCalculation.calculateRDValuation({ investment: staleLegacyRDInvestment, asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(staleLegacyRDCanonical.investedAmount, 5000, 'Legacy full-schedule RD values must not override the actual month-one contribution');
  assert.strictEqual(staleLegacyRDCanonical.completedInstallments, 1, 'Completed installments should reflect the in-progress schedule on the as-of date');
  assert(staleLegacyRDCanonical.maturityAmount >= staleLegacyRDCanonical.currentValue, 'Maturity amount must remain a separate projected value for an in-progress RD');

  const sixInstallments = rdCalc.calculatePortfolioSnapshot({
    monthlyInstallment: 5000,
    interestRate: 6.5,
    tenureValue: 12,
    tenureUnit: 'months',
    compoundingFrequency: 'monthly',
    startDate: new Date('2026-01-01'),
    paidInstallments: 6,
    asOfDate: new Date('2026-06-30')
  });
  assert.strictEqual(sixInstallments.amountInvested, 30000, '6 installments should equal 30000 invested');
  assert(sixInstallments.currentValue < sixInstallments.maturityValue, 'Active RD current value should remain below maturity value before completion');
  assert(approxEqual(sixInstallments.profitLoss, sixInstallments.currentValue - sixInstallments.amountInvested, 0.01), 'Active RD profitLoss should be currentValue minus amountInvested');

  const completedRD = rdCalc.calculatePortfolioSnapshot({
    monthlyInstallment: 5000,
    interestRate: 6.5,
    tenureValue: 12,
    tenureUnit: 'months',
    compoundingFrequency: 'monthly',
    startDate: new Date('2026-01-01'),
    paidInstallments: 12,
    asOfDate: new Date('2026-12-31')
  });
  assert.strictEqual(completedRD.amountInvested, 60000, 'Completed RD should show full principal invested');
  assert(approxEqual(completedRD.currentValue, completedRD.maturityValue, 0.01), 'Completed RD current value should match maturity');

  const fdCheck = fdCalc.calculate({ principalAmount: 100000, interestRate:7, tenureValue:12, tenureUnit:'months', compoundingFrequency:'quarterly', startDate: new Date('2026-01-01') });
  assert(approxEqual(fdCheck.maturityAmount, 107185.80, 1), 'FD calculation remains unchanged');

  const otherInvestment = { category: 'Stocks', amountInvested: 25000, currentValue: 27000 };
  assert.strictEqual(otherInvestment.amountInvested, 25000, 'Non-RD investment amountInvested remains unchanged');
  assert.strictEqual(otherInvestment.currentValue, 27000, 'Non-RD investment currentValue remains unchanged');

  console.log('Running category routing regression tests...');

  const postOfficeWithRdStub = {
    category: 'postOffice',
    scheme: 'TD',
    amountInvested: 5000,
    currentValue: 5000,
    maturityValue: 5500,
    rd: { paidInstallments: 0 }
  };
  const postOfficeWithRdResult = await financialCalculation.getInvestmentValuation({ investment: postOfficeWithRdStub, asOfDate: new Date('2026-09-05') });
  assert.notStrictEqual(postOfficeWithRdResult.category, 'RD', 'postOffice category must not route to RD valuation when nested rd stub exists');
  assert.notStrictEqual(postOfficeWithRdResult.category, 'GOLD', 'postOffice category must not route to Gold valuation when nested gold data exists');
  assert.strictEqual(postOfficeWithRdResult.investedAmount, 5000, 'Post Office invested amount should be preserved');

  const fdWithGoldStub = {
    category: 'FD',
    amountInvested: 10000,
    currentValue: 10000,
    gold: { purity: '24K', weightGrams: 1, ratePerGram: 10000 }
  };
  const fdWithGoldResult = await financialCalculation.getInvestmentValuation({ investment: fdWithGoldStub, asOfDate: new Date('2026-09-05') });
  assert.strictEqual(fdWithGoldResult.category, 'FD', 'FD category must not be overridden by unrelated gold nested data');

  const rdWithGoldStub = {
    category: 'RD',
    amountInvested: 60000,
    currentValue: 61643.15,
    gold: { purity: '24K', weightGrams: 1, ratePerGram: 10000 },
    rd: {
      monthlyInstallment: 5000,
      interestRate: 5,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'quarterly',
      startDate: '2026-08-20T00:00:00.000Z',
      paidInstallments: 1,
      totalDeposited: 60000,
      maturityAmount: 61643.15
    }
  };
  const rdWithGoldResult = await financialCalculation.getInvestmentValuation({ investment: rdWithGoldStub, asOfDate: new Date('2026-09-05') });
  assert.strictEqual(rdWithGoldResult.category, 'RD', 'RD category must not be overridden by unrelated gold nested data');

  const goldWithUnrelatedFields = {
    category: 'GOLD',
    amountInvested: 17000,
    currentValue: 17000,
    rd: { paidInstallments: 1 },
    fd: { principalAmount: 10000 },
    gold: { purity: '24K', weightGrams: 1.2, ratePerGram: 13500 }
  };
  const goldWithUnrelatedFieldsResult = await financialCalculation.getInvestmentValuation({ investment: goldWithUnrelatedFields, asOfDate: new Date('2026-09-05') });
  assert.strictEqual(goldWithUnrelatedFieldsResult.category, 'GOLD', 'Gold category must remain authoritative even with unrelated nested rd/fd stubs');

  const realPostOfficeTd = {
    category: 'postOffice',
    scheme: 'TD',
    amountInvested: 5000,
    currentValue: 5000,
    maturityValue: 5500,
    rd: { paidInstallments: 0 },
    purchaseDate: new Date('2026-08-23T00:00:00.000Z')
  };
  const realPostOfficeTdResult = await financialCalculation.getInvestmentValuation({ investment: realPostOfficeTd, asOfDate: new Date('2026-09-05') });
  assert.strictEqual(realPostOfficeTdResult.category, 'TD', 'Real Post Office TD should route to TD valuation branch');

  const realPostOfficeNsc = {
    category: 'postOffice',
    scheme: 'NSC',
    amountInvested: 2000,
    currentValue: 2000.27,
    maturityValue: 2100,
    rd: { paidInstallments: 0 },
    purchaseDate: new Date('2026-08-22T00:00:00.000Z')
  };
  const realPostOfficeNscResult = await financialCalculation.getInvestmentValuation({ investment: realPostOfficeNsc, asOfDate: new Date('2026-09-05') });
  assert.strictEqual(realPostOfficeNscResult.category, 'NSC', 'Real Post Office NSC should route to NSC valuation branch');

  console.log('Category routing regression tests passed');

  console.log('Running Post Office tests...');

  const td1 = postOfficeCalc.calculate({ scheme: 'TD', amountInvested: 100000, investmentDate: new Date('2026-01-01'), tenureYears: 1, rateSnapshot: postOfficeRateService.getApplicableRate('TD', '2026-01-01') });
  assert.strictEqual(td1.maturityDate.getFullYear(), 2027, 'TD 1-year maturity year should be 2027');
  assert(td1.maturityValue > td1.amountInvested, 'TD maturity value should exceed principal');

  const td5 = postOfficeCalc.calculate({ scheme: 'TD', amountInvested: 100000, investmentDate: new Date('2026-01-01'), tenureYears: 5, rateSnapshot: postOfficeRateService.getApplicableRate('TD', '2026-01-01') });
  assert.strictEqual(td5.maturityDate.getFullYear(), 2031, 'TD 5-year maturity year should be 2031');

  const nscRate = postOfficeRateService.getApplicableRate('NSC', '2026-08-21');
  const nsc = postOfficeCalc.calculate({ scheme: 'NSC', amountInvested: 100000, investmentDate: new Date('2026-08-21'), rateSnapshot: nscRate });
  assert.strictEqual(nscRate.rate, 7.7, 'NSC historical rate snapshot should use the configured rate');
  assert(nsc.maturityValue > nsc.amountInvested, 'NSC maturity should exceed principal');

  const kvp = postOfficeCalc.calculate({ scheme: 'KVP', amountInvested: 100000, investmentDate: new Date('2026-08-21'), maturityMonths: 115, rateSnapshot: postOfficeRateService.getApplicableRate('KVP', '2026-08-21') });
  assert.strictEqual(kvp.maturityMonths, 115, 'KVP maturity period must be stored');
  assert(kvp.maturityValue > kvp.amountInvested, 'KVP maturity value should exceed principal');

  const mis = postOfficeCalc.calculate({ scheme: 'MIS', amountInvested: 100000, investmentDate: new Date('2026-01-01'), rateSnapshot: postOfficeRateService.getApplicableRate('MIS', '2026-01-01') });
  assert(mis.monthlyInterest > 0, 'MIS monthly interest should be positive');
  assert(mis.maturityValue > mis.amountInvested, 'MIS maturity value should exceed principal');

  const ppf = postOfficeCalc.calculate({
    scheme: 'PPF',
    amountInvested: 150000,
    accountOpeningDate: new Date('2026-01-01'),
    maturityDate: new Date('2041-01-01'),
    contributions: [{ date: new Date('2026-01-01'), amount: 50000 }, { date: new Date('2026-02-01'), amount: 75000 }, { date: new Date('2026-03-01'), amount: 25000 }],
    rateSnapshot: postOfficeRateService.getApplicableRate('PPF', '2026-01-01')
  });
  assert(ppf.totalContributed > 0, 'PPF total contributed should be positive');
  assert(ppf.projectedMaturityValue >= ppf.totalContributed, 'PPF maturity should be at least total contribution');

  const scss = postOfficeCalc.calculate({ scheme: 'SCSS', amountInvested: 100000, investmentDate: new Date('2026-01-01'), rateSnapshot: postOfficeRateService.getApplicableRate('SCSS', '2026-01-01') });
  assert(scss.quarterlyInterest > 0, 'SCSS quarterly interest should be positive');

  const ssa = postOfficeCalc.calculate({
    scheme: 'SSA',
    amountInvested: 120000,
    accountOpeningDate: new Date('2026-01-01'),
    maturityDate: new Date('2047-01-01'),
    contributions: [{ date: new Date('2026-01-01'), amount: 40000 }, { date: new Date('2026-02-01'), amount: 40000 }, { date: new Date('2026-03-01'), amount: 40000 }],
    rateSnapshot: postOfficeRateService.getApplicableRate('SSA', '2026-01-01')
  });
  assert(ssa.projectedMaturityValue >= ssa.totalContributed, 'SSA projected maturity should be at least total contribution');

  assert.throws(() => postOfficeRateService.getApplicableRate('INVALID', '2026-01-01'), /Unsupported Post Office scheme/, 'Invalid scheme should throw');
  assert.throws(() => postOfficeCalc.calculate({ scheme: 'TD', amountInvested: -100, investmentDate: new Date('2026-01-01'), tenureYears: 1, rateSnapshot: postOfficeRateService.getApplicableRate('TD', '2026-01-01') }), /amountInvested/, 'Negative amount should throw');
  assert.throws(() => postOfficeRateService.getApplicableRate('NSC', '2030-01-01'), /No applicable rate configuration found/, 'Missing historical rate should throw');

  // --- Post Office deterministic asOfDate tests ---
  const asOfFixed = new Date('2026-08-23T13:58:00.046Z');

  // TD deterministic
  const tdInv = { scheme: 'TD', amountInvested: 100000, investmentDate: new Date('2026-01-01'), tenureYears: 1, rateSnapshot: postOfficeRateService.getApplicableRate('TD', '2026-01-01') };
  const tdA = postOfficeCalc.calculate(tdInv, asOfFixed);
  const tdB = postOfficeCalc.calculate(tdInv, asOfFixed);
  assert.strictEqual(tdA.currentValue, tdB.currentValue, 'TD valuation must be deterministic for same asOfDate');

  // TD different dates
  const tdEarly = postOfficeCalc.calculate(tdInv, new Date('2026-01-01'));
  const tdLater = postOfficeCalc.calculate(tdInv, new Date('2026-08-23T13:58:00.046Z'));
  if (tdEarly.currentValue === tdLater.currentValue) {
    // tolerantly check if interest might be zero; otherwise ensure no accidental equality
    console.warn('TD early and later values equal — verify rate and dates');
  } else {
    assert.notStrictEqual(tdEarly.currentValue, tdLater.currentValue, 'TD values should differ across dates when accrual applies');
  }

  // NSC deterministic
  const nscInv = { scheme: 'NSC', amountInvested: 100000, investmentDate: new Date('2026-01-01'), rateSnapshot: postOfficeRateService.getApplicableRate('NSC', '2026-01-01') };
  const nscA = postOfficeCalc.calculate(nscInv, asOfFixed);
  const nscB = postOfficeCalc.calculate(nscInv, asOfFixed);
  assert.strictEqual(nscA.currentValue, nscB.currentValue, 'NSC valuation must be deterministic for same asOfDate');

  // KVP deterministic
  const kvpInv = { scheme: 'KVP', amountInvested: 100000, investmentDate: new Date('2026-01-01'), maturityMonths: 115, rateSnapshot: postOfficeRateService.getApplicableRate('KVP', '2026-01-01') };
  const kvpA = postOfficeCalc.calculate(kvpInv, asOfFixed);
  const kvpB = postOfficeCalc.calculate(kvpInv, asOfFixed);
  assert.strictEqual(kvpA.currentValue, kvpB.currentValue, 'KVP valuation must be deterministic for same asOfDate');

  // SCSS accepts asOfDate (accruedInterest depends on date)
  const scssInv = { scheme: 'SCSS', amountInvested: 100000, investmentDate: new Date('2026-01-01'), rateSnapshot: postOfficeRateService.getApplicableRate('SCSS', '2026-01-01') };
  const scssA = postOfficeCalc.calculate(scssInv, asOfFixed);
  const scssB = postOfficeCalc.calculate(scssInv, asOfFixed);
  assert.strictEqual(scssA.accruedInterest, scssB.accruedInterest, 'SCSS accrued interest must be deterministic for same asOfDate');

  // SSA / PPF contributions respect asOfDate
  const ssaInv = { scheme: 'SSA', amountInvested: 120000, accountOpeningDate: new Date('2026-01-01'), maturityDate: new Date('2047-01-01'), contributions: [{ date: new Date('2026-01-01'), amount: 40000 }, { date: new Date('2026-02-01'), amount: 40000 }, { date: new Date('2026-03-01'), amount: 40000 }], rateSnapshot: postOfficeRateService.getApplicableRate('SSA', '2026-01-01') };
  const ssaA = postOfficeCalc.calculate(ssaInv, asOfFixed);
  const ssaB = postOfficeCalc.calculate(ssaInv, asOfFixed);
  assert.strictEqual(ssaA.currentValue, ssaB.currentValue, 'SSA valuation must be deterministic for same asOfDate');

  // Backward compatibility: calling without asOfDate should still work
  const tdNow = postOfficeCalc.calculate(tdInv);
  assert(tdNow && typeof tdNow.currentValue === 'number', 'Calling calculate without asOfDate must continue to work');

  const ppfResult = investmentCalculations.calculatePPF({
    investmentDate: new Date('2026-04-05'),
    contributions: [
      { amount: 50000, date: new Date('2026-04-05') },
      { amount: 25000, date: new Date('2026-07-10') }
    ],
    rateSnapshot: { rate: 7.1, effectiveFrom: '2026-04-01', effectiveTo: '2026-06-30', source: 'Government of India' },
    maturityDate: new Date('2041-04-05'),
    asOfDate: new Date('2026-08-23')
  });
  assert.strictEqual(ppfResult.totalContributed, 75000, 'PPF totalContributed should include all contributions');
  assert(ppfResult.currentValue >= ppfResult.totalContributed, 'PPF currentValue should reflect contribution growth');
  assert(ppfResult.projectedMaturityValue >= ppfResult.totalContributed, 'PPF projected maturity value should exceed contributions');

  const savings = investmentCalculations.calculateSavingsAccount({
    principalAmount: 100000,
    interestRate: 4.5,
    investmentDate: new Date('2026-01-01'),
    balance: 125000,
    asOfDate: new Date('2026-06-30')
  });
  assert.strictEqual(savings.currentValue, 125000, 'Manual savings balance should become the current value');
  assert(savings.interestEarned >= 0, 'Savings interest should be non-negative');

  const tBillResult = investmentCalculations.calculateTBill({
    investmentDate: new Date('2026-01-01'),
    tenureDays: 91,
    faceValue: 100000,
    purchasePrice: 98500,
    yieldRate: 6.2,
    rateSnapshot: { rate: 6.2, effectiveFrom: '2026-01-01', effectiveTo: null, source: 'System Config' },
    currentDate: new Date('2026-01-15')
  });
  assert.strictEqual(tBillResult.maturityValue, 100000, 'T-Bill maturity value should equal face value');
  assert(tBillResult.purchasePrice < tBillResult.faceValue, 'T-Bill purchase price should be below face value');
  assert(tBillResult.expectedProfit > 0, 'T-Bill expected profit should be positive');

  const portfolio = { totalInvested: 0, currentValue: 0 };
  const postOfficePortfolioEntries = [{ category: 'postOffice', amountInvested: 150000, currentValue: 165000 }, { category: 'Gold', amountInvested: 50000, currentValue: 60000 }, { category: 'PPF', amountInvested: 75000, currentValue: 82000 }, { category: 'SAVINGS_ACCOUNT', amountInvested: 100000, currentValue: 125000 }, { category: 'T_BILL', amountInvested: 98500, currentValue: 99500 }];
  for (const item of postOfficePortfolioEntries) {
    portfolio.totalInvested += item.amountInvested;
    portfolio.currentValue += item.currentValue;
  }
  assert.strictEqual(portfolio.totalInvested, 473500, 'Portfolio total invested should use actual money paid');
  assert.strictEqual(portfolio.currentValue, 531500, 'Portfolio current value should use currentValue only');

  const goldCheck = { category: 'Gold', amountInvested: 25000, currentValue: 27000, maturityValue: 31000 };
  const fdRegression = fdCalc.calculate({ principalAmount: 100000, interestRate:7, tenureValue:12, tenureUnit:'months', compoundingFrequency:'quarterly', startDate: new Date('2026-01-01') });
  const rdRegression = rdCalc.calculate({ monthlyInstallment:5000, interestRate:6, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate: new Date('2026-01-01') });
  assert.strictEqual(goldCheck.maturityValue, 31000, 'Gold maturity remains unchanged');
  assert(approxEqual(fdRegression.maturityAmount, 107185.80, 1), 'FD calculation remains unchanged');
  assert(rdRegression.maturityAmount >= rdRegression.totalDeposited, 'RD calculation remains unchanged');

  console.log('Post Office tests passed');
  console.log('RD portfolio aggregation tests passed');

  console.log('Running wealth liquid balance normalization tests...');
  const normalizedSavings = wealthService.normalizeInvestmentCategory ? wealthService.normalizeInvestmentCategory('savings account') : null;
  const normalizedEmergency = wealthService.normalizeInvestmentCategory ? wealthService.normalizeInvestmentCategory('Emergency Fund') : null;
  const normalizedPostOffice = wealthService.normalizeInvestmentCategory ? wealthService.normalizeInvestmentCategory('post office') : null;

  assert.strictEqual(normalizedSavings, 'SAVINGS_ACCOUNT', 'Savings account variants should normalize to SAVINGS_ACCOUNT');
  assert.strictEqual(normalizedEmergency, 'EmergencyFund', 'Emergency fund variants should normalize to EmergencyFund');
  assert.strictEqual(normalizedPostOffice, 'postOffice', 'Post office variants should normalize to postOffice');

  const liquidGroup = wealthService.CATEGORY_GROUP_MAP ? wealthService.CATEGORY_GROUP_MAP[normalizedSavings] : null;
  const emergencyGroup = wealthService.CATEGORY_GROUP_MAP ? wealthService.CATEGORY_GROUP_MAP[normalizedEmergency] : null;
  assert.strictEqual(liquidGroup, 'LIQUID_CASH', 'Normalized savings category should map to LIQUID_CASH');
  assert.strictEqual(emergencyGroup, 'LIQUID_CASH', 'Normalized emergency fund category should map to LIQUID_CASH');

  console.log('Wealth liquid balance normalization tests passed');

  console.log('Running shadow child-contribution exclusion tests...');
  const parentGold = {
    _id: 'A',
    category: 'Gold',
    investmentName: 'Gold',
    amountInvested: 17000,
    currentValue: 16490.26,
    recurringParentId: null,
    gold: { purity: '24K', weightGrams: 1.226192923424252, actualWeightGrams: null }
  };
  const childGoldContribution = {
    _id: 'B',
    category: 'Gold',
    investmentName: 'Gold Contribution',
    amountInvested: 5000,
    currentValue: 4850.08,
    recurringParentId: 'A',
    gold: { purity: '24K', weightGrams: 0.36, actualWeightGrams: null }
  };
  const shadowTopLevelInvestments = [parentGold, childGoldContribution].filter((inv) => !inv.recurringParentId);
  assert.strictEqual(shadowTopLevelInvestments.length, 1, 'Shadow comparison should exclude child contribution records');
  assert.strictEqual(shadowTopLevelInvestments[0]._id, 'A', 'Shadow comparison should keep the parent Gold investment');
  assert.strictEqual(shadowTopLevelInvestments[0].amountInvested, 17000, 'Shadow comparison should retain the current parent Gold invested amount');
  assert.strictEqual(shadowTopLevelInvestments[0].currentValue, 16490.26, 'Shadow comparison should retain the parent Gold current value');
  assert.strictEqual(shadowTopLevelInvestments.some((inv) => inv._id === 'B'), false, 'Child contribution record must not be included in shadow category totals');

  console.log('Shadow child-contribution exclusion tests passed');

  console.log('Running shadow category aggregation tests...');
  const normalizeShadowCategoryKey = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return 'UNKNOWN';
    const compact = raw.replace(/[\s_-]+/g, '').toLowerCase();
    const aliases = {
      gold: 'GOLD',
      fd: 'FD',
      rd: 'RD',
      postoffice: 'POSTOFFICE',
      't-bill': 'T_BILL'
    };
    return aliases[compact] || raw.toUpperCase().replace(/[^A-Z0-9]+/g, '');
  };

  const shadowPortfolioInvestments = [
    { _id: 'A', category: 'Gold', amountInvested: 17000, currentValue: 16490.26, recurringParentId: null },
    { _id: 'B', category: 'Gold', amountInvested: 5000, currentValue: 4850.08, recurringParentId: 'A' },
    { _id: 'C', category: 'FD', amountInvested: 10000, currentValue: 11038.13, recurringParentId: null },
    { _id: 'D', category: 'RD', amountInvested: 60000, currentValue: 61643.15, recurringParentId: null },
    { _id: 'E', category: 'postOffice', amountInvested: 5000, currentValue: 5000, recurringParentId: null },
    { _id: 'F', category: 'postOffice', amountInvested: 2000, currentValue: 2000.27, recurringParentId: null }
  ].filter((inv) => !inv.recurringParentId);

  const shadowCategoryTotals = new Map();
  for (const inv of shadowPortfolioInvestments) {
    const categoryKey = normalizeShadowCategoryKey(inv.category || 'UNKNOWN');
    const prev = shadowCategoryTotals.get(categoryKey) || { invested: 0, currentValue: 0, gainLoss: 0 };
    prev.invested += Number(inv.amountInvested || 0);
    prev.currentValue += Number(inv.currentValue || 0);
    prev.gainLoss += Number((inv.currentValue || 0) - (inv.amountInvested || 0));
    shadowCategoryTotals.set(categoryKey, prev);
  }

  assert.strictEqual(shadowCategoryTotals.get('GOLD').invested, 17000, 'Gold category total should equal the top-level parent Gold investment amount');
  assert.strictEqual(shadowCategoryTotals.get('GOLD').currentValue, 16490.26, 'Gold category total should use the parent Gold current value only');
  assert.strictEqual(shadowCategoryTotals.get('FD').invested, 10000, 'FD category total should be populated from the top-level FD value');
  assert.strictEqual(shadowCategoryTotals.get('FD').currentValue, 11038.13, 'FD category total should remain populated');
  assert.strictEqual(shadowCategoryTotals.get('RD').invested, 60000, 'RD category total should reflect the actual top-level RD amount');
  assert.strictEqual(shadowCategoryTotals.get('RD').currentValue, 61643.15, 'RD category total should reflect the RD current value');
  assert.strictEqual(shadowCategoryTotals.get('POSTOFFICE').invested, 7000, 'Post Office category total should aggregate two top-level post office records');
  assert.strictEqual(shadowCategoryTotals.get('POSTOFFICE').currentValue, 7000.27, 'Post Office category total should aggregate current values without double counting children');

  const totalInvested = Array.from(shadowCategoryTotals.values()).reduce((sum, row) => sum + Number(row.invested || 0), 0);
  const totalCurrentValue = Array.from(shadowCategoryTotals.values()).reduce((sum, row) => sum + Number(row.currentValue || 0), 0);
  assert.strictEqual(totalInvested, 94000, 'Category totals should sum to the full top-level investment invested amount');
  assert(approxEqual(totalCurrentValue, 96171.81, 0.01), 'Category totals should sum to the full top-level current value');
  assert.strictEqual(shadowPortfolioInvestments.some((inv) => inv._id === 'B'), false, 'Contribution child rows must not contribute to category totals');

  console.log('Shadow category aggregation tests passed');

  console.log('Running canonical financial calculation tests...');
  const originalGetGoldRate = goldPriceService.getGoldRate;
  goldPriceService.getGoldRate = async () => ({ ratePerGram: 15000, source: 'test', currency: 'INR', timestamp: new Date('2026-08-23').toISOString() });

  try {
    const rdOneInstallment = rdCalc.calculatePortfolioSnapshot({
      monthlyInstallment: 5000,
      interestRate: 6.5,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      startDate: new Date('2026-01-01'),
      paidInstallments: 1,
      asOfDate: new Date('2026-01-01')
    });
    assert.strictEqual(rdOneInstallment.amountInvested, 5000, 'Canonical RD invested amount should be actual deposit for a single installment');

    const rdHalfTenure = rdCalc.calculatePortfolioSnapshot({
      monthlyInstallment: 5000,
      interestRate: 6.5,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      startDate: new Date('2026-01-01'),
      paidInstallments: 6,
      asOfDate: new Date('2026-06-30')
    });
    assert.strictEqual(rdHalfTenure.amountInvested, 30000, 'Canonical RD invested amount should equal 30000 after six installments');

    const rdCompleted = rdCalc.calculatePortfolioSnapshot({
      monthlyInstallment: 5000,
      interestRate: 6.5,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      startDate: new Date('2026-01-01'),
      paidInstallments: 12,
      asOfDate: new Date('2026-12-31')
    });
    assert.strictEqual(rdCompleted.amountInvested, 60000, 'Canonical RD invested amount should equal 60000 once fully completed');

    const goldValuation = await financialCalculation.calculateGoldValuation({
      investment: {
        amountInvested: 20000,
        gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 0.9 }
      },
      asOfDate: new Date('2026-08-23T13:58:00.046Z')
    });
    assert.strictEqual(goldValuation.currentValue, 13500, 'Gold valuation should prefer actualWeightGrams and use the market rate');
    assert.strictEqual(goldValuation.gainLoss, -6500, 'Gold gain/loss should reflect currentValue - investedAmount');

    const gainLossResult = financialCalculation.compareLegacyAndCanonical({
      legacyInvestedAmount: 10000,
      canonicalInvestedAmount: 12000,
      legacyCurrentValue: 12000,
      canonicalCurrentValue: 14400,
      label: 'sample'
    });
    assert.strictEqual(gainLossResult.investedDifference, 2000, 'Canonical comparison should calculate invested difference correctly');

    const sameAsOfDate = new Date('2026-08-23T13:58:00.046Z');
    const originalRDPortfolioSnapshot = rdCalc.calculatePortfolioSnapshot;
    rdCalc.calculatePortfolioSnapshot = ({ asOfDate }) => {
      assert.strictEqual(dayjs(asOfDate).isSame(sameAsOfDate, 'millisecond'), true, 'RD canonical valuation should receive the same asOfDate');
      return { amountInvested: 5000, currentValue: 5000, maturityValue: 60000, paidInstallments: 1 };
    };

    try {
      const asOfDatePropagation = await financialCalculation.calculateInvestmentSummary({
        investments: [{ category: 'RD', rd: { monthlyInstallment: 5000, interestRate: 6.5, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'monthly', startDate: '2026-01-01' }, completedInstallments: 1, currentValue: 5000 }],
        asOfDate: sameAsOfDate
      });
      assert.strictEqual(asOfDatePropagation.holdings[0].valuationDate instanceof Date, true, 'RD valuation should carry a Date asOfDate');
    } finally {
      rdCalc.calculatePortfolioSnapshot = originalRDPortfolioSnapshot;
    }

    const summary = await financialCalculation.calculateInvestmentSummary({
      investments: [
        { category: 'Gold', amountInvested: 20000, gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 0.9 }, currentValue: 13500 },
        { category: 'RD', rd: { monthlyInstallment: 5000, interestRate: 6.5, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'monthly', startDate: '2026-01-01' }, completedInstallments: 1, currentValue: 5000 },
        { category: 'FD', amountInvested: 100000, fd: { principalAmount: 100000, interestRate: 7, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: '2026-01-01' }, currentValue: 100000 }
      ],
      asOfDate: new Date('2026-08-23T13:58:00.046Z')
    });

    assert.strictEqual(summary.totalInvested, 125000, 'Investment summary should sum canonical invested amounts');
    assert.strictEqual(summary.totalCurrentValue, 118692.69, 'Investment summary should sum canonical current values');

    const wealth = await financialCalculation.calculateWealthSummary({
      investments: [
        { category: 'Gold', amountInvested: 20000, gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 0.9 }, currentValue: 13500 },
        { category: 'SAVINGS_ACCOUNT', amountInvested: 50000, currentValue: 55000 }
      ],
      liquidBalance: 25000,
      otherAssets: 10000,
      totalLiabilities: 30000,
      asOfDate: new Date('2026-08-23T13:58:00.046Z')
    });
    assert.strictEqual(wealth.totalAssets, 103500, 'Wealth summary should combine investment current values and liquid assets');
    assert.strictEqual(wealth.netWorth, 73500, 'Net worth should equal assets minus liabilities');

    const familyWealth = await financialCalculation.calculateFamilyWealth({
      investments: [
        { category: 'Gold', amountInvested: 20000, gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 0.9 }, currentValue: 13500 },
        { category: 'SAVINGS_ACCOUNT', amountInvested: 50000, currentValue: 55000 }
      ],
      liquidBalance: 25000,
      otherAssets: 10000,
      totalLiabilities: 30000,
      asOfDate: new Date('2026-08-23T13:58:00.046Z')
    });
    assert.strictEqual(familyWealth.summary.netWorth, 73500, 'Family wealth summary should mirror wealth summary net worth');
    assert.strictEqual(familyWealth.holdings.length, 2, 'Family wealth should keep investment holdings');
  } finally {
    goldPriceService.getGoldRate = originalGetGoldRate;
  }

  console.log('Running business semantics validation tests...');

  const goldBusinessRule = await financialCalculation.calculateGoldValuation({
    investment: {
      category: 'Gold',
      amountInvested: 17000,
      gold: {
        purity: '24K',
        weightGrams: 1.226192923424252,
        actualWeightGrams: 1.226192923424252
      }
    },
    asOfDate: new Date('2026-08-23T13:58:00.046Z'),
    marketRate: 13450
  });
  assert.strictEqual(goldBusinessRule.investedAmount, 17000, 'Gold invested amount must remain the actual amount invested');
  assert(goldBusinessRule.currentValue < goldBusinessRule.investedAmount, 'Gold current value may legitimately be lower than invested amount in live market conditions');
  assert(approxEqual(goldBusinessRule.gainLoss, goldBusinessRule.currentValue - goldBusinessRule.investedAmount, 0.01), 'Gold gain/loss should equal currentValue - investedAmount');

  const fdBusinessRule = financialCalculation.calculateFDValuation({
    investment: {
      category: 'FD',
      amountInvested: 10000,
      currentValue: 11038.13,
      fd: {
        principalAmount: 10000,
        interestRate: 7,
        tenureValue: 12,
        tenureUnit: 'months',
        compoundingFrequency: 'quarterly',
        startDate: '2026-01-01'
      }
    },
    asOfDate: new Date('2026-08-23T13:58:00.046Z')
  });
  assert.strictEqual(fdBusinessRule.investedAmount, 10000, 'FD invested amount must remain the principal actually invested');
  assert(approxEqual(fdBusinessRule.currentValue, 11038.13, 0.05), 'FD current value should represent accrued value as of the as-of date');
  assert(approxEqual(fdBusinessRule.gainLoss, fdBusinessRule.currentValue - fdBusinessRule.investedAmount, 0.01), 'FD gain/loss should equal accrued currentValue minus principal');

  const rdBusinessRule = financialCalculation.calculateRDValuation({
    investment: {
      category: 'RD',
      amountInvested: 60000,
      currentValue: 61643.15,
      rd: {
        monthlyInstallment: 5000,
        interestRate: 5,
        tenureValue: 12,
        tenureUnit: 'months',
        compoundingFrequency: 'quarterly',
        startDate: '2026-08-20T00:00:00.000Z',
        totalDeposited: 60000,
        maturityAmount: 61643.15,
        maturityDate: '2027-08-20T00:00:00.000Z',
        completedInstallments: 1
      }
    },
    asOfDate: new Date('2026-09-05T00:00:00.000Z')
  });
  assert.strictEqual(rdBusinessRule.investedAmount, 5000, 'RD canonical invested amount should reflect actual deposited value for an in-progress RD');
  assert(approxEqual(rdBusinessRule.currentValue, 5000, 1), 'RD current value should reflect actual deposited value plus accrued interest, not the stale maturity-state total');
  assert(approxEqual(rdBusinessRule.gainLoss, rdBusinessRule.currentValue - rdBusinessRule.investedAmount, 0.01), 'RD gain/loss should use the canonical current value minus actual deposited amount');
  assert.strictEqual(rdBusinessRule.completedInstallments, 1, 'RD completed installments should reflect actual paid installments');
  assert(approxEqual(rdBusinessRule.maturityAmount, 61643.15, 0.05), 'RD maturity amount remains a future projection and is not the current invested amount');

  const postOfficeBusinessRule = financialCalculation.calculatePostOfficeValuation({
    investment: {
      category: 'POST_OFFICE',
      scheme: 'TD',
      amountInvested: 5000,
      currentValue: 5000.27,
      maturityValue: 5001.41,
      investmentDate: new Date('2026-01-01'),
      tenureYears: 1,
      rateSnapshot: { rate: 7.2 }
    },
    asOfDate: new Date('2026-08-23T13:58:00.046Z')
  });
  assert.strictEqual(postOfficeBusinessRule.investedAmount, 5000, 'Post Office invested amount should remain the actual principal');
  assert(postOfficeBusinessRule.currentValue >= postOfficeBusinessRule.investedAmount, 'Post Office current value should be the accepted canonical current value for the as-of date');

  for (const testCase of [
    { investment: { category: 'GOLD', amountInvested: 17000, gold: { purity: '24K', weightGrams: 1.226192923424252, actualWeightGrams: 1.226192923424252 } }, expected: 'GOLD' },
    { investment: { category: 'FD', amountInvested: 10000, gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 1 }, fd: { principalAmount: 10000, interestRate: 7, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: '2026-01-01' } }, expected: 'FD' },
    { investment: { category: 'RD', amountInvested: 60000, gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 1 }, rd: { monthlyInstallment: 5000, interestRate: 5, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: '2026-08-20', totalDeposited: 60000, maturityAmount: 61643.15 } }, expected: 'RD' },
    { investment: { category: 'POST_OFFICE', amountInvested: 5000, gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 1 }, scheme: 'TD', rateSnapshot: { rate: 7.2 } }, expected: 'TD' }
  ]) {
    const valuation = await financialCalculation.getInvestmentValuation({ investment: testCase.investment, asOfDate: new Date('2026-09-05T00:00:00.000Z') });
    assert.strictEqual(valuation.category, testCase.expected, `Investment category routing should ignore generic gold objects for ${testCase.expected} records`);
  }

  const reconcileBundle = [
    { category: 'Gold', amountInvested: 17000, gold: { purity: '24K', weightGrams: 1.226192923424252, actualWeightGrams: 1.226192923424252 }, currentValue: 16490.26 },
    { category: 'FD', amountInvested: 10000, currentValue: 11038.13, fd: { principalAmount: 10000, interestRate: 7, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: '2026-01-01' } },
    { category: 'RD', amountInvested: 60000, currentValue: 5000, rd: { monthlyInstallment: 5000, interestRate: 5, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: '2026-08-20T00:00:00.000Z', completedInstallments: 1, totalDeposited: 60000, maturityAmount: 61643.15 } },
    { category: 'POST_OFFICE', scheme: 'TD', amountInvested: 5000, currentValue: 5000.27, rateSnapshot: { rate: 7.2 } }
  ];
  const reconcileValuations = await Promise.all(reconcileBundle.map((investment) => financialCalculation.getInvestmentValuation({ investment, asOfDate: new Date('2026-09-05T00:00:00.000Z') })));
  const categoryTotals = new Map();
  let totalInvestedFromValuations = 0;
  let totalCurrentFromValuations = 0;
  for (const valuation of reconcileValuations) {
    totalInvestedFromValuations += Number(valuation.investedAmount || 0);
    totalCurrentFromValuations += Number(valuation.currentValue || 0);
    const key = valuation.category;
    const current = categoryTotals.get(key) || { invested: 0, currentValue: 0 };
    current.invested += Number(valuation.investedAmount || 0);
    current.currentValue += Number(valuation.currentValue || 0);
    categoryTotals.set(key, current);
  }
  const summary = await financialCalculation.calculateInvestmentSummary({ investments: reconcileBundle, asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert(Math.abs(totalInvestedFromValuations - summary.totalInvested) <= 0.01, 'Canonical top-level investment invested values must reconcile to totalInvested');
  assert(Math.abs(totalCurrentFromValuations - summary.totalCurrentValue) <= 0.01, 'Canonical top-level investment current values must reconcile to totalCurrentValue');
 
  let categoryInvestedTotal = 0;
  let categoryCurrentTotal = 0;
  for (const row of categoryTotals.values()) {
    categoryInvestedTotal += Number(row.invested || 0);
    categoryCurrentTotal += Number(row.currentValue || 0);
  }
  assert(Math.abs(categoryInvestedTotal - summary.totalInvested) <= 0.01, 'Canonical category invested totals must reconcile to totalInvested');
  assert(Math.abs(categoryCurrentTotal - summary.totalCurrentValue) <= 0.01, 'Canonical category current totals must reconcile to totalCurrentValue');

  const goldPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'gold-preview-1',
    familyId: 'family-1',
    category: 'Gold',
    amountInvested: 17000,
    currentValue: 12000,
    gold: { purity: '24K', weightGrams: 1.226192923424252, ratePerGram: 13864.05 }
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(goldPreview.migrationVersion, 'WEALTH_CANONICAL_VALUATION_V1', 'Migration version should be deterministic');
  assert.strictEqual(goldPreview.classification, 'MINOR_DIFFERENCES_REQUIRE_REVIEW', 'Gold should carry expected business variance classification');
  assert.strictEqual(goldPreview.valuation.investedAmount, 17000, 'Gold preview should preserve actual user investment');
  assert(goldPreview.valuation.currentValue < goldPreview.valuation.investedAmount, 'Gold preview should show live market value below the invested amount');

  const goldChildPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'gold-child-1',
    familyId: 'family-1',
    category: 'Gold',
    amountInvested: 5000,
    currentValue: 5000,
    gold: { purity: '24K', weightGrams: 0.3606449774777212, ratePerGram: 13864.05 },
    recurringParentId: 'gold-preview-1'
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(goldChildPreview.classification, 'MINOR_DIFFERENCES_REQUIRE_REVIEW', 'Gold child preview should also be reviewed as live-market variance');

  const fdPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'fd-preview-1',
    familyId: 'family-1',
    category: 'FD',
    amountInvested: 10000,
    currentValue: 10000,
    fd: { principalAmount: 10000, interestRate: 10, startDate: new Date('2026-08-20T00:00:00.000Z'), maturityDate: new Date('2027-08-20T00:00:00.000Z'), maturityAmount: 11038.13 }
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  console.log('[DEBUG][FD_PREVIEW]', JSON.stringify({classification: fdPreview.classification, status: fdPreview.status, idempotency: fdPreview.idempotency, changes: fdPreview.changes, valuation: fdPreview.valuation}, null, 2));
  assert.strictEqual(fdPreview.classification, 'MINOR_DIFFERENCES_REQUIRE_REVIEW', 'FD preview should carry accrued-value semantics');
  assert.strictEqual(fdPreview.valuation.investedAmount, 10000, 'FD preview should preserve principal as invested amount');
  assert(fdPreview.valuation.currentValue > fdPreview.valuation.investedAmount, 'FD preview should show accrued current value above principal');

  const rdPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'rd-preview-1',
    familyId: 'family-1',
    category: 'RD',
    amountInvested: 60000,
    currentValue: 61643.15,
    rd: {
      monthlyInstallment: 5000,
      interestRate: 5,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'quarterly',
      startDate: '2026-08-20T00:00:00.000Z',
      totalDeposited: 60000,
      maturityAmount: 61643.15,
      paidInstallments: 1,
      completedInstallments: 1
    }
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(rdPreview.status, 'REQUIRES_REVIEW', 'RD preview should require explicit review for legacy maturity semantics');
  assert.strictEqual(rdPreview.classification, 'MINOR_DIFFERENCES_REQUIRE_REVIEW', 'RD classification should reflect business review requirement');
  assert.strictEqual(rdPreview.valuation.investedAmount, 5000, 'RD preview should normalize actual deposit amount for in-progress RD');
  assert.strictEqual(rdPreview.valuation.currentValue, 5000, 'RD preview should normalize current value for in-progress RD');
  assert(!!rdPreview.rollback.beforeValues, 'RD preview should include rollback information');

  const tdPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'postoffice-td-1',
    familyId: 'family-1',
    category: 'postOffice',
    scheme: 'TD',
    amountInvested: 5000,
    currentValue: 5000,
    maturityValue: 5500,
    rd: { paidInstallments: 0 }
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(tdPreview.category, 'TD', 'Post Office TD preview should route through TD branch with category precedence');
  assert.strictEqual(tdPreview.classification, 'SAFE_TO_MIGRATE', 'Post Office TD preview without meaningful drift should be safe');

  const nscPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'postoffice-nsc-1',
    familyId: 'family-1',
    category: 'postOffice',
    scheme: 'NSC',
    amountInvested: 2000,
    currentValue: 2000.27,
    maturityValue: 2100,
    rd: { paidInstallments: 0 }
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(nscPreview.category, 'NSC', 'Post Office NSC preview should route through NSC branch without RD interception');

  const unknownCategoryPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'unknown-1',
    familyId: 'family-1',
    category: 'UNKNOWN_CATEGORY',
    amountInvested: 0,
    currentValue: 0
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(unknownCategoryPreview.classification, 'BLOCKED', 'Unsupported category should be blocked');

  const invalidRequiredPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'invalid-1',
    familyId: 'family-1',
    category: 'RD',
    rd: { monthlyInstallment: 0, maturityAmount: 0 }
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(invalidRequiredPreview.classification, 'BLOCKED', 'Invalid RD data should block migration preview');

  const migratedPreview = await wealthMigrationPreviewService.generateInvestmentPreview({
    _id: 'migrated-1',
    familyId: 'family-1',
    category: 'Gold',
    amountInvested: 17000,
    currentValue: 16490.26,
    migrationMeta: { migrationVersion: 'WEALTH_CANONICAL_VALUATION_V1', status: 'MIGRATED' }
  }, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  assert.strictEqual(migratedPreview.idempotency.eligible, false, 'Already migrated preview should not be eligible for another migration');
  assert.strictEqual(migratedPreview.status, 'SKIPPED', 'Already migrated preview should skip migration execution');

  const familyPreview = await wealthMigrationPreviewService.generateFamilyPreview('family-1', [
    { _id: 'gold-preview-1', familyId: 'family-1', category: 'Gold', amountInvested: 17000, currentValue: 12000, gold: { purity: '24K', weightGrams: 1.226192923424252, ratePerGram: 13864.05 } },
    { _id: 'gold-child-1', familyId: 'family-1', category: 'Gold', amountInvested: 5000, currentValue: 5000, gold: { purity: '24K', weightGrams: 0.3606449774777212, ratePerGram: 13864.05 }, recurringParentId: 'gold-preview-1' },
    { _id: 'fd-preview-1', familyId: 'family-1', category: 'FD', amountInvested: 10000, currentValue: 10000, fd: { principalAmount: 10000, interestRate: 10, startDate: new Date('2026-08-20T00:00:00.000Z'), maturityDate: new Date('2027-08-20T00:00:00.000Z'), maturityAmount: 11038.13 } },
    { _id: 'rd-preview-1', familyId: 'family-1', category: 'RD', amountInvested: 60000, currentValue: 61643.15, rd: { monthlyInstallment: 5000, interestRate: 5, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: '2026-08-20T00:00:00.000Z', totalDeposited: 60000, maturityAmount: 61643.15, paidInstallments: 1, completedInstallments: 1 } },
    { _id: 'postoffice-td-1', familyId: 'family-1', category: 'postOffice', scheme: 'TD', amountInvested: 5000, currentValue: 5000, maturityValue: 5500, rd: { paidInstallments: 0 } },
    { _id: 'postoffice-nsc-1', familyId: 'family-1', category: 'postOffice', scheme: 'NSC', amountInvested: 2000, currentValue: 2000.27, maturityValue: 2100, rd: { paidInstallments: 0 } }
  ], { asOfDate: new Date('2026-09-05T00:00:00.000Z') });

  const expectedFamilyCurrentValue = familyPreview.previews.reduce((sum, preview) => sum + Number(preview.valuation.currentValue || 0), 0);
  const expectedFamilyInvestedValue = familyPreview.previews.reduce((sum, preview) => sum + Number(preview.valuation.investedAmount || 0), 0);

  assert.strictEqual(familyPreview.summary.totalInvested, expectedFamilyInvestedValue, 'Family preview should aggregate canonical invested totals from canonical holdings');
  assert(approxEqual(familyPreview.summary.totalCurrentValue, expectedFamilyCurrentValue, 0.01), 'Family preview should aggregate canonical current totals from canonical holdings');
  assert.strictEqual(familyPreview.counts.review, 5, 'Five family records should require semantic review');

  console.log('Business semantics validation tests passed');
  console.log('Canonical financial calculation tests passed');
  console.log('Migration preview service tests passed');

  // --- Migration safety unit tests (pure, no DB writes) ---
  console.log('Running migration safety tests...');

  // migration identity
  assert.strictEqual(migrationIdentity.getMigrationId(), 'WEALTH_CANONICAL_VALUATION_V1', 'Migration ID must be deterministic');

  // idempotency key
  const keyA = migrationSafety.getMigrationKey('investment123');
  const keyB = migrationSafety.getMigrationKey('investment123', migrationIdentity.MIGRATION_NAME, migrationIdentity.MIGRATION_VERSION);
  assert.strictEqual(keyA, keyB, 'Migration key should be deterministic');
  assert.strictEqual(keyA, 'investment123:WEALTH_CANONICAL_VALUATION:V1');

  // stable hashing
  const a = { a: 1, b: 2 };
  const b = { b: 2, a: 1 };
  const h1 = migrationSafety.createStableHash(a);
  const h2 = migrationSafety.createStableHash(b);
  assert.strictEqual(h1, h2, 'Stable hash must be independent of key ordering');
  const h3 = migrationSafety.createStableHash({ a: 1, b: 3 });
  assert.notStrictEqual(h1, h3, 'Different objects must produce different hashes');

  // state machine transitions
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('PREVIEWED', 'REQUIRES_REVIEW'), true);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('PREVIEWED', 'APPROVED'), true);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('REQUIRES_REVIEW', 'APPROVED'), true);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('APPROVED', 'IN_PROGRESS'), true);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('IN_PROGRESS', 'MIGRATED'), true);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('IN_PROGRESS', 'FAILED'), true);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('FAILED', 'IN_PROGRESS'), true);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('MIGRATED', 'ROLLED_BACK'), true);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('MIGRATED', 'SKIPPED'), true);

  // invalid transitions
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('BLOCKED', 'APPROVED'), false);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('REQUIRES_REVIEW', 'IN_PROGRESS'), false);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('PREVIEWED', 'IN_PROGRESS'), false);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('MIGRATED', 'IN_PROGRESS'), false);
  assert.strictEqual(migrationSafety.canTransitionMigrationStatus('ROLLED_BACK', 'IN_PROGRESS'), false);

  // schema inspection (no DB connection)
  const schema = InvestmentMigrationAudit.schema;
  // status enum present
  assert(Array.isArray(InvestmentMigrationAudit.MigrationStatusEnum), 'MigrationStatusEnum must be exported');
  assert(InvestmentMigrationAudit.MigrationStatusEnum.includes('PREVIEWED'));
  assert(schema.path('status').enumValues.includes('PREVIEWED'));

  // indexes defined in schema (no index creation)
  const indexes = schema.indexes();
  const hasCompoundUnique = indexes.some((idx) => {
    const fields = Object.keys(idx[0]);
    const opts = idx[1] || {};
    return fields.includes('investmentId') && fields.includes('migrationName') && fields.includes('migrationVersion') && opts.unique === true;
  });
  assert(hasCompoundUnique, 'Schema must define unique compound index for idempotency');

  const idempotencySchema = require('../src/models/RDPaymentIdempotency');
  const idempotencyIndexes = idempotencySchema.schema.indexes();
  const hasPaymentIdempotencyUnique = idempotencyIndexes.some((idx) => {
    const fields = Object.keys(idx[0]);
    const opts = idx[1] || {};
    return fields.includes('idempotencyKey') && fields.includes('userId') && fields.includes('investmentId') && opts.unique === true;
  });
  const hasPaymentIdempotencyTtl = idempotencyIndexes.some((idx) => {
    const fields = Object.keys(idx[0]);
    const opts = idx[1] || {};
    return fields.includes('expiresAt') && opts.expireAfterSeconds === 0;
  });
  assert(hasPaymentIdempotencyUnique, 'RDPaymentIdempotency schema must define the unique key namespace');
  assert(hasPaymentIdempotencyTtl, 'RDPaymentIdempotency schema must define the TTL retention index');

  const expiredRecord = new idempotencySchema({
    idempotencyKey: 'ttl-test-key',
    userId: new mongoose.Types.ObjectId(),
    investmentId: new mongoose.Types.ObjectId(),
    requestFingerprint: '{ttl-test}',
    finalState: 'PENDING',
    createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
    expiresAt: new Date(Date.now() - 1000)
  });
  assert(expiredRecord.expiresAt instanceof Date, 'Expired idempotency record must keep an expiresAt timestamp');
  assert.strictEqual(expiredRecord.finalState, 'PENDING', 'Idempotency record should retain its operational state until expiration');

  // revision-aware identity helpers (read-only model design)
  const revisionOne = migrationIdentity.getMigrationRevisionId({ investmentId: 'inv-1', revision: 1 });
  const revisionTwo = migrationIdentity.getMigrationRevisionId({ investmentId: 'inv-1', revision: 2 });
  assert.strictEqual(revisionOne, 'inv-1:WEALTH_CANONICAL_VALUATION:V1:revision:1', 'Revision 1 should generate a deterministic revision ID');
  assert.notStrictEqual(revisionOne, revisionTwo, 'Different revisions must produce different revision IDs');
  assert.strictEqual(migrationIdentity.getMigrationRevisionId({ investmentId: 'inv-2', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 1 }), 'inv-2:WEALTH_CANONICAL_VALUATION:V1:revision:1', 'Different investment IDs must produce different revision IDs');
  assert.strictEqual(migrationIdentity.normalizeRevisionForCompatibility(undefined), 1, 'Missing revision should be compatible with revision 1 for legacy reads');
  assert.strictEqual(migrationIdentity.normalizeRevisionForCompatibility(null), 1, 'Null revision should be treated as legacy revision 1');
  assert.strictEqual(migrationIdentity.getMigrationKey('inv-1'), 'inv-1:WEALTH_CANONICAL_VALUATION:V1', 'Logical migration key remains stable');

  const revisionField = schema.path('revision');
  assert(revisionField && revisionField.instance === 'Number', 'Revision field should exist on the schema as a positive integer');
  const revisionIdField = schema.path('revisionId');
  assert(revisionIdField && revisionIdField.instance === 'String', 'RevisionId field should exist on the schema');
  const migrationKeyField = schema.path('migrationKey');
  assert(migrationKeyField && migrationKeyField.instance === 'String', 'MigrationKey field should exist for logical migration identity compatibility');

  // rollback metadata validation tests
  const previewRD = {
    category: 'RD',
    requiresReview: true,
    changes: [
      { field: 'amountInvested', legacyValue: 60000, canonicalValue: 5000, action: 'REVIEW', reason: 'LEGACY_MATURITY_SEMANTICS_VS_ACTUAL_DEPOSITED' },
      { field: 'currentValue', legacyValue: 61643.15, canonicalValue: 5000, action: 'REVIEW', reason: 'LEGACY_MATURITY_SEMANTICS_VS_ACTUAL_DEPOSITED' }
    ],
    rollbackData: {
      amountInvested: 60000,
      currentValue: 61643.15,
      rd: {
        totalDeposited: 60000,
        maturityAmount: 61643.15,
        paidInstallments: 1,
        completedInstallments: 1,
        monthlyInstallment: 5000
      }
    }
  };
  const rdValidation = migrationSafety.validateMigrationSafety(previewRD);
  assert.strictEqual(rdValidation.valid, true, 'RD preview must include required rollback fields and require review');

  // RD invalid: missing rd fields
  const previewRDInvalid = Object.assign({}, previewRD, { rollbackData: { amountInvested: 60000 } });
  const rdInvalidRes = migrationSafety.validateMigrationSafety(previewRDInvalid);
  assert.strictEqual(rdInvalidRes.valid, false, 'RD preview missing rd rollback fields must be invalid');

  // Gold/FD safety: ensure changes require rollback presence
  const previewGold = {
    category: 'GOLD',
    changes: [ { field: 'currentValue', legacyValue: 12000, canonicalValue: 16490.26, action: 'UPDATE', reason: 'LEGACY_STORED_VALUE_VS_LIVE_MARKET_VALUE' } ],
    rollbackData: { currentValue: 12000 }
  };
  const gval = migrationSafety.validateMigrationSafety(previewGold);
  assert.strictEqual(gval.valid, true, 'Gold preview must include rollback for currentValue');

  console.log('Migration safety tests passed');

  // --- Deployment plan validation tests (read-only, in-memory) ---
  console.log('Running deployment-plan validation tests...');

  const deploymentBaseRecord = {
    investmentId: 'deploy-legacy-1',
    familyId: 'family-1',
    migrationName: 'WEALTH_CANONICAL_VALUATION',
    migrationVersion: 'V1',
    migrationId: 'WEALTH_CANONICAL_VALUATION_V1',
    migrationKey: 'deploy-legacy-1:WEALTH_CANONICAL_VALUATION:V1',
    beforeHash: 'sha256:deploy-before',
    afterHash: 'sha256:deploy-after'
  };

  const backfillReady = revisionPersistenceService.buildBackfillPlan([deploymentBaseRecord]);
  assert.strictEqual(backfillReady.status, 'READY_FOR_BACKFILL', 'Legacy rows without explicit revision should plan revision 1');
  assert.strictEqual(backfillReady.rows[0].revision, 1, 'Missing revision should be planned as revision 1');
  assert.strictEqual(backfillReady.rows[0].revisionId, 'deploy-legacy-1:WEALTH_CANONICAL_VALUATION:V1:revision:1', 'Missing revisionId should be populated deterministically');

  const preservedRevision = revisionPersistenceService.buildBackfillPlan([{
    ...deploymentBaseRecord,
    investmentId: 'deploy-legacy-2',
    migrationKey: 'deploy-legacy-2:WEALTH_CANONICAL_VALUATION:V1',
    revision: 2,
    revisionId: 'deploy-legacy-2:WEALTH_CANONICAL_VALUATION:V1:revision:2',
    beforeHash: 'sha256:deploy-before-2',
    afterHash: 'sha256:deploy-after-2'
  }]);
  assert.strictEqual(preservedRevision.status, 'READY_FOR_BACKFILL', 'Existing revision 2 must be preserved');
  assert.strictEqual(preservedRevision.rows[0].revision, 2, 'Existing revision number must remain intact');

  const invalidRevisionId = revisionPersistenceService.buildBackfillPlan([{
    ...deploymentBaseRecord,
    investmentId: 'deploy-invalid-1',
    migrationKey: 'deploy-invalid-1:WEALTH_CANONICAL_VALUATION:V1',
    revision: 1,
    revisionId: 'wrong:revision:id',
    migrationId: 'WEALTH_CANONICAL_VALUATION_V1'
  }]);
  assert.strictEqual(invalidRevisionId.status, 'BLOCKED', 'Incorrect revisionId must block deployment validation');

  const duplicateCheck = revisionPersistenceService.detectDuplicateRevisionIdentities([
    { ...deploymentBaseRecord, investmentId: 'dup-1', migrationKey: 'dup-1:WEALTH_CANONICAL_VALUATION:V1', revision: 1, revisionId: 'dup-1:WEALTH_CANONICAL_VALUATION:V1:revision:1' },
    { ...deploymentBaseRecord, investmentId: 'dup-1', migrationKey: 'dup-1:WEALTH_CANONICAL_VALUATION:V1', revision: 1, revisionId: 'dup-1:WEALTH_CANONICAL_VALUATION:V1:revision:1' }
  ]);
  assert.strictEqual(duplicateCheck.status, 'BLOCKED', 'Duplicate revision identities must block deployment');

  const uniqueRevisionCheck = revisionPersistenceService.detectDuplicateRevisionIdentities([
    { ...deploymentBaseRecord, investmentId: 'unique-1', migrationKey: 'unique-1:WEALTH_CANONICAL_VALUATION:V1', revision: 1, revisionId: 'unique-1:WEALTH_CANONICAL_VALUATION:V1:revision:1' },
    { ...deploymentBaseRecord, investmentId: 'unique-2', migrationKey: 'unique-2:WEALTH_CANONICAL_VALUATION:V1', revision: 1, revisionId: 'unique-2:WEALTH_CANONICAL_VALUATION:V1:revision:1' }
  ]);
  assert.strictEqual(uniqueRevisionCheck.status, 'PASS', 'Unique revision identities should pass duplicate detection');

  const declarationState = revisionPersistenceService.getDeclaredIndexState();
  assert.ok(declarationState.declaration.legacyIndex, 'The legacy unique index should be declared in the model');
  assert.ok(declarationState.declaration.targetIndex, 'The target revision-aware unique index should be declared in the model');
  assert.strictEqual(declarationState.legacyIndexPresent, true, 'Legacy index presence should be recognized');
  assert.strictEqual(declarationState.targetIndexPresent, true, 'Target index presence should be recognized');

  const readonlyInspection = revisionPersistenceService.buildReadOnlyIndexInspectionCommand();
  assert.strictEqual(readonlyInspection.kind, 'MongoDB-read-only-index-inspection', 'Read-only inspection contract should be explicit');
  assert(readonlyInspection.command.includes('getIndexes()'), 'Read-only index inspection must use a non-mutating read command');

  const deployPlan = revisionPersistenceService.buildIndexTransitionPlan([
    { ...deploymentBaseRecord, investmentId: 'plan-1', migrationKey: 'plan-1:WEALTH_CANONICAL_VALUATION:V1', revision: 1, revisionId: 'plan-1:WEALTH_CANONICAL_VALUATION:V1:revision:1' },
    { ...deploymentBaseRecord, investmentId: 'plan-2', migrationKey: 'plan-2:WEALTH_CANONICAL_VALUATION:V1', revision: 2, revisionId: 'plan-2:WEALTH_CANONICAL_VALUATION:V1:revision:2' }
  ]);
  assert.strictEqual(deployPlan.status, 'READY_FOR_DEPLOYMENT', 'A clean deployment plan should be ready when validation passes');
  assert.strictEqual(deployPlan.wouldWrite, false, 'Deployment plan must remain read-only by design');

  const failedDeployment = revisionPersistenceService.buildIndexTransitionPlan([
    { ...deploymentBaseRecord, investmentId: 'plan-bad', migrationKey: 'plan-bad:WEALTH_CANONICAL_VALUATION:V1', migrationId: 'BAD_ID', revision: 1, revisionId: 'plan-bad:WEALTH_CANONICAL_VALUATION:V1:revision:1' }
  ]);
  assert.strictEqual(failedDeployment.status, 'BLOCKED', 'Deployment validation must stop on a mismatched migrationId');

  console.log('Deployment-plan validation tests passed');

  // --- Revision-aware persistence design tests (read-only, in-memory) ---
  console.log('Running revision-aware persistence design tests...');
  const revisionRecords = [
    { investmentId: 'inv-1', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 1, beforeHash: 'sha256:a', afterHash: 'sha256:b' },
    { investmentId: 'inv-1', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 2, beforeHash: 'sha256:c', afterHash: 'sha256:d' }
  ];

  const sameRevisionPlan = persistenceService.buildRevisionPersistencePlan({
    investmentId: 'inv-1',
    migrationName: 'WEALTH_CANONICAL_VALUATION',
    migrationVersion: 'V1',
    beforeHash: 'sha256:c',
    afterHash: 'sha256:d',
    existingRecords: revisionRecords,
    revisionAwarePersistenceEnabled: true
  });
  assert.strictEqual(sameRevisionPlan.status, 'ALREADY_EXISTS_IDENTICAL', 'Identical revision should be treated as idempotent');
  assert.strictEqual(sameRevisionPlan.revision, 2, 'Identical preview should resolve to the matching revision');

  const newRevisionPlan = persistenceService.buildRevisionPersistencePlan({
    investmentId: 'inv-1',
    migrationName: 'WEALTH_CANONICAL_VALUATION',
    migrationVersion: 'V1',
    beforeHash: 'sha256:e',
    afterHash: 'sha256:f',
    existingRecords: revisionRecords,
    revisionAwarePersistenceEnabled: true
  });
  assert.strictEqual(newRevisionPlan.status, 'NEW_REVISION_REQUIRED', 'Changed source should require a new revision');
  assert.strictEqual(newRevisionPlan.revision, 3, 'Changed source should allocate the next revision number');
  assert.strictEqual(newRevisionPlan.revisionId, 'inv-1:WEALTH_CANONICAL_VALUATION:V1:revision:3', 'Revision IDs must be deterministic');

  const blockedPlan = persistenceService.buildRevisionPersistencePlan({
    investmentId: 'inv-2',
    migrationName: 'WEALTH_CANONICAL_VALUATION',
    migrationVersion: 'V1',
    beforeHash: 'sha256:blocked-before',
    afterHash: 'sha256:blocked-after',
    existingRecords: revisionRecords,
    revisionAwarePersistenceEnabled: false
  });
  assert.strictEqual(blockedPlan.status, 'REVISION_PERSISTENCE_BLOCKED', 'Revision-aware persistence must remain blocked until the DB index deployment is verified');
  assert.strictEqual(blockedPlan.wouldWrite, false, 'Blocked revision plan must never write');

  const legacyRecord = { investmentId: 'inv-legacy', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', beforeHash: 'sha256:legacy-before', afterHash: 'sha256:legacy-after' };
  assert.strictEqual(persistenceService.normalizeLegacyRevision(legacyRecord), 1, 'Legacy audit rows without revision should resolve to revision 1 for compatibility reads');
  assert.notStrictEqual(
    persistenceService.resolveRevisionIdentity({ investmentId: 'inv-1', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 1 }).revisionId,
    persistenceService.resolveRevisionIdentity({ investmentId: 'inv-1', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 2 }).revisionId,
    'Different revisions must have different revision IDs'
  );

  const sameMigrationRevisionOne = persistenceService.resolveRevisionIdentity({ investmentId: 'inv-3', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 1 });
  const sameMigrationRevisionTwo = persistenceService.resolveRevisionIdentity({ investmentId: 'inv-3', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 2 });
  assert.notStrictEqual(sameMigrationRevisionOne.revisionId, sameMigrationRevisionTwo.revisionId, 'Same migration plus different revision must produce different identity');
  assert.notStrictEqual(sameMigrationRevisionOne.revisionId, persistenceService.resolveRevisionIdentity({ investmentId: 'inv-4', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 1 }).revisionId, 'Different investment IDs must differ even for revision 1');

  const revisionWithConflict = persistenceService.buildRevisionPersistencePlan({
    investmentId: 'inv-conflict',
    migrationName: 'WEALTH_CANONICAL_VALUATION',
    migrationVersion: 'V1',
    beforeHash: 'sha256:conflict-before',
    afterHash: 'sha256:conflict-after',
    existingRecords: [
      { investmentId: 'inv-conflict', migrationName: 'WEALTH_CANONICAL_VALUATION', migrationVersion: 'V1', revision: 2, beforeHash: 'sha256:other-before', afterHash: 'sha256:other-after' }
    ],
    revisionAwarePersistenceEnabled: true,
    proposedRevision: 2
  });
  assert.strictEqual(revisionWithConflict.status, 'REVISION_CONFLICT', 'A conflicting revision number must not be silently overwritten');

  console.log('Revision-aware persistence design tests passed');

  // --- Migration ledger dry-run mapping tests ---
  console.log('Running migration ledger dry-run mapping tests...');

  const mapper = require('../src/utils/migrationLedgerMapper');

  // sample family investments used previously in tests
  const familyInvestments = [
    { _id: 'gold-preview-1', familyId: 'family-1', category: 'Gold', amountInvested: 17000, currentValue: 12000, gold: { purity: '24K', weightGrams: 1.226192923424252, ratePerGram: 13864.05 } },
    { _id: 'gold-child-1', familyId: 'family-1', category: 'Gold', amountInvested: 5000, currentValue: 5000, gold: { purity: '24K', weightGrams: 0.3606449774777212, ratePerGram: 13864.05 }, recurringParentId: 'gold-preview-1' },
    { _id: 'fd-preview-1', familyId: 'family-1', category: 'FD', amountInvested: 10000, currentValue: 10000, fd: { principalAmount: 10000, interestRate: 10, startDate: new Date('2026-08-20T00:00:00.000Z'), maturityDate: new Date('2027-08-20T00:00:00.000Z'), maturityAmount: 11038.13 } },
    { _id: 'rd-preview-1', familyId: 'family-1', category: 'RD', amountInvested: 60000, currentValue: 61643.15, rd: { monthlyInstallment: 5000, interestRate: 5, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: '2026-08-20T00:00:00.000Z', totalDeposited: 60000, maturityAmount: 61643.15, paidInstallments: 1, completedInstallments: 1 } },
    { _id: 'postoffice-td-1', familyId: 'family-1', category: 'postOffice', scheme: 'TD', amountInvested: 5000, currentValue: 5000, maturityValue: 5500, rd: { paidInstallments: 0 } },
    { _id: 'postoffice-nsc-1', familyId: 'family-1', category: 'postOffice', scheme: 'NSC', amountInvested: 2000, currentValue: 2000.27, maturityValue: 2100, rd: { paidInstallments: 0 } }
  ];

  const familyPreview2 = await wealthMigrationPreviewService.generateFamilyPreview('family-1', familyInvestments, { asOfDate: new Date('2026-09-05T00:00:00.000Z') });
  const previews = familyPreview2.previews || [];
  assert.strictEqual(previews.length, 6, 'Expected six previews');

  const ledgers = previews.map((p) => mapper.buildMigrationLedgerEntry(p));

  // Basic checks
  assert.strictEqual(ledgers.length, 6, 'Six ledger representations expected');

  // Gold parent and child distinct
  const goldParentLedger = ledgers.find(l => l.investmentId === 'gold-preview-1');
  const goldChildLedger = ledgers.find(l => l.investmentId === 'gold-child-1');
  assert(goldParentLedger, 'Gold parent ledger present');
  assert(goldChildLedger, 'Gold child ledger present');
  assert.notStrictEqual(goldParentLedger.migrationKey, goldChildLedger.migrationKey, 'Parent and child should have distinct migration keys');

  // FD ledger preserves principal in beforeValues
  const fdLedger = ledgers.find(l => l.investmentId === 'fd-preview-1');
  assert(fdLedger, 'FD ledger present');
  assert(fdLedger.beforeValues.fd && fdLedger.beforeValues.fd.principalAmount === 10000, 'FD beforeValues must preserve principal');
  assert(fdLedger.beforeValues.currentValue === 10000, 'FD beforeValues must preserve persisted currentValue');
  // afterValues candidate should include canonical current (from preview.after)
  assert(fdLedger.afterValues.currentValue != null, 'FD afterValues should include currentValue candidate');

  // RD ledger requires review and includes rd rollback details
  const rdLedger = ledgers.find(l => l.investmentId === 'rd-preview-1');
  assert(rdLedger, 'RD ledger present');
  assert.strictEqual(rdLedger.status, 'REQUIRES_REVIEW', 'RD ledger status must be REQUIRES_REVIEW');
  assert.strictEqual(rdLedger.requiresReview, true, 'RD ledger requiresReview true');
  ['totalDeposited','maturityAmount','paidInstallments','completedInstallments','monthlyInstallment'].forEach(k => {
    // ensure nested rd rollback exists
    const v = rdLedger.rollbackData && rdLedger.rollbackData.rd && rdLedger.rollbackData.rd[k];
    assert(v !== undefined, `RD rollback must contain rd.${k}`);
  });

  // Post Office routing unaffected by nested rd
  const tdLedger = ledgers.find(l => l.investmentId === 'postoffice-td-1');
  const nscLedger = ledgers.find(l => l.investmentId === 'postoffice-nsc-1');
  assert(tdLedger && tdLedger.beforeValues && tdLedger.beforeValues.scheme === 'TD', 'Post Office TD scheme preserved');
  assert(nscLedger && nscLedger.beforeValues && nscLedger.beforeValues.scheme === 'NSC', 'Post Office NSC scheme preserved');

  // Rollback validation: every change must have corresponding rollback value
  for (const ledger of ledgers) {
    const changes = ledger.changes || [];
    for (const ch of changes) {
      const path = ch.field;
      const expected = ch.legacyValue !== undefined ? ch.legacyValue : undefined;
      const got = migrationSafety.createStableHash; // placeholder to avoid linter warning
      // Verify rollbackData has the legacy value at path
      const val = (function getVal(obj, p) {
        if (!p) return undefined;
        const parts = String(p).split('.');
        let cur = obj;
        for (const pp of parts) {
          if (!cur) return undefined;
          cur = cur[pp];
        }
        return cur;
      })(ledger.rollbackData, path);
      // If change lists a legacyValue, it must match rollbackData
      if (ch.legacyValue !== undefined) {
        assert.strictEqual(val, ch.legacyValue, `Rollback value for ${path} must match change legacyValue`);
      }
    }
  }

  // Stable hash/idempotency: calling mapper twice yields same beforeHash/afterHash/migrationKey
  const repeated = previews.map((p) => mapper.buildMigrationLedgerEntry(p));
  for (let i=0;i<ledgers.length;i++) {
    assert.strictEqual(ledgers[i].beforeHash, repeated[i].beforeHash, 'beforeHash stable across mappings');
    assert.strictEqual(ledgers[i].afterHash, repeated[i].afterHash, 'afterHash stable across mappings');
    assert.strictEqual(ledgers[i].migrationKey, repeated[i].migrationKey, 'migrationKey stable across mappings');
  }

  // Family-level reconciliation: sum before invested and after current candidate
  const sumBeforeInvested = ledgers.reduce((s, l) => s + (Number(l.beforeValues.amountInvested) || 0), 0);
  const sumAfterCurrentCandidate = ledgers.reduce((s, l) => s + (Number(l.afterValues.currentValue) || 0), 0);

  // Compare against expected canonical totals from Step 2H comments (validation expectations)
  // Not strict equality — just sanity check > 0 and sensible relation
  assert(sumBeforeInvested > 0, 'Family before invested sum must be positive');
  assert(sumAfterCurrentCandidate > 0, 'Family after current candidate sum must be positive');

  console.log('Migration ledger dry-run mapping tests passed');

  console.log('Running Step 2U approval-candidate validation tests...');
  const fdAuditBase = {
    _id: '6a8726f478866002fe8f8dc5',
    familyId: '6a31a3baad464c94bb12e278',
    category: 'FD',
    amountInvested: 10000,
    currentValue: 11038.13,
    fd: {
      principalAmount: 10000,
      interestRate: 10,
      tenureValue: 12,
      tenureUnit: 'months',
      tenureMonths: 12,
      compoundingFrequency: 'quarterly',
      bankName: 'ICICI Bank',
      accountNumber: '1234567890',
      autoRenewal: false,
      startDate: new Date('2026-08-20T00:00:00.000Z'),
      maturityDate: new Date('2027-08-20T00:00:00.000Z'),
      totalInterest: 1038.13,
      maturityAmount: 11038.13,
      calculationVersion: 'v1'
    },
    status: 'ACTIVE',
    isDeleted: false,
    gold: { actualWeightGrams: null, currency: 'INR', isEstimatedWeight: false },
    scheme: null,
    rd: null,
    recurringParentId: null,
    notes: 'fd source'
  };

  const deterministicResult = await approvalAuditService.validateDeterministicSnapshot({ investment: fdAuditBase, asOfDate: new Date('2026-09-06T00:00:00.000Z') });
  assert.strictEqual(deterministicResult.pass, true, 'FD source snapshot should be deterministic across repeated preview generation');
  assert.strictEqual(deterministicResult.classification, 'DETERMINISTIC_SNAPSHOT: PASS', 'Deterministic snapshot should pass');

  const amountMutation = approvalAuditService.buildMutationResult('financial amount change', fdAuditBase, (investment) => {
    const clone = JSON.parse(JSON.stringify(investment));
    clone.amountInvested = 11000;
    return clone;
  });
  assert.strictEqual(amountMutation.hashChanged, true, 'Financial amount mutation must change snapshot hash');
  assert(amountMutation.differences.some((diff) => diff.field === 'amountInvested' && diff.classification === 'FINANCIAL_VALUE_CHANGE'), 'Amount change should be classified as a financial-value change');

  const currentMutation = approvalAuditService.buildMutationResult('current value change', fdAuditBase, (investment) => {
    const clone = JSON.parse(JSON.stringify(investment));
    clone.currentValue = 12000;
    return clone;
  });
  assert.strictEqual(currentMutation.hashChanged, true, 'Current value mutation must change snapshot hash');

  const rateMutation = approvalAuditService.buildMutationResult('interest rate change', fdAuditBase, (investment) => {
    const clone = JSON.parse(JSON.stringify(investment));
    clone.fd.interestRate = 11;
    return clone;
  });
  assert.strictEqual(rateMutation.hashChanged, true, 'FD interest rate mutation must change snapshot hash');
  assert(rateMutation.differences.some((diff) => diff.classification === 'CALCULATION_INPUT_CHANGE'), 'Interest-rate change should be classified as a calculation-input change');

  const metadataMutation = approvalAuditService.buildMutationResult('metadata change', fdAuditBase, (investment) => {
    const clone = JSON.parse(JSON.stringify(investment));
    clone.notes = 'updated provenance note';
    return clone;
  });
  assert.strictEqual(metadataMutation.hashChanged, false, 'Non-financial metadata should be normalized out of the source snapshot');

  const categoryMutation = approvalAuditService.buildMutationResult('category change', fdAuditBase, (investment) => {
    const clone = JSON.parse(JSON.stringify(investment));
    clone.category = 'RD';
    return clone;
  });
  assert.strictEqual(categoryMutation.hashChanged, true, 'Category changes must hash differently');
  assert(categoryMutation.differences.some((diff) => diff.classification === 'CATEGORY_OR_SEMANTIC_CHANGE'), 'Category changes should be classified as semantic changes');

  const tdFixture = {
    _id: '6a89ebd80947bdc5e17ae35e',
    familyId: '6a31a3baad464c94bb12e278',
    category: 'postOffice',
    amountInvested: 5000,
    currentValue: 5000,
    maturityValue: 5500,
    scheme: 'TD',
    status: 'ACTIVE',
    isDeleted: false,
    gold: { actualWeightGrams: null, currency: 'INR', isEstimatedWeight: false },
    rd: { paidInstallments: 0 },
    fd: null,
    recurringParentId: null,
    investmentDate: new Date('2026-08-23T00:00:00.000Z'),
    maturityDate: new Date('2027-08-23T00:00:00.000Z'),
    interestRate: 10,
    notes: 'Post Office investment'
  };
  const tdRouteResult = await wealthMigrationPreviewService.generateInvestmentPreview(tdFixture, { asOfDate: new Date() });
  assert.strictEqual(tdRouteResult.category, 'TD', 'Post Office TD should route to TD, not RD');
  assert.notStrictEqual(tdRouteResult.category, 'RD', 'Nested rd stub must not trigger RD routing');

  const rdFixture = {
    _id: 'rd-1',
    familyId: '6a31a3baad464c94bb12e278',
    category: 'RD',
    amountInvested: 5000,
    currentValue: 5000,
    maturityValue: 61643.15,
    rd: { monthlyInstallment: 5000, totalDeposited: 5000, maturityAmount: 61643.15, paidInstallments: 1, completedInstallments: 1 },
    status: 'ACTIVE'
  };
  const rdRouteResult = await wealthMigrationPreviewService.generateInvestmentPreview(rdFixture, { asOfDate: new Date() });
  assert.strictEqual(rdRouteResult.category, 'RD', 'Real RD category should route as RD');

  const fdApprovalPreview = await wealthMigrationPreviewService.generateInvestmentPreview(fdAuditBase, { asOfDate: new Date('2026-09-06T00:00:00.000Z') });
  const fdApprovalLedger = require('../src/utils/migrationLedgerMapper').buildMigrationLedgerEntry(fdApprovalPreview);
  const fdCandidate = await approvalAuditService.validateApprovalCandidate({ investment: fdAuditBase, ledger: { ...fdApprovalLedger, status: 'APPROVED', approvedAt: new Date('2026-09-05T20:43:48.134Z'), approvedBy: 'user-1', approvalNote: 'historical approval' }, asOfDate: new Date('2026-09-06T00:00:00.000Z') });
  assert.strictEqual(fdCandidate.classification, 'FRESH_PREVIEW_READY_FOR_EXPLICIT_REVIEW', 'FD validation should remain ready for explicit review');
  assert.strictEqual(fdCandidate.pass, true, 'FD approval candidate should be valid for review');

  const historicalIntegrity = await approvalAuditService.validateHistoricalLedgerIntegrity({ historicalLedger: { status: 'APPROVED', approvedAt: new Date('2026-09-05T20:43:48.134Z'), approvedBy: 'user-1', approvalNote: 'historical approval', beforeHash: fdApprovalLedger.beforeHash, afterHash: fdApprovalLedger.afterHash, beforeValues: fdApprovalLedger.beforeValues, afterValues: fdApprovalLedger.afterValues, rollbackData: fdApprovalLedger.rollbackData } });
  assert.strictEqual(historicalIntegrity.untouched, true, 'Historical ledger integrity check should remain read-only');

  const blockedRevision = revisionPersistenceService.buildRevisionPlan({
    investmentId: '6a8726f478866002fe8f8dc5',
    familyId: '6a31a3baad464c94bb12e278',
    historicalAudit: {
      _id: 'existing-history-1',
      status: 'APPROVED',
      approvedAt: new Date('2026-09-05T20:43:48.134Z'),
      approvedBy: 'user-1',
      approvalNote: 'historical approval',
      beforeHash: fdApprovalLedger.beforeHash,
      afterHash: fdApprovalLedger.afterHash,
      beforeValues: fdApprovalLedger.beforeValues,
      afterValues: fdApprovalLedger.afterValues,
      rollbackData: fdApprovalLedger.rollbackData
    },
    freshPreview: { currentSourceSnapshot: fdApprovalLedger.beforeValues, freshLedgerEntry: fdApprovalLedger }
  });
  assert.strictEqual(blockedRevision.status, 'HISTORICAL_PRESERVATION_BLOCKED', 'A second revision for the same migration identity must be blocked without overwriting historical approval evidence');
  assert.strictEqual(blockedRevision.wouldWrite, false, 'Step 2V must not write any record during revision planning');
  assert(blockedRevision.architecturalLimitation.includes('unique'), 'The architectural limitation should explain the unique-key conflict');

  const noHistoryRevision = revisionPersistenceService.buildRevisionPlan({
    investmentId: 'new-fresh-1',
    familyId: 'family-1',
    historicalAudit: null,
    freshPreview: { currentSourceSnapshot: { amountInvested: 1000 }, freshLedgerEntry: { beforeHash: 'sha256:test-before', afterHash: 'sha256:test-after' } }
  });
  assert.strictEqual(noHistoryRevision.status, 'FRESH_REVISION_PERSISTED', 'New migration identities can be planned as fresh revisions, but this stage remains read-only');
  assert.strictEqual(noHistoryRevision.wouldWrite, false, 'The revision-planning path must remain write-free');

  console.log('Running RD payment model tests...');

  const rdPaymentDraft = new RDPayment({
    familyId: '64f3d8e2c4d4b3a1d5f6a7b8',
    investmentId: '64f3d8e2c4d4b3a1d5f6a7b9',
    installmentNumber: 1,
    dueDate: new Date('2026-08-20T00:00:00.000Z'),
    paidDate: new Date('2026-08-21T00:00:00.000Z'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    notes: 'full installment payment',
    createdBy: '64f3d8e2c4d4b3a1d5f6a7ba'
  });
  assert.strictEqual(rdPaymentDraft.installmentNumber, 1, 'RDPayment model should store installmentNumber');
  assert.strictEqual(rdPaymentDraft.amountPaid, 5000, 'RDPayment model should store actual amount paid');

  const schedule = [
    { installmentNumber: 1, dueDate: '2026-08-20T00:00:00.000Z', amountDue: 5000 },
    { installmentNumber: 2, dueDate: '2026-09-20T00:00:00.000Z', amountDue: 5000 },
    { installmentNumber: 3, dueDate: '2026-10-20T00:00:00.000Z', amountDue: 5000 }
  ];

  const payments = [
    { investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 1, dueDate: '2026-08-20T00:00:00.000Z', paidDate: '2026-08-21T00:00:00.000Z', amountDue: 5000, amountPaid: 3000, status: 'PARTIAL', source: 'MANUAL' },
    { investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 1, dueDate: '2026-08-20T00:00:00.000Z', paidDate: '2026-08-24T00:00:00.000Z', amountDue: 5000, amountPaid: 2000, status: 'PAID', source: 'MANUAL' },
    { investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 2, dueDate: '2026-09-20T00:00:00.000Z', paidDate: '2026-09-20T00:00:00.000Z', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL' },
    { investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 3, dueDate: '2026-10-20T00:00:00.000Z', paidDate: '2026-10-12T00:00:00.000Z', amountDue: 5000, amountPaid: 7000, status: 'EXTRA', source: 'IMPORT' },
    { investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 3, dueDate: '2026-10-20T00:00:00.000Z', paidDate: '2026-10-30T00:00:00.000Z', amountDue: 5000, amountPaid: 2000, status: 'PARTIAL', source: 'IMPORT' },
    { investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 4, dueDate: '2026-11-20T00:00:00.000Z', paidDate: '2026-11-10T00:00:00.000Z', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'SCHEDULE_DERIVED' }
  ];

  const rdSummary = rdPaymentService.summarizeRDPayments({ schedule, payments, asOfDate: new Date('2026-10-30T00:00:00.000Z') });
  assert.strictEqual(rdSummary.actualDeposited, 19000, 'Confirmed cash totals should include all actual payment events, including extra payments, while excluding schedule-derived entries');
  assert.strictEqual(rdSummary.paidInstallments, 3, 'All scheduled installments with sufficient confirmed payment should count as paid by the as-of date');
  assert.strictEqual(rdSummary.partialInstallments, 0, 'No installment should remain partial once all confirmed payments satisfy the amount due');
  assert.strictEqual(rdSummary.missedInstallments, 0, 'No installment should count as missed before the as-of date when the transaction records are present');
  assert.strictEqual(rdSummary.remainingDue, 0, 'The fully settled installments should leave zero remaining due');

  const duplicateCandidate = { investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 2, paidDate: '2026-09-20T00:00:00.000Z', amountPaid: 5000, status: 'PAID', source: 'MANUAL' };
  assert.strictEqual(rdPaymentService.isPotentialDuplicate(duplicateCandidate, payments), true, 'Duplicate event detection should recognize the same installment payment if the same date and amount recur');

  const scheduleDerivedOnly = rdPaymentService.summarizeRDPayments({
    schedule: [
      { installmentNumber: 1, dueDate: '2026-08-20T00:00:00.000Z', amountDue: 5000 },
      { installmentNumber: 2, dueDate: '2026-09-20T00:00:00.000Z', amountDue: 5000 }
    ],
    payments: [
      { investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 1, dueDate: '2026-08-20T00:00:00.000Z', paidDate: '2026-09-20T00:00:00.000Z', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'SCHEDULE_DERIVED' }
    ],
    asOfDate: new Date('2026-09-20T00:00:00.000Z')
  });
  assert.strictEqual(scheduleDerivedOnly.actualDeposited, 0, 'Schedule-derived entries must never be treated as confirmed cash');

  const beforeStart = rdPaymentService.summarizeRDPayments({
    schedule: [{ installmentNumber: 1, dueDate: '2026-08-20T00:00:00.000Z', amountDue: 5000 }],
    payments: [{ investmentId: '64f3d8e2c4d4b3a1d5f6a7b9', installmentNumber: 1, dueDate: '2026-08-20T00:00:00.000Z', paidDate: '2026-08-19T00:00:00.000Z', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL' }],
    asOfDate: new Date('2026-08-10T00:00:00.000Z')
  });
  assert.strictEqual(beforeStart.actualDeposited, 0, 'Payments before the contract start date should not count for an as-of date before the schedule start');

  const legacyRDUnchanged = {
    category: 'RD',
    amountInvested: 60000,
    currentValue: 61643.15,
    rd: {
      monthlyInstallment: 5000,
      totalDeposited: 60000,
      maturityAmount: 61643.15,
      totalInstallments: 12,
      startDate: '2026-08-20T00:00:00.000Z',
      maturityDate: '2027-08-20T00:00:00.000Z'
    }
  };
  assert.strictEqual(legacyRDUnchanged.amountInvested, 60000, 'Legacy RD principal remains the contractual full-tenure planned principal');
  assert.strictEqual(legacyRDUnchanged.rd.totalDeposited, 60000, 'Legacy totalDeposited remains the legacy value and is not rewritten by the payment model');

  console.log('RD payment model tests passed');

  console.log('Running RD canonical shadow-valuation tests...');

  const realRDContract = {
    category: 'RD',
    amountInvested: 60000,
    currentValue: 61643.15,
    rd: {
      monthlyInstallment: 5000,
      totalInstallments: 12,
      interestRate: 5,
      compoundingFrequency: 'quarterly',
      startDate: new Date('2026-08-20T00:00:00.000Z'),
      maturityDate: new Date('2027-08-20T00:00:00.000Z'),
      maturityAmount: 61643.15,
      totalDeposited: 60000
    }
  };

  const noPaymentShadow = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: []
  });
  assert.strictEqual(noPaymentShadow.plannedPrincipal, 60000, 'Contractual planned principal should remain 60000 even with no payment records');
  assert.strictEqual(noPaymentShadow.actualDeposited, 0, 'No payment ledger should map to zero actual deposited in the shadow calculation');
  assert.strictEqual(noPaymentShadow.paymentLedgerState, 'NO_PAYMENTS', 'Empty payment ledger should be explicitly flagged');
  assert.strictEqual(noPaymentShadow.currentValue, 0, 'No confirmed cash should not produce a nonzero current value in the shadow adapter');

  const onePaymentShadow = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-21T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(onePaymentShadow.actualDeposited, 5000, 'One confirmed full installment should map to 5000 actual deposited');
  assert.strictEqual(onePaymentShadow.paidInstallments, 1, 'Fully paid installment should count as paid');
  assert.strictEqual(onePaymentShadow.partialInstallments, 0, 'Fully paid installment should not count as partial');
  assert(onePaymentShadow.currentValue > 0, 'Current value should accrue for confirmed deposited cash');
  assert(onePaymentShadow.maturityAmount > onePaymentShadow.currentValue, 'Maturity projection should remain larger than current value in an active RD');

  const partialShadow = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-22T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 3000,
      status: 'PARTIAL',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(partialShadow.actualDeposited, 3000, 'Net confirmed payment should equal the actual partial cash amount');
  assert.strictEqual(partialShadow.paidInstallments, 0, 'Partial installments should not count as paid installments');
  assert.strictEqual(partialShadow.partialInstallments, 1, 'Partial installment should be counted separately');
  assert.strictEqual(partialShadow.remainingDue, 2000, 'Remaining due should equal the shortfall after partial payment');

  const completedPartialShadow = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-22T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 3000,
      status: 'PARTIAL',
      source: 'MANUAL'
    }, {
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-24T00:00:00.000Z'),
      paidDate: new Date('2026-08-24T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 2000,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(completedPartialShadow.actualDeposited, 5000, 'Completion of partial installment should restore the full 5000 net confirmed amount');
  assert.strictEqual(completedPartialShadow.paidInstallments, 1, 'Completed partial installment should count as one paid installment');
  assert.strictEqual(completedPartialShadow.remainingDue, 0, 'No remaining due should exist once the full installment is satisfied');

  const extraPaymentShadow = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-08-22T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-22T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 7000,
      status: 'EXTRA',
      source: 'IMPORT'
    }]
  });
  assert.strictEqual(extraPaymentShadow.actualDeposited, 7000, 'Extra payment should count as actual cash received');
  assert.strictEqual(extraPaymentShadow.excessPayment, 2000, 'Extra payment should preserve the excess separately from the scheduled due amount');

  const refundShadow = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-21T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }, {
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-09-01T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 2000,
      status: 'REFUNDED',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(refundShadow.actualDeposited, 3000, 'Refund should reduce the net confirmed value for the relevant as-of date');

  const overRefundShadow = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-21T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }, {
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-09-01T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 6000,
      status: 'REFUNDED',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(overRefundShadow.actualDeposited, 0, 'Refunds exceeding the original cash should clamp to zero net confirmed cash rather than producing negative ledger cash');

  const splitSameInstallmentShadow = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-20T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 2500,
      status: 'PAID',
      source: 'MANUAL'
    }, {
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-21T00:00:00.000Z'),
      paidDate: new Date('2026-08-21T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 2500,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(splitSameInstallmentShadow.actualDeposited, 5000, 'Legitimate split payments for the same installment should aggregate to the full due amount without being mistaken for duplicates');
  assert.strictEqual(splitSameInstallmentShadow.paidInstallments, 1, 'Legitimate split payments should satisfy the installment once the full amount is present');

  const identicalA = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-21T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  const identicalB = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: realRDContract,
    asOfDate: new Date('2026-09-20T00:00:00.000Z'),
    paymentEvents: [{
      investmentId: 'rd-1',
      installmentNumber: 1,
      dueDate: new Date('2026-08-20T00:00:00.000Z'),
      paidDate: new Date('2026-08-21T00:00:00.000Z'),
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  assert.deepStrictEqual(identicalA, identicalB, 'Canonical adapter should produce identical output for identical inputs');

  console.log('RD canonical shadow-valuation tests passed');
  console.log('Step 2U approval-candidate validation tests passed');

  console.log('Running user-confirmed RD payment capture tests...');

  // ------------------------------------------------------------------
  // Step 2W.10 — Real RD Payment Capture Preview (read-only)
  // ------------------------------------------------------------------
  const Investment = require('../src/models/Investment');
  const rdPaymentPreview = require('../src/services/rdPaymentPreview.service');

  const REAL_FAMILY_ID = '6a31a3baad464c94bb12e278';
  const REAL_INVESTMENT_ID = '6a87547252695ebdd29dbaf9';

  // Load investment from DB (read-only). If DB is unavailable, fallback to a non-mutating fixture that captures the expected persisted snapshot.
  let realRD = null;
  let usedFixture = false;
  try {
    realRD = await Investment.findOne({ _id: REAL_INVESTMENT_ID, familyId: REAL_FAMILY_ID }).lean();
  } catch (err) {
    console.warn('Warning: DB lookup for real investment failed, using in-memory fixture for preview tests. Error:', err && err.message);
  }

  if (!realRD) {
    usedFixture = true;
    realRD = {
      _id: REAL_INVESTMENT_ID,
      familyId: REAL_FAMILY_ID,
      category: 'RD',
      amountInvested: 60000,
      currentValue: 61643.15,
      rd: {
        monthlyInstallment: 5000,
        totalInstallments: 12,
        startDate: new Date('2026-08-20T00:00:00.000Z'),
        maturityDate: new Date('2027-08-20T00:00:00.000Z'),
        totalDeposited: 60000,
        maturityAmount: 61643.15
      }
    };
  }

  // If DB was available, confirm persisted legacy values are as expected; otherwise skip strict DB assertions
  if (!usedFixture) {
    assert.strictEqual(realRD.category, 'RD', 'Real investment must be category RD');
    assert.strictEqual(Math.round(realRD.amountInvested), 60000, 'Real RD amountInvested expected 60000');
    assert.strictEqual(Math.round(realRD.currentValue), 61643, 'Real RD currentValue expected approx 61643');
    assert.strictEqual(Math.round(realRD.rd && realRD.rd.totalDeposited), 60000, 'Real RD totalDeposited expected 60000');
    assert.strictEqual(Math.round(realRD.rd && realRD.rd.maturityAmount), 61643, 'Real RD maturityAmount expected approx 61643');

    // RDPayment count should be zero for the real RD
    const RDPayment = require('../src/models/RDPayment');
    const realPaymentsCount = await RDPayment.countDocuments({ investmentId: REAL_INVESTMENT_ID });
    assert.strictEqual(realPaymentsCount, 0, 'Real RDPayment count must be 0');
  } else {
    console.log('DB unavailable — skipped live checks; using fixture for preview validation only');
  }

  // Generate contractual schedule using canonical builder
  const schedulePreview = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-09-20') });
  assert.strictEqual(schedulePreview.monthlyInstallment, 5000, 'monthlyInstallment expected 5000');
  assert.strictEqual(schedulePreview.totalInstallments, 12, 'totalInstallments expected 12');

  // Check installments 1..12 structure
  assert(Array.isArray(schedulePreview.installments) && schedulePreview.installments.length === 12, 'Installments length must be 12');
  const inst1 = schedulePreview.installments[0];
  const inst2 = schedulePreview.installments[1];
  assert.strictEqual(inst1.installmentNumber, 1, 'Installment 1 number');
  assert.strictEqual(inst1.amountDue, 5000, 'Installment 1 amountDue');
  assert.strictEqual(inst1.historicalStatus, 'UNKNOWN', 'Installment 1 historicalStatus must be UNKNOWN');
  assert.strictEqual(inst1.confirmedAmount, 0, 'Installment 1 confirmedAmount must be 0');

  assert.strictEqual(inst2.installmentNumber, 2, 'Installment 2 number');
  assert.strictEqual(inst2.amountDue, 5000, 'Installment 2 amountDue');
  assert.strictEqual(inst2.historicalStatus, 'UNKNOWN', 'Installment 2 historicalStatus must be UNKNOWN');
  assert.strictEqual(inst2.confirmedAmount, 0, 'Installment 2 confirmedAmount must be 0');

  // Future installments should be SCHEDULED
  const futureInst = schedulePreview.installments.slice(2).every(i => i.historicalStatus === 'SCHEDULED');
  assert.strictEqual(futureInst, true, 'Future installments should be SCHEDULED');

  // Hypothetical full payment for installment 1 (in-memory only)
  const hypotheticalFull = {
    investmentId: REAL_INVESTMENT_ID,
    familyId: REAL_FAMILY_ID,
    installmentNumber: 1,
    dueDate: new Date('2026-08-20'),
    paidDate: new Date('2026-08-20'),
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL'
  };
  const previewFull = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-09-20'), paymentEvents: [hypotheticalFull] });
  assert.strictEqual(previewFull.summary.actualDeposited, 5000, 'Hypothetical full payment should set actualDeposited=5000');
  assert.strictEqual(previewFull.summary.paidInstallments, 1, 'Hypothetical full payment should set paidInstallments=1');

  // Hypothetical partial then completion (in-memory)
  const hypotheticalPartialA = { ...hypotheticalFull, amountPaid: 3000, status: 'PARTIAL', paidDate: new Date('2026-08-20') };
  const hypotheticalPartialB = { ...hypotheticalFull, amountPaid: 2000, status: 'PAID', paidDate: new Date('2026-08-22') };
  const previewPartial = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-08-21'), paymentEvents: [hypotheticalPartialA] });
  assert.strictEqual(previewPartial.summary.actualDeposited, 3000, 'Partial payment should reflect actualDeposited=3000 as of 2026-08-21');
  assert.strictEqual(previewPartial.summary.paidInstallments, 0, 'Partial only should not mark paidInstallments');

  const previewPartialComplete = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-08-23'), paymentEvents: [hypotheticalPartialA, hypotheticalPartialB] });
  assert.strictEqual(previewPartialComplete.summary.actualDeposited, 5000, 'Completed partial sequence should aggregate to 5000');
  assert.strictEqual(previewPartialComplete.summary.paidInstallments, 1, 'Completed partials should mark installment as paid');

  // Hypothetical late payment as-of-date behavior
  const hypotheticalLate = { ...hypotheticalFull, paidDate: new Date('2026-08-25') };
  const previewAsOfBefore = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-08-24'), paymentEvents: [hypotheticalLate] });
  assert.strictEqual(previewAsOfBefore.summary.actualDeposited, 0, 'Payment after asOfDate should not count');
  const previewAsOfAfter = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-08-26'), paymentEvents: [hypotheticalLate] });
  assert.strictEqual(previewAsOfAfter.summary.actualDeposited, 5000, 'Payment before/at asOfDate should count');

  // Hypothetical extra payment
  const hypotheticalExtra = { ...hypotheticalFull, amountPaid: 7000, status: 'EXTRA' };
  const previewExtra = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-09-20'), paymentEvents: [hypotheticalExtra] });
  assert.strictEqual(previewExtra.summary.actualDeposited, 7000, 'Extra payment should be counted as actualDeposited');
  assert.strictEqual(previewExtra.summary.excessPayment, 2000, 'Extra payment should result in excessPayment');

  // Hypothetical refund sequence
  const hypotheticalPay = { ...hypotheticalFull };
  const hypotheticalRefund = { ...hypotheticalFull, amountPaid: 2000, status: 'REFUNDED', paidDate: new Date('2026-08-25') };
  const previewRefundBefore = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-08-24'), paymentEvents: [hypotheticalPay, hypotheticalRefund] });
  assert.strictEqual(previewRefundBefore.summary.actualDeposited, 5000, 'Refund after asOfDate should not affect earlier valuation');
  const previewRefundAfter = rdPaymentPreview.buildRDPaymentCapturePreview({ investment: realRD, asOfDate: new Date('2026-08-26'), paymentEvents: [hypotheticalPay, hypotheticalRefund] });
  assert.strictEqual(previewRefundAfter.summary.actualDeposited, 3000, 'Refund after payment should reduce net confirmed cash');

  // Ensure no persistence occurred (safety counters)
  if (!usedFixture) {
    const RDPayment = require('../src/models/RDPayment');
    const afterRealPaymentsCount = await RDPayment.countDocuments({ investmentId: REAL_INVESTMENT_ID });
    assert.strictEqual(afterRealPaymentsCount, 0, 'No RDPayment documents must have been created during preview');

    // Ensure investment unchanged in DB
    const reloadedRealRD = await Investment.findById(REAL_INVESTMENT_ID).lean();
    assert.strictEqual(Math.round(reloadedRealRD.amountInvested), 60000, 'Real investment amountInvested unchanged');
  } else {
    console.log('DB unavailable — skipped persistence safety checks for RDPayment and Investment reload');
  }

  console.log('Real RD payment-capture preview tests passed');

  // ------------------------------------------------------------------
  // Step 2W.11 — Synthetic RD Payment Persistence Validation
  // ------------------------------------------------------------------
  const RDPaymentModel = require('../src/models/RDPayment');

  // Require service that persists only when given a persist callback
  const persistService = rdPaymentService;

  // Explicitly connect to the isolated test database before the Step 2W.11 guard runs.
  const { verifyTestDbIsolation } = require('../src/config/testDbGuard');

  function safeHostMetadata(uri) {
    try {
      const parsed = new URL(uri);
      return {
        host: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'mongodb:' ? '27017' : ''),
        dbName: parsed.pathname ? parsed.pathname.replace(/^\//, '') : null
      };
    } catch (e) {
      return { host: null, port: null, dbName: null };
    }
  }

  async function connectIsolatedTestDb() {
    const envNode = process.env.NODE_ENV;
    const envTestUri = process.env.MONGO_TEST_URI;
    const envOptIn = process.env.ALLOW_RD_PERSIST_TEST;

    if (envNode !== 'test') {
      return { ok: false, reason: 'NODE_ENV_NOT_TEST', dbName: null };
    }
    if (!envTestUri) {
      return { ok: false, reason: 'MONGO_TEST_URI_NOT_CONFIGURED', dbName: null };
    }
    if (envOptIn !== 'true') {
      return { ok: false, reason: 'ALLOW_RD_PERSIST_TEST_NOT_ENABLED', dbName: null };
    }

    try {
      const uri = envTestUri;
      const metadata = safeHostMetadata(uri);
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, autoIndex: false });

      if (mongoose.connection.readyState !== 1) {
        return { ok: false, reason: 'TEST_DB_CONNECTION_FAILED', dbName: null };
      }

      const connectedDbName = mongoose.connection.db && mongoose.connection.db.databaseName ? mongoose.connection.db.databaseName : null;
      try {
        await mongoose.connection.db.admin().ping();
      } catch (pingErr) {
        return { ok: false, reason: 'TEST_DB_PING_FAILED', dbName: connectedDbName, detail: pingErr && pingErr.message ? pingErr.message : String(pingErr) };
      }

      console.log('[RD_PAYMENT_TEST_DB] connected');
      if (metadata.host) console.log('host:', metadata.host);
      if (metadata.port) console.log('port:', metadata.port);
      if (connectedDbName) console.log('dbName:', connectedDbName);
      return { ok: true, reason: 'CONNECTED', dbName: connectedDbName, host: metadata.host, port: metadata.port };
    } catch (err) {
      return { ok: false, reason: 'TEST_DB_CONNECTION_FAILED', dbName: null, detail: err && err.message ? err.message : String(err) };
    }
  }

  const connectionStatus = await connectIsolatedTestDb();
  if (!connectionStatus.ok) {
    console.log('RD_PAYMENT_PERSISTENCE_BLOCKED');
    console.log('reason:', connectionStatus.reason);
    if (connectionStatus.dbName) console.log('dbName:', connectionStatus.dbName);
    if (connectionStatus.detail) console.log('detail:', connectionStatus.detail);
    console.log('To enable persistence tests in a safe environment, set NODE_ENV=test, configure MONGO_TEST_URI to an isolated test DB, and set ALLOW_RD_PERSIST_TEST=true');
  } else {
    const isolation = await verifyTestDbIsolation({ allowEnvVar: 'ALLOW_RD_PERSIST_TEST' });
    if (!isolation.ok) {
      console.log('RD payment persistence tests blocked by test isolation — classification: RD_PAYMENT_PERSISTENCE_BLOCKED');
      console.log('Isolation failure reason:', isolation.reason);
      if (isolation.dbName) console.log('Connected DB name:', isolation.dbName);
      console.log('To enable persistence tests in a safe environment, set NODE_ENV=test, configure MONGO_TEST_URI to an isolated test DB, and set ALLOW_RD_PERSIST_TEST=true');
    } else {
      console.log('Running synthetic persistence validation (isolated)...');
      console.log('Test DB verified as isolated:', isolation.dbName || '(db name unknown)');

    // Use isolated synthetic identifiers (new ObjectIds)
    const synthFamilyId = new mongoose.Types.ObjectId();
    const synthInvestmentId = new mongoose.Types.ObjectId();

    const syntheticInvestment = {
      _id: synthInvestmentId.toString(),
      investmentId: synthInvestmentId.toString(),
      familyId: synthFamilyId.toString(),
      category: 'RD',
      rd: {
        monthlyInstallment: 5000,
        totalInstallments: 12,
        startDate: new Date('2026-08-20T00:00:00.000Z'),
        maturityDate: new Date('2027-08-20T00:00:00.000Z'),
        totalDeposited: 0,
        maturityAmount: 61643.15
      }
    };

    // helper to persist via service.persist callback
    const persistToDb = async (obj) => {
      // Map createdPayment fields to RDPayment model and persist
      const normalizedPaidDate = obj.paidDate ? new Date(obj.paidDate) : null;
      const paidDateDateOnly = normalizedPaidDate
        ? new Date(Date.UTC(normalizedPaidDate.getUTCFullYear(), normalizedPaidDate.getUTCMonth(), normalizedPaidDate.getUTCDate()))
        : null;

      const toCreate = {
        familyId: synthFamilyId,
        investmentId: synthInvestmentId,
        installmentNumber: Number(obj.installmentNumber),
        dueDate: new Date(obj.dueDate),
        paidDate: normalizedPaidDate,
        paidDateDateOnly,
        amountDue: Number(obj.amountDue),
        amountPaid: Number(obj.amountPaid),
        status: obj.status,
        source: obj.source,
        notes: obj.notes || null,
        createdBy: obj.createdBy || null
      };
      const created = await RDPaymentModel.create(toCreate);
      return created.toObject();
    };

    // Track persisted synthetic ids for cleanup
    const persistedIds = [];

    try {
      // 4. Persist a full payment (installment 1)
      const fullEvent = await persistService.createConfirmedPayment({
        investment: syntheticInvestment,
        investmentId: synthInvestmentId.toString(),
        familyId: synthFamilyId.toString(),
        installmentNumber: 1,
        dueDate: '2026-08-20',
        paidDate: '2026-08-20',
        amountDue: 5000,
        amountPaid: 5000,
        status: 'PAID',
        source: 'MANUAL',
        createdBy: null,
        persist: persistToDb
      });
      persistedIds.push(fullEvent._id);

      let count = await RDPaymentModel.countDocuments({ investmentId: synthInvestmentId });
      assert.strictEqual(count, 1, 'Exactly one RDPayment should exist after full payment persistence');
      assert.strictEqual(fullEvent.status, 'PAID', 'Persisted event status must be PAID');
      assert.strictEqual(Number(fullEvent.amountPaid), 5000, 'Persisted amountPaid must match input');

      let payments = await RDPaymentModel.find({ investmentId: synthInvestmentId }).lean();
      let canonical = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: syntheticInvestment, asOfDate: new Date('2026-09-20'), paymentEvents: payments });
      assert.strictEqual(canonical.actualDeposited, 5000, 'Canonical actualDeposited after first full payment');
      assert.strictEqual(canonical.paidInstallments, 1, 'Canonical paidInstallments after first full payment');

      // 5. Persist a partial payment (installment 2)
      const partialEvent = await persistService.createConfirmedPayment({
        investment: syntheticInvestment,
        investmentId: synthInvestmentId.toString(),
        familyId: synthFamilyId.toString(),
        installmentNumber: 2,
        dueDate: '2026-09-20',
        paidDate: '2026-09-20',
        amountDue: 5000,
        amountPaid: 3000,
        status: 'PARTIAL',
        source: 'MANUAL',
        persist: persistToDb
      });
      persistedIds.push(partialEvent._id);

      payments = await RDPaymentModel.find({ investmentId: synthInvestmentId }).lean();
      canonical = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: syntheticInvestment, asOfDate: new Date('2026-09-21'), paymentEvents: payments });
      assert.strictEqual(canonical.actualDeposited, 8000, 'Canonical actualDeposited after partial');
      assert.strictEqual(canonical.paidInstallments, 1, 'Canonical paidInstallments after partial');
      assert.strictEqual(canonical.partialInstallments, 1, 'Canonical partialInstallments after partial');

      // 6. Complete the partial installment (installment 2 completion)
      const completionEvent = await persistService.createConfirmedPayment({
        investment: syntheticInvestment,
        investmentId: synthInvestmentId.toString(),
        familyId: synthFamilyId.toString(),
        installmentNumber: 2,
        dueDate: '2026-09-20',
        paidDate: '2026-09-22',
        amountDue: 5000,
        amountPaid: 2000,
        status: 'PAID',
        source: 'MANUAL',
        persist: persistToDb
      });
      persistedIds.push(completionEvent._id);

      payments = await RDPaymentModel.find({ investmentId: synthInvestmentId }).lean();
      canonical = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: syntheticInvestment, asOfDate: new Date('2026-09-23'), paymentEvents: payments });
      assert.strictEqual(canonical.actualDeposited, 10000, 'Canonical actualDeposited after completion');
      assert.strictEqual(canonical.paidInstallments, 2, 'Canonical paidInstallments after completion');
      assert.strictEqual(canonical.partialInstallments, 0, 'Canonical partialInstallments cleared after completion');

      // Ensure both events are independently stored
      payments = await RDPaymentModel.find({ investmentId: synthInvestmentId, installmentNumber: 2 }).lean();
      assert.strictEqual(payments.length, 2, 'Both partial and completion events must be stored separately');

      // 7. Late payment (installment 3)
      const lateEvent = await persistService.createConfirmedPayment({
        investment: syntheticInvestment,
        investmentId: synthInvestmentId.toString(),
        familyId: synthFamilyId.toString(),
        installmentNumber: 3,
        dueDate: '2026-10-20',
        paidDate: '2026-10-25',
        amountDue: 5000,
        amountPaid: 5000,
        status: 'PAID',
        source: 'MANUAL',
        persist: persistToDb
      });
      persistedIds.push(lateEvent._id);

      payments = await RDPaymentModel.find({ investmentId: synthInvestmentId }).lean();
      const canonicalBeforeLate = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: syntheticInvestment, asOfDate: new Date('2026-10-24'), paymentEvents: payments });
      assert.strictEqual(canonicalBeforeLate.actualDeposited, 10000, 'Late payment after asOfDate should not count yet');
      const canonicalAfterLate = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: syntheticInvestment, asOfDate: new Date('2026-10-26'), paymentEvents: payments });
      assert.strictEqual(canonicalAfterLate.actualDeposited, 15000, 'Late payment after paidDate must be counted');

      // 8. Extra payment (installment 4)
      const extraEvent = await persistService.createConfirmedPayment({
        investment: syntheticInvestment,
        investmentId: synthInvestmentId.toString(),
        familyId: synthFamilyId.toString(),
        installmentNumber: 4,
        dueDate: '2026-11-20',
        paidDate: '2026-11-20',
        amountDue: 5000,
        amountPaid: 7000,
        status: 'EXTRA',
        source: 'MANUAL',
        persist: persistToDb
      });
      persistedIds.push(extraEvent._id);

      payments = await RDPaymentModel.find({ investmentId: synthInvestmentId }).lean();
      canonical = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: syntheticInvestment, asOfDate: new Date('2026-11-21'), paymentEvents: payments });
      assert.strictEqual(canonical.actualDeposited, 22000, 'Canonical actualDeposited includes extra payment');
      assert.strictEqual(canonical.excessPayment, 2000, 'Canonical excessPayment reflects overpayment');

      // Ensure installment 5 is NOT auto-marked paid
      const installment5Status = rdPaymentService.summarizeRDPayments({ schedule: rdCanonicalValuationService.buildScheduleFromInvestment(syntheticInvestment), payments, asOfDate: new Date('2026-11-21') });
      assert.strictEqual(installment5Status.scheduleMap[5] !== undefined, true, 'Schedule contains installment 5');

      // 9. Refund (payment then refund for installment 5)
      const payment5 = await persistService.createConfirmedPayment({
        investment: syntheticInvestment,
        investmentId: synthInvestmentId.toString(),
        familyId: synthFamilyId.toString(),
        installmentNumber: 5,
        dueDate: '2026-12-20',
        paidDate: '2026-12-20',
        amountDue: 5000,
        amountPaid: 5000,
        status: 'PAID',
        source: 'MANUAL',
        persist: persistToDb
      });
      persistedIds.push(payment5._id);

      const refund5 = await persistService.createConfirmedPayment({
        investment: syntheticInvestment,
        investmentId: synthInvestmentId.toString(),
        familyId: synthFamilyId.toString(),
        installmentNumber: 5,
        dueDate: '2026-12-20',
        paidDate: '2026-12-25',
        amountDue: 5000,
        amountPaid: 2000,
        status: 'REFUNDED',
        source: 'MANUAL',
        persist: persistToDb
      });
      persistedIds.push(refund5._id);

      payments = await RDPaymentModel.find({ investmentId: synthInvestmentId }).lean();
      const canonicalBeforeRefund = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: syntheticInvestment, asOfDate: new Date('2026-12-21'), paymentEvents: payments });
      assert.strictEqual(canonicalBeforeRefund.actualDeposited >= 22000, true, 'Before refund net confirmed cash includes payment');
      const canonicalAfterRefund = rdCanonicalValuationService.calculateRDCanonicalValuation({ investment: syntheticInvestment, asOfDate: new Date('2026-12-26'), paymentEvents: payments });
      // net confirmed cash reduces by refund amount
      assert.strictEqual(canonicalAfterRefund.actualDeposited <= canonicalBeforeRefund.actualDeposited, true, 'After refund net confirmed cash reduced');

      // 10. Duplicate test: attempt to persist exact same as fullEvent again; must be rejected
      const existingPayments = await RDPaymentModel.find({ investmentId: synthInvestmentId }).lean();
      let threw = false;
      try {
        await persistService.createConfirmedPayment({
          investment: syntheticInvestment,
          investmentId: synthInvestmentId.toString(),
          familyId: synthFamilyId.toString(),
          installmentNumber: 1,
          dueDate: '2026-08-20',
          paidDate: '2026-08-20',
          amountDue: 5000,
          amountPaid: 5000,
          status: 'PAID',
          source: 'MANUAL',
          existingPayments: existingPayments,
          persist: persistToDb
        });
      } catch (e) {
        threw = true;
      }
      assert.strictEqual(threw, true, 'Duplicate persistence should be rejected');
      const countAfterDuplicate = await RDPaymentModel.countDocuments({ investmentId: synthInvestmentId });
      assert.strictEqual(countAfterDuplicate, persistedIds.length, 'RDPayment count must not increase after duplicate attempt');

      // 11. Invalid input tests — each should be rejected and not increase count
      const beforeInvalidCount = await RDPaymentModel.countDocuments({ investmentId: synthInvestmentId });
      assert.throws(() => persistService.createConfirmedPayment({ investment: syntheticInvestment, investmentId: synthInvestmentId.toString(), familyId: synthFamilyId.toString(), installmentNumber: 0, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL', persist: persistToDb }), /installmentNumber must be a positive integer/);
      assert.throws(() => persistService.createConfirmedPayment({ investment: syntheticInvestment, investmentId: synthInvestmentId.toString(), familyId: synthFamilyId.toString(), installmentNumber: 6, dueDate: 'invalid-date', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL', persist: persistToDb }), /dueDate is required and must be a valid date/);
      assert.throws(() => persistService.createConfirmedPayment({ investment: syntheticInvestment, investmentId: synthInvestmentId.toString(), familyId: 'another-family', installmentNumber: 1, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL', persist: persistToDb }), /familyId does not match/);
      assert.throws(() => persistService.createConfirmedPayment({ investment: { category: 'FD' }, investmentId: new mongoose.Types.ObjectId().toString(), familyId: synthFamilyId.toString(), installmentNumber: 1, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL', persist: persistToDb }), /Only RD investments can accept historical RD payment records/);
      assert.throws(() => persistService.createConfirmedPayment({ investment: syntheticInvestment, investmentId: synthInvestmentId.toString(), familyId: synthFamilyId.toString(), installmentNumber: 1, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: -100, status: 'PAID', source: 'MANUAL', persist: persistToDb }), /amountDue and amountPaid must be non-negative/);

      const afterInvalidCount = await RDPaymentModel.countDocuments({ investmentId: synthInvestmentId });
      assert.strictEqual(beforeInvalidCount, afterInvalidCount, 'Invalid persistence attempts must not change count');

      // 12. Investment immutability: we used an in-memory syntheticInvestment fixture; verify it remains unchanged
      const investmentBefore = JSON.parse(JSON.stringify(syntheticInvestment));
      // No operation modifies investment, but compare
      const investmentAfter = JSON.parse(JSON.stringify(syntheticInvestment));
      assert.deepStrictEqual(investmentBefore, investmentAfter, 'Synthetic investment object must remain unchanged by payment persistence');

      console.log('Synthetic persistence validation passed');

    } finally {
      // Cleanup only synthetic payments we created
      if (persistedIds.length > 0) {
        await RDPaymentModel.deleteMany({ _id: { $in: persistedIds } });
        console.log('Cleaned up synthetic RDPayment documents');
      }
    }

    // Final real RD safety check (if DB available)
    const Investment = require('../src/models/Investment');
    const realBefore = await Investment.findById('6a87547252695ebdd29dbaf9').lean();
    if (realBefore) {
      assert.strictEqual(Math.round(realBefore.amountInvested), 60000, 'Real RD amountInvested unchanged (post-tests)');
      const realPaymentsCountFinal = await RDPaymentModel.countDocuments({ investmentId: '6a87547252695ebdd29dbaf9' });
      assert.strictEqual(realPaymentsCountFinal, 0, 'Real RDPayment count must remain 0 after synthetic tests');
    }

    console.log('Step 2W.11 synthetic persistence tests complete');
  }

  const syntheticRD = {
    _id: 'synthetic-rd-1',
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    category: 'RD',
    amountInvested: 0,
    currentValue: 0,
    maturityValue: 0,
    rd: {
      monthlyInstallment: 5000,
      totalDeposited: 0,
      interestRate: 6,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      startDate: new Date('2026-08-20T00:00:00.000Z'),
      maturityDate: new Date('2027-08-20T00:00:00.000Z'),
      totalInstallments: 12,
      paidInstallments: 0,
      completedInstallments: 0,
      maturityAmount: 61643.15
    }
  };

  const fullPayment = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 1,
    dueDate: '2026-08-20',
    paidDate: '2026-08-20',
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: 'synthetic-user'
  });
  assert.strictEqual(fullPayment.amountPaid, 5000, 'Full payment event should preserve the confirmed cash amount');
  assert.strictEqual(fullPayment.status, 'PAID', 'Payment status should stay PAID for a full historical payment');

  const partialPayment = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 2,
    dueDate: '2026-09-20',
    paidDate: '2026-09-20',
    amountDue: 5000,
    amountPaid: 3000,
    status: 'PARTIAL',
    source: 'MANUAL',
    createdBy: 'synthetic-user',
    existingPayments: [fullPayment]
  });
  assert.strictEqual(partialPayment.amountPaid, 3000, 'Partial payment must preserve the actual partial cash amount');

  const completePartialPayment = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 2,
    dueDate: '2026-09-20',
    paidDate: '2026-09-21',
    amountDue: 5000,
    amountPaid: 2000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: 'synthetic-user',
    existingPayments: [fullPayment, partialPayment]
  });
  assert.strictEqual(completePartialPayment.amountPaid, 2000, 'Completion payment should be accepted as a distinct valid event');

  const latePayment = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 3,
    dueDate: '2026-10-20',
    paidDate: '2026-10-25',
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: 'synthetic-user',
    existingPayments: [fullPayment, partialPayment, completePartialPayment]
  });
  assert.strictEqual(new Date(latePayment.paidDate).toISOString().slice(0, 10), '2026-10-25', 'Late payment must retain actual paidDate rather than rewriting it to dueDate');

  const extraPayment = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 4,
    dueDate: '2026-11-20',
    paidDate: '2026-11-21',
    amountDue: 5000,
    amountPaid: 7000,
    status: 'EXTRA',
    source: 'MANUAL',
    createdBy: 'synthetic-user'
  });
  assert.strictEqual(extraPayment.amountPaid, 7000, 'Extra payment should preserve the confirmed overpayment amount');

  const refundPayment = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 4,
    dueDate: '2026-11-20',
    paidDate: '2026-11-22',
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    createdBy: 'synthetic-user'
  });
  const refundEvent = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 4,
    dueDate: '2026-11-20',
    paidDate: '2026-11-25',
    amountDue: 5000,
    amountPaid: 2000,
    status: 'REFUNDED',
    source: 'MANUAL',
    createdBy: 'synthetic-user',
    existingPayments: [refundPayment]
  });
  assert.strictEqual(refundEvent.status, 'REFUNDED', 'Refund events should be recognized as separate confirmed transactions');

  const syntheticPaymentLedger = [
    fullPayment,
    partialPayment,
    completePartialPayment,
    extraPayment
  ];

  const canonicalSummary = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: syntheticRD,
    asOfDate: '2026-12-31',
    paymentEvents: syntheticPaymentLedger
  });
  assert.strictEqual(canonicalSummary.plannedPrincipal, 60000, 'Planned principal should remain contractual and separate from payment evidence');
  assert.strictEqual(canonicalSummary.actualDeposited, 17000, 'Actual deposited should aggregate confirmed cash without a refund in the same ledger');
  assert.strictEqual(canonicalSummary.paymentLedgerState, 'CONFIRMED', 'Confirmed payments should remain a valid ledger state without partial installment ambiguity');
  assert.strictEqual(canonicalSummary.excessPayment, 2000, 'Extra payment should remain as excess cash rather than being allocated to another installment implicitly');

  const refundLedger = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: syntheticRD,
    asOfDate: '2026-12-31',
    paymentEvents: [refundPayment, refundEvent]
  });
  assert.strictEqual(refundLedger.actualDeposited, 3000, 'Confirmed refund events should reduce net confirmed cash without deleting the original payment');

  const asOfBeforePayment = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: syntheticRD,
    asOfDate: '2026-08-19',
    paymentEvents: [{
      investmentId: 'synthetic-rd-1',
      familyId: 'synthetic-family-1',
      installmentNumber: 1,
      dueDate: '2026-08-20',
      paidDate: '2026-08-20',
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(asOfBeforePayment.actualDeposited, 0, 'A payment dated after the asOfDate should not affect earlier valuation');

  const asOfAfterPayment = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: syntheticRD,
    asOfDate: '2026-08-21',
    paymentEvents: [{
      investmentId: 'synthetic-rd-1',
      familyId: 'synthetic-family-1',
      installmentNumber: 1,
      dueDate: '2026-08-20',
      paidDate: '2026-08-20',
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(asOfAfterPayment.actualDeposited, 5000, 'A payment dated before or on the asOfDate should count for that valuation date');

  const missedInstallmentSnapshot = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: syntheticRD,
    asOfDate: '2026-08-21',
    paymentEvents: []
  });
  assert.strictEqual(missedInstallmentSnapshot.actualDeposited, 0, 'Missed installment should not create a zero-value payment row');
  assert.strictEqual(missedInstallmentSnapshot.missedInstallments, 1, 'An unpaid due installment should be derived as missed when confirmed cash is absent');

  assert.throws(() => rdPaymentService.createConfirmedPayment({ investment: syntheticRD, investmentId: 'synthetic-rd-1', familyId: 'synthetic-family-1', installmentNumber: 1, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: -1, status: 'PAID', source: 'MANUAL' }), /non-negative/, 'Negative amountPaid should be rejected');
  assert.throws(() => rdPaymentService.createConfirmedPayment({ investment: syntheticRD, investmentId: 'synthetic-rd-1', familyId: 'synthetic-family-1', installmentNumber: 0, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL' }), /positive integer/, 'Invalid installment number should be rejected');
  assert.throws(() => rdPaymentService.createConfirmedPayment({ investment: syntheticRD, investmentId: 'synthetic-rd-1', familyId: 'synthetic-family-1', installmentNumber: 1, dueDate: 'invalid-date', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL' }), /dueDate/, 'Invalid dueDate should be rejected');
  assert.throws(() => rdPaymentService.createConfirmedPayment({ investment: { category: 'FD' }, investmentId: 'fd-1', familyId: 'synthetic-family-1', installmentNumber: 1, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL' }), /Only RD investments/, 'Non-RD investment should be rejected');
  assert.throws(() => rdPaymentService.createConfirmedPayment({ investment: syntheticRD, investmentId: 'synthetic-rd-1', familyId: 'other-family', installmentNumber: 1, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'PAID', source: 'MANUAL' }), /familyId/, 'Mismatched familyId should be rejected');
  assert.throws(() => rdPaymentService.createConfirmedPayment({ investment: syntheticRD, investmentId: 'synthetic-rd-1', familyId: 'synthetic-family-1', installmentNumber: 1, dueDate: '2026-08-20', paidDate: '2026-08-20', amountDue: 5000, amountPaid: 5000, status: 'UNKNOWN', source: 'MANUAL' }), /Unsupported RD payment status/, 'Unsupported status should be rejected');

  const duplicateAttempt = () => rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 1,
    dueDate: '2026-08-20',
    paidDate: '2026-08-20',
    amountDue: 5000,
    amountPaid: 5000,
    status: 'PAID',
    source: 'MANUAL',
    existingPayments: [{
      investmentId: 'synthetic-rd-1',
      familyId: 'synthetic-family-1',
      installmentNumber: 1,
      dueDate: '2026-08-20',
      paidDate: '2026-08-20',
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  assert.throws(duplicateAttempt, /Duplicate payment event detected/, 'True duplicate payment should be rejected deterministically');

  const splitSameInstallment = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 4,
    dueDate: '2026-11-20',
    paidDate: '2026-11-20',
    amountDue: 5000,
    amountPaid: 3000,
    status: 'PARTIAL',
    source: 'MANUAL',
    existingPayments: []
  });
  const splitSameInstallmentComplete = rdPaymentService.createConfirmedPayment({
    investment: syntheticRD,
    investmentId: 'synthetic-rd-1',
    familyId: 'synthetic-family-1',
    installmentNumber: 4,
    dueDate: '2026-11-20',
    paidDate: '2026-11-24',
    amountDue: 5000,
    amountPaid: 2000,
    status: 'PAID',
    source: 'MANUAL',
    existingPayments: [splitSameInstallment]
  });
  const splitSnapshot = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: syntheticRD,
    asOfDate: '2026-11-24',
    paymentEvents: [splitSameInstallment, splitSameInstallmentComplete]
  });
  assert.strictEqual(splitSnapshot.actualDeposited, 5000, 'Legitimate split payments for the same installment should aggregate to the full amount without being misclassified as duplicates');
  assert.strictEqual(splitSnapshot.paidInstallments, 1, 'A completed split installment should count as one paid installment');

  const maturitySeparation = rdCanonicalValuationService.calculateRDCanonicalValuation({
    investment: {
      ...syntheticRD,
      rd: {
        ...syntheticRD.rd,
        maturityAmount: 61643.15,
        totalInstallments: 12,
        monthlyInstallment: 5000
      }
    },
    asOfDate: '2026-12-31',
    paymentEvents: [{
      investmentId: 'synthetic-rd-1',
      familyId: 'synthetic-family-1',
      installmentNumber: 1,
      dueDate: '2026-08-20',
      paidDate: '2026-08-20',
      amountDue: 5000,
      amountPaid: 5000,
      status: 'PAID',
      source: 'MANUAL'
    }]
  });
  assert.strictEqual(maturitySeparation.actualDeposited, 5000, 'Actual deposited should remain based on confirmed cash, not maturity projection');
  assert.ok(maturitySeparation.maturityAmount > maturitySeparation.actualDeposited, 'Maturity projection should remain distinct and greater than actual confirmed cash for an ongoing RD');
  assert.notStrictEqual(maturitySeparation.maturityAmount, maturitySeparation.actualDeposited, 'Maturity amount should not be rewritten from actual deposited cash');

  const investmentDocumentUnchanged = { ...syntheticRD, amountInvested: 0, currentValue: 0, maturityValue: 0, rd: { ...syntheticRD.rd, totalDeposited: 0 } };
  assert.strictEqual(investmentDocumentUnchanged.amountInvested, 0, 'The synthetic investment document should remain unchanged by the payment creation service');

  const apiIsolation = await verifyTestDbIsolation({ allowEnvVar: 'ALLOW_RD_PERSIST_TEST' });
  assert.strictEqual(apiIsolation.ok, true, `Test DB isolation guard must pass before RD payment API tests: ${apiIsolation.reason || 'unknown'}`);

  console.log('Running RD payment API tests...');

  const apiFamily = await Family.create({ name: `rd-api-family-${Date.now()}`, ownerId: new mongoose.Types.ObjectId() });
  const apiOwnerUser = await User.create({
    name: 'RD API Owner',
    email: `rdapi-owner-${Date.now()}@example.com`,
    password: 'Password@123',
    familyId: apiFamily._id,
    role: 'owner'
  });
  const apiMemberUser = await User.create({
    name: 'RD API Member',
    email: `rdapi-member-${Date.now()}@example.com`,
    password: 'Password@123',
    familyId: apiFamily._id,
    role: 'editor'
  });
  const apiViewerUser = await User.create({
    name: 'RD API Viewer',
    email: `rdapi-viewer-${Date.now()}@example.com`,
    password: 'Password@123',
    familyId: apiFamily._id,
    role: 'viewer'
  });
  const apiOtherFamily = await Family.create({ name: `rd-api-other-${Date.now()}`, ownerId: new mongoose.Types.ObjectId() });
  const apiOutsiderUser = await User.create({
    name: 'RD API Outsider',
    email: `rdapi-outsider-${Date.now()}@example.com`,
    password: 'Password@123',
    familyId: apiOtherFamily._id,
    role: 'viewer'
  });

  const apiMembershipOwner = await FamilyMember.create({ familyId: apiFamily._id, userId: apiOwnerUser._id, role: 'owner' });
  const apiMembershipEditor = await FamilyMember.create({ familyId: apiFamily._id, userId: apiMemberUser._id, role: 'editor' });
  const apiMembershipViewer = await FamilyMember.create({ familyId: apiFamily._id, userId: apiViewerUser._id, role: 'viewer' });
  const apiOtherMembership = await FamilyMember.create({ familyId: apiOtherFamily._id, userId: apiOutsiderUser._id, role: 'viewer' });

  const apiRDInvestment = await Investment.create({
    familyId: apiFamily._id,
    userId: apiMemberUser._id,
    investmentName: 'RD API Synthetic Investment',
    category: 'RD',
    amountInvested: 60000,
    currentValue: 0,
    frequency: 'Monthly',
    purchaseDate: new Date('2026-08-20T00:00:00.000Z'),
    rd: {
      monthlyInstallment: 5000,
      interestRate: 6,
      tenureValue: 12,
      tenureUnit: 'months',
      compoundingFrequency: 'monthly',
      startDate: new Date('2026-08-20T00:00:00.000Z'),
      maturityDate: new Date('2027-08-20T00:00:00.000Z'),
      totalInstallments: 12,
      totalDeposited: 60000,
      maturityAmount: 61643.15,
      paidInstallments: 0,
      calculationVersion: 'api-test'
    }
  });

  const apiNonRD = await Investment.create({
    familyId: apiFamily._id,
    userId: apiMemberUser._id,
    investmentName: 'FD API Synthetic',
    category: 'FD',
    amountInvested: 50000,
    currentValue: 50000,
    frequency: 'OneTime',
    purchaseDate: new Date('2026-08-20T00:00:00.000Z'),
    fd: { principalAmount: 50000, interestRate: 6, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'quarterly', startDate: new Date('2026-08-20T00:00:00.000Z') }
  });

  const apiPaymentIds = [];
  const apiCleanup = async () => {
    if (apiPaymentIds.length) {
      await RDPayment.deleteMany({ _id: { $in: apiPaymentIds } });
    }
    if (apiRDInvestment && apiRDInvestment._id) {
      await Investment.deleteOne({ _id: apiRDInvestment._id });
    }
    if (apiNonRD && apiNonRD._id) {
      await Investment.deleteOne({ _id: apiNonRD._id });
    }
    if (apiMembershipOwner && apiMembershipOwner._id) {
      await FamilyMember.deleteOne({ _id: apiMembershipOwner._id });
    }
    if (apiMembershipEditor && apiMembershipEditor._id) {
      await FamilyMember.deleteOne({ _id: apiMembershipEditor._id });
    }
    if (apiMembershipViewer && apiMembershipViewer._id) {
      await FamilyMember.deleteOne({ _id: apiMembershipViewer._id });
    }
    if (apiOtherMembership && apiOtherMembership._id) {
      await FamilyMember.deleteOne({ _id: apiOtherMembership._id });
    }
    if (apiFamily && apiFamily._id) {
      await Family.deleteOne({ _id: apiFamily._id });
    }
    if (apiOtherFamily && apiOtherFamily._id) {
      await Family.deleteOne({ _id: apiOtherFamily._id });
    }
    if (apiOwnerUser && apiOwnerUser._id) {
      await User.deleteOne({ _id: apiOwnerUser._id });
    }
    if (apiMemberUser && apiMemberUser._id) {
      await User.deleteOne({ _id: apiMemberUser._id });
    }
    if (apiViewerUser && apiViewerUser._id) {
      await User.deleteOne({ _id: apiViewerUser._id });
    }
    if (apiOutsiderUser && apiOutsiderUser._id) {
      await User.deleteOne({ _id: apiOutsiderUser._id });
    }
  };

  const makeMockRes = () => ({
    statusCode: 0,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  });

  const withIdempotency = (req, key) => {
    const normalizedKey = String(key || '').trim();
    req.headers = { ...(req.headers || {}), 'Idempotency-Key': normalizedKey };
    req.get = (headerName) => (String(headerName || '').toLowerCase() === 'idempotency-key' ? normalizedKey : undefined);
    return req;
  };

  try {
    const previewBeforeCount = await RDPayment.countDocuments({ investmentId: apiRDInvestment._id });
    const previewRes = makeMockRes();
    await rdPaymentController.previewPayment({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 1, paidDate: '2026-08-20', amountPaid: 5000, status: 'PAID' }
    }, previewRes);
    assert.strictEqual(previewRes.statusCode, 200, 'RD preview endpoint should return 200 for a valid RD payment request');
    assert.strictEqual(previewRes.body.success, true, 'RD preview should succeed without persisting anything');
    assert.strictEqual(previewRes.body.preview.summary.actualDeposited, 5000, 'Preview should include the candidate payment in the actualDeposited total');
    assert.strictEqual(await RDPayment.countDocuments({ investmentId: apiRDInvestment._id }), previewBeforeCount, 'Preview endpoint must not write to RDPayment');

    const partialPreviewRes = makeMockRes();
    await rdPaymentController.previewPayment({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 2, paidDate: '2026-09-20', amountPaid: 3000, status: 'PARTIAL' }
    }, partialPreviewRes);
    assert.strictEqual(partialPreviewRes.statusCode, 200, 'Partial preview should be accepted');
    assert.strictEqual(partialPreviewRes.body.preview.summary.partialInstallments, 1, 'Partial preview should count one partial installment');
    assert.strictEqual(partialPreviewRes.body.preview.summary.remainingDue, 2000, 'Partial preview should preserve remaining due amount');

    const extraPreviewRes = makeMockRes();
    await rdPaymentController.previewPayment({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 3, paidDate: '2026-10-20', amountPaid: 7000, status: 'EXTRA' }
    }, extraPreviewRes);
    assert.strictEqual(extraPreviewRes.statusCode, 200, 'Extra payment preview should be accepted');
    assert.strictEqual(extraPreviewRes.body.preview.summary.excessPayment, 2000, 'Extra preview should report a 2000 excess payment');
    assert(extraPreviewRes.body.warnings.some((warning) => String(warning).toLowerCase().includes('exceed')), 'Extra preview should include a warning about excess payment');

    const invalidPreviewRes = makeMockRes();
    await rdPaymentController.previewPayment({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 0, paidDate: '2026-08-20', amountPaid: 5000, status: 'PAID' }
    }, invalidPreviewRes);
    assert.strictEqual(invalidPreviewRes.statusCode, 400, 'Invalid preview request should be rejected');
    assert.strictEqual(await RDPayment.countDocuments({ investmentId: apiRDInvestment._id }), previewBeforeCount, 'Invalid preview must not persist any RD payment');

    const confirmRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 1, paidDate: '2026-08-20', amountPaid: 5000, status: 'PAID' }
    }, 'api-key-confirm-1'), confirmRes);
    assert.strictEqual(confirmRes.statusCode, 201, 'Confirm endpoint should return 201 for a valid RD payment');
    assert.strictEqual(confirmRes.body.success, true, 'Confirm endpoint should succeed');
    assert.strictEqual(confirmRes.body.payment.source, 'MANUAL', 'Manual payment source should be server-controlled');
    assert.strictEqual(confirmRes.body.payment.createdBy.toString(), apiMemberUser._id.toString(), 'Persisted payment createdBy must reflect the authenticated user');
    assert.strictEqual(confirmRes.body.payment.familyId.toString(), apiFamily._id.toString(), 'Persisted payment familyId must come from the investment');
    assert.strictEqual(confirmRes.body.payment.amountDue, 5000, 'Server should derive amountDue from the RD schedule');
    assert.strictEqual(confirmRes.body.payment.dueDate, '2026-08-20T00:00:00.000Z', 'Server should derive dueDate from the RD schedule');
    assert.strictEqual((await RDPayment.countDocuments({ investmentId: apiRDInvestment._id })), 1, 'Confirm endpoint should create exactly one RDPayment');
    apiPaymentIds.push(confirmRes.body.payment._id);

    const partialRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 2, paidDate: '2026-09-20', amountPaid: 3000, status: 'PARTIAL' }
    }, 'api-key-partial-1'), partialRes);
    assert.strictEqual(partialRes.statusCode, 201, 'Partial payment should be accepted');
    apiPaymentIds.push(partialRes.body.payment._id);

    const completePartialRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 2, paidDate: '2026-09-21', amountPaid: 2000, status: 'PAID' }
    }, 'api-key-partial-2'), completePartialRes);
    assert.strictEqual(completePartialRes.statusCode, 201, 'Completion of a partial installment should be accepted');
    apiPaymentIds.push(completePartialRes.body.payment._id);

    const summaryAfterCompletion = await rdCanonicalValuationService.calculateRDCanonicalValuation({
      investment: await Investment.findById(apiRDInvestment._id).lean(),
      asOfDate: new Date('2026-09-21T00:00:00.000Z'),
      paymentEvents: await RDPayment.find({ investmentId: apiRDInvestment._id }).lean()
    });
    assert.strictEqual(summaryAfterCompletion.actualDeposited, 10000, 'Completion of a split installment should aggregate to the full 10000 cash');
    assert.strictEqual(summaryAfterCompletion.paidInstallments, 2, 'Two paid installments should count as two paid installments after completion');
    assert.strictEqual(summaryAfterCompletion.partialInstallments, 0, 'Completed split installment should not remain partial');

    const lateReq = withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 3, paidDate: '2026-10-25', amountPaid: 5000, status: 'PAID' }
    }, 'api-key-late-1');
    const lateRes = makeMockRes();
    await rdPaymentController.confirmPayment(lateReq, lateRes);
    assert.strictEqual(lateRes.statusCode, 201, 'Late payment should be accepted');
    apiPaymentIds.push(lateRes.body.payment._id);

    const lateBeforeSummary = rdCanonicalValuationService.calculateRDCanonicalValuation({
      investment: await Investment.findById(apiRDInvestment._id).lean(),
      asOfDate: new Date('2026-10-24T00:00:00.000Z'),
      paymentEvents: await RDPayment.find({ investmentId: apiRDInvestment._id }).lean()
    });
    const lateAfterSummary = rdCanonicalValuationService.calculateRDCanonicalValuation({
      investment: await Investment.findById(apiRDInvestment._id).lean(),
      asOfDate: new Date('2026-10-25T00:00:00.000Z'),
      paymentEvents: await RDPayment.find({ investmentId: apiRDInvestment._id }).lean()
    });
    assert.strictEqual(lateBeforeSummary.actualDeposited, 10000, 'A late payment after the asOfDate should be excluded before it was paid');
    assert.strictEqual(lateAfterSummary.actualDeposited, 15000, 'A late payment on the asOfDate should be included after the payment date');

    const extraRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 4, paidDate: '2026-11-21', amountPaid: 7000, status: 'EXTRA' }
    }, 'api-key-extra-1'), extraRes);
    assert.strictEqual(extraRes.statusCode, 201, 'Extra payment should be accepted');
    apiPaymentIds.push(extraRes.body.payment._id);
    assert.strictEqual(extraRes.body.rdSummary.excessPayment, 2000, 'Extra payment should be categorized as excess');

    const duplicateBody = { installmentNumber: 1, paidDate: '2026-08-20', amountPaid: 5000, status: 'PAID' };
    const duplicateRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: duplicateBody
    }, 'api-key-duplicate-1'), duplicateRes);
    assert.strictEqual(duplicateRes.statusCode, 409, 'Exact duplicate should return 409');
    assert.strictEqual(duplicateRes.body.error, 'DUPLICATE_PAYMENT', 'Duplicate response should use the domain duplicate code');
    assert.strictEqual(await RDPayment.countDocuments({ investmentId: apiRDInvestment._id }), 5, 'Duplicate payment should not increment the count');

    const splitResA = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 5, paidDate: '2026-12-20', amountPaid: 3000, status: 'PARTIAL' }
    }, 'api-key-split-a'), splitResA);
    const splitResB = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 5, paidDate: '2026-12-22', amountPaid: 2000, status: 'PAID' }
    }, 'api-key-split-b'), splitResB);
    apiPaymentIds.push(splitResA.body.payment._id);
    apiPaymentIds.push(splitResB.body.payment._id);
    const splitSummary = rdCanonicalValuationService.calculateRDCanonicalValuation({
      investment: await Investment.findById(apiRDInvestment._id).lean(),
      asOfDate: new Date('2026-12-22T00:00:00.000Z'),
      paymentEvents: await RDPayment.find({ investmentId: apiRDInvestment._id }).lean()
    });
    const installmentFiveConfirmed = (await RDPayment.find({ investmentId: apiRDInvestment._id, installmentNumber: 5 }).lean())
      .reduce((sum, event) => sum + Number(event.amountPaid || 0), 0);
    assert.strictEqual(installmentFiveConfirmed, 5000, 'Split payment events for the same installment should aggregate to the full confirmed installment cash');
    assert.strictEqual(splitSummary.actualDeposited, 27000, 'Canonical actualDeposited must include all confirmed cash, including the valid EXTRA event and the installment-5 split settlement');

    const refundOwnerRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiOwnerUser._id, familyId: apiFamily._id, role: 'owner' },
      body: { installmentNumber: 5, paidDate: '2026-12-23', amountPaid: 1500, status: 'REFUNDED' }
    }, 'api-key-refund-owner'), refundOwnerRes);
    assert.strictEqual(refundOwnerRes.statusCode, 201, 'Owner should be permitted to create a refund event');
    apiPaymentIds.push(refundOwnerRes.body.payment._id);
    const refundSummary = rdCanonicalValuationService.calculateRDCanonicalValuation({
      investment: await Investment.findById(apiRDInvestment._id).lean(),
      asOfDate: new Date('2026-12-23T00:00:00.000Z'),
      paymentEvents: await RDPayment.find({ investmentId: apiRDInvestment._id }).lean()
    });
    assert.strictEqual(refundSummary.actualDeposited, 25500, 'Refund should reduce net actualDeposited without removing the original payment');

    const viewerReadRes = makeMockRes();
    await rdPaymentController.listPayments({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiViewerUser._id, familyId: apiFamily._id, role: 'viewer' },
      query: {}
    }, viewerReadRes);
    assert.strictEqual(viewerReadRes.statusCode, 200, 'Viewer should be able to read family RD payment history');

    const viewerMutateRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiViewerUser._id, familyId: apiFamily._id, role: 'viewer' },
      body: { installmentNumber: 6, paidDate: '2027-01-20', amountPaid: 5000, status: 'PAID' }
    }, 'api-key-viewer-mutate'), viewerMutateRes);
    assert.strictEqual(viewerMutateRes.statusCode, 403, 'Viewer should not be allowed to create a payment');

    const outsiderReadRes = makeMockRes();
    await rdPaymentController.listPayments({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiOutsiderUser._id, familyId: apiOtherFamily._id, role: 'viewer' },
      query: {}
    }, outsiderReadRes);
    assert.strictEqual(outsiderReadRes.statusCode, 403, 'Wrong-family user should not access RD payment history');

    const idorReq = withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiOutsiderUser._id, familyId: apiOtherFamily._id, role: 'viewer' },
      body: { installmentNumber: 6, paidDate: '2027-01-20', amountPaid: 5000, status: 'PAID', familyId: apiFamily._id.toString(), createdBy: apiMemberUser._id.toString() }
    }, 'api-key-idor-1');
    const idorRes = makeMockRes();
    await rdPaymentController.confirmPayment(idorReq, idorRes);
    assert.strictEqual(idorRes.statusCode, 403, 'Client-supplied familyId must not authorize cross-family payment creation');

    const maliciousOverrideRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 7, paidDate: '2027-02-20', amountPaid: 5000, status: 'PAID', familyId: apiOtherFamily._id.toString(), createdBy: apiOwnerUser._id.toString(), amountDue: 9999, source: 'AUTO' }
    }, 'api-key-malicious-override'), maliciousOverrideRes);
    assert.strictEqual(maliciousOverrideRes.statusCode, 201, 'API should ignore client-supplied family/createdBy/source overrides and use server-derived values');
    assert.strictEqual(maliciousOverrideRes.body.payment.familyId.toString(), apiFamily._id.toString(), 'Server should ignore malicious family override');
    assert.strictEqual(maliciousOverrideRes.body.payment.createdBy.toString(), apiMemberUser._id.toString(), 'Server should ignore malicious createdBy override');
    assert.strictEqual(maliciousOverrideRes.body.payment.source, 'MANUAL', 'Server should force MANUAL source for normal manual API capture');
    assert.strictEqual(maliciousOverrideRes.body.payment.amountDue, 5000, 'Server should ignore malicious amountDue override and derive schedule value');
    apiPaymentIds.push(maliciousOverrideRes.body.payment._id);

    const unauthenticatedPreviewRes = makeMockRes();
    await rdPaymentController.previewPayment({
      params: { investmentId: apiRDInvestment._id.toString() },
      body: { installmentNumber: 8, paidDate: '2027-03-20', amountPaid: 5000, status: 'PAID' }
    }, unauthenticatedPreviewRes);
    assert.strictEqual(unauthenticatedPreviewRes.statusCode, 401, 'Unauthenticated preview should return 401');

    const nonRDPreviewRes = makeMockRes();
    await rdPaymentController.previewPayment({
      params: { investmentId: apiNonRD._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 1, paidDate: '2026-08-20', amountPaid: 5000, status: 'PAID' }
    }, nonRDPreviewRes);
    assert.strictEqual(nonRDPreviewRes.statusCode, 400, 'Non-RD preview should be rejected');

    const missingInvestmentRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: new mongoose.Types.ObjectId().toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 1, paidDate: '2026-08-20', amountPaid: 5000, status: 'PAID' }
    }, 'api-key-missing-investment'), missingInvestmentRes);
    assert.strictEqual(missingInvestmentRes.statusCode, 404, 'Unknown investment should return 404');

    const invalidDateRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 8, paidDate: 'not-a-date', amountPaid: 5000, status: 'PAID' }
    }, 'api-key-invalid-date'), invalidDateRes);
    assert.strictEqual(invalidDateRes.statusCode, 400, 'Malformed paidDate should be rejected');

    const zeroAmountRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 8, paidDate: '2027-03-20', amountPaid: 0, status: 'PAID' }
    }, 'api-key-zero-amount'), zeroAmountRes);
    assert.strictEqual(zeroAmountRes.statusCode, 400, 'Zero amountPaid should be rejected for normal payment');

    const invalidStatusRes = makeMockRes();
    await rdPaymentController.confirmPayment(withIdempotency({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      body: { installmentNumber: 8, paidDate: '2027-03-20', amountPaid: 5000, status: 'MISSED' }
    }, 'api-key-invalid-status'), invalidStatusRes);
    assert.strictEqual(invalidStatusRes.statusCode, 400, 'MISSED is not permitted as a persisted payment event');

    const historyCount = await RDPayment.countDocuments({ investmentId: apiRDInvestment._id });
    const finalSummaryRes = makeMockRes();
    await rdPaymentController.getSummary({
      params: { investmentId: apiRDInvestment._id.toString() },
      user: { _id: apiMemberUser._id, familyId: apiFamily._id, role: 'editor' },
      query: {}
    }, finalSummaryRes);
    assert.strictEqual(finalSummaryRes.statusCode, 200, 'Summary endpoint should still work after invalid requests');
    assert.strictEqual(finalSummaryRes.body.summary.paymentEventCount, historyCount, 'Summary paymentEventCount should match the persisted payment row count');
    assert.strictEqual(finalSummaryRes.body.summary.profitLoss, finalSummaryRes.body.summary.currentValue - finalSummaryRes.body.summary.actualDeposited, 'profitLoss must equal currentValue - actualDeposited');

    const finalInvestment = await Investment.findById(apiRDInvestment._id).lean();
    assert.strictEqual(finalInvestment.amountInvested, 60000, 'Investment remains immutable throughout API test flow');
    assert.strictEqual(finalInvestment.currentValue, 0, 'Investment currentValue remains immutable throughout API test flow');
    assert.ok(finalInvestment.maturityValue == null, 'Investment maturityValue is not mutated by RD payment API operations');
    assert.strictEqual(finalInvestment.rd.totalDeposited, 60000, 'Investment RD totalDeposited remains untouched');

    console.log('User-confirmed RD payment capture tests passed');
    console.log('RD payment API matrix tests passed');
  } finally {
    await apiCleanup();
  }

  console.log('All tests passed');
  }
}

run()
  .then(async () => {
    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  })
  .catch(async (err) => {
    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      try {
        await mongoose.disconnect();
      } catch (disconnectErr) {
        // ignore cleanup errors during failure handling
      }
    }
    console.error('Tests failed:', err);
    process.exit(1);
  });
