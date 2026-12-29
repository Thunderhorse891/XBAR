import { type CSSProperties, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Download, Printer, Receipt, Wheat } from 'lucide-react';
import { ActionButton, Card, PageHead, StatusChip } from '@/components/saas';
import { ProgressBar } from '@/components/app-ui';
import { Sparkline } from '@/components/dataviz/Charts';
import {
  type CostGroup,
  PRICE_RISE_THRESHOLD,
  buildCostPerHorse,
  buildSubscriptionPayback,
  paybackPlan,
} from '@/lib/costPerHorse';
import { downloadCostPerHorseCsv } from '@/lib/costPerHorseExport';
import { formatCurrencyCents, formatDateLabel, formatPercent } from '@/lib/format';
import { useUiStore } from '@/store/useUiStore';
import { useDayKey } from '@/hooks/useDayKey';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import './moneyIntelligence.css';

const GROUP_LABEL: Record<CostGroup, string> = {
  Feed: 'Feed, supplements & bedding',
  Care: 'Farrier, wormer & dental',
  Vet: 'Vet care',
  General: 'Travel & general',
};

// Stagger index for the motion system; the CSS var drives each child's delay.
const motionIndex = (index: number): CSSProperties => ({ ['--motion-index' as string]: index }) as CSSProperties;

// A receipt date is a calendar day. formatDateLabel reads a bare 'YYYY-MM-DD'
// as UTC midnight, which shows the day before anywhere west of UTC — so it is
// read at local noon instead.
function receiptDayLabel(date: string) {
  return formatDateLabel(/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T12:00:00` : date);
}

function shareLabel(fraction: number) {
  return fraction > 0 && fraction < 0.01 ? 'under 1%' : formatPercent(fraction * 100);
}

// Browser-print affordance scoped to this route. The Costs figures are the
// ones a rancher hands to a partner or an accountant, so the printed page
// keeps the figures and drops the chrome: sidebar, action buttons, and the
// row arrows that only mean anything on screen.
const costsPrintCss = `
@media print {
  .xs-sidebar,
  .xs-page__head .xs-topbar__right,
  .fin-animal .fin-insight__go {
    display: none !important;
  }
}
`;

export default function Costs() {
  const navigate = useNavigate();
  const day = useDayKey();
  const [params, setParams] = useSearchParams();
  const includeArchived = params.get('roster') !== 'active';
  const canLog = useCurrentRoleCapability('manageAssets');
  const canCreate = useCurrentRoleCapability('createHorse');
  const openQuickCreate = useUiStore((state) => state.openQuickCreate);
  const pushToast = useUiStore((state) => state.pushToast);
  const horses = useXbarStore((state) => state.horses);
  const expenseReceipts = useXbarStore((state) => state.expenseReceipts);
  const salesLeads = useXbarStore((state) => state.salesLeads);
  // The real subscription, not the owner-preview overlay: this screen reports
  // what the workspace pays, and a previewed tier is not a price anyone paid.
  const subscription = useXbarStore((state) => state.subscription);

  const costs = useMemo(
    () =>
      buildCostPerHorse({
        horses,
        receipts: expenseReceipts,
        salesLeads,
        includeArchived,
        now: new Date(day + 'T12:00:00'),
      }),
    [horses, expenseReceipts, salesLeads, includeArchived, day],
  );
  // The rate being paid now, or the list price of the plan the workspace is
  // on when nothing is being paid — never a lapsed plan's stored rate.
  const plan = paybackPlan(subscription);
  const planPrice = plan.paying ? `your ${plan.tier} plan's monthly price` : `the ${plan.tier} plan's list price`;
  const payback = useMemo(() => buildSubscriptionPayback(costs, plan.monthlyRate), [costs, plan.monthlyRate]);
  const trendValues = costs.trend.flatMap((point) => (point.perHorsePerDay === null ? [] : [point.perHorsePerDay]));
  const logFeed = () => openQuickCreate({ action: 'Add Expense' });
  // The export is built from the same summary the screen renders, so the
  // spreadsheet a rancher hands their accountant matches the numbers on the
  // page — never a second, drifting computation.
  const exportCsv = async () => {
    const saved = await downloadCostPerHorseCsv(costs);
    if (!saved.ok) {
      pushToast({ title: 'Spreadsheet was not saved', message: saved.reason, tone: 'warning' });
    }
  };

  const head = (
    <div className="cost-heading">
      <style>{costsPrintCss}</style>
      <PageHead
        eyebrow="Money"
        title="Costs"
        subtitle="Daily costs and supplier price changes from your receipts."
        actions={
          <>
            {canLog && (
              <ActionButton variant="primary" icon={<Wheat size={15} />} onClick={logFeed}>
                Log feed purchase
              </ActionButton>
            )}
            <ActionButton icon={<Receipt size={15} />} onClick={() => navigate('/expenses')}>
              Open expenses
            </ActionButton>
            <ActionButton icon={<Download size={15} />} onClick={exportCsv}>
              Export CSV
            </ActionButton>
            <ActionButton icon={<Printer size={15} />} onClick={() => window.print()}>
              Print
            </ActionButton>
          </>
        }
      />
      {costs.archivedUnsold > 0 && costs.trackedDays > 0 && (
        <label className="cost-scope">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => {
              const next = new URLSearchParams(params);
              if (event.currentTarget.checked) next.delete('roster');
              else next.set('roster', 'active');
              setParams(next, { replace: true });
            }}
          />
          Include archived horses ({costs.archivedUnsold})
        </label>
      )}
    </div>
  );

  if (costs.trackedDays === 0) {
    return (
      <>
        {head}
        <Card>
          <div className="xs-empty">
            <span className="xs-empty__icon">
              <Wheat size={26} />
            </span>
            <div className="xs-empty__title">
              {expenseReceipts.length ? 'No usable receipts in the last 90 days' : 'No receipts yet'}
            </div>
            <div className="xs-empty__sub">
              {expenseReceipts.length ? 'Check the purchase dates and amounts in Expenses. ' : ''}
              {canLog
                ? 'Log a dated purchase to see daily costs. Include quantity and unit to compare feed prices.'
                : 'A ranch manager can log purchases in Expenses.'}
            </div>
            {!horses.length && canCreate ? (
              <ActionButton variant="primary" onClick={() => openQuickCreate({ action: 'Add Horse' })}>
                Add first horse
              </ActionButton>
            ) : canLog ? (
              <ActionButton variant="primary" onClick={logFeed}>
                Log feed purchase
              </ActionButton>
            ) : null}
          </div>
        </Card>
      </>
    );
  }

  const trendDirection =
    costs.trendChangePercent === null
      ? null
      : costs.trendChangePercent > 0
        ? `Up ${costs.trendChangePercent}% in the last 30 days`
        : costs.trendChangePercent < 0
          ? `Down ${Math.abs(costs.trendChangePercent)}% in the last 30 days`
          : 'Flat over the last 30 days';

  return (
    <>
      {head}

      <div className="fin-hero cost-summary motion-stagger">
        <div className="fin-stat fin-stat--hero" style={motionIndex(0)}>
          <span className="fin-stat__label">Cost per horse per day</span>
          <span className="fin-stat__value" aria-live="polite">
            {costs.perHorsePerDay === null ? '—' : formatCurrencyCents(costs.perHorsePerDay)}
          </span>
          {costs.trend.filter((point) => point.total > 0).length >= 2 ? (
            <Sparkline
              data={trendValues}
              tone="blue"
              height={44}
              label="Cost per horse per day, weekly, last 90 days"
            />
          ) : null}
          <span className="fin-stat__sub">
            {costs.perHorseDays
              ? `${costs.horsesInCare} ${includeArchived ? '' : 'active '}unsold horse${costs.horsesInCare === 1 ? '' : 's'} · ${costs.perHorseDays} calendar day${costs.perHorseDays === 1 ? '' : 's'}${trendDirection ? ` · ${trendDirection}` : ''}`
              : costs.horsesInCare
                ? 'No recent receipts apply to this group.'
                : 'No unsold horses in this group.'}
          </span>
        </div>

        <div className="fin-stat" style={motionIndex(1)}>
          <span className="fin-stat__label">Estimated monthly ranch spend</span>
          <span className="fin-stat__value">{formatCurrencyCents(costs.monthlyBurn)}</span>
          <span className="fin-stat__sub">
            {formatCurrencyCents(costs.windowTotal)} from {costs.windowCount} receipt
            {costs.windowCount === 1 ? '' : 's'} over {costs.trackedDays} day
            {costs.trackedDays === 1 ? '' : 's'}, scaled to an average month. Missing receipts affect this estimate.
          </span>
          {costs.excludedTaggedTotal > 0 && (
            <span className="fin-stat__sub">
              {formatCurrencyCents(costs.excludedTaggedTotal)} tagged outside this group counts only toward ranch
              spending.
            </span>
          )}
        </div>

        <div className="fin-stat" style={motionIndex(2)}>
          <span className="fin-stat__label">
            {payback.priceRiseOverpay > 0 ? 'Supplier price increases' : 'Plan cost per horse per day'}
          </span>
          <span className="fin-stat__value">
            {payback.priceRiseOverpay > 0
              ? formatCurrencyCents(payback.priceRiseOverpay)
              : payback.planPerHorsePerDay !== null
                ? formatCurrencyCents(payback.planPerHorsePerDay)
                : '—'}
          </span>
          <span className="fin-stat__sub">
            {payback.priceRiseOverpay > 0
              ? `in supplier price rises flagged in the last 90 days${
                  payback.planMonthsCovered !== null
                    ? ` — ${payback.planMonthsCovered >= 1 ? `${payback.planMonthsCovered.toFixed(1)}×` : `${shareLabel(payback.planMonthsCovered)} of`} ${planPrice}`
                    : ''
                }.`
              : payback.planPerHorsePerDay !== null && payback.shareOfDailyCost !== null
                ? `XBAR ${plan.tier}${plan.paying ? '' : ' at list price'} per horse per day — ${shareLabel(payback.shareOfDailyCost)} of what each horse already costs you.`
                : 'Add your horses and log receipts to measure the plan against what each horse costs.'}
          </span>
        </div>
      </div>

      <Card
        title="Where each day's cost goes"
        subtitle={costs.horsesInCare ? 'Daily average per selected horse.' : 'Ranch-wide receipts before allocation.'}
      >
        <div className="fin-costs">
          {costs.groups
            .filter((group) => group.total > 0)
            .map((group) => (
              <div key={group.group} className="fin-cost__row">
                <div className="fin-cost__top">
                  <span>{GROUP_LABEL[group.group]}</span>
                  <span>
                    {group.perHorsePerDay === null
                      ? formatCurrencyCents(group.total)
                      : `${formatCurrencyCents(group.perHorsePerDay)} / day`}{' '}
                    · {shareLabel(group.share)}
                  </span>
                </div>
                <ProgressBar value={Math.round(group.share * 100)} tone="blue" />
              </div>
            ))}
          {costs.groups.every((group) => group.total === 0) ? (
            <p className="fin-insight__detail">
              No positive costs to split for this group. Check your receipt dates and horse assignments in Expenses.
            </p>
          ) : null}
        </div>
      </Card>

      <Card
        title="Supplier price watch"
        subtitle={`Flags increases of ${formatPercent(PRICE_RISE_THRESHOLD * 100)} or more against up to three earlier purchases of the same product from that supplier.`}
      >
        {costs.priceRises.length ? (
          <div className="fin-insights motion-stagger">
            {costs.priceRises.map((rise, index) => (
              <div
                key={`${rise.vendor}-${rise.category}-${rise.product}-${rise.unit}`}
                className="fin-insight fin-insight--risk"
                style={motionIndex(index)}
              >
                <span className="fin-insight__rail" aria-hidden="true" />
                <div>
                  <div className="fin-insight__title">
                    {rise.vendor}: {rise.product || rise.category} up {rise.risePercent}% per {rise.unit}{' '}
                    <StatusChip tone="danger">Price up</StatusChip>
                  </div>
                  <div className="fin-insight__detail">
                    {rise.category}: {formatCurrencyCents(rise.baselineUnitPrice)} →{' '}
                    {formatCurrencyCents(rise.latestUnitPrice)} per {rise.unit}
                    {rise.deliveriesSinceRise > 1
                      ? ` since ${receiptDayLabel(rise.risingSince)}. The ${rise.deliveriesSinceRise} deliveries since cost `
                      : ` on ${receiptDayLabel(rise.latestDate)}. That delivery cost `}
                    {formatCurrencyCents(rise.extraCost)} more than this supplier&apos;s price before the rise — worth
                    raising before the next order, or getting a second quote.
                  </div>
                </div>
                <span />
              </div>
            ))}
          </div>
        ) : costs.priceComparisons > 0 ? (
          <p className="fin-insight__detail" style={{ marginTop: 0 }}>
            No supplier has raised a comparable unit price enough to trigger a current alert in these receipts.
          </p>
        ) : costs.feedSuppliers.some((supplier) => supplier.latestUnitPrice !== null) ? (
          <p className="fin-insight__detail" style={{ marginTop: 0 }}>
            Not enough history to compare yet. XBAR needs two priced deliveries of the same product, from the same
            supplier and in the same unit, before it can spot a price rise.
          </p>
        ) : null}

        {costs.feedSuppliers.length ? (
          <div className="xs-mlist" style={{ marginTop: costs.priceRises.length ? 14 : 0 }}>
            {costs.feedSuppliers.map((supplier) => (
              <div key={supplier.vendor} className="xs-mrow">
                <div className="xs-mrow__main">
                  <div className="xs-mrow__title">{supplier.vendor}</div>
                  <div className="xs-mrow__detail">
                    {supplier.purchases} purchase{supplier.purchases === 1 ? '' : 's'} ·{' '}
                    {supplier.latestUnitPrice !== null && supplier.unit
                      ? `${formatCurrencyCents(supplier.latestUnitPrice)} per ${supplier.unit} last time`
                      : 'no price per unit yet'}
                  </div>
                </div>
                <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                  {formatCurrencyCents(supplier.spend)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="xs-empty">
            <div className="xs-empty__title">No feed purchases in the last 90 days</div>
            <div className="xs-empty__sub">
              Log hay, grain, supplements or bedding with the supplier, quantity and unit to start tracking what each
              supplier charges.
            </div>
            {canLog && (
              <ActionButton variant="primary" onClick={logFeed}>
                Log feed purchase
              </ActionButton>
            )}
          </div>
        )}

        {costs.unpricedFeedPurchases > 0 ? (
          <p className="xs-field-hint" style={{ marginTop: 12 }}>
            {costs.unpricedFeedPurchases} feed purchase{costs.unpricedFeedPurchases === 1 ? ' was' : 's were'} logged
            without a quantity and unit, so {costs.unpricedFeedPurchases === 1 ? 'its' : 'their'} price per unit
            can&apos;t be compared. Add both when you log feed.
          </p>
        ) : null}
      </Card>

      {costs.horses.length ? (
        <Card
          title="Cost per horse per day"
          subtitle="Direct receipts plus an equal share of ranch costs across today’s selected horses. Shares round to the nearest cent."
        >
          <div className="fin-ledger cost-ledger">
            <div className="fin-animal fin-animal__head">
              <span>Horse</span>
              <span className="fin-animal__cell--hide">Tagged to horse</span>
              <span className="fin-animal__cell--hide">Ranch-wide share</span>
              <span>Per day</span>
              <span />
            </div>
            {costs.horses.map((row) => (
              <button
                key={row.horseId}
                type="button"
                className="fin-animal motion-lift"
                onClick={() => navigate(`/horses/${encodeURIComponent(row.horseId)}`)}
              >
                <span className="fin-animal__name">
                  <span className="fin-animal__title">{row.horseName}</span>
                  <span className="cost-split">
                    {formatCurrencyCents(row.direct)} direct · {formatCurrencyCents(row.sharedShare)} shared
                  </span>
                </span>
                <span className="fin-animal__cell fin-animal__cell--hide">{formatCurrencyCents(row.direct)}</span>
                <span className="fin-animal__cell fin-animal__cell--hide">{formatCurrencyCents(row.sharedShare)}</span>
                <span className="fin-animal__cell">{formatCurrencyCents(row.perDay)}</span>
                <ArrowUpRight className="fin-insight__go fin-animal__cell--hide" size={18} aria-hidden="true" />
              </button>
            ))}
          </div>
        </Card>
      ) : null}
    </>
  );
}
