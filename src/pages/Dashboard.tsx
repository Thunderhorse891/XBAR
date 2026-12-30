import { useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, ChevronRight, FileText, Plus, Upload } from 'lucide-react';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { documentsForReview } from '@/features/documents/review';
import { isHorsePhotoAsset } from '@/lib/animalPassport';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { buildHorseDocumentActions } from '@/lib/horseDocumentActions';
import { buildRanchPriorities, type RanchPriority } from '@/lib/ranchPriorities';
import { buildCareBoardRows, buildTransferGapRows } from '@/lib/dashboardOps';
import { buildBankedHeadline, buildRanchFinancials } from '@/lib/profitIntelligence';
import { formatCompactCurrency } from '@/lib/format';
import { events, track } from '@/lib/telemetry';
import { useBriefingSave } from '@/hooks/useBriefingSave';
import { useDayKey } from '@/hooks/useDayKey';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';

import { recordsHealth } from '@/lib/recordsHealth';
import { PacketActivity } from '@/components/PacketActivity';
import { WorkspaceWave } from '@/components/WorkspaceWave';
import '@/styles/ranchHome.css';

function PriorityLink({ item }: { item: RanchPriority }) {
  return (
    <Link className="ranch-priority" data-urgency={item.urgency} to={item.href}>
      <span>
        <strong>{item.title}</strong>
        <small>
          {item.horseName} · {item.detail}
        </small>
      </span>
      <b>{item.actionLabel}</b>
    </Link>
  );
}

export default function Dashboard() {
  const navigate = useNavigate();
  const dayKey = useDayKey();
  const horses = useXbarStore((s) => s.horses);
  const documents = useXbarStore((s) => s.documents);
  const ownershipRecords = useXbarStore((s) => s.ownershipRecords);
  const expenseReceipts = useXbarStore((s) => s.expenseReceipts);
  const salesLeads = useXbarStore((s) => s.salesLeads);
  const workspaceProfile = useXbarStore((s) => s.workspaceProfile);
  const open = useUiStore((s) => s.openQuickCreate);
  const canCreate = useCurrentRoleCapability('createHorse');
  const canUpload = useCurrentRoleCapability('uploadDocuments');
  const canReview = useCurrentRoleCapability('reviewDocuments');
  const canSell = useCurrentRoleCapability('manageSales');
  const health = useMemo(() => recordsHealth(horses, documents, dayKey), [horses, documents, dayKey]);
  const ranchName = workspaceProfile.ranchName || workspaceProfile.businessName || 'Your ranch';
  const roster = useMemo(() => horses.filter((horse) => !horse.archive), [horses]);
  const saveState = useBriefingSave();
  const outstanding = roster.flatMap((horse) =>
    [...(horse.medicalTimeline ?? []), ...(horse.breedingTimeline ?? [])].flatMap((event) => {
      const state = saveState(event);
      if (!state || state === 'device') return [];
      const path = event.category === 'Breeding' ? '/breeding' : '/medical';
      return [
        {
          href: path + '?horse=' + encodeURIComponent(horse.id) + '&event=' + encodeURIComponent(event.id),
          state,
          name: horse.name,
        },
      ];
    }),
  );
  const isEmpty = !horses.length && !documents.length;
  const priorities = useMemo(
    () =>
      buildRanchPriorities({
        horses,
        documents,
        ownershipRecords,
        today: dayKey,
        salesLeads,
        canUpload,
        canReview,
        canSell,
      }),
    [horses, documents, ownershipRecords, dayKey, salesLeads, canUpload, canReview, canSell],
  );
  const { queue, gaps, care, reviewCount, transfers, nextUploads } = useMemo(() => {
    const current = documentsForReview(documents, horses);
    const queue = current.filter((doc) => doc.state === 'Needs Review' || doc.state === 'Matched');
    const byHorse = new Map<string, typeof current>();
    for (const doc of current) {
      if (!doc.horseId) continue;
      const group = byHorse.get(doc.horseId);
      if (group) group.push(doc);
      else byHorse.set(doc.horseId, [doc]);
    }
    const nextUploads = new Map<string, ReturnType<typeof buildHorseDocumentActions>[number]>();
    const ownership = new Map(ownershipRecords.map((record) => [record.horseId, record]));
    let gaps = 0;
    for (const horse of roster) {
      const actions = buildHorseDocumentActions(horse, byHorse.get(horse.id) ?? [], ownership.get(horse.id));
      if (actions.length) gaps++;
      const missing = actions.find((action) => action.intent === 'upload');
      if (missing) nextUploads.set(horse.id, missing);
    }
    const careBoard = buildCareBoardRows(roster, current, expenseReceipts, new Date(dayKey + 'T12:00:00'));
    const care = careBoard.filter((row) =>
      row.signals.some((signal) => signal.status === 'due' && signal.dueDate),
    ).length;
    const reviewCount = careBoard.filter((row) => row.signals.some((signal) => !signal.dueDate)).length;
    const transfers = buildTransferGapRows(roster, ownershipRecords, current).length;
    return { queue, gaps, care, reviewCount, transfers, nextUploads };
  }, [documents, horses, roster, ownershipRecords, expenseReceipts, dayKey]);
  // The money story on the front door — same honest engine as the Money view, so
  // the Dashboard and /financials never disagree. These are all ungated figures
  // (the rancher's own records); the deep breakdown lives on the Money page.
  const financials = useMemo(
    () => buildRanchFinancials(horses, expenseReceipts, salesLeads, new Date(dayKey + 'T12:00:00')),
    [horses, expenseReceipts, salesLeads, dayKey],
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
    <div className="xs-money">
      <button type="button" className="xs-money__card" onClick={() => navigate('/financials')}>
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
        <span className="xs-money__meta">{bankedMeta}. Payment collection is not tracked in this estimate.</span>
      </button>
      <button type="button" className="xs-money__card" onClick={() => navigate('/financials')}>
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
      <button type="button" className="xs-money__card" onClick={() => navigate('/financials')}>
        <span className="xs-money__label">Invested to date</span>
        <span className="xs-money__value">{formatCompactCurrency(financials.totalInvested)}</span>
        <span className="xs-money__meta">Cost basis, expenses &amp; overhead</span>
      </button>
    </div>
  );

  useEffect(() => {
    track(events.pageView, { surface: 'operations_console', empty: isEmpty, horses: horses.length });
  }, [isEmpty, horses.length]);

  const actions =
    canCreate || canUpload ? (
      <div className="ranch-actions">
        {canCreate && (
          <button type="button" className="cat-btn cat-primary" onClick={() => open({ action: 'Add Horse' })}>
            <Plus aria-hidden size={18} />
            Add Horse
          </button>
        )}
        {canUpload && (
          <button
            className={canCreate ? 'cat-btn' : 'cat-btn cat-primary'}
            type="button"
            onClick={() => navigate('/documents?upload=1')}
          >
            <Upload aria-hidden size={17} />
            Upload Records
          </button>
        )}
      </div>
    ) : (
      <p className="xb-note" role="status">
        Ask a ranch admin for access to add horses or upload records.
      </p>
    );
  const first = roster[0];
  // Only hand off an identity when the owner has one active horse and can build.
  const packetHorse = canSell && roster.length === 1 ? first : null;
  const lastSpace = ranchName.trimEnd().lastIndexOf(' ');
  return (
    <div className="cat-page ranch-home">
      <header className="xb-hero">
        <div>
          <div className="cat-eyebrow ranch-date">
            {new Date(dayKey + 'T12:00:00').toLocaleDateString('en-US', {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
            })}
          </div>
          <h1 className="cat-title">
            {lastSpace > 0 ? (
              <>
                {ranchName.slice(0, lastSpace + 1)}
                <span>{ranchName.slice(lastSpace + 1)}</span>
              </>
            ) : (
              ranchName
            )}
          </h1>
          <Link className="ranch-money-link" to="/financials">
            Ranch money <ChevronRight aria-hidden size={17} />
          </Link>
        </div>
        <Link
          className="xb-score"
          to="/documents"
          aria-label={
            (health.percent === null ? '—' : health.percent + '%') +
            ' Records health, ' +
            (health.total ? health.current + ' of ' + health.total + ' active documents current' : 'no records yet')
          }
        >
          <span className="xb-ring">
            <svg viewBox="0 0 72 72" aria-hidden>
              <defs>
                <linearGradient id="xb-meter" x1="0%" x2="80%" y1="25%" y2="100%">
                  <stop stopColor="var(--xb-blue)" />
                  <stop offset="1" stopColor="var(--xb-sky)" />
                </linearGradient>
              </defs>
              <circle cx="36" cy="36" r="32" stroke="var(--xb-frost)" />
              {health.percent !== null && health.percent > 0 && (
                <circle
                  cx="36"
                  cy="36"
                  r="32"
                  stroke="url(#xb-meter)"
                  pathLength="100"
                  strokeDasharray="100"
                  strokeDashoffset={100 - health.percent}
                  strokeLinecap="round"
                />
              )}
            </svg>
            <strong>
              {health.percent ?? '—'}
              {health.percent !== null && <small>%</small>}
            </strong>
          </span>
          Records health
        </Link>
      </header>
      {isEmpty ? (
        <>
          {actions}
          <section className="ranch-welcome">
            <div className="xb-facade">
              <WorkspaceWave />
              <img
                src={import.meta.env.BASE_URL + 'brand/xbar-original-lockup-480.png'}
                alt="XBAR"
                width="480"
                height="270"
              />
            </div>
            <h2>{canCreate ? 'Start your horse register' : 'Your horse register'}</h2>
            <p>No records uploaded yet.</p>
            {canCreate && <p>Add a horse by name{canUpload ? ' or upload its registration papers' : ''}.</p>}
          </section>
        </>
      ) : (
        <div className="ranch-desk">
          {actions}
          {outstanding.length > 0 && (
            <section className="ranch-focus" aria-label="Pending saves">
              {outstanding.map((item) => (
                <Link key={item.href} className="ranch-priority" to={item.href}>
                  <span>
                    <strong>{item.state === 'pending' ? 'Saving on this device…' : 'Device save not confirmed'}</strong>
                    <small>{item.name} · Keep XBAR open</small>
                  </span>
                  <b>Check record</b>
                </Link>
              ))}
            </section>
          )}
          {priorities.length > 0 && (
            <section className="ranch-focus" aria-label="Ranch priorities">
              <PriorityLink item={priorities[0]} />
              {priorities.length > 1 && (
                <details>
                  <summary>See all {priorities.length} priorities</summary>
                  {priorities.slice(1).map((item) => (
                    <PriorityLink key={item.id} item={item} />
                  ))}
                </details>
              )}
            </section>
          )}
          {queue.length > 0 && (
            <section className="ranch-inbox" aria-labelledby="review-title">
              <div className="ranch-heading">
                <h2 id="review-title">
                  Needs review <span>{queue.length}</span>
                </h2>
                <Link to="/documents?stage=Review">Review files</Link>
              </div>

              {!canReview && <p>Ask a reviewer to approve these records.</p>}
              {queue.slice(0, 3).map((doc) => {
                const horse = horses.find((h) => h.id === doc.horseId);
                return (
                  <Link
                    key={doc.id}
                    to={'/documents?stage=Review&document=' + encodeURIComponent(doc.id)}
                    className="ranch-entry"
                  >
                    {horse ? (
                      <HorseMediaPreview
                        {...primaryHorseMedia(horse, (gallery) => gallery.find(isHorsePhotoAsset))}
                        name={horse.name}
                        imageClassName="review-portrait"
                        fallbackClassName="review-portrait"
                        emptyLabel=""
                      />
                    ) : (
                      <FileText size={21} aria-hidden />
                    )}
                    <span>
                      <strong className="ranch-subject">{horse?.name || 'Choose a horse'}</strong>
                      <small className="ranch-file">
                        {doc.title || doc.fileName || doc.type}
                        {doc.identityReviewRequired ? ' · Check identity' : ''}
                      </small>
                    </span>
                    <ChevronRight aria-hidden size={19} />
                  </Link>
                );
              })}
            </section>
          )}
          <section className="ranch-register" aria-labelledby="register-title">
            <div className="ranch-heading">
              <h2 id="register-title">Horses</h2>
              <Link to="/horses">View roster</Link>
            </div>
            {first ? (
              <div className="ranch-plates">
                {roster.slice(0, 3).map((horse) => (
                  <Link key={horse.id} to={'/horses/' + encodeURIComponent(horse.id)} aria-label={'Open ' + horse.name}>
                    <HorseMediaPreview
                      {...primaryHorseMedia(horse, (gallery) => gallery.find(isHorsePhotoAsset))}
                      name={horse.name}
                      imageClassName="ranch-photo"
                      fallbackClassName="ranch-photo"
                      emptyLabel=""
                    />
                    <strong>{horse.name}</strong>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="xb-note">{horses.length ? 'All horses are archived.' : 'No horses on the roster.'}</p>
            )}
          </section>
          {canSell && first && <PacketActivity roster={roster} />}
          {first && (
            <Link
              className="xb-facade xb-packet"
              to={packetHorse ? '/sale-packets?horse=' + encodeURIComponent(packetHorse.id) : '/sale-packets'}
            >
              <WorkspaceWave />
              <span>
                Buyer packet
                <span className="xb-build">
                  {!canSell ? 'View packets' : packetHorse ? 'Build packet for ' + packetHorse.name : 'Choose a horse'}{' '}
                  <ArrowRight size={16} aria-hidden />
                </span>
              </span>
              <span className="xb-sheets" aria-hidden>
                <span>
                  <img
                    src={import.meta.env.BASE_URL + 'brand/xbar-original-lockup-480.png'}
                    alt=""
                    width="480"
                    height="270"
                  />
                  <b>{packetHorse?.name ?? 'Buyer packet'}</b>
                  <i />
                  <i />
                </span>
              </span>
            </Link>
          )}
          {(gaps > 0 || care > 0 || reviewCount > 0 || transfers > 0) && (
            <section className="ranch-tasks" aria-labelledby="task-title">
              <div className="ranch-heading">
                <h2 id="task-title">Ranch tasks</h2>
              </div>
              {[
                { label: 'Missing documents or review', count: gaps, path: '/horses?documents=missing' },
                { label: 'Care due', count: care, path: '/health-care?filter=Due&scope=active' },
                { label: 'Check care records', count: reviewCount, path: '/health-care?filter=Review&scope=active' },
                { label: 'Ownership gaps', count: transfers, path: '/ownership-chain' },
              ]
                .filter((item) => item.count > 0)
                .map(({ label, count, path }) => (
                  <button key={path} type="button" onClick={() => navigate(path)}>
                    {label}
                    <span>
                      {count} {count === 1 ? 'horse' : 'horses'}
                    </span>
                    <ChevronRight aria-hidden size={17} />
                  </button>
                ))}
            </section>
          )}

          {canUpload && nextUploads.size > 0 && (
            <section className="ranch-uploads">
              <div className="ranch-heading">
                <h2>Next uploads</h2>
                <Link to="/horses?documents=missing">View all</Link>
              </div>
              {roster
                .filter((horse) => nextUploads.has(horse.id))
                .slice(0, 3)
                .map((horse) => {
                  const item = nextUploads.get(horse.id)!;
                  return (
                    <Link key={horse.id} to={item.uploadPath}>
                      <strong>{horse.name}</strong>
                      <span>{item.action}</span>
                      <ChevronRight size={16} aria-hidden />
                    </Link>
                  );
                })}
            </section>
          )}
        </div>
      )}
      {financials.totalInvested > 0 || financials.soldCount > 0 ? moneyBand : null}
    </div>
  );
}
