import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyState } from '@/components/EmptyState';
import { TaskItem } from '@/components/InteractionSystem';
import type { ReminderFilter, ReminderItem } from '@/features/reminders/types';
import { buildAlertDigest, buildAlertMailto } from '@/lib/alertCenter';
import { assessRevenueAtRisk, detectSpendAnomalies } from '@/lib/businessIntelligence';
import { buildCareBoardRows, buildTransferGapRows } from '@/lib/dashboardOps';
import { buildExpiryRadar, expiryReminderItems } from '@/lib/documentExpiry';
import { formatCompactCurrency, formatDateLabel } from '@/lib/format';
import { buildOperationsPriorities } from '@/lib/operationsPriority';
import { useXbarStore } from '@/store/useXbarStore';
import './operationsExperience.css';
import './priorityExperience.css';
import '@/styles/settingsActions.css';

type QueueFilter = ReminderFilter | 'Due' | 'Overdue' | 'This week' | 'Watch' | 'Care due';

function reminderTitle(item: ReminderItem) {
  return item.kind === 'Ownership' && item.horseName ? item.horseName : item.title;
}

function reminderAction(item: ReminderItem) {
  switch (item.kind) {
    case 'Care':
      return item.dueDate ? 'Add care event' : 'Check records';
    case 'Ownership':
      return 'Review transfer';
    case 'Documents':
      return 'Review document';
    case 'Sales':
      return 'Open lead';
  }
}

function reminderRoute(route: string, horseId?: string) {
  if (route.startsWith('/ownership?')) return `${route}&from=reminders`;
  if (route === '/ownership' && horseId) return `/ownership?horse=${encodeURIComponent(horseId)}&from=reminders`;
  return route;
}

export default function Reminders() {
  const navigate = useNavigate();
  const horses = useXbarStore((state) => state.horses);
  const documents = useXbarStore((state) => state.documents);
  const ownershipRecords = useXbarStore((state) => state.ownershipRecords);
  const expenseReceipts = useXbarStore((state) => state.expenseReceipts);
  const salesLeads = useXbarStore((state) => state.salesLeads);
  const workspaceProfile = useXbarStore((state) => state.workspaceProfile);
  const [filter, setFilter] = useState<QueueFilter>('All');
  const [query, setQuery] = useState('');

  const briefing = useMemo(() => {
    const careRows = buildCareBoardRows(horses, documents, expenseReceipts);
    return buildOperationsPriorities({
      careRows,
      transferRows: buildTransferGapRows(horses, ownershipRecords, documents),
      documents,
      salesLeads,
      horseNames: Object.fromEntries(horses.map((horse) => [horse.id, horse.name])),
      expiringDocuments: expiryReminderItems(buildExpiryRadar(documents, horses), careRows),
    });
  }, [documents, expenseReceipts, horses, ownershipRecords, salesLeads]);

  const digest = useMemo(() => buildAlertDigest(briefing.items), [briefing.items]);
  const revenueRisk = useMemo(
    () => assessRevenueAtRisk(horses, ownershipRecords, documents),
    [horses, ownershipRecords, documents],
  );
  const spendAnomalies = useMemo(() => detectSpendAnomalies(expenseReceipts), [expenseReceipts]);
  const reminders = briefing.items;
  const normalized = query.trim().toLowerCase();
  const filteredReminders = reminders.filter((reminder) => {
    const matchesFilter =
      filter === 'All' ||
      reminder.kind === filter ||
      reminder.urgency === filter ||
      reminder.timing === filter ||
      (filter === 'This week' && reminder.timing === 'Today') ||
      (filter === 'Care due' && reminder.kind === 'Care' && reminder.urgency === 'Due');
    if (!matchesFilter) return false;
    if (!normalized) return true;
    const haystack = [
      reminder.title,
      reminder.kind,
      reminder.urgency,
      reminder.timing,
      reminder.horseName,
      reminder.detail,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalized);
  });

  const first = filteredReminders.find((item) => item.urgency !== 'Clear');
  const types = ['Care', 'Ownership', 'Documents', 'Sales'] as const;
  const timing = [
    ['Due', briefing.dueCount],
    ['Overdue', briefing.overdueCount],
    ['This week', briefing.thisWeekCount],
    ['Watch', briefing.watchCount],
    ['Care due', reminders.filter((item) => item.kind === 'Care' && item.urgency === 'Due').length],
  ] as const;

  return (
    <div className="ops-experience">
      <section className="ops-hero ops-hero--reminders" aria-labelledby="reminders-title">
        <div>
          <h1 id="reminders-title">Reminders</h1>
          {first && (
            <p>
              {reminderTitle(first)}
              {first.dueDate ? ` · ${formatDateLabel(first.dueDate)}` : ''}
            </p>
          )}
          <div className="ops-hero__actions">
            {first && (
              <button
                className="button button--primary"
                type="button"
                onClick={() => navigate(reminderRoute(first.route))}
              >
                {reminderAction(first)}
              </button>
            )}
            <button
              className={first ? 'button button--ghost' : 'button button--primary'}
              type="button"
              onClick={() => navigate('/medical')}
            >
              View care
            </button>
            <a className="button button--ghost" href={buildAlertMailto(digest, workspaceProfile.operationsEmail)}>
              Draft email
            </a>
          </div>
        </div>
      </section>

      {(digest.alerts.length > 0 ||
        revenueRisk.totalListedValue > 0 ||
        revenueRisk.items.length > 0 ||
        spendAnomalies.length > 0) && (
        <div className="reminder-reviews">
          {digest.alerts.length > 0 && (
            <details>
              <summary>Preview email alerts ({digest.alerts.length})</summary>
              <p>
                {[
                  digest.overdueCount && `${digest.overdueCount} overdue`,
                  digest.dueSoonCount && `${digest.dueSoonCount} due this week`,
                  digest.dueThisMonthCount && `${digest.dueThisMonthCount} within 30 days`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <div className="priority-grid">
                {digest.alerts.map((alert) => (
                  <button
                    key={alert.id}
                    className="priority-card"
                    type="button"
                    onClick={() => navigate(reminderRoute(alert.route))}
                  >
                    <span className="priority-card__index">
                      {alert.severity === 'critical' ? 'Critical' : 'Watch'} · {alert.timing}
                    </span>
                    <strong>{alert.title}</strong>
                    <p>{alert.detail}</p>
                    <span className="priority-card__meta">
                      <span>{alert.kind}</span>
                      <span>{alert.horseName ?? 'Ranch-wide'}</span>
                    </span>
                  </button>
                ))}
              </div>
            </details>
          )}

          {(revenueRisk.items.length > 0 || revenueRisk.totalListedValue > 0) && (
            <details>
              <summary>
                {revenueRisk.items.length
                  ? `Review sale readiness (${revenueRisk.items.length})`
                  : 'Check sale readiness'}
              </summary>
              {revenueRisk.totalListedValue > 0 && (
                <p>
                  {revenueRisk.items.length
                    ? `Records need review for ${formatCompactCurrency(revenueRisk.valueAtRisk)} of ${formatCompactCurrency(revenueRisk.totalListedValue)} in listings.`
                    : `No document issues flagged for ${formatCompactCurrency(revenueRisk.totalListedValue)} in listings.`}
                </p>
              )}
              {revenueRisk.items.length ? (
                <div className="priority-grid">
                  {revenueRisk.items.map((item) => (
                    <button
                      key={item.horseId}
                      className="priority-card"
                      type="button"
                      onClick={() => navigate(reminderRoute(item.actionRoute, item.horseId))}
                    >
                      <span className="priority-card__index">
                        {item.askPrice > 0 ? `${formatCompactCurrency(item.askPrice)} listed` : 'Sale preparation'}
                      </span>
                      <strong>{item.actionLabel}</strong>
                      <p>{item.blockers.join(' · ')}</p>
                      <span className="priority-card__meta">
                        <span>Revenue</span>
                        <span>{item.horseName}</span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </details>
          )}
          {spendAnomalies.length > 0 && (
            <details>
              <summary>Review spending increases ({spendAnomalies.length})</summary>
              <div className="priority-grid">
                {spendAnomalies.map((anomaly) => (
                  <button
                    key={anomaly.category}
                    className="priority-card"
                    type="button"
                    onClick={() => navigate(anomaly.actionRoute)}
                  >
                    <span className="priority-card__index">{anomaly.deltaPercent}% above trend</span>
                    <strong>{anomaly.actionLabel}</strong>
                    <p>
                      {anomaly.category}: {formatCompactCurrency(anomaly.monthTotal)} this month vs{' '}
                      {formatCompactCurrency(anomaly.trailingAverage)} trailing average.
                    </p>
                    <span className="priority-card__meta">
                      <span>Spend control</span>
                      <span>Ranch-wide</span>
                    </span>
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      <section className="ops-panel reminder-list" aria-label="Reminder list">
        <div className="ops-toolbar ops-toolbar--wide">
          <label className="ops-search">
            <span className="sr-only">Search reminders</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by horse or task"
            />
          </label>
          <select
            value={filter}
            onChange={(event) => setFilter(event.target.value as QueueFilter)}
            aria-label="Filter reminder type"
          >
            <option value="All">All reminders ({reminders.length})</option>
            <optgroup label="Priority">
              {timing.map(([name, count]) => (
                <option key={name} value={name}>
                  {name} ({count})
                </option>
              ))}
            </optgroup>
            <optgroup label="Type">
              {types.map((kind) => (
                <option key={kind} value={kind}>
                  {kind} ({reminders.filter((item) => item.kind === kind).length})
                </option>
              ))}
            </optgroup>
          </select>
        </div>
        {filteredReminders.length ? (
          <div className="xbar-task-list">
            {filteredReminders.map((reminder) => (
              <TaskItem
                key={reminder.id}
                title={reminderTitle(reminder)}
                detail={[
                  reminder.horseName &&
                    !reminder.title.includes(reminder.horseName) &&
                    !reminder.detail.includes(reminder.horseName) &&
                    reminder.horseName,
                  reminder.detail,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                status={
                  reminder.dueDate
                    ? reminder.timing === 'Later'
                      ? formatDateLabel(reminder.dueDate)
                      : `${reminder.timing} · ${formatDateLabel(reminder.dueDate)}`
                    : reminder.timing
                }
                priority={reminder.urgency === 'Due' ? 'urgent' : reminder.urgency === 'Watch' ? 'high' : 'low'}
                action={
                  <span className="inline-actions inline-actions--card">
                    <button
                      className="button button--primary button--compact"
                      type="button"
                      onClick={() => navigate(reminderRoute(reminder.route))}
                    >
                      {reminderAction(reminder)}
                    </button>
                    {reminder.horseId && (
                      <button
                        className="button button--ghost button--compact"
                        type="button"
                        onClick={() => navigate(`/horses/${reminder.horseId}`)}
                      >
                        View horse
                      </button>
                    )}
                  </span>
                }
              />
            ))}
          </div>
        ) : reminders.length ? (
          <EmptyState compact title="No reminders match" description="Adjust the search or filter." />
        ) : (
          <EmptyState
            title="No reminders"
            description="Care dates, documents, transfers and buyer follow-ups appear here."
          />
        )}
      </section>
    </div>
  );
}
