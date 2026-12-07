import { parseCsvTable, stringifyCsv } from './csv';
import { formatCsvAmount, formatDisplayCurrency, formatUsDate, parseCents, toDateSortKey } from './money';
import type {
  BankDeposit,
  CsvKind,
  FlaggedItem,
  JournalLine,
  KeywordRule,
  PayoutBatch,
  ReconcileConfig,
  ReconcileInput,
  ReconcileResult,
  SpecialNote,
} from './types';

export const DEFAULT_CONFIG: ReconcileConfig = {
  accounts: {
    clearing: 'Processor Clearing',
    fees: 'Processing Fees',
    refunds: 'Refunds',
    fx: 'FX Gain or Loss',
    uncategorized: 'Uncategorized Income',
  },
  rules: [
    { id: 'rule-donations', account: 'Donations', keywords: 'gift, donation, donate' },
    { id: 'rule-programs', account: 'Program Fees', keywords: 'studio, workshop, program, class' },
    { id: 'rule-events', account: 'Event Revenue', keywords: 'ticket, gala, event, pass' },
  ],
};

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

export function detectCsvKind(rawCsv: string): CsvKind {
  const { headers } = parseCsvTable(rawCsv);
  if (headers.length === 0) return 'unknown';

  const normalized = new Set(headers.map(normalizeHeader));

  // Stripe payout reconciliation or balance transactions export
  if (
    (normalized.has('automatic payout id') || normalized.has('payout id')) &&
    normalized.has('gross') &&
    normalized.has('fee') &&
    normalized.has('net')
  ) {
    return 'stripe';
  }
  if (
    normalized.has('balance transaction id') &&
    normalized.has('reporting category') &&
    normalized.has('net')
  ) {
    return 'stripe';
  }

  // PayPal activity CSV download
  if (
    normalized.has('transaction id') &&
    normalized.has('type') &&
    normalized.has('gross') &&
    normalized.has('fee') &&
    normalized.has('net')
  ) {
    return 'paypal';
  }

  // Bank deposits reconciliation table
  const hasDate = normalized.has('posted') || normalized.has('date') || normalized.has('posted date');
  const hasRef = normalized.has('reference') || normalized.has('payout id') || normalized.has('ref');
  const hasAmount =
    normalized.has('deposit usd') ||
    normalized.has('deposit') ||
    normalized.has('amount') ||
    normalized.has('amount usd');

  if (hasDate && hasRef && hasAmount) {
    return 'deposits';
  }

  return 'unknown';
}

function getField(row: Record<string, string>, candidates: string[]): string {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(row)) {
    map.set(normalizeHeader(k), v);
  }
  for (const candidate of candidates) {
    const val = map.get(normalizeHeader(candidate));
    if (val !== undefined) return val;
  }
  return '';
}

function matchKeywordAccount(text: string, rules: KeywordRule[]): string | null {
  const haystack = text.toLowerCase();
  for (const rule of rules) {
    const account = rule.account.trim();
    if (!account) continue;
    const keywords = rule.keywords
      .split(',')
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    for (const kw of keywords) {
      if (haystack.includes(kw)) {
        return account;
      }
    }
  }
  return null;
}

interface ParsedSplit {
  matched: boolean;
  parts: Array<{ label: string; cents: number }>;
  sumCents: number;
}

/**
 * Parses mixed-allocation memos such as:
 *   Winter gala, "Lantern": ticket USD 80 + gift USD 11.71
 *   Workshop $120 + Donation $30
 */
function parseSplitMemo(description: string): ParsedSplit | null {
  if (!description.includes('+')) return null;

  // Strip optional leading event/prefix ending with ":" before splitting on "+"
  const colonIdx = description.indexOf(':');
  const body = colonIdx >= 0 ? description.slice(colonIdx + 1) : description;
  const segments = body.split('+').map((s) => s.trim()).filter(Boolean);
  if (segments.length < 2) return null;

  const partRegex = /^(.+?)\s+(?:USD|\$)\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)$/i;
  const parts: Array<{ label: string; cents: number }> = [];
  let sumCents = 0;

  for (const seg of segments) {
    const m = partRegex.exec(seg);
    if (!m) return null;
    const cents = parseCents(m[2]);
    if (Number.isNaN(cents)) return null;
    parts.push({ label: m[1].trim(), cents });
    sumCents += cents;
  }

  return { matched: true, parts, sumCents };
}

interface ParsedFx {
  invoiceCents: number;
  settledCents: number;
}

/**
 * Parses FX settlement memos such as:
 *   Studio program EUR 100; invoice USD 109.66; processor settles USD 109.06
 */
function parseFxMemo(description: string): ParsedFx | null {
  const invoiceMatch = /invoice\s+(?:USD|\$)\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i.exec(description);
  const settlesMatch = /(?:processor\s+)?settles?\s+(?:USD|\$)\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i.exec(
    description,
  );
  if (!invoiceMatch || !settlesMatch) return null;

  const invoiceCents = parseCents(invoiceMatch[1]);
  const settledCents = parseCents(settlesMatch[1]);
  if (Number.isNaN(invoiceCents) || Number.isNaN(settledCents)) return null;

  return { invoiceCents, settledCents };
}

interface NormalizedTx {
  source: 'stripe' | 'paypal';
  rowNumber: number;
  rowKey: string;
  batchRef: string;
  txId: string;
  dateRaw: string;
  kind: 'charge' | 'refund' | 'other';
  rawCategory: string;
  currency: string;
  grossCents: number;
  /** Always expressed as positive fee expense debit (negative means fee refunded) */
  feeCents: number;
  netCents: number;
  description: string;
}

interface BatchDraft {
  source: 'stripe' | 'paypal';
  batchRef: string;
  fallbackDate: string;
  withdrawalAmountCents?: number;
  txs: NormalizedTx[];
}

function parseBankDeposits(rawCsv: string): BankDeposit[] {
  const { rows } = parseCsvTable(rawCsv);
  const deposits: BankDeposit[] = [];
  rows.forEach((row, idx) => {
    const postedDate = formatUsDate(getField(row, ['Posted', 'Date', 'Posted Date']));
    const reference = getField(row, ['Reference', 'Payout ID', 'Ref']);
    const amountCents = parseCents(getField(row, ['Deposit USD', 'Deposit', 'Amount', 'Amount USD']));
    if (!reference || Number.isNaN(amountCents)) return;
    deposits.push({
      rowNumber: idx + 2,
      postedDate,
      reference,
      amountCents,
    });
  });
  return deposits;
}

function parseStripeBatches(rawCsv: string, flagged: FlaggedItem[]): BatchDraft[] {
  const { rows } = parseCsvTable(rawCsv);
  const batchMap = new Map<string, BatchDraft>();

  rows.forEach((row, idx) => {
    const rowNumber = idx + 2;
    const rawCategory = getField(row, ['reporting_category', 'type', 'category']).toLowerCase() || 'charge';

    // Ignore summary payout transfer lines if a Stripe Balance History export was dropped
    if (rawCategory === 'payout') return;

    const rawPayoutId = getField(row, ['automatic_payout_id', 'payout_id']);
    const batchRef = rawPayoutId || 'UNPAID_PENDING';
    const txId = getField(row, ['balance_transaction_id', 'id', 'txn_id']) || `stripe_row_${rowNumber}`;
    const dateRaw = getField(row, ['created_utc', 'created', 'date']);
    const currency = (getField(row, ['currency']) || 'usd').toLowerCase();
    const grossCents = parseCents(getField(row, ['gross', 'amount']));
    const feeCents = parseCents(getField(row, ['fee']));
    const netCents = parseCents(getField(row, ['net']));
    const description = getField(row, ['description', 'memo', 'item']);

    if (Number.isNaN(grossCents) || Number.isNaN(feeCents) || Number.isNaN(netCents)) {
      flagged.push({
        id: `stripe-nan-${rowNumber}`,
        source: 'stripe',
        batchRef,
        rowNumber,
        txId,
        description,
        amountCents: 0,
        severity: 'error',
        code: 'row_math_mismatch',
        reason: 'Could not parse numeric Gross, Fee, or Net amount on this row.',
        canOverrideAccount: false,
      });
      return;
    }

    if (!rawPayoutId) {
      flagged.push({
        id: `stripe-nopayout-${rowNumber}`,
        source: 'stripe',
        batchRef,
        rowNumber,
        txId,
        description,
        amountCents: netCents,
        severity: 'review',
        code: 'missing_payout_id',
        reason: 'Missing automatic_payout_id (likely still in transit / unpaid balance). Grouped into UNPAID_PENDING.',
        canOverrideAccount: false,
      });
    }

    if (grossCents - feeCents !== netCents) {
      flagged.push({
        id: `stripe-math-${rowNumber}`,
        source: 'stripe',
        batchRef,
        rowNumber,
        txId,
        description,
        amountCents: netCents,
        severity: 'error',
        code: 'row_math_mismatch',
        reason: `Row math mismatch: Gross (${formatDisplayCurrency(grossCents)}) - Fee (${formatDisplayCurrency(feeCents)}) != Net (${formatDisplayCurrency(netCents)}).`,
        canOverrideAccount: false,
      });
    }

    let kind: NormalizedTx['kind'] = 'other';
    if (rawCategory === 'charge' || rawCategory === 'payment') {
      kind = grossCents < 0 ? 'refund' : 'charge';
    } else if (rawCategory === 'refund' || rawCategory === 'payment_refund') {
      kind = 'refund';
    }

    const tx: NormalizedTx = {
      source: 'stripe',
      rowNumber,
      rowKey: `stripe:${rowNumber}:${txId}`,
      batchRef,
      txId,
      dateRaw,
      kind,
      rawCategory,
      currency,
      grossCents,
      feeCents,
      netCents,
      description,
    };

    let draft = batchMap.get(batchRef);
    if (!draft) {
      draft = {
        source: 'stripe',
        batchRef,
        fallbackDate: formatUsDate(dateRaw),
        txs: [],
      };
      batchMap.set(batchRef, draft);
    }
    draft.txs.push(tx);
    if (toDateSortKey(dateRaw) >= toDateSortKey(draft.fallbackDate)) {
      draft.fallbackDate = formatUsDate(dateRaw);
    }
  });

  return Array.from(batchMap.values());
}

function isPayPalWithdrawalType(typeStr: string): boolean {
  const lower = typeStr.toLowerCase();
  return (
    lower.includes('withdrawal') ||
    lower.includes('bank deposit to pp') ||
    lower.includes('transfer to bank') ||
    lower.includes('auto-sweep')
  );
}

function parsePayPalBatches(rawCsv: string, flagged: FlaggedItem[]): BatchDraft[] {
  const { rows } = parseCsvTable(rawCsv);

  interface RawPayPalEvent {
    rowNumber: number;
    dateRaw: string;
    dateKey: number;
    type: string;
    status: string;
    currency: string;
    grossCents: number;
    feeCents: number;
    netCents: number;
    txId: string;
    description: string;
    isWithdrawal: boolean;
  }

  const events: RawPayPalEvent[] = [];

  rows.forEach((row, idx) => {
    const rowNumber = idx + 2;
    const dateRaw = getField(row, ['Date']);
    const type = getField(row, ['Type']);
    const status = getField(row, ['Status']);
    const currency = (getField(row, ['Currency']) || 'usd').toLowerCase();
    const grossCents = parseCents(getField(row, ['Gross']));
    const rawFeeCents = parseCents(getField(row, ['Fee']));
    const netCents = parseCents(getField(row, ['Net']));
    const txId = getField(row, ['Transaction ID']) || `paypal_row_${rowNumber}`;
    const itemTitle = getField(row, ['Item Title', 'Subject', 'Description']);
    const payerName = getField(row, ['Name']);
    const description = itemTitle || payerName || type;

    if (status && status.toLowerCase() !== 'completed') {
      flagged.push({
        id: `paypal-status-${rowNumber}`,
        source: 'paypal',
        batchRef: 'PAYPAL',
        rowNumber,
        txId,
        description,
        amountCents: Number.isNaN(netCents) ? 0 : netCents,
        severity: 'review',
        code: 'non_completed_status',
        reason: `Skipped PayPal row with status "${status}" (only Completed rows settle to bank).`,
        canOverrideAccount: false,
      });
      return;
    }

    if (Number.isNaN(grossCents) || Number.isNaN(rawFeeCents) || Number.isNaN(netCents)) {
      flagged.push({
        id: `paypal-nan-${rowNumber}`,
        source: 'paypal',
        batchRef: 'PAYPAL',
        rowNumber,
        txId,
        description,
        amountCents: 0,
        severity: 'error',
        code: 'row_math_mismatch',
        reason: 'Could not parse numeric Gross, Fee, or Net amount on this PayPal row.',
        canOverrideAccount: false,
      });
      return;
    }

    // PayPal reports Fee as negative (e.g. -11.07) so Gross + Fee = Net.
    // Convert to positive fee expense debit: feeDebit = -rawFeeCents.
    const feeCents = -rawFeeCents;

    if (grossCents - feeCents !== netCents) {
      flagged.push({
        id: `paypal-math-${rowNumber}`,
        source: 'paypal',
        batchRef: 'PAYPAL',
        rowNumber,
        txId,
        description,
        amountCents: netCents,
        severity: 'error',
        code: 'row_math_mismatch',
        reason: `PayPal row math mismatch: Gross (${formatDisplayCurrency(grossCents)}) + Fee (${formatDisplayCurrency(rawFeeCents)}) != Net (${formatDisplayCurrency(netCents)}).`,
        canOverrideAccount: false,
      });
    }

    events.push({
      rowNumber,
      dateRaw,
      dateKey: toDateSortKey(dateRaw),
      type,
      status,
      currency,
      grossCents,
      feeCents,
      netCents,
      txId,
      description,
      isWithdrawal: isPayPalWithdrawalType(type),
    });
  });

  if (events.length === 0) return [];

  const withdrawals = events.filter((e) => e.isWithdrawal);
  const activities = events.filter((e) => !e.isWithdrawal);

  // If there are no withdrawal rows, group all activity into one open-balance batch and flag it
  if (withdrawals.length === 0) {
    const batchRef = 'PAYPAL_OPEN';
    const fallbackDate = formatUsDate(activities[activities.length - 1]?.dateRaw || '');
    const netSum = activities.reduce((acc, e) => acc + e.netCents, 0);
    flagged.push({
      id: 'paypal-no-withdrawal',
      source: 'paypal',
      batchRef,
      rowNumber: 1,
      txId: 'PAYPAL',
      description: 'No General Withdrawal / Bank Transfer row found in PayPal CSV',
      amountCents: netSum,
      severity: 'review',
      code: 'open_paypal_balance',
      reason:
        'PayPal CSV contains activity rows but no bank withdrawal sweep. Verify settlement date and bank deposit manually.',
      canOverrideAccount: false,
    });

    return [
      {
        source: 'paypal',
        batchRef,
        fallbackDate,
        txs: activities.map((e) => toPayPalNormalizedTx(e, batchRef)),
      },
    ];
  }

  // Partition activities chronologically into each withdrawal sweep
  const drafts: BatchDraft[] = [];
  let cursor = 0;

  withdrawals.forEach((w, idx) => {
    const batchRef = w.txId || `PAYPAL_${idx + 1}`;
    const bucket: RawPayPalEvent[] = [];

    if (withdrawals.length === 1) {
      // Single withdrawal sweep in the period: take all activity up to (or in) this period
      while (cursor < activities.length) {
        bucket.push(activities[cursor]);
        cursor++;
      }
    } else {
      while (cursor < activities.length && activities[cursor].dateKey <= w.dateKey) {
        bucket.push(activities[cursor]);
        cursor++;
      }
    }

    drafts.push({
      source: 'paypal',
      batchRef,
      fallbackDate: formatUsDate(w.dateRaw),
      withdrawalAmountCents: Math.abs(w.netCents),
      txs: bucket.map((e) => toPayPalNormalizedTx(e, batchRef)),
    });
  });

  // Any remaining activities after the last withdrawal
  if (cursor < activities.length) {
    const remaining = activities.slice(cursor);
    const batchRef = 'PAYPAL_UNSWEPT';
    const netSum = remaining.reduce((acc, e) => acc + e.netCents, 0);
    flagged.push({
      id: 'paypal-unswept',
      source: 'paypal',
      batchRef,
      rowNumber: remaining[0].rowNumber,
      txId: remaining[0].txId,
      description: `${remaining.length} PayPal transactions after last withdrawal`,
      amountCents: netSum,
      severity: 'review',
      code: 'open_paypal_balance',
      reason: 'Transactions occurred after the last withdrawal sweep in this file.',
      canOverrideAccount: false,
    });

    drafts.push({
      source: 'paypal',
      batchRef,
      fallbackDate: formatUsDate(remaining[remaining.length - 1].dateRaw),
      txs: remaining.map((e) => toPayPalNormalizedTx(e, batchRef)),
    });
  }

  return drafts;
}

function toPayPalNormalizedTx(
  e: {
    rowNumber: number;
    txId: string;
    dateRaw: string;
    type: string;
    currency: string;
    grossCents: number;
    feeCents: number;
    netCents: number;
    description: string;
  },
  batchRef: string,
): NormalizedTx {
  const lowerType = e.type.toLowerCase();
  let kind: NormalizedTx['kind'] = 'other';
  if (lowerType.includes('refund') || e.grossCents < 0) {
    kind = 'refund';
  } else if (
    lowerType.includes('payment') ||
    lowerType.includes('checkout') ||
    lowerType.includes('donation') ||
    lowerType.includes('subscription') ||
    lowerType.includes('invoice')
  ) {
    kind = 'charge';
  }

  return {
    source: 'paypal',
    rowNumber: e.rowNumber,
    rowKey: `paypal:${e.rowNumber}:${e.txId}`,
    batchRef,
    txId: e.txId,
    dateRaw: e.dateRaw,
    kind,
    rawCategory: e.type,
    currency: e.currency,
    grossCents: e.grossCents,
    feeCents: e.feeCents,
    netCents: e.netCents,
    description: e.description,
  };
}

export function reconcilePayouts(input: ReconcileInput): ReconcileResult {
  const { config, overrides = {} } = input;
  const flagged: FlaggedItem[] = [];
  const specialNotes: SpecialNote[] = [];

  const deposits = input.depositsCsv ? parseBankDeposits(input.depositsCsv) : [];
  const usedDepositIndexes = new Set<number>();

  const stripeDrafts = input.stripeCsv ? parseStripeBatches(input.stripeCsv, flagged) : [];
  const paypalDrafts = input.paypalCsv ? parsePayPalBatches(input.paypalCsv, flagged) : [];
  const allDrafts = [...stripeDrafts, ...paypalDrafts];

  const batches: PayoutBatch[] = [];
  let totalTxCount = 0;
  let splitRowCount = 0;
  let fxRowCount = 0;
  let overrideCount = 0;

  for (const draft of allDrafts) {
    // Match against bank deposits if provided
    let matchedDeposit: BankDeposit | null = null;
    if (deposits.length > 0) {
      // 1. Exact reference match (Stripe payout IDs or PayPal ref)
      const exactIdx = deposits.findIndex(
        (d, idx) => !usedDepositIndexes.has(idx) && d.reference.toLowerCase() === draft.batchRef.toLowerCase(),
      );
      if (exactIdx >= 0) {
        usedDepositIndexes.add(exactIdx);
        matchedDeposit = deposits[exactIdx];
      } else if (draft.source === 'paypal') {
        // 2. For PayPal withdrawals, match by exact withdrawal amount (and closest date)
        const targetAmount =
          draft.withdrawalAmountCents ??
          draft.txs.reduce((sum, tx) => sum + tx.netCents, 0);
        const amtIdx = deposits.findIndex(
          (d, idx) => !usedDepositIndexes.has(idx) && d.amountCents === targetAmount,
        );
        if (amtIdx >= 0) {
          usedDepositIndexes.add(amtIdx);
          matchedDeposit = deposits[amtIdx];
        }
      }
    }

    const journalNo = matchedDeposit ? matchedDeposit.reference : draft.batchRef;
    const journalDate = matchedDeposit ? matchedDeposit.postedDate : draft.fallbackDate;
    const batchDescription =
      draft.source === 'stripe'
        ? `Stripe payout ${journalNo} settlement`
        : `PayPal withdrawal ${journalNo} settlement`;

    let clearingCents = 0;
    let feesCents = 0;
    let refundsCents = 0;
    let fxNetCents = 0;

    // Track revenue credits per account name
    const revenueCredits = new Map<string, number>();
    const addRevenue = (account: string, cents: number) => {
      revenueCredits.set(account, (revenueCredits.get(account) ?? 0) + cents);
    };

    for (const tx of draft.txs) {
      totalTxCount++;
      clearingCents += tx.netCents;
      feesCents += tx.feeCents;

      const userOverride = overrides[tx.rowKey]?.trim();

      // Handle refunds
      if (tx.kind === 'refund') {
        const principalReturned = Math.abs(tx.grossCents);
        refundsCents += principalReturned;
        specialNotes.push({
          source: tx.source,
          batchRef: journalNo,
          txId: tx.txId,
          kind: 'refund',
          detail: `Refund ${formatDisplayCurrency(principalReturned)} debited to ${config.accounts.refunds} (${tx.description || tx.rawCategory}).`,
        });
        continue;
      }

      // Handle unrecognized categories (disputes, adjustments, chargebacks, reserves)
      if (tx.kind === 'other') {
        const targetAccount = userOverride || config.accounts.uncategorized;
        addRevenue(targetAccount, tx.grossCents);
        if (userOverride) {
          overrideCount++;
          specialNotes.push({
            source: tx.source,
            batchRef: journalNo,
            txId: tx.txId,
            kind: 'override',
            detail: `Manual override: ${tx.rawCategory} (${formatDisplayCurrency(tx.grossCents)}) -> ${userOverride}.`,
          });
        } else {
          flagged.push({
            id: `cat-${tx.rowKey}`,
            rowKey: tx.rowKey,
            source: tx.source,
            batchRef: journalNo,
            rowNumber: tx.rowNumber,
            txId: tx.txId,
            description: tx.description || tx.rawCategory,
            amountCents: tx.grossCents,
            severity: 'review',
            code: 'unknown_category',
            reason: `Unusual processor type "${tx.rawCategory}" (e.g., dispute or adjustment). Booked to ${targetAccount} for human verification.`,
            canOverrideAccount: true,
            currentAccount: targetAccount,
          });
        }
        continue;
      }

      // If user explicitly overrode this charge row's account, respect it cleanly
      if (userOverride) {
        overrideCount++;
        const fx = parseFxMemo(tx.description);
        if (fx && fx.settledCents === tx.grossCents) {
          fxRowCount++;
          addRevenue(userOverride, fx.invoiceCents);
          fxNetCents += fx.settledCents - fx.invoiceCents;
        } else {
          addRevenue(userOverride, tx.grossCents);
        }
        specialNotes.push({
          source: tx.source,
          batchRef: journalNo,
          txId: tx.txId,
          kind: 'override',
          detail: `Manual override: "${tx.description}" (${formatDisplayCurrency(tx.grossCents)}) -> ${userOverride}.`,
        });
        continue;
      }

      // 1. Check for mixed-split memo (e.g. ticket USD 80 + gift USD 11.71)
      const split = parseSplitMemo(tx.description);
      if (split) {
        if (split.sumCents !== tx.grossCents) {
          addRevenue(config.accounts.uncategorized, tx.grossCents);
          flagged.push({
            id: `split-sum-${tx.rowKey}`,
            rowKey: tx.rowKey,
            source: tx.source,
            batchRef: journalNo,
            rowNumber: tx.rowNumber,
            txId: tx.txId,
            description: tx.description,
            amountCents: tx.grossCents,
            severity: 'review',
            code: 'split_mismatch',
            reason: `Split parts sum to ${formatDisplayCurrency(split.sumCents)} but row Gross is ${formatDisplayCurrency(tx.grossCents)}. Needs manual check.`,
            canOverrideAccount: true,
            currentAccount: config.accounts.uncategorized,
          });
          continue;
        }

        const matchedParts = split.parts.map((part) => ({
          ...part,
          account: matchKeywordAccount(part.label, config.rules),
        }));

        const unmappedPart = matchedParts.find((p) => !p.account);
        if (unmappedPart) {
          addRevenue(config.accounts.uncategorized, tx.grossCents);
          flagged.push({
            id: `split-rule-${tx.rowKey}`,
            rowKey: tx.rowKey,
            source: tx.source,
            batchRef: journalNo,
            rowNumber: tx.rowNumber,
            txId: tx.txId,
            description: tx.description,
            amountCents: tx.grossCents,
            severity: 'review',
            code: 'split_mismatch',
            reason: `Split component "${unmappedPart.label}" did not match any revenue keyword rule.`,
            canOverrideAccount: true,
            currentAccount: config.accounts.uncategorized,
          });
          continue;
        }

        splitRowCount++;
        const summary = matchedParts
          .map((p) => `${p.account} ${formatDisplayCurrency(p.cents)}`)
          .join(' + ');
        for (const p of matchedParts) {
          addRevenue(p.account!, p.cents);
        }
        specialNotes.push({
          source: tx.source,
          batchRef: journalNo,
          txId: tx.txId,
          kind: 'split',
          detail: `Split ${formatDisplayCurrency(tx.grossCents)} -> ${summary}.`,
        });
        continue;
      }

      // 2. Check for FX invoice vs settlement memo
      const fx = parseFxMemo(tx.description);
      if (fx) {
        const matchedAccount = matchKeywordAccount(tx.description, config.rules);
        if (fx.settledCents !== tx.grossCents) {
          const fallbackAcc = matchedAccount || config.accounts.uncategorized;
          addRevenue(fallbackAcc, tx.grossCents);
          flagged.push({
            id: `fx-sum-${tx.rowKey}`,
            rowKey: tx.rowKey,
            source: tx.source,
            batchRef: journalNo,
            rowNumber: tx.rowNumber,
            txId: tx.txId,
            description: tx.description,
            amountCents: tx.grossCents,
            severity: 'review',
            code: 'fx_mismatch',
            reason: `FX memo settles amount (${formatDisplayCurrency(fx.settledCents)}) differs from row Gross (${formatDisplayCurrency(tx.grossCents)}).`,
            canOverrideAccount: true,
            currentAccount: fallbackAcc,
          });
          continue;
        }

        const fxDelta = fx.settledCents - fx.invoiceCents;
        const targetAcc = matchedAccount || config.accounts.uncategorized;
        addRevenue(targetAcc, fx.invoiceCents);
        fxNetCents += fxDelta;
        fxRowCount++;

        if (!matchedAccount) {
          flagged.push({
            id: `fx-unmapped-${tx.rowKey}`,
            rowKey: tx.rowKey,
            source: tx.source,
            batchRef: journalNo,
            rowNumber: tx.rowNumber,
            txId: tx.txId,
            description: tx.description,
            amountCents: fx.invoiceCents,
            severity: 'review',
            code: 'unmapped_description',
            reason: `FX difference extracted, but description did not match any revenue keyword rule. Placed in ${targetAcc}.`,
            canOverrideAccount: true,
            currentAccount: targetAcc,
          });
        } else {
          const fxLabel =
            fxDelta < 0
              ? `FX loss ${formatDisplayCurrency(Math.abs(fxDelta))} (Dr)`
              : `FX gain ${formatDisplayCurrency(fxDelta)} (Cr)`;
          specialNotes.push({
            source: tx.source,
            batchRef: journalNo,
            txId: tx.txId,
            kind: 'fx',
            detail: `${targetAcc} invoiced ${formatDisplayCurrency(fx.invoiceCents)}, settled ${formatDisplayCurrency(fx.settledCents)} -> ${fxLabel}.`,
          });
        }
        continue;
      }

      // 3. Flag non-USD transactions that have no FX settlement memo
      if (tx.currency && tx.currency !== 'usd') {
        const matchedAccount = matchKeywordAccount(tx.description, config.rules);
        const targetAcc = matchedAccount || config.accounts.uncategorized;
        addRevenue(targetAcc, tx.grossCents);
        flagged.push({
          id: `fx-curr-${tx.rowKey}`,
          rowKey: tx.rowKey,
          source: tx.source,
          batchRef: journalNo,
          rowNumber: tx.rowNumber,
          txId: tx.txId,
          description: tx.description,
          amountCents: tx.grossCents,
          severity: 'review',
          code: 'non_usd_currency',
          reason: `Row currency is ${tx.currency.toUpperCase()} with no invoice/settlement FX memo. Verify exchange rate before importing.`,
          canOverrideAccount: true,
          currentAccount: targetAcc,
        });
        continue;
      }

      // 4. Standard single-account keyword matching
      const matchedAccount = matchKeywordAccount(tx.description, config.rules);
      if (matchedAccount) {
        addRevenue(matchedAccount, tx.grossCents);
      } else {
        addRevenue(config.accounts.uncategorized, tx.grossCents);
        flagged.push({
          id: `unmapped-${tx.rowKey}`,
          rowKey: tx.rowKey,
          source: tx.source,
          batchRef: journalNo,
          rowNumber: tx.rowNumber,
          txId: tx.txId,
          description: tx.description || '(empty description)',
          amountCents: tx.grossCents,
          severity: 'review',
          code: 'unmapped_description',
          reason: `No keyword rule matched "${tx.description || '(empty)'}". Booked to ${config.accounts.uncategorized} until you assign an account or add a rule.`,
          canOverrideAccount: true,
          currentAccount: config.accounts.uncategorized,
        });
      }
    }

    // Bank deposit reconciliation check
    let bankExpectedCents: number | null = null;
    let bankStatus: PayoutBatch['bankStatus'] = 'unverified';
    let bankDiffCents = 0;

    if (matchedDeposit) {
      bankExpectedCents = matchedDeposit.amountCents;
      bankDiffCents = clearingCents - matchedDeposit.amountCents;
      if (bankDiffCents === 0) {
        bankStatus = 'matched';
      } else {
        bankStatus = 'mismatch';
        flagged.push({
          id: `bank-diff-${journalNo}`,
          source: draft.source,
          batchRef: journalNo,
          rowNumber: matchedDeposit.rowNumber,
          txId: journalNo,
          description: `Bank deposit ${journalNo} (${matchedDeposit.postedDate})`,
          amountCents: bankDiffCents,
          severity: 'error',
          code: 'bank_deposit_mismatch',
          reason: `Processor net sum (${formatDisplayCurrency(clearingCents)}) differs from bank deposit (${formatDisplayCurrency(matchedDeposit.amountCents)}) by ${formatDisplayCurrency(bankDiffCents, true)}.`,
          canOverrideAccount: false,
        });
      }
    } else if (draft.source === 'paypal' && draft.withdrawalAmountCents !== undefined) {
      // Even without a bank CSV, cross-check PayPal activity net against the withdrawal sweep line!
      const sweepDiff = clearingCents - draft.withdrawalAmountCents;
      if (sweepDiff !== 0) {
        bankExpectedCents = draft.withdrawalAmountCents;
        bankStatus = 'mismatch';
        bankDiffCents = sweepDiff;
        flagged.push({
          id: `paypal-sweep-diff-${journalNo}`,
          source: 'paypal',
          batchRef: journalNo,
          rowNumber: 1,
          txId: journalNo,
          description: `PayPal withdrawal sweep ${journalNo}`,
          amountCents: sweepDiff,
          severity: 'error',
          code: 'bank_deposit_mismatch',
          reason: `PayPal activity net (${formatDisplayCurrency(clearingCents)}) does not equal withdrawal sweep (${formatDisplayCurrency(draft.withdrawalAmountCents)}) by ${formatDisplayCurrency(sweepDiff, true)}. Check opening balance or held funds.`,
          canOverrideAccount: false,
        });
      }
    }

    // Assemble consolidated journal lines in deterministic accounting order
    const lines: JournalLine[] = [];
    const pushLine = (accountName: string, debitCents: number, creditCents: number) => {
      if (debitCents === 0 && creditCents === 0) return;
      lines.push({
        journalDate,
        journalNo,
        accountName,
        debitCents,
        creditCents,
        description: batchDescription,
      });
    };

    // 1. Processor Clearing
    if (clearingCents >= 0) {
      pushLine(config.accounts.clearing, clearingCents, 0);
    } else {
      pushLine(config.accounts.clearing, 0, Math.abs(clearingCents));
    }

    // 2. Processing Fees
    if (feesCents >= 0) {
      pushLine(config.accounts.fees, feesCents, 0);
    } else {
      pushLine(config.accounts.fees, 0, Math.abs(feesCents));
    }

    // 3. Refunds
    if (refundsCents > 0) {
      pushLine(config.accounts.refunds, refundsCents, 0);
    }

    // 4. FX Loss (Debit)
    if (fxNetCents < 0) {
      pushLine(config.accounts.fx, Math.abs(fxNetCents), 0);
    }

    // 5. Revenue accounts in configured rule order, followed by any custom / uncategorized accounts
    const orderedRevenueAccounts: string[] = [];
    for (const rule of config.rules) {
      const acc = rule.account.trim();
      if (acc && !orderedRevenueAccounts.includes(acc)) {
        orderedRevenueAccounts.push(acc);
      }
    }
    for (const acc of revenueCredits.keys()) {
      if (!orderedRevenueAccounts.includes(acc)) {
        orderedRevenueAccounts.push(acc);
      }
    }

    for (const acc of orderedRevenueAccounts) {
      const amount = revenueCredits.get(acc) ?? 0;
      if (amount > 0) {
        pushLine(acc, 0, amount);
      } else if (amount < 0) {
        pushLine(acc, Math.abs(amount), 0);
      }
    }

    // 6. FX Gain (Credit)
    if (fxNetCents > 0) {
      pushLine(config.accounts.fx, 0, fxNetCents);
    }

    const totalDebitsCents = lines.reduce((sum, l) => sum + l.debitCents, 0);
    const totalCreditsCents = lines.reduce((sum, l) => sum + l.creditCents, 0);

    batches.push({
      source: draft.source,
      journalNo,
      journalDate,
      description: batchDescription,
      transactionCount: draft.txs.length,
      clearingCents,
      feesCents,
      refundsCents,
      fxNetCents,
      bankExpectedCents,
      bankStatus,
      bankDiffCents,
      totalDebitsCents,
      totalCreditsCents,
      isBalanced: totalDebitsCents === totalCreditsCents,
      lines,
    });
  }

  // Flag any bank deposits that never matched a processor batch
  const unmatchedDeposits: BankDeposit[] = [];
  deposits.forEach((dep, idx) => {
    if (!usedDepositIndexes.has(idx)) {
      unmatchedDeposits.push(dep);
      flagged.push({
        id: `unmatched-dep-${dep.rowNumber}`,
        source: 'deposits',
        batchRef: dep.reference,
        rowNumber: dep.rowNumber,
        txId: dep.reference,
        description: `Unmatched bank deposit on ${dep.postedDate}`,
        amountCents: dep.amountCents,
        severity: 'review',
        code: 'unmatched_bank_deposit',
        reason: `Bank deposit ${dep.reference} (${formatDisplayCurrency(dep.amountCents)}) did not match any uploaded Stripe or PayPal batch.`,
        canOverrideAccount: false,
      });
    }
  });

  const allLines = batches.flatMap((b) => b.lines);

  return {
    batches,
    allLines,
    flagged,
    specialNotes,
    unmatchedDeposits,
    stats: {
      batchCount: batches.length,
      transactionCount: totalTxCount,
      journalLineCount: allLines.length,
      totalClearingCents: batches.reduce((s, b) => s + b.clearingCents, 0),
      totalFeesCents: batches.reduce((s, b) => s + b.feesCents, 0),
      totalRefundsCents: batches.reduce((s, b) => s + b.refundsCents, 0),
      balancedBatchCount: batches.filter((b) => b.isBalanced).length,
      bankMatchedCount: batches.filter((b) => b.bankStatus === 'matched').length,
      bankMismatchCount: batches.filter((b) => b.bankStatus === 'mismatch').length,
      flaggedCount: flagged.length,
      splitRowCount,
      fxRowCount,
      overrideCount,
    },
  };
}

export function exportJournalCsv(lines: JournalLine[]): string {
  const headers = ['JournalDate', 'JournalNo', 'AccountName', 'Debits', 'Credits', 'Description'];
  const rows = lines.map((line) => [
    line.journalDate,
    line.journalNo,
    line.accountName,
    formatCsvAmount(line.debitCents),
    formatCsvAmount(line.creditCents),
    line.description,
  ]);
  return stringifyCsv(headers, rows);
}

export function exportAuditNotes(result: ReconcileResult): string {
  const out: string[] = [
    'PAYOUT SPLITTER — RECONCILIATION AUDIT WORKPAPER',
    '================================================',
    `Batches processed:      ${result.stats.batchCount}`,
    `Source transactions:    ${result.stats.transactionCount}`,
    `Journal lines emitted:  ${result.stats.journalLineCount}`,
    `Total clearing debit:   ${formatDisplayCurrency(result.stats.totalClearingCents)}`,
    `Total processing fees:  ${formatDisplayCurrency(result.stats.totalFeesCents)}`,
    `Total refunds:          ${formatDisplayCurrency(result.stats.totalRefundsCents)}`,
    `Double-entry balanced:  ${result.stats.balancedBatchCount}/${result.stats.batchCount}`,
    `Bank-matched batches:   ${result.stats.bankMatchedCount}/${result.stats.batchCount}`,
    `Rows flagged for check: ${result.stats.flaggedCount}`,
    '',
    'BATCH SUMMARY',
    '-------------',
  ];

  for (const b of result.batches) {
    const bankNote =
      b.bankStatus === 'matched'
        ? 'Bank matched ($0.00 diff)'
        : b.bankStatus === 'mismatch'
          ? `BANK MISMATCH (${formatDisplayCurrency(b.bankDiffCents, true)})`
          : 'Unverified (no bank deposit row)';
    out.push(
      `${b.journalDate}  ${b.journalNo.padEnd(14)}  Clearing ${formatDisplayCurrency(b.clearingCents).padStart(11)}  ` +
        `Debits=${formatDisplayCurrency(b.totalDebitsCents)} Credits=${formatDisplayCurrency(b.totalCreditsCents)}  [${bankNote}]`,
    );
  }

  if (result.flagged.length > 0) {
    out.push('', 'FLAGGED FOR HUMAN REVIEW', '------------------------');
    for (const f of result.flagged) {
      out.push(`[${f.severity.toUpperCase()}] ${f.source} row ${f.rowNumber} (${f.batchRef} / ${f.txId}): ${f.reason}`);
    }
  }

  if (result.specialNotes.length > 0) {
    out.push('', 'SPECIAL PARSED ITEMS (SPLITS / FX / REFUNDS / OVERRIDES)', '--------------------------------------------------------');
    for (const n of result.specialNotes) {
      out.push(`[${n.kind.toUpperCase()}] ${n.batchRef} ${n.txId}: ${n.detail}`);
    }
  }

  out.push(
    '',
    'PRE-IMPORT CHECKLIST',
    '--------------------',
    '1. Confirm every AccountName matches your Chart of Accounts spelling in QuickBooks Online / Xero.',
    '2. Verify your bank feed deposits are posted Dr Operating / Cr Processor Clearing so Processor Clearing nets to $0.00.',
  );

  return out.join('\n');
}
