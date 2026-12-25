# The prompt

Open this folder in Claude Code, Codex or Cursor, and paste this:

```text
Set up this repo as an invoice PDF API on Catalyst. Read README.md and AGENTS.md first.

1. Check that Node.js is 22 or later, the Catalyst CLI is installed and I'm logged in.
   If not, tell me what to run and wait.
2. Show me my Catalyst projects and ask which one to use. Don't pick one for me.
3. Run `catalyst init` for that project. Keep the existing catalyst.json and functions folder.
4. Create the InvoicePdfs table from README.md, if you have a tool for it. Otherwise tell me
   what to click and wait. Check that InvoiceNumber is unique and mandatory before going on.
5. Do the same for the Stratus bucket. Ask me for a name, and make it Authenticated, not Public.
   If it's the project's first bucket, I have to create it in the console.
   Then ask me to open SmartBrowz in the console and click Start Exploring.
6. Copy functions/invoice_pdf/catalyst-config.example.json to catalyst-config.json in the same folder.
   Fill in the bucket name and a new random INVOICE_API_KEY. Don't print the key and don't commit it.
7. Run `npm ci` and `npm test`. Then show me what will be deployed and ask before you deploy.
8. Run `catalyst deploy --only functions:invoice_pdf`.
9. Send samples/invoice.json twice. Expect 201, then 200. Then change one amount and
   send it again. Expect 409. Open the PDF link and tell me if anything looks wrong.
10. Tell me where to find the API key and which row and file the test left behind.
```
