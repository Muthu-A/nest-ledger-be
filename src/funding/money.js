function isSafeInteger(value) {
  return Number.isSafeInteger(value);
}

function rejectInvalidMoney(value, { allowZero = true } = {}) {
  if (value === null || value === undefined || value === '') {
    throw new Error('Money value is required');
  }

  let trimmed = value;
  if (typeof value === 'string') {
    tri             = value.trim();
    if (!trimmed) {
      throw new Error('Money value is required');
    }

    if (/^(?:[-+]?Infinity|NaN)$/i.test(trimmed)) {
      throw new Error('Money value must be finite');
    }

    if (!/^[-+]?\d+(\.\d+)?$/.test(trimmed)) {
      throw new Error('Malformed money value');
    }
  }

  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new Error('Money value must be finite');
  }

  if (numeric < 0) {
    throw new Error('Money value cannot be negative');
  }

  if (typeof value === 'string') {
    const decimalPlaces = (trimmed.split('.')[1] || '').length;
    if (decimalPlaces > 2) {
      throw new Error('Money value cannot have more than two decimal places');
    }
  }

  if (!allowZero && numeric === 0) {
    throw new Error('Money value must be greater than zero');
  }

  return numeric;
}

function toPaisa(value, { allowZero = true } = {}) {
  const numeric = rejectInvalidMoney(value, { allowZero });
  const paise = Math.round(numeric * 100);
  if (!isSafeInteger(paise)) {
    throw new Error('Money value exceeds safe integer range');
  }
  return paise;
}

function rejectInvalidPaisa(value, { allowZero = true } = {}) {
  if (!Number.isInteger(value)) {
    throw new Error('Paisa value must be an integer');
  }
  if (!isSafeInteger(value)) {
    throw new Error('Paisa value exceeds safe integer range');
  }
  if (value < 0) {
    throw new Error('Paisa value cannot be negative');
  }
  if (!allowZero && value === 0) {
    throw new Error('Paisa value must be greater than zero');
  }
  return value;
}

function paiseToDecimal(paise) {
  rejectInvalidPaisa(paise, { allowZero: true });
  return Number((paise / 100).toFixed(2));
}

module.exports = {
  isSafeInteger,
  rejectInvalidMoney,
  toPaisa,
  rejectInvalidPaisa,
  paiseToDecimal
};
