export type CsvKind = 'stripe' | 'paypal' | 'deposits' | 'unknown';

export interface KeywordRule {
  id: string;
  account: string;
  /** Comma-separated keywords matched case-insensitively against item description */
  keywords: string;
}

export interface SystemAccounts {
  clearing: string;
  fees: string;
  refunds: string;
  fx: string;
  uncategorized: string;
}

export interface ReconcileConfig {
  accounts: SystemAccounts;
  rules: KeywordRule[];
}

export interface UploadedCsv {
  name: string;
  content: string;
  rowCount: number;
}

export interface BankDeposit {
  rowNumber: number;
  postedDate: string;
  reference: string;
  amountCents: number;
}

export interface JournalLine {
  journalDate: string;
  journalNo: string;
  accountName: string;
  debitCents: number;
  creditCents: number;
  description: string;
}

export type FlagSeverity = 'review' | 'error';

export type FlagCode =
  | 'unmapped_description'
  | 'split_mismatch'
  | 'fx_mismatch'
  | 'non_usd_currency'
  | 'non_completed_status'
  | 'unknown_category'
  | 'row_math_mismatch'
  | 'bank_deposit_mismatch'
  | 'missing_payout_id'
  | 'open_paypal_balance'
  | 'unmatched_bank_deposit';

export interface FlaggedItem {
  id: string;
  /** Row override key when this flag belongs to a specific transaction row */
  rowKey?: string;
  source: 'stripe' | 'paypal' | 'deposits';
  batchRef: string;
  rowNumber: number;
  txId: string;
  description: string;
  amountCents: number;
  severity: FlagSeverity;
  code: FlagCode;
  reason: string;
  canOverrideAccount: boolean;
  currentAccount?: string;
}

export interface SpecialNote {
  source: 'stripe' | 'paypal';
  batchRef: string;
  txId: string;
  kind: 'split' | 'fx' | 'refund' | 'override';
  detail: string;
}

export interface PayoutBatch {
  source: 'stripe' | 'paypal';
  journalNo: string;
  journalDate: string;
  description: string;
  transactionCount: number;
  clearingCents: number;
  feesCents: number;
  refundsCents: number;
  /** Positive = net FX gain (credit); negative = net FX loss (debit) */
  fxNetCents: number;
  bankExpectedCents: number | null;
  bankStatus: 'matched' | 'mismatch' | 'unverified';
  bankDiffCents: number;
  totalDebitsCents: number;
  totalCreditsCents: number;
  isBalanced: boolean;
  lines: JournalLine[];
}

export interface ReconcileInput {
  stripeCsv?: string;
  paypalCsv?: string;
  depositsCsv?: string;
  config: ReconcileConfig;
  /** Map of rowKey -> account name manually chosen by the user */
  overrides?: Record<string, string>;
}

export interface ReconcileResult {
  batches: PayoutBatch[];
  allLines: JournalLine[];
  flagged: FlaggedItem[];
  specialNotes: SpecialNote[];
  unmatchedDeposits: BankDeposit[];
  stats: {
    batchCount: number;
    transactionCount: number;
    journalLineCount: number;
    totalClearingCents: number;
    totalFeesCents: number;
    totalRefundsCents: number;
    balancedBatchCount: number;
    bankMatchedCount: number;
    bankMismatchCount: number;
    flaggedCount: number;
    splitRowCount: number;
    fxRowCount: number;
    overrideCount: number;
  };
}
