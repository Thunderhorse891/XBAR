import { type CSSProperties, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, ChevronDown, Coins, Lock, TrendingUp } from 'lucide-react';
import { RanchLedger } from '@/components/RanchLedger';
import { ActionButton, Card, PageHead, StatusChip } from '@/components/saas';
import { ProgressBar } from '@/components/app-ui';
import { requestFeatureUpgrade } from '@/store/useUpgradeStore';
import { useDayKey } from '@/hooks/useDayKey';
import { recordedReceipts } from '@/lib/receiptFacts';
import { monthKeyOf } from '@/lib/receiptMonths';
import { formatCurrency, formatCurrencyCents, formatPercent } from '@/lib/format';
import {
  type AnimalFinancialStatus,
  type FinancialInsightTone,
  buildBankedHeadline,
  buildRanchFinancials,
} from '@/lib/profitIntelligence';
import { profitIntelligenceGate } from '@/lib/subscriptionGates';
import type { ChipTone } from '@/types/saas';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import './moneyIntelligence.css';
import { useEffectiveSubscription } from '@/hooks/useOwnerPreview';
import { canPresentPurchaseFlow } from '@/lib/nativePlatform';

const statusChip: Record<AnimalFinancialStatus, { tone: ChipTone; label: string }> = {
  sold: { tone: 'success', label: 'Sold' },
  pipeline: { tone: 'info', label: 'In play' },
  held: { tone: 'neutral', label: 'Held' },
};

const insightChip: Record<FinancialInsightTone, { tone: ChipTone; label: string }> = {
  win: { tone: 'success', label: 'Win' },
  risk: { tone: 'danger', label: 'Fix' },
  opportunity: { tone: 'brass', label: 'Move' },
  info: { tone: 'neutral', label: 'Note' },
};

// Positive/negative colouring comes from the value class; when the stat sits in
// the dark hero card, the `.fin-stat--hero` parent selector brightens it.
function ProfitValue({ value }: { value: number }) {
  const dir = value >= 0 ? 'up' : 'down';
  return (
    <span className={`fin-stat__value fin-stat__value--${dir}`}>
      {value >= 0 ? '+' : '−'}
      {formatCurrency(Math.abs(value))}
    </span>
  );
}

// Index a staggered child for the motion system; the CSS var drives its delay.
const motionIndex = (index: number): CSSProperties => ({ ['--motion-index' as string]: index }) as CSSProperties;

export default function Financials() {
  const navigate = useNavigate();
  const openQuickCreate = useUiStore((state) => state.openQuickCreate);
  const canLog = useCurrentRoleCapability('manageAssets');
  const canAddHorse = useCurrentRoleCapability('createHorse');
  const horses = useXbarStore((state) => state.horses);
  const expenseReceipts = useXbarStore((state) => state.expenseReceipts);
  const salesLeads = useXbarStore((state) => state.salesLeads);
  const subscription = useEffectiveSubscription();

  const day = useDayKey();
  const { fin, receipts, monthSpend } = useMemo(() => {
    const today = new Date(day + 'T12:00:00');
    const receipts = recordedReceipts(expenseReceipts, today);
    return {
      fin: buildRanchFinancials(horses, expenseReceipts, salesLeads, today),
      receipts,
      monthSpend: receipts
        .filter((r) => monthKeyOf(r.receiptDate) === day.slice(0, 7))
        .reduce((sum, r) => sum + r.amount, 0),
    };
  }, [horses, expenseReceipts, salesLeads, day]);
  const locked = profitIntelligenceGate(subscription);
  const maxCost = fin.topCostCategories[0]?.amount ?? 0;
  // Same honesty state as the Dashboard money band, from the shared helper, so the
  // drill-down never contradicts the front door.
  const banked = buildBankedHeadline(fin);

  const noRecords = !horses.length && !expenseReceipts.length && !salesLeads.length;
  const pricedSales = fin.soldCount - fin.soldMissingPriceCount;
  const excluded = expenseReceipts.length - receipts.length;
  const actions = (
    <>
      {canLog && (
        <ActionButton variant="primary" onClick={() => navigate('/expenses?log=receipt')}>
          Log receipt
        </ActionButton>
      )}
      {noRecords && canAddHorse ? (
        <ActionButton onClick={() => openQuickCreate({ action: 'Add Horse' })}>Add horse</ActionButton>
      ) : (
        <ActionButton onClick={() => navigate('/reports')}>Reports</ActionButton>
      )}
    </>
  );

  const summary = (
    <>
      <PageHead
        eyebrow="Money"
        title="Ranch financials"
        actions={actions}
        subtitle="Payment collection is not tracked automatically. Enter payments manually."
      />

      <section className="fin-summary" aria-label="Ranch money">
        <div className="fin-summary__heading">
          <h2>All-time totals</h2>
          {canLog && <ActionButton onClick={() => navigate('/expenses?log=bill')}>Add bill</ActionButton>}
        </div>
        <RanchLedger day={day} />
        <details>
          <summary>
            <span>
              Agreed sales
              <small>
                {fin.soldCount ? fin.soldCount + ' sold' : 'No recorded sales'}
                {fin.soldMissingPriceCount > 0 &&
                  ' · ' +
                    fin.soldMissingPriceCount +
                    (fin.soldMissingPriceCount === 1 ? ' missing price' : ' missing prices')}
              </small>
            </span>
            <strong>{pricedSales ? formatCurrencyCents(fin.realizedProceeds) : '—'}</strong>
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          {fin.perAnimal
            .filter((row) => row.status === 'sold')
            .map((row) => (
              <button
                className="fin-summary__record"
                key={row.horseId}
                type="button"
                onClick={() => navigate('/horses/' + row.horseId)}
              >
                <span>{row.horseName}</span>
                <strong>{row.saleValueUnknown ? 'Price unknown' : formatCurrencyCents(row.value)}</strong>
                <ArrowUpRight size={16} aria-hidden="true" />
              </button>
            ))}
          <ActionButton onClick={() => navigate('/sales')}>Open sales</ActionButton>
        </details>
        <button type="button" onClick={() => navigate('/expenses?view=receipts')}>
          <span>
            Bills &amp; receipts
            <small>
              {receipts.length ? formatCurrencyCents(monthSpend) + ' this month' : 'No recorded expenses'}
              {excluded > 0 && ' · ' + excluded + ' excluded'}
            </small>
          </span>
          <strong>{receipts.length ? formatCurrencyCents(receipts.reduce((sum, r) => sum + r.amount, 0)) : '—'}</strong>
          <ArrowUpRight size={18} aria-hidden="true" />
        </button>
      </section>
    </>
  );
  if (noRecords) return summary;

  return (
    <>
      {summary}
      {/* Estimate hero — agreed sale margin and total invested are sums of the rancher's
          own records, so they show on every plan. */}
      <div className="fin-hero motion-stagger">
        <div className="fin-stat fin-stat--hero" style={motionIndex(0)}>
          <span className="fin-stat__label">Estimated sale margin</span>
          {banked.state === 'unknown' ? (
            <span className="fin-stat__value">—</span>
          ) : banked.state === 'complete' ? (
            <ProfitValue value={fin.netProfit} />
          ) : (
            // Partial: a concrete floor with sale gaps — shown neutral, not a verdict.
            <span className="fin-stat__value">
              {fin.netProfit >= 0 ? '+' : '−'}
              {formatCurrency(Math.abs(fin.netProfit))}
            </span>
          )}
          <span className="fin-stat__sub">
            {banked.state === 'complete'
              ? `${fin.soldCount} sold · ${formatCurrency(fin.realizedProceeds)} agreed sale value${
                  fin.realizedProceeds > 0
                    ? ` · ${formatPercent(Math.round(fin.realizedMarginPercent))} estimated gross margin`
                    : ''
                }${fin.overheadSpend > 0 ? ` · net of ${formatCurrency(fin.overheadSpend)} overhead` : ''}`
              : banked.state === 'partial'
                ? `Partial — ${banked.fixPhrase} to complete`
                : `${fin.soldCount} sold · ${banked.fixPhrase} to estimate margin`}
          </span>
        </div>

        {locked ? (
          <div className="fin-stat" style={motionIndex(1)}>
            <span className="fin-stat__label">Upside in the herd</span>
            <span className="fin-stat__value" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Lock size={22} /> Ranch Ops
            </span>
            <span className="fin-stat__sub">Projected profit on unsold horses.</span>
          </div>
        ) : (
          <div className="fin-stat" style={motionIndex(1)}>
            <span className="fin-stat__label">Upside in the herd</span>
            <ProfitValue value={fin.projectedProfit} />
            <span className="fin-stat__sub">
              {fin.pipelineCount} in play · {fin.heldCount} held · {formatCurrency(fin.projectedValue)} projected value
              {fin.unpricedPipelineCount + fin.unpricedHeldCount > 0 &&
                ` · Partial: ${fin.unpricedPipelineCount + fin.unpricedHeldCount} prices unknown`}
            </span>
          </div>
        )}

        <div className="fin-stat" style={motionIndex(2)}>
          <span className="fin-stat__label">Invested to date</span>
          <span className="fin-stat__value">{formatCurrency(fin.totalInvested)}</span>
          <span className="fin-stat__sub">
            {formatCurrency(fin.investedInHerd)} in the herd
            {fin.investedInSold > 0 ? ` · ${formatCurrency(fin.investedInSold)} in sold horses` : ''}
            {fin.overheadSpend > 0 ? ` · ${formatCurrency(fin.overheadSpend)} overhead` : ''}
          </span>
        </div>
      </div>

      {locked ? (
        <Card title="Ranch Ops projections" subtitle="Compare margins, offers and costs by horse.">
          <div className="fin-lock">
            {canPresentPurchaseFlow() ? (
              <div>
                <button
                  type="button"
                  className="button button--primary motion-press"
                  onClick={() => requestFeatureUpgrade('profitIntelligence')}
                >
                  <TrendingUp size={16} /> Upgrade to Ranch Ops
                </button>
              </div>
            ) : null}
            <p className="fin-insight__detail">{locked}</p>
          </div>
        </Card>
      ) : (
        <>
          {fin.insights.length > 0 ? (
            <Card title="Margin alerts">
              <div className="fin-insights motion-stagger">
                {fin.insights.map((insight, index) => {
                  const chip = insightChip[insight.tone];
                  const clickable = Boolean(insight.horseId);
                  const Row = clickable ? 'button' : 'div';
                  return (
                    <Row
                      key={insight.id}
                      type={clickable ? 'button' : undefined}
                      className={`fin-insight fin-insight--${insight.tone}${clickable ? ' motion-lift' : ''}`}
                      style={motionIndex(index)}
                      onClick={clickable ? () => navigate(`/horses/${insight.horseId}`) : undefined}
                    >
                      <span className="fin-insight__rail" aria-hidden="true" />
                      <span>
                        <span className="fin-insight__title">
                          {insight.title} <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
                        </span>
                        <span className="fin-insight__detail">{insight.detail}</span>
                      </span>
                      {clickable ? <ArrowUpRight className="fin-insight__go" size={18} aria-hidden="true" /> : <span />}
                    </Row>
                  );
                })}
              </div>
            </Card>
          ) : null}

          {fin.perAnimal.length > 0 ? (
            <Card
              title="Estimated margin per horse"
              subtitle="Before overhead. Sold horses use agreed prices. Others use offers or asking prices."
            >
              <div className="fin-ledger">
                <div className="fin-animal fin-animal__head">
                  <span>Horse</span>
                  <span className="fin-animal__cell--hide">Invested</span>
                  <span className="fin-animal__cell--hide">Value</span>
                  <span>Est. margin</span>
                  <span className="fin-animal__cell--hide">Margin</span>
                </div>
                {fin.perAnimal.map((row) => {
                  const chip = statusChip[row.status];
                  const priced = row.value > 0;
                  // Profit is only shown when both price and cost are known — a
                  // missing cost basis leaves proceeds visible but profit unknown.
                  const profitKnown = priced && !row.costBlindSpot;
                  const dir = row.profit >= 0 ? 'up' : 'down';
                  return (
                    <button
                      key={row.horseId}
                      type="button"
                      className="fin-animal motion-lift"
                      onClick={() => navigate(`/horses/${row.horseId}`)}
                    >
                      <span className="fin-animal__name">
                        <span className="fin-animal__title">{row.horseName}</span>
                        <span>
                          <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
                          {row.saleValueUnknown ? (
                            <StatusChip tone="warning">Sale price?</StatusChip>
                          ) : !priced ? (
                            <StatusChip tone="warning">Price unknown</StatusChip>
                          ) : null}
                          {row.underwater ? <StatusChip tone="danger">Priced to lose</StatusChip> : null}
                          {row.costBlindSpot ? <StatusChip tone="warning">No cost</StatusChip> : null}
                        </span>
                      </span>
                      <span className="fin-animal__cell fin-animal__cell--hide">{formatCurrency(row.invested)}</span>
                      <span className="fin-animal__cell fin-animal__cell--hide">
                        {priced ? formatCurrency(row.value) : '—'}
                      </span>
                      <span className={`fin-animal__cell fin-animal__profit--${dir}`}>
                        {profitKnown ? `${row.profit >= 0 ? '+' : '−'}${formatCurrency(Math.abs(row.profit))}` : '—'}
                      </span>
                      <span className="fin-animal__cell fin-animal__cell--hide">
                        {profitKnown ? formatPercent(Math.round(row.marginPercent)) : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Card>
          ) : null}

          {fin.topCostCategories.length > 0 ? (
            <Card title="Top costs by category">
              <div className="fin-costs">
                {fin.topCostCategories.slice(0, 6).map((cost) => (
                  <div key={cost.category} className="fin-cost__row">
                    <div className="fin-cost__top">
                      <span>
                        <Coins size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />
                        {cost.category}
                      </span>
                      <span>{formatCurrency(cost.amount)}</span>
                    </div>
                    <ProgressBar value={maxCost > 0 ? Math.round((cost.amount / maxCost) * 100) : 0} tone="amber" />
                  </div>
                ))}
              </div>
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}
