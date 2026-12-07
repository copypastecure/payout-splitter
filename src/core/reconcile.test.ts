import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  detectCsvKind,
  exportJournalCsv,
  reconcilePayouts,
} from './reconcile';
import {
  SAMPLE_DEPOSITS_CSV,
  SAMPLE_PAYPAL_CSV,
  SAMPLE_STRIPE_CSV,
} from '../data/sampleFixture';

const EXPECTED_GOLDEN_JOURNAL = [
  'JournalDate,JournalNo,AccountName,Debits,Credits,Description',
  '12/01/2026,po_TEST01,Processor Clearing,14213.25,,Stripe payout po_TEST01 settlement',
  '12/01/2026,po_TEST01,Processing Fees,431.89,,Stripe payout po_TEST01 settlement',
  '12/01/2026,po_TEST01,FX Gain or Loss,0.60,,Stripe payout po_TEST01 settlement',
  '12/01/2026,po_TEST01,Donations,,7014.25,Stripe payout po_TEST01 settlement',
  '12/01/2026,po_TEST01,Program Fees,,5301.97,Stripe payout po_TEST01 settlement',
  '12/01/2026,po_TEST01,Event Revenue,,2329.52,Stripe payout po_TEST01 settlement',
  '12/02/2026,po_TEST02,Processor Clearing,11486.72,,Stripe payout po_TEST02 settlement',
  '12/02/2026,po_TEST02,Processing Fees,350.73,,Stripe payout po_TEST02 settlement',
  '12/02/2026,po_TEST02,Refunds,18.57,,Stripe payout po_TEST02 settlement',
  '12/02/2026,po_TEST02,Donations,,3869.33,Stripe payout po_TEST02 settlement',
  '12/02/2026,po_TEST02,Program Fees,,3740.34,Stripe payout po_TEST02 settlement',
  '12/02/2026,po_TEST02,Event Revenue,,4243.95,Stripe payout po_TEST02 settlement',
  '12/02/2026,po_TEST02,FX Gain or Loss,,2.40,Stripe payout po_TEST02 settlement',
  '12/03/2026,po_TEST03,Processor Clearing,11679.86,,Stripe payout po_TEST03 settlement',
  '12/03/2026,po_TEST03,Processing Fees,356.33,,Stripe payout po_TEST03 settlement',
  '12/03/2026,po_TEST03,Refunds,13.41,,Stripe payout po_TEST03 settlement',
  '12/03/2026,po_TEST03,FX Gain or Loss,0.68,,Stripe payout po_TEST03 settlement',
  '12/03/2026,po_TEST03,Donations,,2133.95,Stripe payout po_TEST03 settlement',
  '12/03/2026,po_TEST03,Program Fees,,7440.80,Stripe payout po_TEST03 settlement',
  '12/03/2026,po_TEST03,Event Revenue,,2475.53,Stripe payout po_TEST03 settlement',
  '12/14/2026,po_TEST04,Processor Clearing,13232.05,,Stripe payout po_TEST04 settlement',
  '12/14/2026,po_TEST04,Processing Fees,403.01,,Stripe payout po_TEST04 settlement',
  '12/14/2026,po_TEST04,Refunds,24.50,,Stripe payout po_TEST04 settlement',
  '12/14/2026,po_TEST04,Donations,,1294.17,Stripe payout po_TEST04 settlement',
  '12/14/2026,po_TEST04,Program Fees,,5472.15,Stripe payout po_TEST04 settlement',
  '12/14/2026,po_TEST04,Event Revenue,,6889.78,Stripe payout po_TEST04 settlement',
  '12/14/2026,po_TEST04,FX Gain or Loss,,3.46,Stripe payout po_TEST04 settlement',
  '12/28/2026,po_TEST05,Processor Clearing,12749.02,,Stripe payout po_TEST05 settlement',
  '12/28/2026,po_TEST05,Processing Fees,388.61,,Stripe payout po_TEST05 settlement',
  '12/28/2026,po_TEST05,Refunds,25.17,,Stripe payout po_TEST05 settlement',
  '12/28/2026,po_TEST05,FX Gain or Loss,3.22,,Stripe payout po_TEST05 settlement',
  '12/28/2026,po_TEST05,Donations,,4254.12,Stripe payout po_TEST05 settlement',
  '12/28/2026,po_TEST05,Program Fees,,4478.27,Stripe payout po_TEST05 settlement',
  '12/28/2026,po_TEST05,Event Revenue,,4433.63,Stripe payout po_TEST05 settlement',
  '12/21/2026,PPTESTDEC,Processor Clearing,12497.14,,PayPal withdrawal PPTESTDEC settlement',
  '12/21/2026,PPTESTDEC,Processing Fees,391.44,,PayPal withdrawal PPTESTDEC settlement',
  '12/21/2026,PPTESTDEC,Donations,,4807.29,PayPal withdrawal PPTESTDEC settlement',
  '12/21/2026,PPTESTDEC,Program Fees,,2451.55,PayPal withdrawal PPTESTDEC settlement',
  '12/21/2026,PPTESTDEC,Event Revenue,,5629.74,PayPal withdrawal PPTESTDEC settlement',
].join('\n');

describe('detectCsvKind', () => {
  it('identifies Stripe, PayPal, and Bank Deposits formats accurately', () => {
    expect(detectCsvKind(SAMPLE_STRIPE_CSV)).toBe('stripe');
    expect(detectCsvKind(SAMPLE_PAYPAL_CSV)).toBe('paypal');
    expect(detectCsvKind(SAMPLE_DEPOSITS_CSV)).toBe('deposits');
    expect(detectCsvKind('foo,bar,baz\n1,2,3')).toBe('unknown');
  });
});

describe('reconcilePayouts — golden sample fixture', () => {
  it('reproduces the exact 6-batch, 39-line, $75,858.04 balanced QBO journal', () => {
    const result = reconcilePayouts({
      stripeCsv: SAMPLE_STRIPE_CSV,
      paypalCsv: SAMPLE_PAYPAL_CSV,
      depositsCsv: SAMPLE_DEPOSITS_CSV,
      config: DEFAULT_CONFIG,
    });

    expect(result.stats.batchCount).toBe(6);
    expect(result.stats.journalLineCount).toBe(39);
    expect(result.stats.totalClearingCents).toBe(7585804);
    expect(result.stats.balancedBatchCount).toBe(6);
    expect(result.stats.bankMatchedCount).toBe(6);
    expect(result.stats.bankMismatchCount).toBe(0);
    expect(result.stats.flaggedCount).toBe(0);
    expect(result.stats.splitRowCount).toBe(10);
    expect(result.stats.fxRowCount).toBe(5);

    const csv = exportJournalCsv(result.allLines);
    expect(csv).toBe(EXPECTED_GOLDEN_JOURNAL);
  });
});

describe('reconcilePayouts — explicit human-review flagging', () => {
  it('flags unmapped descriptions and clears flag once overridden', () => {
    const stripeCsv = [
      'automatic_payout_id,balance_transaction_id,created_utc,reporting_category,currency,gross,fee,net,description',
      'po_X1,txn_1,2026-12-05 10:00:00,charge,usd,150.00,4.65,145.35,Mystery merch bundle #42',
    ].join('\n');

    const initial = reconcilePayouts({ stripeCsv, config: DEFAULT_CONFIG });
    expect(initial.stats.flaggedCount).toBe(1);
    expect(initial.flagged[0].code).toBe('unmapped_description');
    expect(initial.batches[0].isBalanced).toBe(true);

    const rowKey = initial.flagged[0].rowKey!;
    const resolved = reconcilePayouts({
      stripeCsv,
      config: DEFAULT_CONFIG,
      overrides: { [rowKey]: 'Merchandise Sales' },
    });

    expect(resolved.stats.flaggedCount).toBe(0);
    expect(resolved.stats.overrideCount).toBe(1);
    expect(resolved.batches[0].isBalanced).toBe(true);
    expect(resolved.allLines.some((l) => l.accountName === 'Merchandise Sales' && l.creditCents === 15000)).toBe(true);
  });

  it('flags 1-cent bank deposit discrepancy, disputes, and non-USD rows without FX memo', () => {
    const stripeCsv = [
      'automatic_payout_id,balance_transaction_id,created_utc,reporting_category,currency,gross,fee,net,description',
      'po_EDGE,txn_1,2026-12-05 10:00:00,charge,eur,100.00,3.20,96.80,Studio program',
      'po_EDGE,txn_2,2026-12-05 11:00:00,dispute,usd,-50.00,15.00,-65.00,Chargeback dispute',
    ].join('\n');

    const depositsCsv = [
      'Posted,Reference,Deposit USD',
      '12/06/2026,po_EDGE,31.79', // 1 cent off from 96.80 - 65.00 = 31.80
    ].join('\n');

    const result = reconcilePayouts({ stripeCsv, depositsCsv, config: DEFAULT_CONFIG });
    const codes = result.flagged.map((f) => f.code);
    expect(codes).toContain('non_usd_currency');
    expect(codes).toContain('unknown_category');
    expect(codes).toContain('bank_deposit_mismatch');
    expect(result.batches[0].bankStatus).toBe('mismatch');
    expect(result.batches[0].bankDiffCents).toBe(1);
    expect(result.batches[0].isBalanced).toBe(true);
  });

  it('flags split memos whose components do not sum to row gross', () => {
    const stripeCsv = [
      'automatic_payout_id,balance_transaction_id,created_utc,reporting_category,currency,gross,fee,net,description',
      'po_BADSPLIT,txn_1,2026-12-05 10:00:00,charge,usd,100.00,3.20,96.80,"Gala: ticket USD 80 + gift USD 15.00"',
    ].join('\n');

    const result = reconcilePayouts({ stripeCsv, config: DEFAULT_CONFIG });
    expect(result.flagged.some((f) => f.code === 'split_mismatch')).toBe(true);
    expect(result.batches[0].isBalanced).toBe(true);
  });
});
