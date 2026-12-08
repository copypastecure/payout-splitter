# Payout Splitter

A pure-frontend, **zero-upload** browser tool that validates Stripe & PayPal payout CSV exports against bank deposits and splits them into penny-balanced QuickBooks Online / Xero journal CSVs.

## Why Browser-Only & Zero Runtime Dependencies?

Payment exports contain sensitive customer and revenue data. This tool runs **100% inside your browser tab**:

- **`"dependencies": {}`** — zero third-party runtime packages.
- **0 file uploads** — open `DevTools → Network` before dropping your CSVs (or disconnect Wi-Fi after loading the page) to verify that no financial data ever leaves your machine.
- **Deterministic integer-cent math** — no floating-point drift and no silent guessing. Disputes, non-USD rows without FX memos, unmapped descriptions, and 1-cent bank discrepancies are explicitly flagged for human review.

## What It Handles

- **Stripe Payout Reconciliation / Balance CSVs**: groups by `automatic_payout_id`, extracts gross/fee/net, handles partial refunds, mixed-split memos (`ticket USD 80 + gift USD 11.71`), and invoice vs. settlement FX gain/loss memos.
- **PayPal Activity Download CSVs**: normalizes negative PayPal fee signs, skips & flags non-`Completed` rows, matches `General Withdrawal` sweeps to bank deposits.
- **Bank Deposits CSV (Optional)**: matches `Posted` dates and verifies `sum(net) === Deposit USD` down to the exact cent.
- **QBO / Xero Journal CSV Output**: emits balanced `JournalDate,JournalNo,AccountName,Debits,Credits,Description` entries plus downloadable plain-text audit notes.

## Quick Start

```bash
npm install
npm run dev
```

Run tests (includes exact verification against the 6-batch / 39-line / `$75,858.04` synthetic sample fixture):

```bash
npm test
```

## Build-Time Configuration

Copy `.env.example` to `.env` or pass environment variables directly at build time:

| Variable | Description |
| --- | --- |
| `VITE_GITHUB_REPO_URL` | Optional GitHub repo URL (e.g. `https://github.com/copypastecure/payout-splitter` or `copypastecure/payout-splitter`). When set, displays the open-source header bar (`GitHub Repo Link \| Star \| Fork`). When empty, the bar is omitted. |
| `VITE_CONTACT_EMAIL` | Contact email shown in the footer help card (default: `copypastecure@gmail.com`). |
| `VITE_TRAPDOOR_ENDPOINT` | Optional JSON POST endpoint (e.g. Formspree `https://formspree.io/f/xxxx`) for the footer contact form. Only sends what you type + `src` when you click Send. Falls back to `mailto:`, Copy Email, and GitHub Issue when unset. |
| `VITE_GOATCOUNTER_URL` | Optional cookieless GoatCounter `/count` URL (e.g. `https://copypastecure.goatcounter.com/count`). Fires a single 1×1 pixel ONCE on initial page load for `?src=` attribution (no third-party JS, **0 requests during CSV processing**). |
| `VITE_ANALYTICS_ENDPOINT` | Optional custom JSON POST endpoint for page-load-only `?src=` counting. **0 requests during CSV processing**. No-op when unset. |

### Build Examples

Without the GitHub header bar:

```bash
npm run build
```

With the open-source GitHub header bar (`repo | Star | Fork`):

```bash
VITE_GITHUB_REPO_URL=https://github.com/copypastecure/payout-splitter npm run build
```

Because `vite.config.ts` sets `base: './'`, the generated `dist/` folder deploys directly to GitHub Pages, Cloudflare Pages, Netlify, or any static file host.

## License

MIT
