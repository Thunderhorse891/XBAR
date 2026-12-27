import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { ActionButton, Card, StatusChip } from '@/components/saas';
import { ConfirmActionDialog } from '@/components/ConfirmActionDialog';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { isHorsePhotoAsset } from '@/lib/animalPassport';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import { useCloudStore } from '@/store/useCloudStore';
import { vaultOwnerId } from '@/lib/vaultOwner';
import { useUiStore } from '@/store/useUiStore';
import type { HorseRecord } from '@/types/xbar';
import type { HorsePhotoAction } from '@/lib/horsePhotoGallery';

export function HorsePhotoGallery({
  horse,
  onAdd,
  uploading,
}: {
  horse: HorseRecord;
  onAdd: () => void;
  uploading: boolean;
}) {
  const canManage = useCurrentRoleCapability('uploadMedia');
  const canReview = useCurrentRoleCapability('manageSales');
  const changePhoto = useXbarStore((s) => s.changeHorsePhoto);
  const reviewPhoto = useXbarStore((s) => s.reviewHorseMedia);
  const pushToast = useUiStore((s) => s.pushToast);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [removal, setRemoval] = useState<{ assetId: string; horse: HorseRecord; owner: string; user?: string } | null>(
    null,
  );
  const opener = useRef<HTMLButtonElement | null>(null);
  const photos = horse.gallery.filter(isHorsePhotoAsset);
  const removed = horse.gallery.filter(
    (asset) =>
      asset.status === 'Archived' &&
      isHorsePhotoAsset({ kind: asset.kind, url: asset.url, storagePath: asset.storagePath }),
  );
  const primary =
    photos.find((asset) => asset.isPrimary === true) ??
    photos.find((asset) => horse.profileImage && asset.url === horse.profileImage) ??
    (!horse.profileImage ? photos[0] : undefined);
  const act = (assetId: string, action: HorsePhotoAction) => {
    const result = changePhoto(horse.id, assetId, action);
    pushToast({
      title: result.ok ? 'Horse photos' : 'Photo change blocked',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
    if (result.ok && action === 'remove') setSelectedId(null);
    setRemoval(null);
  };
  return (
    <Card title="Photo gallery">
      {canManage ? (
        <ActionButton size="sm" disabled={uploading} onClick={onAdd}>
          {uploading ? 'Uploading…' : photos.length ? 'Add photos' : 'Add Photo'}
        </ActionButton>
      ) : null}
      {!photos.length ? (
        <p className="xs-muted">No gallery photos yet.</p>
      ) : (
        <div className="xs-grid-3" style={{ marginTop: 12 }}>
          {photos.map((asset) => (
            <div key={asset.id}>
              <button
                type="button"
                className="horse-gallery-preview"
                style={{ padding: 0, width: '100%' }}
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  setSelectedId(asset.id);
                }}
                aria-label={`View ${asset.label}`}
              >
                <HorseMediaPreview
                  src={asset.url}
                  storagePath={asset.storagePath}
                  name={asset.label}
                  imageClassName="horse-gallery-image"
                  fallbackClassName="w-full h-36"
                  emptyLabel="Open to retry"
                />
              </button>
              <p>{asset.label}</p>
              {primary?.id === asset.id ? <StatusChip tone="info">Primary photo</StatusChip> : null}
              <StatusChip tone={asset.status === 'Approved' ? 'success' : 'warning'}>
                {asset.status === 'Approved' ? 'Approved for buyers' : 'Needs sale review'}
              </StatusChip>
              {canReview ? (
                <ActionButton
                  size="sm"
                  disabled={uploading || Boolean(reviewingId)}
                  onClick={async () => {
                    setReviewingId(asset.id);
                    try {
                      const result = await reviewPhoto(horse.id, asset.id, asset.status !== 'Approved');
                      pushToast({
                        title: result.ok ? 'Photo review updated' : 'Photo review blocked',
                        message: result.message,
                        tone: result.ok ? 'success' : 'error',
                      });
                    } finally {
                      setReviewingId(null);
                    }
                  }}
                >
                  {reviewingId === asset.id
                    ? 'Saving review…'
                    : asset.status === 'Approved'
                      ? 'Withdraw buyer approval'
                      : 'Approve for buyers'}
                </ActionButton>
              ) : null}
              {canManage ? (
                <div className="inline-actions" style={{ marginTop: 8 }}>
                  {primary?.id !== asset.id && (
                    <ActionButton size="sm" disabled={uploading} onClick={() => act(asset.id, 'primary')}>
                      Make primary
                    </ActionButton>
                  )}
                  <ActionButton
                    size="sm"
                    disabled={uploading}
                    onClick={() =>
                      setRemoval({
                        assetId: asset.id,
                        horse,
                        owner: vaultOwnerId(),
                        user: useCloudStore.getState().session?.user.id,
                      })
                    }
                  >
                    Remove photo
                  </ActionButton>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
      {removed.length ? (
        <details style={{ marginTop: 16 }}>
          <summary>Removed photos ({removed.length})</summary>
          <p>Originals are retained. Restore a photo to return it to the gallery.</p>
          {removed.map((asset) => (
            <div key={asset.id} className="xs-mrow">
              <span>{asset.label}</span>
              {canManage ? (
                <ActionButton size="sm" disabled={uploading} onClick={() => act(asset.id, 'restore')}>
                  Restore photo
                </ActionButton>
              ) : null}
            </div>
          ))}
        </details>
      ) : null}
      <HorsePhotoViewer
        horse={horse}
        selectedId={selectedId}
        onChange={setSelectedId}
        restoreFocus={() => opener.current?.focus()}
      />
      <ConfirmActionDialog
        open={Boolean(removal)}
        title="Remove photo from gallery?"
        consequences={[
          'This photo will leave the active gallery. Its original is retained and can be restored from Removed photos.',
        ]}
        confirmLabel="Remove photo"
        onConfirm={() => {
          if (!removal) return;
          if (
            vaultOwnerId() !== removal.owner ||
            useCloudStore.getState().session?.user.id !== removal.user ||
            useXbarStore.getState().horses.find((item) => item.id === horse.id) !== removal.horse
          ) {
            pushToast({
              title: 'Photo changed',
              message: 'The horse or ranch changed. Review the photo again before removing it.',
              tone: 'error',
            });
            setRemoval(null);
            return;
          }
          act(removal.assetId, 'remove');
        }}
        onCancel={() => setRemoval(null)}
      />
    </Card>
  );
}

export function HorsePhotoViewer({
  horse,
  selectedId,
  onChange,
  restoreFocus,
  legacyPhoto,
}: {
  horse: HorseRecord;
  selectedId: string | null;
  onChange: (id: string | null) => void;
  restoreFocus: () => void;
  legacyPhoto?: { id: string; label: string; url: string; storagePath?: string };
}) {
  const [zoom, setZoom] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const frame = useRef<HTMLDivElement>(null);
  const active = horse.gallery.filter(isHorsePhotoAsset);
  const photos = legacyPhoto ? [legacyPhoto, ...active] : active;
  const index = photos.findIndex((asset) => asset.id === selectedId);
  const selected = photos[index];
  const step = (direction: number) => {
    setZoom(false);
    onChange(photos[(index + direction + photos.length) % photos.length].id);
  };
  return (
    <Dialog
      open={Boolean(selected)}
      onOpenChange={(open) => {
        if (!open) {
          setZoom(false);
          onChange(null);
        }
      }}
    >
      <DialogContent
        className="catalog horse-dialog horse-viewer"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
        onKeyDown={(event) => {
          if (zoom || photos.length < 2) return;
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            step(event.key === 'ArrowLeft' ? -1 : 1);
          }
        }}
      >
        <DialogHeader aria-live="polite">
          <DialogTitle>{selected?.label || 'Horse photo'}</DialogTitle>
          <DialogDescription>
            {horse.name} · {index + 1} of {photos.length}
          </DialogDescription>
        </DialogHeader>
        {selected ? (
          <div
            className="horse-inspection"
            key={selected.id}
            ref={frame}
            data-zoom={zoom}
            tabIndex={zoom ? 0 : -1}
            role="region"
            aria-label={zoom ? 'Enlarged photo. Scroll to inspect.' : 'Photo'}
          >
            <HorseMediaPreview
              key={attempt}
              src={selected.url}
              storagePath={selected.storagePath}
              name={selected.label}
              imageClassName="horse-inspection-image"
              fallbackClassName="horse-inspection-error"
              emptyLabel="No preview"
            />
          </div>
        ) : null}
        <div className="horse-inspect-actions">
          {photos.length > 1 && (
            <button className="cat-btn" type="button" aria-label="Previous photo" onClick={() => step(-1)}>
              <ChevronLeft size={19} aria-hidden="true" />
            </button>
          )}
          <button
            className="cat-btn horse-zoom"
            type="button"
            onClick={() => {
              setZoom(!zoom);
              if (!zoom) {
                requestAnimationFrame(() => {
                  const el = frame.current;
                  if (el) {
                    el.scrollTo((el.scrollWidth - el.clientWidth) / 2, (el.scrollHeight - el.clientHeight) / 2);
                    el.focus({ preventScroll: true });
                  }
                });
              }
            }}
          >
            {zoom ? <ZoomOut size={17} aria-hidden="true" /> : <ZoomIn size={17} aria-hidden="true" />}
            {zoom ? 'Fit photo' : 'Zoom in'}
          </button>
          <button
            className="cat-btn horse-retry"
            type="button"
            onClick={() => {
              setZoom(false);
              setAttempt((n) => n + 1);
            }}
          >
            Retry photo
          </button>
          {photos.length > 1 && (
            <button className="cat-btn" type="button" aria-label="Next photo" onClick={() => step(1)}>
              <ChevronRight size={19} aria-hidden="true" />
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
