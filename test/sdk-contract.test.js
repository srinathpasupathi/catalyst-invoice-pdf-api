'use strict';

// Runs lib/catalyst.js with the installed @zcatalyst packages and fakes only
// the network. This catches a wrong method name, argument or return shape. It
// does not prove that the live service behaves like the fake.

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../functions/invoice_pdf/lib/catalyst');
const { createInvoice } = require('../functions/invoice_pdf/lib/service');
const { installFakeHttps, CATALYST_HEADERS } = require('./fake-https');
const { sampleInvoice } = require('./helpers');

const LINK = 'https://test-bucket-development.zohostratus.com/_signed/x?sig=1';

function fakeCatalyst() {
  const state = { row: null, object: null };
  const respond = ({ method, path, body }) => {
    if (path.endsWith('/query') && /"UPDATE /.test(String(body))) {
      state.row.AttemptCount = String(Number(state.row.AttemptCount) + 1);
      return { body: { data: [{ InvoicePdfs: { ...state.row } }] } };
    }
    if (path.endsWith('/query')) return { body: { data: state.row ? [{ InvoicePdfs: { ...state.row } }] : [] } };
    if (path.endsWith('/table/InvoicePdfs/row') && method === 'POST') {
      if (state.row) return { status: 409, body: { data: { error_code: 'DUPLICATE_VALUE', message: 'duplicate' } } };
      const [row] = JSON.parse(body);
      // Live, integer columns come back as strings.
      state.row = { ...row, ROWID: '12345678901234567', TotalMinor: String(row.TotalMinor), AttemptCount: String(row.AttemptCount), StartedAtMs: String(row.StartedAtMs) };
      return { body: { data: [state.row] } };
    }
    if (path.endsWith('/table/InvoicePdfs/row') && method === 'PATCH') {
      Object.assign(state.row, JSON.parse(body)[0]);
      return { body: { data: [state.row] } };
    }
    if (path.endsWith('/convert')) return { body: Buffer.from('%PDF-1.7 test') };
    if (path.endsWith('/bucket/signature')) return { body: { data: { signature: 'sig=abc', expiry_time: Date.now() + 60000 } } };
    if (method === 'PUT') {
      state.object = body;
      return { body: Buffer.alloc(0) };
    }
    if (method === 'HEAD') return { status: state.object ? 200 : 404 };
    if (path.endsWith('/bucket/object/signed-url')) return { body: { data: { signature: LINK } } };
    throw new Error(`Unexpected call: ${method} ${path}`);
  };
  return { state, respond };
}

async function withFake(respond, run) {
  const fake = installFakeHttps(respond);
  try {
    return await run(await connect({ headers: CATALYST_HEADERS }, { bucketName: 'test-bucket' }), fake.calls);
  } finally {
    fake.restore();
  }
}

test('the whole flow works through the real SDK', async () => {
  const { state, respond } = fakeCatalyst();
  await withFake(respond, async (backend, calls) => {
    const result = await createInvoice(sampleInvoice(), backend, { ttlSeconds: 600 });
    assert.equal(result.created, true);
    assert.equal(result.pdfUrl, LINK);
    assert.equal(result.totalMinor, 72642);
    assert.equal(state.row.PdfStatus, 'ready');
    assert.equal(state.object.toString(), '%PDF-1.7 test');

    const convert = JSON.parse(calls.find((c) => c.path.endsWith('/convert')).body);
    assert.equal(convert.output_options.output_type, 'pdf');
    assert.doesNotMatch(JSON.stringify(convert), /"javascript_enabled":false/); // Live, this option ran into a timeout.
    assert.match(convert.html, /^<!DOCTYPE html>/);

    const upload = calls.find((c) => c.method === 'PUT');
    assert.equal(upload.headers.overwrite, 'true');
    assert.equal(upload.headers['content-type'], 'application/pdf');

    const update = JSON.parse(calls.find((c) => c.method === 'PATCH').body);
    assert.deepEqual(update, [{ ROWID: '12345678901234567', PdfStatus: 'ready' }]);
    assert.equal(calls.find((c) => c.path.endsWith('/signed-url')).query.expiry_in_seconds, '600');

    const again = await createInvoice(sampleInvoice(), backend, { ttlSeconds: 600 });
    assert.equal(again.created, false);
    assert.equal(calls.filter((c) => c.path.endsWith('/convert')).length, 1);
  });
});

test('a duplicate insert from the SDK is recognised by reading the row back', async () => {
  const { respond } = fakeCatalyst();
  let hideRowOnce = false;
  await withFake((call) => {
    if (hideRowOnce && call.path.endsWith('/query')) {
      hideRowOnce = false;
      return { body: { data: [] } };
    }
    return respond(call);
  }, async (backend) => {
    await createInvoice(sampleInvoice(), backend, { ttlSeconds: 600 });
    hideRowOnce = true;
    assert.equal((await createInvoice(sampleInvoice(), backend, { ttlSeconds: 600 })).created, false);
    hideRowOnce = true;
    await assert.rejects(createInvoice(sampleInvoice({ notes: 'Other' }), backend, { ttlSeconds: 600 }), { status: 409 });
  });
});

test('an insert that the SDK sends twice still counts as created', async () => {
  const { respond } = fakeCatalyst();
  let dropped = false;
  await withFake((call) => {
    const reply = respond(call);
    if (!dropped && call.method === 'POST' && call.path.endsWith('/row')) {
      dropped = true;
      return { drop: true }; // The row was stored, but the answer never arrived.
    }
    return reply;
  }, async (backend, calls) => {
    const result = await createInvoice(sampleInvoice(), backend, { ttlSeconds: 600 });
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/row')).length, 2);
    assert.equal(result.created, true);
  });
});

test('a failed attempt is marked, and the retry takes it over through the real SDK', async () => {
  const { state, respond } = fakeCatalyst();
  let broken = true;
  await withFake((call) => (broken && call.path.endsWith('/convert') ? { status: 500, body: { data: { error_code: 'X', message: 'x' } } } : respond(call)), async (backend) => {
    await assert.rejects(createInvoice(sampleInvoice(), backend, { ttlSeconds: 600 }));
    assert.equal(state.row.PdfStatus, 'failed');
    broken = false;
    const retry = await createInvoice(sampleInvoice(), backend, { ttlSeconds: 600 });
    assert.equal(retry.status, 'ready');
    assert.equal(state.row.AttemptCount, '2');
  });
});

test('a missing object is false, but a permission error is not hidden', async () => {
  await withFake(() => ({ status: 404 }), async (backend) => assert.equal(await backend.pdfExists('invoices/a.pdf'), false));
  await withFake(() => ({ status: 403 }), async (backend) => assert.rejects(backend.pdfExists('invoices/a.pdf'), { statusCode: 403 }));
});

test('a failed upload is an error', async () => {
  const { respond } = fakeCatalyst();
  await withFake((call) => (call.method === 'PUT' ? { status: 403 } : respond(call)), async (backend) => {
    await assert.rejects(backend.savePdf('invoices/a.pdf', Buffer.from('%PDF-')), { statusCode: 403 });
  });
});

test('an unsafe invoice number never reaches ZCQL', async () => {
  await withFake(() => { throw new Error('no call expected'); }, async (backend) => {
    await assert.rejects(backend.findInvoice("A' OR '1'='1"), /invalid invoice number/);
  });
});

test('the 1.x packages are installed, not the 0.0.x ones', () => {
  const pins = require('../functions/invoice_pdf/package.json').dependencies;
  for (const [name, version] of Object.entries(pins)) {
    assert.equal(require(`../node_modules/${name}/package.json`).version, version, name);
    assert.equal(require('../package.json').devDependencies[name], version, name);
  }
});
