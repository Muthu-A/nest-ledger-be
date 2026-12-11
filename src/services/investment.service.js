const dayjs = require("dayjs");
const Investment = require("../models/Investment");
const InvestmentCategory = require("../models/InvestmentCategory");
const mongoose = require("mongoose");
const goldPriceService = require("../services/goldPrice.service");
const rdCalculationService = require("./rdCalculation.service");
const investmentCalculationsService = require("./investmentCalculations.service");
const postOfficeCalculationService = require("./postOfficeCalculation.service");
const { isInvestmentFundingEnabled, validateInvestmentFunding, applyFundingConsumption } = require('./investmentFunding.service');
const { FundingLedgerRepository } = require('./fundingLedger.service');
const { InMemoryFundingOperationRepository, OPERATION_STATES, fingerprintPayload } = require('./fundingOperation.service');

class InvestmentService {
  constructor() {
    this.fundingOperationRepository = new InMemoryFundingOperationRepository();
  }

  /**
   * Create a new investment
   */
  async _resolveFundingDecision(payload, fundingConfig = null) {
    if (!isInvestmentFundingEnabled() || !payload || !payload.familyId || payload.amountInvested === undefined || payload.amountInvested === null) {
      return null;
    }

    const idempotencyKey = fundingConfig && fundingConfig.idempotencyKey ? fundingConfig.idempotencyKey : payload.idempotencyKey || null;
    let operation = null;
    if (idempotencyKey) {
      operation = await this._checkFundingIdempotency({
        familyId: payload.familyId,
        amountInvested: payload.amountInvested,
        idempotencyKey,
        operationType: payload.operationType || 'create',
        payload
      });
    }

    const decision = await validateInvestmentFunding({
      familyId: payload.familyId,
      amountInvested: payload.amountInvested,
      snapshot: fundingConfig && fundingConfig.snapshot ? fundingConfig.snapshot : null,
      snapshotProvider: fundingConfig && fundingConfig.snapshotProvider ? fundingConfig.snapshotProvider : null,
      requesterUserId: payload.userId || null,
      familyMembership: fundingConfig && fundingConfig.familyMembership ? fundingConfig.familyMembership : { role: 'owner' },
      preview: fundingConfig && fundingConfig.preview ? fundingConfig.preview : null,
      currentMonth: fundingConfig && fundingConfig.currentMonth ? fundingConfig.currentMonth : undefined,
      idempotencyKey,
      historicalConfirmation: fundingConfig && fundingConfig.historicalConfirmation === true
    });

    if (decision && decision.status === 'REJECTED') {
      const message = decision.reason || 'Investment funding rejected';
      const error = new Error(message);
      error.code = 'FUNDING_REJECTED';
      throw error;
    }

    decision.operation = operation;
    return decision;
  }

  async _recordFundingConsumption({ payload, fundingConfig, investment, fundingDecision, operation }) {
    if (!isInvestmentFundingEnabled() || !fundingDecision || !fundingDecision.approved || !fundingDecision.allocation || !fundingDecision.allocation.length) {
      return null;
    }

    const ledgerRepository = new FundingLedgerRepository();
    const ledgerApplication = await applyFundingConsumption({
      familyId: payload.familyId,
      investmentId: String(investment._id || investment.id),
      investmentReference: String(investment._id || investment.id),
      amountInvested: payload.amountInvested,
      allocation: fundingDecision.allocation,
      preview: fundingDecision.preview,
      snapshot: fundingConfig && fundingConfig.snapshot ? fundingConfig.snapshot : null,
      snapshotProvider: fundingConfig && fundingConfig.snapshotProvider ? fundingConfig.snapshotProvider : null,
      familyMembership: fundingConfig && fundingConfig.familyMembership ? fundingConfig.familyMembership : { role: 'owner' },
      currentMonth: fundingConfig && fundingConfig.currentMonth ? fundingConfig.currentMonth : undefined,
      idempotencyKey: fundingConfig && fundingConfig.idempotencyKey ? fundingConfig.idempotencyKey : payload.idempotencyKey || null,
      ledgerRepository,
      requesterUserId: payload.userId || null,
      historicalConfirmation: fundingConfig && fundingConfig.historicalConfirmation === true,
      createdAt: new Date()
    });

    if (!ledgerApplication || !ledgerApplication.ledgerEntries || ledgerApplication.ledgerEntries.length === 0) {
      throw new Error('Funding consumption could not be recorded for investment');
    }

    if (operation) {
      this.fundingOperationRepository.markCompleted(operation, ledgerApplication.ledgerEntries);
    }

    return ledgerApplication;
  }

  async _checkFundingIdempotency({ familyId, amountInvested, idempotencyKey, operationType = 'create', payload = null }) {
    if (!isInvestmentFundingEnabled() || !familyId || !idempotencyKey) {
      return null;
    }

    const requestedAmountPaise = Math.round(Number(amountInvested || 0) * 100);
    const operationPayload = { ...(payload || {}), familyId, amountInvested, operationType };
    const payloadFingerprint = fingerprintPayload(operationPayload);
    const operation = this.fundingOperationRepository.createPending({
      familyId,
      idempotencyKey,
      operationType,
      requestedAmountPaise,
      payloadFingerprint
    });

    if (operation && operation.state === OPERATION_STATES.COMPLETED) {
      const error = new Error('Funding request has already been processed for this idempotency key');
      error.code = 'FUNDING_IDEMPOTENCY_REJECTED';
      throw error;
    }

    const ledgerRepository = new FundingLedgerRepository();
    const existing = await ledgerRepository.findByIdempotencyKey({ familyId, idempotencyKey });
    if (existing) {
      const existingAmountPaise = Number(existing.amountPaise || 0);
      const isSameRequest = existingAmountPaise === requestedAmountPaise;
      const error = new Error(isSameRequest
        ? 'Funding request has already been processed for this idempotency key'
        : 'Idempotency key is already used for a different funding request');
      error.code = 'FUNDING_IDEMPOTENCY_REJECTED';
      throw error;
    }

    return operation;
  }

  async createInvestment(payload) {
    const executeCreate = async () => {
      try {
      // Extract and remove isAutoMark flag from payload (not a persisted field on Investment schema)
      const isAutoMark = payload && payload.isAutoMark ? Boolean(payload.isAutoMark) : false;
      if (payload) delete payload.isAutoMark;

      const fundingConfig = payload && payload.fundingConfig ? payload.fundingConfig : null;
      if (payload) delete payload.fundingConfig;

      // Defensive sanitization: prevent client-provided IDs or immutable timestamps from creating/updating documents
      // This ensures POST /api/investments always creates a new document and cannot overwrite an existing one
      if (payload && typeof payload === 'object') {
        // Remove client-supplied identifiers and timestamps that could interfere with creation
        delete payload._id;
        delete payload.id;
        delete payload.createdAt;
        delete payload.updatedAt;
        // Do NOT remove familyId/userId here — the controller sets these server-side and they are required by the schema.
      }

      const fundingDecision = await this._resolveFundingDecision(payload, fundingConfig);
      const operation = fundingDecision && fundingDecision.operation ? fundingDecision.operation : null;
      let reservations = null;
      if (isInvestmentFundingEnabled() && fundingDecision && fundingDecision.approved && fundingDecision.allocation) {
        const availableBySource = {};
        const sources = (fundingConfig && fundingConfig.snapshot && Array.isArray(fundingConfig.snapshot.sources))
          ? fundingConfig.snapshot.sources
          : (fundingDecision.preview && Array.isArray(fundingDecision.preview.sources) ? fundingDecision.preview.sources : []);
        for (const source of sources) {
          availableBySource[String(source.sourceId)] = Number(
            source.remainingEligiblePaise != null
              ? source.remainingEligiblePaise
              : Math.max(0, Number(source.amountPaise || 0) - Number(source.consumedPaise || 0))
          );
        }
        reservations = this.fundingOperationRepository.reserveSources(
          payload.familyId,
          fundingDecision.allocation,
          availableBySource
        );
      }
      const investment = new Investment(payload);

      try {
        await investment.save();
        if (operation) {
          this.fundingOperationRepository.markInvestmentCreated(operation, investment._id || investment.id);
        }

        if (isInvestmentFundingEnabled() && fundingDecision && fundingDecision.approved && fundingDecision.allocation && fundingDecision.allocation.length) {
          await this._recordFundingConsumption({
            payload,
            fundingConfig,
            investment,
            fundingDecision,
            operation
          });
        } else if (operation) {
          this.fundingOperationRepository.markCompleted(operation, []);
        }
      } catch (error) {
        if (reservations && fundingDecision && fundingDecision.allocation) {
          this.fundingOperationRepository.releaseSources(payload.familyId, fundingDecision.allocation);
        }
        if (operation) {
          this.fundingOperationRepository.markFailed(operation, error);
          error.fundingOperation = {
            key: operation.key,
            state: OPERATION_STATES.FAILED,
            investmentId: operation.investmentId,
            recoverable: true
          };
        }
        throw error;
      }

      // If auto-mark requested and frequency is not OneTime, create a history entry marking as paid
      try {
        if (isAutoMark && payload && payload.frequency && payload.frequency !== "OneTime") {
          // Determine paidDate: use reminderDate if provided and reminderEnabled, otherwise derive from category createdAt + 1 month
          let paidDate = null;
          if (payload.reminderEnabled && payload.reminderDate) {
            paidDate = new Date(payload.reminderDate);
          } else {
            // fetch category created date
            try {
              const cat = await InvestmentCategory.findOne({ familyId: payload.familyId, name: payload.category }).lean();
              if (cat && cat.createdAt) {
                const dt = new Date(cat.createdAt);
                dt.setMonth(dt.getMonth() + 1);
                paidDate = dt;
              } else {
                // fallback to one month from now
                const dt = new Date();
                dt.setMonth(dt.getMonth() + 1);
                paidDate = dt;
              }
            } catch (err) {
              const dt = new Date();
              dt.setMonth(dt.getMonth() + 1);
              paidDate = dt;
            }
          }

          const historyPayload = {
            familyId: investment.familyId,
            userId: investment.userId,
            investmentName: investment.investmentName,
            category: investment.category,
            amountInvested: investment.amountInvested || 0,
            currentValue: investment.currentValue || 0,
            platform: investment.platform || null,
            frequency: investment.frequency || "OneTime",
            purchaseDate: paidDate || new Date(),
            reminderEnabled: false,
            reminderDate: null,
            notes: `Auto-marked paid on ${paidDate ? paidDate.toISOString() : new Date().toISOString()}`,
            status: investment.status || "ACTIVE"
          };

          try {
            const hist = new Investment(historyPayload);
            await hist.save();
          } catch (err) {
            // log and continue
            console.error("Failed to create auto-mark history entry:", err.message);
          }
        }
      } catch (err) {
        // swallow category lookup errors
        console.error("Auto-mark handling error:", err.message);
      }

        return investment.populate(["familyId", "userId"]);
      } catch (error) {
        const wrapped = new Error(`Failed to create investment: ${error.message}`);
        if (error.fundingOperation) wrapped.fundingOperation = error.fundingOperation;
        if (error.code) wrapped.code = error.code;
        throw wrapped;
      }
    };

    if (!isInvestmentFundingEnabled() || !payload || !payload.familyId) {
      return executeCreate();
    }

    const fundingConfig = payload && payload.fundingConfig ? payload.fundingConfig : null;
    const idempotencyKey = fundingConfig && fundingConfig.idempotencyKey
      ? fundingConfig.idempotencyKey
      : payload.idempotencyKey || null;

    if (!idempotencyKey) {
      return executeCreate();
    }

    return this.fundingOperationRepository.withFamilyLock(
      payload.familyId,
      idempotencyKey,
      executeCreate
    );
  }

  _normalizeDate(date) {
    const normalized = new Date(date);
    normalized.setHours(0, 0, 0, 0);
    normalized.setMinutes(0, 0, 0, 0);
    normalized.setSeconds(0, 0, 0, 0);
    normalized.setMilliseconds(0);
    return normalized;
  }

  _getLastDayOfMonth(year, month) {
    return new Date(year, month + 1, 0).getDate();
  }

  _addMonthsWithDay(date, months, day) {
    const newDate = new Date(date);
    const targetMonth = newDate.getMonth() + months;
    const year = newDate.getFullYear();
    const month = targetMonth;
    const lastDay = this._getLastDayOfMonth(year, month);
    newDate.setFullYear(year);
    newDate.setMonth(month);
    newDate.setDate(Math.min(day, lastDay));
    newDate.setHours(0, 0, 0, 0);
    return newDate;
  }

  _getNextReminderDate(baseReminderDate, frequency) {
    if (!baseReminderDate) return null;
    const base = dayjs(baseReminderDate).startOf("day");
    if (!base.isValid()) return null;

    switch (frequency) {
      case "Daily":
        return base.add(1, "day");
      case "Weekly":
        return base.add(1, "week");
      case "Monthly":
        return base.add(1, "month");
      case "Quarterly":
        return base.add(3, "month");
      case "HalfYearly":
        return base.add(6, "month");
      case "Yearly":
        return base.add(1, "year");
      default:
        return null;
    }
  }

  _computeNextReminderDate(investment) {
    if (!investment.reminderEnabled || !investment.reminderDate) {
      return null;
    }

    const baseDate = dayjs(investment.reminderDate).startOf("day");
    if (!baseDate.isValid()) {
      return null;
    }

    const today = dayjs().startOf("day");

    if (investment.frequency === "OneTime") {
      return baseDate.isSame(today) || baseDate.isAfter(today) ? baseDate.toDate() : null;
    }

    if (baseDate.isSame(today) || baseDate.isAfter(today)) {
      return baseDate.toDate();
    }

    const next = this._computeNextFutureReminderDate(investment);
    return next ? next.toDate() : null;
  }

  async getCategoryStateMap(familyId) {
    const categories = await InvestmentCategory.find({ familyId }).lean();
    const map = new Map();
    categories.forEach((category) => {
      map.set(category.name, category.active);
    });
    return map;
  }

  _computeNextFutureReminderDate(investment) {
    if (!investment.reminderDate) return null;
    if (investment.frequency === "OneTime") return null;

    const baseDate = dayjs(investment.reminderDate).startOf("day");
    if (!baseDate.isValid()) return null;

    const today = dayjs().startOf("day");
    let next = baseDate;

    const monthAmounts = {
      Monthly: 1,
      Quarterly: 3,
      HalfYearly: 6
    };

    if (monthAmounts[investment.frequency]) {
      const storedDay = Number(investment.reminderDayOfMonth);
      const originalDay = storedDay >= 1 && storedDay <= 31
        ? storedDay
        : Number(baseDate.date());
      let monthsFromBase = 0;

      while (true) {
        monthsFromBase += monthAmounts[investment.frequency];
        const target = this._addMonthsWithDay(baseDate.toDate(), monthsFromBase, originalDay);
        next = dayjs(target).startOf("day");
        if (next.isAfter(today)) return next;
      }
    }

    if (investment.frequency === "Daily") {
      while (!next.isAfter(today)) next = next.add(1, "day");
      return next;
    }

    if (investment.frequency === "Weekly") {
      while (!next.isAfter(today)) next = next.add(1, "week");
      return next;
    }

    if (investment.frequency === "Yearly") {
      while (!next.isAfter(today)) next = next.add(1, "year");
      return next;
    }

    return null;
  }

  _isReminderDue(investment) {
    if (!investment.reminderEnabled || !investment.reminderDate) {
      return false;
    }
    const reminderDate = dayjs(investment.reminderDate).startOf("day");
    const today = dayjs().startOf("day");
    return !reminderDate.isAfter(today);
  }

  getRDPortfolioSnapshot(investment, asOfDate = new Date()) {
    if (!investment || !(investment.category === "RD" || investment.rd)) {
      return {
        amountInvested: Number(investment?.amountInvested || 0),
        currentValue: Number(investment?.currentValue || 0),
        maturityValue: Number(investment?.rd?.maturityAmount || investment?.currentValue || 0),
        paidInstallments: Number(investment?.rd?.paidInstallments || 0),
        totalInstallments: Number(investment?.rd?.totalInstallments || investment?.rd?.tenureMonths || 0),
        profitLoss: Number(((investment?.currentValue || 0) - (investment?.amountInvested || 0)).toFixed(2))
      };
    }

    const terms = investment.rd || {};
    const monthlyInstallment = terms.monthlyInstallment != null ? Number(terms.monthlyInstallment) : Number(investment.amountInvested || 0);
    const snapshot = rdCalculationService.calculatePortfolioSnapshot({
      monthlyInstallment,
      interestRate: terms.interestRate,
      tenureValue: terms.tenureValue,
      tenureUnit: terms.tenureUnit,
      compoundingFrequency: terms.compoundingFrequency,
      startDate: terms.startDate || investment.purchaseDate,
      paidInstallments: terms.paidInstallments != null ? Number(terms.paidInstallments) : undefined,
      asOfDate
    });

    return {
      amountInvested: Number(Number(snapshot.amountInvested).toFixed(2)),
      currentValue: Number(Number(snapshot.currentValue).toFixed(2)),
      maturityValue: Number(Number(snapshot.maturityValue).toFixed(2)),
      paidInstallments: Number(snapshot.paidInstallments || 0),
      totalInstallments: Number(snapshot.totalInstallments || terms.totalInstallments || terms.tenureMonths || 0),
      profitLoss: Number(Number(snapshot.profitLoss).toFixed(2))
    };
  }

  async advanceInvestmentReminder(investment) {
    if (!investment || !investment.reminderEnabled || !investment.reminderDate) {
      return null;
    }

    const reminderDate = dayjs(investment.reminderDate).startOf("day");
    const today = dayjs().startOf("day");
    if (reminderDate.isAfter(today)) {
      return null;
    }

    if (investment.frequency === "OneTime") {
      await Investment.updateOne({ _id: investment._id }, { reminderDate: null });
      return null;
    }

    const nextReminder = this._computeNextFutureReminderDate(investment);
    if (!nextReminder) {
      return null;
    }

    await Investment.updateOne({ _id: investment._id }, { reminderDate: nextReminder.toDate() });
    return nextReminder.toDate();
  }

  /**
   * Get all investments with pagination, search, sorting, filtering
   */
  async getInvestments(familyId, query = {}, raw = false) {
    try {

      const {
        page = 1,
        limit = 10,
        search,
        category,
        status,
        frequency,
        sortBy = "createdAt",
        order = "desc"
      } = query;

      const skip = (page - 1) * limit;
      const match = {
        familyId: new mongoose.Types.ObjectId(familyId),
        isDeleted: false
      };

      // Search filter
      if (search) {
        match.$or = [
          { investmentName: { $regex: search, $options: "i" } },
          { notes: { $regex: search, $options: "i" } },
          { platform: { $regex: search, $options: "i" } }
        ];
      }

      // Category filter
      if (category) {
        match.category = category;
      }

      // Status filter
      if (status) {
        match.status = status;
      }

      // Frequency filter
      if (frequency) {
        match.frequency = frequency;
      }

      const sortObj = {};
      sortObj[sortBy] = order === "desc" ? -1 : 1;

      const investments = await Investment.find(match)
        .sort(sortObj)
        .populate("userId", "name email")
        .lean();

      const investmentsWithNextReminder = investments.map((inv) => {
        try {
          const next = this._computeNextReminderDate(inv);
          return { ...inv, nextReminderDate: next ? next.toISOString() : null };
        } catch (err) {
          return { ...inv, nextReminderDate: null };
        }
      });

      if (raw) {
        const total = investmentsWithNextReminder.length;
        return {
          investments: investmentsWithNextReminder.slice(skip, skip + limit),
          pagination: {
            page,
            limit,
            total,
            pages: Math.ceil(total / limit)
          }
        };
      }

      const categoryMap = new Map();
      investmentsWithNextReminder.forEach((inv) => {
        const categoryKey = inv.category || "Others";
        const isPostOffice = String(categoryKey).toLowerCase() === "postoffice";
        const schemeKey = isPostOffice ? (inv.scheme || "UNKNOWN") : null;
        const parentKey = inv.recurringParentId ? String(inv.recurringParentId) : String(inv._id);
        const groupKey = isPostOffice
          ? `${categoryKey}::${schemeKey}`
          : (inv.category === "Gold" ? `Gold::${parentKey}` : categoryKey);
        let group = categoryMap.get(groupKey);
        if (!group) {
          const displayName = isPostOffice ? schemeKey : categoryKey;
          group = {
            _id: null,
            familyId: inv.familyId,
            userId: inv.userId,
            investmentName: displayName,
            category: categoryKey,
            amountInvested: 0,
            currentValue: 0,
            platform: null,
            frequency: null,
            purchaseDate: null,
            reminderEnabled: false,
            reminderDate: null,
            notes: null,
            status: "ACTIVE",
            isDeleted: false,
            createdAt: null,
            updatedAt: null,
            nextReminderDate: null,
            latestTransactionDate: null,
            latestTransactionId: null,
            // helper to indicate whether the current representative is a child contribution
            representativeIsChild: false,
            // aggregated gold weight from top-level investments (sum of grams)
            gold: inv.gold || null,
            goldWeightGrams: 0,
            goldPurity: inv.gold?.purity || null,
            // FD/RD snapshots from representative transaction when applicable
            fd: inv.fd || null,
            rd: inv.rd || null,
            // Post Office specific fields (copy from representative transaction when available)
            scheme: inv.scheme || null,
            interestRate: inv.interestRate != null ? Number(inv.interestRate) : null,
            investmentDate: inv.investmentDate || inv.purchaseDate || null,
            accountOpeningDate: inv.accountOpeningDate || null,
            maturityDate: inv.maturityDate || null,
            maturityValue: inv.maturityValue != null ? Number(inv.maturityValue) : null,
            maturityMonths: inv.maturityMonths != null ? Number(inv.maturityMonths) : null,
            tenureYears: inv.tenureYears != null ? Number(inv.tenureYears) : null,
            totalContributed: inv.totalContributed != null ? Number(inv.totalContributed) : null,
            contributions: Array.isArray(inv.contributions) ? inv.contributions : (inv.contributions ? inv.contributions : []),
            currency: inv.currency || "INR",
            rateSnapshot: inv.rateSnapshot || null,
            recurringPeriodMonths: inv.recurringPeriodMonths || null,
            recurringEntryCount: inv.recurringEntryCount || null,
            recurringMonthsPaid: 0,
            recurringEndDate: inv.recurringEndDate || null,
            recurringNextEntryDate: inv.nextPurchaseDate || null,
            recurringPaidCycleKeys: [],
            paidMonths: 0,
            remainingMonths: inv.recurringEntryCount != null ? Number(inv.recurringEntryCount) : null,
            endingDate: inv.recurringEndDate || null
          };
          categoryMap.set(groupKey, group);
        }

        // Only include top-level investments (exclude contribution/history items) when aggregating totals
        const isChildContribution = !!inv.recurringParentId;
        if (inv.category === "Gold") {
          if (!isChildContribution) {
            group.recurringMonthsPaid = 1;
            group.paidMonths = 1;
            group.recurringPeriodMonths = inv.recurringPeriodMonths != null ? Number(inv.recurringPeriodMonths) : group.recurringPeriodMonths;
            group.recurringEntryCount = inv.recurringEntryCount != null ? Number(inv.recurringEntryCount) : group.recurringEntryCount;
            group.remainingMonths = group.recurringEntryCount != null
              ? Math.max(0, Number(group.recurringEntryCount) - 1)
              : group.remainingMonths;
            group.recurringEndDate = inv.recurringEndDate || group.recurringEndDate;
            group.endingDate = group.recurringEndDate || null;
            group.recurringNextEntryDate = inv.nextPurchaseDate || group.recurringNextEntryDate;
          } else {
            if (inv.recurringCycleKey) {
              group.recurringPaidCycleKeys = Array.isArray(group.recurringPaidCycleKeys)
                ? group.recurringPaidCycleKeys
                : [];
              if (!group.recurringPaidCycleKeys.includes(String(inv.recurringCycleKey))) {
                group.recurringPaidCycleKeys.push(String(inv.recurringCycleKey));
              }
            }
          }
        }
        if (!isChildContribution) {
          if (String(inv.category || "").toLowerCase() === "rd" || inv.rd) {
            const snapshot = this.getRDPortfolioSnapshot(inv);
            group.amountInvested += snapshot.amountInvested;
            group.currentValue += snapshot.currentValue;
          } else {
            group.amountInvested += inv.amountInvested || 0;
            group.currentValue += inv.currentValue || 0;
          }
          // Aggregate gold weight from top-level investments
          if (inv.gold) {
            const w = inv.gold.actualWeightGrams != null ? Number(inv.gold.actualWeightGrams) : (inv.gold.weightGrams != null ? Number(inv.gold.weightGrams) : 0);
            group.goldWeightGrams = (Number(group.goldWeightGrams) || 0) + Number(w || 0);
            // prefer setting purity if not present
            if (!group.goldPurity && inv.gold.purity) group.goldPurity = inv.gold.purity;
          }
        }
        if (!group.platform && inv.platform) group.platform = inv.platform;
        if (!group.notes && inv.notes) group.notes = inv.notes;

        const invPurchaseDate = inv.purchaseDate ? new Date(inv.purchaseDate) : null;
        const currentPurchaseDate = group.latestTransactionDate ? new Date(group.latestTransactionDate) : null;
        const invCreatedAt = inv.createdAt ? new Date(inv.createdAt) : null;
        const currentCreatedAt = group.createdAt ? new Date(group.createdAt) : null;

        const isLaterPurchase = !currentPurchaseDate || (invPurchaseDate && invPurchaseDate > currentPurchaseDate);
        const isSamePurchaseButLaterCreate = currentPurchaseDate && invPurchaseDate && invPurchaseDate.getTime() === currentPurchaseDate.getTime() && invCreatedAt && (!currentCreatedAt || invCreatedAt > currentCreatedAt);

        // Prefer a top-level (non-child) transaction as the group's representative.
        const candidateIsChild = !!inv.recurringParentId;
        const currentRepIsChild = !!group.representativeIsChild;

        // If current representative is a child contribution but this candidate is a top-level, prefer the candidate
        let replaceRepresentative = false;
        if (currentRepIsChild && !candidateIsChild) {
        replaceRepresentative = true;
        } else if (currentRepIsChild === candidateIsChild) {
        // Same child-status: fall back to date heuristics
        if (isLaterPurchase || isSamePurchaseButLaterCreate) {
          replaceRepresentative = true;
        }
        }

        if (replaceRepresentative) {
        group._id = inv._id;
        group.purchaseDate = inv.purchaseDate;
        group.reminderEnabled = Boolean(inv.reminderEnabled);
        group.reminderDate = inv.reminderEnabled && inv.reminderDate ? inv.reminderDate : null;
        group.nextReminderDate = inv.nextReminderDate || null;
        group.frequency = inv.frequency || group.frequency;
        group.platform = inv.platform || group.platform;
        group.notes = inv.notes || group.notes;
        group.userId = inv.userId;
        // When choosing a representative transaction, keep representative gold snapshot
        group.gold = inv.gold || group.gold || null;
        // do NOT overwrite aggregated goldWeightGrams here — aggregated weights come from summing top-level items
        group.goldPurity = inv.gold?.purity || group.goldPurity || null;
        group.latestTransactionId = inv._id;
        group.latestTransactionDate = inv.purchaseDate || inv.createdAt;
        group.representativeIsChild = candidateIsChild;
        // capture FD/RD snapshots from representative transaction
        group.fd = inv.fd || group.fd || null;
        group.rd = inv.rd || group.rd || null;
        // capture Post Office specific snapshots from representative transaction
        group.scheme = inv.scheme || group.scheme || null;
        group.interestRate = inv.interestRate != null ? Number(inv.interestRate) : (group.interestRate != null ? Number(group.interestRate) : null);
        group.investmentDate = inv.investmentDate || inv.purchaseDate || group.investmentDate || null;
        group.accountOpeningDate = inv.accountOpeningDate || group.accountOpeningDate || null;
        group.maturityDate = inv.maturityDate || group.maturityDate || null;
        group.maturityValue = inv.maturityValue != null ? Number(inv.maturityValue) : (group.maturityValue != null ? Number(group.maturityValue) : null);
        group.maturityMonths = inv.maturityMonths != null ? Number(inv.maturityMonths) : (group.maturityMonths != null ? Number(group.maturityMonths) : null);
        group.tenureYears = inv.tenureYears != null ? Number(inv.tenureYears) : (group.tenureYears != null ? Number(group.tenureYears) : null);
        group.totalContributed = inv.totalContributed != null ? Number(inv.totalContributed) : (group.totalContributed != null ? Number(group.totalContributed) : null);
        group.contributions = Array.isArray(inv.contributions) ? inv.contributions : (inv.contributions ? inv.contributions : group.contributions || []);
        group.currency = inv.currency || group.currency || "INR";
        group.rateSnapshot = inv.rateSnapshot || group.rateSnapshot || null;
        }

        if (!group.createdAt || (inv.createdAt && new Date(inv.createdAt) > new Date(group.createdAt))) {
          group.createdAt = inv.createdAt;
        }
        if (!group.updatedAt || (inv.updatedAt && new Date(inv.updatedAt) > new Date(group.updatedAt))) {
          group.updatedAt = inv.updatedAt;
        }

        if (!group.frequency) {
          group.frequency = inv.frequency;
        } else if (group.frequency !== inv.frequency && group.frequency !== "Mixed") {
          group.frequency = "Mixed";
        }
      });

      const activeMap = await this.getCategoryStateMap(familyId);
      const groupedInvestments = Array.from(categoryMap.values()).map((group) => {
        const { latestTransactionDate, latestTransactionId, representativeIsChild, ...rest } = group;
        const active = activeMap.has(rest.category) ? activeMap.get(rest.category) : true;
        // Ensure final goldWeightGrams uses aggregated sum when available, otherwise fall back to representative snapshot
        const finalGoldWeight = (rest.goldWeightGrams && Number(rest.goldWeightGrams) > 0) ? Number(rest.goldWeightGrams) : (rest.gold?.actualWeightGrams != null ? Number(rest.gold.actualWeightGrams) : (rest.gold?.weightGrams != null ? Number(rest.gold.weightGrams) : null));
        let paidMonths = rest.recurringMonthsPaid;
        if (rest.category === "Gold") {
          paidMonths = 1 + (Array.isArray(rest.recurringPaidCycleKeys) ? rest.recurringPaidCycleKeys.length : 0);
          const remainingMonths = rest.recurringEntryCount != null
            ? Math.max(0, Number(rest.recurringEntryCount) - paidMonths)
            : rest.remainingMonths;
          rest.paidMonths = paidMonths;
          rest.recurringMonthsPaid = paidMonths;
          rest.remainingMonths = remainingMonths;
          rest.endingDate = rest.recurringEndDate || null;
          rest.nextRemainderDate = rest.recurringNextEntryDate || null;
          if (!rest.recurringEndDate && rest.recurringEntryCount != null && rest.purchaseDate) {
            const base = new Date(rest.purchaseDate);
            const months = Math.max(0, Number(rest.recurringEntryCount) - paidMonths);
            const target = new Date(base.getFullYear(), base.getMonth() + months, 1);
            const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
            target.setDate(Math.min(base.getDate(), lastDay));
            rest.endingDate = target;
          }
          rest.remainderDate = rest.endingDate || null;
          rest.remainingEndDate = rest.endingDate || null;
        }
        delete rest.recurringPaidCycleKeys;
        return {
          ...rest,
          goldWeightGrams: finalGoldWeight,
          active,
          status: active ? rest.status : "INACTIVE"
        };
      });

      const total = groupedInvestments.length;
      const pagedInvestments = groupedInvestments.slice(skip, skip + limit);

      return {
        investments: pagedInvestments,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      };
    } catch (error) {
      throw new Error(`Failed to fetch investments: ${error.message}`);
    }
  }

  async getInvestmentHistory(familyId, category, query = {}) {
    try {
      const {
        page = 1,
        limit = 20,
        search,
        frequency,
        status,
        sortBy = "purchaseDate",
        order = "desc"
      } = query;

      const skip = (page - 1) * limit;
      const match = {
        familyId: new mongoose.Types.ObjectId(familyId),
        isDeleted: false
      };

      if (category) {
        match.category = category;
      }
      if (search) {
        match.$or = [
          { investmentName: { $regex: search, $options: "i" } },
          { notes: { $regex: search, $options: "i" } },
          { platform: { $regex: search, $options: "i" } }
        ];
      }
      if (frequency) {
        match.frequency = frequency;
      }
      if (status) {
        match.status = status;
      }

      const sortObj = {};
      sortObj[sortBy] = order === "desc" ? -1 : 1;

      const [investments, total] = await Promise.all([
        Investment.find(match)
          .sort(sortObj)
          .skip(skip)
          .limit(limit)
          .populate("userId", "name email")
          .lean(),
        Investment.countDocuments(match)
      ]);

      const categoryActiveMap = await this.getCategoryStateMap(familyId);
      const investmentsWithNextReminder = investments.map((inv) => {
        try {
          const next = this._computeNextReminderDate(inv);
          return {
            ...inv,
            nextReminderDate: next ? next.toISOString() : null,
            categoryActive: categoryActiveMap.has(inv.category) ? categoryActiveMap.get(inv.category) : true
          };
        } catch (err) {
          return {
            ...inv,
            nextReminderDate: null,
            categoryActive: categoryActiveMap.has(inv.category) ? categoryActiveMap.get(inv.category) : true
          };
        }
      });

      return {
        investments: investmentsWithNextReminder,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      };
    } catch (error) {
      throw new Error(`Failed to fetch investment history: ${error.message}`);
    }
  }

  async getInvestmentHistoryById(id, familyId, query = {}) {
    try {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new Error("Invalid investment ID");
      }

      const {
        page = 1,
        limit = 20,
        search,
        frequency,
        status,
        sortBy = "purchaseDate",
        order = "desc"
      } = query;

      const skip = (page - 1) * limit;

      const match = {
        familyId: new mongoose.Types.ObjectId(familyId),
        isDeleted: false,
        $or: [
          { _id: new mongoose.Types.ObjectId(id) },
          { recurringParentId: new mongoose.Types.ObjectId(id) }
        ]
      };

      if (search) {
        match.$or = match.$or.concat([
          { investmentName: { $regex: search, $options: "i" } },
          { notes: { $regex: search, $options: "i" } },
          { platform: { $regex: search, $options: "i" } }
        ]);
      }

      if (frequency) {
        match.frequency = frequency;
      }
      if (status) {
        match.status = status;
      }

      const sortObj = {};
      sortObj[sortBy] = order === "desc" ? -1 : 1;

      const [investments, total] = await Promise.all([
        Investment.find(match)
          .sort(sortObj)
          .skip(skip)
          .limit(limit)
          .populate("userId", "name email")
          .lean(),
        Investment.countDocuments(match)
      ]);

      // If we have a parent and child contributions, adjust parent.amountInvested to show original purchase amount
      // Compute sum of child contributions
      const children = investments.filter((inv) => inv.recurringParentId && String(inv.recurringParentId) === String(id));
      const childSum = children.reduce((s, c) => s + (c.amountInvested || 0), 0);

      const mapped = investments.map((inv) => {
        if (String(inv._id) === String(id)) {
          // parent doc: compute display amountInvested as stored minus child contributions (if parent was updated when adding contributions)
          const displayAmount = (inv.amountInvested != null ? Number(inv.amountInvested) : 0) - childSum;
          // guard against negative
          const normalizedDisplay = displayAmount >= 0 ? Number(displayAmount) : Number(inv.amountInvested || 0);
        const result = { ...inv, amountInvested: Number(normalizedDisplay.toFixed ? normalizedDisplay.toFixed(2) : normalizedDisplay) };

        // Recompute displayed gold weight for the parent based on the displayed amount and stored ratePerGram
        try {
          const ratePerGram = inv.gold && inv.gold.ratePerGram ? Number(inv.gold.ratePerGram) : null;
          if (ratePerGram && ratePerGram > 0) {
            const displayWeight = Number(normalizedDisplay) / ratePerGram;
            result.goldWeightGrams = Number(displayWeight);
          } else if (inv.gold && (inv.gold.actualWeightGrams != null || inv.gold.weightGrams != null)) {
            // as fallback, if rate not available, try to subtract child weights if present
            const childWeightSum = children.reduce((s, c) => {
              const cw = c.gold ? (c.gold.actualWeightGrams != null ? Number(c.gold.actualWeightGrams) : (c.gold.weightGrams != null ? Number(c.gold.weightGrams) : 0)) : 0;
              return s + cw;
            }, 0);
            const storedWeight = inv.gold.actualWeightGrams != null ? Number(inv.gold.actualWeightGrams) : (inv.gold.weightGrams != null ? Number(inv.gold.weightGrams) : 0);
            const displayWeight = storedWeight - childWeightSum;
            result.goldWeightGrams = displayWeight >= 0 ? Number(displayWeight) : storedWeight;
          }
        } catch (e) {
          // ignore and return without adjusting weight
        }

        return result;
        }
        return inv;
      });

      const categoryActiveMap = await this.getCategoryStateMap(familyId);
      const recurringEntryCount = mapped.find((inv) => String(inv._id) === String(id))?.recurringEntryCount || null;
      const recurringEndDate = mapped.find((inv) => String(inv._id) === String(id))?.recurringEndDate || null;
      const paidMonths = 1 + children.length;
      const parentInvestment = mapped.find((inv) => String(inv._id) === String(id));

      const getNextRemainderDate = () => {
        if (!parentInvestment || recurringEntryCount == null || paidMonths >= Number(recurringEntryCount)) return null;

        const purchaseDate = new Date(parentInvestment.purchaseDate);
        const reminderDay = Number(parentInvestment.reminderDayOfMonth);
        const baseDay = reminderDay >= 1 && reminderDay <= 31
          ? reminderDay
          : (Number.isNaN(purchaseDate.getTime()) ? null : purchaseDate.getDate());
        const baseDate = Number.isNaN(purchaseDate.getTime()) ? null : purchaseDate;
        if (!baseDay || !baseDate) return null;
        if (Number.isNaN(baseDate.getTime())) return null;

        const nextMonthOffset = Math.max(1, paidMonths);
        const target = new Date(baseDate.getFullYear(), baseDate.getMonth() + nextMonthOffset, 1);
        const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
        target.setDate(Math.min(baseDay, lastDay));

        if (recurringEndDate && target > new Date(recurringEndDate)) return null;
        return target.toISOString();
      };

      const nextRemainderDate = getNextRemainderDate();

      const investmentsWithNextReminder = mapped.map((inv) => {
        try {
          const next = this._computeNextReminderDate(inv);
          return {
            ...inv,
            nextReminderDate: next ? next.toISOString() : null,
            categoryActive: categoryActiveMap.has(inv.category) ? categoryActiveMap.get(inv.category) : true,
            recurringPeriodMonths: inv.recurringPeriodMonths || null,
            recurringEntryCount: recurringEntryCount,
            recurringMonthsPaid: inv.category === "Gold" ? paidMonths : null,
            paidMonths: inv.category === "Gold" ? paidMonths : null,
            remainingMonths: inv.category === "Gold" && recurringEntryCount != null
              ? Math.max(0, Number(recurringEntryCount) - paidMonths)
              : null,
            recurringEndDate: recurringEndDate,
            endingDate: recurringEndDate,
            remainderDate: recurringEndDate,
            remainingEndDate: recurringEndDate,
            nextRemainderDate,
            recurringNextEntryDate: nextRemainderDate
          };
        } catch (err) {
          return { ...inv, nextReminderDate: null, categoryActive: categoryActiveMap.has(inv.category) ? categoryActiveMap.get(inv.category) : true };
        }
      });

      return {
        investments: investmentsWithNextReminder,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      };
    } catch (error) {
      throw new Error(`Failed to fetch investment history by id: ${error.message}`);
    }
  }

  /**
   * Get single investment by ID
   */
  async getInvestmentById(id, familyId) {
    try {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new Error("Invalid investment ID");
      }

      const investment = await Investment.findOne({
        _id: id,
        familyId,
        isDeleted: false
      }).populate(["familyId", "userId"]);

      if (!investment) {
        throw new Error("Investment not found");
      }

      return investment;
    } catch (error) {
      throw new Error(`Failed to fetch investment: ${error.message}`);
    }
  }

  /**
   * Update investment
   */
  async updateInvestment(id, familyId, userId, updates) {
    try {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new Error("Invalid investment ID");
      }

      const investment = await Investment.findOne({
        _id: id,
        familyId,
        isDeleted: false
      });

      if (!investment) {
        throw new Error("Investment not found");
      }

      // Only creator or owner or any family member can edit
      // Allow update if the acting user is the creator OR belongs to the same family as the investment
      if (investment.userId.toString() !== userId.toString()) {
        // investment.familyId may be an ObjectId or populated; compare string forms
        const invFamilyId = investment.familyId ? investment.familyId.toString() : null;
        const actingFamilyId = familyId ? familyId.toString() : null;
        if (!invFamilyId || invFamilyId !== actingFamilyId) {
          throw new Error("Unauthorized to edit this investment");
        }
      }

      // Regular individual update: merge provided fields
      // Prevent overwriting immutable/ownership fields from incoming updates
      const safeUpdates = { ...updates };
      delete safeUpdates.userId; // do not allow changing creator
      delete safeUpdates.familyId; // do not allow changing family
      delete safeUpdates._id; // do not allow changing id

      // If FD/RD updates are present, recalculate maturity terms using the calculation services
      const fdCalcService = require("./fdCalculation.service");
      const rdCalcService = require("./rdCalculation.service");

      // Merge fd/rd updates carefully with existing stored terms
      if (safeUpdates.fd) {
        const fdUpdates = safeUpdates.fd;
        const terms = Object.assign({}, investment.fd ? investment.fd.toObject ? investment.fd.toObject() : investment.fd : {}, fdUpdates);
        // Validate required fields
        const principalAmount = terms.principalAmount;
        const interestRate = terms.interestRate;
        const tenureValue = terms.tenureValue;
        const tenureUnit = terms.tenureUnit;
        const compoundingFrequency = terms.compoundingFrequency;
        const startDate = terms.startDate || investment.purchaseDate;

        // perform recalculation (service will throw on invalid inputs)
        const calc = fdCalcService.calculate({
          principalAmount: Number(principalAmount),
          interestRate: Number(interestRate),
          tenureValue: Number(tenureValue),
          tenureUnit: String(tenureUnit).toLowerCase(),
          compoundingFrequency: String(compoundingFrequency).toLowerCase(),
          startDate: startDate
        });

        // assign normalized stored fields
        safeUpdates.fd = Object.assign({}, terms, {
          principalAmount: calc.principalAmount,
          interestRate: calc.interestRate,
          tenureValue: calc.tenureValue,
          tenureUnit: calc.tenureUnit,
          tenureMonths: calc.tenureMonths,
          compoundingFrequency: calc.compoundingFrequency,
          startDate: calc.startDate,
          maturityDate: calc.maturityDate,
          totalInterest: calc.totalInterest,
          maturityAmount: calc.maturityAmount,
          calculationVersion: calc.calculationVersion
        });

        // Keep top-level amountInvested/currentValue representative
        safeUpdates.amountInvested = Number(calc.principalAmount);
        safeUpdates.currentValue = Number(calc.maturityAmount);
      }

      if (safeUpdates.rd) {
        const rdUpdates = safeUpdates.rd;
        const terms = Object.assign({}, investment.rd ? investment.rd.toObject ? investment.rd.toObject() : investment.rd : {}, rdUpdates);
        const monthlyInstallment = terms.monthlyInstallment;
        const interestRate = terms.interestRate;
        const tenureValue = terms.tenureValue;
        const tenureUnit = terms.tenureUnit;
        const compoundingFrequency = terms.compoundingFrequency;
        const startDate = terms.startDate || investment.purchaseDate;
        const paidInstallments = Number(terms.paidInstallments || 0);

        const calc = rdCalcService.calculate({
          monthlyInstallment: Number(monthlyInstallment),
          interestRate: Number(interestRate),
          tenureValue: Number(tenureValue),
          tenureUnit: String(tenureUnit).toLowerCase(),
          compoundingFrequency: String(compoundingFrequency).toLowerCase(),
          startDate: startDate
        });

        const liveRD = rdCalcService.calculatePortfolioSnapshot({
          monthlyInstallment: Number(monthlyInstallment),
          interestRate: Number(interestRate),
          tenureValue: Number(tenureValue),
          tenureUnit: String(tenureUnit).toLowerCase(),
          compoundingFrequency: String(compoundingFrequency).toLowerCase(),
          startDate: startDate,
          paidInstallments,
          asOfDate: new Date()
        });

        safeUpdates.rd = Object.assign({}, terms, {
          monthlyInstallment: calc.monthlyInstallment,
          interestRate: calc.interestRate,
          tenureValue: calc.tenureValue,
          tenureUnit: calc.tenureUnit,
          tenureMonths: calc.tenureMonths,
          compoundingFrequency: calc.compoundingFrequency,
          startDate: calc.startDate,
          maturityDate: calc.maturityDate,
          totalInstallments: calc.totalInstallments,
          paidInstallments: liveRD.paidInstallments,
          totalDeposited: calc.totalDeposited,
          totalInterest: calc.totalInterest,
          maturityAmount: calc.maturityAmount,
          calculationVersion: calc.calculationVersion
        });

        safeUpdates.amountInvested = Number(Number(liveRD.amountInvested).toFixed(2));
        safeUpdates.currentValue = Number(Number(liveRD.currentValue).toFixed(2));
      }

      Object.assign(investment, safeUpdates);

      await investment.save();
      return investment.populate(["familyId", "userId"]);
    } catch (error) {
      throw new Error(`Failed to update investment: ${error.message}`);
    }
  }

  /**
   * Add a contribution entry for an investment (history record)
   * payload must include amountInvested (individual contribution) and currentValue (overall category value)
   * If currentValue is provided, update the referenced investment's currentValue to reflect the category total.
   */
  async addContribution(id, familyId, userId, payload) {
    try {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new Error("Invalid investment ID");
      }

      const investment = await Investment.findOne({
        _id: id,
        familyId,
        isDeleted: false
      });

      if (!investment) {
        throw new Error("Investment not found");
      }

      const amount = payload && payload.amountInvested != null ? Number(payload.amountInvested) : (payload && payload.amount != null ? Number(payload.amount) : null);
      if (amount == null || Number.isNaN(amount) || amount <= 0) {
        throw new Error("Invalid contribution amount");
      }

      // currentValue is optional for contributions; for Gold we'll compute it from grams
      const providedCurrentValue = payload && payload.currentValue != null ? Number(payload.currentValue) : null;

      const contributionPayload = {
        familyId: investment.familyId,
        userId: new mongoose.Types.ObjectId(userId),
        investmentName: investment.investmentName,
        category: investment.category,
        amountInvested: amount,
        currentValue: providedCurrentValue != null ? providedCurrentValue : 0,
        platform: investment.platform || null,
        frequency: investment.frequency || "OneTime",
        purchaseDate: payload.purchaseDate || new Date(),
        reminderEnabled: false,
        reminderDate: null,
        notes: payload.notes != null ? payload.notes : `Contribution by ${userId}`,
        status: investment.status || "ACTIVE"
      };

      // If parent is Gold, compute grams and snapshot the rate
      if (String(investment.category).toLowerCase() === "gold") {
        // determine purity: payload.gold.purity overrides parent
        const purity = (payload && payload.gold && payload.gold.purity) ? String(payload.gold.purity).toUpperCase() : (investment.gold && investment.gold.purity) ? investment.gold.purity : null;
        if (!purity) {
          throw new Error("Gold purity not specified for contribution and parent investment has no purity");
        }

        // fetch current rate
        const priceInfo = await goldPriceService.getGoldRate(purity, "INR");
        const rate = Number(priceInfo.ratePerGram);
        if (!rate || rate === 0) {
          throw new Error("Invalid gold rate returned");
        }

        const contributionGrams = Number(amount) / rate;

        contributionPayload.gold = {
          purity,
          ratePerGram: rate,
          weightGrams: contributionGrams,
          actualWeightGrams: payload && payload.gold && payload.gold.actualWeightGrams != null ? Number(payload.gold.actualWeightGrams) : null,
          currency: priceInfo.currency || "INR",
          rateTimestamp: new Date(priceInfo.timestamp),
          rateSource: priceInfo.source || "goldprice.dev",
          isEstimatedWeight: payload && payload.gold && payload.gold.actualWeightGrams != null ? false : true
        };

        // set contribution currentValue to computed metal value (amount should equal this but compute for consistency)
        contributionPayload.currentValue = Number((contributionGrams * rate).toFixed(2));
        // Link contribution to parent so grouping can distinguish it
        contributionPayload.recurringParentId = investment._id;
      } else {
        // Non-gold: if currentValue was not provided, default to amount invested
        if (providedCurrentValue == null) contributionPayload.currentValue = Number(amount);
      }

      // Save contribution (history) through the shared funded-investment lifecycle.
      const contributionFundingConfig = payload.fundingConfig || null;
      contributionPayload.fundingConfig = contributionFundingConfig;
      if (!contributionPayload.idempotencyKey && payload.idempotencyKey) {
        contributionPayload.idempotencyKey = payload.idempotencyKey;
      }
      contributionPayload.operationType = 'contribution';
      const contribution = await this.createInvestment(contributionPayload);

      // Update parent aggregates: amountInvested and gold weight if applicable
      if (String(investment.category).toUpperCase() === "RD") {
        const rdTerms = investment.rd || {};
        const monthlyInstallment = rdTerms.monthlyInstallment != null ? Number(rdTerms.monthlyInstallment) : Number(amount);
        const totalInstallments = Number(rdTerms.totalInstallments || rdTerms.tenureMonths || 0);
        const normalizedPaid = totalInstallments > 0 ? Math.min(totalInstallments, (Number(rdTerms.paidInstallments || 0) + 1)) : Math.max(0, Number(rdTerms.paidInstallments || 0) + 1);
        const snapshot = rdCalculationService.calculatePortfolioSnapshot({
          monthlyInstallment,
          interestRate: rdTerms.interestRate,
          tenureValue: rdTerms.tenureValue,
          tenureUnit: rdTerms.tenureUnit,
          compoundingFrequency: rdTerms.compoundingFrequency,
          startDate: rdTerms.startDate || investment.purchaseDate,
          paidInstallments: normalizedPaid,
          asOfDate: payload.purchaseDate || new Date()
        });

        investment.rd = { ...rdTerms, paidInstallments: normalizedPaid, totalInstallments: snapshot.totalInstallments || totalInstallments };
        investment.amountInvested = Number(Number(snapshot.amountInvested).toFixed(2));
        investment.currentValue = Number(Number(snapshot.currentValue).toFixed(2));
      } else if (String(investment.category).toUpperCase() === "PPF") {
        const existingContributions = Array.isArray(investment.contributions) ? investment.contributions : [];
        investment.contributions = [
          ...existingContributions,
          {
            amount: Number(amount),
            date: payload.purchaseDate || new Date()
          }
        ];

        const calc = investmentCalculationsService.calculatePPF({
          investmentDate: investment.investmentDate || investment.purchaseDate,
          contributions: investment.contributions.map((entry) => ({
            amount: Number(entry.amount || 0),
            date: entry.date || investment.investmentDate || investment.purchaseDate
          })),
          rateSnapshot: investment.rateSnapshot || { rate: Number(investment.interestRate || 0) },
          maturityDate: investment.maturityDate || new Date(new Date(investment.investmentDate || investment.purchaseDate).setFullYear(new Date(investment.investmentDate || investment.purchaseDate).getFullYear() + 15)),
          asOfDate: new Date()
        });

        investment.amountInvested = Number(calc.totalContributed);
        investment.currentValue = Number(calc.currentValue);
        investment.totalContributed = Number(calc.totalContributed);
        investment.interestEarned = Number(calc.interestEarned);
        investment.projectedMaturityValue = Number(calc.projectedMaturityValue);
        investment.maturityValue = Number(calc.projectedMaturityValue);
        investment.interestRate = Number(calc.rate);
      } else {
        investment.amountInvested = Number((Number(investment.amountInvested || 0) + Number(amount)).toFixed(2));

        if (String(investment.category).toLowerCase() === "gold") {
          const existingWeight = investment.gold && (investment.gold.actualWeightGrams != null ? Number(investment.gold.actualWeightGrams) : (investment.gold.weightGrams != null ? Number(investment.gold.weightGrams) : 0));
          const addedWeight = contributionPayload.gold.weightGrams || 0;
          const newWeight = existingWeight + Number(addedWeight);
          investment.gold = investment.gold || {};
          investment.gold.weightGrams = newWeight;
        }

        if (!(String(investment.category).toLowerCase() === "gold")) {
          if (providedCurrentValue != null) investment.currentValue = providedCurrentValue;
        }
      }

      await investment.save();

      return contribution.populate(["familyId", "userId"]);
    } catch (error) {
      throw new Error(`Failed to add contribution: ${error.message}`);
    }
  }

  async updateBalance(id, familyId, userId, updates) {
   try {
     if (!mongoose.Types.ObjectId.isValid(id)) {
       throw new Error("Invalid investment ID");
     }

     const investment = await Investment.findOne({
       _id: id,
       familyId,
       isDeleted: false
     });

     if (!investment) {
       throw new Error("Investment not found");
     }

     if (String(investment.category).toUpperCase() !== "SAVINGS_ACCOUNT") {
       throw new Error("Balance update is only supported for Savings Account investments");
     }

     const principalAmount = Number(investment.principalAmount ?? investment.amountInvested ?? 0);
     const interestRate = Number(investment.interestRate ?? investment.rateSnapshot?.rate ?? 0);
     const calculation = investmentCalculationsService.calculateSavingsAccount({
       principalAmount,
       interestRate,
       investmentDate: investment.investmentDate || investment.purchaseDate,
       balance: Number(updates.balance),
       asOfDate: new Date()
     });

     investment.currentValue = Number(calculation.currentValue);
     investment.interestEarned = Number(calculation.interestEarned);
     investment.lastUpdated = new Date();
     await investment.save();

     return investment.populate(["familyId", "userId"]);
   } catch (error) {
     throw new Error(`Failed to update savings balance: ${error.message}`);
   }
  }

  /**
   * Soft delete investment
   */
  async deleteInvestment(id, familyId, userId) {
    try {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new Error("Invalid investment ID");
      }

      const investment = await Investment.findOne({
        _id: id,
        familyId,
        isDeleted: false
      });

      if (!investment) {
        throw new Error("Investment not found");
      }

      // Only creator or owner or any family member can delete
      // Allow delete if the acting user is the creator OR belongs to the same family as the investment
      if (investment.userId.toString() !== userId.toString()) {
        const invFamilyId = investment.familyId ? investment.familyId.toString() : null;
        const actingFamilyId = familyId ? familyId.toString() : null;
        if (!invFamilyId || invFamilyId !== actingFamilyId) {
          throw new Error("Unauthorized to delete this investment");
        }
      }

      investment.isDeleted = true;
      await investment.save();

      await Investment.updateMany(
        { recurringParentId: investment._id, isDeleted: false },
        { $set: { isDeleted: true, status: "CLOSED" } }
      );

      const ledgerRepository = new FundingLedgerRepository();
      const consumptionEntries = await ledgerRepository.findByInvestmentReference({
        familyId,
        investmentId: String(investment._id)
      });

      for (const consumption of consumptionEntries) {
        if (consumption.entryType === 'FUNDING_CONSUMPTION') {
          await ledgerRepository.createEntry({
            entryId: `investment-delete-return-${String(consumption.entryId)}-${String(investment._id)}`,
            familyId: String(familyId),
            entryType: 'RETURNED_CASH',
            amountPaise: Number(consumption.amountPaise || 0),
            sourceId: consumption.sourceId,
            sourcePeriod: consumption.sourcePeriod,
            verifiedSourceStartDate: consumption.verifiedSourceStartDate,
            approvalTimestamp: new Date(),
            approvedBy: userId,
            relatedEntryIds: [String(consumption.entryId)],
            invalidatesEntryId: String(consumption.entryId),
            investmentId: String(investment._id),
            investmentReference: String(investment._id),
            recordedAt: new Date(),
            idempotencyKey: `investment-delete:${String(investment._id)}:${String(consumption.entryId)}`,
            auditNote: `Funding returned after investment deletion ${String(investment._id)}`
          });
        }
      }

      return { message: "Investment deleted successfully" };
    } catch (error) {
      throw new Error(`Failed to delete investment: ${error.message}`);
    }
  }

  /**
   * Calculate dashboard metrics
   */
  async getDashboardMetrics(familyId) {
    try {
      const investments = await Investment.find({
        familyId,
        status: "ACTIVE",
        isDeleted: false
      }).lean();

      // Pre-fetch gold rates per purity to avoid repeated network calls
      const goldInvestments = investments.filter((inv) => String(inv.category || "").toLowerCase() === "gold" && inv.gold && (inv.gold.actualWeightGrams != null || inv.gold.weightGrams != null));
      const puritySet = new Set();
      goldInvestments.forEach((g) => {
        if (g.gold && g.gold.purity) puritySet.add(String(g.gold.purity).toUpperCase());
      });

      const purityArray = Array.from(puritySet);
      const rateMap = new Map();
      if (purityArray.length > 0) {
        const promises = purityArray.map((p) =>
          goldPriceService.getGoldRate(p, "INR").then((r) => ({ p, rate: r.ratePerGram })).catch(() => ({ p, rate: null }))
        );
        const results = await Promise.all(promises);
        results.forEach((r) => rateMap.set(r.p, r.rate));
      }

      // Use only top-level investments for portfolio totals to avoid counting child contributions twice
      const topLevelInvestments = investments.filter((inv) => !inv.recurringParentId);

      const totalInvested = topLevelInvestments.reduce((sum, inv) => {
        const category = String(inv.category || "").toLowerCase();
        if (category === "rd" || inv.rd) {
          return sum + this.getRDPortfolioSnapshot(inv).amountInvested;
        }
        if (category === "postoffice") {
          try {
            const calc = postOfficeCalculationService.calculate(inv);
            return sum + (Number(calc.amountInvested || calc.totalContributed || inv.amountInvested || 0));
          } catch (e) {
            return sum + Number(inv.amountInvested || 0);
          }
        }
        return sum + Number(inv.amountInvested || 0);
      }, 0);

      const currentPortfolioValue = topLevelInvestments.reduce((sum, inv) => {
        const category = String(inv.category || "").toLowerCase();
        if (category === "rd" || inv.rd) {
          return sum + this.getRDPortfolioSnapshot(inv).currentValue;
        }
        if (category === "postoffice") {
          try {
            const calc = postOfficeCalculationService.calculate(inv);
            return sum + Number(calc.currentValue != null ? calc.currentValue : (inv.currentValue || 0));
          } catch (e) {
            return sum + Number(inv.currentValue || 0);
          }
        }
        if (category === "gold" && inv.gold) {
          const purity = String(inv.gold.purity || "24K").toUpperCase();
          const weight = (inv.gold.actualWeightGrams != null ? Number(inv.gold.actualWeightGrams) : (inv.gold.weightGrams != null ? Number(inv.gold.weightGrams) : 0));
          const rate = rateMap.has(purity) ? rateMap.get(purity) : null;
          if (rate && weight) return sum + Number((weight * rate).toFixed(2));
          return sum + Number(inv.currentValue || 0);
        }
        return sum + Number(inv.currentValue || 0);
      }, 0);

      const gain = currentPortfolioValue - totalInvested;
      const gainPercentage = totalInvested > 0 ? (gain / totalInvested) * 100 : 0;

      // Calculate monthly investments (safely handle missing/invalid dates)
      const currentMonth = new Date();
      currentMonth.setDate(1);
      currentMonth.setHours(0, 0, 0, 0);

      const previousMonth = new Date(currentMonth);
      previousMonth.setMonth(previousMonth.getMonth() - 1);

      // Helper to resolve a valid purchase/investment date
      const resolveDate = (inv) => {
        const raw = inv.purchaseDate || inv.investmentDate || inv.accountOpeningDate || null;
        if (!raw) return null;
        const d = new Date(raw);
        return isNaN(d.getTime()) ? null : d;
      };

      // Compute monthly invested as: sum of child contributions made this month + sum of top-level investments created this month
      const contributionsThisMonth = investments.filter((inv) => {
        if (!inv.recurringParentId) return false;
        const dt = resolveDate(inv);
        return dt && dt >= currentMonth;
      });
      const contributionsInvested = contributionsThisMonth.reduce((s, inv) => s + Number(inv.amountInvested || 0), 0);
      const contributionsCurrentValue = contributionsThisMonth.reduce((s, inv) => s + Number(inv.currentValue || 0), 0);

      const topLevelThisMonth = topLevelInvestments.filter((inv) => {
        const dt = resolveDate(inv);
        return dt && dt >= currentMonth;
      });

      const topLevelInvestedThisMonth = topLevelThisMonth.reduce((s, inv) => {
        const category = String(inv.category || "").toLowerCase();
        if (category === "rd" || inv.rd) {
          return s + this.getRDPortfolioSnapshot(inv).amountInvested;
        }
        return s + Number(inv.amountInvested || 0);
      }, 0);

      const topLevelCurrentThisMonth = topLevelThisMonth.reduce((s, inv) => {
        const category = String(inv.category || "").toLowerCase();
        if (category === "rd" || inv.rd) {
          return s + this.getRDPortfolioSnapshot(inv).currentValue;
        }
        if (category === "gold" && inv.gold) {
          const purity = String(inv.gold.purity || "24K").toUpperCase();
          const weight = (inv.gold.actualWeightGrams != null ? Number(inv.gold.actualWeightGrams) : (inv.gold.weightGrams != null ? Number(inv.gold.weightGrams) : 0));
          const rate = rateMap.has(purity) ? rateMap.get(purity) : null;
          if (rate && weight) return s + Number((weight * rate).toFixed(2));
          return s + Number(inv.currentValue || 0);
        }
        return s + Number(inv.currentValue || 0);
      }, 0);

      const monthlyInvested = contributionsInvested + topLevelInvestedThisMonth;
      const thisMonthCurrentValue = contributionsCurrentValue + topLevelCurrentThisMonth;

      const thisMonthGain = thisMonthCurrentValue - monthlyInvested;
      const thisMonthGainPercentage = monthlyInvested > 0 ? (thisMonthGain / monthlyInvested) * 100 : 0;

      // Previous month invested: same logic but for previous month range
      const contributionsPrevMonth = investments.filter((inv) => {
        if (!inv.recurringParentId) return false;
        const dt = resolveDate(inv);
        return dt && dt >= previousMonth && dt < currentMonth;
      });
      const contributionsPrevInvested = contributionsPrevMonth.reduce((s, inv) => s + Number(inv.amountInvested || 0), 0);

      const topLevelPrevMonth = topLevelInvestments.filter((inv) => {
        const dt = resolveDate(inv);
        return dt && dt >= previousMonth && dt < currentMonth;
      });
      const topLevelPrevInvested = topLevelPrevMonth.reduce((s, inv) => {
        const category = String(inv.category || "").toLowerCase();
        if (category === "rd" || inv.rd) {
          return s + this.getRDPortfolioSnapshot(inv).amountInvested;
        }
        return s + Number(inv.amountInvested || 0);
      }, 0);

      const previousMonthInvested = contributionsPrevInvested + topLevelPrevInvested;

      const monthlyComparisonPercentage = previousMonthInvested > 0
        ? ((monthlyInvested - previousMonthInvested) / previousMonthInvested) * 100
        : monthlyInvested > 0
          ? 100
          : 0;

      return {
        totalInvested,
        currentPortfolioValue,
        gain,
        gainPercentage: parseFloat(gainPercentage.toFixed(2)),
        monthlyInvested,
        thisMonthCurrentValue,
        thisMonthGain,
        thisMonthGainPercentage: parseFloat(thisMonthGainPercentage.toFixed(2)),
        previousMonthInvested,
        monthlyComparisonPercentage: parseFloat(monthlyComparisonPercentage.toFixed(2)),
        totalInvestments: investments.length
      };
    } catch (error) {
      throw new Error(`Failed to calculate dashboard metrics: ${error.message}`);
    }
  }

  /**
   * Get allocation by category
   */
  async getAllocation(familyId) {
    try {
      const investments = await Investment.find({
        familyId,
        status: "ACTIVE",
        isDeleted: false
      }).lean();

      // Consider only top-level investments (exclude child recurring contributions) to avoid double-counting
      const topLevelInvestments = investments.filter((inv) => !inv.recurringParentId);

      // Pre-fetch gold rates for allocation calculation
      const goldInvestments = topLevelInvestments.filter((inv) => String(inv.category || "").toLowerCase() === "gold" && inv.gold && (inv.gold.actualWeightGrams != null || inv.gold.weightGrams != null));
      const puritySet = new Set();
      goldInvestments.forEach((g) => {
        if (g.gold && g.gold.purity) puritySet.add(String(g.gold.purity).toUpperCase());
      });

      const purityArray = Array.from(puritySet);
      const rateMap = new Map();
      if (purityArray.length > 0) {
        const promises = purityArray.map((p) =>
          goldPriceService.getGoldRate(p, "INR").then((r) => ({ p, rate: r.ratePerGram })).catch(() => ({ p, rate: null }))
        );
        const results = await Promise.all(promises);
        results.forEach((r) => rateMap.set(r.p, r.rate));
      }

      const allocation = {};
      // Use top-level investments for allocation
      topLevelInvestments.forEach((inv) => {
        if (!allocation[inv.category]) {
          allocation[inv.category] = 0;
        }

        const category = String(inv.category || "").toLowerCase();
        let categoryValue = 0;
        if (category === "rd" || inv.rd) {
          categoryValue = this.getRDPortfolioSnapshot(inv).currentValue;
        } else if (category === "postoffice") {
          try {
            const calc = postOfficeCalculationService.calculate(inv);
            categoryValue = Number(calc.currentValue != null ? calc.currentValue : (inv.currentValue || 0));
          } catch (e) {
            categoryValue = Number(inv.currentValue || 0);
          }
        } else if (category === "gold" && inv.gold) {
          const purity = String(inv.gold.purity || "24K").toUpperCase();
          const weight = (inv.gold.actualWeightGrams != null ? Number(inv.gold.actualWeightGrams) : (inv.gold.weightGrams != null ? Number(inv.gold.weightGrams) : 0));
          const rate = rateMap.has(purity) ? rateMap.get(purity) : null;
          categoryValue = (rate && weight) ? Number((weight * rate).toFixed(2)) : Number(inv.currentValue || 0);
        } else {
          categoryValue = Number(inv.currentValue || 0);
        }

        allocation[inv.category] += categoryValue;
      });

      const totalValue = Object.values(allocation).reduce((sum, val) => sum + val, 0);
      const categoryActiveMap = await this.getCategoryStateMap(familyId);
      const allocationArray = Object.entries(allocation).map(([category, amount]) => ({
        category,
        amount,
        active: categoryActiveMap.has(category) ? categoryActiveMap.get(category) : true,
        percentage: totalValue > 0 ? parseFloat(((amount / totalValue) * 100).toFixed(2)) : 0
      }));

      return allocationArray.sort((a, b) => b.amount - a.amount);
    } catch (error) {
      throw new Error(`Failed to calculate allocation: ${error.message}`);
    }
  }

  /**
   * Get monthly trend
   */
  async getMonthlyTrend(familyId, months = 12, debug = false) {
    try {
      const investments = await Investment.find({
        familyId,
        isDeleted: false
      }).lean();

      const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

      const monthsNum = Number(months) || 12;
      const monthData = {};
      const monthRanges = []; // { key, start, end }

      // End at start of current month
      const endDate = new Date();
      endDate.setDate(1);
      endDate.setHours(0, 0, 0, 0);

      // Build month ranges for the requested months (oldest -> newest)
      for (let i = monthsNum - 1; i >= 0; i--) {
        const d = new Date(endDate);
        d.setMonth(d.getMonth() - i);
        const year = d.getFullYear();
        const monthIdx = d.getMonth();
        const key = `${monthNames[monthIdx]} ${year}`;
        const start = new Date(d);
        start.setDate(1);
        start.setHours(0, 0, 0, 0);
        const end = new Date(start);
        end.setMonth(end.getMonth() + 1);
        monthRanges.push({ key, start, end });
        monthData[key] = 0;
      }

      // If debug, collect contributors per month
      const contributorsMap = {}; // key -> array
      if (debug) {
        monthRanges.forEach((r) => { contributorsMap[r.key] = []; });
      }

      // Aggregate investments into the correct month range using dashboard semantics
      investments.forEach((inv) => {
        // exclude child contributions to match dashboard totals
        if (inv.recurringParentId) return;

        const rawDate = inv.purchaseDate || inv.investmentDate || inv.accountOpeningDate || null;
        if (!rawDate) return; // skip if no date available
        const purchaseDate = new Date(rawDate);
        if (isNaN(purchaseDate.getTime())) return; // invalid date

        // find the matching range
        for (const range of monthRanges) {
          if (purchaseDate >= range.start && purchaseDate < range.end) {
            const category = String(inv.category || "").toLowerCase();
            let resolvedAmount = 0;

            if (category === "rd" || inv.rd) {
              // use RD snapshot amountInvested consistent with dashboard
              resolvedAmount = this.getRDPortfolioSnapshot(inv, range.end).amountInvested;
            } else if (category === "postoffice") {
              // use post office calculation when possible
              try {
                const calc = postOfficeCalculationService.calculate(inv);
                resolvedAmount = Number(calc.amountInvested != null ? calc.amountInvested : (calc.totalContributed != null ? calc.totalContributed : inv.amountInvested || 0));
              } catch (e) {
                resolvedAmount = Number(inv.amountInvested || 0);
              }
            } else {
              // other categories use stored amountInvested
              resolvedAmount = Number(inv.amountInvested || 0);
            }

            monthData[range.key] += resolvedAmount;
            if (debug) {
              contributorsMap[range.key].push({
                _id: inv._id,
                investmentName: inv.investmentName,
                category: inv.category,
                amount: resolvedAmount,
                recurringParentId: inv.recurringParentId || null
              });
            }
            break;
          }
        }
      });

      // Return in chronological order (oldest -> newest)
      const trend = monthRanges.map((r) => {
        const entry = { month: r.key, amount: monthData[r.key] };
        if (debug) entry.contributors = contributorsMap[r.key] || [];
        return entry;
      });

      return trend;
    } catch (error) {
      throw new Error(`Failed to calculate monthly trend: ${error.message}`);
    }
  }

  /**
   * Return the invested amount for the most recent month in the months window,
   * counting only top-level investments (exclude child contributions with recurringParentId)
   */
  async getMonthlyInvestedAmount(familyId, months = 12) {
    try {
      const investments = await Investment.find({ familyId, isDeleted: false }).lean();

      const monthsNum = Number(months) || 12;
      const endDate = new Date();
      endDate.setDate(1);
      endDate.setHours(0, 0, 0, 0);

      // Build month ranges same as getMonthlyTrend (oldest -> newest)
      const monthNames = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
      const monthRanges = [];
      for (let i = monthsNum - 1; i >= 0; i--) {
        const d = new Date(endDate);
        d.setMonth(d.getMonth() - i);
        const start = new Date(d);
        start.setDate(1);
        start.setHours(0,0,0,0);
        const end = new Date(start);
        end.setMonth(end.getMonth() + 1);
        monthRanges.push({ start, end, key: `${monthNames[start.getMonth()]} ${start.getFullYear()}` });
      }

      // Take the most recent range (last element)
      const lastRange = monthRanges[monthRanges.length - 1];
      const recentStart = lastRange.start;
      const recentEnd = lastRange.end;

      let sum = 0;
      investments.forEach((inv) => {
        if (inv.recurringParentId) return; // skip child contributions (top-level only)
        const raw = inv.purchaseDate || inv.investmentDate || inv.accountOpeningDate || null;
        if (!raw) return;
        const dt = new Date(raw);
        if (isNaN(dt.getTime())) return;
        if (dt >= recentStart && dt < recentEnd) {
          const category = String(inv.category || "").toLowerCase();
          let value = 0;
          if (category === "rd" || inv.rd) {
            value = this.getRDPortfolioSnapshot(inv, recentEnd).amountInvested;
          } else if (category === "postoffice") {
            try {
              const calc = postOfficeCalculationService.calculate(inv);
              value = Number(calc.amountInvested != null ? calc.amountInvested : (calc.totalContributed != null ? calc.totalContributed : inv.amountInvested || 0));
            } catch (e) {
              value = Number(inv.amountInvested || 0);
            }
          } else {
            value = Number(inv.amountInvested || 0);
          }

          sum += Number(value || 0);
        }
      });

      const label = lastRange.key;
      return { month: label, amount: sum };
    } catch (error) {
      throw new Error(`Failed to calculate monthly invested amount: ${error.message}`);
    }
  }

  /**
   * Get recent investments
   */
  async getRecentInvestments(familyId, limit = 10) {
    try {
      const investments = await Investment.find({
        familyId,
        isDeleted: false
      })
        .sort({ createdAt: -1 })
        .limit(limit)
        .populate("userId", "name email")
        .lean();

      return investments;
    } catch (error) {
      throw new Error(`Failed to fetch recent investments: ${error.message}`);
    }
  }

  /**
   * Get upcoming reminders
   */
  async getUpcomingReminders(familyId) {
    try {
      const today = this._normalizeDate(new Date());

      const investments = await Investment.find({
        familyId,
        reminderEnabled: true,
        status: "ACTIVE",
        isDeleted: false
      })
        .populate("userId", "name email")
        .lean();

      const upcoming = investments
        .map((inv) => {
          const nextReminderDate = this._computeNextReminderDate(inv);
          return nextReminderDate
            ? {
                _id: inv._id,
                investmentName: inv.investmentName,
                reminderDate: nextReminderDate,
                frequency: inv.frequency,
                amountInvested: inv.amountInvested,
                currentValue: inv.currentValue
              }
            : null;
        })
        .filter(Boolean)
        .filter((item) => item.reminderDate >= today)
        .sort((a, b) => new Date(a.reminderDate) - new Date(b.reminderDate));

      return upcoming;
    } catch (error) {
      throw new Error(`Failed to fetch upcoming reminders: ${error.message}`);
    }
  }

  /**
   * Get statistics
   */
  async getStatistics(familyId) {
    try {
      const investments = await Investment.find({
        familyId,
        isDeleted: false
      }).lean();

      // Category counts
      const categoryCounts = {};
      const platformCounts = {};
      const frequencyCounts = {};
      let gainCount = 0;
      let lossCount = 0;

      investments.forEach((inv) => {
        // Category counts
        categoryCounts[inv.category] = (categoryCounts[inv.category] || 0) + 1;

        // Platform counts
        if (inv.platform) {
          platformCounts[inv.platform] = (platformCounts[inv.platform] || 0) + 1;
        }

        // Frequency counts
        frequencyCounts[inv.frequency] = (frequencyCounts[inv.frequency] || 0) + 1;

        // Gain/Loss summary
        const gain = inv.currentValue - inv.amountInvested;
        if (gain > 0) {
          gainCount++;
        } else if (gain < 0) {
          lossCount++;
        }
      });

      return {
        categoryCounts,
        platformCounts,
        frequencyCounts,
        gainLossSummary: {
          gainCount,
          lossCount,
          noChangeCount: investments.length - gainCount - lossCount
        }
      };
    } catch (error) {
      throw new Error(`Failed to fetch statistics: ${error.message}`);
    }
  }

  /**
   * Duplicate investment
   */
  async duplicateInvestment(id, familyId, userId, fundingOptions = {}) {
    try {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new Error("Invalid investment ID");
      }

      const investment = await Investment.findOne({
        _id: id,
        familyId,
        isDeleted: false
      });

      if (!investment) {
        throw new Error("Investment not found");
      }

      const duplicatePayload = {
        ...investment.toObject(),
        _id: undefined,
        createdAt: undefined,
        updatedAt: undefined,
        investmentName: `${investment.investmentName} (Copy)`,
        userId: new mongoose.Types.ObjectId(userId),
        operationType: 'duplicate',
        fundingConfig: fundingOptions && fundingOptions.fundingConfig ? fundingOptions.fundingConfig : null,
        idempotencyKey: fundingOptions && fundingOptions.idempotencyKey ? fundingOptions.idempotencyKey : null
      };

      return await this.createInvestment(duplicatePayload);
    } catch (error) {
      throw new Error(`Failed to duplicate investment: ${error.message}`);
    }
  }

  /**
   * Get investments that need reminder today
   */
  async getInvestmentsNeedingReminderToday() {
    try {
      const today = this._normalizeDate(new Date());

      const investments = await Investment.find({
        reminderEnabled: true,
        reminderDate: { $lte: today },
        status: "ACTIVE",
        isDeleted: false
      }).populate("userId", "name email");

      return investments;
    } catch (error) {
      throw new Error(`Failed to fetch reminder investments: ${error.message}`);
    }
  }

  /**
   * Generate a portfolio snapshot for an RD investment using rdCalculationService
   * Falls back to stored amountInvested/currentValue when terms are missing or calculation fails
   */
  getRDPortfolioSnapshot(investment, asOfDate = new Date()) {
    try {
      const rd = investment.rd || {};
      const monthlyInstallment = rd.monthlyInstallment != null ? Number(rd.monthlyInstallment) : (investment.amountInvested != null ? Number(investment.amountInvested) : null);
      const interestRate = rd.interestRate != null ? rd.interestRate : investment.rd && investment.rd.interestRate;
      const tenureValue = rd.tenureValue != null ? rd.tenureValue : investment.rd && investment.rd.tenureValue;
      const tenureUnit = rd.tenureUnit || (investment.rd && investment.rd.tenureUnit);
      const compoundingFrequency = rd.compoundingFrequency || (investment.rd && investment.rd.compoundingFrequency) || "monthly";
      const startDate = rd.startDate || investment.purchaseDate;
      const paidInstallments = rd.paidInstallments != null ? Number(rd.paidInstallments) : (rd.paidInstallments == null ? null : Number(rd.paidInstallments));

      // If critical inputs are missing, return stored values
      if (monthlyInstallment == null || interestRate == null || tenureValue == null || !tenureUnit) {
        return {
          amountInvested: Number(investment.amountInvested || 0),
          currentValue: Number(investment.currentValue || 0)
        };
      }

      const snapshot = rdCalculationService.calculatePortfolioSnapshot({
        monthlyInstallment: Number(monthlyInstallment),
        interestRate: Number(interestRate),
        tenureValue: Number(tenureValue),
        tenureUnit: String(tenureUnit).toLowerCase(),
        compoundingFrequency: String(compoundingFrequency).toLowerCase(),
        startDate: startDate,
        paidInstallments: paidInstallments,
        asOfDate
      });

      return {
        amountInvested: Number(snapshot.amountInvested || 0),
        currentValue: Number(snapshot.currentValue || 0),
        snapshot
      };
    } catch (err) {
      // On failure, fall back to stored fields
      return {
        amountInvested: Number(investment.amountInvested || 0),
        currentValue: Number(investment.currentValue || 0)
      };
    }
  }
}

module.exports = new InvestmentService();
