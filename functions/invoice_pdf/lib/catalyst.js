'use strict';

// The only file that talks to Catalyst.

const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { Smartbrowz } = require('@zcatalyst/smartbrowz');
const { Stratus } = require('@zcatalyst/stratus');
const { INVOICE_NUMBER } = require('./invoice');

const TABLE = 'InvoicePdfs';

// Don't add page_options.javascript_enabled: false. Measured on 25 December 2026
// in the Development environment, every conversion with it ran into a timeout,
// and the same HTML without it took about 2 seconds. The page has no scripts,
// and its content security policy blocks any.
const PDF_OPTIONS = {
  pdf_options: {
    format: 'A4',
    print_background: true,
    margin: { top: '40', right: '40', bottom: '40', left: '40' }
  },
  navigation_options: { timeout: 15000 }
};

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function connect(req, { bucketName }) {
  // Admin scope, for two reasons: callers are other systems with an API key, so
  // there is no signed-in Catalyst user, and Stratus only creates signed links
  // in admin scope. Nothing here runs until index.js has checked the API key.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass app, so calls run with the scope chosen above.
  const datastore = new Datastore(app);
  const table = datastore.table(TABLE);
  const bucket = new Stratus(app).bucket(bucketName);
  const smartbrowz = new Smartbrowz(app);

  return {
    async findInvoice(number) {
      // ZCQL has no bound parameters here, so check the value again before it goes in.
      if (!INVOICE_NUMBER.test(number)) throw new Error('Refusing to query with an invalid invoice number.');
      const rows = await datastore.executeZCQLQuery(
        'SELECT ROWID, InvoiceNumber, ContentHash, OwnerToken, PdfKey, PdfStatus, TotalMinor, CurrencyCode, AttemptCount, StartedAtMs ' +
        `FROM ${TABLE} WHERE InvoiceNumber = '${number}' LIMIT 1`
      );
      if (!rows.length) return null;
      const row = rows[0][TABLE];
      return {
        id: String(row.ROWID),
        number: row.InvoiceNumber,
        hash: row.ContentHash,
        owner: row.OwnerToken,
        pdfKey: row.PdfKey,
        status: row.PdfStatus,
        totalMinor: Number(row.TotalMinor), // Integer columns come back as strings.
        currency: row.CurrencyCode,
        attempts: Number(row.AttemptCount),
        startedAt: Number(row.StartedAtMs)
      };
    },

    /** Returns the new row's ID. */
    async insertInvoice(row) {
      const saved = await table.insertRow({
        InvoiceNumber: row.number,
        ContentHash: row.hash,
        OwnerToken: row.owner,
        PdfKey: row.pdfKey,
        PdfStatus: row.status,
        TotalMinor: row.totalMinor,
        CurrencyCode: row.currency,
        AttemptCount: row.attempts,
        StartedAtMs: row.startedAt
      });
      // As a number, a ROWID would already have lost digits.
      if (!saved || typeof saved.ROWID !== 'string') throw new Error('Data Store did not return the new ROWID as text.');
      return saved.ROWID;
    },

    /**
     * Adds 1 and returns the new number. Overlapping calls each got a different
     * one in live tests, so it can decide who goes on. Two warnings: this only
     * held on tables with a unique column, which InvoiceNumber is here. And a
     * conditional UPDATE can't replace it, because overlapping calls can all be
     * told that they changed the row.
     */
    async countAttempt(id) {
      if (!/^\d{1,20}$/.test(id)) throw new Error('Refusing to query with an invalid row ID.');
      const rows = await datastore.executeZCQLQuery(`UPDATE ${TABLE} SET AttemptCount = AttemptCount + 1 WHERE ROWID = ${id}`);
      return rows.length ? Number(rows[0][TABLE].AttemptCount) : null;
    },

    async markPending(id, startedAt) {
      await table.updateRow({ ROWID: id, PdfStatus: 'pending', StartedAtMs: startedAt });
    },

    async markReady(id) {
      await table.updateRow({ ROWID: id, PdfStatus: 'ready' });
    },

    async markFailed(id) {
      await table.updateRow({ ROWID: id, PdfStatus: 'failed' });
    },

    async renderPdf(html) {
      return collect(await smartbrowz.convertToPdf(html, PDF_OPTIONS));
    },

    async savePdf(key, pdf) {
      // Resolves with nothing and throws on failure. 'true' is a string because
      // the SDK sends it as a header.
      await bucket.putObject(key, pdf, { contentType: 'application/pdf', overwrite: 'true' });
    },

    async pdfExists(key) {
      try {
        // Without throwErr the SDK also answers false for 400 and 403, which
        // would hide a permission problem.
        return await bucket.headObject(key, { throwErr: true });
      } catch (error) {
        if (error && error.statusCode === 404) return false;
        throw error;
      }
    },

    async signedUrl(key, ttlSeconds) {
      const result = await bucket.generatePreSignedUrl(key, 'GET', { expiryIn: String(ttlSeconds) });
      if (!result || typeof result.signature !== 'string') throw new Error('Stratus did not return a signed link.');
      return result.signature;
    }
  };
}

module.exports = { connect };
