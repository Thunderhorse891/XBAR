import { useMemo, useState } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { HeartPulse, Plus } from 'lucide-react';
import { ActionButton, Card, PageHead, StatusChip } from '@/components/saas';
import { useUiStore } from '@/store/useUiStore';
import { useXbarStore } from '@/store/useXbarStore';
import { documentsForReview } from '@/features/documents/review';
import { useDayKey } from '@/hooks/useDayKey';
import { buildCareBoardRows } from '@/lib/dashboardOps';
import type { CareSignalStatus } from '@/lib/dashboardOps';

const FILTERS = ['All', 'Due', 'Watch', 'Clear'] as const;

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
const STATUS_TONE: Record<CareSignalStatus, Tone> = { due: 'danger', watch: 'warning', clear: 'success' };
const STATUS_LABEL: Record<CareSignalStatus, string> = { due: 'Due', watch: 'Watch', clear: 'Current' };

export default function HealthCare() {
  const navigate = useNavigate();
  const openQuickCreate = useUiStore((s) => s.openQuickCreate);
  const [params] = useSearchParams();
  const day = useDayKey();
  const allHorses = useXbarStore((s) => s.horses);
  const activeOnly = params.get('scope') === 'active';
  const horses = useMemo(() => (activeOnly ? allHorses.filter((h) => !h.archive) : allHorses), [allHorses, activeOnly]);
  const documents = useXbarStore((s) => s.documents);
  const expenseReceipts = useXbarStore((s) => s.expenseReceipts);
  const [f, setF] = useState<string>(() => (params.get('filter') === 'Due' ? 'Due' : 'All'));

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

  const rows = useMemo(() => {
    const matches = (status: CareSignalStatus) =>
      f === 'All' ||
      (f === 'Due' && status === 'due') ||
      (f === 'Watch' && status === 'watch') ||
      (f === 'Clear' && status === 'clear');
    // buildCareBoardRows only returns horses with a due/watch signal, so add the
    // fully-current horses back in under All/Clear — this page shows care status,
    // not just exceptions.
    const issueIds = new Set(careRows.map((r) => r.horseId));
    const signalRows = careRows.flatMap((row) =>
      row.signals
        .filter((sig) => matches(sig.status))
        .map((sig) => ({
          id: `${row.horseId}-${sig.key}`,
          horseId: row.horseId,
          animal: row.horseName,
          type: sig.label,
          detail: sig.detail,
          dueDate: sig.dueDate,
          status: sig.status,
        })),
    );
    const clearRows =
      f === 'All' || f === 'Clear'
        ? horses
            .filter((h) => !issueIds.has(h.id))
            .map((h) => ({
              id: `${h.id}-current`,
              horseId: h.id,
              animal: h.name,
              type: 'Coggins · Wormer · Dental',
              detail: 'All current',
              dueDate: undefined as string | undefined,
              status: 'clear' as CareSignalStatus,
            }))
        : [];
    return [...signalRows, ...clearRows];
  }, [careRows, horses, f]);

  const dueCount = careRows.reduce((n, r) => n + r.signals.filter((s) => s.status === 'due').length, 0);
  const watchCount = careRows.reduce((n, r) => n + r.signals.filter((s) => s.status === 'watch').length, 0);
  const medicalHolds = horses.filter((h) => h.status === 'Medical Review').length;

  if (horses.length === 0) {
    return (
      <>
        <PageHead
          eyebrow="Care"
          title="Health & Care"
          subtitle="Vaccines, Coggins, farrier, dental, and medications — everything that keeps a horse healthy and sale-ready."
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
              Add horses and their health records — XBAR tracks Coggins, wormer, dental, and vaccine due dates and flags
              what's holding up a sale.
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
        subtitle="Vaccines, Coggins, farrier, dental, and medications — everything that keeps a horse healthy and sale-ready."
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

      <div className="xs-grid-3">
        <Card>
          <div className="xs-card__sub">Care due</div>
          <div style={{ fontSize: 28, fontWeight: 700, color: dueCount ? 'var(--xbar-danger)' : 'var(--xbar-text)' }}>
            {dueCount}
          </div>
        </Card>
        <Card>
          <div className="xs-card__sub">Watch</div>
          <div
            style={{ fontSize: 28, fontWeight: 700, color: watchCount ? 'var(--xbar-warning)' : 'var(--xbar-text)' }}
          >
            {watchCount}
          </div>
        </Card>
        <Card>
          <div className="xs-card__sub">Medical holds</div>
          <div
            style={{ fontSize: 28, fontWeight: 700, color: medicalHolds ? 'var(--xbar-danger)' : 'var(--xbar-text)' }}
          >
            {medicalHolds}
          </div>
        </Card>
      </div>

      {activeOnly && (
        <Link className="briefing-back" to="/health-care">
          Active horses only · Include archived horses
        </Link>
      )}
      <div className="xs-fchips">
        {FILTERS.map((x) => (
          <button
            key={x}
            type="button"
            className={`xs-fchip${f === x ? ' xs-fchip--active' : ''}`}
            onClick={() => setF(x)}
          >
            {x}
          </button>
        ))}
      </div>

      <div className="xs-tablewrap">
        <table className="xs-table">
          <thead>
            <tr>
              <th>Animal</th>
              <th>Record</th>
              <th>Due</th>
              <th>Detail</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td style={{ fontWeight: 600 }}>
                  <Link to={`/horses/${r.horseId}`}>{r.animal}</Link>
                </td>
                <td>{r.type}</td>
                <td className="xs-muted">{r.dueDate ?? '—'}</td>
                <td className="xs-muted">{r.detail}</td>
                <td>
                  <StatusChip tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</StatusChip>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? (
        <Card>
          <div className="xs-empty">No care items match this filter.</div>
        </Card>
      ) : null}
    </>
  );
}
