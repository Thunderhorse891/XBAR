import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUpRight, ChevronDown, FileText, Lock } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { useDayKey } from '@/hooks/useDayKey';
import { MetricCard, Panel, Pill } from '@/components/app-ui';
import { ReadinessChart } from '@/components/saas';
import { HorsesIcon } from '@/components/icons';
import { useEffectiveSubscription } from '@/hooks/useOwnerPreview';
import { requestFeatureUpgrade } from '@/store/useUpgradeStore';
import { formatCompactCurrency, formatCurrency } from '@/lib/format';
import { buildRanchReport } from '@/lib/ranchReport';
import { downloadRanchReportCsv, downloadRanchReportPdf } from '@/lib/ranchReportExport';
import { profitIntelligenceGate } from '@/lib/subscriptionGates';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import './operationsExperience.css';
import './reportsExperience.css';
import { canPresentPurchaseFlow } from '@/lib/nativePlatform';
import {
  DEFAULT_REPORT_PRESENTATION,
  REPORT_ACCENT_PRESETS,
  resolveReportPresentation,
  validReportAccent,
  type ReportPresentation,
} from '@/lib/reportPresentation';
import { useCloudStore } from '@/store/useCloudStore';

/*
 * What the operation is worth, what it costs, and what is holding money up.
 *
 * This screen used to show three counts and a readiness donut — nothing about
 * money, and no way to get any of it out of the app. The arithmetic was already
 * in the product (businessIntelligence.ts) but only ever appeared per-horse in
 * the sale-packet wizard and as alerts on the reminders screen, so there was no
 * place that answered the question an owner actually asks.
 *
 * The money half is profit intelligence, which is a Ranch Ops feature —
 * `commercialEngine.ts` says so, and Financials and Expenses have gated it all
 * along. Surfacing cost, break-even, margin and spend anomalies here without
 * the same gate made this screen a way around the paywall, and the exports made
 * it a way around it in a file you could keep. So the gate wraps the analytics
 * AND both export buttons.
 *
 * Readiness and the document count stay open. They were on this screen before
 * this change and are not profit intelligence, so gating them would take
 * something away from Starter rather than protect something paid.
 */
export default function Reports() {
  const navigate = useNavigate();
  const pushToast = useUiStore((state) => state.pushToast);
  const openQuickCreate = useUiStore((state) => state.openQuickCreate);
  const canLog = useCurrentRoleCapability('manageAssets');
  const canAddHorse = useCurrentRoleCapability('createHorse');
  const horses = useXbarStore((state) => state.horses);
  const documents = useXbarStore((state) => state.documents);
  const expenseReceipts = useXbarStore((state) => state.expenseReceipts);
  const salesLeads = useXbarStore((state) => state.salesLeads);
  const ownershipRecords = useXbarStore((state) => state.ownershipRecords);
  const workspaceProfile = useXbarStore((state) => state.workspaceProfile);
  // Effective, not real: an allowlisted owner previewing Ranch Ops sees what a
  // Ranch Ops customer sees. This screen gates a feature, so it reads the
  // preview — unlike the billing screen, which reports on billing itself.
  const subscription = useEffectiveSubscription();
  const locked = profitIntelligenceGate(subscription);
  const [exporting, setExporting] = useState<'pdf' | null>(null);
  const workspaceId = useCloudStore((state) => state.workspaceId);
  const presentationScope = workspaceId || workspaceProfile.ranchName;
  const [presentationState, setPresentationState] = useState({
    scope: presentationScope,
    options: DEFAULT_REPORT_PRESENTATION,
  });
  const requestedPresentation =
    presentationState.scope === presentationScope ? presentationState.options : DEFAULT_REPORT_PRESENTATION;
  const presentation = resolveReportPresentation(subscription.tier, requestedPresentation);
  const updatePresentation = (patch: Partial<ReportPresentation>) =>
    setPresentationState({ scope: presentationScope, options: { ...requestedPresentation, ...patch } });
  const customAccentValid = validReportAccent(requestedPresentation.accent);

  // Only truly empty when no source can contribute, including ranch-wide receipts and unlinked documents.
  const noRecords =
    horses.length === 0 && expenseReceipts.length === 0 && salesLeads.length === 0 && documents.length === 0;

  const presentationStudio = (
    <details className="report-studio" open={noRecords}>
      <summary className="report-studio__heading">
        <h2 id="report-studio-title">Report presentation</h2>
        <ChevronDown size={20} aria-hidden="true" />
      </summary>
      <div className="report-studio__grid">
        <div className="report-studio__preview" style={{ borderTopColor: presentation.accent }}>
          <span className="report-studio__preview-label">Style preview · illustrative</span>
          <FileText size={28} aria-hidden="true" />
          <strong>{workspaceProfile.ranchName || 'Your ranch'}</strong>
          <span>
            {presentation.layout === 'cover'
              ? 'Executive cover + complete report'
              : 'Executive dashboard + complete registers'}
          </span>
          <div className="report-studio__preview-bars" aria-hidden="true">
            <i style={{ backgroundColor: presentation.accent }} />
            <i style={{ backgroundColor: presentation.accent }} />
            <i style={{ backgroundColor: presentation.accent }} />
          </div>
          <small>
            {presentation.whiteLabel
              ? 'Ranch-first artwork · XBAR source attribution retained'
              : 'Ranch identity · XBAR artwork and source attribution'}
          </small>
        </div>
        <div className="report-studio__controls">
          <div className="report-studio__tier">
            <span>Ranch Ops</span>
            <strong>Executive styling</strong>
          </div>
          {locked ? (
            <>
              <p>Choose a color and cover.</p>
              {canPresentPurchaseFlow() && (
                <button
                  className="button button--ghost"
                  type="button"
                  onClick={() => requestFeatureUpgrade('reportPresentation')}
                >
                  Customize your reports
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              )}
            </>
          ) : (
            <>
              <fieldset className="report-studio__accents">
                <legend>Report accent</legend>
                {Object.entries(REPORT_ACCENT_PRESETS).map(([label, color]) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={presentation.accent === color}
                    onClick={() => updatePresentation({ accent: color })}
                  >
                    <i style={{ backgroundColor: color }} aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </fieldset>
              <label className="report-studio__color">
                Your ranch color
                <input
                  type="color"
                  value={requestedPresentation.accent}
                  onChange={(event) => updatePresentation({ accent: event.target.value })}
                />
              </label>
              {!customAccentValid && (
                <p className="report-studio__note" role="status">
                  Choose a darker color. The PDF and preview will use the default until then.
                </p>
              )}
              <label className="report-studio__check">
                <input
                  type="checkbox"
                  checked={presentation.layout === 'cover'}
                  onChange={(event) => updatePresentation({ layout: event.target.checked ? 'cover' : 'standard' })}
                />
                Add an executive cover
              </label>
            </>
          )}
          <div className="report-studio__tier">
            <span>Enterprise</span>
            <strong>Ranch-first presentation</strong>
          </div>
          {subscription.tier === 'Enterprise' ? (
            <label className="report-studio__check">
              <input
                type="checkbox"
                checked={presentation.whiteLabel}
                onChange={(event) => updatePresentation({ whiteLabel: event.target.checked })}
              />
              Hide decorative XBAR artwork
            </label>
          ) : (
            <>
              {canPresentPurchaseFlow() && (
                <button
                  className="button button--ghost"
                  type="button"
                  onClick={() => requestFeatureUpgrade('reportWhiteLabel')}
                >
                  Explore ranch-first styling
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              )}
            </>
          )}
          <small className="report-studio__note">
            Source and verification details stay visible. CSV data stays the same.
          </small>
        </div>
      </div>
    </details>
  );

  const reportInput = useMemo(
    () => ({ horses, documents, expenseReceipts, salesLeads, ownershipRecords }),
    [horses, documents, expenseReceipts, salesLeads, ownershipRecords],
  );

  /*
   * Half of this report is a function of the clock, not of the data: the
   * generated date, what counts as "this month", the trailing three-month
   * window, the spend anomalies measured against it, and every Coggins-expiry
   * verdict in the risk assessment.
   *
   * Memoized on the data alone, a tab left open on this screen overnight kept
   * yesterday's answers until something in the workspace changed. `dayKey`
   * changes at midnight and nowhere else, so the report refreshes exactly when
   * its time-dependent parts actually move.
   */
  const dayKey = useDayKey();

  const report = useMemo(
    () => buildRanchReport(reportInput),
    // dayKey is a dependency because it is what makes the clock observable
    // here; buildRanchReport reads the current time itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reportInput, dayKey],
  );

  const readinessSegments = [
    { label: '95%+ complete, no recorded blockers', value: report.readiness.ready, tone: 'var(--xbar-success)' },
    { label: 'Getting there', value: report.readiness.gettingThere, tone: 'var(--xbar-warning)' },
    { label: 'Not ready', value: report.readiness.notReady, tone: 'var(--xbar-danger)' },
  ];

  const handlePdf = async () => {
    // Checked here as well as on the button. The button is disabled when
    // locked, but a disabled button is a rendering detail — the export is the
    // paid capability, and it must refuse on its own rather than trusting that
    // nothing reached it.
    if (locked) return;
    setExporting('pdf');
    try {
      // Built fresh, not from the memo. This file is handed to a banker with a
      // date printed on it; the screen refreshes at midnight, but an export
      // fired in the seconds before that must not carry yesterday's date and
      // last month's totals into a document that outlives the tab.
      const saved = await downloadRanchReportPdf(buildRanchReport(reportInput), workspaceProfile.ranchName, {
        tier: subscription.tier,
        options: presentation,
        profile: workspaceProfile,
      });
      // A save that did not happen must not be reported as one. On iOS the
      // anchor-download trick silently does nothing, and a cancelled share
      // sheet leaves the file nowhere the customer chose.
      if (!saved.ok) {
        pushToast({ title: 'Report was not saved', message: saved.reason, tone: 'warning' });
      }
    } catch {
      // Rendering happens in this tab with data already in memory, so the only
      // way here is a genuine failure. Say so rather than leaving a button that
      // looks like it worked.
      pushToast({
        title: 'Report could not be created',
        message: 'Nothing was saved. Try again, or export the spreadsheet instead.',
        tone: 'warning',
      });
    } finally {
      setExporting(null);
    }
  };

  const handleCsv = async () => {
    if (locked) return;
    const saved = await downloadRanchReportCsv(buildRanchReport(reportInput), workspaceProfile.ranchName);
    if (!saved.ok) {
      pushToast({ title: 'Spreadsheet was not saved', message: saved.reason, tone: 'warning' });
    }
  };

  if (noRecords) {
    return (
      <div className="ops-experience reports-experience">
        <section className="ops-hero ops-hero--solo" aria-labelledby="reports-title">
          <div>
            <div className="ops-kicker">Ranch reporting</div>
            <h1 id="reports-title">Know what the herd is worth</h1>
            <p>Reports start with a horse or receipt.</p>
            <div className="ops-hero__actions">
              {canAddHorse && (
                <button
                  className="button button--primary"
                  type="button"
                  onClick={() => openQuickCreate({ action: 'Add Horse' })}
                >
                  Add horse
                </button>
              )}
              {canLog && (
                <button
                  className="button button--ghost"
                  type="button"
                  onClick={() => openQuickCreate({ action: 'Add Expense' })}
                >
                  Log receipt
                </button>
              )}
            </div>
          </div>
        </section>
        {presentationStudio}
      </div>
    );
  }

  return (
    <div className="ops-experience reports-experience">
      <section className="ops-hero" aria-labelledby="reports-title">
        <div>
          <div className="ops-kicker">Ranch reporting</div>
          <h1 id="reports-title">Know what the herd is worth</h1>
          <div className="ops-hero__actions">
            {locked ? (
              // Guideline 3.1.1 forbids the call to action, not just the
              // charge. The locked explanation stays. Only the button
              // that invites a purchase goes.
              canPresentPurchaseFlow() ? (
                <button
                  className="button button--primary"
                  type="button"
                  onClick={() => requestFeatureUpgrade('profitIntelligence')}
                >
                  Unlock with Ranch Ops
                </button>
              ) : null
            ) : (
              <>
                <button
                  className="button button--primary"
                  type="button"
                  onClick={handlePdf}
                  disabled={exporting === 'pdf'}
                >
                  {exporting === 'pdf' ? 'Creating PDF…' : 'Download PDF report'}
                </button>
                <button className="button button--ghost" type="button" onClick={handleCsv}>
                  Export spreadsheet
                </button>
              </>
            )}
          </div>
        </div>
        {locked ? (
          <div className="ops-hero__ledger" aria-label="Ranch reporting is a Ranch Ops feature">
            <span>Ranch Ops</span>
            <strong className="report-locked__headline">
              <Lock size={22} aria-hidden="true" /> Locked
            </strong>
            <small>{locked}</small>
            <small>Includes PDF and spreadsheet exports.</small>
          </div>
        ) : (
          <div className="ops-hero__ledger" aria-label="Money summary">
            <span>Invested to date</span>
            <strong>{formatCompactCurrency(report.money.investedToDate)}</strong>
            {/* Invested-to-date now includes what the horses cost to buy, so the
                split is shown here — otherwise the headline cannot be
                reconciled against the receipts a rancher has on file. */}
            <small>
              {formatCompactCurrency(report.money.acquisitionCost)} purchases ·{' '}
              {formatCompactCurrency(report.money.receiptSpend)} receipts ·{' '}
              {report.money.monthlyBurn === null
                ? 'Monthly average unknown'
                : formatCurrency(report.money.monthlyBurn) + '/mo average'}{' '}
              (history unconfirmed)
            </small>
            <div className="ops-hero__mini-grid">
              <div>
                <span>Listed</span>
                <b>{formatCompactCurrency(report.money.listedValue)}</b>
              </div>
              <div>
                <span>Held up</span>
                <b>{formatCompactCurrency(report.money.valueAtRisk)}</b>
              </div>
            </div>
            {report.money.unpricedListedCount > 0 ? (
              <small>Known-value subtotals · {report.money.unpricedListedCount} listed prices unknown</small>
            ) : null}
          </div>
        )}
      </section>
      {presentationStudio}

      {locked ? null : (
        <>
          <div className="ops-metric-grid">
            <MetricCard
              className="ops-metric-card"
              label="Ready to close"
              value={formatCompactCurrency(report.money.readyValue)}
              detail={`Known asking value with no blockers${report.money.unpricedListedCount ? ` · Partial: ${report.money.unpricedListedCount} listed prices unknown` : ''}`}
              tone="emerald"
            />
            <MetricCard
              className="ops-metric-card"
              /*
               * Not "Waiting on documents". `assessRevenueAtRisk` adds a horse's
               * asking price for ANY blocker, and two of them are not documents
               * at all: an active medical review, and a transfer that is merely
               * unmarked. Naming the total after one of its causes sent the
               * reader looking for a missing file that does not exist — and the
               * same figure goes in front of a banker in the PDF.
               */
              label="Held up"
              value={formatCompactCurrency(report.money.valueAtRisk)}
              detail={`${report.risk.items.length} horse${report.risk.items.length === 1 ? '' : 's'} blocked${report.money.unpricedListedCount ? ` · Partial: ${report.money.unpricedListedCount} listed prices unknown` : ''}`}
              tone={report.money.valueAtRisk > 0 ? 'amber' : 'slate'}
            />
            <MetricCard
              className="ops-metric-card"
              label="Open offers"
              value={formatCompactCurrency(report.money.pipelineValue)}
              detail={`${formatCurrency(report.money.depositsHeld)} in deposits marked paid${report.money.unpricedOfferCount ? ` · Partial: ${report.money.unpricedOfferCount} offer prices unknown` : ''}`}
              tone="blue"
            />
            <MetricCard
              className="ops-metric-card"
              label="Spent this month"
              value={formatCompactCurrency(report.money.investedThisMonth)}
              // Not "of that": buildRanchReport deliberately excludes purchase
              // prices from investedThisMonth, because a purchase carries no date.
              // Presenting a lifetime acquisition total as part of this month's
              // spend contradicted the model directly — "$100 spent this month,
              // $10,000 of that is purchase prices".
              detail={`${formatCompactCurrency(report.money.receiptSpend)} of recorded spend all-time`}
              tone="slate"
            />
          </div>

          {report.risk.items.length > 0 ? (
            <Panel className="ops-panel" title="Sale blockers" description="Highest asking price first.">
              <div className="report-risk">
                {report.risk.items.map((item) => (
                  <div className="report-risk__row" key={item.horseId}>
                    <div className="report-risk__main">
                      <span className="report-risk__name">{item.horseName}</span>
                      <span className="report-risk__blockers">{item.blockers.join(' · ')}</span>
                    </div>
                    <span className="report-risk__amount">
                      {item.askPrice > 0 ? formatCurrency(item.askPrice) : 'Price unknown'}
                    </span>
                    <button
                      className="button button--ghost button--compact"
                      type="button"
                      onClick={() => navigate(item.actionRoute)}
                    >
                      {item.actionLabel}
                    </button>
                  </div>
                ))}
              </div>
            </Panel>
          ) : null}

          <Panel
            className="ops-panel"
            title="Cost and margin by horse"
            description="Missing costs or history show as unknown. Sale margins use agreed prices. Payment collection is not tracked in this report."
          >
            <div className="report-table-scroll">
              <table className="report-table" aria-label="Cost and margin by horse">
                <thead>
                  <tr>
                    <th scope="col">Horse</th>
                    <th scope="col" className="report-table__num">
                      Invested
                    </th>
                    <th scope="col" className="report-table__num">
                      Recorded monthly avg
                    </th>
                    <th scope="col" className="report-table__num">
                      Asking
                    </th>
                    <th scope="col" className="report-table__num">
                      Break-even
                    </th>
                    <th scope="col" className="report-table__num">
                      Margin
                    </th>
                    <th scope="col" className="report-table__num">
                      Floor
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.horses.map((horse) => (
                    <tr
                      key={horse.horseId}
                      onClick={(event) => {
                        if (!(event.target as Element).closest('a')) navigate(`/horses/${horse.horseId}`);
                      }}
                    >
                      <th scope="row">
                        <Link
                          className="report-table__name"
                          to={`/horses/${horse.horseId}`}
                          aria-label={`${horse.horseName}, open profile`}
                          onKeyDown={(event) => {
                            if (event.key === ' ') {
                              event.preventDefault();
                              event.currentTarget.click();
                            }
                          }}
                        >
                          {horse.horseName}
                        </Link>
                        <span className="report-table__meta">{horse.status}</span>
                      </th>
                      <td className="report-table__num">{formatCurrency(horse.investedToDate)}</td>
                      <td className="report-table__num">
                        {horse.monthlyBurn === null ? 'Unknown' : formatCurrency(horse.monthlyBurn)}
                      </td>
                      {/* Showing $0 would read as "worth nothing" rather than
                      "no price yet", and the three derived columns are
                      meaningless without an asking price. But "not listed" is a
                      different statement from "no price", and this report counts
                      Sale Prep, Market Ready and Buyer Review as inventory — so
                      saying "not listed for sale" under a summary that just
                      counted the horse as listed contradicted itself. */}
                      {horse.askPrice > 0 ? (
                        <>
                          <td className="report-table__num">{formatCurrency(horse.askPrice)}</td>
                          <td className="report-table__num">
                            {horse.breakEvenPrice === null ? 'Unknown' : formatCurrency(horse.breakEvenPrice)}
                          </td>
                          <td className="report-table__num">
                            <Pill
                              tone={
                                horse.projectedMargin === null
                                  ? 'slate'
                                  : horse.projectedMargin >= 0
                                    ? 'emerald'
                                    : 'rose'
                              }
                            >
                              {horse.projectedMargin === null ? 'Unknown' : formatCurrency(horse.projectedMargin)} ·{' '}
                              {horse.marginPercent === null ? 'Cost records missing' : `${horse.marginPercent}%`}
                            </Pill>
                          </td>
                          <td className="report-table__num">
                            {horse.safeDiscountFloor === null ? 'Unknown' : formatCurrency(horse.safeDiscountFloor)}
                          </td>
                        </>
                      ) : (
                        <td className="report-table__num report-table__muted" colSpan={4}>
                          {horse.financialStatus === 'sold'
                            ? `Agreed sale: ${horse.closedSaleValue === null ? 'sale price unknown' : formatCurrency(horse.closedSaleValue)} · estimated margin ${horse.closedSaleProfit === null ? 'unknown' : formatCurrency(horse.closedSaleProfit)} before overhead, not cash received`
                            : horse.saleInventory
                              ? 'Asking price not set'
                              : 'Not listed for sale'}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}

      <div className={`ops-workspace${locked ? '' : ' ops-workspace--columns'}`}>
        {locked ? null : (
          <Panel
            className="ops-panel"
            title="Costs by category"
            description={`${formatCurrency(report.money.receiptSpend)} of recorded spend across ${report.categories.length} categor${report.categories.length === 1 ? 'y' : 'ies'}.`}
          >
            {report.categories.length ? (
              <div className="report-bars">
                {report.categories.map((category) => (
                  <div className="report-bar" key={category.category}>
                    <div className="report-bar__head">
                      <span>{category.category}</span>
                      <span>
                        {formatCurrency(category.total)} · {category.share}%
                      </span>
                    </div>
                    <div className="report-bar__track">
                      <div className="report-bar__fill" style={{ width: `${Math.max(category.share, 2)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                compact
                title="No receipts logged"
                description="Add a receipt to see costs by category."
                action={
                  canLog && (
                    <button
                      className="button button--ghost"
                      type="button"
                      onClick={() => openQuickCreate({ action: 'Add Expense' })}
                    >
                      Log a receipt
                    </button>
                  )
                }
              />
            )}
          </Panel>
        )}

        <Panel
          className="ops-panel"
          title="Record readiness"
          description={`${report.readiness.average}% average across ${report.horses.filter((horse) => horse.financialStatus !== 'sold').length} unsold horse${report.horses.filter((horse) => horse.financialStatus !== 'sold').length === 1 ? '' : 's'}.`}
        >
          <div className="report-readiness">
            <ReadinessChart
              score={report.readiness.average}
              segments={readinessSegments}
              mark={<HorsesIcon width={26} height={26} />}
            />
            <div className="xs-legend">
              {readinessSegments.map((segment) => (
                <span key={segment.label} className="xs-legend__item">
                  <span className="xs-legend__swatch" style={{ background: segment.tone }} /> {segment.label} ·{' '}
                  {segment.value}
                </span>
              ))}
            </div>
          </div>
          {report.documentsToReview > 0 ? (
            <button className="button button--ghost button--block" type="button" onClick={() => navigate('/documents')}>
              {report.documentsToReview} document{report.documentsToReview === 1 ? '' : 's'} to review
            </button>
          ) : null}
        </Panel>
      </div>

      {!locked && report.anomalies.length > 0 ? (
        <Panel
          className="ops-panel"
          title="Running above trend"
          description="Categories more than 25% above their three-month average."
        >
          <div className="report-risk">
            {report.anomalies.map((anomaly) => (
              <div className="report-risk__row" key={anomaly.category}>
                <div className="report-risk__main">
                  <span className="report-risk__name">{anomaly.category}</span>
                  <span className="report-risk__blockers">
                    {formatCurrency(anomaly.monthTotal)} this month vs {formatCurrency(anomaly.trailingAverage)} average
                  </span>
                </div>
                <span className="report-risk__amount">+{anomaly.deltaPercent}%</span>
                <button
                  className="button button--ghost button--compact"
                  type="button"
                  onClick={() => navigate(anomaly.actionRoute)}
                >
                  {anomaly.actionLabel}
                </button>
              </div>
            ))}
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
