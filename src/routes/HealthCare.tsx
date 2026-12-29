import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { HeartPulse, Plus } from 'lucide-react';
import { ActionButton, Card, PageHead, StatusChip } from '@/components/saas';
import { useUiStore } from '@/store/useUiStore';
import { useXbarStore } from '@/store/useXbarStore';
import { documentsForReview } from '@/features/documents/review';
import { useDayKey } from '@/hooks/useDayKey';
import { buildCareBoardRows } from '@/lib/dashboardOps';
import type { CareSignalStatus } from '@/lib/dashboardOps';

type DisplayStatus = CareSignalStatus | 'review' | 'hold';

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
const STATUS_TONE: Record<DisplayStatus, Tone> = {
  review: 'info',
  hold: 'warning',
  due: 'danger',
  watch: 'warning',
  clear: 'success',
};
const STATUS_LABEL: Record<DisplayStatus, string> = {
  review: 'Review',
  hold: 'Hold',
  due: 'Due',
  watch: 'Watch',
  clear: 'Current',
};

export default function HealthCare() {
  const navigate = useNavigate();
  const openQuickCreate = useUiStore((s) => s.openQuickCreate);
  const [params, setParams] = useSearchParams();
  const day = useDayKey();
  const allHorses = useXbarStore((s) => s.horses);
  const activeOnly = params.get('scope') === 'active';
  const horses = useMemo(() => (activeOnly ? allHorses.filter((h) => !h.archive) : allHorses), [allHorses, activeOnly]);
  const documents = useXbarStore((s) => s.documents);
  const expenseReceipts = useXbarStore((s) => s.expenseReceipts);
  const careRows = useMemo(
    () =>
      buildCareBoardRows(
        horses,
        documentsForReview(documents, allHorses),
        expenseReceipts,
        new Date(day + 'T12:00:00'),
      ),
    [horses, allHorses, documents, expenseReceipts, day],
  );

  const items = useMemo(() => {
    // The shared board prioritizes missing records alongside due care. Only
    // a dated signal establishes a deadline on this screen.
    const signals = careRows.flatMap((row) =>
      row.signals.map((sig) => {
        const status: DisplayStatus = sig.dueDate ? sig.status : 'review';
        return {
          id: `${row.horseId}-${sig.key}`,
          horseId: row.horseId,
          animal: row.horseName,
          type: sig.label,
          detail: status === 'review' && sig.key !== 'coggins' ? 'Check the last completed care date' : sig.detail,
          dueDate: sig.dueDate,
          status,
        };
      }),
    );
    // Fully current horses have no exception row in the shared board.
    const issueIds = new Set(careRows.map((r) => r.horseId));
    const current = horses
      .filter((h) => !issueIds.has(h.id))
      .map((h) => ({
        id: `${h.id}-current`,
        horseId: h.id,
        animal: h.name,
        type: 'Coggins · Wormer · Dental',
        detail: 'All three records current',
        dueDate: undefined,
        status: 'clear' as const,
      }));
    const holds = horses
      .filter((h) => h.status === 'Medical Review')
      .map((h) => ({
        id: `${h.id}-hold`,
        horseId: h.id,
        animal: h.name,
        type: 'Medical review',
        detail: 'Check the horse record',
        dueDate: undefined,
        status: 'hold' as const,
      }));
    return [...holds, ...signals, ...current];
  }, [careRows, horses]);

  const filters = [
    ['all', 'All'],
    ['due', 'Due'],
    ['watch', 'Watch'],
    ['review', 'Review'],
    ['clear', 'Current'],
    ['hold', 'Medical holds'],
  ] as const;
  const requested = params.get('filter')?.toLowerCase();
  const filter = filters.find(([key]) => key === requested)?.[0] ?? 'all';
  const setFilter = (key: typeof filter) => {
    const next = new URLSearchParams(params);
    if (key === 'all') next.delete('filter');
    else next.set('filter', key);
    setParams(next, { replace: true });
  };
  const rows = filter === 'all' ? items : items.filter((item) => item.status === filter);

  if (horses.length === 0) {
    return (
      <>
        <PageHead
          eyebrow="Care"
          title="Health & Care"
          subtitle="Check Coggins, wormer and dental records. Review means a date is missing or unconfirmed."
          actions={
            <ActionButton variant="primary" icon={<Plus size={15} />} onClick={() => navigate('/horses?new=1')}>
              Add Horse
            </ActionButton>
          }
        />
        <Card>
          <div className="xs-empty">
            <span className="xs-empty__icon">
              <HeartPulse size={26} />
            </span>
            <div className="xs-empty__title">No care records yet</div>
            <div className="xs-empty__sub">
              Add a horse, then enter completed care dates and upload its Coggins report.
            </div>
            <ActionButton variant="primary" icon={<Plus size={15} />} onClick={() => navigate('/horses?new=1')}>
              Add first horse
            </ActionButton>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHead
        eyebrow="Care"
        title="Health & Care"
        subtitle="Check Coggins, wormer and dental records. Review means a date is missing or unconfirmed."
        actions={
          <>
            <ActionButton onClick={() => navigate('/medical')}>Open health records</ActionButton>
            <ActionButton
              variant="primary"
              icon={<Plus size={15} />}
              onClick={() => openQuickCreate({ action: 'Add Health Record' })}
            >
              Add Health Record
            </ActionButton>
          </>
        }
      />

      {activeOnly && (
        <Link className="care-scope" to="/health-care">
          Active horses only · Include archived horses
        </Link>
      )}
      <div className="xs-fchips care-filters" role="group" aria-label="Filter care records">
        {filters.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            className={`xs-fchip${filter === value ? ' xs-fchip--active' : ''}`}
            onClick={() => setFilter(value)}
          >
            {label}
            {value !== 'all' && value !== 'clear' && (
              <span> {items.filter((item) => item.status === value).length}</span>
            )}
          </button>
        ))}
      </div>

      {rows.length > 0 && (
        <div className="xs-tablewrap care-register">
          <table className="xs-table">
            <thead>
              <tr>
                <th scope="col">Horse and record</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/horses/${encodeURIComponent(r.horseId)}`}>{r.animal}</Link>
                    <div>{r.type}</div>
                    <div className="xs-muted">{r.detail}</div>
                  </td>
                  <td>
                    <StatusChip tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</StatusChip>
                    {r.dueDate && (
                      <div className="xs-muted">
                        Due <time dateTime={r.dueDate}>{r.dueDate}</time>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length === 0 ? (
        <Card>
          <div className="xs-empty">No care items match this filter.</div>
        </Card>
      ) : null}
    </>
  );
}
