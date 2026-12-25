'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateInvoice, calculateTotals } = require('../functions/invoice_pdf/lib/invoice');
const { renderInvoice } = require('../functions/invoice_pdf/lib/render');
const { sampleInvoice } = require('./helpers');

function render(changes) {
  const invoice = validateInvoice(sampleInvoice(changes));
  return renderInvoice(invoice, calculateTotals(invoice));
}

test('escapes markup in every free-text field', () => {
  const attack = `<img src=x onerror="alert(1)">'&`;
  const html = render({
    seller: { name: attack, addressLines: [attack], taxId: attack },
    buyer: { name: attack, addressLines: [attack] },
    lines: [{ description: attack, quantity: 1, unitPriceMinor: 100, taxRatePercent: 0 }],
    notes: attack
  });
  assert.ok(!html.includes('<img'));
  assert.equal(html.split('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;').length - 1, 7);
});

test('shows the totals and the due date', () => {
  const html = render();
  assert.match(html, /Total USD<\/th><td class="n">726\.42</);
  assert.match(html, /Tax 8\.25% on 659\.97/);
  assert.match(html, /Due 2026-12-31/);
});

test('leaves out optional parts that were not sent', () => {
  const input = sampleInvoice();
  delete input.dueDate;
  delete input.notes;
  const invoice = validateInvoice(input);
  const html = renderInvoice(invoice, calculateTotals(invoice));
  assert.ok(!html.includes('Due '));
  assert.ok(!html.includes('class="notes"'));
  assert.ok(!html.includes('null'));
});

test('loads nothing from outside the page', () => {
  assert.doesNotMatch(render(), /https?:|url\(|<script|<link/);
  assert.match(render(), /Content-Security-Policy" content="default-src 'none'/);
});
