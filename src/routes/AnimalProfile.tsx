import '@/styles/catalogHorse.css';
import { HorseDocuments, HorseDocumentSummary } from '@/components/HorseDocuments';
import { HorsePhotoGallery, HorsePhotoViewer } from '@/components/HorsePhotoGallery';
import { horseAgeLabel } from '@/lib/horseDocumentActions';
import { useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Archive,
  ArrowLeft,
  Camera,
  ChevronDown,
  Copy,
  FileText,
  Maximize2,
  Move,
  Pencil,
  Plus,
  Upload,
  RotateCw,
} from 'lucide-react';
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
import { defaultHorseMediaResolver, useHorseMediaUrl } from '@/hooks/useHorseMediaUrl';
import { animalPassportId, isHorsePhotoAsset } from '@/lib/animalPassport';
import { type AnimalFinancialStatus, buildRanchFinancials } from '@/lib/profitIntelligence';
import { profitIntelligenceGate } from '@/lib/subscriptionGates';
import { useEffectiveSubscription } from '@/hooks/useOwnerPreview';
import type { ChipTone } from '@/types/saas';
import type { HorseRecord } from '@/types/xbar';
import { canPresentPurchaseFlow } from '@/lib/nativePlatform';
import { buildSaleReadinessScore } from '@/lib/saleReadinessScore';
import { buildBuyerPacketReleaseGate } from '@/lib/buyerPacketReleaseGate';
import { SaleReadinessCard } from '@/components/SaleReadinessCard';
import { HorsePhotoSourceDialog } from '@/components/HorsePhotoSourceDialog';
import { useHorsePhotoSelection } from '@/hooks/useHorsePhotoSelection';
import type { PhotoSelectionTicket } from '@/lib/photoSelection';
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
  'Health',
  'Ownership',
  'Breeding',
  'Location',
  'Tasks',
  'Buyers',
  'Timeline',
] as const;

// Keep the signed URL and image error scoped to this horse and this photo.
function Portrait({
  horse,
  openPhotoSource,
  uploading,
  onRetry,
}: {
  horse: HorseRecord;
  openPhotoSource?: () => void;
  uploading: boolean;
  onRetry: () => void;
}) {
  const media = primaryHorseMedia(horse, (gallery) => gallery.find(isHorsePhotoAsset));
  const [missingPath, setMissingPath] = useState('');
  const photoUrl = useHorseMediaUrl(media.storagePath, media.src, async (path) => {
    const url = await defaultHorseMediaResolver(path).catch(() => null);
    if (!url) setMissingPath(path);
    return url;
  });
  const [failed, setFailed] = useState('');
  const unavailable = photoUrl ? failed === photoUrl : Boolean(media.storagePath && missingPath === media.storagePath);
  const [frame, setFrame] = useState<{ url: string; ratio: number }>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const loaded = Boolean(photoUrl && frame?.url === photoUrl && !unavailable);
  const ratio = loaded && frame ? frame.ratio : 1.5;
  const primary = horse.gallery
    .filter(isHorsePhotoAsset)
    .find((asset) => (media.storagePath ? asset.storagePath === media.storagePath : asset.url === media.src));
  const legacyPhoto =
    primary || !photoUrl
      ? undefined
      : {
          id: 'legacy:' + horse.id,
          url: media.src || '',
          storagePath: media.storagePath || undefined,
          label: horse.name,
        };
  const photo = (
    <>
      {photoUrl && (
        <img
          src={photoUrl}
          alt={horse.name}
          onLoad={({ currentTarget }) => {
            setFrame({ url: photoUrl, ratio: currentTarget.naturalWidth / currentTarget.naturalHeight });
          }}
          onError={() => setFailed(photoUrl)}
          className={unavailable ? 'horse-portrait-error' : 'xs-objhead__avatar-img'}
        />
      )}
      {!loaded ? (
        <span className="horse-empty-photo">
          {!media.src && !media.storagePath ? (
            <img
              className="horse-study"
              src={import.meta.env.BASE_URL + 'brand/horse-study.webp'}
              alt=""
              width={900}
              height={600}
            />
          ) : (
            <HorsesIcon width={44} height={44} />
          )}
          {unavailable
            ? 'Photo unavailable'
            : photoUrl || media.storagePath
              ? 'Loading photo…'
              : openPhotoSource
                ? 'Add horse photo'
                : 'No photo on file'}
        </span>
      ) : null}
      {loaded && (
        <span className="horse-inspect-icon" aria-hidden="true">
          <Maximize2 size={16} />
        </span>
      )}
    </>
  );
  return (
    <div className="horse-portrait" data-portrait={ratio < 1} style={{ '--horse-ratio': ratio } as CSSProperties}>
      {loaded ? (
        <button
          ref={opener}
          type="button"
          className="horse-image-action"
          aria-label="Inspect photos"
          aria-haspopup="dialog"
          onClick={() => setSelectedId(primary?.id ?? legacyPhoto?.id ?? null)}
        >
          {photo}
        </button>
      ) : openPhotoSource ? (
        <button
          type="button"
          className="horse-image-action"
          onClick={openPhotoSource}
          disabled={uploading}
          aria-label={photoUrl || media.storagePath ? 'Replace horse photo' : 'Add horse photo'}
        >
          {photo}
        </button>
      ) : (
        photo
      )}
      {loaded && openPhotoSource && (
        <button
          className="horse-camera"
          type="button"
          disabled={uploading}
          aria-label="Replace horse photo"
          onClick={openPhotoSource}
        >
          <Camera size={16} aria-hidden="true" />
          {uploading ? 'Uploading…' : 'Replace photo'}
        </button>
      )}
      {unavailable && (
        <button type="button" className="cat-btn horse-photo-retry" onClick={onRetry}>
          <RotateCw size={16} />
          Retry photo
        </button>
      )}
      <HorsePhotoViewer
        horse={horse}
        legacyPhoto={legacyPhoto}
        selectedId={selectedId}
        onChange={setSelectedId}
        restoreFocus={() => opener.current?.focus()}
      />
    </div>
  );
}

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
  const [tab, setTab] = useState<string>('Overview');
  const [photoAttempt, setPhotoAttempt] = useState(0);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoSelection = useHorsePhotoSelection(id);
  const photoOpenerRef = useRef<HTMLElement | null>(null);
  const photoUploadPending = useRef(false);
  const animal = useHorseRecord(id);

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
    if (!animal || tab !== 'Tasks') return null;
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
  }, [animal, documents, expenseReceipts, ownershipRecords, tab]);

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
    if (!targetHorseId) return;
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
        title: result.ok ? 'Photo added' : 'Upload failed',
        message: result.message,
        tone: result.ok ? 'success' : 'error',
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
  const canEdit = hasRoleCapability(currentRole, 'editHorse');
  const canUpload = hasRoleCapability(currentRole, 'uploadDocuments');
  const registry = animal.registered
    ? [animal.registry, animal.registrationNumber || animal.aqhaNumber].filter(Boolean).join(' · ') || 'Not recorded'
    : 'Unregistered';
  const location =
    [animal.location.barn, animal.location.pasture].filter(Boolean).join(' · ') || animal.location.ranch || '—';
  // From the listing itself, not the stored readiness score, which is seeded at
  // creation and can sit at 0 on a listed horse with complete records.
  const forSale =
    animal.sale?.listingState !== 'Hold' && (animal.segment === 'Sale Prospect' || hasActiveListing(animal));

  return (
    <article className="cat-page horse-detail">
      <div className="horse-tools">
        <button type="button" onClick={() => navigate('/horses')}>
          <ArrowLeft size={17} aria-hidden="true" /> Horses
        </button>
        {canEdit && (
          <button type="button" onClick={() => openQuickCreate({ action: 'Edit Horse', horseId: animal.id })}>
            <Pencil size={15} aria-hidden="true" /> Edit details
          </button>
        )}
      </div>
      {animal.archive ? (
        <div className="cat-panel horse-archived" role="status">
          <p>This horse is archived from the roster. Its records, reminders, and buyer packets are retained.</p>
          {canEdit && (
            <button type="button" className="cat-btn" onClick={() => handleRestore(animal.id, animal.archive!.id)}>
              Restore horse
            </button>
          )}
        </div>
      ) : null}
      <section className="horse-cover" aria-labelledby="horse-name">
        <Portrait
          key={animal.id + ':' + photoAttempt}
          horse={animal}
          openPhotoSource={canUploadMedia ? openPhotoSource : undefined}
          uploading={uploadingPhoto}
          onRetry={() => setPhotoAttempt((attempt) => attempt + 1)}
        />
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
        <div className="horse-caption">
          <div className="horse-title">
            <div className="cat-eyebrow">
              {animal.status} ·{' '}
              {animal.sale?.listingState === 'Hold' ? 'Listing on hold' : forSale ? 'For sale' : 'Private'}
            </div>
            <h1 className="xs-objhead__name" id="horse-name">
              {animal.name}
            </h1>
            <p className="xs-objhead__meta">
              {animal.breed || 'Horse'} · {animal.sex} · {horseAgeLabel(animal)}
            </p>
          </div>
          <dl className="horse-facts">
            {animal.color ? (
              <div>
                <dt>Color</dt>
                <dd>{animal.color}</dd>
              </div>
            ) : null}
            <div>
              <dt>Registry</dt>
              <dd>{registry}</dd>
            </div>
            <div>
              <dt>Location</dt>
              <dd>{location}</dd>
            </div>
          </dl>
          <div className="horse-controls">
            {canUpload && (
              <button
                type="button"
                className="cat-btn cat-primary"
                onClick={() =>
                  navigate(`/documents?${new URLSearchParams({ horse: animal.id, from: 'profile', upload: '1' })}`)
                }
              >
                <Upload size={17} aria-hidden="true" /> Upload Records
              </button>
            )}
            <button
              type="button"
              className={canUpload ? 'cat-btn' : 'cat-btn cat-primary'}
              onClick={() => navigate(`/sale-packets?${new URLSearchParams({ horse: animal.id })}`)}
            >
              <FileText size={17} aria-hidden="true" /> Buyer Packet
            </button>
          </div>
        </div>
      </section>
      <div className="horse-section-picker" role="group" aria-label="Horse record sections">
        {TABS.slice(0, 3).map((t) => (
          <button type="button" key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
        {TABS.slice(3).map((t) => (
          <button
            type="button"
            className="horse-secondary-section"
            key={t}
            aria-pressed={tab === t}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
        <span className="horse-more-sections">
          <span aria-hidden="true">
            {TABS.slice(3).some((t) => t === tab) ? tab : 'More'} <ChevronDown size={15} />
          </span>
          <select
            aria-label="More horse sections"
            value={TABS.slice(3).some((t) => t === tab) ? tab : ''}
            onChange={(event) => setTab(event.target.value)}
          >
            <option value="" disabled>
              More
            </option>
            {TABS.slice(3).map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </span>
      </div>
      {tab === 'Overview' ? (
        <>
          <div className="horse-overview">
            <HorseDocumentSummary horse={animal} onShowAll={() => setTab('Documents')} />
            <Card title="Identity">
              <dl className="xs-kv">
                {animal.barnName && animal.barnName !== animal.name ? (
                  <>
                    <dt>Barn name</dt>
                    <dd>{animal.barnName}</dd>
                  </>
                ) : null}
                {animal.foaledOn ? (
                  <>
                    <dt>Foaled</dt>
                    <dd>{animal.foaledOn}</dd>
                  </>
                ) : null}
                {animal.markings ? (
                  <>
                    <dt>Markings</dt>
                    <dd>{animal.markings}</dd>
                  </>
                ) : null}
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
                  {animal.ownerEntity && animal.ownerEntity !== animal.owner ? ` · ${animal.ownerEntity}` : ''}
                </dd>
                <dt>Segment</dt>
                <dd>{animal.segment}</dd>
              </dl>
              <button
                type="button"
                className="xs-passport-id"
                onClick={copyPassportId}
                title="Copy this horse’s XBAR ID"
              >
                <span>XBAR ID</span>
                <code>{passportId}</code>
                <Copy size={15} aria-hidden="true" />
              </button>
            </Card>
          </div>
          <HorsePhotoGallery key={animal.id} horse={animal} onAdd={openPhotoSource} uploading={uploadingPhoto} />
          {profitGate ? (
            <Card title="Money">
              <p className="xs-muted">Profit, margin and sale pricing require Ranch Ops.</p>
              {canPresentPurchaseFlow() ? (
                <ActionButton size="sm" onClick={() => requestFeatureUpgrade('profitIntelligence')}>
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
          {hasRoleCapability(currentRole, 'manageMedical') && (
            <ActionButton
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => openQuickCreate({ action: 'Add Health Record', horseId: animal.id })}
            >
              Add Health Record
            </ActionButton>
          )}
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
          {hasRoleCapability(currentRole, 'manageBreeding') && (
            <ActionButton
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => openQuickCreate({ action: 'Add Breeding Record', horseId: animal.id })}
            >
              Add Breeding Record
            </ActionButton>
          )}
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
          {canEdit && (
            <ActionButton
              size="sm"
              icon={<Move size={14} />}
              onClick={() => openQuickCreate({ action: 'Move Horse', horseId: animal.id })}
            >
              Move Horse
            </ActionButton>
          )}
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

      {tab === 'Tasks' && saleReadiness ? (
        <>
          <SaleReadinessCard
            horseId={animal.id}
            readiness={saleReadiness}
            onAddPhoto={canUploadMedia ? openPhotoSource : undefined}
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
      {!animal.archive && canEdit && (
        <footer className="horse-footer">
          <button type="button" className="cat-btn" onClick={() => handleArchive(animal.id)}>
            <Archive size={16} aria-hidden="true" /> Archive from roster
          </button>
        </footer>
      )}
    </article>
  );
}
