import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FileText, Plus, ChevronRight, ArrowRight } from 'lucide-react';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { hasRoleCapability } from '@/lib/permissions';
import { documentsForReview, documentShareStatus } from '@/features/documents/review';
import '@/styles/catalogPacket.css';
import { SalePacketWizard } from '@/components/SalePacketWizard';
import { useXbarStore } from '@/store/useXbarStore';
import { useUiStore } from '@/store/useUiStore';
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
  const [query, setQuery] = useState('');
  const [openingPacketId, setOpeningPacketId] = useState('');
  const pushToast = useUiStore((state) => state.pushToast);

  const openPacket = async (packet: SalePacketBuild) => {
    setOpeningPacketId(packet.id);
    const result = await openStoredFileInTab(packet);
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
  const openWizard = (id: string) => {
    setSelected(id);
    setParams({ horse: id });
  };

  return (
    <div className="cat-page packet-studio">
      <header className="cat-header">
        <div>
          <div className="cat-eyebrow">Private sales</div>
          <h1 className="cat-title">Buyer Packet</h1>
        </div>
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
              <>
                <select
                  aria-label="Selected horse"
                  className="packet-selector"
                  value={horse?.id}
                  onChange={(e) => choose(e.target.value)}
                >
                  {matching.map(({ horse }) => (
                    <option key={horse.id} value={horse.id}>
                      {horse.name}
                    </option>
                  ))}
                </select>
                <div className="packet-rows">
                  {matching.map((item) => (
                    <button key={item.horse.id} aria-pressed={item === active} onClick={() => choose(item.horse.id)}>
                      <span>
                        <strong>{item.horse.name}</strong>
                        <small>
                          {item.readyDocs.length} {item.readyDocs.length === 1 ? 'record' : 'records'} ready to share
                        </small>
                      </span>
                      <ChevronRight size={17} />
                    </button>
                  ))}
                </div>
              </>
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
                  <div className="cat-eyebrow">
                    {horse.foaledOn ? 'Foaled ' + horse.foaledOn.slice(0, 4) : 'Selected horse'}
                  </div>
                  <h2>{horse.name}</h2>
                  <p>{[horse.breed, horse.sex, horse.color].filter(Boolean).join(' · ')}</p>
                </div>
              </header>
              <div className="packet-manifest">
                {canBuild ? (
                  <button className="cat-btn cat-primary packet-start" onClick={() => openWizard(horse.id)}>
                    Build packet <ArrowRight size={18} />
                  </button>
                ) : (
                  <p>Ask a sales lead or administrator to prepare the packet.</p>
                )}

                <div className="packet-label">
                  <h3>
                    Ready to share <span>({active.readyDocs.length})</span>
                  </h3>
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
                </div>
                {needsReview > 0 && (
                  <p className="packet-pending">
                    {needsReview} {needsReview === 1 ? 'record needs' : 'records need'} review before sharing.
                  </p>
                )}
                {active.readyDocs.map((doc) => (
                  <div key={doc.id} className="packet-doc">
                    <FileText size={18} />
                    <span>
                      {doc.title}
                      {doc.type.toLowerCase() !== doc.title.toLowerCase() && <small>{doc.type}</small>}
                    </span>
                  </div>
                ))}
                {!active.readyDocs.length && !needsReview && (
                  <p className="packet-pending">Upload records to include them in this packet.</p>
                )}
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
        <section className="packet-history">
          <h2>Saved packets</h2>
          {salePacketBuilds.map((packet) => (
            <div key={packet.id} className="packet-saved">
              <span>
                <strong>{horses.find((h) => h.id === packet.horseId)?.name ?? 'Horse removed'}</strong>
                <small>
                  {formatDate(packet.createdAt)} · {packet.documentIds.length}{' '}
                  {packet.documentIds.length === 1 ? 'record' : 'records'}
                  {packet.buyerName ? ' · ' + packet.buyerName : ''}
                </small>
              </span>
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
                <button
                  className="cat-btn"
                  type="button"
                  onClick={() => void openPacket(packet)}
                  disabled={openingPacketId === packet.id}
                >
                  {openingPacketId === packet.id ? 'Opening…' : 'Open original'}
                </button>
              ) : (
                <small>File unavailable. Build a new packet.</small>
              )}
            </div>
          ))}
        </section>
      )}
      {requestedHorseId && canBuild && (
        <SalePacketWizard
          key={requestedHorseId}
          open
          initialHorseId={requestedHorseId}
          onClose={() => {
            setSelected(requestedHorseId);
            setParams({}, { replace: true });
          }}
        />
      )}
    </div>
  );
}
