function calculateNextPurchaseDate(date, frequency) {
  const current = new Date(date);
  switch (frequency) {
    case "daily":
    case "Daily":
      current.setDate(current.getDate() + 1);
      break;
    case "weekly":
    case "Weekly":
      current.setDate(current.getDate() + 7);
      break;
    case "monthly":
    case "Monthly":
      current.setMonth(current.getMonth() + 1);
      break;
    case "quarterly":
    case "Quarterly":
      current.setMonth(current.getMonth() + 3);
      break;
    case "halfyearly":
    case "HalfYearly":
      current.setMonth(current.getMonth() + 6);
      break;
    case "yearly":
    case "Yearly":
      current.setFullYear(current.getFullYear() + 1);
      break;
    default:
      return null;
  }
  return current;
}

function getRecurringCycleKey(date, frequency) {
  const d = new Date(date);
  if (frequency === "monthly" || frequency === "Monthly") {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }
  if (frequency === "yearly" || frequency === "Yearly") {
    return `${d.getFullYear()}`;
  }
  // Fallback to date precision yyyy-mm-dd
  return d.toISOString().slice(0, 10);
}

module.exports = {
  calculateNextPurchaseDate,
  getRecurringCycleKey
};
