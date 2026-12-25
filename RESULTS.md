# Test results

What happened when this version ran on a live Catalyst project.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development |
| Data centre | India |
| Function | Advanced I/O, `node24`, 256 MB |
| Data | Made up |

Other tests ran in the same project at the same time. Treat timings and limits as observations, not guarantees.

## Main path

```bash
curl -X POST "YOUR_FUNCTION_URL/invoices" -H "x-api-key: $INVOICE_API_KEY" \
  -H "content-type: application/json" --data @samples/invoice.json
```

| Request | Answer | Time |
|---|---|---|
| New invoice | 201, `created: true`, PDF of 25 KB | 2.5 to 3.0 s |
| Same invoice again | 200, `created: false` | 0.2 s |
| Same number, one price changed | 409 `invoice_number_in_use` | 0.1 s |
| `GET ?number=` | 200 with a new link | 0.1 s |

## Refused requests

| Request | Answer |
|---|---|
| No key, wrong key | 401 |
| Unknown number | 404 |
| `?number=X' OR '1'='1` | 400 `invalid_number` |
| Broken JSON | 400 |
| Unknown currency and an unknown field | 422, both listed in `problems` |
| 300 KB body | 413 |
| `DELETE` | 405 |

## At the same moment

| Test | Result |
|---|---|
| 20 overlapping calls for one new invoice, inside one function, 10 rounds | 1 PDF made, 19 told to wait, every round |
| 20 overlapping retries after a failed attempt, 10 rounds | 1 PDF made, 19 told to wait, every round |
| 20 overlapping `AttemptCount + 1`, 10 rounds | 20 different values, none lost |
| 8 HTTP requests with the same content, last version, 9 rounds | One 201 and seven 202, every round |
| 8 HTTP requests, same number, different content, 9 rounds | One 201 and seven 409, every round |

In an earlier round Catalyst refused some calls with 429 `TOO_MANY_REQUESTS`: some before they reached the function, and some made by the function to Data Store or another component. The API returned 500 for the second kind then. It now returns 429 with `Retry-After`. That mapping is tested locally only, because no later round hit the limit.

## The PDF

- **Sample:** one A4 page. `<A3>` and `&` show as typed.
- **200 lines:** 7 pages in about 2.5 seconds. The table header repeats on each page and no row is cut.
- **Scripts:** Latin, Greek, Cyrillic, Hindi, Tamil, Bengali, Telugu, Arabic, Hebrew, Thai, Japanese, Chinese, Korean and Vietnamese text, `$ € £ ¥ ₹ ₩ ₫ ₺ ₪ ฿ ₱`, and emoji. No empty boxes.
- **Extremes:** a 500-letter word wraps, and 8,996,635,648.000 KWD fits its column.

## The link

| Test | Result |
|---|---|
| 30-second link after 20 s | 200 |
| The same link after its expiry time | 400 `Request has expired` |
| Link without its signature | 400 |
| Link changed to point at another file | 400 |

## Bugs this found

1. `javascript_enabled: false` made every PDF time out. Removed.
2. Identical requests at the same moment all made the PDF. With 8, all 8 failed. Now one makes it.
3. On a long invoice the totals were split over two pages. Now they stay together.
4. The setup steps didn't say that SmartBrowz needs a click on **Start Exploring**.

### SmartBrowz conversions at once

| At once | Finished |
|---|---|
| 1, 2, 3, 4 | All, in 2.2 to 2.5 s |
| 5 | 1. The others hit `NAVIGATION_TIMEOUT` |
| 8, two runs | 0 |

## Not tested

- Production environment and other data centres
- Sustained load
- A dropped connection or a stopped function on the live service
