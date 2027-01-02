# Changelog

## Unreleased

## 1.1.2 (2027-01-02)

- **Security**: `hono` 4.13.26 in the lockfile, a dependency of the MCP SDK. Its AWS Lambda
  adapters, which this server does not use, put the `Host` header into the request's URL unchecked
  ([GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m)).

## 1.1.1 (2026-12-31)

- **Security**: `ws` 8.23.4, the WebSocket library of the connections to relays. It fixes four
  denial-of-service advisories of the library:
  [GHSA-w7p6-25gg-jppr](https://github.com/advisories/GHSA-w7p6-25gg-jppr),
  [GHSA-rx28-c24h-x234](https://github.com/advisories/GHSA-rx28-c24h-x234),
  [GHSA-25qv-j4h4-x525](https://github.com/advisories/GHSA-25qv-j4h4-x525) and
  [GHSA-8862-65x6-997w](https://github.com/advisories/GHSA-8862-65x6-997w). Updating is
  recommended for a self-hosted server and for the Claude Desktop extension.

## 1.1.0 (2026-12-29)

- **Accounting export**: reads the invoices the sattle.me app sends to a client without a full
  address (their format of version 2), instead of failing with « newer format ». A self-hosted
  server is updated before the merchant's app sends such an invoice.
- **Payment tracking**: an invoice paid by bank card on its payment link is told « paid by card »,
  its money in the merchant's Stripe account, instead of « expired ». It has no line in the
  accounting export, which holds the payments in bitcoin.
- **Accounting export**: the sattle.me fees of each payment received, as the app publishes them, in
  the CSV's fee columns, and their total in the PDF report. Empty for a payment without any
  published.

## 1.0.1 (2026-12-05)

- **Accounting export**: the PDF report gives each line its amount in BTC, its value and the bitcoin
  price, with totals in BTC and in the currency, as the sattle.me app 3.0.2 does; the CSV ticks the
  bitcoin price and the fees by default and adds the price in the currency entered.
  `export_transactions` has no `unit` any more (ignored when a client still sends it).
- **Security**: `ws` 8.23.1, the WebSocket library of the connections to relays. A relay that sent
  pings without reading the answers could make the server's memory grow without bound
  ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)); such a connection is
  now closed. `cross-spawn` 7.1.2 in the lockfile (Windows advisories of the MCP SDK's client, which
  this server does not run).

## 1.0.0 (2026-11-26)

First public release.

- **Invoices from your AI app**: create sattle.me invoices with line items, VAT, a due date, a
  Bitcoin payment link and a PDF, numbered in the merchant's own series.
- **Payment tracking**: check whether an invoice is paid, over Lightning or on-chain, and list
  recent invoices.
- **One-message invoices**: when a message gives the client and every line, the invoice is made at
  once; otherwise it is previewed for the user to complete. An invoice already made is given back
  instead of being made again.
- **Invoice card**: in AI apps that support MCP Apps (Claude, ChatGPT…), an interactive card to
  complete, create and download the invoice in one click.
- **Accounting export**: the merchant's transactions over a period, as CSV or PDF, when the
  merchant allows it.
- **Multilingual**: invoices and PDFs in English, French, German (Germany and Switzerland),
  Italian, Spanish, Portuguese and Finnish.
- **Merchant control**: each assistant only gets the tools the merchant allowed in the sattle.me
  app; the server never spends funds.
- **Three ways to run it**: as a Claude Desktop extension (`.mcpb`), hosted with OAuth at
  `mcp.sattle.me`, or self-hosted with Docker, Render or `deploy/deploy.sh`.
- **Stateless and private**: no database and no key stored on the server; the assistant key is only
  held in memory for the request.
