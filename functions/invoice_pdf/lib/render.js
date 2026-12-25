'use strict';

const { formatMinor, formatScaled } = require('./invoice');

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ENTITIES[character]);
}

// Every value goes through escapeHtml, including ones that validation already
// limits. No scripts, remote fonts or remote images, so nothing is fetched
// while the PDF is being made.
function renderInvoice(invoice, totals) {
  const e = escapeHtml;
  const money = (minor) => e(formatMinor(minor, invoice.currency));

  const party = (title, p) => `<section><h2>${title}</h2><p><strong>${e(p.name)}</strong></p>${
    p.addressLines.map((line) => `<p>${e(line)}</p>`).join('')}${
    p.taxId ? `<p>Tax ID: ${e(p.taxId)}</p>` : ''}</section>`;

  const rows = invoice.lines.map((line, i) => `<tr><td>${e(line.description)}</td>` +
    `<td class="n">${e(formatScaled(BigInt(line.quantityMilli), 3))}</td>` +
    `<td class="n">${money(line.unitPriceMinor)}</td>` +
    `<td class="n">${e(formatScaled(BigInt(line.taxRateScaled), 4))}%</td>` +
    `<td class="n">${money(totals.lineNetsMinor[i])}</td></tr>`).join('\n');

  const taxes = totals.taxes.map((t) =>
    `<tr><th>Tax ${e(t.ratePercent)}% on ${money(t.baseMinor)}</th><td class="n">${money(t.taxMinor)}</td></tr>`).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Invoice ${e(invoice.number)}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; color: #1b1b1b; margin: 0; }
  h1 { font-size: 24px; margin: 0 0 4px; }
  h2 { font-size: 11px; color: #555; margin: 0 0 4px; }
  p { margin: 0 0 2px; overflow-wrap: anywhere; }
  .parties { display: flex; gap: 32px; margin: 24px 0; }
  .parties section { flex: 1; min-width: 0; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; }
  th, td { padding: 6px 4px; border-bottom: 1px solid #ddd; vertical-align: top; }
  td { overflow-wrap: anywhere; }
  .n { text-align: right; white-space: nowrap; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  .totals { width: 60%; margin: 16px 0 0 auto; break-inside: avoid; }
  .totals .grand th, .totals .grand td { font-size: 15px; font-weight: bold; border-top: 2px solid #1b1b1b; }
  .notes { margin-top: 24px; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
</head>
<body>
<h1>Invoice ${e(invoice.number)}</h1>
<p>Issued ${e(invoice.issueDate)}</p>
${invoice.dueDate ? `<p>Due ${e(invoice.dueDate)}</p>` : ''}
<div class="parties">${party('From', invoice.seller)}${party('To', invoice.buyer)}</div>
<table>
<thead><tr><th>Description</th><th class="n">Quantity</th><th class="n">Unit price</th><th class="n">Tax</th><th class="n">Net (${e(invoice.currency)})</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<table class="totals">
<tr><th>Subtotal</th><td class="n">${money(totals.subtotalMinor)}</td></tr>
${taxes}
<tr class="grand"><th>Total ${e(invoice.currency)}</th><td class="n">${money(totals.totalMinor)}</td></tr>
</table>
${invoice.notes ? `<div class="notes">${e(invoice.notes)}</div>` : ''}
</body>
</html>
`;
}

module.exports = { escapeHtml, renderInvoice };
