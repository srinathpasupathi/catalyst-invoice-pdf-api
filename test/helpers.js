'use strict';

const http = require('node:http');

function sampleInvoice(changes = {}) {
  return { ...structuredClone(require('../samples/invoice.json')), ...changes };
}

/** In-memory stand-in for lib/catalyst.js, with the unique constraint. */
function fakeBackend() {
  const rows = new Map();
  const objects = new Map();
  const calls = { render: 0, save: 0, insert: 0 };
  const byId = (id) => [...rows.values()].find((row) => row.id === id);
  const backend = {
    rows, objects, calls,
    async findInvoice(number) {
      const row = rows.get(number);
      return row ? { ...row } : null;
    },
    async insertInvoice(row) {
      calls.insert += 1;
      if (rows.has(row.number)) throw { statusCode: 409, code: 'DUPLICATE_VALUE', message: 'duplicate' };
      const id = String(rows.size + 1);
      rows.set(row.number, { ...row, id });
      return id;
    },
    async countAttempt(id) {
      return (byId(id).attempts += 1);
    },
    async markPending(id, startedAt) { Object.assign(byId(id), { status: 'pending', startedAt }); },
    async markReady(id) { byId(id).status = 'ready'; },
    async markFailed(id) { byId(id).status = 'failed'; },
    async renderPdf(html) {
      calls.render += 1;
      return Buffer.from(`%PDF-1.4 fake ${html.length}`);
    },
    async savePdf(key, pdf) {
      calls.save += 1;
      objects.set(key, pdf);
    },
    async pdfExists(key) { return objects.has(key); },
    async signedUrl(key, ttl) { return `https://files.example.test/${key}?ttl=${ttl}`; }
  };
  return backend;
}

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = { sampleInvoice, fakeBackend, withServer };
