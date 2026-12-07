/**
 * Optional, transparent anonymous event hook for measuring tool runs (?src= attribution).
 *
 * Privacy guarantee:
 * - Strictly NO-OP when VITE_ANALYTICS_ENDPOINT is unset (0 network requests).
 * - Never reads or transmits CSV contents, file names, transaction amounts, or emails.
 */

export type FunnelEventName =
  | 'l1_view'
  | 'l2_load_sample'
  | 'l2_load_own_csv'
  | 'l2_export_csv'
  | 'l2_copy_csv'
  | 'l3_trapdoor_submit';

export function getAttributionSource(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const src = params.get('src') || params.get('utm_source') || 'direct';
    return src.slice(0, 64);
  } catch {
    return 'direct';
  }
}

export function trackEvent(event: FunnelEventName): void {
  const endpoint = (import.meta.env.VITE_ANALYTICS_ENDPOINT || '').trim();
  if (!endpoint) return;

  const payload = JSON.stringify({
    tool: 'payout-splitter',
    event,
    src: getAttributionSource(),
    ts: new Date().toISOString(),
  });

  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon(endpoint, new Blob([payload], { type: 'application/json' }));
    } else {
      void fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      });
    }
  } catch {
    // Never interrupt local user workflow
  }
}
