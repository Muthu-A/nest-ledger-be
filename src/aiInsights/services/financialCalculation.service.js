class FinancialCalculationService {
  constructor(now = new Date()) {
    this.now = now;
  }

  buildAIContext({
    currentMonthIncome = [],
    previousMonthIncome = [],
    yearlyIncomeData = [],
    expenseData = [],
    previousMonthExpenseData = [],
    budgetData = [],
    goalData = [],
    investmentData = [],
    billData = [],
    family = null,
    familyId = null,
    userId = null,
    month = null,
    wealthData = null,
    liabilitiesData = [],
    previousMonth = null
  } = {}) {
    const monthlyIncome = this.sumAmounts(currentMonthIncome);
    const previousMonthlyIncome = this.sumAmounts(previousMonthIncome);
    const yearlyIncome = this.sumAmounts(yearlyIncomeData);
    const totalExpenses = this.sumAmounts(expenseData);
    const previousMonthExpenseTotal = this.sumAmounts(previousMonthExpenseData);
    const totalSavings = monthlyIncome - totalExpenses;
    const savingsRate = monthlyIncome > 0 ? (totalSavings / monthlyIncome) * 100 : 0;
    const expenseRatio = monthlyIncome > 0 ? (totalExpenses / monthlyIncome) * 100 : 0;

    const categoryWiseExpenses = this.groupByCategory(expenseData);
    const topCategories = this.getTopCategories(categoryWiseExpenses);
    const recurringExpenses = this.findRecurringExpenses(expenseData);
    const unnecessaryExpenses = this.findUnnecessaryExpenses(expenseData);
    const budgetAnalysis = this.calculateBudgetAnalysis(expenseData, budgetData, categoryWiseExpenses);
    const billAnalysis = this.calculateBillAnalysis(billData);
    const emergencyFundGoal = this.findEmergencyFundGoal(goalData);
    const emergencyFund = this.calculateEmergencyFund(totalExpenses, emergencyFundGoal);
    const goalAnalysis = this.calculateGoalAnalysis(goalData, monthlyIncome, totalExpenses, billAnalysis.totalUpcomingAmount, this.now);
    const investmentAnalysis = this.calculateInvestmentAnalysis(monthlyIncome, totalExpenses, billAnalysis.totalUpcomingAmount, goalAnalysis.totalRequiredContribution, investmentData, emergencyFund);
    const forecast = this.calculateForecast(monthlyIncome, totalExpenses, investmentAnalysis.availableInvestmentCapacity, goalAnalysis.totalRequiredContribution);
    const risks = this.calculateRiskAnalysis(monthlyIncome, totalExpenses, emergencyFund, billAnalysis, goalAnalysis, investmentAnalysis);
    const achievements = this.calculateAchievements(monthlyIncome, totalExpenses, emergencyFund, budgetAnalysis, goalAnalysis, investmentAnalysis);
    const financialHealth = this.calculateFinancialHealth(monthlyIncome, totalExpenses, budgetAnalysis, goalAnalysis, emergencyFund, investmentAnalysis, billAnalysis);

    const incomeBreakdown = this.buildCategoryBreakdown(currentMonthIncome, "source");
    const expenseBreakdown = this.buildCategoryBreakdown(expenseData, "category");
    const billBreakdown = { upcoming: [...billData].filter((bill) => String(bill.status || "").toLowerCase() === "upcoming"), overdue: [...billData].filter((bill) => String(bill.status || "").toLowerCase() === "overdue"), paid: [...billData].filter((bill) => String(bill.status || "").toLowerCase() === "paid"), recurring: [...billData].filter((bill) => Boolean(bill.isRecurring || bill.frequency)) };
    const currentMonthBillObligations = billData
      .filter((bill) => {
        if (!bill.dueDate) return false;
        const dueDate = new Date(bill.dueDate);
        return dueDate >= new Date(this.now.getFullYear(), this.now.getMonth(), 1) && dueDate < new Date(this.now.getFullYear(), this.now.getMonth() + 1, 1);
      })
      .reduce((sum, bill) => sum + Number(bill.amount || 0), 0);

    const normalizedGoalData = Array.isArray(goalData) ? goalData : [];
    const completedGoals = normalizedGoalData.filter((goal) => String(goal.status || "ACTIVE").toUpperCase() === "COMPLETED");
    const activeGoals = normalizedGoalData.filter((goal) => String(goal.status || "ACTIVE").toUpperCase() !== "COMPLETED" && String(goal.status || "ACTIVE").toUpperCase() !== "ARCHIVED");
    const atRiskGoals = goalAnalysis.goals.filter((goal) => ["At Risk", "Delayed"].includes(goal.goalStatus || goal.status));
    const emergencyGoal = emergencyFundGoal ? {
      id: emergencyFundGoal._id || emergencyFundGoal.id || null,
      name: emergencyFundGoal.goalName || "Emergency Fund",
      targetAmount: Number(emergencyFundGoal.targetAmount || 0),
      currentAmount: Number(emergencyFundGoal.currentAmount || 0),
      progress: emergencyFund.emergencyFundProgress,
      status: emergencyFund.emergencyFundStatus,
      targetDate: emergencyFundGoal.targetDate || null,
      requiredContribution: emergencyFund.emergencyFundRemaining,
      monthlyContribution: goalAnalysis.goals.find((goal) => goal.goalName === (emergencyFundGoal.goalName || "Emergency Fund"))?.requiredMonthlyContribution || null
    } : null;

    const liabilitiesSummary = this.buildLiabilitiesSummary(liabilitiesData || []);
    const investmentHoldings = this.buildInvestmentHoldings(investmentData || []);
    const wealthSummary = wealthData || {
      asOf: this.now.toISOString(),
      summary: {
        netWorth: 0,
        totalAssets: 0,
        totalInvestments: 0,
        liquidBalance: 0,
        otherAssets: 0,
        totalLiabilities: liabilitiesSummary.totalLiabilities,
        loansOutstanding: liabilitiesSummary.totalLiabilities,
        changeAmount: 0,
        changePercentage: 0
      },
      composition: [],
      netWorthGrowth: { historyAvailable: false, period: "12M", data: [] },
      memberContribution: [],
      holdingsByCategory: [],
      ownershipAvailable: false
    };

    const billExpenses = Array.isArray(expenseData) ? expenseData.filter((item) => item.source === "BILL" || item.billId || item.billPaymentId) : [];
    const nonBillExpenses = Array.isArray(expenseData) ? expenseData.filter((item) => !(item.source === "BILL" || item.billId || item.billPaymentId)) : [];
    const billExpensesTotal = this.sumAmounts(billExpenses);
    const nonBillExpensesTotal = this.sumAmounts(nonBillExpenses);
    const investmentTotalInvested = Array.isArray(investmentData)
      ? investmentData.reduce((sum, item) => sum + Number(item.amountInvested || item.investedAmount || item.principal || item.fd?.principalAmount || item.rd?.monthlyInstallment || 0), 0)
      : 0;
    const investmentCurrentValue = Array.isArray(investmentData)
      ? investmentData.reduce((sum, item) => sum + Number(item.currentValue || item.fd?.currentValue || item.rd?.currentValue || 0), 0)
      : 0;
    const investmentGainLoss = investmentCurrentValue - investmentTotalInvested;
    const investmentGainLossPercentage = investmentTotalInvested > 0 ? Number(((investmentGainLoss / investmentTotalInvested) * 100).toFixed(1)) : 0;
    const portfolioAllocation = wealthSummary?.composition || this.buildInvestmentAllocation(investmentData);
    const familyMembers = Array.isArray(family?.members) ? family.members : [];

    const aiContext = {
      currency: "INR",
      asOf: this.now.toISOString(),
      family: family ? { id: family._id || family.id || familyId || null, name: family.name || null, memberCount: familyMembers.length, members: familyMembers } : { id: familyId || null, name: null, memberCount: 0, members: [] },
      month: month ? new Date(month).toISOString() : this.now.toISOString(),
      financialOverview: {
        currency: "INR",
        asOf: this.now.toISOString(),
        currentMonth: month ? new Date(month).toISOString() : this.now.toISOString(),
        income: monthlyIncome,
        expenses: totalExpenses,
        billPayments: billExpensesTotal,
        nonBillExpenses: nonBillExpensesTotal,
        savings: Math.max(0, totalSavings),
        savingsRate
      },
      financialHealth,
      forecast,
      achievements,
      risks,
      budgets: {
        totalBudget: budgetAnalysis.totalBudget,
        totalSpent: budgetAnalysis.totalSpent,
        remaining: budgetAnalysis.totalRemaining,
        categories: budgetAnalysis.categories,
        overspentCategories: budgetAnalysis.overspentCategories,
        utilizationPercentage: budgetAnalysis.totalBudget > 0 ? Number(((budgetAnalysis.totalSpent / budgetAnalysis.totalBudget) * 100).toFixed(1)) : 0,
        status: budgetAnalysis.totalBudget > 0 ? (budgetAnalysis.totalSpent <= budgetAnalysis.totalBudget ? "within_budget" : "overspent") : "no_budget"
      },
      budget: {
        ...budgetAnalysis,
        monthlyBudget: budgetAnalysis.totalBudget,
        totalSpent: budgetAnalysis.totalSpent,
        remaining: budgetAnalysis.totalRemaining,
        categories: budgetAnalysis.categories,
        overspentCategories: budgetAnalysis.overspentCategories,
        nearLimitCategories: budgetAnalysis.categories.filter((item) => item.spentAmount > 0 && item.budgetAmount > 0 && (item.spentAmount / item.budgetAmount) * 100 >= 80),
        status: budgetAnalysis.totalBudget > 0 ? (budgetAnalysis.totalSpent <= budgetAnalysis.totalBudget ? "within_budget" : "overspent") : "no_budget",
        previousMonth: previousMonth || {
          totalBudget: 0,
          totalSpent: 0,
          remaining: 0,
          categories: []
        }
      },
      spending: {
        totalIncome: monthlyIncome,
        totalExpenses,
        savings: Math.max(0, totalSavings),
        savingsRate,
        expenseRatio,
        topCategories,
        recurringExpenses,
        unnecessaryExpenses,
        monthlyTrend: this.calculateMonthlyTrend(monthlyIncome, previousMonthlyIncome, totalExpenses, previousMonthExpenseTotal),
        categoryBreakdown: expenseBreakdown,
        largestSpendingCategories: this.getTopCategories(categoryWiseExpenses),
        billExpenses: billExpensesTotal,
        nonBillExpenses: nonBillExpensesTotal
      },
      income: {
        currentMonthTotal: monthlyIncome,
        previousMonthTotal: previousMonthlyIncome,
        transactions: Array.isArray(currentMonthIncome) ? currentMonthIncome.map((item) => this.sanitizeObject(item, ["amount", "source", "date", "notes"])) : [],
        categories: incomeBreakdown,
        recurring: this.findRecurringIncome(currentMonthIncome),
        trend: this.calculateTrend(monthlyIncome, previousMonthlyIncome),
        yearlyTotal: yearlyIncome
      },
      expenses: {
        currentMonthTotal: totalExpenses,
        previousMonthTotal: previousMonthExpenseTotal,
        transactions: Array.isArray(expenseData) ? expenseData.map((item) => this.sanitizeObject(item, ["category", "subCategory", "amount", "date", "notes", "source", "billId", "billPaymentId"])) : [],
        categories: expenseBreakdown,
        categoryBreakdown: expenseBreakdown,
        recurring: recurringExpenses,
        trend: this.calculateTrend(totalExpenses, previousMonthExpenseTotal),
        largestSpendingCategories: this.getTopCategories(categoryWiseExpenses),
        recentTransactions: [...expenseData].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0)).slice(0, 10).map((item) => this.sanitizeObject(item, ["category", "subCategory", "amount", "date", "notes", "source", "billId", "billPaymentId"])),
        billPaymentsIncluded: Array.isArray(expenseData) ? expenseData.some((item) => item.source === "BILL" || item.billId || item.billPaymentId) : false,
        billExpenses: billExpensesTotal,
        nonBillExpenses: nonBillExpensesTotal,
        billTransactions: billExpenses,
        nonBillTransactions: nonBillExpenses
      },
      bills: {
        ...billAnalysis,
        upcoming: billBreakdown.upcoming,
        overdue: billBreakdown.overdue,
        paid: billBreakdown.paid,
        recurring: billBreakdown.recurring,
        currentMonthObligations: currentMonthBillObligations,
        totalUpcomingAmount: billAnalysis.totalUpcomingAmount,
        totalOverdueAmount: billBreakdown.overdue.reduce((sum, bill) => sum + Number(bill.amount || 0), 0),
        totalPaidAmount: billBreakdown.paid.reduce((sum, bill) => sum + Number(bill.amount || 0), 0),
        dueThisMonth: currentMonthBillObligations,
        paidThisMonth: billBreakdown.paid.reduce((sum, bill) => sum + Number(bill.amount || 0), 0),
        nextBill: billBreakdown.upcoming[0] || billBreakdown.overdue[0] || null
      },
      cashFlow: {
        totalIncome: monthlyIncome,
        totalExpenses,
        billExpenses: billExpensesTotal,
        nonBillExpenses: nonBillExpensesTotal,
        savings: Math.max(0, totalSavings),
        savingsRate,
        investmentContributions: 0,
        goalContributions: 0
      },
      goals: {
        ...goalAnalysis,
        active: activeGoals,
        completed: completedGoals,
        atRisk: atRiskGoals,
        contributions: normalizedGoalData.map((goal) => ({
          goalId: goal._id || goal.id || null,
          goalName: goal.goalName || "Unnamed Goal",
          targetAmount: Number(goal.targetAmount || 0),
          currentAmount: Number(goal.currentAmount || 0),
          progress: goal.targetAmount ? (Number(goal.currentAmount || 0) / Number(goal.targetAmount || 0)) * 100 : 0,
          status: goal.status || "ACTIVE",
          targetDate: goal.targetDate || null,
          requiredContribution: Number(goal.targetAmount || 0) > 0 && Number(goal.currentAmount || 0) < Number(goal.targetAmount || 0) ? Math.max(0, Number(goal.targetAmount || 0) - Number(goal.currentAmount || 0)) : 0,
          actualContribution: Number(goal.currentAmount || 0)
        })),
        emergencyFund: emergencyGoal
      },
      emergencyFund: {
        ...emergencyFund,
        goalId: emergencyGoal?.id || null,
        goalName: emergencyGoal?.name || null,
        targetAmount: emergencyFund.emergencyFundTarget,
        currentAmount: emergencyFund.emergencyFundCurrent,
        progress: emergencyFund.emergencyFundProgress,
        requiredContribution: emergencyGoal?.requiredContribution || emergencyFund.emergencyFundRemaining,
        monthlyContribution: emergencyGoal?.monthlyContribution || null,
        status: emergencyFund.emergencyFundStatus
      },
      investments: {
        ...investmentAnalysis,
        summary: {
          totalInvested: investmentAnalysis.totalInvested,
          currentValue: investmentAnalysis.currentInvestmentValue,
          gainLoss: investmentAnalysis.profitLoss,
          gainLossPercentage: investmentAnalysis.investmentReturnPercent,
          totalHoldings: investmentHoldings.length
        },
        holdings: investmentHoldings,
        gold: this.findInvestmentDataByCategory(investmentData, "Gold"),
        fd: this.findInvestmentDataByCategory(investmentData, "FD"),
        rd: this.findInvestmentDataByCategory(investmentData, "RD"),
        postOffice: this.findInvestmentDataByCategory(investmentData, "postOffice"),
        ppf: this.findInvestmentDataByCategory(investmentData, "PPF"),
        tBills: this.findInvestmentDataByCategory(investmentData, "T_BILL"),
        allocation: portfolioAllocation,
        gainLoss: investmentAnalysis.profitLoss,
        gainLossPercentage: investmentAnalysis.investmentReturnPercent,
        maturityUpcoming: investmentHoldings.filter((item) => item.maturityDate && new Date(item.maturityDate) > this.now && (new Date(item.maturityDate) - this.now) / (1000 * 60 * 60 * 24) <= 90),
        recurringInvestments: investmentData.filter((item) => item.frequency && String(item.frequency).toLowerCase() !== "onetime")
      },
      investmentSummary: {
        totalInvested: investmentTotalInvested,
        totalCurrentValue: investmentCurrentValue,
        totalGainLoss: investmentGainLoss,
        totalGainLossPercentage: investmentGainLossPercentage,
        numberOfHoldings: investmentHoldings.length,
        profitableHoldings: investmentHoldings.filter((item) => Number(item.gainLoss || 0) > 0).length,
        lossMakingHoldings: investmentHoldings.filter((item) => Number(item.gainLoss || 0) < 0).length
      },
      portfolioAllocation: portfolioAllocation,
      wealth: wealthSummary,
      liabilities: liabilitiesSummary,
      previousMonth: previousMonth || {
        income: previousMonthlyIncome,
        expenses: previousMonthExpenseTotal,
        savings: Math.max(0, previousMonthlyIncome - previousMonthExpenseTotal),
        investments: wealthSummary?.summary?.totalInvestments || 0,
        netWorth: wealthSummary?.summary?.netWorth || 0,
        bills: billBreakdown.overdue.length + billBreakdown.upcoming.length,
        budget: budgetAnalysis.totalBudget
      },
      investmentAllocation: portfolioAllocation,
      financialHealthContext: {
        savingsRate,
        expenseToIncomeRatio: expenseRatio,
        emergencyFundStatus: emergencyFund.emergencyFundStatus,
        emergencyFundCoverage: emergencyFund.emergencyFundProgress,
        debtLiabilityAmount: liabilitiesSummary.totalLiabilities,
        investmentDiversification: portfolioAllocation.length,
        goalRiskCount: atRiskGoals.length,
        budgetOverspentCount: budgetAnalysis.overspentCategories.length,
        overdueBillCount: billBreakdown.overdue.length
      },
      trends: {
        income: this.calculateTrend(monthlyIncome, previousMonthlyIncome),
        expenses: this.calculateTrend(totalExpenses, previousMonthExpenseTotal),
        savings: this.calculateTrend(totalSavings, Math.max(0, previousMonthlyIncome - previousMonthExpenseTotal)),
        netWorth: wealthSummary?.summary?.changePercentage || 0,
        monthly: Array.isArray(wealthSummary?.netWorthGrowth?.data) ? wealthSummary.netWorthGrowth.data : []
      },
      monthlyForecast: {
        ...forecast,
        projectedIncome: forecast?.projectedIncome || monthlyIncome,
        projectedExpenses: forecast?.projectedExpenses || totalExpenses,
        projectedBillExpenses: billExpensesTotal,
        projectedSavings: forecast?.projectedSavings || Math.max(0, totalSavings),
        projectedInvestments: forecast?.projectedInvestments || 0,
        projectedGoalContributions: forecast?.projectedGoalContributions || 0,
        projectedRemainingCash: forecast?.projectedRemainingCash || Math.max(0, totalSavings)
      }
    };

    return aiContext;
  }

  sanitizeObject(item = {}, allowedFields = []) {
    if (!item || typeof item !== "object") return {};
    return Object.keys(item).reduce((acc, key) => {
      if (allowedFields.includes(key)) {
        acc[key] = item[key];
      }
      return acc;
    }, {});
  }

  buildCategoryBreakdown(items = [], field = "category") {
    const groups = {};
    items.forEach((item) => {
      const key = ((item && item[field]) || "Uncategorized").toString();
      groups[key] = (groups[key] || 0) + Number(item.amount || 0);
    });
    const total = Object.values(groups).reduce((sum, value) => sum + Number(value || 0), 0);
    return Object.entries(groups)
      .map(([label, amount]) => ({
        label,
        amount: Number(amount || 0),
        percentage: total > 0 ? Number(((Number(amount || 0) / total) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.amount - a.amount);
  }

  findRecurringIncome(items = []) {
    const grouped = {};
    items.forEach((item) => {
      const key = ((item && item.source) || "Other").toString();
      grouped[key] = (grouped[key] || 0) + Number(item.amount || 0);
    });
    return Object.entries(grouped)
      .map(([source, amount]) => ({ source, amount: Number(amount || 0) }))
      .sort((a, b) => b.amount - a.amount);
  }

  calculateTrend(currentValue, previousValue) {
    if (!previousValue || Number(previousValue) === 0) {
      return currentValue > 0 ? 100 : 0;
    }
    return Number((((Number(currentValue) - Number(previousValue)) / Number(previousValue)) * 100).toFixed(1));
  }

  buildLiabilitiesSummary(liabilitiesData = []) {
    const loans = Array.isArray(liabilitiesData) ? liabilitiesData : [];
    const totalLiabilities = loans.reduce((sum, loan) => sum + Math.max(0, Number(loan.amount || 0) - Number(loan.amountSettled || 0)), 0);
    return {
      totalLiabilities,
      outstandingLoans: loans.filter((loan) => Math.max(0, Number(loan.amount || 0) - Number(loan.amountSettled || 0)) > 0),
      loans: loans.map((loan) => ({
        id: loan._id || loan.id || null,
        personName: loan.personName || null,
        type: loan.type || null,
        amount: Number(loan.amount || 0),
        amountSettled: Number(loan.amountSettled || 0),
        outstandingAmount: Math.max(0, Number(loan.amount || 0) - Number(loan.amountSettled || 0)),
        dueDate: loan.dueDate || null,
        status: loan.status || null
      }))
    };
  }

  buildInvestmentHoldings(investmentData = []) {
    return (Array.isArray(investmentData) ? investmentData : []).map((item) => {
      const investedAmount = Number(item.amountInvested || item.fd?.principalAmount || item.rd?.monthlyInstallment || 0);
      const currentValue = Number(item.currentValue || 0);
      const gainLoss = Number(item.profitLoss != null ? item.profitLoss : currentValue - investedAmount);
      const gainLossPercentage = investedAmount > 0 ? Number(((gainLoss / investedAmount) * 100).toFixed(1)) : 0;
      return {
        category: item.category || "Others",
        name: item.investmentName || item.accountName || item.category || "Investment",
        investedAmount,
        currentValue,
        gainLoss,
        gainLossPercentage,
        status: item.status || "ACTIVE",
        purchaseDate: item.purchaseDate || item.investmentDate || item.fd?.startDate || item.rd?.startDate || null,
        maturityDate: item.maturityDate || item.fd?.maturityDate || item.rd?.maturityDate || null,
        interestRate: item.interestRate ?? item.fd?.interestRate ?? item.rd?.interestRate ?? null,
        tenure: item.tenureMonths ?? item.fd?.tenureMonths ?? item.rd?.tenureMonths ?? null,
        frequency: item.frequency || null,
        valuationStatus: this.getValuationStatus(item.lastUpdated)
      };
    });
  }

  findInvestmentDataByCategory(investmentData = [], category) {
    const items = (Array.isArray(investmentData) ? investmentData : []).filter((item) => String(item.category || "").toLowerCase() === String(category || "").toLowerCase() || String(item.scheme || "").toLowerCase() === String(category || "").toLowerCase());
    if (!items.length) return null;
    return items.map((item) => ({
      name: item.investmentName || item.accountName || item.scheme || item.category,
      category: item.category || item.scheme || category,
      investedAmount: Number(item.amountInvested || item.fd?.principalAmount || item.rd?.monthlyInstallment || 0),
      currentValue: Number(item.currentValue || 0),
      gainLoss: Number(item.profitLoss != null ? item.profitLoss : (Number(item.currentValue || 0) - Number(item.amountInvested || 0))),
      gainLossPercentage: Number(item.amountInvested) > 0 ? Number((((Number(item.currentValue || 0) - Number(item.amountInvested || 0)) / Number(item.amountInvested || 0)) * 100).toFixed(1)) : 0,
      interestRate: item.interestRate ?? item.fd?.interestRate ?? item.rd?.interestRate ?? null,
      maturityDate: item.maturityDate || item.fd?.maturityDate || item.rd?.maturityDate || null,
      status: item.status || "ACTIVE",
      valuationStatus: this.getValuationStatus(item.lastUpdated)
    }));
  }

  getValuationStatus(lastUpdated) {
    if (!lastUpdated) return "UNAVAILABLE";
    const ageHours = (Date.now() - new Date(lastUpdated).getTime()) / (1000 * 60 * 60);
    if (ageHours > 48) return "STALE";
    return "FRESH";
  }

  buildInvestmentAllocation(investmentData = []) {
    const grouped = {};
    (Array.isArray(investmentData) ? investmentData : []).forEach((item) => {
      const category = item.category || "Others";
      grouped[category] = (grouped[category] || 0) + Number(item.currentValue || 0);
    });
    const total = Object.values(grouped).reduce((sum, value) => sum + Number(value || 0), 0);
    return Object.entries(grouped)
      .map(([category, value]) => ({
        category,
        value: Number(value || 0),
        percentage: total > 0 ? Number(((Number(value || 0) / total) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.value - a.value);
  }

  sumAmounts(items = [], field = "amount") {
    return items.reduce((sum, item) => sum + Number(item[field] || 0), 0);
  }

  groupByCategory(expenseData = []) {
    return expenseData.reduce((acc, item) => {
      const category = (item.category || "Uncategorized").toString();
      acc[category] = (acc[category] || 0) + Number(item.amount || 0);
      return acc;
    }, {});
  }

  getTopCategories(categoryWiseExpenses = {}) {
    return Object.entries(categoryWiseExpenses)
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5);
  }

  findEmergencyFundGoal(goalData = []) {
    return goalData.find((goal) => {
      const category = (goal.category || "").toString().toLowerCase();
      const name = (goal.goalName || "").toString().toLowerCase();
      return category === "emergency fund"
        || name.includes("emergency fund")
        || name.includes("emergency savings")
        || name.includes("emergency");
    }) || null;
  }

  findRecurringExpenses(expenseData = []) {
    const categoryCounts = expenseData.reduce((acc, item) => {
      const category = (item.category || "Uncategorized").toString();
      acc[category] = acc[category] || { count: 0, total: 0 };
      acc[category].count += 1;
      acc[category].total += Number(item.amount || 0);
      return acc;
    }, {});

    return Object.entries(categoryCounts)
      .filter(([, value]) => value.count > 1)
      .sort(([, a], [, b]) => b.total - a.total)
      .slice(0, 5)
      .map(([category, value]) => ({
        category,
        occurrences: value.count,
        totalAmount: value.total
      }));
  }

  findUnnecessaryExpenses(expenseData = []) {
    return expenseData
      .filter((item) => Number(item.amount || 0) > 0 && Number(item.amount || 0) <= 150)
      .sort((a, b) => Number(a.amount || 0) - Number(b.amount || 0))
      .slice(0, 5)
      .map((item) => ({
        category: item.category || "Uncategorized",
        amount: Number(item.amount || 0),
        notes: item.notes || ""
      }));
  }

  calculateBudgetAnalysis(expenseData, budgetData, categoryWiseExpenses) {
    const budgetDetails = budgetData.map((budget) => {
      const amount = Number(budget.budgetAmount || 0);
      const spent = expenseData
        .filter((expense) => (expense.category || "").toLowerCase() === (budget.category || "").toLowerCase())
        .reduce((sum, item) => sum + Number(item.amount || 0), 0);
      return {
        category: budget.category || "Uncategorized",
        budgetAmount: amount,
        spentAmount: spent,
        remainingAmount: Math.max(0, amount - spent),
        overspent: spent > amount
      };
    });

    const totalBudget = budgetDetails.reduce((sum, item) => sum + item.budgetAmount, 0);
    const totalSpent = budgetDetails.reduce((sum, item) => sum + item.spentAmount, 0);
    const totalRemaining = Math.max(0, totalBudget - totalSpent);

    return {
      totalBudget,
      totalSpent,
      totalRemaining,
      overspentCategories: budgetDetails.filter((item) => item.overspent),
      underBudgetCategories: budgetDetails.filter((item) => !item.overspent && item.spentAmount > 0),
      unusedBudgets: budgetDetails.filter((item) => item.remainingAmount > 0),
      highestExpenseCategory: this.getTopCategories(categoryWiseExpenses)[0] || null,
      // Budget utilisation is the portion of budget already spent.
      budgetUtilisation: totalBudget > 0 ? (totalSpent / totalBudget) * 100 : 0,
      categories: budgetDetails
    };
  }

  calculateGoalAnalysis(goalData = [], monthlyIncome, totalExpenses, totalUpcomingBillAmount, now) {
    const goals = goalData.map((goal) => {
      const targetAmount = Number(goal.targetAmount || 0);
      const currentAmount = Number(goal.currentAmount || 0);
      const remainingAmount = Math.max(0, targetAmount - currentAmount);
      const targetDate = goal.targetDate ? new Date(goal.targetDate) : null;
      const monthsRemaining = targetDate ? this.calculateMonthsRemaining(now, targetDate) : null;
      // Required monthly contribution to meet the goal by target date.
      const requiredMonthlyContribution = remainingAmount === 0
        ? 0
        : (monthsRemaining && monthsRemaining > 0)
          ? remainingAmount / monthsRemaining
          : null;

      const completionProbability = this.calculateCompletionProbability({
        remainingAmount,
        requiredMonthlyContribution,
        monthlyIncome,
        totalExpenses,
        totalUpcomingBillAmount
      });

      const goalStatus = this.calculateGoalStatus({
        remainingAmount,
        targetDate,
        monthsRemaining,
        completionProbability
      });

      return {
        goalName: goal.goalName || "Unnamed Goal",
        targetAmount,
        currentAmount,
        remainingAmount,
        monthsRemaining,
        requiredMonthlyContribution: requiredMonthlyContribution !== null ? Number(requiredMonthlyContribution.toFixed(2)) : null,
        expectedCompletionDate: targetDate ? targetDate.toISOString().split("T")[0] : null,
        completionProbability,
        goalStatus
      };
    });

    const totalRequiredContribution = goals.reduce((sum, goal) => sum + (goal.requiredMonthlyContribution || 0), 0);

    return {
      goals,
      totalGoals: goals.length,
      totalRemaining: goals.reduce((sum, goal) => sum + goal.remainingAmount, 0),
      totalRequiredContribution
    };
  }

  calculateMonthsRemaining(from, to) {
    if (!to || to <= from) return 0;
    const months = (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth());
    return Math.max(1, months + (to.getDate() > from.getDate() ? 1 : 0));
  }

  calculateCompletionProbability({ remainingAmount, requiredMonthlyContribution, monthlyIncome, totalExpenses, totalUpcomingBillAmount }) {
    if (remainingAmount === 0) return "High";
    if (requiredMonthlyContribution === null) return "Unknown";

    const availableCash = Math.max(0, monthlyIncome - totalExpenses - totalUpcomingBillAmount);
    if (requiredMonthlyContribution <= availableCash) return "High";
    if (requiredMonthlyContribution <= availableCash * 1.5) return "Medium";
    return "Low";
  }

  calculateGoalStatus({ remainingAmount, targetDate, monthsRemaining, completionProbability }) {
    if (remainingAmount === 0) return "Completed";
    if (targetDate && targetDate < this.now) return "Delayed";
    if (completionProbability === "High") return "On Track";
    if (completionProbability === "Medium") return "At Risk";
    return "Delayed";
  }

  calculateEmergencyFund(totalExpenses, emergencyFundGoal = null) {
    const emergencyFundTarget = totalExpenses * 3;
    const emergencyFundCurrent = emergencyFundGoal ? Number(emergencyFundGoal.currentAmount || 0) : 0;
    const emergencyFundRemaining = Math.max(0, emergencyFundTarget - emergencyFundCurrent);
    const emergencyFundProgress = emergencyFundTarget > 0 ? (emergencyFundCurrent / emergencyFundTarget) * 100 : 0;
    let emergencyFundStatus = "NOT_CREATED";
    if (emergencyFundGoal) {
      emergencyFundStatus = emergencyFundRemaining > 0 ? "IN_PROGRESS" : "COMPLETED";
    }

    return {
      hasEmergencyFundGoal: Boolean(emergencyFundGoal),
      emergencyFundTarget,
      emergencyFundCurrent,
      emergencyFundRemaining,
      emergencyFundProgress,
      emergencyFundStatus
    };
  }

  calculateInvestmentAnalysis(monthlyIncome, totalExpenses, totalUpcomingBillAmount, totalRequiredGoalContribution, investmentData = [], emergencyFund) {
    const totalInvested = investmentData.reduce((sum, item) => sum + Number(item.amountInvested || 0), 0);
    const currentInvestmentValue = investmentData.reduce((sum, item) => sum + Number(item.currentValue || 0), 0);
    const profitLoss = currentInvestmentValue - totalInvested;
    const investmentReturnPercent = totalInvested > 0 ? (profitLoss / totalInvested) * 100 : 0;

    // Investment capacity is remaining cash after expenses, upcoming bills, and goal contributions.
    const investmentCapacity = Math.max(0, monthlyIncome - totalExpenses - totalUpcomingBillAmount - totalRequiredGoalContribution);
    const availableInvestmentCapacity = Math.max(0, investmentCapacity);

    return {
      totalInvested,
      currentInvestmentValue,
      profitLoss,
      investmentReturnPercent,
      availableInvestmentCapacity,
      investmentCapacity,
      emergencyFundStatus: emergencyFund.emergencyFundStatus
    };
  }

  calculateForecast(monthlyIncome, totalExpenses, availableInvestmentCapacity, totalRequiredGoalContribution) {
    // Forecast uses current month values as the baseline projection.
    const projectedIncome = monthlyIncome;
    const projectedExpenses = totalExpenses;
    const projectedSavings = Math.max(0, monthlyIncome - totalExpenses);
    const projectedInvestments = availableInvestmentCapacity;
    const projectedGoalContributions = totalRequiredGoalContribution;

    return {
      projectedIncome,
      projectedExpenses,
      projectedSavings,
      projectedInvestments,
      projectedGoalContributions
    };
  }

  calculateBillAnalysis(billData = []) {
    const upcomingBills = billData.filter((bill) => bill.status === "upcoming");
    const overdueBills = billData.filter((bill) => bill.status === "overdue");
    const paidBills = billData.filter((bill) => bill.status === "paid");
    const totalUpcomingAmount = upcomingBills.reduce((sum, bill) => sum + Number(bill.amount || 0), 0);

    return {
      upcomingBills: upcomingBills.length,
      overdueBills: overdueBills.length,
      paidBills: paidBills.length,
      totalUpcomingAmount,
      upcomingBillsList: upcomingBills.slice(0, 5),
      overdueBillsList: overdueBills.slice(0, 5)
    };
  }

  calculateRiskAnalysis(monthlyIncome, totalExpenses, emergencyFund, billAnalysis, goalAnalysis, investmentAnalysis) {
    const negativeCashFlow = totalExpenses > monthlyIncome;
    const overspending = monthlyIncome > 0 ? (totalExpenses / monthlyIncome) * 100 > 70 : false;
    const lowEmergencyFund = emergencyFund.currentEmergencyFund < emergencyFund.emergencyFundTarget;
    const missedBills = billAnalysis.overdueBills > 0;
    const slowGoalProgress = goalAnalysis.goals.some((goal) => goal.completionProbability === "Low" || goal.goalStatus === "Delayed");
    const highExpenseRatio = monthlyIncome > 0 ? (totalExpenses / monthlyIncome) * 100 >= 70 : false;
    const unusedSavings = monthlyIncome - totalExpenses > 0 && investmentAnalysis.currentInvestmentValue < Math.max(0, monthlyIncome - totalExpenses);

    const issues = [];
    if (negativeCashFlow) {
      issues.push({ title: "Negative cash flow", description: "Expenses exceed income, which is a critical risk for savings and goal progress." });
    }
    if (overspending) {
      issues.push({ title: "Overspending", description: "More than 70% of income is going toward expenses." });
    }
    if (lowEmergencyFund) {
      issues.push({ title: "Low emergency fund", description: "The current emergency fund is below the recommended 3-month target." });
    }
    if (missedBills) {
      issues.push({ title: "Missed bills", description: "There are overdue bills that can hurt cash flow and credit health." });
    }
    if (slowGoalProgress) {
      issues.push({ title: "Slow goal progress", description: "At least one goal is at risk or delayed based on required contributions." });
    }
    if (highExpenseRatio) {
      issues.push({ title: "High expense ratio", description: "A large share of income is being used for expenses." });
    }
    if (unusedSavings) {
      issues.push({ title: "Unused savings", description: "There is savings available that is not currently being put to optimal use." });
    }

    return {
      negativeCashFlow,
      overspending,
      lowEmergencyFund,
      missedBills,
      slowGoalProgress,
      highExpenseRatio,
      unusedSavings,
      issues
    };
  }

  calculateAchievements(monthlyIncome, totalExpenses, emergencyFund, budgetAnalysis, goalAnalysis, investmentAnalysis) {
    const savingsRate = monthlyIncome > 0 ? ((monthlyIncome - totalExpenses) / monthlyIncome) * 100 : 0;
    const completedGoals = goalAnalysis.goals.filter((goal) => goal.remainingAmount === 0).length;
    const investmentGrowth = investmentAnalysis.profitLoss > 0;
    const budgetDiscipline = budgetAnalysis.overspentCategories.length === 0;
    const consistentContributions = goalAnalysis.goals.some((goal) => goal.requiredMonthlyContribution && goal.goalStatus !== "Delayed");

    const details = [];
    if (savingsRate >= 20) {
      details.push({ title: "Strong savings rate", description: `Savings are ${savingsRate.toFixed(1)}% of income.` });
    }
    if (completedGoals > 0) {
      details.push({ title: "Completed goals", description: `${completedGoals} goal(s) have been completed.` });
    }
    if (investmentGrowth) {
      details.push({ title: "Investment growth", description: "Investments are currently generating positive returns." });
    }
    if (budgetDiscipline) {
      details.push({ title: "Budget discipline", description: "No budget categories are currently overspent." });
    }
    if (consistentContributions) {
      details.push({ title: "Consistent contributions", description: "Some goals are receiving ongoing contributions." });
    }

    return {
      highestSavingsRate: savingsRate,
      completedGoals,
      investmentGrowth,
      budgetDiscipline,
      consistentContributions,
      details
    };
  }

  calculateFinancialHealth(monthlyIncome, totalExpenses, budgetAnalysis, goalAnalysis, emergencyFund, investmentAnalysis, billAnalysis) {
    const savingsRate = monthlyIncome > 0 ? ((monthlyIncome - totalExpenses) / monthlyIncome) * 100 : 0;
    const expenseRatio = monthlyIncome > 0 ? (totalExpenses / monthlyIncome) * 100 : 0;
    const budgetScore = 100 - budgetAnalysis.budgetUtilisation;
    const goalProgress = goalAnalysis.totalGoals > 0 ? (goalAnalysis.goals.reduce((sum, goal) => sum + (goal.remainingAmount === 0 ? 100 : 0), 0) / goalAnalysis.totalGoals) : 0;
    const emergencyScore = emergencyFund.currentEmergencyFund >= emergencyFund.emergencyFundTarget ? 100 : (emergencyFund.currentEmergencyFund / Math.max(1, emergencyFund.emergencyFundTarget)) * 100;
    const investmentScore = investmentAnalysis.profitLoss > 0 ? 100 : 50;
    const billScore = billAnalysis.overdueBills > 0 ? 50 : 100;

    let score = 50;
    score += Math.min(20, savingsRate); // savings is important
    score += expenseRatio <= 70 ? 10 : -10;
    score += (budgetScore / 10);
    score += goalProgress >= 50 ? 10 : 0;
    score += emergencyScore >= 100 ? 10 : 0;
    score += investmentScore >= 100 ? 5 : 0;
    score += billScore >= 100 ? 5 : -5;

    const financialHealthScore = Math.max(0, Math.min(100, Math.round(score)));
    let overallStatus = "Needs Attention";
    if (financialHealthScore >= 80) overallStatus = "Good";
    else if (financialHealthScore >= 60) overallStatus = "Moderate";

    return {
      financialHealthScore,
      overallStatus,
      scoreBreakdown: {
        savingsRate: Number(savingsRate.toFixed(1)),
        expenseRatio: Number(expenseRatio.toFixed(1)),
        budgetUtilisation: Number(budgetAnalysis.budgetUtilisation.toFixed(1)),
        goalProgress: Number(goalProgress.toFixed(1)),
        emergencyFundCoverage: Number(emergencyScore.toFixed(1)),
        investmentHealth: Number(investmentScore.toFixed(1)),
        billHealth: Number(billScore.toFixed(1))
      }
    };
  }

  calculateMonthlyTrend(currentIncome, previousIncome, currentExpenses, previousExpenses) {
    const incomeTrend = currentIncome > previousIncome ? "up" : currentIncome < previousIncome ? "down" : "stable";
    const expensesTrend = currentExpenses > previousExpenses ? "up" : currentExpenses < previousExpenses ? "down" : "stable";
    return { incomeTrend, expensesTrend };
  }
}

module.exports = FinancialCalculationService;
