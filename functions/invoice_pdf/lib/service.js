'use strict';

const crypto = require('node:crypto');
const { validateInvoice, calculateTotals, contentHash } = require('./invoice');
const { renderInvoice } = require('./render');

// Longer than an Advanced I/O function may run, so an older attempt is dead.
const STALE_AFTER_MS = 60000;

class ServiceError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ServiceError';
    this.status = status;
    this.code = code;
  }
}

// The number may contain a slash, so the object key uses its hash instead.
function pdfKeyFor(number) {
  return `invoices/${crypto.createHash('sha256').update(number).digest('hex')}.pdf`;
}

const summary = (row) => ({ number: row.number, currency: row.currency, totalMinor: row.totalMinor });

async function describe(row, backend, ttlSeconds) {
  return {
    ...summary(row),
    pdfUrl: await backend.signedUrl(row.pdfKey, ttlSeconds),
    expiresInSeconds: ttlSeconds
  };
}

/**
 * Finds or creates the row for this invoice number. The unique constraint on
 * InvoiceNumber decides which of several simultaneous requests creates it.
 */
async function claimNumber(invoice, hash, totalMinor, backend, startedAt) {
  const existing = await backend.findInvoice(invoice.number);
  if (existing) return { row: existing, created: false };

  const fresh = {
    number: invoice.number,
    hash,
    owner: crypto.randomUUID(),
    pdfKey: pdfKeyFor(invoice.number),
    status: 'pending',
    totalMinor,
    currency: invoice.currency,
    attempts: 1,
    startedAt
  };
  try {
    return { row: { ...fresh, id: await backend.insertInvoice(fresh) }, created: true };
  } catch (error) {
    // Another request got there first, or the insert really failed, or the SDK
    // sent our own insert twice after a dropped connection and the second copy
    // was the duplicate. Reading the row back tells these apart.
    const row = await backend.findInvoice(invoice.number);
    if (!row) throw error;
    return { row, created: row.owner === fresh.owner };
  }
}

/** Lets one request take over an attempt that failed, died or lost its file. */
async function takeOver(row, backend, startedAt) {
  // Everyone who read the same number adds 1. Only one of them gets the next number back.
  if (await backend.countAttempt(row.id) !== row.attempts + 1) return false;
  await backend.markPending(row.id, startedAt);
  return true;
}

/**
 * Only one request at a time makes the PDF for an invoice. SmartBrowz runs few
 * conversions at once, so a burst of duplicates that all made it could fail together.
 */
async function createInvoice(input, backend, { ttlSeconds, now = Date.now }) {
  const invoice = validateInvoice(input);
  const totals = calculateTotals(invoice);
  const hash = contentHash(invoice);
  const { row, created } = await claimNumber(invoice, hash, totals.totalMinor, backend, now());

  if (row.hash !== hash) {
    throw new ServiceError(409, 'invoice_number_in_use', 'This invoice number already exists with different content.');
  }
  if (!created) {
    if (row.status === 'ready' && await backend.pdfExists(row.pdfKey)) {
      return { status: 'ready', created, ...await describe(row, backend, ttlSeconds), totals };
    }
    const running = row.status === 'pending' && now() - row.startedAt <= STALE_AFTER_MS;
    if (running || !await takeOver(row, backend, now())) return { status: 'pending', created, ...summary(row), totals };
  }

  try {
    const pdf = await backend.renderPdf(renderInvoice(invoice, totals));
    if (!Buffer.isBuffer(pdf) || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new Error('SmartBrowz did not return a PDF.');
    }
    await backend.savePdf(row.pdfKey, pdf);
    await backend.markReady(row.id);
  } catch (error) {
    // Lets a retry start at once. If this fails too, a retry works after STALE_AFTER_MS.
    await backend.markFailed(row.id).catch(() => {});
    throw error;
  }
  return { status: 'ready', created, ...await describe(row, backend, ttlSeconds), totals };
}

async function getInvoiceLink(number, backend, { ttlSeconds }) {
  const row = await backend.findInvoice(number);
  if (!row) throw new ServiceError(404, 'not_found', 'There is no invoice with this number.');
  if (row.status !== 'ready') {
    throw new ServiceError(409, 'not_ready', 'The PDF is not finished. Send the same POST again.');
  }
  return describe(row, backend, ttlSeconds);
}

module.exports = { STALE_AFTER_MS, ServiceError, createInvoice, getInvoiceLink, pdfKeyFor };
