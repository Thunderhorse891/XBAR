import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FileText, Plus, ChevronRight, ArrowRight } from 'lucide-react';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { hasRoleCapability } from '@/lib/permissions';
import { documentsForReview, documentShareStatus } from '@/features/documents/review';
import '@/styles/catalogPacket.css';
import '@/styles/emblemPacket.css';
import { PacketSelection, PacketHorseDetails } from '@/components/PacketSelection';
import { useCloudStore } from '@/store/useCloudStore';
import { readRecordsOwner } from '@/lib/recordsOwner';
import { vaultOwnerId } from '@/lib/vaultOwner';
import { SalePacketWizard } from '@/components/SalePacketWizard';
import { useXbarStore } from '@/store/useXbarStore';
import { useUiStore } from '@/store/useUiStore';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { PacketPreview } from '@/components/PacketPreview';
import { readStoredFile } from '@/lib/downloadStoredFile';
import { PACKET_STYLESHEET } from '@/lib/localSalePacketGenerator';
import { openStoredFileInTab } from '@/lib/openStoredFile';
import type { SalePacketBuild } from '@/types/xbar';
import { isNavigableFileUrl } from '@/lib/navigableFileUrl';
import { buildSaleReadinessScore } from '@/lib/saleReadinessScore';
import { packetReadinessAction } from '@/lib/salePacketGuidance';
import { buildBuyerPacketReleaseGate } from '@/lib/buyerPacketReleaseGate';

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// A local build saves XBAR's HTML original, while the generated PDF lives only
// for that wizard session. Read the saved copy, never rebuild from today's data.
function staticPacket(html: string) {
  // This template is inert. No scripts, links or network access are needed
  // to read the saved copy. Only the original can run its verifier.
  const template = document.createElement('template');
  template.innerHTML = html;
  const packet = template.content.querySelector('.packet');
  if (!packet?.querySelector('#xbar-credential-payload')) throw Error('Unsupported packet');
  packet
    .querySelectorAll('script, style, .verify, iframe, object, embed, link, meta, base, form')
    .forEach((item) => item.remove());
  packet.querySelectorAll('[href]').forEach((item) => item.removeAttribute('href'));
  packet.querySelectorAll('img').forEach((image) => {
    if (!/^data:image\/(png|jpeg|webp);base64,/i.test(image.getAttribute('src') ?? '')) image.remove();
  });
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>${PACKET_STYLESHEET}
    body{overflow-wrap:anywhere;font-family:system-ui,sans-serif}img{max-width:100%;height:auto}
    .packet{padding:clamp(16px,4vw,34px)}.watermark{font-size:clamp(26px,8vw,60px)}
    th,td,.meta,.footer,.disclosure-note,.seal__note,.seal__facts,.seal__meta{font-size:14px}
    </style>${packet.outerHTML}`;
}

function SavedPacketContents({ packet, isCurrent }: { packet: SalePacketBuild; isCurrent: () => boolean }) {
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((value) => value + 1);
  const [preview, setPreview] = useState<{ html: string } | { pdf: Blob } | { error: string }>();
  useEffect(() => {
    let live = true;
    const current = () => live && isCurrent();
    setPreview(undefined);
    void (async () => {
      const remote = isNavigableFileUrl(packet.downloadUrl);
      const result = await readStoredFile(
        remote ? { fileUrl: packet.downloadUrl } : { localFileKey: packet.localFileKey },
        current,
      );
      if (!current()) return;
      if (!result.ok) {
        setPreview({
          error: remote
            ? 'Could not open the saved PDF. Check your connection or whether the link has expired.'
            : result.message,
        });
      } else if (!remote && result.generated && result.blob.type === 'text/html') {
        const html = await result.blob.text();
        if (current()) setPreview({ html: staticPacket(html) });
      } else if (remote || result.blob.type === 'application/pdf') {
        setPreview({ pdf: result.blob });
      } else {
        setPreview({ error: 'This file cannot be previewed here. Try opening the original.' });
      }
    })().catch(() => {
      if (current()) setPreview({ error: 'Could not read this saved packet. Try opening the original.' });
    });
    return () => {
      live = false;
    };
  }, [attempt, packet, isCurrent]);
  if (!preview)
    return (
      <p className="packet-warning" role="status">
        Opening saved packet…
      </p>
    );
  if ('error' in preview)
    return (
      <div className="packet-warning" role="alert">
        <p>{preview.error}</p>
        <button className="cat-btn" type="button" onClick={retry}>
          Retry preview
        </button>
      </div>
    );
  if ('html' in preview)
    return <iframe title="Saved packet document" sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} />;
  return (
    <PacketPreview onRetry={retry} source={{ blob: preview.pdf, name: packet.fileName ?? 'packet.pdf', notices: [] }} />
  );
}

function packetScope() {
  const cloud = useCloudStore.getState();
  return JSON.stringify([
    cloud.session?.user.id,
    vaultOwnerId(),
    cloud.workspaceRole,
    cloud.autosaveReady,
    cloud.autosaveUnlocked,
    readRecordsOwner(),
    useXbarStore.getState().currentRole,
  ]);
}

export default function SalePacketStudio() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const horses = useXbarStore((s) => s.horses);
  const storedDocuments = useXbarStore((s) => s.documents);
  const documents = useMemo(() => documentsForReview(storedDocuments, horses), [storedDocuments, horses]);
  const salePacketBuilds = useXbarStore((s) => s.salePacketBuilds);
  const expenseReceipts = useXbarStore((s) => s.expenseReceipts);
  const ownershipRecords = useXbarStore((s) => s.ownershipRecords);
  // ?horse= lets Buyer Follow-up (and horse records) open the builder with
  // that horse preselected so the packet flow keeps its buyer context.
  const requestedHorseId = params.get('horse');
  const role = useXbarStore((state) => state.currentRole);
  const canBuild = hasRoleCapability(role, 'manageSales');
  const [selected, setSelected] = useState(requestedHorseId);
  const draftScope = useCloudStore((s) => `${s.session?.user?.id ?? 'local'}:${vaultOwnerId()}`);
  const [handoff, setHandoff] = useState<{ scope: string; horseId: string; ids: string[] } | null>(null);
  // Browser Back also exits the wizard. A subsequent Forward must restore
  // the new draft, never the selection from an earlier visit.
  useEffect(() => {
    setHandoff((pending) =>
      pending && canBuild && pending.scope === draftScope && pending.horseId === requestedHorseId ? pending : null,
    );
  }, [requestedHorseId, draftScope, canBuild]);
  const [query, setQuery] = useState('');
  const history = useRef<HTMLElement>(null);
  const scope = useCloudStore(packetScope);
  const [viewing, setViewing] = useState<{ packet: SalePacketBuild; scope: string; trigger: HTMLButtonElement }>();
  const isCurrent = useCallback(
    () =>
      !!viewing && viewing.scope === packetScope() && useXbarStore.getState().salePacketBuilds.includes(viewing.packet),
    [viewing],
  );
  const packet = viewing && viewing.scope === scope && !requestedHorseId && isCurrent() ? viewing.packet : null;
  useEffect(() => {
    if (!packet) setViewing(undefined);
  }, [packet]);
  const [openingPacketId, setOpeningPacketId] = useState('');
  const pushToast = useUiStore((state) => state.pushToast);

  const openPacket = async (packet: SalePacketBuild) => {
    setOpeningPacketId(packet.id);
    const result = await openStoredFileInTab(packet, isCurrent);
    setOpeningPacketId('');

    if (!result.ok) {
      pushToast({ title: 'Packet unavailable', message: result.message, tone: 'error' });
    }
  };

  const readiness = useMemo(
    () =>
      horses.map((horse) => {
        const readyDocs = documents.filter(
          (d) => d.horseId === horse.id && documentShareStatus(d) === 'Ready to Share',
        );
        // The computed sale readiness score decides the row, the same answer the
        // horse profile gives: its verdict is the release gate the generated
        // packet prints. The stored `readiness.blockers` are set when a horse is
        // created and never cleared, so every horse read as blocked; a separate
        // checklist here disagreed with the gate (it wanted a bill of sale the
        // gate doesn't, and the wizard can draft), so there is none.
        const ownershipRecord = ownershipRecords.find((record) => record.horseId === horse.id);
        const releaseGate = buildBuyerPacketReleaseGate({
          horse,
          documents: documents.filter((document) => document.horseId === horse.id),
          ownershipRecord,
        });
        const score = buildSaleReadinessScore({
          horse,
          documents,
          receipts: expenseReceipts,
          ownershipRecord,
          releaseGate,
        });
        const blockers = score.proofPacketBlocker ? [score.proofPacketBlocker] : [];
        const state: 'Ready' | 'Blocked' = score.proofPacketReady ? 'Ready' : 'Blocked';
        const repairs = [
          ...score.actions.map((action) => ({ reason: action.label, ...packetReadinessAction(action, horse.id) })),
          ...releaseGate.remediations,
        ];
        return { horse, readyDocs, blockers, state, repairs };
      }),
    [horses, documents, expenseReceipts, ownershipRecords],
  );

  const matching = readiness.filter((item) => item.horse.name.toLowerCase().includes(query.trim().toLowerCase()));
  const active = matching.find((item) => item.horse.id === (requestedHorseId || selected)) ?? matching[0];
  const horse = active?.horse;
  const repairs =
    active?.repairs.filter(
      (item, index, all) => !/score/i.test(item.reason) && all.findIndex((other) => other.to === item.to) === index,
    ) ?? [];
  const needsReview = horse
    ? documents.filter((d) => d.horseId === horse.id && documentShareStatus(d) === 'Needs Review').length
    : 0;
  const photo = horse ? primaryHorseMedia(horse) : null;
  const choose = (id: string) => {
    setSelected(id);
    if (requestedHorseId) setParams({}, { replace: true });
  };
  const openWizard = (id: string, ids: string[]) => {
    setHandoff({ scope: draftScope, horseId: id, ids });
    setSelected(id);
    setParams({ horse: id });
  };

  return (
    <div className="cat-page packet-studio">
      <header className="cat-header">
        <div>
          <h1 className="cat-title">Buyer Packet</h1>
          <p>Choose the records a buyer can see.</p>
        </div>
        {salePacketBuilds.length > 0 && (
          <button
            type="button"
            className="cat-btn"
            onClick={() => {
              history.current?.focus({ preventScroll: true });
              history.current?.scrollIntoView({ block: 'start' });
            }}
          >
            <FileText size={17} aria-hidden />
            Saved packets ({salePacketBuilds.length})
          </button>
        )}
      </header>
      {!horses.length ? (
        <section className="cat-panel packet-empty">
          <img
            alt=""
            className="packet-study"
            src={import.meta.env.BASE_URL + 'brand/horse-study.webp'}
            width={900}
            height={600}
          />
          <h2>No horses yet</h2>
          {hasRoleCapability(role, 'createHorse') ? (
            <button className="cat-btn cat-primary" onClick={() => navigate('/horses?new=1')}>
              <Plus size={18} />
              Add Horse
            </button>
          ) : (
            <p>Ask a ranch administrator to add a horse.</p>
          )}
        </section>
      ) : (
        <div className="packet-layout">
          <div className="packet-list">
            <label htmlFor="packet-horse" className="cat-eyebrow">
              Choose a horse
            </label>
            <input
              id="packet-horse"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search horses"
            />
            {matching.length === 0 ? (
              <div className="packet-empty">
                <p>No matching horses.</p>
                <button className="cat-btn" onClick={() => setQuery('')}>
                  Clear search
                </button>
              </div>
            ) : (
              <div className="packet-rows">
                {matching.map((item) => (
                  <button key={item.horse.id} aria-pressed={item === active} onClick={() => choose(item.horse.id)}>
                    <span>
                      <strong>{item.horse.name}</strong>
                      <small>
                        {item.readyDocs.length
                          ? `${item.readyDocs.length} ${item.readyDocs.length === 1 ? 'record' : 'records'} available`
                          : 'No shareable records'}
                      </small>
                    </span>
                    <ChevronRight size={17} />
                  </button>
                ))}
              </div>
            )}
          </div>
          {horse && active && photo && (
            <article className="cat-panel packet-detail">
              <header>
                <HorseMediaPreview
                  {...photo}
                  name={horse.name}
                  imageClassName="packet-image"
                  fallbackClassName="packet-image"
                  emptyLabel=""
                />
                <div>
                  <h2>{horse.name}</h2>
                  <PacketHorseDetails horse={horse} />
                </div>
                <label className="packet-change">
                  Change
                  <select
                    aria-label="Selected horse"
                    className="packet-selector"
                    value={horse.id}
                    onChange={(e) => {
                      setQuery('');
                      choose(e.target.value);
                    }}
                  >
                    {horses.map((horse) => (
                      <option key={horse.id} value={horse.id}>
                        {horse.name}
                      </option>
                    ))}
                  </select>
                </label>
              </header>
              <div className="packet-manifest">
                {canBuild ? (
                  <PacketSelection
                    key={JSON.stringify([draftScope, horse.id])}
                    horse={horse}
                    records={active.readyDocs}
                    scope={draftScope}
                    onBuild={(ids) => openWizard(horse.id, ids)}
                  />
                ) : (
                  <>
                    <div className="packet-label">
                      <h3>{active.readyDocs.length ? 'Available records' : 'No shareable records'}</h3>
                      {active.readyDocs.length > 0 && <span>{active.readyDocs.length}</span>}
                    </div>
                    {active.readyDocs.map((doc) => (
                      <div key={doc.id} className="packet-doc">
                        <FileText size={18} />
                        <span>
                          {doc.title}
                          {doc.type.toLowerCase() !== doc.title.toLowerCase() && <small>{doc.type}</small>}
                        </span>
                      </div>
                    ))}
                    <p>Ask a sales lead or administrator to prepare the packet.</p>
                  </>
                )}
                {needsReview > 0 && (
                  <p className="packet-pending">
                    {needsReview} {needsReview === 1 ? 'record needs' : 'records need'} review before sharing.
                  </p>
                )}
                {!active.readyDocs.length && !needsReview && (
                  <p className="packet-pending">Upload records to include them in this packet.</p>
                )}
                <button
                  className="packet-link"
                  onClick={() =>
                    navigate(
                      '/documents?horse=' +
                        encodeURIComponent(horse.id) +
                        '&stage=' +
                        (needsReview ? 'Review' : 'Upload'),
                    )
                  }
                >
                  Manage records <ArrowRight size={16} />
                </button>
                {active.state === 'Blocked' && repairs.length > 0 && (
                  <details className="packet-repairs" key={horse.id}>
                    <summary>
                      What needs fixing ({repairs.length}) <ChevronRight size={18} aria-hidden />
                    </summary>
                    <ul aria-label={'Packet requirements for ' + horse.name}>
                      {repairs.map((item) => (
                        <li key={item.to}>
                          {item.reason}
                          <button className="packet-link" onClick={() => navigate(item.to)}>
                            {item.label}
                            <ArrowRight size={16} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </article>
          )}
        </div>
      )}
      {salePacketBuilds.length > 0 && (
        <section className="packet-history" ref={history} tabIndex={-1} aria-label="Saved packets">
          <h2>Saved packets</h2>
          {salePacketBuilds.map((packet, index) => (
            <div key={packet.id} className="packet-saved">
              <span id={`packet-row-${index}`}>
                <strong>{horses.find((h) => h.id === packet.horseId)?.name ?? 'Horse removed'}</strong>
                <small>
                  {formatDate(packet.createdAt)}
                  {packet.documentIds.length > 0 &&
                    ` · ${packet.documentIds.length} ${packet.documentIds.length === 1 ? 'record' : 'records'}`}
                  {packet.buyerName ? ' · ' + packet.buyerName : ''}
                </small>
              </span>
              {isNavigableFileUrl(packet.downloadUrl) || packet.localFileKey ? (
                <button
                  className="cat-btn"
                  type="button"
                  aria-describedby={`packet-row-${index}`}
                  onClick={(event) => setViewing({ packet, scope, trigger: event.currentTarget })}
                >
                  View packet
                </button>
              ) : (
                <small>No saved file. Check the device where you created this packet.</small>
              )}
            </div>
          ))}
        </section>
      )}
      {packet && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setViewing(undefined);
          }}
        >
          <DialogContent
            className="catalog packet-modal packet-preview-mode packet-saved-view"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              viewing?.trigger.focus();
            }}
          >
            <div className="packet-top">
              <DialogTitle>Saved packet</DialogTitle>
              <DialogDescription>
                {horses.find((horse) => horse.id === packet.horseId)?.name ?? 'Horse removed'} ·{' '}
                {formatDate(packet.createdAt)}
              </DialogDescription>
            </div>
            <div className="packet-body">
              <SavedPacketContents packet={packet} isCurrent={isCurrent} />
            </div>
            <div className="packet-footer">
              {isNavigableFileUrl(packet.downloadUrl) ? (
                <a
                  className="cat-btn"
                  href={packet.downloadUrl}
                  download={packet.fileName}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open PDF
                </a>
              ) : packet.localFileKey ? (
                <>
                  <p>Open the original for verification, linked photos and attachments.</p>
                  <button
                    className="cat-btn"
                    type="button"
                    onClick={() => void openPacket(packet)}
                    disabled={openingPacketId === packet.id}
                  >
                    {openingPacketId === packet.id ? 'Opening…' : 'Open original'}
                  </button>
                </>
              ) : null}
              <DialogClose asChild>
                <button type="button" className="cat-btn cat-primary">
                  Done
                </button>
              </DialogClose>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {requestedHorseId && canBuild && (
        <SalePacketWizard
          key={requestedHorseId}
          open
          initialHorseId={requestedHorseId}
          initialDocumentIds={
            handoff?.scope === draftScope && handoff.horseId === requestedHorseId && handoff.ids.length
              ? handoff.ids
              : undefined
          }
          onClose={() => {
            setHandoff(null);
            setSelected(requestedHorseId);
            setParams({}, { replace: true });
          }}
        />
      )}
    </div>
  );
}
