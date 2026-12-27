import { HorseDocuments } from '@/components/HorseDocuments';
import { HorsePhotoGallery } from '@/components/HorsePhotoGallery';
import { horseAgeLabel } from '@/lib/horseDocumentActions';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Archive, ArrowLeft, Camera, Copy, FileText, HeartPulse, Move, Pencil, Plus, Upload } from 'lucide-react';
import { HorsesIcon } from '@/components/icons';
import { ActionButton, Card, StatusChip } from '@/components/saas';
import { useUiStore } from '@/store/useUiStore';
import { useHorseRecord, useXbarStore } from '@/store/useXbarStore';
import { formatCurrency, formatPercent } from '@/lib/format';
import { requestFeatureUpgrade } from '@/store/useUpgradeStore';
import { buyerFollowUpPath } from '@/lib/buyerRoutes';
import { hasRoleCapability } from '@/lib/permissions';
import { hasActiveListing } from '@/lib/xbarPhaseTwo';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { useHorseMediaUrl } from '@/hooks/useHorseMediaUrl';
import { animalPassportId, identityCompleteness, isHorsePhotoAsset } from '@/lib/animalPassport';
import { type AnimalFinancialStatus, buildRanchFinancials } from '@/lib/profitIntelligence';
import { profitIntelligenceGate } from '@/lib/subscriptionGates';
import { useEffectiveSubscription } from '@/hooks/useOwnerPreview';
import type { ChipTone } from '@/types/saas';
import type { HorseStatus } from '@/types/xbar';
import { canPresentPurchaseFlow } from '@/lib/nativePlatform';
import { buildSaleReadinessScore, readinessNextStep } from '@/lib/saleReadinessScore';
import { buildBuyerPacketReleaseGate } from '@/lib/buyerPacketReleaseGate';
import { SaleReadinessCard } from '@/components/SaleReadinessCard';
import { HorsePhotoSourceDialog } from '@/components/HorsePhotoSourceDialog';
import { useHorsePhotoSelection } from '@/hooks/useHorsePhotoSelection';
import type { PhotoSelectionTicket } from '@/lib/photoSelection';
import './horsePassport.css';
import { useHorseArchiveActions } from '@/hooks/useHorseArchiveActions';

// Stagger index for the motion system; the CSS var drives each child's delay.
const motionIndex = (index: number): CSSProperties => ({ ['--motion-index' as string]: index }) as CSSProperties;

// How each sale state reads on the per-animal money panel.
const MONEY_STATUS: Record<AnimalFinancialStatus, { chip: ChipTone; label: string; valueLabel: string }> = {
  sold: { chip: 'success', label: 'Sold', valueLabel: 'Sold for' },
  pipeline: { chip: 'info', label: 'In play', valueLabel: 'Best offer' },
  held: { chip: 'neutral', label: 'Held', valueLabel: 'Asking price' },
};

const TABS = [
  'Overview',
  'Documents',
  'Ready to Sell',
  'Health',
  'Ownership',
  'Breeding',
  'Location',
  'Tasks',
  'Buyers',
  'Timeline',
] as const;

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
const STATUS_TONE: Record<HorseStatus, Tone> = {
  'In Training': 'info',
  'Broodmare Program': 'neutral',
  'Sale Prep': 'info',
  'Medical Review': 'danger',
  Pasture: 'neutral',
  Retired: 'neutral',
};

export default function AnimalProfile() {
  const navigate = useNavigate();
  const { id } = useParams();
  const openQuickCreate = useUiStore((s) => s.openQuickCreate);
  const pushToast = useUiStore((s) => s.pushToast);
  const uploadHorseMedia = useXbarStore((s) => s.uploadHorseMedia);
  const { handleArchive, handleRestore } = useHorseArchiveActions();
  const currentRole = useXbarStore((s) => s.currentRole);
  const expenseReceipts = useXbarStore((s) => s.expenseReceipts);
  const salesLeads = useXbarStore((s) => s.salesLeads);
  const documents = useXbarStore((s) => s.documents);
  const ownershipRecords = useXbarStore((s) => s.ownershipRecords);
  const subscription = useEffectiveSubscription();
  // Profit intelligence (projected profit, margin, safe-price) is a Ranch Ops
  // feature; the per-animal money panel below respects the same gate as the Money
  // view so it never leaks a paid entitlement.
  const profitGate = profitIntelligenceGate(subscription);
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((item) => item === params.get('tab')) ?? 'Overview';
  const saleTab = useRef<HTMLButtonElement>(null);
  const setTab = (nextTab: string) => {
    const next = new URLSearchParams(params);
    if (nextTab === 'Overview') next.delete('tab');
    else next.set('tab', nextTab);
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoSelection = useHorsePhotoSelection(id);
  const photoOpenerRef = useRef<HTMLElement | null>(null);
  const photoUploadPending = useRef(false);
  const animal = useHorseRecord(id);
  const horseLoaded = Boolean(animal);
  useEffect(() => {
    if (tab === 'Ready to Sell' && saleTab.current) {
      saleTab.current.focus({ preventScroll: true });
      saleTab.current.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
  }, [tab, id, horseLoaded]);

  // This animal's honest money picture, straight from the shared engine (same
  // rules as the Dashboard money band and the Money view), so profit is only ever
  // shown when both its price and cost are known.
  const money = useMemo(
    () => (animal ? (buildRanchFinancials([animal], expenseReceipts, salesLeads).perAnimal[0] ?? null) : null),
    [animal, expenseReceipts, salesLeads],
  );

  // Computed from the records on file every render, unlike the stored
  // `readiness.score`, which only ever moves up as documents arrive.
  const saleReadiness = useMemo(() => {
    if (!animal) return null;
    const ownershipRecord = ownershipRecords.find((record) => record.horseId === animal.id);
    return buildSaleReadinessScore({
      horse: animal,
      documents,
      receipts: expenseReceipts,
      ownershipRecord,
      // This horse's documents only, so the verdict is never looser than the
      // one the generated packet prints.
      releaseGate: buildBuyerPacketReleaseGate({
        horse: animal,
        documents: documents.filter((document) => document.horseId === animal.id),
        ownershipRecord,
      }),
    });
  }, [animal, documents, expenseReceipts, ownershipRecords]);

  const passportId = animalPassportId(animal?.id);
  const canUploadMedia = hasRoleCapability(currentRole, 'uploadMedia');

  function openPhotoSource() {
    if (!canUploadMedia || photoUploadPending.current) return;
    photoOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    photoSelection.open();
  }

  async function onPhotoSelected(files: File[], ticket: PhotoSelectionTicket) {
    if (!files.length || photoUploadPending.current) return;
    const targetHorseId = photoSelection.consume(ticket);
    if (!targetHorseId) {
      pushToast({
        title: 'Photo not added',
        message:
          'The horse, ranch, or account changed while the file picker was open. Reopen Add Photo on the intended horse and select the file again.',
        tone: 'warning',
      });
      return;
    }
    photoUploadPending.current = true;
    setUploadingPhoto(true);
    try {
      // These are horse-photo sources (library / camera / files), so tag the
      // asset with a real horse-photo kind rather than guessing from the filename
      // — otherwise a file named e.g. "pedigree.jpg" would be classed as a
      // document, yet still get promoted to the primary image. Both entry points
      // set the primary: add the hero when none exists, replace it otherwise;
      // extra files join the gallery.
      const result = await uploadHorseMedia({
        horseId: targetHorseId,
        files,
        kind: 'Conformation',
        makePrimary: true,
      });
      pushToast({
        title: result.ok ? (result.warning ? 'Photo upload needs attention' : 'Photo added') : 'Upload failed',
        message: result.message,
        tone: result.ok ? (result.warning ? 'warning' : 'success') : 'error',
      });
    } catch {
      pushToast({ title: 'Upload failed', message: 'The photo could not be uploaded. Try again.', tone: 'error' });
    } finally {
      photoUploadPending.current = false;
      setUploadingPhoto(false);
    }
  }
  async function copyPassportId() {
    try {
      if (!navigator.clipboard) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(passportId);
      pushToast({ title: 'Copied', message: `XBAR ID ${passportId} copied to clipboard.`, tone: 'success' });
    } catch {
      pushToast({
        title: 'Copy failed',
        message: `Your browser blocked copying. XBAR ID: ${passportId}`,
        tone: 'error',
      });
    }
  }

  const photoMedia = primaryHorseMedia(animal ?? { profileImage: '', gallery: [] }, (gallery) =>
    gallery.find(isHorsePhotoAsset),
  );
  // Resolved through the signed-URL path: the horse-media bucket is private,
  // so the stored URL alone is not viewable. Falls back to the stored URL
  // (legacy public URLs, external links) while the signature is in flight.
  // Hoisted above the early return: hooks cannot run conditionally.
  const photoUrl = useHorseMediaUrl(photoMedia.storagePath, photoMedia.src);

  if (!animal) {
    return (
      <>
        <button type="button" className="xs-back" onClick={() => navigate('/horses')}>
          <ArrowLeft size={14} /> Horses
        </button>
        <Card>
          <div className="xs-empty">
            <span className="xs-empty__icon">
              <HorsesIcon width={26} height={26} />
            </span>
            <div className="xs-empty__title">Horse not found</div>
            <div className="xs-empty__sub">
              This record may have been removed. Go back to your horses to pick another one.
            </div>
            <ActionButton variant="primary" onClick={() => navigate('/horses')}>
              Back to horses
            </ActionButton>
          </div>
        </Card>
      </>
    );
  }

  const activeDocumentFacts = animal.documentFacts.filter((fact) =>
    documents.some(
      (document) =>
        document.id === fact.sourceDocumentId &&
        (document.horseId === animal.id || (!document.horseId && animal.documents.includes(document.id))) &&
        document.state !== 'Archived',
    ),
  );
  const saleChecks = saleReadiness?.requirements;
  const identity = identityCompleteness(animal);
  const identityTone: Tone = identity.percent >= 90 ? 'success' : identity.percent >= 60 ? 'info' : 'warning';
  // Every identity gap except a Photo is filled from the Edit Horse drawer; a
  // Photo is added through the photo-source chooser on the avatar. So the
  // "Complete passport" (drawer) CTA only lists gaps the drawer can resolve —
  // the Photo gap is handled by its own Add Photo control instead of dead-ending.
  const drawerFixableMissing = identity.missing.filter((label) => label !== 'Photo');
  const location =
    [animal.location.barn, animal.location.pasture].filter(Boolean).join(' · ') || animal.location.ranch || '—';
  // From the listing itself, not the stored readiness score, which is seeded at
  // creation and can sit at 0 on a listed horse with complete records.
  const forSale =
    animal.sale?.listingState !== 'Hold' && (animal.segment === 'Sale Prospect' || hasActiveListing(animal));

  return (
    <>
      <div className="hp-toolbar">
        <button type="button" className="xs-back" onClick={() => navigate('/horses')}>
          <ArrowLeft size={17} /> Horses
        </button>
        {!animal.archive && hasRoleCapability(currentRole, 'editHorse') && (
          <button
            type="button"
            className="hp-archive"
            aria-label="Archive from roster"
            title="Archive from roster"
            onClick={() => handleArchive(animal.id)}
          >
            <Archive size={17} aria-hidden="true" /> Archive
          </button>
        )}
      </div>

      {animal.archive ? (
        <div className="panel" role="status">
          <p>This horse is archived from the roster. Its records, reminders, and buyer packets are retained.</p>
          {hasRoleCapability(currentRole, 'editHorse') ? (
            <ActionButton onClick={() => handleRestore(animal.id, animal.archive!.id)}>Restore horse</ActionButton>
          ) : null}
        </div>
      ) : null}

      <div className={photoUrl ? 'xs-objhead hp-record hp-with-photo' : 'xs-objhead hp-record'}>
        <div className="xs-objhead__id">
          {canUploadMedia ? (
            <button
              type="button"
              className="xs-objhead__avatar xs-objhead__avatar--action"
              onClick={openPhotoSource}
              disabled={uploadingPhoto}
              title={photoUrl ? 'Replace photo' : 'Add a photo'}
              aria-label={photoUrl ? 'Replace horse photo' : 'Add horse photo'}
            >
              {photoUrl ? (
                <img className="xs-objhead__avatar-img" src={photoUrl} alt={animal.name} />
              ) : (
                <HorsesIcon width={28} height={28} />
              )}
              <span className="xs-objhead__avatar-cam" aria-hidden="true">
                <Camera size={13} />
              </span>
            </button>
          ) : (
            <span className="xs-objhead__avatar">
              {photoUrl ? (
                <img className="xs-objhead__avatar-img" src={photoUrl} alt={animal.name} />
              ) : (
                <HorsesIcon width={28} height={28} />
              )}
            </span>
          )}
          {canUploadMedia && photoSelection.ticket ? (
            <HorsePhotoSourceDialog
              key={photoSelection.ticket.generation}
              open
              onOpenChange={(open) => {
                if (!open) photoSelection.cancel();
              }}
              onFilesSelected={(files) => void onPhotoSelected(files, photoSelection.ticket!)}
              onRestoreFocus={() => photoOpenerRef.current?.focus()}
            />
          ) : null}
          <div>
            <h1 className="xs-objhead__name">{animal.name}</h1>
            <div className="xs-objhead__meta">
              {animal.breed || 'Horse'} · {animal.sex} · {horseAgeLabel(animal)} · {location}
            </div>
            <button
              type="button"
              className="xs-passport-id"
              onClick={copyPassportId}
              title="Copy this animal's permanent XBAR ID"
            >
              <span className="xs-passport-id__label">XBAR ID</span>
              <code className="xs-passport-id__code">{passportId}</code>
              <Copy size={12} aria-hidden="true" />
            </button>
            <div className="xs-objhead__chips">
              <StatusChip tone={STATUS_TONE[animal.status] ?? 'neutral'}>{animal.status}</StatusChip>
              {forSale ? (
                <StatusChip tone={saleChecks?.summary === 'Rules met' ? 'success' : 'warning'}>
                  {saleChecks?.summary ?? 'Set rules'}
                </StatusChip>
              ) : (
                <span className="xs-chip xs-chip--neutral">Not listed</span>
              )}
            </div>
          </div>
        </div>
        <div className="xs-objhead__actions">
          <div className="hp-record-actions">
            <ActionButton
              size="sm"
              icon={<Upload size={14} />}
              onClick={() =>
                navigate(`/documents?${new URLSearchParams({ horse: animal.id, from: 'profile', upload: '1' })}`)
              }
            >
              Upload Doc
            </ActionButton>
            <ActionButton
              size="sm"
              variant="primary"
              icon={<FileText size={14} />}
              onClick={() => navigate(`/sale-packets?${new URLSearchParams({ horse: animal.id })}`)}
            >
              Build Sale Packet
            </ActionButton>
          </div>
          <div className="hp-management">
            <ActionButton
              size="sm"
              icon={<Pencil size={14} />}
              onClick={() => openQuickCreate({ action: 'Edit Horse', horseId: animal.id })}
            >
              Edit details
            </ActionButton>
            <ActionButton
              size="sm"
              icon={<Move size={14} />}
              onClick={() => openQuickCreate({ action: 'Move Horse', horseId: animal.id })}
            >
              Move
            </ActionButton>
            <ActionButton
              size="sm"
              icon={<HeartPulse size={14} />}
              onClick={() => openQuickCreate({ action: 'Add Health Record', horseId: animal.id })}
            >
              Add Health
            </ActionButton>
            {canUploadMedia && !photoUrl ? (
              <ActionButton size="sm" icon={<Camera size={14} />} onClick={openPhotoSource} disabled={uploadingPhoto}>
                {uploadingPhoto ? 'Uploading…' : 'Add Photo'}
              </ActionButton>
            ) : null}
          </div>
        </div>
      </div>

      <div className="xs-tabbar hp-tabs">
        {TABS.map((t) => (
          <button
            key={t}
            ref={t === 'Ready to Sell' ? saleTab : undefined}
            type="button"
            aria-pressed={tab === t}
            className={`xs-tabbar__tab${tab === t ? ' xs-tabbar__tab--active' : ''}`}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === 'Overview' ? (
        <>
          {saleReadiness ? (
            <SaleReadinessCard
              horseId={animal.id}
              readiness={saleReadiness}
              onAddPhoto={canUploadMedia ? openPhotoSource : undefined}
            />
          ) : null}
          {animal.gallery.length > 0 && (
            <HorsePhotoGallery key={animal.id} horse={animal} onAdd={openPhotoSource} uploading={uploadingPhoto} />
          )}
          <div className="xs-grid-2">
            <Card title="Identity">
              <dl className="xs-kv">
                <dt>Name</dt>
                <dd>{animal.name}</dd>
                <dt>Breed</dt>
                <dd>{animal.breed || '—'}</dd>
                <dt>Sex</dt>
                <dd>{animal.sex}</dd>
                {animal.color ? (
                  <>
                    <dt>Color</dt>
                    <dd>{animal.color}</dd>
                  </>
                ) : null}
                <dt>Age</dt>
                <dd>{animal.age ? `${animal.age} yrs` : animal.foaledOn ? `Foaled ${animal.foaledOn}` : '—'}</dd>
                <dt>Registry</dt>
                <dd>
                  {animal.registered
                    ? `${animal.registry} · ${animal.registrationNumber || animal.aqhaNumber || '—'}`
                    : 'Unregistered'}
                </dd>
                {animal.bloodline?.sire ? (
                  <>
                    <dt>Sire</dt>
                    <dd>{animal.bloodline.sire}</dd>
                  </>
                ) : null}
                {animal.bloodline?.dam ? (
                  <>
                    <dt>Dam</dt>
                    <dd>{animal.bloodline.dam}</dd>
                  </>
                ) : null}
                <dt>Owner</dt>
                <dd>
                  {animal.owner}
                  {animal.ownerEntity ? ` · ${animal.ownerEntity}` : ''}
                </dd>
                <dt>Location</dt>
                <dd>{location}</dd>
                <dt>Segment</dt>
                <dd>{animal.segment}</dd>
              </dl>
            </Card>
            <Card title="What to do next">
              <div className="xs-nba">
                <div className="xs-nba__title">
                  {saleReadiness
                    ? readinessNextStep(saleReadiness, animal.name)
                    : `Keep ${animal.name}'s records current`}
                </div>
              </div>
              {identity.missing.length ? (
                <div className="xs-passport-gap">
                  <div className="xs-passport-gap__head">
                    <span>
                      Passport {identity.present}/{identity.total} complete
                    </span>
                    <StatusChip tone={identityTone}>{identity.percent}%</StatusChip>
                  </div>
                  <p className="xs-muted" style={{ fontSize: 12.5, margin: '4px 0 0' }}>
                    Missing {identity.missing.join(', ')}.
                  </p>
                </div>
              ) : (
                <p className="xs-muted" style={{ fontSize: 12.5, marginTop: 10 }}>
                  All identity fields are on file.
                </p>
              )}
              <div className="xs-toolbar" style={{ marginTop: 12 }}>
                {drawerFixableMissing.length ? (
                  <ActionButton
                    size="sm"
                    icon={<Pencil size={14} />}
                    onClick={() => openQuickCreate({ action: 'Edit Horse', horseId: animal.id })}
                  >
                    Complete passport
                  </ActionButton>
                ) : (
                  <ActionButton size="sm" onClick={() => navigate('/today')}>
                    Open Care Tasks
                  </ActionButton>
                )}
                <ActionButton
                  size="sm"
                  variant="primary"
                  onClick={() => navigate(`/sale-packets?${new URLSearchParams({ horse: animal.id })}`)}
                >
                  Open Sale Packets
                </ActionButton>
              </div>
            </Card>
          </div>
          {profitGate ? (
            <Card title="Money">
              <div className="xs-nba">
                <div className="xs-nba__label">Ranch Ops</div>
                <div className="xs-nba__title">See this horse's profit, margin, and safe sale price</div>
              </div>
              <p className="xs-muted" style={{ fontSize: 12.5, margin: '8px 0 12px' }}>
                {profitGate}
              </p>
              {canPresentPurchaseFlow() ? (
                <ActionButton size="sm" variant="primary" onClick={() => requestFeatureUpgrade('profitIntelligence')}>
                  Upgrade to Ranch Ops
                </ActionButton>
              ) : null}
            </Card>
          ) : money ? (
            <Card title="Money" link="Open Money view" onLink={() => navigate('/financials')}>
              <div style={{ marginBottom: 10 }}>
                <StatusChip tone={MONEY_STATUS[money.status].chip}>{MONEY_STATUS[money.status].label}</StatusChip>
              </div>
              <div className="xs-money motion-stagger">
                <button
                  type="button"
                  className="xs-money__card motion-lift"
                  style={motionIndex(0)}
                  onClick={() => navigate(`/expenses?horse=${animal.id}`)}
                >
                  <span className="xs-money__label">Invested</span>
                  <span className="xs-money__value">{formatCurrency(money.invested)}</span>
                  <span className="xs-money__meta">
                    {money.costBlindSpot ? 'Add a cost basis' : 'Cost basis + expenses'}
                  </span>
                </button>
                <button
                  type="button"
                  className="xs-money__card motion-lift"
                  style={motionIndex(1)}
                  onClick={() => navigate('/financials')}
                >
                  <span className="xs-money__label">{MONEY_STATUS[money.status].valueLabel}</span>
                  <span className="xs-money__value">{money.value > 0 ? formatCurrency(money.value) : '—'}</span>
                  <span className="xs-money__meta">
                    {money.status !== 'sold'
                      ? money.value <= 0
                        ? 'Set an asking price'
                        : money.costBlindSpot
                          ? 'Add a cost basis'
                          : `Protect at ${formatCurrency(money.safeSalePrice)}`
                      : money.value > 0
                        ? 'Recorded sale'
                        : 'Record the sale amount'}
                  </span>
                </button>
                <button
                  type="button"
                  className="xs-money__card motion-lift"
                  style={motionIndex(2)}
                  onClick={() => navigate('/financials')}
                >
                  <span className="xs-money__label">Profit</span>
                  {money.value > 0 && !money.costBlindSpot ? (
                    <span className={`xs-money__value xs-money__value--${money.profit >= 0 ? 'up' : 'down'}`}>
                      {money.profit >= 0 ? '' : '−'}
                      {formatCurrency(Math.abs(money.profit))}
                    </span>
                  ) : (
                    <span className="xs-money__value">—</span>
                  )}
                  <span className="xs-money__meta">
                    {money.value > 0 && !money.costBlindSpot
                      ? `${formatPercent(Math.round(money.marginPercent))} margin`
                      : 'Needs a price and cost'}
                  </span>
                </button>
              </div>
              {money.underwater ? (
                <div className="xs-passport-gap" style={{ marginTop: 12 }}>
                  <div className="xs-passport-gap__head">
                    <span>{money.status === 'pipeline' ? 'Offer below break-even' : 'Priced below break-even'}</span>
                    <StatusChip tone="danger">
                      {money.status === 'pipeline' ? 'Counter at' : 'Raise to'} {formatCurrency(money.safeSalePrice)}
                    </StatusChip>
                  </div>
                  <p className="xs-muted" style={{ fontSize: 12.5, margin: '4px 0 0' }}>
                    {money.status === 'pipeline'
                      ? `The current offer on ${animal.name} is below break-even. Counter at ${formatCurrency(
                          money.safeSalePrice,
                        )} or higher to protect your margin.`
                      : `Selling ${animal.name} at the current price would lock in a loss. Raise the ask to protect your margin.`}
                  </p>
                </div>
              ) : null}
            </Card>
          ) : null}
        </>
      ) : null}

      {tab === 'Health' ? (
        <Card title="Health &amp; Care" link="Open Health &amp; Care" onLink={() => navigate('/health-care')}>
          {animal.medicalTimeline.length ? (
            <div className="xs-mlist">
              {animal.medicalTimeline.slice(0, 8).map((e) => (
                <div key={e.id} className="xs-mrow">
                  <span className="xs-mrow__main">
                    <span className="xs-mrow__title">{e.title}</span>
                    <span className="xs-mrow__detail">
                      {e.summary} · {e.date}
                    </span>
                  </span>
                  <StatusChip tone={e.severity === 'high' ? 'danger' : e.severity === 'medium' ? 'warning' : 'success'}>
                    {e.status ?? 'Logged'}
                  </StatusChip>
                </div>
              ))}
            </div>
          ) : (
            <p className="xs-muted" style={{ fontSize: 13, marginTop: 0 }}>
              No health records yet.{animal.lastVetVisit ? ` Last vet visit ${animal.lastVetVisit}.` : ''}
            </p>
          )}
          <ActionButton
            size="sm"
            icon={<Plus size={14} />}
            onClick={() => openQuickCreate({ action: 'Add Health Record', horseId: animal.id })}
          >
            Add Health Record
          </ActionButton>
        </Card>
      ) : null}

      {tab === 'Documents' ? (
        <>
          <HorseDocuments key={animal.id} horse={animal} />
          {activeDocumentFacts.length ? (
            <Card
              title="Extracted document facts"
              link="Open documents"
              onLink={() => navigate(`/documents?stage=Library&horse=${encodeURIComponent(animal.id)}&from=profile`)}
            >
              {activeDocumentFacts.length ? (
                <div className="xs-mlist">
                  {activeDocumentFacts.slice(0, 10).map((f) => (
                    <div key={f.id} className="xs-mrow">
                      <span className="xs-mrow__main">
                        <span className="xs-mrow__title">{f.label}</span>
                        <span className="xs-mrow__detail">{f.value}</span>
                      </span>
                      <StatusChip
                        tone={f.decision === 'Accepted' ? 'success' : f.decision === 'Rejected' ? 'danger' : 'warning'}
                      >
                        {f.decision ?? 'Review'}
                      </StatusChip>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="xs-muted" style={{ fontSize: 13, marginTop: 0 }}>
                  No documents linked to this horse yet.
                </p>
              )}
            </Card>
          ) : null}
        </>
      ) : null}

      {tab === 'Ownership' ? (
        <Card title="Ownership" link="Open Ownership" onLink={() => navigate('/ownership-chain')}>
          {animal.ownership.length ? (
            <div className="xs-mlist">
              {animal.ownership.map((o) => (
                <div key={o.id} className="xs-mrow">
                  <span className="xs-mrow__main">
                    <span className="xs-mrow__title">{o.name}</span>
                    <span className="xs-mrow__detail">
                      {o.role} · {o.share}%
                    </span>
                  </span>
                  <StatusChip tone="success">{o.share}%</StatusChip>
                </div>
              ))}
            </div>
          ) : (
            <p className="xs-muted" style={{ fontSize: 13, marginTop: 0 }}>
              No ownership stakes recorded.
            </p>
          )}
        </Card>
      ) : null}

      {tab === 'Breeding' ? (
        <Card title="Breeding & Foaling" link="Open Breeding" onLink={() => navigate('/breeding-foaling')}>
          {animal.breedingTimeline.length ? (
            <div className="xs-mlist">
              {animal.breedingTimeline.slice(0, 8).map((e) => (
                <div key={e.id} className="xs-mrow">
                  <span className="xs-mrow__main">
                    <span className="xs-mrow__title">{e.title}</span>
                    <span className="xs-mrow__detail">
                      {e.summary} · {e.date}
                    </span>
                  </span>
                  <StatusChip tone="info">{e.status ?? 'Logged'}</StatusChip>
                </div>
              ))}
            </div>
          ) : (
            <p className="xs-muted" style={{ fontSize: 13, marginTop: 0 }}>
              No active breeding records for this horse.
            </p>
          )}
          <ActionButton
            size="sm"
            icon={<Plus size={14} />}
            onClick={() => openQuickCreate({ action: 'Add Breeding Record', horseId: animal.id })}
          >
            Add Breeding Record
          </ActionButton>
        </Card>
      ) : null}

      {tab === 'Location' ? (
        <Card title="Location" link="Open Pastures" onLink={() => navigate('/pastures')}>
          <dl className="xs-kv">
            <dt>Ranch</dt>
            <dd>{animal.location.ranch || '—'}</dd>
            <dt>Barn</dt>
            <dd>{animal.location.barn || '—'}</dd>
            <dt>Pasture</dt>
            <dd>{animal.location.pasture || '—'}</dd>
            <dt>Stall</dt>
            <dd>{animal.location.stall || '—'}</dd>
          </dl>
          <ActionButton
            size="sm"
            icon={<Move size={14} />}
            onClick={() => openQuickCreate({ action: 'Move Horse', horseId: animal.id })}
          >
            Move Horse
          </ActionButton>
        </Card>
      ) : null}

      {tab === 'Tasks' ? (
        <Card title="Tasks" link="Open Work Queue" onLink={() => navigate('/today')}>
          {animal.alerts.length ? (
            <div className="xs-mlist">
              {animal.alerts.map((a) => (
                <div key={a.id} className="xs-mrow">
                  <span className="xs-mrow__main">
                    <span className="xs-mrow__title">{a.title}</span>
                    <span className="xs-mrow__detail">
                      {a.summary} · {a.module}
                    </span>
                  </span>
                  <StatusChip tone={a.severity === 'high' ? 'danger' : a.severity === 'medium' ? 'warning' : 'info'}>
                    Open
                  </StatusChip>
                </div>
              ))}
            </div>
          ) : (
            <p className="xs-muted" style={{ fontSize: 13, marginTop: 0 }}>
              No open tasks for this horse.
            </p>
          )}
        </Card>
      ) : null}

      {tab === 'Ready to Sell' && saleReadiness ? (
        <>
          <SaleReadinessCard
            horseId={animal.id}
            readiness={saleReadiness}
            onAddPhoto={canUploadMedia ? openPhotoSource : undefined}
            detailed
          />
        </>
      ) : null}

      {tab === 'Buyers' ? (
        <Card title="Buyers" link="Open buyer follow-up" onLink={() => navigate(buyerFollowUpPath())}>
          <dl className="xs-kv">
            <dt>Ask price</dt>
            <dd>{animal.sale?.askPrice ? formatCurrency(animal.sale.askPrice) : '—'}</dd>
            <dt>Inquiries</dt>
            <dd>{animal.sale?.inquiryCount ?? 0}</dd>
            <dt>Watchlist</dt>
            <dd>{animal.sale?.watchlistCount ?? 0}</dd>
            <dt>Buyer confidence</dt>
            <dd>{animal.sale?.buyerConfidence ?? 0}%</dd>
          </dl>
        </Card>
      ) : null}

      {tab === 'Timeline' ? (
        <Card title="Timeline">
          {animal.activity.length ? (
            <div className="xs-tl">
              {animal.activity.slice(0, 12).map((e) => (
                <div key={e.id} className="xs-tl__row">
                  <span className="xs-tl__dot" />
                  <span>
                    <div className="xs-tl__title">{e.title}</div>
                    <div className="xs-tl__time">
                      {e.summary} · {e.date}
                    </div>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="xs-muted" style={{ fontSize: 13, marginTop: 0 }}>
              No activity recorded yet.
            </p>
          )}
        </Card>
      ) : null}
    </>
  );
}
