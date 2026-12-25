'use strict';

const crypto = require('node:crypto');
const { InvoiceError, INVOICE_NUMBER } = require('./lib/invoice');
const { ServiceError, createInvoice, getInvoiceLink } = require('./lib/service');

const MAX_BODY_BYTES = 256 * 1024;

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers
  });
  res.end(JSON.stringify(body));
}

function keyMatches(given, expected) {
  if (typeof given !== 'string' || !expected) return false;
  const digest = (value) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(given), digest(expected));
}

function readConfig(env) {
  const ttlSeconds = Number(env.LINK_TTL_SECONDS || 900);
  // 30 seconds to 7 days is the range Stratus documents for signed links.
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 30 || ttlSeconds > 604800) {
    throw new Error('LINK_TTL_SECONDS must be a whole number from 30 to 604800.');
  }
  if (!env.STRATUS_BUCKET) throw new Error('STRATUS_BUCKET is not set.');
  return { ttlSeconds, bucketName: env.STRATUS_BUCKET };
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk); // Read past the limit without keeping it, so the caller gets the answer.
  }
  if (size > MAX_BODY_BYTES) throw new ServiceError(413, 'too_large', 'The body must be 256 KB or smaller.');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ServiceError(400, 'invalid_json', 'The body must be valid JSON.');
  }
}

function createHandler({ connect, env = process.env, log = console.error }) {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.replace(/\/+$/, '') !== '/invoices') {
        return send(res, 404, { error: { code: 'not_found', message: 'Use /invoices.' } });
      }
      // An unset key closes the API. It never opens it.
      if (!keyMatches(req.headers['x-api-key'], env.INVOICE_API_KEY)) {
        return send(res, 401, { error: { code: 'unauthorized', message: 'Send a valid x-api-key header.' } });
      }

      if (req.method === 'POST') {
        const config = readConfig(env);
        const input = await readJson(req);
        const result = await createInvoice(input, await connect(req, config), config);
        if (result.status === 'pending') return send(res, 202, result, { 'retry-after': '3' });
        return send(res, result.created ? 201 : 200, result);
      }
      if (req.method === 'GET') {
        const config = readConfig(env);
        const number = url.searchParams.get('number') || '';
        if (!INVOICE_NUMBER.test(number)) {
          throw new ServiceError(400, 'invalid_number', 'Pass a valid invoice number as ?number=.');
        }
        return send(res, 200, await getInvoiceLink(number, await connect(req, config), config));
      }
      return send(res, 405, { error: { code: 'method_not_allowed', message: 'Use GET or POST.' } }, { allow: 'GET, POST' });
    } catch (error) {
      if (error instanceof InvoiceError) {
        return send(res, 422, { error: { code: 'invalid_invoice', message: error.message, problems: error.problems } });
      }
      if (error instanceof ServiceError) {
        return send(res, error.status, { error: { code: error.code, message: error.message } });
      }
      // The SDK rejects API errors with plain objects, so log the useful fields
      // by name. Never log the request: its headers hold credentials.
      log('invoice_pdf failed', {
        statusCode: error && error.statusCode,
        code: error && error.code,
        message: error && error.message
      });
      if (error && error.statusCode === 429) {
        // Catalyst limits how many calls run at once, also for calls made by a function.
        return send(res, 429, { error: { code: 'busy', message: 'Too many requests at once. Retry in a few seconds.' } }, { 'retry-after': '3' });
      }
      return send(res, 500, { error: { code: 'internal', message: 'The request failed. Retrying it is safe.' } });
    }
  };
}

// Loaded on first use, so the tests for the handler don't need the SDK.
module.exports = createHandler({ connect: (...args) => require('./lib/catalyst').connect(...args) });
module.exports.createHandler = createHandler;
