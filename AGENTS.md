# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

## Layout

- `functions/invoice_pdf/index.js`: routes, API key, body limit, error mapping
- `functions/invoice_pdf/lib/invoice.js`: validation, totals, content hash. Pure
- `functions/invoice_pdf/lib/render.js`: escaped HTML. Pure
- `functions/invoice_pdf/lib/service.js`: claim, render, store, link
- `functions/invoice_pdf/lib/catalyst.js`: the only file that calls Catalyst
- `test/sdk-contract.test.js`: runs the real SDK with a fake `https.request`

## Commands

- `npm ci`, then `npm test`. Use Node 24.
- `catalyst deploy --only functions:invoice_pdf`. Ask the user first.

## Catalyst rules this code relies on

- The SDK is the modular `@zcatalyst/*` 1.x. `zcatalyst-sdk-node` is [deprecated](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/), so don't add it.
- Keep exact versions, the same in both `package.json` files. On Node 20 a loose install silently gives 0.0.x packages.
- `catalyst.json` uses `source` for the functions folder.
- `catalyst deploy` installs dependencies from `functions/invoice_pdf/package.json`, not from the root one. The root copy is for tests.
- The URL is `/server/invoice_pdf/invoices`. An Advanced I/O function has no `/execute` suffix.
- `putObject` returns nothing and throws on failure. `overwrite` and `expiryIn` are strings.
- `headObject` returns `false` for 400 and 403 as well as 404, unless you pass `throwErr: true`.
- The SDK rejects API errors with plain objects (`statusCode`, `code`, `message`), not `Error` instances.
- The SDK sends a Data Store write again after a socket error. A unique insert can then report `DUPLICATE_VALUE` for our own row, so read the row back and compare `OwnerToken`.
- Pass `{ scope: 'admin' }` to `zcAuth.init`. Always pass the app to the service class, so calls run with the scope you chose.
- A conditional ZCQL `UPDATE` is not a lock; use an insert into a unique column. Keep `InvoiceNumber` unique: the `AttemptCount` counter depends on it too.
- SmartBrowz timed out with 5 or more conversions at once, and always with `javascript_enabled: false`.
- SmartBrowz needs one click on **Start Exploring** in the console. The project's first Stratus bucket has to be created there too.
- Catalyst answers 429 when too many calls run at once, also for SDK calls inside a function.
- Integer columns come back as strings. Convert them in `lib/catalyst.js` only.
- ZCQL wraps each row in its table name. Treat ROWID as text, since it can be too large for a JavaScript number.

## Don't change

- The insert comes before the PDF is made. It decides who owns an invoice number.
- Only the request that inserted the row, or won `countAttempt`, makes the PDF. Others get a 202.
- An empty `INVOICE_API_KEY` must reject every request.
- Amounts stay integers. Don't bring in floating point.
- Unknown fields are rejected, not ignored.
- Every value in the HTML goes through `escapeHtml`, and every value in ZCQL is checked against a pattern first.
- Never log request headers. They hold credentials.
- Never commit `catalyst-config.json`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
