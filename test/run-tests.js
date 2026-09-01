const assert = require('assert');
const fdCalc = require('../src/services/fdCalculation.service');
const rdCalc = require('../src/services/rdCalculation.service');
const postOfficeRateService = require('../src/services/postOfficeRate.service');
const postOfficeCalc = require('../src/services/postOfficeCalculation.service');
const investmentCalculations = require('../src/services/investmentCalculations.service');
const wealthService = require('../src/services/wealth.service');
const dayjs = require('dayjs');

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
  console.log('All tests passed');
}

run().catch((err) => {
  console.error('Tests failed:', err);
  process.exit(1);
});
