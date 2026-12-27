import { useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Check, ChevronRight, FileText, Plus, Upload } from 'lucide-react';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { documentsForReview } from '@/features/documents/review';
import { isHorsePhotoAsset } from '@/lib/animalPassport';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { buildHorseDocumentActions, horseAgeLabel } from '@/lib/horseDocumentActions';
import { buildRanchPriorities, type RanchPriority } from '@/lib/ranchPriorities';
import { buildCareBoardRows, buildTransferGapRows } from '@/lib/dashboardOps';
import { buildBankedHeadline, buildRanchFinancials } from '@/lib/profitIntelligence';
import { formatCompactCurrency } from '@/lib/format';
import { events, track } from '@/lib/telemetry';
import { useDayKey } from '@/hooks/useDayKey';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';

function PriorityLink({ item }: { item: RanchPriority }) {
  return (
    <Link className="ranch-priority" data-urgency={item.urgency} to={item.href}>
      <strong>
        {item.horseName} · {item.title}
      </strong>
      <span>{item.detail}</span>
      <b>
        {item.actionLabel} <ArrowRight aria-hidden size={16} />
      </b>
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
  const ranchName = workspaceProfile.ranchName || workspaceProfile.businessName || 'Your ranch';
  const roster = useMemo(() => horses.filter((horse) => !horse.archive), [horses]);
  const isEmpty = !horses.length && !documents.length;
  const priorities = useMemo(
    () =>
      buildRanchPriorities({ horses, documents, ownershipRecords, today: dayKey, salesLeads, canUpload, canReview }),
    [horses, documents, ownershipRecords, dayKey, salesLeads, canUpload, canReview],
  );
  const { queue, gaps, care, transfers, nextUploads } = useMemo(() => {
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
    const care = buildCareBoardRows(roster, current, expenseReceipts, new Date(dayKey + 'T12:00:00')).filter((row) =>
      row.signals.some((signal) => signal.status === 'due'),
    ).length;
    const transfers = buildTransferGapRows(roster, ownershipRecords, current).length;
    return { queue, gaps, care, transfers, nextUploads };
  }, [documents, horses, roster, ownershipRecords, expenseReceipts, dayKey]);
  // The money story on the front door — same honest engine as the Money view, so
  // the Dashboard and /financials never disagree. These are all ungated figures
  // (the rancher's own records); the deep breakdown lives on the Money page.
  const financials = useMemo(
    () => buildRanchFinancials(horses, expenseReceipts, salesLeads),
    [horses, expenseReceipts, salesLeads],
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
        <span className="xs-money__meta">{bankedMeta}. Payment collection is not tracked.</span>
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

  return (
    <div className="cat-page ranch-home">
      <header className="cat-header">
        <div>
          <div className="cat-eyebrow ranch-date">
            {new Date(dayKey + 'T12:00:00').toLocaleDateString('en-US', {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
              year: 'numeric',
            })}
          </div>
          <h1 className="cat-title">{ranchName}</h1>
        </div>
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
      </header>
      {!canCreate && !canUpload && (
        <p role="status">Your role can’t add horses or upload records. Ask a ranch admin for access.</p>
      )}
      {isEmpty ? (
        <section className="ranch-welcome">
          <img src={import.meta.env.BASE_URL + 'brand/horse-study.webp'} alt="" width={900} height={600} />
          <div>
            <h2>{canCreate ? 'Start your horse register' : 'Your horse register'}</h2>
            <p>No records uploaded yet.</p>
            {canCreate && (
              <p className="ranch-step">Add a horse by name{canUpload ? ' or upload its registration papers' : ''}.</p>
            )}
          </div>
        </section>
      ) : (
        <div className="ranch-desk">
          <section className="ranch-inbox" aria-labelledby="review-title">
            {priorities.length > 0 && (
              <section className="ranch-focus" aria-label="Ranch priorities">
                <h2 className="cat-eyebrow">For your attention</h2>
                <PriorityLink item={priorities[0]} />
                {priorities.length > 1 && (
                  <details>
                    <summary>Other priorities ({priorities.length - 1})</summary>
                    {priorities.slice(1).map((item) => (
                      <PriorityLink key={item.id} item={item} />
                    ))}
                  </details>
                )}
              </section>
            )}
            <div className="ranch-heading">
              <h2 id="review-title">
                Needs review <span>{queue.length}</span>
              </h2>
              {queue.length > 0 && (
                <Link to="/documents?stage=Review">
                  Review files <ChevronRight size={16} />
                </Link>
              )}
            </div>
            {queue.length ? (
              <>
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
              </>
            ) : (
              <div className="ranch-clear">
                <Check size={19} aria-hidden /> No records waiting for review.
              </div>
            )}
          </section>
          <section className="ranch-register" aria-labelledby="register-title">
            <div className="ranch-heading">
              <h2 id="register-title">
                Horses <span>{roster.length}</span>
              </h2>
              <Link to="/horses">
                View roster <ArrowUpRight size={16} />
              </Link>
            </div>
            {roster.length ? (
              <div className="ranch-plates">
                {roster.slice(0, 3).map((horse) => {
                  const media = primaryHorseMedia(horse, (gallery) => gallery.find(isHorsePhotoAsset));
                  const nextUpload = canUpload && nextUploads.get(horse.id);
                  return (
                    <article key={horse.id} className="ranch-plate">
                      <HorseMediaPreview
                        {...media}
                        name={horse.name}
                        imageClassName="ranch-photo"
                        fallbackClassName="ranch-photo"
                        emptyLabel="No photo"
                      />
                      <Link
                        className="ranch-caption"
                        to={'/horses/' + encodeURIComponent(horse.id)}
                        aria-label={'Open ' + horse.name}
                      >
                        <strong>{horse.name}</strong>
                        <small>
                          {[horse.sex, horse.age > 0 ? horseAgeLabel(horse) : horse.breed].filter(Boolean).join(' · ')}
                        </small>
                      </Link>
                      {nextUpload && (
                        <Link
                          className="ranch-next"
                          to={nextUpload.uploadPath}
                          aria-label={nextUpload.action + ' for ' + horse.name}
                        >
                          <Plus size={16} aria-hidden />
                          {nextUpload.action}
                        </Link>
                      )}
                    </article>
                  );
                })}
              </div>
            ) : (
              <p className="ranch-clear">
                {horses.length
                  ? 'All horses are archived.'
                  : canCreate
                    ? 'Start with a horse’s name. You can add photos and papers later.'
                    : 'No horses on the roster.'}
              </p>
            )}
          </section>
          {roster.length > 0 && (
            <section className="ranch-tasks" aria-labelledby="task-title">
              <div className="ranch-heading">
                <h2 id="task-title">Ranch tasks</h2>
              </div>
              {[
                { label: 'Missing documents or review', count: gaps, path: '/horses?documents=missing' },
                { label: 'Care due', count: care, path: '/health-care' },
                { label: 'Ownership gaps', count: transfers, path: '/ownership-chain' },
              ].map(({ label, count, path }) => (
                <button key={path} type="button" onClick={() => navigate(path)}>
                  {label}
                  <span>{count}</span>
                  <ChevronRight aria-hidden size={17} />
                </button>
              ))}
            </section>
          )}
        </div>
      )}
      {financials.totalInvested > 0 || financials.soldCount > 0 ? moneyBand : null}
    </div>
  );
}
