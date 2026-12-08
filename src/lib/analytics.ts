/**
 * Optional, page-load-only attribution helper (?src=).
 *
 * Privacy & zero-upload guarantee:
 * - Strictly NO network calls are ever made while loading, parsing, editing, or exporting CSVs.
 * - Optional visit counting runs ONCE on initial page load (before any file is touched),
 *   and is a strict NO-OP when neither VITE_GOATCOUNTER_URL nor VITE_ANALYTICS_ENDPOINT is set.
 * - Never loads third-party JavaScript, never sets cookies, and never reads file data.
 */

export function getAttributionSource(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = (params.get('src') || params.get('utm_source') || 'direct').trim();
    const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 64);
    return safe || 'direct';
  } catch {
    return 'direct';
  }
}

export function trackPageLoad(): void {
  const src = getAttributionSource();

  // Option 1: GoatCounter cookieless 1x1 pixel (no external JS loaded)
  const goatcounterUrl = (import.meta.env.VITE_GOATCOUNTER_URL || '').trim();
  if (goatcounterUrl) {
    try {
      const qs = new URLSearchParams({
        p: `/payout-splitter/${src}`,
        t: document.title || 'Payout Splitter',
        r: document.referrer || '',
        rnd: String(Date.now()),
      });
      const sep = goatcounterUrl.includes('?') ? '&' : '?';
      const img = new Image();
      img.referrerPolicy = 'no-referrer-when-downgrade';
      img.src = `${goatcounterUrl}${sep}${qs.toString()}`;
    } catch {
      // Never interrupt local user workflow
    }
  }

  // Option 2: Custom JSON webhook endpoint (page_view only)
  const endpoint = (import.meta.env.VITE_ANALYTICS_ENDPOINT || '').trim();
  if (endpoint) {
    const payload = JSON.stringify({
      tool: 'payout-splitter',
      event: 'page_view',
      src,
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
}
