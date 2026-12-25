# Invoice PDF API on Catalyst by Zoho

A small API that turns invoice JSON into a stored PDF and a time-limited download link, built on Catalyst by Zoho.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

## What it does

- Checks the invoice and adds it up in whole minor units (cents, paise), so there are no floating point errors.
- Fills an HTML page with every value escaped, and turns it into an A4 PDF.
- Keeps the PDF in a private bucket and returns a link that expires.
- Gives the same answer when you send the same invoice twice. The same number with different content gets a 409.

## How it fits together

```text
POST /invoices  (x-api-key)
  -> invoice_pdf, an Advanced I/O function
       lib/invoice.js   checks and totals
       lib/service.js   order of steps, duplicates, retries
       lib/render.js    escaped HTML
       lib/catalyst.js  the only file that calls Catalyst
         Data Store   one row per invoice number, with a unique constraint
         SmartBrowz   HTML to PDF
         Stratus      the PDF and its signed link
```

## Quickest way

Clone the repo, open it in Claude Code, Codex or Cursor, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need Node.js 22 or later (I use 24), a Catalyst project, and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

2. In the console, open **Data Store** and create a table named `InvoicePdfs` with these columns:

   | Column | Type | Settings |
   | --- | --- | --- |
   | `InvoiceNumber` | Var Char, length 64 | **Unique** and **Mandatory** |
   | `ContentHash` | Var Char, length 64 | Mandatory |
   | `OwnerToken` | Var Char, length 36 | Mandatory |
   | `PdfKey` | Var Char, length 255 | Mandatory |
   | `PdfStatus` | Var Char, length 20 | Mandatory |
   | `TotalMinor` | BigInt | Mandatory |
   | `CurrencyCode` | Var Char, length 3 | Mandatory |
   | `AttemptCount` | Int | Mandatory |
   | `StartedAtMs` | BigInt | Mandatory |

   Then open the table's permissions and remove every permission from the **App User** role. The function uses admin scope, so it doesn't need them.

3. In **Stratus**, create a bucket with the **Authenticated** permission, not Public. [Bucket names](https://docs.catalyst.zoho.com/en/cloud-scale/help/stratus/buckets/name-bucket/) are globally unique. If it's the project's first bucket, create it in the console: a tool or API call was refused until then.

4. Open **SmartBrowz** in the console and click **Start Exploring**. Until you do, each PDF fails with `No such User with the given id exists`, and opening the page without the click is not enough.

5. Copy the config file and fill in the values. Git ignores the copy.

   ```bash
   cp functions/invoice_pdf/catalyst-config.example.json functions/invoice_pdf/catalyst-config.json
   ```

   | Variable | Value |
   | --- | --- |
   | `INVOICE_API_KEY` | A long random value, for example from `openssl rand -hex 32` |
   | `STRATUS_BUCKET` | Your bucket's name |
   | `LINK_TTL_SECONDS` | How long a link works, from 30 to 604800. The default is 900 |

6. Test and deploy. The CLI prints the function's URL.

   ```bash
   npm ci
   npm test
   catalyst deploy --only functions:invoice_pdf
   ```

## API

Every request needs the `x-api-key` header.

### Create a PDF

```bash
curl -X POST "YOUR_FUNCTION_URL/invoices" \
  -H "x-api-key: $INVOICE_API_KEY" \
  -H "content-type: application/json" \
  --data @samples/invoice.json
```

```json
{
  "status": "ready",
  "created": true,
  "number": "INV-2026-0042",
  "currency": "USD",
  "totalMinor": 72642,
  "pdfUrl": "https://...",
  "expiresInSeconds": 900,
  "totals": {
    "lineNetsMinor": [60000, 5997, 1200],
    "subtotalMinor": 67197,
    "taxes": [
      { "ratePercent": "0", "baseMinor": 1200, "taxMinor": 0 },
      { "ratePercent": "8.25", "baseMinor": 65997, "taxMinor": 5445 }
    ],
    "taxMinor": 5445,
    "totalMinor": 72642
  }
}
```

`unitPriceMinor` is a whole number of minor units: 80.00 USD is `8000`, and 1500 JPY is `1500`. `quantity` takes up to 3 decimals and `taxRatePercent` up to 4. See [samples/invoice.json](samples/invoice.json) for every field. `dueDate`, `notes`, `taxId` and `addressLines` are optional.

### Get a new link

```bash
curl "YOUR_FUNCTION_URL/invoices?number=INV-2026-0042" -H "x-api-key: $INVOICE_API_KEY"
```

### Status codes

| Code | Meaning |
| --- | --- |
| 201 | This request created the invoice |
| 200 | The invoice was already there, or a new link was made |
| 202 | Another request is making this PDF. There is no link yet. Send the same request again after `Retry-After` seconds |
| 400 | The JSON or the number in the query is not valid |
| 401 | The API key is missing or wrong |
| 404 | There is no such invoice |
| 409 | The number is used by different content, or its PDF was not finished |
| 413 | The body is over 256 KB |
| 422 | The invoice is not valid. `problems` lists each field |
| 429 | Too much is running at once. Retry after a few seconds. Catalyst can also send its own 429, without this API's error format |
| 500 | Something failed. Sending the same request again is safe |

## How it rounds

Each line net is rounded to a minor unit, with halves going up. Tax is then worked out once per tax rate, on the sum of that rate's lines. Some countries or customers expect tax per line, which can differ by a cent or more. Change `calculateTotals` if yours do, and check the rules that apply to you.

## Things that can catch you out

- **The unique constraint on `InvoiceNumber` is what makes this safe.** Without it, two requests at the same moment can both create the invoice. The `AttemptCount` counter needs it too. Measured on 25 December 2026 in the Development environment: of 20 overlapping requests for one new invoice, 1 made the PDF and 19 were told to wait, in each of 10 rounds. That's an observation, not a documented guarantee. You [can't change that setting](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/) after the column is made.
- **On Node 20, `npm install` without exact versions gives you the wrong SDK.** The 1.x `@zcatalyst` packages need Node 22, so npm quietly picks an old 0.0.x release instead. The versions here are pinned, and a test checks them.
- **SmartBrowz makes few PDFs at once.** Measured the same day: up to 4 conversions together finished in 2 to 3 seconds. With 5, four timed out, and with 8 all did. That's why only one request makes the PDF for an invoice and the others get a 202. Many *different* invoices at once can still time out, so send them a few at a time.
- **Don't switch JavaScript off in SmartBrowz.** With `page_options: { javascript_enabled: false }`, all 7 conversions tried ran into a timeout. The page has no scripts, and its content security policy blocks any.
- **The SDK may send a write again after a dropped connection.** The second copy of an insert then fails as a duplicate of your own row. Each row holds a random `OwnerToken`, so the code can tell its own row from someone else's.
- **If the first attempt fails halfway, the number stays taken.** Send the same invoice again to finish it. If the function was stopped before it could note the failure, you get a 202 for up to a minute first. To use the number for corrected content, delete the row in Data Store first.
- **Anyone with the link can open the PDF until it expires.** Keep `LINK_TTL_SECONDS` short. Stratus [allows 30 seconds to 7 days](https://docs.catalyst.zoho.com/en/sdk/javascript/v1/cloudscale/stratus/download-object/).
- **A new template doesn't change old PDFs.** An invoice that is ready is not made again unless its file is missing from the bucket.
- **An Advanced I/O function has [30 seconds](https://docs.catalyst.zoho.com/en/serverless/help/functions/advanced-io/) by default to answer.** Page loading in SmartBrowz is limited to 15 of those. A PDF took about 2.5 seconds in the tests, also with 200 lines.
- **Fonts come from the machine that makes the PDF.** One test invoice showed Latin, Greek, Cyrillic, Hindi, Tamil, Bengali, Telugu, Arabic, Hebrew, Thai, Japanese, Chinese and Korean text, common currency signs and emoji without empty boxes. Nobody who reads all of these has checked them, so try one invoice in each language you need.
- **After a deploy, the old settings can answer for a moment.** A changed `LINK_TTL_SECONDS` showed up a little later, not on the first request.
- **The function URL is public.** The API key check in `index.js` is the only thing in front of it, and there is no rate limit.

## When you don't need this

- You already use an invoicing product. It makes the PDFs, and handles payments and credit notes too.
- You need e-invoicing, digital signatures or legally required numbering. This has none of those.
- You need discounts or credit notes. The API rejects fields it doesn't know instead of ignoring them.
- You need thousands of PDFs in one go. A queue or a job fits better than one request per invoice.

## Status

- **Run live on 25 December 2026** in the Development environment, India data centre: creating, repeating and conflicting invoices, bad input, a missing and a wrong key, 20 overlapping requests, retries after a failure, a 200-line invoice, 13 writing systems, and a link that expired. See [RESULTS.md](RESULTS.md).
- **Tested only locally** with 46 automated tests: dropped connections, a function that dies halfway, a failed upload, and a PDF deleted from the bucket. They run the real `@zcatalyst` packages against a fake network.
- **Not tested:** the Production environment, other data centres, and sustained load.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-file-share](https://github.com/srinathpasupathi/catalyst-file-share): share files by a link with an expiry and a download limit
- [catalyst-screenshot-api](https://github.com/srinathpasupathi/catalyst-screenshot-api): take pictures of web pages you allow
- [catalyst-api-keys](https://github.com/srinathpasupathi/catalyst-api-keys): add API keys and rate limits to an API
- [catalyst-audit-log](https://github.com/srinathpasupathi/catalyst-audit-log): record who did what, and notice later changes

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
