import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronDown, FileText, Plus, ArrowUpRight, LockKeyhole, Search } from 'lucide-react';
import { ActionButton, Card, PageHead, StatusChip } from '@/components/saas';
import { SaleRequirementsPanel } from '@/components/SaleRequirementsPanel';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { useDayKey } from '@/hooks/useDayKey';
import { useCloudStore } from '@/store/useCloudStore';
import { isBuyerSafeDocumentType } from '@/lib/localSalePacketGenerator';
import { ActiveLinks } from '@/components/ReviewedPacket';
import { SalePacketWizard } from '@/components/SalePacketWizard';
import { useXbarStore } from '@/store/useXbarStore';
import { useUiStore } from '@/store/useUiStore';
import { openStoredFileInTab } from '@/lib/openStoredFile';
import type { SalePacketBuild } from '@/types/xbar';
import { isNavigableFileUrl } from '@/lib/navigableFileUrl';
import { buildSaleReadinessScore, PROOF_PACKET_THRESHOLD } from '@/lib/saleReadinessScore';
import './salePackets.css';
import { packetReadinessAction, type PacketRemediation } from '@/lib/salePacketGuidance';
import { buildBuyerPacketReleaseGate } from '@/lib/buyerPacketReleaseGate';

// Keep every distinct reason, with one button per destination and task.
function groupRepairs(items: PacketRemediation[]) {
  const groups = new Map<string, { label: string; to: string; reasons: Set<string> }>();
  for (const { to, label, reason } of items) {
    const key = JSON.stringify([to, label]);
    let entry = groups.get(key);
    if (!entry) {
      entry = { label, to, reasons: new Set() };
      groups.set(key, entry);
    }
    entry.reasons.add(reason);
  }
  return Array.from(groups, ([key, { to, label, reasons }]) => ({ key, to, label, reasons: [...reasons] }));
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function SalePacketStudio() {
  const navigate = useNavigate();
  const day = useDayKey();
  const workspaceId = useCloudStore((s) => s.workspaceId);
  const userId = useCloudStore((s) => s.session?.user.id);
  const [filter, setFilter] = useState<'All' | 'Ready' | 'Blocked'>('All');
  const [query, setQuery] = useState('');
  const [params] = useSearchParams();
  const horses = useXbarStore((s) => s.horses);
  const documents = useXbarStore((s) => s.documents);
  const salePacketBuilds = useXbarStore((s) => s.salePacketBuilds);
  const expenseReceipts = useXbarStore((s) => s.expenseReceipts);
  const ownershipRecords = useXbarStore((s) => s.ownershipRecords);
  // ?horse= lets Buyer Follow-up (and horse records) open the builder with
  // that horse preselected so the packet flow keeps its buyer context.
  const requestedHorseId = params.get('horse');
  const [wizardHorseId, setWizardHorseId] = useState<string | null>(requestedHorseId);
  const [wizardOpen, setWizardOpen] = useState<boolean>(Boolean(requestedHorseId));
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
          (d) => d.horseId === horse.id && d.state === 'Ready' && isBuyerSafeDocumentType(d.type),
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
          now: new Date(day + 'T12:00:00'),
          ownershipRecord,
          releaseGate,
        });
        const requirements = score.requirements;
        const blocker = score.proofPacketBlocker;
        const state: 'Ready' | 'Blocked' = score.proofPacketReady ? 'Ready' : 'Blocked';
        const preparation = score.actions.map((action) => ({
          reason: action.label,
          ...packetReadinessAction(action, horse.id),
        }));
        const repairs = [...preparation, ...releaseGate.remediations];
        const next =
          score.score < PROOF_PACKET_THRESHOLD
            ? preparation[0]
            : releaseGate.remediations.find((item) => item.reason === releaseGate.nextAction);
        return { horse, readyDocs, requirements, blocker, next, state, repairs: groupRepairs(repairs) };
      }),
    [horses, documents, expenseReceipts, ownershipRecords, day],
  );

  const readyCount = readiness.filter((r) => !r.horse.archive && r.state === 'Ready').length;
  const blockedCount = readiness.filter((r) => !r.horse.archive && r.state === 'Blocked').length;

  const search = query.trim().toLowerCase();
  const shown =
    horses.length === 1
      ? readiness
      : readiness.filter(
          ({ horse, state }) =>
            (filter === 'All' || (!horse.archive && filter === state)) &&
            (!search ||
              [horse.name, horse.barnName, horse.registrationNumber, horse.aqhaNumber].some((v) =>
                v?.toLowerCase().includes(search),
              )),
        );
  const openWizard = (horseId?: string) => {
    setWizardHorseId(horseId ?? null);
    setWizardOpen(true);
  };

  if (!horses.length) {
    return (
      <>
        <PageHead title="Sale Packets" />
        <ActiveLinks horses={horses} />
        <Card>
          <div className="xs-empty packet-empty">
            <span className="xs-empty__icon">
              <LockKeyhole size={26} />
            </span>
            <div className="xs-empty__title">Add a horse to get started</div>
            <div className="xs-empty__sub">Choose records, preview the buyer PDF and share a private link.</div>
            <ActionButton variant="primary" onClick={() => navigate('/horses?new=1')}>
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
        title="Sale Packets"
        actions={
          horses.length > 1 &&
          horses.some((horse) => !horse.archive) && (
            <ActionButton variant="primary" icon={<Plus size={15} />} onClick={() => openWizard()}>
              Build packet
            </ActionButton>
          )
        }
      />

      <ActiveLinks horses={horses} />
      <section className="packet-shelf">
        <div className="packet-shelf__heading">
          <h2>Horse readiness</h2>
          {horses.length > 1 && (
            <div className="packet-filters" role="group" aria-label="Filter by packet status">
              {(['All', 'Blocked', 'Ready'] as const).map((name) => (
                <button type="button" key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>
                  {name} <span>{name === 'All' ? horses.length : name === 'Blocked' ? blockedCount : readyCount}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {horses.length > 1 && (
          <label className="packet-search">
            <Search size={18} aria-hidden />
            <input
              type="search"
              aria-label="Find a packet horse"
              placeholder="Horse name or registration"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
        {!shown.length && (
          <div className="packet-none">
            <span>No matching horses.</span>{' '}
            <ActionButton
              onClick={() => {
                setQuery('');
                setFilter('All');
              }}
            >
              Clear filters
            </ActionButton>
          </div>
        )}
        <div className="packet-grid">
          {shown.map(({ horse, requirements, blocker, next, state, readyDocs, repairs }) => (
            <div key={JSON.stringify([workspaceId, userId, horse.id])} className="xs-mrow packet-horse">
              <div className="packet-horse__heading">
                <button
                  type="button"
                  className="packet-identity"
                  onClick={() => navigate('/horses/' + encodeURIComponent(horse.id))}
                  aria-label={'Open ' + horse.name}
                >
                  <span className="packet-portrait" aria-hidden>
                    <HorseMediaPreview
                      {...primaryHorseMedia(horse)}
                      name={horse.name}
                      imageClassName="packet-image"
                      fallbackClassName="packet-initials"
                      emptyLabel=""
                    />
                  </span>
                  <span>
                    <strong>
                      {horse.name} <ArrowUpRight aria-hidden size={14} />
                    </strong>
                    <small>
                      {readyDocs.length} approved document{readyDocs.length === 1 ? '' : 's'}
                    </small>
                  </span>
                </button>
                {horse.archive ? (
                  <StatusChip tone="neutral">Archived</StatusChip>
                ) : (
                  <StatusChip tone={state === 'Ready' ? 'success' : 'warning'}>Proof {state.toLowerCase()}</StatusChip>
                )}
              </div>
              {horse.archive ? (
                <ActionButton onClick={() => navigate('/horses?archived=1')}>View archived horse</ActionButton>
              ) : (
                <>
                  {blocker &&
                    requirements.error &&
                    (next ? (
                      <button className="packet-next" type="button" onClick={() => navigate(next.to)}>
                        <span>
                          <small>Next step</small>
                          <strong>{next.reason}</strong>
                        </span>
                        <ArrowUpRight aria-hidden size={18} />
                      </button>
                    ) : (
                      <p>{blocker}</p>
                    ))}
                  <div className="packet-horse__actions">
                    <SaleRequirementsPanel horseId={horse.id} checks={requirements} compact />
                    <ActionButton
                      variant="primary"
                      icon={<FileText aria-hidden size={17} />}
                      onClick={() => openWizard(horse.id)}
                    >
                      Build packet
                    </ActionButton>
                  </div>
                  {state === 'Blocked' && (
                    <details className="packet-fixes">
                      <summary>
                        What needs fixing <ChevronDown size={18} aria-hidden="true" />
                      </summary>
                      {blocker && <p>{blocker}</p>}
                      <ul aria-label={`Packet requirements for ${horse.name}`}>
                        {repairs.map(({ key, reasons, label, to }) => (
                          <li key={key}>
                            <div>
                              {reasons[0]}
                              {reasons.length > 1 && (
                                <details className="packet-fixes__more">
                                  <summary>
                                    {reasons.length - 1} more {reasons.length === 2 ? 'item' : 'items'}
                                  </summary>
                                  {reasons.slice(1).map((reason) => (
                                    <p key={reason}>{reason}</p>
                                  ))}
                                </details>
                              )}
                            </div>
                            <ActionButton onClick={() => navigate(to)}>{label}</ActionButton>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      </section>

      {salePacketBuilds.length > 0 && (
        <Card title="Private masters">
          <div className="xs-mlist">
            {salePacketBuilds.map((packet) => {
              const horse = horses.find((h) => h.id === packet.horseId);
              return (
                <div key={packet.id} className="xs-mrow packet-master">
                  <span className="xs-mrow__main" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span className="xs-mrow__title">
                      {horse?.name ?? 'Horse record removed'} · {formatDate(packet.createdAt)}
                    </span>
                    <span className="xs-mrow__meta">
                      {packet.documentIds.length} document{packet.documentIds.length === 1 ? '' : 's'}
                      {packet.includesBillOfSale ? ' + Bill of Sale' : ''}
                      {packet.buyerName ? ` · for ${packet.buyerName}` : ''}
                      {` · watermark "${packet.watermark}"`}
                    </span>
                  </span>
                  <StatusChip tone={packet.status === 'shared' ? 'info' : 'success'}>
                    {packet.status === 'shared' ? 'Shared' : 'Generated'}
                  </StatusChip>
                  {/* Scheme-checked: an imported packet's downloadUrl is untrusted, and
                      `download` does not stop a browser running a `javascript:` href. */}
                  {isNavigableFileUrl(packet.downloadUrl) ? (
                    <a className="xs-btn xs-btn--sm" href={packet.downloadUrl} download={packet.fileName}>
                      Download master
                    </a>
                  ) : packet.localFileKey ? (
                    // Generated in the browser and kept in this device's vault.
                    // Its address is created on demand: an object URL saved at
                    // generation time is dead by the next page load, which is
                    // when a seller comes back to this list to send the packet.
                    <button
                      className="xs-btn xs-btn--sm"
                      type="button"
                      onClick={() => void openPacket(packet)}
                      disabled={openingPacketId === packet.id}
                    >
                      {openingPacketId === packet.id ? 'Opening...' : 'Open'}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <SalePacketWizard
        open={wizardOpen}
        initialHorseId={wizardHorseId}
        onClose={() => {
          setWizardOpen(false);
          setWizardHorseId(null);
        }}
      />
    </>
  );
}
