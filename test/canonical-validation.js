(async()=>{
  const fin = require('../src/services/financialCalculation.service');
  const rdCalc = require('../src/services/rdCalculation.service');
  const goldSrv = require('../src/services/goldPrice.service');
  const fdCalc = require('../src/services/fdCalculation.service');
  const postOfficeCalc = require('../src/services/postOfficeCalculation.service');

  console.log('---RD tests via canonical---');
  const invA = { rd: { monthlyInstallment: 5000, interestRate: 6, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'monthly', startDate: '2026-01-01' }, completedInstallments: 1 };
  console.log(await fin.calculateRDValuation({ investment: invA, asOfDate: new Date('2026-01-01') }));

  const invB = JSON.parse(JSON.stringify(invA)); invB.completedInstallments = 6;
  console.log(await fin.calculateRDValuation({ investment: invB, asOfDate: new Date('2026-06-30') }));

  const invC = JSON.parse(JSON.stringify(invA)); invC.completedInstallments = 12;
  console.log(await fin.calculateRDValuation({ investment: invC, asOfDate: new Date('2026-12-31') }));

  console.log('---RD currentValue explanation---');
  console.log('RD currentValue is from rdCalculationService.calculatePortfolioSnapshot currentValue (accrued with interest)');

  console.log('---Gold tests---');
  const origGet = goldSrv.getGoldRate;
  goldSrv.getGoldRate = async () => ({ ratePerGram: 15000, currency: 'INR', timestamp: new Date().toISOString() });

  console.log(await fin.calculateGoldValuation({ investment: { amountInvested: 20000, gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 0.9 } }, asOfDate: new Date('2026-08-23T13:58:00.046Z') }));

  console.log(await fin.calculateGoldValuation({ investment: { amountInvested: 20000, gold: { purity: '24K', weightGrams: 1 } }, asOfDate: new Date('2026-08-23T13:58:00.046Z') }));

  console.log(await fin.calculateGoldValuation({ investment: { amountInvested: 20000, gold: {} }, asOfDate: new Date('2026-08-23T13:58:00.046Z') }));

  goldSrv.getGoldRate = async () => { throw new Error('api down') };
  console.log(await fin.calculateGoldValuation({ investment: { amountInvested: 20000, gold: { purity: '24K', weightGrams: 1, actualWeightGrams: 0.9 } }, asOfDate: new Date('2026-08-23T13:58:00.046Z') }));
  goldSrv.getGoldRate = origGet;

  console.log('---FD tests---');
  console.log('fdCalculationService.calculate signature example keys:', Object.keys(fdCalc.calculate({ principalAmount: 100000, interestRate: 7, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'monthly', startDate: new Date('2026-01-01') })));

  console.log('Canonical FD valuation when no currentValue provided:');
  console.log(await fin.calculateFDValuation({ investment: { fd: { principalAmount: 100000, interestRate: 7, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'monthly', startDate: '2026-01-01' } }, asOfDate: new Date('2026-08-23T13:58:00.046Z') }));

  console.log('Canonical FD valuation when investment.currentValue present:');
  console.log(await fin.calculateFDValuation({ investment: { fd: { principalAmount: 100000, interestRate: 7, tenureValue: 12, tenureUnit: 'months', compoundingFrequency: 'monthly', startDate: '2026-01-01' }, currentValue: 101000 }, asOfDate: new Date('2026-08-23T13:58:00.046Z') }));

  console.log('---PostOffice/PPF/Savings/TBill checks---');
  console.log('postOfficeCalc keys:', Object.keys(postOfficeCalc));
  console.log('investmentCalculations.calculatePPF exists:', typeof require('../src/services/investmentCalculations.service').calculatePPF === 'function');

  console.log('---Wealth aggregation test---');
  const investments = [
    { category: 'X', amountInvested: 22000, currentValue: 17000 },
    { category: 'Y', amountInvested: 10000, currentValue: 11038.13 },
    { category: 'Z', amountInvested: 5000, currentValue: 5000 },
    { category: 'W', amountInvested: 7000, currentValue: 7000.27 }
  ];

  const summary = await fin.calculateInvestmentSummary({ investments, asOfDate: new Date('2026-08-23T13:58:00.046Z') });
  console.log('investment summary', summary);

  const wealth = await fin.calculateWealthSummary({ investments, liquidBalance: 0, otherAssets: 0, totalLiabilities: 0, asOfDate: new Date('2026-08-23T13:58:00.046Z') });
  console.log('wealth', wealth);

  console.log('---Missing data behavior checks---');
  // gold api unavailable already tested above
  console.log(await fin.calculateGoldValuation({ investment: { amountInvested: 5000, gold: {} }, asOfDate: new Date('2026-08-23T13:58:00.046Z') }));

  console.log('---Gain/Loss checks---');
  console.log('gain/loss 10000->12000', (function(){ const gl = (12000-10000); const pct = gl/10000*100; return { gainLoss: gl, gainLossPercentage: pct }; })());
  console.log('gain/loss 20000->15000', (function(){ const gl = (15000-20000); const pct = gl/20000*100; return { gainLoss: gl, gainLossPercentage: pct }; })());

  console.log('---As-of-date propagation check for RD---');
  const sameAsOf = new Date('2026-08-23T13:58:00.046Z');
  const origSnapshot = rdCalc.calculatePortfolioSnapshot;
  rdCalc.calculatePortfolioSnapshot = function(params){ console.log('rdCalc.calculatePortfolioSnapshot received asOfDate', params.asOfDate); return origSnapshot.apply(this, arguments); };
  await fin.calculateInvestmentSummary({ investments:[{category:'RD', rd:{monthlyInstallment:5000, interestRate:6.5, tenureValue:12, tenureUnit:'months', compoundingFrequency:'monthly', startDate:'2026-01-01'}, completedInstallments:1}], asOfDate: sameAsOf });
  rdCalc.calculatePortfolioSnapshot = origSnapshot;

  console.log('---Precision / rounding check: sample decimal behavior---');
  const sample = await fin.calculateInvestmentSummary({ investments:[{category:'A', amountInvested: 12345.6789, currentValue: 23456.7891}], asOfDate: new Date('2026-08-23T13:58:00.046Z') });
  console.log(sample);

  console.log('Done');
})();
