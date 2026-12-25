'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler } = require('../functions/invoice_pdf/index');
const { sampleInvoice, fakeBackend, withServer } = require('./helpers');

const KEY = 'test-only-key';
const ENV = { INVOICE_API_KEY: KEY, STRATUS_BUCKET: 'test-bucket' };

function run(callback, { env = ENV, backend = fakeBackend(), connect = async () => backend, logs = [] } = {}) {
  return withServer(createHandler({ connect, env, log: (...args) => logs.push(args) }), (base) =>
    callback((path, init = {}) => fetch(base + path, { ...init, headers: { 'x-api-key': KEY, ...init.headers } }), backend));
}
const post = (body) => ({ method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

test('201 for a new invoice, 200 for the same one, then a new link by number', () => run(async (request) => {
  assert.equal((await request('/invoices', post(sampleInvoice()))).status, 201);
  assert.equal((await request('/invoices', post(sampleInvoice()))).status, 200);
  const response = await request('/invoices?number=INV-2026-0042');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match((await response.json()).pdfUrl, /^https:/);
}));

test('202 without a link while another request makes the PDF', () => run(async (request, backend) => {
  let finish;
  const waiting = new Promise((resolve) => { finish = resolve; });
  const render = backend.renderPdf;
  let started;
  const rendering = new Promise((resolve) => { started = resolve; });
  backend.renderPdf = async (html) => { started(); await waiting; return render(html); };
  const first = request('/invoices', post(sampleInvoice()));
  await rendering;
  const second = await request('/invoices', post(sampleInvoice()));
  assert.equal(second.status, 202);
  assert.equal(second.headers.get('retry-after'), '3');
  assert.equal((await second.json()).pdfUrl, undefined);
  finish();
  assert.equal((await first).status, 201);
}));

test('a missing or wrong key is 401 and never reaches Catalyst', async () => {
  let connected = 0;
  await run(async (request) => {
    assert.equal((await request('/invoices', { ...post(sampleInvoice()), headers: { 'x-api-key': 'wrong' } })).status, 401);
    assert.equal((await request('/invoices?number=A', { headers: { 'x-api-key': '' } })).status, 401);
  }, { connect: async () => { connected += 1; return fakeBackend(); } });
  assert.equal(connected, 0);
});

test('an unset key closes the API', () => run(async (request) => {
  assert.equal((await request('/invoices', { headers: { 'x-api-key': '' } })).status, 401);
  assert.equal((await request('/invoices', { headers: { 'x-api-key': 'undefined' } })).status, 401);
}, { env: { STRATUS_BUCKET: 'test-bucket' } }));

test('bad input gets a 4xx answer', () => run(async (request) => {
  assert.equal((await request('/invoices', post('{'))).status, 400);
  assert.equal((await request('/invoices', post(''))).status, 400);
  assert.equal((await request('/invoices', post('"' + 'x'.repeat(300 * 1024) + '"'))).status, 413);
  const invalid = await request('/invoices', post(sampleInvoice({ currency: 'XXX' })));
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error.problems[0].path, 'currency');
  assert.equal((await request("/invoices?number=A'%20OR%201=1")).status, 400);
  assert.equal((await request('/invoices')).status, 400);
  assert.equal((await request('/invoices?number=MISSING')).status, 404);
  assert.equal((await request('/other')).status, 404);
  const wrongMethod = await request('/invoices', { method: 'DELETE' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'GET, POST');
}));

test('409 when the number is taken by other content', () => run(async (request) => {
  await request('/invoices', post(sampleInvoice()));
  assert.equal((await request('/invoices', post(sampleInvoice({ notes: 'Other' })))).status, 409);
}));

test('a Catalyst failure is a vague 500 for the caller and useful in the log', async () => {
  const logs = [];
  await run(async (request) => {
    const response = await request('/invoices', post(sampleInvoice()));
    assert.equal(response.status, 500);
    assert.ok(!(await response.text()).includes('secret detail'));
  }, { logs, connect: async () => { throw { statusCode: 403, code: 'NO_ACCESS', message: 'secret detail' }; } });
  assert.equal(logs[0][1].message, 'secret detail');
  assert.ok(!JSON.stringify(logs).includes(KEY));
});

test('a Catalyst concurrency limit is a 429 that says when to retry', () => run(async (request) => {
  const response = await request('/invoices', post(sampleInvoice()));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '3');
}, { connect: async () => { throw { statusCode: 429, code: 'TOO_MANY_REQUESTS', message: 'Concurrency limit reached' }; } }));

test('a wrong link lifetime is refused instead of being passed on', async () => {
  for (const LINK_TTL_SECONDS of ['10', '604801', 'abc', '60.5']) {
    const logs = [];
    await run(async (request) => {
      assert.equal((await request('/invoices?number=A')).status, 500);
    }, { env: { ...ENV, LINK_TTL_SECONDS }, logs });
    assert.match(logs[0][1].message, /LINK_TTL_SECONDS/);
  }
});
