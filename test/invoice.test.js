'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateInvoice, calculateTotals, contentHash, formatMinor, formatScaled, InvoiceError } =
  require('../functions/invoice_pdf/lib/invoice');
const { sampleInvoice } = require('./helpers');

const totalsFor = (lines, changes = {}) => calculateTotals(validateInvoice(sampleInvoice({ ...changes, lines })));
const line = (quantity, unitPriceMinor, taxRatePercent = 0) => ({ description: 'Item', quantity, unitPriceMinor, taxRatePercent });

function problemPaths(input) {
  try {
    validateInvoice(input);
  } catch (error) {
    assert.ok(error instanceof InvoiceError);
    return error.problems.map((p) => p.path);
  }
  return [];
}

test('adds up the sample invoice', () => {
  const totals = calculateTotals(validateInvoice(sampleInvoice()));
  assert.deepEqual(totals.lineNetsMinor, [60000, 5997, 1200]);
  assert.equal(totals.subtotalMinor, 67197);
  // 65997 at 8.25% is 5444.7525
  assert.deepEqual(totals.taxes, [
    { ratePercent: '0', baseMinor: 1200, taxMinor: 0 },
    { ratePercent: '8.25', baseMinor: 65997, taxMinor: 5445 }
  ]);
  assert.equal(totals.totalMinor, 72642);
});

test('stays exact where floating point does not', () => {
  // 1.005 * 100 is 100.49999999999999 in floating point.
  assert.deepEqual(totalsFor([line(1.005, 100)]).lineNetsMinor, [101]);
  assert.equal(totalsFor([line(0.1, 3), line(0.2, 3)]).subtotalMinor, 1);
});

test('rounds tax once per rate, not once per line', () => {
  // Per line this would be 3 x round(33.3), which is 99.
  const totals = totalsFor([line(1, 333, 10), line(1, 333, 10), line(1, 333, 10)]);
  assert.equal(totals.taxMinor, 100);
});

test('refuses a total that a JavaScript number cannot hold exactly', () => {
  assert.throws(() => totalsFor([line(2, Number.MAX_SAFE_INTEGER)]), InvoiceError);
});

test('formats currencies with 0, 2 and 3 decimals', () => {
  assert.equal(formatMinor(123456789, 'USD'), '1,234,567.89');
  assert.equal(formatMinor(5, 'USD'), '0.05');
  assert.equal(formatMinor(1500, 'JPY'), '1,500');
  assert.equal(formatMinor(1500, 'KWD'), '1.500');
  assert.equal(formatScaled(82500n, 4), '8.25');
  assert.equal(formatScaled(0n, 4), '0');
});

test('rejects amounts that are not whole minor units', () => {
  for (const price of [12.5, '1250', -1, NaN, null, 2 ** 53]) {
    assert.deepEqual(problemPaths(sampleInvoice({ lines: [line(1, price)] })), ['lines[0].unitPriceMinor'], String(price));
  }
});

test('rejects bad quantities and tax rates', () => {
  for (const quantity of [0, -1, 1.2345, 1e21, 'two', null]) {
    assert.deepEqual(problemPaths(sampleInvoice({ lines: [line(quantity, 100)] })), ['lines[0].quantity'], String(quantity));
  }
  for (const rate of [-1, 100.1, 8.12345, undefined]) {
    assert.deepEqual(problemPaths(sampleInvoice({ lines: [{ description: 'x', quantity: 1, unitPriceMinor: 1, taxRatePercent: rate }] })),
      ['lines[0].taxRatePercent'], String(rate));
  }
});

test('rejects unknown fields, so a discount is never ignored silently', () => {
  assert.deepEqual(problemPaths(sampleInvoice({ discount: 10 })), ['discount']);
  assert.deepEqual(problemPaths(sampleInvoice({ lines: [{ ...line(1, 100), discount: 5 }] })), ['lines[0].discount']);
});

test('rejects dates that do not exist and a due date before the issue date', () => {
  assert.deepEqual(problemPaths(sampleInvoice({ issueDate: '2026-02-30' })), ['issueDate']);
  assert.deepEqual(problemPaths(sampleInvoice({ dueDate: '2026-11-30' })), ['dueDate']);
});

test('rejects invoice numbers with quotes, spaces, lower case or a line break', () => {
  for (const number of ["INV'1", 'INV 1', 'inv-1', 'INV-1\n', '', '../X', 'A'.repeat(51), 7]) {
    assert.deepEqual(problemPaths(sampleInvoice({ number })), ['number'], String(number));
  }
});

test('rejects unsupported currencies, including names from the object prototype', () => {
  for (const currency of ['usd', 'XXX', 'constructor', undefined]) {
    assert.deepEqual(problemPaths(sampleInvoice({ currency })), ['currency']);
  }
});

test('rejects bodies and lists of the wrong shape', () => {
  for (const input of [null, [], 'x', 1]) assert.throws(() => validateInvoice(input), InvoiceError);
  assert.deepEqual(problemPaths(sampleInvoice({ lines: [] })), ['lines']);
  assert.deepEqual(problemPaths(sampleInvoice({ lines: Array(201).fill(line(1, 1)) })), ['lines']);
  assert.deepEqual(problemPaths(sampleInvoice({ lines: [null] })), ['lines[0]']);
  assert.deepEqual(problemPaths(sampleInvoice({ seller: null })), ['seller']);
});

test('the hash ignores key order and number spelling, but not content', () => {
  const base = contentHash(validateInvoice(sampleInvoice()));
  const reordered = Object.fromEntries(Object.entries(sampleInvoice()).reverse());
  reordered.lines[0].quantity = '7.500';
  assert.equal(contentHash(validateInvoice(reordered)), base);
  assert.notEqual(contentHash(validateInvoice(sampleInvoice({ notes: 'Changed' }))), base);
});
