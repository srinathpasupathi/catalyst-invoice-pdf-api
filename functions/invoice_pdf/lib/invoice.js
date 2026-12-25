'use strict';

// Pure business logic: no Catalyst and no I/O. All money is held in integer
// minor units (cents, paise). BigInt keeps the products exact.

const crypto = require('node:crypto');

// Only currencies listed here are accepted, because a wrong number of decimals
// prints a wrong amount. Add a code together with its ISO 4217 minor unit.
const CURRENCY_DIGITS = Object.freeze({
  AED: 2, AUD: 2, BHD: 3, BRL: 2, CAD: 2, CHF: 2, CLP: 0, DKK: 2, EUR: 2, GBP: 2,
  INR: 2, JOD: 3, JPY: 0, KRW: 0, KWD: 3, MXN: 2, NOK: 2, NZD: 2, OMR: 3, SAR: 2,
  SEK: 2, SGD: 2, TND: 3, USD: 2, VND: 0, ZAR: 2
});

const MAX_LINES = 200;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

// Upper case only, so INV-1 and inv-1 can't become two invoices. There is no
// quote or backslash in the set, so a valid number is also safe inside ZCQL.
const INVOICE_NUMBER = /^[A-Z0-9][A-Z0-9/._-]{0,49}$/;

class InvoiceError extends Error {
  constructor(problems) {
    super('The invoice is not valid.');
    this.name = 'InvoiceError';
    this.problems = problems;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRealDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** '1.25' with 3 places becomes 1250n. Returns null when it doesn't fit. */
function scaleDecimal(value, places) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const match = /^(\d{1,9})(?:\.(\d+))?$/.exec(String(value));
  if (!match) return null;
  const fraction = (match[2] || '').replace(/0+$/, '');
  if (fraction.length > places) return null;
  return BigInt(match[1] + fraction.padEnd(places, '0'));
}

/** Division for values that are zero or more. A half rounds up. */
function divideRoundHalfUp(numerator, denominator) {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** 125050 in USD becomes '1,250.50'. */
function formatMinor(minor, currency) {
  const digits = CURRENCY_DIGITS[currency];
  const text = String(minor).padStart(digits + 1, '0');
  const whole = digits ? text.slice(0, -digits) : text;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return digits ? `${grouped}.${text.slice(-digits)}` : grouped;
}

/** 82500n with 4 places becomes '8.25'. */
function formatScaled(value, places) {
  const text = String(value).padStart(places + 1, '0');
  const fraction = text.slice(-places).replace(/0+$/, '');
  return text.slice(0, -places) + (fraction ? `.${fraction}` : '');
}

function validateInvoice(input) {
  const problems = [];
  const fail = (path, message) => problems.push({ path, message });

  function onlyKeys(value, allowed, path) {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) fail(path ? `${path}.${key}` : key, 'is not a known field');
    }
  }

  function text(value, path, max, { required = true, multiline = false } = {}) {
    if (value === undefined && !required) return null;
    if (typeof value !== 'string' || value.trim() === '') {
      fail(path, 'must be a non-empty string');
      return null;
    }
    const clean = value.replace(/\r\n/g, '\n').trim();
    if (clean.length > max) fail(path, `must be ${max} characters or fewer`);
    const control = multiline ? /[\u0000-\u0009\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
    if (control.test(clean) || !clean.isWellFormed()) fail(path, 'contains characters that are not allowed');
    return clean;
  }

  function party(value, path) {
    if (!isPlainObject(value)) {
      fail(path, 'must be an object');
      return null;
    }
    onlyKeys(value, ['name', 'addressLines', 'taxId'], path);
    const address = value.addressLines === undefined ? [] : value.addressLines;
    if (!Array.isArray(address) || address.length > 6) fail(`${path}.addressLines`, 'must be an array of up to 6 strings');
    return {
      name: text(value.name, `${path}.name`, 200),
      addressLines: Array.isArray(address)
        ? address.slice(0, 6).map((line, i) => text(line, `${path}.addressLines[${i}]`, 200))
        : [],
      taxId: text(value.taxId, `${path}.taxId`, 50, { required: false })
    };
  }

  if (!isPlainObject(input)) throw new InvoiceError([{ path: '', message: 'must be a JSON object' }]);
  onlyKeys(input, ['number', 'issueDate', 'dueDate', 'currency', 'seller', 'buyer', 'lines', 'notes'], '');

  if (typeof input.number !== 'string' || !INVOICE_NUMBER.test(input.number)) {
    fail('number', 'must be 1 to 50 characters: A-Z, 0-9, slash, dot, underscore or hyphen, starting with a letter or digit');
  }
  if (!isRealDate(input.issueDate)) fail('issueDate', 'must be a real date as YYYY-MM-DD');
  if (input.dueDate !== undefined) {
    if (!isRealDate(input.dueDate)) fail('dueDate', 'must be a real date as YYYY-MM-DD');
    else if (isRealDate(input.issueDate) && input.dueDate < input.issueDate) fail('dueDate', 'must not be before issueDate');
  }
  if (typeof input.currency !== 'string' || !Object.hasOwn(CURRENCY_DIGITS, input.currency)) {
    fail('currency', `must be one of ${Object.keys(CURRENCY_DIGITS).join(', ')}`);
  }

  const seller = party(input.seller, 'seller');
  const buyer = party(input.buyer, 'buyer');

  const lines = [];
  if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > MAX_LINES) {
    fail('lines', `must be an array of 1 to ${MAX_LINES} lines`);
  } else {
    input.lines.forEach((line, i) => {
      const path = `lines[${i}]`;
      if (!isPlainObject(line)) {
        fail(path, 'must be an object');
        return;
      }
      onlyKeys(line, ['description', 'quantity', 'unitPriceMinor', 'taxRatePercent'], path);
      const quantity = scaleDecimal(line.quantity, 3);
      if (quantity === null || quantity === 0n) fail(`${path}.quantity`, 'must be more than 0, with at most 3 decimals');
      if (!Number.isSafeInteger(line.unitPriceMinor) || line.unitPriceMinor < 0) {
        fail(`${path}.unitPriceMinor`, 'must be a whole number of minor units, 0 or more (12.50 USD is 1250)');
      }
      const rate = scaleDecimal(line.taxRatePercent, 4);
      if (rate === null || rate > 1000000n) fail(`${path}.taxRatePercent`, 'must be 0 to 100, with at most 4 decimals');
      lines.push({
        description: text(line.description, `${path}.description`, 500),
        quantityMilli: String(quantity),
        unitPriceMinor: line.unitPriceMinor,
        taxRateScaled: String(rate)
      });
    });
  }
  const notes = text(input.notes, 'notes', 2000, { required: false, multiline: true });

  if (problems.length) throw new InvoiceError(problems);
  return {
    number: input.number,
    issueDate: input.issueDate,
    dueDate: input.dueDate === undefined ? null : input.dueDate,
    currency: input.currency,
    seller,
    buyer,
    lines,
    notes
  };
}

/**
 * Rounding rules, in order:
 *   1. each line net is rounded to a minor unit
 *   2. tax is worked out once per tax rate, on the sum of that rate's lines
 */
function calculateTotals(invoice) {
  const groups = new Map();
  let subtotal = 0n;
  const lineNets = invoice.lines.map((line) => {
    const net = divideRoundHalfUp(BigInt(line.unitPriceMinor) * BigInt(line.quantityMilli), 1000n);
    subtotal += net;
    groups.set(line.taxRateScaled, (groups.get(line.taxRateScaled) || 0n) + net);
    return net;
  });
  let tax = 0n;
  const taxes = [...groups]
    .sort(([a], [b]) => Number(BigInt(a) - BigInt(b)))
    .map(([rate, base]) => {
      const amount = divideRoundHalfUp(base * BigInt(rate), 1000000n);
      tax += amount;
      return { ratePercent: formatScaled(BigInt(rate), 4), base, amount };
    });
  const total = subtotal + tax;
  if (total > MAX_SAFE) throw new InvoiceError([{ path: 'lines', message: 'add up to more than this service can store exactly' }]);
  return {
    lineNetsMinor: lineNets.map(Number),
    subtotalMinor: Number(subtotal),
    taxes: taxes.map((t) => ({ ratePercent: t.ratePercent, baseMinor: Number(t.base), taxMinor: Number(t.amount) })),
    taxMinor: Number(tax),
    totalMinor: Number(total)
  };
}

/** Same invoice, same hash. validateInvoice fixes the key order and the number format. */
function contentHash(invoice) {
  return crypto.createHash('sha256').update(JSON.stringify(invoice)).digest('hex');
}

module.exports = {
  CURRENCY_DIGITS, INVOICE_NUMBER, InvoiceError,
  validateInvoice, calculateTotals, contentHash, formatMinor, formatScaled
};
