import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { EmptyState } from '@/components/EmptyState';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { KeyValue, MetricCard, Panel, Pill } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { buildPublicShareUrl, openFacebookShareDialog } from '@/lib/facebookSharing';
import { formatCompactCurrency } from '@/lib/format';
import { SUPPORT_CONTACT } from '@/lib/legalDocuments';
import { fetchBuyerHorseMediaUrl, primaryHorseMedia } from '@/lib/horseMedia';
import { apiConfig, isPublicShareLocalPreviewEnabled } from '@/lib/platformConfig';
import { buildPublicBuyerPacketArtifact, downloadPublicBuyerPacketArtifact } from '@/lib/publicBuyerPacket';
import {
  loadPublicBuyerProfile,
  parsePublicBuyerProfilePayload,
  trackPublicBuyerProfileView,
  type PublicBuyerProfilePayload,
} from '@/lib/publicShare';
import { hasBuyerShareAccess } from '@/lib/workspaceAccess';
import { useUiStore } from '@/store/useUiStore';
import { useHorseRecord, useXbarStore } from '@/store/useXbarStore';
import { publicSiteHref } from '@/lib/nativePlatform';

// Buyer follow-up actions: questions, call requests, and offers flow back to
// the seller — through the public API on real shared links, or straight into
// workspace buyer follow-up during internal/local preview.
function BuyerActionPanel({
  sharePath,
  shareToken,
  source,
  onLocalLog,
  onDownloadPacket,
}: {
  sharePath: string;
  shareToken: string;
  source: 'rpc' | 'local';
  onLocalLog: (input: {
    kind: 'question' | 'call-requested' | 'proof-requested' | 'offer' | 'packet-downloaded';
    actor: string;
    note?: string;
    amount?: number;
  }) => void;
  /**
   * Attempts the save and reports whether it happened.
   *
   * Returns a result rather than void because the seller notification below is
   * a claim about the buyer's device: "the packet was downloaded". A void
   * callback cannot contradict that claim, so the panel recorded the event and
   * announced success before the save was even attempted — and on iOS a
   * cancelled share sheet meant no file, while the seller was told otherwise.
   */
  onDownloadPacket: () => Promise<{ ok: boolean; reason?: string }>;
}) {
  const [mode, setMode] = useState<
    null | 'question' | 'call-requested' | 'proof-requested' | 'offer' | 'packet-downloaded'
  >(null);
  const [buyerName, setBuyerName] = useState('');
  const [buyerEmail, setBuyerEmail] = useState('');
  const [message, setMessage] = useState('');
  const [amount, setAmount] = useState('');
  const [statusText, setStatusText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const submit = async () => {
    if (!mode || submitting) return;
    if (!buyerName.trim()) {
      setStatusText('Your name is required so the seller can respond.');
      return;
    }
    const offerAmount = Number(amount);
    if (mode === 'offer' && (!Number.isFinite(offerAmount) || offerAmount <= 0)) {
      setStatusText('Enter your offer amount.');
      return;
    }
    if ((mode === 'question' || mode === 'proof-requested') && !message.trim()) {
      setStatusText(
        mode === 'proof-requested'
          ? 'Describe the document you want to review.'
          : 'Enter your question for the seller.',
      );
      return;
    }
    setSubmitting(true);
    setStatusText('');

    /*
     * The save is attempted BEFORE anything is recorded or sent, and only for
     * this one kind.
     *
     * Every other kind is a message to the seller and is true the moment it is
     * sent. `packet-downloaded` is different: it asserts something happened on
     * the buyer's device. If the file never arrived, logging it tells the
     * seller a buyer has their packet when they do not — which is worse than a
     * failed download, because it is acted on.
     */
    if (mode === 'packet-downloaded') {
      const saved = await onDownloadPacket();
      if (!active.current) return;
      if (!saved.ok) {
        setSubmitting(false);
        setStatusText(saved.reason ?? 'The packet could not be saved, so the seller was not notified.');
        return;
      }
    }

    if (source === 'local') {
      onLocalLog({
        kind: mode,
        actor: buyerName.trim(),
        note:
          [message.trim(), buyerEmail.trim() ? `Contact: ${buyerEmail.trim()}` : ''].filter(Boolean).join(' — ') ||
          undefined,
        amount: mode === 'offer' ? offerAmount : undefined,
      });
      setSubmitting(false);
      setStatusText(
        mode === 'packet-downloaded'
          ? 'Buyer packet downloaded and seller notified.'
          : 'Delivered to the seller. They will respond using your contact details.',
      );
      setMode(null);
      return;
    }

    try {
      const base = apiConfig.baseUrl ? apiConfig.baseUrl.replace(/\/$/, '') : '';
      const response = await fetch(`${base}/api/buyer/inquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sharePath,
          shareToken,
          kind: mode,
          buyerName: buyerName.trim(),
          buyerEmail: buyerEmail.trim(),
          message: message.trim(),
          amount: mode === 'offer' ? offerAmount : undefined,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      setSubmitting(false);
      if (response.ok && payload.ok) {
        setStatusText(payload.message ?? 'Delivered to the seller.');
        setMode(null);
      } else {
        setStatusText(payload.message ?? 'Your message could not be delivered. Try again.');
      }
    } catch {
      setSubmitting(false);
      setStatusText('Your message could not be delivered. Check your connection and try again.');
    }
  };

  return (
    <Panel eyebrow="Interested?" title="Contact the seller">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Buyer actions">
        <Button
          variant={mode === 'packet-downloaded' ? 'default' : 'outline'}
          size="sm"
          type="button"
          onClick={() => setMode('packet-downloaded')}
        >
          Download buyer packet
        </Button>
        <Button
          variant={mode === 'question' ? 'default' : 'outline'}
          size="sm"
          type="button"
          onClick={() => setMode('question')}
        >
          Ask a question
        </Button>
        <Button
          variant={mode === 'call-requested' ? 'default' : 'outline'}
          size="sm"
          type="button"
          onClick={() => setMode('call-requested')}
        >
          Request a call
        </Button>
        <Button
          variant={mode === 'proof-requested' ? 'default' : 'outline'}
          size="sm"
          type="button"
          onClick={() => setMode('proof-requested')}
        >
          Request document
        </Button>
        <Button
          variant={mode === 'offer' ? 'default' : 'outline'}
          size="sm"
          type="button"
          onClick={() => setMode('offer')}
        >
          Submit an offer
        </Button>
      </div>
      {mode && (
        <FieldGroup className="mt-3 grid gap-3 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="buyer-name">Your name</FieldLabel>
            <Input
              id="buyer-name"
              value={buyerName}
              onChange={(event) => setBuyerName(event.target.value)}
              placeholder="John Smith"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="buyer-contact">Email or phone</FieldLabel>
            <Input
              id="buyer-contact"
              value={buyerEmail}
              onChange={(event) => setBuyerEmail(event.target.value)}
              placeholder="Your email address"
            />
          </Field>
          {mode === 'offer' && (
            <Field>
              <FieldLabel htmlFor="buyer-offer">Offer amount (USD)</FieldLabel>
              <Input
                id="buyer-offer"
                type="number"
                min="1"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="15000"
              />
            </Field>
          )}
          <Field className="md:col-span-2">
            <FieldLabel htmlFor="buyer-message">
              {mode === 'question'
                ? 'Your question'
                : mode === 'proof-requested'
                  ? 'Document requested'
                  : mode === 'offer'
                    ? 'Terms or notes (optional)'
                    : mode === 'packet-downloaded'
                      ? 'Note for seller (optional)'
                      : 'Best time to call'}
            </FieldLabel>
            <Input
              id="buyer-message"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={
                mode === 'question'
                  ? 'Is she up to date on vaccinations?'
                  : mode === 'proof-requested'
                    ? 'Current Coggins and registration certificate'
                    : mode === 'packet-downloaded'
                      ? 'I am reviewing this with my trainer.'
                      : 'Weekday afternoons'
              }
            />
          </Field>
          <div className="flex flex-wrap gap-2 md:col-span-2">
            <Button type="button" disabled={submitting} onClick={() => void submit()}>
              {submitting
                ? 'Sending...'
                : mode === 'packet-downloaded'
                  ? 'Download packet'
                  : mode === 'offer'
                    ? 'Send offer to seller'
                    : 'Send to seller'}
            </Button>
            <Button variant="ghost" type="button" onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </FieldGroup>
      )}
      {statusText && (
        <p className="panel__description" role="status" style={{ marginTop: 10 }}>
          {statusText}
        </p>
      )}
    </Panel>
  );
}

/**
 * One photo tile on the buyer page. Horse media resolves through the signed-URL
 * path: anonymous buyers hold no storage grant, so their resolver goes through
 * the token-gated `/api/buyer/media` endpoint, while the internal local preview
 * uses the workspace-member default.
 */
function BuyerMediaTile({
  asset,
  signedUrlResolver,
}: {
  asset: { id: string; url: string; label: string; kind: string; status: string; storagePath?: string };
  signedUrlResolver?: (storagePath: string) => Promise<string | null>;
}) {
  return (
    <div key={asset.id} className="media-tile">
      <div className="media-tile__image-shell">
        <HorseMediaPreview
          src={asset.url}
          storagePath={asset.storagePath ?? null}
          signedUrlResolver={signedUrlResolver}
          name={asset.label}
          imageClassName="media-tile__image"
          fallbackClassName="media-tile__image-fallback"
          emptyLabel="No photo"
        />
      </div>
      <div className="media-tile__label">{asset.label}</div>
      <div className="media-tile__meta">
        <span>{asset.kind}</span>
        <Pill tone="blue">{asset.status}</Pill>
      </div>
    </div>
  );
}

// Never publish credentials from signed or query-bearing image URLs in social cards.
function socialPhoto(src: string | null | undefined) {
  if (!src) return '';
  try {
    const url = new URL(src, document.baseURI);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash ? url.href : '';
  } catch {
    return '';
  }
}

export default function BuyerProfile() {
  // Remount before rendering a different link, including a token-only change.
  // This discards the old profile, draft inquiry and download callback together.
  const { pathname, search } = useLocation();
  return <BuyerProfileForLink key={pathname + search} />;
}

function BuyerProfileForLink() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const localHorse = useHorseRecord(id);
  const pushToast = useUiStore((state) => state.pushToast);
  const localSharedListing = useXbarStore((state) =>
    state.sharedListings.find((listing) => listing.horseId === id && listing.state !== 'Archived'),
  );
  const logBuyerRoomEvent = useXbarStore((state) => state.logBuyerRoomEvent);
  const shareToken = searchParams.get('t')?.trim() ?? '';
  const localPreviewAllowed = isPublicShareLocalPreviewEnabled() && searchParams.get('preview') === 'local';
  const localAccessAllowed = hasBuyerShareAccess(localSharedListing, shareToken);
  const localPayload = useMemo(
    () =>
      localPreviewAllowed && localHorse && localAccessAllowed
        ? parsePublicBuyerProfilePayload({ horse: localHorse, sharedListing: localSharedListing })
        : null,
    [localAccessAllowed, localHorse, localPreviewAllowed, localSharedListing],
  );

  const [remoteState, setRemoteState] = useState<
    { status: 'loading' } | { status: 'loaded'; payload: PublicBuyerProfilePayload } | { status: 'error' }
  >({ status: 'loading' });
  const sharePath = id ? `/profiles/${id}` : '';

  useEffect(() => {
    if (!sharePath) return;
    let disposed = false;
    void loadPublicBuyerProfile({ sharePath, shareToken }).then(
      (result) => {
        if (disposed) return;
        if (result.ok) {
          setRemoteState({ status: 'loaded', payload: result.payload });
          void trackPublicBuyerProfileView({ sharePath, shareToken });
        } else {
          setRemoteState({ status: 'error' });
        }
      },
      () => {
        if (!disposed) setRemoteState({ status: 'error' });
      },
    );
    return () => {
      disposed = true;
    };
  }, [sharePath, shareToken]);

  // Do not retain a local snapshot after access is withdrawn.
  const resolvedPayload = remoteState.status === 'loaded' ? remoteState.payload : localPayload;
  const source = remoteState.status === 'loaded' ? 'rpc' : 'local';
  const horse = resolvedPayload?.horse;
  const sharedListing = resolvedPayload?.sharedListing;
  const publicListing =
    source === 'rpc' && sharedListing?.state === 'Live' && sharedListing.accessMode === 'Public Link';

  const primaryMedia = useMemo(() => (horse ? primaryHorseMedia(horse) : null), [horse]);

  // Anonymous buyers cannot mint signed URLs themselves, so their media
  // resolves through the token-gated server endpoint. The internal local
  // preview is a signed-in member and keeps the default member resolver.
  const buyerMediaResolver = useCallback(
    (storagePath: string) => fetchBuyerHorseMediaUrl({ sharePath, shareToken, storagePath }),
    [sharePath, shareToken],
  );
  const mediaResolver = source === 'rpc' ? buyerMediaResolver : undefined;

  // Inject OG meta tags so social previews and link unfurls show horse info.
  useEffect(() => {
    if (!horse || !publicListing) return;
    const title = `${horse.name} — XBAR Horse Profile`;
    const description = [horse.breed, horse.sex, horse.age > 0 ? `${horse.age} yrs` : null, horse.color]
      .filter(Boolean)
      .join(' · ');
    const image = socialPhoto(primaryMedia?.src);

    const previousTitle = document.title;
    const restore: Array<() => void> = [];
    const setMeta = (key: string, content: string, attribute: 'property' | 'name' = 'property') => {
      const existing = document.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
      const previous = existing?.content ?? '';
      const tag = existing ?? document.createElement('meta');
      if (!existing) {
        tag.setAttribute(attribute, key);
        document.head.appendChild(tag);
      }
      tag.content = content;
      restore.push(() => {
        if (existing) existing.content = previous;
        else tag.remove();
      });
    };
    const setNameMeta = (key: string, content: string) => setMeta(key, content, 'name');

    document.title = title;
    setMeta('og:title', title);
    setMeta('og:description', description);
    setMeta('og:type', 'website');
    if (image) setMeta('og:image', image);
    setNameMeta('description', description);
    setNameMeta('twitter:card', 'summary_large_image');
    setNameMeta('twitter:title', title);
    setNameMeta('twitter:description', description);
    if (image) setNameMeta('twitter:image', image);

    return () => {
      document.title = previousTitle;
      restore.forEach((reset) => reset());
    };
  }, [horse, primaryMedia?.src, publicListing]);

  if (!horse) {
    const title =
      remoteState.status === 'loading'
        ? 'Loading sale profile'
        : localPreviewAllowed && localHorse && localSharedListing
          ? 'Share link locked'
          : 'Sale profile unavailable';
    const description =
      remoteState.status === 'loading'
        ? 'Checking this link.'
        : localPreviewAllowed && localHorse && localSharedListing && !localAccessAllowed
          ? 'Ask the seller for a valid link.'
          : 'Check the link or request a new one from the seller.';

    return (
      <main className="buyer-shell">
        <div className="buyer-shell__inner">
          <Panel title={title} description={description}>
            {localPreviewAllowed && localHorse ? (
              <Link className="button button--ghost" to="/horses">
                Back to horses
              </Link>
            ) : null}
          </Panel>
        </div>
      </main>
    );
  }

  const publicPath = publicListing ? `/profiles/${encodeURIComponent(horse.id)}` : null;
  const salePhotoAssets = horse.gallery
    .filter(
      (asset) =>
        asset.status === 'Approved' &&
        (asset.kind === 'Hero' || asset.kind === 'Conformation' || asset.kind === 'Sale Still'),
    )
    .slice(0, 4);
  /*
   * Returns the outcome instead of toasting it.
   *
   * The caller has to know: it records a "packet downloaded" event against the
   * seller's listing, and that event is only true if the file reached the
   * buyer. A toast here would tell the buyer it failed while the seller was
   * still told it succeeded — two messages disagreeing about one fact. The
   * panel now reports the outcome in the status line the buyer is already
   * reading, and withholds the event.
   */
  const downloadBuyerPacket = () =>
    downloadPublicBuyerPacketArtifact(
      buildPublicBuyerPacketArtifact({
        horse,
        sharedListing,
      }),
    );

  return (
    <main className="buyer-shell">
      <div className="buyer-shell__inner">
        {localPreviewAllowed && localHorse ? (
          <Link className="inline-link" to={`/horses/${horse.id}`}>
            Back to horse workspace
          </Link>
        ) : null}

        <section className="buyer-hero">
          <div className="buyer-hero__media">
            <HorseMediaPreview
              src={primaryMedia?.src}
              storagePath={primaryMedia?.storagePath}
              signedUrlResolver={mediaResolver}
              name={horse.name}
              imageClassName="buyer-hero__image"
              fallbackClassName="buyer-hero__image-fallback"
              emptyLabel="No media"
            />
          </div>
          <div className="buyer-hero__copy">
            <div className="eyebrow">Sale profile</div>
            <h1 className="page-title">{horse.name}</h1>
            <div className="status-inline">
              <Pill tone="blue">{horse.sale.listingState}</Pill>
              <Pill tone={sharedListing?.accessMode === 'Public Link' ? 'emerald' : 'slate'}>
                {sharedListing?.accessMode ?? 'Private Token'}
              </Pill>
            </div>
            {publicPath && (
              <div className="inline-actions">
                <a
                  className="button button--ghost button--compact"
                  href={buildPublicShareUrl(publicPath)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open public view
                </a>
                <button
                  className="button button--primary button--compact"
                  type="button"
                  onClick={() => {
                    const result = openFacebookShareDialog(publicPath);
                    pushToast({
                      title: result.ok ? 'Facebook ready' : 'Facebook unavailable',
                      message: result.message,
                      tone: result.ok ? 'success' : 'error',
                    });
                  }}
                >
                  Post to Facebook
                </button>
              </div>
            )}

            {/* Seller contact: the public listing payload carries no seller
                contact fields (the share RPC and its sanitizer expose only
                listing metadata), so there is no direct-contact block to
                render. The inquiry panel below is the contact path. */}
          </div>
        </section>

        <div className="metric-grid">
          <MetricCard
            label="Asking price"
            value={horse.sale.askPrice ? formatCompactCurrency(horse.sale.askPrice) : 'Contact seller'}
            detail="Contact seller for payment terms"
            tone="slate"
          />
        </div>

        <p>This profile does not include documents. Request them from the seller.</p>
        <BuyerActionPanel
          key={source}
          sharePath={sharePath}
          shareToken={shareToken}
          source={source}
          onDownloadPacket={downloadBuyerPacket}
          onLocalLog={(input) => {
            if (id) {
              logBuyerRoomEvent({
                horseId: id,
                kind: input.kind,
                actor: input.actor,
                note: input.note,
                amount: input.amount,
              });
              pushToast({
                title: 'Buyer activity logged',
                message: 'This buyer action is now in Buyer follow-up.',
                tone: 'success',
              });
            }
          }}
        />

        <div className="detail-grid">
          <Panel eyebrow="Horse profile" title="Profile">
            <div className="key-grid key-grid--wide">
              {horse.registry || horse.registrationNumber ? (
                <KeyValue
                  label="Registry"
                  value={`${horse.registry}${horse.registrationNumber ? ` · ${horse.registrationNumber}` : ''}`}
                />
              ) : null}
              <KeyValue label="Breed / sex" value={[horse.breed, horse.sex].filter(Boolean).join(' · ') || '—'} />
              {horse.age > 0 ? <KeyValue label="Age" value={`${horse.age}`} /> : null}
              {horse.color ? <KeyValue label="Color" value={horse.color} /> : null}
              {horse.bloodline.sire || horse.bloodline.dam ? (
                <KeyValue label="Bloodline" value={`${horse.bloodline.sire || '—'} / ${horse.bloodline.dam || '—'}`} />
              ) : null}
              {horse.bloodline.family ? <KeyValue label="Family" value={horse.bloodline.family} /> : null}
            </div>
          </Panel>
          <Panel eyebrow="Sale photos" title="Photo set">
            {salePhotoAssets.length ? (
              <div className="media-strip">
                {salePhotoAssets.map((asset) => (
                  <BuyerMediaTile key={asset.id} asset={asset} signedUrlResolver={mediaResolver} />
                ))}
              </div>
            ) : (
              <EmptyState compact title="No sale photos" description="Ask the seller for photos." />
            )}
          </Panel>
        </div>
        <footer
          style={{
            textAlign: 'center',
            padding: '24px 0 8px',
            color: 'rgba(100,130,160,0.45)',
            fontSize: '11px',
            letterSpacing: '0.06em',
          }}
        >
          <p>
            © {new Date().getFullYear()} XBAR LLC™ · Information provided by seller. Buyer is responsible for
            independent verification of registration and health status.
          </p>
          <p style={{ marginTop: '6px' }}>
            <a href={publicSiteHref('/terms')} style={{ color: 'rgba(100,140,180,0.45)', textDecoration: 'none' }}>
              Terms
            </a>{' '}
            ·{' '}
            <a href={publicSiteHref('/privacy')} style={{ color: 'rgba(100,140,180,0.45)', textDecoration: 'none' }}>
              Privacy
            </a>{' '}
            ·{' '}
            <a
              href={`mailto:${SUPPORT_CONTACT.email}`}
              style={{ color: 'rgba(100,140,180,0.45)', textDecoration: 'none' }}
            >
              Support
            </a>
          </p>
        </footer>
      </div>
    </main>
  );
}
