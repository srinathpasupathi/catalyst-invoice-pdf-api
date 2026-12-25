'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { STALE_AFTER_MS, createInvoice, getInvoiceLink, pdfKeyFor } = require('../functions/invoice_pdf/lib/service');
const { sampleInvoice, fakeBackend } = require('./helpers');

const options = { ttlSeconds: 900 };
const NUMBER = 'INV-2026-0042';

test('creates a PDF, stores it and returns a link', async () => {
  const backend = fakeBackend();
  const result = await createInvoice(sampleInvoice(), backend, options);
  assert.equal(result.created, true);
  assert.equal(result.totalMinor, 72642);
  assert.equal(result.expiresInSeconds, 900);
  assert.equal(backend.rows.get(NUMBER).status, 'ready');
  assert.ok(backend.objects.has(pdfKeyFor(NUMBER)));
});

test('sending the same invoice again makes no second PDF', async () => {
  const backend = fakeBackend();
  await createInvoice(sampleInvoice(), backend, options);
  const again = await createInvoice(sampleInvoice(), backend, options);
  assert.equal(again.created, false);
  assert.equal(backend.calls.render, 1);
});

test('the same number with different content is a conflict and changes nothing', async () => {
  const backend = fakeBackend();
  await createInvoice(sampleInvoice(), backend, options);
  const before = backend.objects.get(pdfKeyFor(NUMBER));
  await assert.rejects(createInvoice(sampleInvoice({ notes: 'Other' }), backend, options), { status: 409, code: 'invoice_number_in_use' });
  assert.equal(backend.objects.get(pdfKeyFor(NUMBER)), before);
});

test('a retry finishes an invoice whose first attempt failed', async () => {
  const backend = fakeBackend();
  const working = backend.renderPdf;
  backend.renderPdf = async () => { throw new Error('browser failed'); };
  await assert.rejects(createInvoice(sampleInvoice(), backend, options), /browser failed/);
  await assert.rejects(getInvoiceLink(NUMBER, backend, options), { status: 409, code: 'not_ready' });
  backend.renderPdf = working;
  await createInvoice(sampleInvoice(), backend, options);
  assert.equal(backend.rows.size, 1);
  assert.equal(backend.rows.get(NUMBER).status, 'ready');
});

test('of many identical requests at the same time, one makes the PDF and the others are told to wait', async () => {
  const backend = fakeBackend();
  const results = await Promise.all(Array.from({ length: 20 }, () => createInvoice(sampleInvoice(), backend, options)));
  assert.equal(backend.calls.insert, 20);
  assert.equal(backend.rows.size, 1);
  assert.equal(backend.calls.render, 1);
  assert.equal(results.filter((r) => r.created && r.status === 'ready').length, 1);
  assert.equal(results.filter((r) => r.status === 'pending' && !r.pdfUrl).length, 19);
  assert.equal((await createInvoice(sampleInvoice(), backend, options)).status, 'ready');
});

test('of many retries after a failure, one makes the PDF', async () => {
  const backend = fakeBackend();
  const working = backend.renderPdf;
  backend.renderPdf = async () => { throw new Error('browser failed'); };
  await assert.rejects(createInvoice(sampleInvoice(), backend, options));
  assert.equal(backend.rows.get(NUMBER).status, 'failed');
  backend.renderPdf = working;
  const results = await Promise.all(Array.from({ length: 20 }, () => createInvoice(sampleInvoice(), backend, options)));
  assert.equal(backend.calls.render, 1);
  assert.equal(results.filter((r) => r.status === 'ready').length, 1);
});

test('an attempt that died is taken over later, but not while it may still run', async () => {
  const backend = fakeBackend();
  let time = 1000;
  const at = { ...options, now: () => time };
  const working = backend.renderPdf;
  backend.renderPdf = async () => { throw new Error('killed'); };
  backend.markFailed = async () => { throw new Error('killed'); };
  await assert.rejects(createInvoice(sampleInvoice(), backend, at), /killed/);
  backend.renderPdf = working;
  time += STALE_AFTER_MS;
  assert.equal((await createInvoice(sampleInvoice(), backend, at)).status, 'pending');
  time += 1;
  assert.equal((await createInvoice(sampleInvoice(), backend, at)).status, 'ready');
});

test('two different invoices racing for one number: one wins, the other gets 409', async () => {
  const backend = fakeBackend();
  const results = await Promise.allSettled([
    createInvoice(sampleInvoice(), backend, options),
    createInvoice(sampleInvoice({ notes: 'Other' }), backend, options)
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  assert.equal(backend.calls.save, 1);
});

test('an insert that really failed is reported, not treated as a duplicate', async () => {
  const backend = fakeBackend();
  backend.insertInvoice = async () => { throw { statusCode: 403, code: 'NO_ACCESS', message: 'denied' }; };
  await assert.rejects(createInvoice(sampleInvoice(), backend, options), { statusCode: 403 });
  assert.equal(backend.calls.render, 0);
});

test('a response that is not a PDF is never stored', async () => {
  const backend = fakeBackend();
  backend.renderPdf = async () => Buffer.from('{"status":"failure"}');
  await assert.rejects(createInvoice(sampleInvoice(), backend, options), /did not return a PDF/);
  assert.equal(backend.objects.size, 0);
  assert.equal(backend.rows.get(NUMBER).status, 'failed');
});

test('a PDF deleted from the bucket is made again', async () => {
  const backend = fakeBackend();
  await createInvoice(sampleInvoice(), backend, options);
  backend.objects.clear();
  await createInvoice(sampleInvoice(), backend, options);
  assert.equal(backend.objects.size, 1);
});

test('an unknown number is 404', async () => {
  await assert.rejects(getInvoiceLink('NOPE', fakeBackend(), options), { status: 404 });
});
