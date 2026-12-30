import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Wheat } from 'lucide-react';
import { useUiStore } from '@/store/useUiStore';
import { useDayKey } from '@/hooks/useDayKey';
import { monthKeyOf } from '@/lib/receiptMonths';
import { recordedReceipts } from '@/lib/receiptFacts';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import { ActionButton, Card, PageHead } from '@/components/saas';
import { buildCostPerHorse, costGroupFor } from '@/lib/costPerHorse';
import { formatCurrencyCents } from '@/lib/format';

export default function FeedInventory() {
  const navigate = useNavigate();
  const openQuickCreate = useUiStore((state) => state.openQuickCreate);
  const canLog = useCurrentRoleCapability('manageAssets');
  const day = useDayKey();
  const horses = useXbarStore((s) => s.horses);
  const expenseReceipts = useXbarStore((s) => s.expenseReceipts);
  const salesLeads = useXbarStore((s) => s.salesLeads);
  // The same engine as Costs, so the two screens never disagree about what feed
  // costs per horse per day.
  const costs = useMemo(
    () => buildCostPerHorse({ horses, receipts: expenseReceipts, salesLeads, now: new Date(day + 'T12:00:00') }),
    [horses, expenseReceipts, salesLeads, day],
  );
  const feedDaily = costs.groups.find((group) => group.group === 'Feed');

  const model = useMemo(() => {
    const feed = recordedReceipts(expenseReceipts, new Date(day + 'T12:00:00')).filter(
      (receipt) => costGroupFor(receipt.category) === 'Feed',
    );
    const monthFeed = feed.filter((receipt) => monthKeyOf(receipt.receiptDate) === day.slice(0, 7));
    const monthTotal = monthFeed.length ? monthFeed.reduce((sum, row) => sum + row.amount, 0) : null;
    const recent = feed.sort((a, b) => b.receiptDate.localeCompare(a.receiptDate)).slice(0, 8);
    return { monthTotal, recent, purchases: feed.length };
  }, [expenseReceipts, day]);

  return (
    <>
      <PageHead
        eyebrow="Care"
        title="Feed & Supplies"
        actions={
          canLog && (
            <ActionButton
              variant="primary"
              icon={<Wheat size={15} />}
              onClick={() => openQuickCreate({ action: 'Add Expense' })}
            >
              Log purchase
            </ActionButton>
          )
        }
      />

      {model.purchases > 0 ? (
        <div className="xs-grid-3">
          <Card>
            <div className="xs-card__sub">Spent this month</div>
            <div className="feed-amount">{model.monthTotal === null ? '—' : formatCurrencyCents(model.monthTotal)}</div>
          </Card>
          <Card>
            <div className="xs-card__sub">
              Feed per unsold horse / day{' '}
              {costs.perHorseDays > 0 && `· last ${costs.perHorseDays} day${costs.perHorseDays === 1 ? '' : 's'}`}
            </div>
            <div className="feed-amount">
              {feedDaily && feedDaily.perHorsePerDay !== null ? formatCurrencyCents(feedDaily.perHorsePerDay) : '—'}
            </div>
            <ActionButton size="sm" onClick={() => navigate('/costs')}>
              View horse costs
            </ActionButton>
          </Card>
          <Card>
            <div className="xs-card__sub">Purchases logged</div>
            <div className="feed-amount">{model.purchases}</div>
          </Card>
        </div>
      ) : null}

      <Card title="Recent purchases">
        {model.recent.length ? (
          <div className="xs-mlist">
            {model.recent.map((r) => (
              <div key={r.id} className="xs-mrow">
                <span className="xs-mrow__main">
                  <span className="xs-mrow__title">{r.title}</span>
                  <span className="xs-mrow__detail">
                    {r.vendor ? r.vendor + ' · ' : ''}
                    {r.receiptDate}
                  </span>
                </span>
                <span style={{ fontWeight: 700 }}>{formatCurrencyCents(r.amount)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="xs-empty">
            <div className="xs-empty__title">No recorded feed costs</div>
            <div className="xs-empty__sub">Includes feed, supplements and bedding.</div>
          </div>
        )}
        {!model.purchases && (
          <ActionButton size="sm" block onClick={() => navigate('/costs')}>
            View horse costs
          </ActionButton>
        )}
        <ActionButton size="sm" block onClick={() => navigate('/expenses')}>
          Open expenses
        </ActionButton>
      </Card>
    </>
  );
}
