import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ScanLine,
  ChartNoAxesColumn,
  ChevronRight,
  ClipboardCheck,
  FileStack,
  FileWarning,
  Plus,
  ShieldCheck,
  Stethoscope,
  Upload,
  Users,
} from 'lucide-react';
import { HorsesIcon } from '@/components/icons';
import { documentsStageUrl } from '@/features/documents/pipeline';
import { buyerFollowUpPath } from '@/lib/buyerRoutes';
import { buildHorseDocumentActions } from '@/lib/horseDocumentActions';
import { buildCareBoardRows, buildTransferGapRows } from '@/lib/dashboardOps';
import { buildBankedHeadline, buildRanchFinancials } from '@/lib/profitIntelligence';
import { formatCompactCurrency } from '@/lib/format';
import { events, track } from '@/lib/telemetry';
import './Dashboard.css';
import { sellerInbox } from '@/lib/sellerInbox';
import { useDayKey } from '@/hooks/useDayKey';
import { useXbarStore } from '@/store/useXbarStore';

// Stagger index for the motion system; the CSS var drives each child's delay.
const motionIndex = (index: number): CSSProperties => ({ ['--motion-index' as string]: index }) as CSSProperties;

export default function Dashboard() {
  const navigate = useNavigate();
  const dayKey = useDayKey();
  const allHorses = useXbarStore((s) => s.horses);
  const horses = useMemo(() => allHorses.filter((horse) => !horse.archive), [allHorses]);
  const documents = useXbarStore((s) => s.documents);
  const ownershipRecords = useXbarStore((s) => s.ownershipRecords);
  const expenseReceipts = useXbarStore((s) => s.expenseReceipts);
  const salesLeads = useXbarStore((s) => s.salesLeads);
  const workspaceProfile = useXbarStore((s) => s.workspaceProfile);

  const ranchName = workspaceProfile.ranchName || workspaceProfile.businessName || 'Your ranch';
  const isEmpty = horses.length === 0;

  const { documentActions, documentGapHorseCount, reviewCount, transferGaps, careDue } = useMemo(() => {
    const documentActions = horses.flatMap((horse) =>
      buildHorseDocumentActions(
        horse,
        documents,
        ownershipRecords.find((record) => record.horseId === horse.id),
      ),
    );
    const documentGapHorseCount = new Set(documentActions.map((action) => action.horseId)).size;
    const reviewQueue = documents.filter((d) => d.state === 'Needs Review' || d.state === 'Matched');
    const transferGaps = buildTransferGapRows(horses, ownershipRecords, documents);
    const careBoard = buildCareBoardRows(horses, documents, expenseReceipts, new Date(`${dayKey}T12:00:00`));
    const careDue = careBoard.filter((row) => row.signals.some((sig) => sig.status === 'due'));
    return { documentActions, documentGapHorseCount, reviewCount: reviewQueue.length, transferGaps, careDue };
  }, [horses, documents, ownershipRecords, expenseReceipts, dayKey]);

  // The money story on the front door — same honest engine as the Money view, so
  // the Dashboard and /financials never disagree. These are all ungated figures
  // (the rancher's own records); the deep breakdown lives on the Money page.
  const financials = useMemo(
    () => buildRanchFinancials(allHorses, expenseReceipts, salesLeads),
    [allHorses, expenseReceipts, salesLeads],
  );

  // Money band — the front-door P&L headline, reused in both the getting-started
  // and populated views so real spend is never hidden (a workspace can log
  // ranch-wide expenses before its first horse; the Money view treats that as a
  // real, negative picture and so must the Dashboard).
  // The estimated-margin completeness state (complete / partial / unknown) comes from the
  // shared engine helper, so the Dashboard and the Money view present it identically.
  const banked = buildBankedHeadline(financials);
  const bankedComplete = banked.state === 'complete';
  const bankedShowValue = banked.state !== 'unknown';
  const bankedMeta =
    banked.state === 'complete'
      ? `${financials.soldCount} sold · after recorded costs and overhead`
      : banked.state === 'partial'
        ? `Partial — ${banked.fixPhrase} to complete`
        : `${financials.soldCount} sold · ${banked.fixPhrase} to estimate margin`;
  // Agreed value is unknown (not $0) when a closed sale has no usable price.
  const missingPrice = financials.soldMissingPriceCount;
  const collectedUnknown = missingPrice > 0 && financials.realizedProceeds === 0;
  const moneyBand = (
    <div className="xs-money motion-stagger">
      <button
        type="button"
        className="xs-money__card motion-lift"
        style={motionIndex(0)}
        onClick={() => navigate('/financials')}
      >
        <span className="xs-money__label">Estimated sale margin</span>
        {!bankedShowValue ? (
          <span className="xs-money__value">—</span>
        ) : (
          // Colour it a win/loss only when the result is complete; a partial figure
          // (sale gaps) stays neutral so it isn't read as a definite outcome.
          <span
            className={`xs-money__value${bankedComplete ? ` xs-money__value--${financials.netProfit >= 0 ? 'up' : 'down'}` : ''}`}
          >
            {financials.netProfit >= 0 ? '' : '−'}
            {formatCompactCurrency(Math.abs(financials.netProfit))}
          </span>
        )}
        <span className="xs-money__meta">{bankedMeta}. Payment collection is not tracked.</span>
      </button>
      <button
        type="button"
        className="xs-money__card motion-lift"
        style={motionIndex(1)}
        onClick={() => navigate('/financials')}
      >
        <span className="xs-money__label">Agreed sales</span>
        {collectedUnknown ? (
          <span className="xs-money__value">—</span>
        ) : (
          <span className="xs-money__value">{formatCompactCurrency(financials.realizedProceeds)}</span>
        )}
        <span className="xs-money__meta">
          {collectedUnknown
            ? 'Record the sale amount on a closed deal'
            : missingPrice > 0
              ? `Known-value subtotal · ${missingPrice} missing a price`
              : 'Agreed closed-sale value, not cash received'}
        </span>
      </button>
      <button
        type="button"
        className="xs-money__card motion-lift"
        style={motionIndex(2)}
        onClick={() => navigate('/financials')}
      >
        <span className="xs-money__label">Invested to date</span>
        <span className="xs-money__value">{formatCompactCurrency(financials.totalInvested)}</span>
        <span className="xs-money__meta">Cost basis, expenses &amp; overhead</span>
      </button>
    </div>
  );

  useEffect(() => {
    track(events.pageView, { surface: 'operations_console', empty: isEmpty, horses: horses.length });
  }, [isEmpty, horses.length]);

  const date = new Date(`${dayKey}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const actions = [
    { title: isEmpty ? 'Add your first horse' : 'Add horse', icon: Plus, to: '/horses?new=1', primary: true },
    { title: 'Upload documents', icon: Upload, to: '/documents?upload=1' },
    { title: 'Review records', icon: ClipboardCheck, to: documentsStageUrl('Review'), count: reviewCount },
    { title: 'Sale packets', icon: FileStack, to: '/sale-packets' },
  ];
  const priority = useMemo(() => sellerInbox(allHorses, documents, dayKey), [allHorses, documents, dayKey]);
  const [expanded, setExpanded] = useState(false);
  const [selectedHorse, setSelectedHorse] = useState('');
  const choices = useMemo(() => {
    const owners = new Map(priority.map((item) => [item.horseId ?? '', item.horse]));
    const counts = new Map<string, number>();
    for (const name of owners.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
    return new Map(
      Array.from(owners, ([id, name]) => [
        id ? 'horse:' + id : 'unassigned',
        (counts.get(name) ?? 0) > 1 && id ? name + ' · ' + id.slice(-6) : name,
      ]),
    );
  }, [priority]);
  const filter = choices.has(selectedHorse) ? selectedHorse : '';
  const focus = filter
    ? priority.filter((item) => filter === (item.horseId ? 'horse:' + item.horseId : 'unassigned'))
    : priority;
  const activeDocs = documents.filter((doc) => doc.state !== 'Archived');
  const documentCount = activeDocs.length;
  const todo = focus[0];
  const topAction = todo
    ? { text: todo.label, to: todo.to, context: choices.get(todo.horseId ? 'horse:' + todo.horseId : 'unassigned') }
    : isEmpty
      ? { text: 'Add a horse', to: '/horses?new=1', context: '' }
      : documentCount === 0
        ? {
            text: 'Upload a record',
            to:
              horses.length === 1
                ? '/documents?upload=1&from=home&horse=' + encodeURIComponent(horses[0].id)
                : '/documents?upload=1',
            context: horses.length === 1 ? horses[0].name : '',
          }
        : { text: 'Check sale rules', to: '/sale-packets', context: '' };
  const tasks = [
    ...documentActions
      .filter((a) => !horses.find((h) => h.id === a.horseId)?.sale?.requirements && a.intent === 'upload')
      .slice(0, 2)
      .map((action) => ({
        key: `doc-${action.horseId}-${action.key}`,
        icon: FileWarning,
        name: action.horseName,
        label: action.action,
        to: action.path,
      })),
    ...transferGaps.slice(0, 2).map((gap) => ({
      key: `ownership-${gap.horseId}`,
      icon: ShieldCheck,
      name: gap.horseName,
      label: 'Check ownership',
      to: `/horses/${gap.horseId}`,
    })),
    ...careDue.slice(0, 2).map((row) => ({
      key: `care-${row.horseId}`,
      icon: Stethoscope,
      name: row.horseName,
      label:
        row.signals
          .filter((signal) => signal.status === 'due')
          .map((signal) => signal.label)
          .join(' · ') || 'Care due',
      to: `/horses/${row.horseId}`,
    })),
  ];
  const shortcuts = [
    { label: 'My horses', icon: HorsesIcon, to: '/horses', count: horses.length },
    {
      label: 'Buyer follow-up',
      icon: Users,
      to: buyerFollowUpPath(),
      count: salesLeads.filter((lead) => lead.stage !== 'Closed').length,
    },
    { label: 'Reports', icon: ChartNoAxesColumn, to: '/reports' },
  ];

  return (
    <div className="xs-home ranch-home">
      <header className="ranch-cover">
        <img alt="" src="/ranch-cover.webp" fetchPriority="high" />
        <div>
          <time dateTime={dayKey}>{date}</time>
          <h1>{ranchName}</h1>
          {topAction.context && <span className="cover-subject">{topAction.context}</span>}
          <button className="cover-action" type="button" onClick={() => navigate(topAction.to)}>
            {topAction.text}
            <ArrowRight size={17} aria-hidden />
          </button>
        </div>
      </header>
      <section className="seller-actions">
        <h2 id="quick-actions" className="xs-hero__headline">
          Quick actions
        </h2>
        <div role="group" aria-labelledby="quick-actions" className="ranch-actions">
          {actions.map(({ title, icon: Icon, to, primary, count }) => (
            <button
              type="button"
              key={to}
              className={`ranch-action motion-lift${primary ? ' ranch-action--primary' : ''}`}
              onClick={() => navigate(to)}
            >
              <span className="ranch-action__top">
                <Icon size={25} strokeWidth={1.85} aria-hidden="true" />
                {count ? (
                  <span className="ranch-action__count" aria-label={`${count} pending`}>
                    {count}
                  </span>
                ) : (
                  <ArrowUpRight size={17} aria-hidden="true" />
                )}
              </span>
              <span>{title}</span>
            </button>
          ))}
        </div>
      </section>
      {priority.length > 0 && (
        <section className="seller-queue" aria-labelledby="seller-queue-heading">
          <div className="inbox-head">
            <h2 id="seller-queue-heading">
              Up next <span>{focus.length}</span>
            </h2>
            {choices.size > 1 && (
              <select
                aria-label="Filter actions by horse"
                value={filter}
                onChange={(e) => {
                  setSelectedHorse(e.target.value);
                  setExpanded(false);
                }}
              >
                <option value="">All horses</option>
                {Array.from(choices, ([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="ranch-list">
            {(expanded ? focus : focus.slice(0, 3)).map((item) => {
              const Icon = item.kind === 'conflict' ? FileWarning : item.deadline ? CalendarDays : ScanLine;
              return (
                <button type="button" className="inbox-action" key={item.id} onClick={() => navigate(item.to)}>
                  <Icon className={'inbox-' + item.kind} size={22} aria-hidden />
                  <span>
                    {choices.get(item.horseId ? 'horse:' + item.horseId : 'unassigned')}
                    <small>
                      {item.reason}
                      {item.deadline
                        ? ' · ' +
                          new Date(item.deadline + 'T12:00:00').toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })
                        : ''}
                    </small>
                  </span>
                  <strong>
                    {item.label}
                    <ArrowRight size={14} aria-hidden />
                  </strong>
                </button>
              );
            })}
            {focus.length > 3 && (
              <button
                className="inbox-more"
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
              >
                {expanded ? 'Show less' : 'View all ' + focus.length + ' actions'}
              </button>
            )}
          </div>
        </section>
      )}
      <div className="ranch-lists">
        {(documentGapHorseCount > 0 || tasks.length > 0) && (
          <section>
            <div className="ranch-list__title">
              <h2>Ranch checks</h2>
              <button type="button" onClick={() => navigate('/today')}>
                All tasks <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
            <div className="ranch-list">
              {documentGapHorseCount > 0 && (
                <button type="button" onClick={() => navigate('/horses?documents=missing')}>
                  <FileWarning size={20} aria-hidden="true" />
                  <span>Missing documents</span>
                  <small>
                    {documentGapHorseCount} {documentGapHorseCount === 1 ? 'horse' : 'horses'}
                  </small>
                  <ChevronRight size={17} aria-hidden="true" />
                </button>
              )}
              {tasks.map(({ key, icon: Icon, name, label, to }) => (
                <button type="button" key={key} onClick={() => navigate(to)}>
                  <Icon size={20} aria-hidden="true" />
                  <span>
                    {label}
                    <small>{name}</small>
                  </span>
                  <ChevronRight size={17} aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>
        )}
        <section>
          <h2>My ranch</h2>
          <div className="ranch-list">
            {shortcuts.map(({ label, icon: Icon, to, count }) => (
              <button type="button" key={to} onClick={() => navigate(to)}>
                <Icon width={20} height={20} aria-hidden="true" />
                <span>{label}</span>
                {count ? <small>{count}</small> : null}
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            ))}
          </div>
        </section>
      </div>
      {expenseReceipts.length > 0 || financials.soldCount > 0 || financials.totalInvested > 0 ? moneyBand : null}
    </div>
  );
}
