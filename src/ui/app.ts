import { parseCsvTable } from '../core/csv';
import { formatDisplayCurrency, formatTabularAmount } from '../core/money';
import {
  DEFAULT_CONFIG,
  detectCsvKind,
  exportAuditNotes,
  exportJournalCsv,
  reconcilePayouts,
} from '../core/reconcile';
import type {
  JournalLine,
  PayoutBatch,
  ReconcileConfig,
  ReconcileResult,
  UploadedCsv,
} from '../core/types';
import {
  SAMPLE_DEPOSITS_CSV,
  SAMPLE_PAYPAL_CSV,
  SAMPLE_STRIPE_CSV,
} from '../data/sampleFixture';
import { getAttributionSource, trackPageLoad } from '../lib/analytics';
import { getConfiguredGitHubRepo } from '../lib/github';
import { icons } from './icons';

type FileSlot = 'stripe' | 'paypal' | 'deposits';

interface AppState {
  files: Partial<Record<FileSlot, UploadedCsv>>;
  isSampleLoaded: boolean;
  config: ReconcileConfig;
  overrides: Record<string, string>;
  selectedBatch: string;
  showVerifyTip: boolean;
  showSpecialNotes: boolean;
  rulesOpen: boolean;
  toast: string | null;
  trapdoorEmail: string;
  trapdoorNote: string;
  trapdoorStatus: string | null;
  trapdoorSending: boolean;
}

function cloneDefaultConfig(): ReconcileConfig {
  return {
    accounts: { ...DEFAULT_CONFIG.accounts },
    rules: DEFAULT_CONFIG.rules.map((r) => ({ ...r })),
  };
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function mountApp(root: HTMLElement): void {
  const githubRepo = getConfiguredGitHubRepo();
  const contactEmail = (import.meta.env.VITE_CONTACT_EMAIL || 'copypastecure@gmail.com').trim();
  const trapdoorEndpoint = (import.meta.env.VITE_TRAPDOOR_ENDPOINT || '').trim();
  const web3formsKey = (import.meta.env.VITE_WEB3FORMS_KEY || '').trim();
  const hasRemoteContact = Boolean(web3formsKey || trapdoorEndpoint);

  const state: AppState = {
    files: {},
    isSampleLoaded: false,
    config: cloneDefaultConfig(),
    overrides: {},
    selectedBatch: 'ALL',
    showVerifyTip: false,
    showSpecialNotes: false,
    rulesOpen: false,
    toast: null,
    trapdoorEmail: '',
    trapdoorNote: '',
    trapdoorStatus: null,
    trapdoorSending: false,
  };

  let toastTimer: number | null = null;
  let lastResult: ReconcileResult | null = null;

  trackPageLoad();

  function showToast(message: string): void {
    state.toast = message;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      state.toast = null;
      renderToastOnly();
    }, 3200);
    renderToastOnly();
  }

  function renderToastOnly(): void {
    const existing = root.querySelector('.toast');
    if (existing) existing.remove();
    if (state.toast) {
      const el = document.createElement('div');
      el.className = 'toast';
      el.setAttribute('role', 'status');
      el.textContent = state.toast;
      root.appendChild(el);
    }
  }

  function hasAnyProcessorFile(): boolean {
    return Boolean(state.files.stripe || state.files.paypal);
  }

  function computeResult(): ReconcileResult | null {
    if (!hasAnyProcessorFile()) return null;
    const res = reconcilePayouts({
      stripeCsv: state.files.stripe?.content,
      paypalCsv: state.files.paypal?.content,
      depositsCsv: state.files.deposits?.content,
      config: state.config,
      overrides: state.overrides,
    });

    if (
      state.selectedBatch !== 'ALL' &&
      !res.batches.some((b) => b.journalNo === state.selectedBatch)
    ) {
      state.selectedBatch = 'ALL';
    }
    return res;
  }

  function getKnownAccountNames(): string[] {
    const set = new Set<string>();
    for (const rule of state.config.rules) {
      if (rule.account.trim()) set.add(rule.account.trim());
    }
    set.add(state.config.accounts.uncategorized);
    set.add(state.config.accounts.refunds);
    set.add(state.config.accounts.fees);
    set.add(state.config.accounts.fx);
    for (const val of Object.values(state.overrides)) {
      if (val.trim()) set.add(val.trim());
    }
    return Array.from(set);
  }

  async function ingestFiles(fileList: FileList | File[], preferredSlot: FileSlot): Promise<void> {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const routedNotes: string[] = [];
    let loadedAny = false;

    for (const file of files) {
      const content = await file.text();
      const { rows } = parseCsvTable(content);
      const detected = detectCsvKind(content);
      const targetSlot: FileSlot = detected !== 'unknown' ? detected : preferredSlot;

      state.files[targetSlot] = {
        name: file.name,
        content,
        rowCount: rows.length,
      };
      state.isSampleLoaded = false;
      loadedAny = true;

      if (detected !== 'unknown' && detected !== preferredSlot) {
        routedNotes.push(`${file.name} -> ${slotLabel(targetSlot)}`);
      }
    }

    if (loadedAny) {
      state.overrides = {};
      state.selectedBatch = 'ALL';
      render();
      if (routedNotes.length > 0) {
        showToast(`Auto-detected format: ${routedNotes.join(', ')}`);
      } else {
        showToast(`Loaded ${files.length === 1 ? files[0].name : `${files.length} files`} locally.`);
      }
    }
  }

  function loadSampleData(): void {
    state.files = {
      stripe: {
        name: 'sample-stripe.csv',
        content: SAMPLE_STRIPE_CSV,
        rowCount: parseCsvTable(SAMPLE_STRIPE_CSV).rows.length,
      },
      paypal: {
        name: 'sample-paypal.csv',
        content: SAMPLE_PAYPAL_CSV,
        rowCount: parseCsvTable(SAMPLE_PAYPAL_CSV).rows.length,
      },
      deposits: {
        name: 'sample-deposits.csv',
        content: SAMPLE_DEPOSITS_CSV,
        rowCount: parseCsvTable(SAMPLE_DEPOSITS_CSV).rows.length,
      },
    };
    state.isSampleLoaded = true;
    state.config = cloneDefaultConfig();
    state.overrides = {};
    state.selectedBatch = 'ALL';
    render();
    showToast('Loaded synthetic mock sample (6 payouts, $75,858.04).');
  }

  function clearAll(): void {
    state.files = {};
    state.isSampleLoaded = false;
    state.overrides = {};
    state.selectedBatch = 'ALL';
    render();
  }

  function slotLabel(slot: FileSlot): string {
    if (slot === 'stripe') return 'Stripe Payout CSV';
    if (slot === 'paypal') return 'PayPal Activity CSV';
    return 'Bank Deposits CSV';
  }

  function renderGitHubBar(): string {
    if (!githubRepo) return '';
    return `
      <nav class="oss-bar" aria-label="Open source repository">
        <a
          class="oss-segment oss-repo"
          href="${esc(githubRepo.repoUrl)}"
          target="_blank"
          rel="noopener noreferrer"
          title="View source code on GitHub"
        >
          ${icons.github}
          <span>${esc(githubRepo.label)}</span>
        </a>
        <a
          class="oss-segment oss-action"
          href="${esc(githubRepo.starUrl)}"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Star ${esc(githubRepo.label)} on GitHub"
        >
          ${icons.star}
          <span>Star</span>
        </a>
        <a
          class="oss-segment oss-action"
          href="${esc(githubRepo.forkUrl)}"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Fork ${esc(githubRepo.label)} on GitHub"
        >
          ${icons.fork}
          <span>Fork</span>
        </a>
      </nav>
    `;
  }

  function renderDropCard(
    slot: FileSlot,
    indexLabel: string,
    title: string,
    hint: string,
  ): string {
    const file = state.files[slot];
    const loadedClass = file ? 'is-loaded' : '';

    return `
      <div class="drop-card ${loadedClass}" data-drop-slot="${slot}" role="button" tabindex="0" aria-label="Upload ${esc(title)}">
        <input
          class="file-input-hidden"
          type="file"
          accept=".csv,text/csv"
          multiple
          data-file-input="${slot}"
        />
        <div class="drop-card-top">
          <div>
            <div class="drop-index">${indexLabel}</div>
            <div class="drop-title">${esc(title)}</div>
            <p class="drop-hint">${esc(hint)}</p>
          </div>
          ${
            file
              ? `<button class="drop-clear" type="button" data-clear-slot="${slot}" title="Remove file" aria-label="Remove ${esc(title)}">${icons.close}</button>`
              : ''
          }
        </div>
        <div class="drop-footer">
          ${
            file
              ? `<span class="drop-status-loaded">${icons.file}<span>${esc(file.name)}</span></span>
                 <span class="drop-rows">${file.rowCount} rows</span>`
              : `<span class="drop-cta">${icons.upload}<span>Drop CSV or click to browse</span></span>`
          }
        </div>
      </div>
    `;
  }

  function renderRulesSection(): string {
    const previewAccounts = state.config.rules
      .map((r) => r.account.trim())
      .filter(Boolean)
      .join(' · ');

    return `
      <section class="section">
        <details class="rules-box" ${state.rulesOpen ? 'open' : ''} id="rules-accordion">
          <summary class="rules-summary">
            <span class="rules-summary-left">
              ${icons.sliders}
              <span>02 / Chart of Accounts &amp; Keyword Rules</span>
            </span>
            <span class="rules-summary-preview">${esc(previewAccounts || 'No revenue rules')} (${state.config.rules.length})</span>
          </summary>
          <div class="rules-body">
            <div>
              <h3 class="rules-subhead">System Accounts</h3>
              <div class="accounts-grid">
                <div class="field">
                  <label for="acc-clearing">Clearing Account</label>
                  <input class="input" id="acc-clearing" data-sys-account="clearing" value="${esc(state.config.accounts.clearing)}" />
                </div>
                <div class="field">
                  <label for="acc-fees">Processing Fees</label>
                  <input class="input" id="acc-fees" data-sys-account="fees" value="${esc(state.config.accounts.fees)}" />
                </div>
                <div class="field">
                  <label for="acc-refunds">Refunds Account</label>
                  <input class="input" id="acc-refunds" data-sys-account="refunds" value="${esc(state.config.accounts.refunds)}" />
                </div>
                <div class="field">
                  <label for="acc-fx">FX Gain or Loss</label>
                  <input class="input" id="acc-fx" data-sys-account="fx" value="${esc(state.config.accounts.fx)}" />
                </div>
                <div class="field">
                  <label for="acc-uncat">Uncategorized Fallback</label>
                  <input class="input" id="acc-uncat" data-sys-account="uncategorized" value="${esc(state.config.accounts.uncategorized)}" />
                </div>
              </div>
            </div>

            <div>
              <h3 class="rules-subhead">Revenue Keyword Rules (checked top to bottom)</h3>
              <div class="rule-rows">
                ${state.config.rules
                  .map(
                    (rule, idx) => `
                  <div class="rule-row">
                    <input
                      class="input"
                      type="text"
                      placeholder="Account name (e.g. Donations)"
                      value="${esc(rule.account)}"
                      data-rule-account="${idx}"
                      aria-label="Rule ${idx + 1} account name"
                    />
                    <input
                      class="input"
                      type="text"
                      placeholder="Comma-separated keywords (e.g. gift, donation)"
                      value="${esc(rule.keywords)}"
                      data-rule-keywords="${idx}"
                      aria-label="Rule ${idx + 1} keywords"
                    />
                    <button class="btn btn-sm btn-ghost" type="button" data-remove-rule="${idx}" title="Remove rule">
                      ${icons.close}
                    </button>
                  </div>
                `,
                  )
                  .join('')}
              </div>
              <div class="rule-actions">
                <button class="btn btn-sm" type="button" id="btn-add-rule">+ Add Keyword Rule</button>
                <button class="btn btn-sm btn-ghost" type="button" id="btn-reset-rules">Reset Defaults</button>
              </div>
            </div>
          </div>
        </details>
      </section>
    `;
  }

  function renderResultsSection(result: ReconcileResult | null): string {
    if (!result) {
      return `
        <section class="section">
          <div class="section-head">
            <div class="section-label">03 / RECONCILIATION LEDGER</div>
          </div>
          <div class="empty-ledger">
            <h2>Ready for your payout exports</h2>
            <p>
              Drop a Stripe payout CSV, PayPal activity CSV, or both above to generate balanced journal entries.
              Want to inspect the math first? Load the synthetic 6-batch mock dataset.
            </p>
            <button class="btn btn-primary" type="button" data-load-sample>
              Try Mock Sample Batch (6 payouts · $75,858.04)
            </button>
          </div>
        </section>
      `;
    }

    const { stats } = result;
    const allBalanced = stats.balancedBatchCount === stats.batchCount;
    const hasBankDeposits = Boolean(state.files.deposits);
    const bankLine = hasBankDeposits
      ? stats.bankMismatchCount === 0
        ? `${stats.bankMatchedCount}/${stats.batchCount} Bank Matched`
        : `${stats.bankMismatchCount} Bank Mismatch`
      : 'No bank CSV uploaded';

    const checkClass =
      !allBalanced || stats.bankMismatchCount > 0 ? 'is-err' : 'is-ok';

    const flagClass = stats.flaggedCount === 0 ? 'is-ok' : 'is-warn';

    const visibleBatches: PayoutBatch[] =
      state.selectedBatch === 'ALL'
        ? result.batches
        : result.batches.filter((b) => b.journalNo === state.selectedBatch);

    const visibleLines: JournalLine[] = visibleBatches.flatMap((b) => b.lines);
    const sumDebits = visibleLines.reduce((s, l) => s + l.debitCents, 0);
    const sumCredits = visibleLines.reduce((s, l) => s + l.creditCents, 0);
    const viewBalanced = sumDebits === sumCredits;

    const knownAccounts = getKnownAccountNames();

    return `
      <section class="section">
        <div class="section-head">
          <div class="section-label">03 / RECONCILIATION LEDGER</div>
        </div>

        <div class="kpi-strip">
          <div class="kpi-cell">
            <div class="kpi-label">Payout Batches</div>
            <div class="kpi-value">${stats.batchCount}</div>
            <div class="kpi-meta">${stats.transactionCount} source rows · ${stats.journalLineCount} journal lines</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Clearing Total</div>
            <div class="kpi-value">${formatDisplayCurrency(stats.totalClearingCents)}</div>
            <div class="kpi-meta">Fees ${formatDisplayCurrency(stats.totalFeesCents)} · Refunds ${formatDisplayCurrency(stats.totalRefundsCents)}</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Balance &amp; Bank Check</div>
            <div class="kpi-value ${checkClass}">${stats.balancedBatchCount}/${stats.batchCount} Balanced</div>
            <div class="kpi-meta">${esc(bankLine)}</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Human Review Queue</div>
            <div class="kpi-value ${flagClass}">${stats.flaggedCount} Flagged</div>
            <div class="kpi-meta">${stats.splitRowCount} splits · ${stats.fxRowCount} FX · ${stats.overrideCount} overrides</div>
          </div>
        </div>

        ${
          result.flagged.length > 0
            ? `
          <div class="panel panel-warn">
            <div class="panel-header">
              <div class="panel-title">${icons.alert}<span>${result.flagged.length} item${result.flagged.length === 1 ? '' : 's'} flagged for human verification (never silently guessed)</span></div>
            </div>
            <div class="flag-list">
              ${result.flagged
                .map((item) => {
                  const sevTag = item.severity === 'error' ? 'tag-err' : 'tag-warn';
                  return `
                  <div class="flag-row">
                    <div>
                      <div class="flag-meta">
                        <span class="tag ${sevTag}">${esc(item.severity)}</span>
                        <span>${esc(item.source.toUpperCase())} row ${item.rowNumber}</span>
                        <span>·</span>
                        <span>${esc(item.batchRef)}</span>
                        <span>·</span>
                        <span>${esc(item.txId)}</span>
                        <span>·</span>
                        <span>${formatDisplayCurrency(item.amountCents)}</span>
                      </div>
                      <div class="flag-desc">${esc(item.description)}</div>
                      <div class="flag-reason">${esc(item.reason)}</div>
                    </div>
                    ${
                      item.canOverrideAccount && item.rowKey
                        ? `
                      <div class="flag-override">
                        <label>Assign account to resolve</label>
                        <select class="select" data-override-key="${esc(item.rowKey)}">
                          <option value="">Keep in ${esc(item.currentAccount || state.config.accounts.uncategorized)}</option>
                          ${knownAccounts
                            .filter((acc) => acc !== state.config.accounts.uncategorized)
                            .map((acc) => `<option value="${esc(acc)}">${esc(acc)}</option>`)
                            .join('')}
                        </select>
                      </div>
                    `
                        : `<div class="flag-override"><span class="tag">Verify in source CSV</span></div>`
                    }
                  </div>
                `;
                })
                .join('')}
            </div>
          </div>
        `
            : `
          <div class="panel panel-ok">
            <div class="ok-strip">
              <span class="ok-strip-left">
                ${icons.check}
                <span>0 rows flagged — every payout balanced to $0.00 using deterministic rules.</span>
              </span>
              ${
                result.specialNotes.length > 0
                  ? `<button class="ok-toggle" type="button" id="btn-toggle-special">
                      ${state.showSpecialNotes ? 'Hide' : 'Inspect'} ${result.specialNotes.length} parsed splits, FX &amp; refunds
                    </button>`
                  : ''
              }
            </div>
            ${
              state.showSpecialNotes && result.specialNotes.length > 0
                ? `
              <div class="special-list">
                ${result.specialNotes
                  .map(
                    (note) => `
                  <div class="special-item">
                    <span class="tag">${esc(note.kind)}</span>
                    <span class="mono">${esc(note.batchRef)} · ${esc(note.txId)}</span>
                    <span>${esc(note.detail)}</span>
                  </div>
                `,
                  )
                  .join('')}
              </div>
            `
                : ''
            }
          </div>
        `
        }

        <div class="ledger-toolbar">
          <div class="batch-pills" role="tablist" aria-label="Filter by payout batch">
            <button
              class="pill ${state.selectedBatch === 'ALL' ? 'is-active' : ''}"
              type="button"
              data-select-batch="ALL"
            >
              All Batches (${result.batches.length})
            </button>
            ${result.batches
              .map((batch) => {
                const dotClass =
                  batch.bankStatus === 'mismatch' || !batch.isBalanced
                    ? 'dot-err'
                    : batch.bankStatus === 'matched'
                      ? 'dot-ok'
                      : '';
                return `
                  <button
                    class="pill ${state.selectedBatch === batch.journalNo ? 'is-active' : ''}"
                    type="button"
                    data-select-batch="${esc(batch.journalNo)}"
                    title="${esc(batch.journalDate)} · ${formatDisplayCurrency(batch.clearingCents)}"
                  >
                    <span class="dot ${dotClass}"></span>
                    <span>${esc(batch.journalNo)}</span>
                  </button>
                `;
              })
              .join('')}
          </div>

          <div class="section-actions">
            <button class="btn btn-sm" type="button" id="btn-audit-notes">
              ${icons.file}
              <span>Audit Notes (.txt)</span>
            </button>
            <button class="btn btn-sm" type="button" id="btn-copy-csv">
              ${icons.copy}
              <span>Copy CSV</span>
            </button>
            <button class="btn btn-primary btn-sm" type="button" id="btn-download-csv">
              ${icons.download}
              <span>Download journal.csv</span>
            </button>
          </div>
        </div>

        <div class="table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>JournalDate</th>
                <th>JournalNo</th>
                <th>AccountName</th>
                <th class="num">Debits</th>
                <th class="num">Credits</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              ${visibleLines
                .map((line, idx) => {
                  const isBatchStart = idx > 0 && visibleLines[idx - 1].journalNo !== line.journalNo;
                  return `
                    <tr class="${isBatchStart ? 'batch-start' : ''}">
                      <td class="mono">${esc(line.journalDate)}</td>
                      <td class="mono">${esc(line.journalNo)}</td>
                      <td class="account-col">${esc(line.accountName)}</td>
                      <td class="num">${formatTabularAmount(line.debitCents)}</td>
                      <td class="num">${formatTabularAmount(line.creditCents)}</td>
                      <td class="desc-col">${esc(line.description)}</td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="3">
                  <span class="balance-badge ${viewBalanced ? 'is-ok' : 'is-err'}">
                    ${viewBalanced ? icons.check : icons.alert}
                    <span>${viewBalanced ? 'Balanced to $0.00' : `Out of balance by ${formatDisplayCurrency(sumDebits - sumCredits, true)}`}</span>
                  </span>
                </td>
                <td class="num">${formatTabularAmount(sumDebits)}</td>
                <td class="num">${formatTabularAmount(sumCredits)}</td>
                <td class="desc-col">${visibleLines.length} lines across ${visibleBatches.length} batch${visibleBatches.length === 1 ? '' : 'es'}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        <div class="checklist">
          <div class="checklist-title">2 Things to Verify Before Importing into QuickBooks / Xero</div>
          <ol>
            <li>Confirm every <strong>AccountName</strong> above matches your existing Chart of Accounts spelling (edit them in Step 02 if needed).</li>
            <li>Make sure your bank feed deposits are coded <code>Dr Operating / Cr ${esc(state.config.accounts.clearing)}</code> so the clearing account nets to <code>$0.00</code>.</li>
          </ol>
        </div>
      </section>
    `;
  }

  function buildGitHubIssueUrl(): string {
    if (!githubRepo) return '';
    const src = getAttributionSource();
    const title = `[Format Report] Broken CSV or payout layout (${src})`;
    const body = [
      state.trapdoorNote.trim() || 'Describe the processor format or paste a redacted 5-row sample CSV here:',
      '',
      '---',
      `Source: ${src}`,
    ].join('\n');
    return `${githubRepo.repoUrl}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  }

  function renderTrapdoorSection(): string {
    return `
      <section class="trapdoor" aria-label="Broken format or messy batch help">
        <div class="trapdoor-grid">
          <div>
            <h2>Hit a weird export format or 50+ messy batches?</h2>
            <p>
              This browser tool stays free, local, and intentionally narrow for clean Stripe &amp; PayPal CSVs.
              If you have a processor column layout that broke this parser, scanned payout PDFs, or a monthly close
              workflow you are tired of stitching together by hand, tell us what broke (or email a redacted sample to
              <a href="mailto:${esc(contactEmail)}" style="text-decoration:underline;text-underline-offset:3px;">${esc(contactEmail)}</a>).
            </p>
          </div>
          <form class="trapdoor-form" id="trapdoor-form">
            <input
              class="input"
              type="email"
              id="trapdoor-email"
              placeholder="Your email (optional if you just want to report a broken header)"
              value="${esc(state.trapdoorEmail)}"
            />
            <textarea
              class="input"
              id="trapdoor-note"
              placeholder="What processor format broke, or what messy monthly close step takes the longest?"
              required
            >${esc(state.trapdoorNote)}</textarea>
            <div class="trapdoor-foot">
              <div class="trapdoor-actions" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <button class="btn btn-sm" type="submit" ${state.trapdoorSending ? 'disabled' : ''}>
                  ${state.trapdoorSending ? 'Sending…' : hasRemoteContact ? 'Send Note' : 'Open Email Draft'}
                </button>
                <button class="btn btn-sm btn-ghost" type="button" id="btn-copy-contact">
                  Copy Email
                </button>
                ${
                  githubRepo
                    ? `<a class="btn btn-sm btn-ghost" id="btn-github-issue" href="${esc(buildGitHubIssueUrl())}" target="_blank" rel="noopener noreferrer">Open GitHub Issue</a>`
                    : ''
                }
              </div>
              ${state.trapdoorStatus ? `<span class="trapdoor-status">${esc(state.trapdoorStatus)}</span>` : ''}
            </div>
          </form>
        </div>
      </section>
    `;
  }

  function render(): void {
    lastResult = computeResult();

    root.innerHTML = `
      <div class="page">
        <header class="masthead">
          <div class="brand">
            <span class="brand-mark">${icons.logo}</span>
            <span class="brand-title">Payout Splitter</span>
            <span class="brand-edition">Local Ledger</span>
          </div>
          ${renderGitHubBar()}
        </header>

        <section class="hero">
          <p class="hero-kicker">Stripe &amp; PayPal Settlement Reconciler</p>
          <h1>Split processor payouts into balanced journal entries.</h1>
          <p class="hero-sub">
            Drop your Stripe payout export, PayPal activity CSV, and optional bank deposits list.
            Everything calculates inside this browser tab—nothing leaves your computer, and any ambiguous row
            is flagged explicitly for your review.
          </p>
          <div class="trust-strip">
            <span class="trust-item">${icons.shield}<span>100% browser-only · zero file uploads</span></span>
            <span class="trust-item">${icons.check}<span>Integer-cent math · works offline</span></span>
            <span class="trust-item">${icons.alert}<span>Flags disputes, unmapped memos &amp; 1¢ diffs</span></span>
            <button class="trust-verify-btn" type="button" id="btn-toggle-verify">
              ${state.showVerifyTip ? 'Hide verification tip' : 'How to verify'}
            </button>
          </div>
          ${
            state.showVerifyTip
              ? `
            <div class="verify-note">
              Open your browser's <code>DevTools → Network</code> tab before dropping any CSV—or disconnect Wi-Fi
              after this page loads. Zero financial data is sent anywhere, and this project ships with
              <code>0</code> third-party runtime dependencies.
            </div>
          `
              : ''
          }
        </section>

        <section class="section">
          <div class="section-head">
            <div class="section-label">01 / SOURCE EXPORTS</div>
            <div class="section-actions">
              <button class="btn btn-sm ${!hasAnyProcessorFile() ? 'btn-primary' : ''}" type="button" data-load-sample>
                Load Mock Sample (6 payouts · $75,858.04)
              </button>
              ${
                hasAnyProcessorFile() || state.files.deposits
                  ? `<button class="btn btn-sm btn-ghost" type="button" id="btn-clear-all">Clear All</button>`
                  : ''
              }
            </div>
          </div>

          <div class="drop-grid">
            ${renderDropCard(
              'stripe',
              'CSV 01',
              'Stripe Payouts',
              'automatic_payout_id, reporting_category, gross, fee, net, description',
            )}
            ${renderDropCard(
              'paypal',
              'CSV 02',
              'PayPal Activity',
              'Date, Type, Status, Currency, Gross, Fee, Net, Item Title',
            )}
            ${renderDropCard(
              'deposits',
              'CSV 03 · OPTIONAL',
              'Bank Deposits',
              'Posted, Reference, Deposit USD — verifies exact bank penny match',
            )}
          </div>

          ${
            state.isSampleLoaded
              ? `
            <div class="notice-bar notice-sample">
              <span><strong>Mock Sample Data Loaded:</strong> Synthetic test transactions only (no real client records). Drop your own CSVs above anytime to replace.</span>
            </div>
          `
              : ''
          }
        </section>

        ${renderRulesSection()}
        ${renderResultsSection(lastResult)}
        ${renderTrapdoorSection()}

        <footer class="footer">
          <span>CopyPasteCure · Local Browser Tools · Zero Uploads</span>
          <div class="footer-links">
            <span>MIT License</span>
            ${
              githubRepo
                ? `<a href="${esc(githubRepo.repoUrl)}" target="_blank" rel="noopener noreferrer">Inspect Source on GitHub</a>`
                : ''
            }
          </div>
        </footer>
      </div>
    `;

    bindEvents();
    renderToastOnly();
  }

  function bindEvents(): void {
    // Toggle privacy verification tip
    root.querySelector('#btn-toggle-verify')?.addEventListener('click', () => {
      state.showVerifyTip = !state.showVerifyTip;
      render();
    });

    // Sample data buttons
    root.querySelectorAll('[data-load-sample]').forEach((btn) => {
      btn.addEventListener('click', () => loadSampleData());
    });

    // Clear all
    root.querySelector('#btn-clear-all')?.addEventListener('click', () => {
      clearAll();
      showToast('Cleared all loaded files.');
    });

    // Drop cards & file inputs
    root.querySelectorAll<HTMLElement>('[data-drop-slot]').forEach((card) => {
      const slot = card.dataset.dropSlot as FileSlot;
      const input = card.querySelector<HTMLInputElement>('[data-file-input]');
      if (!input) return;

      card.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target.closest('[data-clear-slot]')) return;
        input.click();
      });

      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          input.click();
        }
      });

      input.addEventListener('change', () => {
        if (input.files && input.files.length > 0) {
          void ingestFiles(input.files, slot);
          input.value = '';
        }
      });

      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        card.classList.add('is-dragover');
      });

      card.addEventListener('dragleave', () => {
        card.classList.remove('is-dragover');
      });

      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('is-dragover');
        if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
          void ingestFiles(e.dataTransfer.files, slot);
        }
      });
    });

    // Individual clear slot buttons
    root.querySelectorAll<HTMLButtonElement>('[data-clear-slot]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const slot = btn.dataset.clearSlot as FileSlot;
        delete state.files[slot];
        if (!hasAnyProcessorFile()) {
          state.isSampleLoaded = false;
        }
        render();
      });
    });

    // Rules accordion state
    const rulesEl = root.querySelector<HTMLDetailsElement>('#rules-accordion');
    rulesEl?.addEventListener('toggle', () => {
      state.rulesOpen = rulesEl.open;
    });

    // System account inputs
    root.querySelectorAll<HTMLInputElement>('[data-sys-account]').forEach((input) => {
      input.addEventListener('change', () => {
        const key = input.dataset.sysAccount as keyof ReconcileConfig['accounts'];
        const val = input.value.trim();
        if (val) {
          state.config.accounts[key] = val;
          render();
        }
      });
    });

    // Keyword rule account/keywords inputs
    root.querySelectorAll<HTMLInputElement>('[data-rule-account]').forEach((input) => {
      input.addEventListener('change', () => {
        const idx = Number(input.dataset.ruleAccount);
        if (state.config.rules[idx]) {
          state.config.rules[idx].account = input.value.trim();
          render();
        }
      });
    });

    root.querySelectorAll<HTMLInputElement>('[data-rule-keywords]').forEach((input) => {
      input.addEventListener('change', () => {
        const idx = Number(input.dataset.ruleKeywords);
        if (state.config.rules[idx]) {
          state.config.rules[idx].keywords = input.value;
          render();
        }
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-remove-rule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.removeRule);
        state.config.rules.splice(idx, 1);
        render();
      });
    });

    root.querySelector('#btn-add-rule')?.addEventListener('click', () => {
      state.rulesOpen = true;
      state.config.rules.push({
        id: `rule-${Date.now()}`,
        account: 'Other Revenue',
        keywords: 'merch, shop',
      });
      render();
    });

    root.querySelector('#btn-reset-rules')?.addEventListener('click', () => {
      state.rulesOpen = true;
      state.config = cloneDefaultConfig();
      state.overrides = {};
      render();
      showToast('Restored default accounts and keyword rules.');
    });

    // Special notes toggle
    root.querySelector('#btn-toggle-special')?.addEventListener('click', () => {
      state.showSpecialNotes = !state.showSpecialNotes;
      render();
    });

    // Flag override selects
    root.querySelectorAll<HTMLSelectElement>('[data-override-key]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const key = sel.dataset.overrideKey!;
        const val = sel.value.trim();
        if (val) {
          state.overrides[key] = val;
          render();
          showToast(`Assigned row to ${val} and re-balanced journal.`);
        }
      });
    });

    // Batch filter pills
    root.querySelectorAll<HTMLButtonElement>('[data-select-batch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedBatch = btn.dataset.selectBatch || 'ALL';
        render();
      });
    });

    // Export actions
    root.querySelector('#btn-download-csv')?.addEventListener('click', () => {
      if (!lastResult) return;
      const lines =
        state.selectedBatch === 'ALL'
          ? lastResult.allLines
          : lastResult.batches
              .filter((b) => b.journalNo === state.selectedBatch)
              .flatMap((b) => b.lines);
      const csv = exportJournalCsv(lines);
      const fname =
        state.selectedBatch === 'ALL'
          ? 'journal.csv'
          : `journal-${state.selectedBatch}.csv`;
      downloadTextFile(fname, csv, 'text/csv;charset=utf-8');
      showToast(`Downloaded ${fname} (${lines.length} rows).`);
    });

    root.querySelector('#btn-copy-csv')?.addEventListener('click', async () => {
      if (!lastResult) return;
      const lines =
        state.selectedBatch === 'ALL'
          ? lastResult.allLines
          : lastResult.batches
              .filter((b) => b.journalNo === state.selectedBatch)
              .flatMap((b) => b.lines);
      const csv = exportJournalCsv(lines);
      try {
        await navigator.clipboard.writeText(csv);
        showToast(`Copied ${lines.length} journal rows to clipboard.`);
      } catch {
        showToast('Clipboard blocked by browser — use Download journal.csv instead.');
      }
    });

    root.querySelector('#btn-audit-notes')?.addEventListener('click', () => {
      if (!lastResult) return;
      const notes = exportAuditNotes(lastResult);
      downloadTextFile('reconciliation-audit-notes.txt', notes, 'text/plain;charset=utf-8');
      showToast('Downloaded reconciliation-audit-notes.txt.');
    });

    // Trapdoor form
    const emailInput = root.querySelector<HTMLInputElement>('#trapdoor-email');
    const noteInput = root.querySelector<HTMLTextAreaElement>('#trapdoor-note');
    emailInput?.addEventListener('input', () => {
      state.trapdoorEmail = emailInput.value;
    });
    const ghIssueLink = root.querySelector<HTMLAnchorElement>('#btn-github-issue');
    noteInput?.addEventListener('input', () => {
      state.trapdoorNote = noteInput.value;
      if (ghIssueLink) ghIssueLink.href = buildGitHubIssueUrl();
    });

    root.querySelector('#btn-copy-contact')?.addEventListener('click', async () => {
      const src = getAttributionSource();
      const note = state.trapdoorNote.trim();
      const textToCopy = note
        ? `To: ${contactEmail}\nSubject: [Payout Splitter] Format / Batch Help (${src})\n\n${note}\n\n---\nSource: ${src}`
        : contactEmail;
      try {
        await navigator.clipboard.writeText(textToCopy);
        showToast(note ? `Copied note + ${contactEmail} to clipboard.` : `Copied ${contactEmail} to clipboard.`);
      } catch {
        showToast(`Email: ${contactEmail}`);
      }
    });

    root.querySelector<HTMLFormElement>('#trapdoor-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const note = state.trapdoorNote.trim();
      const email = state.trapdoorEmail.trim();
      if (!note) return;


      if (hasRemoteContact) {
        state.trapdoorSending = true;
        state.trapdoorStatus = null;
        render();
        try {
          const src = getAttributionSource();
          const url = web3formsKey ? 'https://api.web3forms.com/submit' : trapdoorEndpoint;
          const payload = web3formsKey
            ? {
                access_key: web3formsKey,
                subject: `[Payout Splitter] Format / Batch Help (${src})`,
                from_name: 'Payout Splitter',
                email: email || contactEmail,
                replyto: email || undefined,
                src,
                message: note,
                botcheck: false,
              }
            : {
                tool: 'payout-splitter',
                src,
                email,
                note,
              };
          const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || (web3formsKey && data.success === false)) {
            throw new Error('Request failed');
          }
          state.trapdoorSending = false;
          state.trapdoorNote = '';
          state.trapdoorStatus = 'Received — thank you. We will review and follow up.';
          render();
          return;
        } catch {
          state.trapdoorSending = false;
          // Fall through to mailto draft cleanly
        }
      }

      const subject = encodeURIComponent(
        `[Payout Splitter] Format / Batch Help (${getAttributionSource()})`,
      );
      const body = encodeURIComponent(
        `${note}\n\n---\nReply-to: ${email || '(not provided)'}\nSource: ${getAttributionSource()}`,
      );
      window.location.href = `mailto:${contactEmail}?subject=${subject}&body=${body}`;
      state.trapdoorStatus = `Opened email draft to ${contactEmail}.`;
      render();
    });
  }

  render();
}
