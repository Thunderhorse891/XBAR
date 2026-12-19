import { HORSE_SEGMENTS } from '@/lib/recordOptions';
import { ChevronDown, ChevronRight, Plus, Search, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ContextMenu } from '@/components/ContextMenu';
import { ActionMenuButton } from '@/components/InteractionSystem';
import { EmptyState } from '@/components/EmptyState';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { Pill, ProgressBar, SurfaceTabs } from '@/components/app-ui';
import { DotsIcon } from '@/components/icons';
import { buildPublicShareUrl } from '@/lib/facebookSharing';
import { formatCompactCurrency, formatPercent } from '@/lib/format';
import { useUiStore } from '@/store/useUiStore';
import { buildHorsePacketCompleteness, scoreTone } from '@/lib/xbarPhaseTwo';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import type { HorseSegment, HorseSex, HorseStatus } from '@/types/xbar';
import { canSubmitHorseCreate, horseCreateFieldErrors } from '@/lib/horseCreateGate';
import { proposeHorseNameRepairs } from '@/lib/horseNameRepair';
import { buildSaleReadinessScore } from '@/lib/saleReadinessScore';
import { buildBuyerPacketReleaseGate } from '@/lib/buyerPacketReleaseGate';
import { buildHorseDocumentActions, horseAgeLabel } from '@/lib/horseDocumentActions';
import { useHorseArchiveActions } from '@/hooks/useHorseArchiveActions';
import './horsesCommand.css';
import './horseActionFlows.css';
import './horseRoster.css';

function createHorseFormDefaults(params: {
  defaultOwnerName: string;
  defaultOwnerEntity: string;
  defaultBarn: string;
  defaultPasture: string;
}) {
  return {
    name: '',
    barnName: '',
    segment: 'Sale Prospect' as HorseSegment,
    status: 'Sale Prep' as HorseStatus,
    sex: 'Mare' as HorseSex,
    owner: params.defaultOwnerName,
    ownerEntity: params.defaultOwnerEntity,
    aqhaNumber: '',
    registrationNumber: '',
    barn: params.defaultBarn,
    pasture: params.defaultPasture,
  };
}

const views = ['List', 'Cards', 'Table'] as const;
const compactRoster = '(max-width: 1023px), (max-width: 1366px) and (pointer: coarse)';

// Compare Latin names accent-insensitively without changing records or removing
// vowel marks from other scripts. Registration and identity rules stay separate.
function rosterSearchKey(value: string) {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1');
}

type SegmentFilter = 'All' | HorseSegment;

const statusTone: Record<HorseStatus, 'blue' | 'slate' | 'amber' | 'rose' | 'emerald'> = {
  'In Training': 'blue',
  'Broodmare Program': 'emerald',
  'Sale Prep': 'amber',
  'Medical Review': 'rose',
  Pasture: 'slate',
  Retired: 'slate',
};

const segments: SegmentFilter[] = ['All', ...HORSE_SEGMENTS];
const horseSegments = HORSE_SEGMENTS;
const horseStatuses: HorseStatus[] = [
  'In Training',
  'Broodmare Program',
  'Sale Prep',
  'Medical Review',
  'Pasture',
  'Retired',
];
const horseSexes: HorseSex[] = ['Mare', 'Stud', 'Gelding', 'Filly', 'Colt'];

export default function Horses() {
  const navigate = useNavigate();
  const horses = useXbarStore((state) => state.horses);
  const documents = useXbarStore((state) => state.documents);
  const ownershipRecords = useXbarStore((state) => state.ownershipRecords);
  const expenseReceipts = useXbarStore((state) => state.expenseReceipts);
  const sharedListings = useXbarStore((state) => state.sharedListings);
  const toggleSharedListing = useXbarStore((state) => state.toggleSharedListing);
  const recordSharedChannel = useXbarStore((state) => state.recordSharedChannel);
  const addHorse = useXbarStore((state) => state.addHorse);
  const { handleArchive, handleRestore } = useHorseArchiveActions();
  const workspaceProfile = useXbarStore((state) => state.workspaceProfile);
  const pushToast = useUiStore((state) => state.pushToast);
  const openRightDrawer = useUiStore((state) => state.openRightDrawer);
  const canCreateHorse = useCurrentRoleCapability('createHorse');
  const canManageSharedAccess = useCurrentRoleCapability('manageSharedAccess');
  const canEditHorse = useCurrentRoleCapability('editHorse');
  const applyHorseNameRepairs = useXbarStore((state) => state.applyHorseNameRepairs);
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInput = useRef<HTMLInputElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [compact, setCompact] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(compactRoster).matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const media = window.matchMedia(compactRoster);
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const viewMode = views.find((mode) => mode === searchParams.get('view')) ?? (compact ? 'List' : 'Cards');
  const requestedSegment = searchParams.get('segment');
  const segmentFilter: SegmentFilter = segments.find((segment) => segment === requestedSegment) ?? 'All';
  const search = searchParams.get('search') ?? '';
  const documentsOnly = searchParams.get('documents') === 'missing';
  const query = rosterSearchKey(search.trim());
  const hasFilters = Boolean(query || segmentFilter !== 'All' || documentsOnly);

  useEffect(() => {
    // Reveal a restored segment within its strip, without scrolling the page.
    if (!compact) return;
    const strip = controls.current?.querySelector<HTMLElement>('.surface-tabs--wrap');
    const selected = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!strip || !selected) return;
    const bounds = strip.getBoundingClientRect();
    const tab = selected.getBoundingClientRect();
    if (tab.left < bounds.left || tab.right > bounds.right) {
      strip.scrollLeft += tab.left - bounds.left - (bounds.width - tab.width) / 2;
    }
  }, [compact, segmentFilter, horses.length]);

  const clearFilters = () => {
    const next = new URLSearchParams(searchParams);
    for (const key of ['search', 'segment', 'documents']) next.delete(key);
    setSearchParams(next, { replace: true, preventScrollReset: true });
    searchInput.current?.focus();
  };
  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    // Archived is a separate destination. Back should return to the prior roster.
    setSearchParams(next, { replace: key !== 'archived', preventScrollReset: true });
  };
  const [formErrors, setFormErrors] = useState<
    Partial<Record<'name' | 'barnName' | 'owner' | 'ownerEntity' | 'barn' | 'pasture', string>>
  >({});
  const [menuState, setMenuState] = useState<{ horseId: string; x: number; y: number } | null>(null);
  const [repairsDismissed, setRepairsDismissed] = useState(false);
  const [selectedRepairs, setSelectedRepairs] = useState<Set<string>>(new Set());
  const [togglingListingId, setTogglingListingId] = useState<string | null>(null);
  const [form, setForm] = useState(() =>
    createHorseFormDefaults({
      defaultOwnerName: workspaceProfile.defaultOwnerName,
      defaultOwnerEntity: workspaceProfile.defaultOwnerEntity,
      defaultBarn: workspaceProfile.defaultBarn,
      defaultPasture: workspaceProfile.defaultPasture,
    }),
  );

  const createOpen = searchParams.get('new') === '1';
  const showingArchived = searchParams.get('archived') === '1';
  const archivedCount = horses.filter((horse) => Boolean(horse.archive)).length;
  const activeSharedHorseIds = new Set(
    sharedListings.filter((listing) => listing.state !== 'Archived').map((listing) => listing.horseId),
  );

  const setNewHorseParam = (open: boolean) => {
    const nextParams = new URLSearchParams(searchParams);
    if (open) nextParams.set('new', '1');
    else nextParams.delete('new');
    setSearchParams(nextParams);
  };

  // The same computed score the horse profile shows, so the list and the
  // record can never disagree.
  const saleReadinessById = useMemo(
    () =>
      new Map(
        horses.map((horse) => {
          const ownershipRecord = ownershipRecords.find((record) => record.horseId === horse.id);
          const releaseGate = buildBuyerPacketReleaseGate({
            horse,
            documents: documents.filter((document) => document.horseId === horse.id),
            ownershipRecord,
          });
          return [
            horse.id,
            buildSaleReadinessScore({ horse, documents, receipts: expenseReceipts, ownershipRecord, releaseGate })
              .score,
          ] as const;
        }),
      ),
    [horses, documents, expenseReceipts, ownershipRecords],
  );
  const documentActionsById = useMemo(
    () =>
      new Map(
        horses.map((horse) => [
          horse.id,
          buildHorseDocumentActions(
            horse,
            documents,
            ownershipRecords.find((record) => record.horseId === horse.id),
          ),
        ]),
      ),
    [horses, documents, ownershipRecords],
  );
  const roster = horses.filter((horse) => Boolean(horse.archive) === showingArchived);
  const horsesWithDocumentGaps = roster.filter((horse) => documentActionsById.get(horse.id)?.length);

  const filtered = roster.filter((horse) => {
    const matchesSearch =
      !query ||
      rosterSearchKey(
        [
          horse.name,
          horse.barnName,
          horse.owner,
          horse.ownerEntity,
          horse.aqhaNumber,
          horse.registrationNumber,
          horse.location.barn,
          horse.location.pasture,
        ].join(' '),
      ).includes(query);
    const matchesSegment = segmentFilter === 'All' || horse.segment === segmentFilter;
    return matchesSearch && matchesSegment && (!documentsOnly || Boolean(documentActionsById.get(horse.id)?.length));
  });

  const packets = useMemo(
    () =>
      new Map(
        horses.map((horse) => [
          horse.id,
          buildHorsePacketCompleteness(
            horse,
            documents.filter((document) => document.horseId === horse.id),
            ownershipRecords.find((record) => record.horseId === horse.id),
          ),
        ]),
      ),
    [horses, documents, ownershipRecords],
  );
  const readyToListCount = horses.filter((horse) => horse.readiness.packetStatus === 'Ready').length;
  // A sale-track horse is blocked when it is on medical review or its sale
  // packet still has unmet document slots.
  const blockedFromSaleCount = horses.filter(
    (horse) =>
      (horse.segment === 'Sale Prospect' || horse.status === 'Sale Prep') &&
      (horse.status === 'Medical Review' || packets.get(horse.id)?.saleSlots.some((slot) => slot.status !== 'ready')),
  ).length;
  const missingDocumentCount = [...documentActionsById.values()].reduce((sum, actions) => sum + actions.length, 0);
  const buyerPacketsLiveCount = activeSharedHorseIds.size;

  const handleSavedHorseToggle = async (horseId: string) => {
    setTogglingListingId(horseId);
    const horse = horses.find((item) => item.id === horseId);
    const wasSaved = sharedListings.some((listing) => listing.horseId === horseId && listing.state !== 'Archived');
    try {
      const result = await toggleSharedListing(horseId);
      pushToast({
        title: result.ok ? (wasSaved ? 'Buyer packet removed' : 'Buyer packet staged') : 'Buyer packet blocked',
        message:
          horse && result.ok
            ? `${horse.name} ${wasSaved ? 'was removed from' : 'is now staged in'} buyer packet access.`
            : result.message,
        tone: result.ok ? 'success' : 'error',
      });
    } finally {
      setTogglingListingId(null);
    }
  };

  /*
   * Recomputed from the live roster, so applying a rename removes that row from
   * the list on the next render and the panel disappears once nothing is left.
   */
  const nameRepairs = useMemo(() => proposeHorseNameRepairs({ horses, documents }), [horses, documents]);

  // Everything offered is pre-selected -- the common case is "yes, all of
  // them" -- but the selection follows the proposals as they are applied.
  useEffect(() => {
    setSelectedRepairs(new Set(nameRepairs.map((repair) => repair.horseId)));
  }, [nameRepairs]);

  const toggleRepair = (horseId: string) => {
    setSelectedRepairs((current) => {
      const next = new Set(current);
      if (next.has(horseId)) next.delete(horseId);
      else next.add(horseId);
      return next;
    });
  };

  const handleApplyRepairs = () => {
    const result = applyHorseNameRepairs([...selectedRepairs]);
    pushToast({
      title: result.ok ? 'Names recovered' : 'Nothing was renamed',
      message: result.message,
      tone: result.ok ? 'success' : 'warning',
    });
  };

  const openHorseMenu = (horseId: string, x: number, y: number) => setMenuState({ horseId, x, y });

  const openHorseDetails = (horse: (typeof horses)[number]) => {
    const actions = documentActionsById.get(horse.id) ?? [];
    openRightDrawer({
      id: `horse-${horse.id}`,
      eyebrow: 'Horse Record',
      title: horse.name,
      description: `${horse.segment} in ${horse.location.barn}. Open the horse record for identity, care, ownership, documents, buyer movement, and operating history.`,
      facts: [
        { label: 'Sex / age', value: `${horse.sex} · ${horseAgeLabel(horse)}` },
        { label: 'Status', value: horse.status },
        { label: 'Legal owner', value: horse.owner },
        { label: 'Location', value: `${horse.location.barn} | ${horse.location.pasture}` },
        { label: 'Registration', value: horse.aqhaNumber || horse.registrationNumber || 'Pending' },
        { label: 'Sale readiness', value: formatPercent(saleReadinessById.get(horse.id) ?? 0) },
      ],
      actions: [
        { label: 'Open horse record', path: `/horses/${horse.id}` },
        ...actions.map((action) => ({ label: action.action, path: action.path })),
      ],
    });
  };

  const menuHorse =
    filtered.find((horse) => horse.id === menuState?.horseId) ??
    horses.find((horse) => horse.id === menuState?.horseId);
  const menuSaved = menuHorse
    ? sharedListings.some((listing) => listing.horseId === menuHorse.id && listing.state !== 'Archived')
    : false;
  const menuPacket = menuHorse ? packets.get(menuHorse.id) : undefined;
  const menuListing = menuHorse
    ? sharedListings.find((listing) => listing.horseId === menuHorse.id && listing.state !== 'Archived')
    : undefined;
  const menuShareUrl = menuPacket
    ? buildPublicShareUrl(
        menuPacket.sharePath,
        menuListing?.accessMode === 'Private Token' ? menuListing.shareToken : undefined,
      )
    : '';
  const menuItems =
    menuHorse && menuPacket
      ? [
          { id: 'open-profile', label: 'Open horse record', onSelect: () => navigate(`/horses/${menuHorse.id}`) },
          ...(menuSaved
            ? [
                {
                  id: 'open-share-view',
                  label: 'Open buyer packet',
                  onSelect: async () => {
                    const result = await recordSharedChannel(menuHorse.id, 'Direct Link');
                    if (!result.ok) {
                      pushToast({ title: 'Buyer packet blocked', message: result.message, tone: 'error' });
                      return;
                    }
                    if (typeof window !== 'undefined') window.open(menuShareUrl, '_blank', 'noopener,noreferrer');
                  },
                },
              ]
            : []),
          ...(canManageSharedAccess
            ? [
                {
                  id: 'toggle-shared',
                  label: menuSaved ? 'Remove buyer packet' : 'Stage buyer packet',
                  onSelect: async () => handleSavedHorseToggle(menuHorse.id),
                },
              ]
            : []),
          { id: 'open-sales', label: 'Open Sales', onSelect: () => navigate('/sales') },
          {
            id: 'open-proof',
            label: 'Open Documents',
            onSelect: () => navigate(`/documents?horse=${encodeURIComponent(menuHorse.id)}&stage=Library&from=profile`),
          },
          ...(canEditHorse
            ? [
                {
                  id: 'archive-restore',
                  label: menuHorse.archive ? 'Restore horse' : 'Archive from roster',
                  onSelect: () =>
                    menuHorse.archive ? handleRestore(menuHorse.id, menuHorse.archive.id) : handleArchive(menuHorse.id),
                },
              ]
            : []),
        ]
      : [];

  const handleCreateHorse = () => {
    const nextErrors = horseCreateFieldErrors(form);
    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;

    const result = addHorse(form);
    pushToast({
      title: result.ok ? 'Horse record created' : 'Horse record blocked',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
    if (result.ok && result.id) {
      setForm(
        createHorseFormDefaults({
          defaultOwnerName: workspaceProfile.defaultOwnerName,
          defaultOwnerEntity: workspaceProfile.defaultOwnerEntity,
          defaultBarn: workspaceProfile.defaultBarn,
          defaultPasture: workspaceProfile.defaultPasture,
        }),
      );
      setNewHorseParam(false);
      navigate(`/horses/${result.id}`);
    }
  };

  const emptyRoster = (
    <EmptyState
      title={
        showingArchived && !archivedCount
          ? 'No archived horses'
          : !showingArchived && archivedCount === horses.length
            ? 'Your horses are in Archived'
            : 'No horses match these filters'
      }
      description={
        showingArchived
          ? 'Archived horses stay here until you restore them. Adjust filters if a record is missing.'
          : 'Check Archived to restore a horse, or adjust your search and filters.'
      }
      action={
        hasFilters ? (
          <button type="button" className="button button--primary button--compact" onClick={clearFilters}>
            Clear filters
          </button>
        ) : (
          <button
            className="button button--primary button--compact"
            type="button"
            onClick={() => setNewHorseParam(true)}
            disabled={!canCreateHorse}
          >
            Create horse record
          </button>
        )
      }
    />
  );

  return (
    <div className={compact ? 'hc-workspace hc-workspace--compact' : 'hc-workspace'}>
      <section className="hc-roster-head">
        <div className="hc-roster-head__body">
          <div className="hc-heading">
            <span className="xs-eyebrow">Your horse records</span>
            <h1 className="xs-title">Horses</h1>
            {compact && (
              <button
                className="hc-overview-toggle"
                type="button"
                aria-label="Sale readiness overview"
                aria-expanded={overviewOpen}
                aria-controls="horse-overview"
                onClick={() => setOverviewOpen((open) => !open)}
              >
                <ChevronDown size={20} aria-hidden="true" />
              </button>
            )}
            <p className="xs-subtitle">Identity, care, documents, and sale readiness. All together.</p>
          </div>
          <div
            id="horse-overview"
            className="hc-kpis"
            hidden={compact && !overviewOpen}
            aria-label="Sale readiness overview"
          >
            <div className="hc-kpi">
              <span>Total Horses</span>
              <strong>{horses.length}</strong>
            </div>
            <div className="hc-kpi hc-kpi--ready">
              <span>Ready to List</span>
              <strong>{readyToListCount}</strong>
            </div>
            <div className={`hc-kpi${blockedFromSaleCount ? ' hc-kpi--blocked' : ' hc-kpi--quiet'}`}>
              <span>Blocked from Sale</span>
              <strong>{blockedFromSaleCount}</strong>
            </div>
            <button
              type="button"
              onClick={() => setFilter('documents', 'missing')}
              className={`hc-kpi${missingDocumentCount ? ' hc-kpi--gaps' : ' hc-kpi--quiet'}`}
            >
              <span>Missing Documents</span>
              <strong>{missingDocumentCount}</strong>
            </button>
            <div className="hc-kpi">
              <span>Buyer Packets Live</span>
              <strong>{buyerPacketsLiveCount}</strong>
            </div>
          </div>
          <div className="inline-actions hc-roster-head__actions">
            <Link
              to="/documents?upload=1"
              aria-label="Upload Documents"
              className={compact ? 'hc-compact-action' : 'button button--ghost button--compact'}
            >
              {compact ? <Upload size={20} aria-hidden="true" /> : 'Upload Documents'}
            </Link>
            <button
              className={compact ? 'hc-compact-action' : 'button button--primary button--compact'}
              type="button"
              onClick={() => setNewHorseParam(true)}
              disabled={!canCreateHorse}
            >
              {compact && <Plus size={18} aria-hidden="true" />} Add Horse
            </button>
          </div>
        </div>
      </section>

      {/*
        Only when there is something to repair, and never a silent bulk edit:
        every proposed rename is listed with the document it came from, and
        nothing changes until the person presses the button.
      */}
      {nameRepairs.length > 0 && !repairsDismissed ? (
        <section className="panel" aria-labelledby="horse-name-repair-title">
          <div className="panel__header">
            <div>
              <div className="panel__eyebrow">Names to recover</div>
              <h2 className="panel__title" id="horse-name-repair-title">
                {nameRepairs.length === 1
                  ? '1 horse is named by its registration number'
                  : `${nameRepairs.length} horses are named by their registration numbers`}
              </h2>
              <p className="panel__hint">
                These profiles were created before XBAR could read a name off the paper, so the registration number was
                used instead. The name on each attached document is shown below. Nothing is renamed until you choose it.
              </p>
            </div>
            <button
              className="button button--ghost button--compact"
              type="button"
              onClick={() => setRepairsDismissed(true)}
            >
              Not now
            </button>
          </div>

          <ul className="horse-name-repair__list">
            {nameRepairs.map((repair) => {
              const collidingHorse = repair.collidesWithHorseId
                ? horses.find((candidate) => candidate.id === repair.collidesWithHorseId)
                : undefined;
              const horse = horses.find((candidate) => candidate.id === repair.horseId);
              return (
                <li key={repair.horseId} className="horse-name-repair__row">
                  <label>
                    <input
                      type="checkbox"
                      checked={selectedRepairs.has(repair.horseId)}
                      onChange={() => toggleRepair(repair.horseId)}
                    />
                    <span className="horse-name-repair__names">
                      <s>{repair.currentName}</s>
                      <span aria-hidden="true"> → </span>
                      <strong>{repair.proposedName}</strong>
                    </span>
                  </label>
                  <small>from {repair.sourceDocumentTitle}</small>
                  {/* A second field changes here. Saying so is the difference
                      between a reviewed edit and a silent one. */}
                  {repair.proposedBarnName ? (
                    <small>
                      barn name also changes: <s>{horse?.barnName}</s> → <strong>{repair.proposedBarnName}</strong>
                    </small>
                  ) : null}
                  {collidingHorse ? (
                    <small className="horse-name-repair__warning" role="alert">
                      {collidingHorse.name} already uses this name. Rename it only if these are the same horse.
                    </small>
                  ) : null}
                </li>
              );
            })}
          </ul>

          <div className="inline-actions">
            <button
              className="button button--primary button--compact"
              type="button"
              disabled={selectedRepairs.size === 0 || !canEditHorse}
              title={canEditHorse ? undefined : 'Your role cannot edit horse records.'}
              onClick={handleApplyRepairs}
            >
              {selectedRepairs.size === horses.length || selectedRepairs.size === nameRepairs.length
                ? `Rename all ${selectedRepairs.size}`
                : `Rename ${selectedRepairs.size || ''} selected`.trim()}
            </button>
            <button
              className="button button--ghost button--compact"
              type="button"
              onClick={() =>
                setSelectedRepairs(
                  selectedRepairs.size === nameRepairs.length
                    ? new Set()
                    : new Set(nameRepairs.map((repair) => repair.horseId)),
                )
              }
            >
              {selectedRepairs.size === nameRepairs.length ? 'Clear selection' : 'Select all'}
            </button>
          </div>
        </section>
      ) : null}

      {createOpen ? (
        <section className="panel">
          <div className="panel__header">
            <div>
              <div className="panel__eyebrow">New horse</div>
              <h2 className="panel__title">Add a horse</h2>
            </div>
            <button
              className="button button--ghost button--compact"
              type="button"
              onClick={() => setNewHorseParam(false)}
            >
              Close
            </button>
          </div>
          <div className="form-grid">
            <label className="field-stack">
              <span className="field-label">Registered name</span>
              <input
                className="field-input"
                value={form.name}
                onChange={(event) => {
                  setForm((current) => ({ ...current, name: event.target.value }));
                  setFormErrors((current) => ({ ...current, name: undefined }));
                }}
                disabled={!canCreateHorse}
              />
              {formErrors.name ? <span className="field-error">{formErrors.name}</span> : null}
            </label>
            <label className="field-stack">
              <span className="field-label">Barn name</span>
              <input
                className="field-input"
                value={form.barnName}
                onChange={(event) => {
                  setForm((current) => ({ ...current, barnName: event.target.value }));
                  setFormErrors((current) => ({ ...current, barnName: undefined }));
                }}
                disabled={!canCreateHorse}
              />
              {formErrors.barnName ? <span className="field-error">{formErrors.barnName}</span> : null}
            </label>
            <label className="field-stack">
              <span className="field-label">Program segment</span>
              <select
                className="field-input"
                value={form.segment}
                onChange={(event) =>
                  setForm((current) => ({ ...current, segment: event.target.value as HorseSegment }))
                }
                disabled={!canCreateHorse}
              >
                {horseSegments.map((segment) => (
                  <option key={segment} value={segment}>
                    {segment}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-stack">
              <span className="field-label">Operational status</span>
              <select
                className="field-input"
                value={form.status}
                onChange={(event) => setForm((current) => ({ ...current, status: event.target.value as HorseStatus }))}
                disabled={!canCreateHorse}
              >
                {horseStatuses.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-stack">
              <span className="field-label">Sex</span>
              <select
                className="field-input"
                value={form.sex}
                onChange={(event) => setForm((current) => ({ ...current, sex: event.target.value as HorseSex }))}
                disabled={!canCreateHorse}
              >
                {horseSexes.map((sex) => (
                  <option key={sex} value={sex}>
                    {sex}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-stack">
              <span className="field-label">Legal owner</span>
              <input
                className="field-input"
                value={form.owner}
                onChange={(event) => {
                  setForm((current) => ({ ...current, owner: event.target.value }));
                  setFormErrors((current) => ({ ...current, owner: undefined }));
                }}
                disabled={!canCreateHorse}
              />
              {formErrors.owner ? <span className="field-error">{formErrors.owner}</span> : null}
            </label>
            <label className="field-stack">
              <span className="field-label">Owner entity</span>
              <input
                className="field-input"
                value={form.ownerEntity}
                onChange={(event) => {
                  setForm((current) => ({ ...current, ownerEntity: event.target.value }));
                  setFormErrors((current) => ({ ...current, ownerEntity: undefined }));
                }}
                disabled={!canCreateHorse}
              />
              {formErrors.ownerEntity ? <span className="field-error">{formErrors.ownerEntity}</span> : null}
            </label>
            <label className="field-stack">
              <span className="field-label">AQHA number</span>
              <input
                className="field-input"
                value={form.aqhaNumber}
                onChange={(event) => setForm((current) => ({ ...current, aqhaNumber: event.target.value }))}
                disabled={!canCreateHorse}
              />
            </label>
            <label className="field-stack">
              <span className="field-label">Registration number</span>
              <input
                className="field-input"
                value={form.registrationNumber}
                onChange={(event) => setForm((current) => ({ ...current, registrationNumber: event.target.value }))}
                disabled={!canCreateHorse}
              />
            </label>
            <label className="field-stack">
              <span className="field-label">Barn</span>
              <input
                className="field-input"
                value={form.barn}
                onChange={(event) => {
                  setForm((current) => ({ ...current, barn: event.target.value }));
                  setFormErrors((current) => ({ ...current, barn: undefined }));
                }}
                disabled={!canCreateHorse}
              />
              {formErrors.barn ? <span className="field-error">{formErrors.barn}</span> : null}
            </label>
            <label className="field-stack">
              <span className="field-label">Pasture</span>
              <input
                className="field-input"
                value={form.pasture}
                onChange={(event) => {
                  setForm((current) => ({ ...current, pasture: event.target.value }));
                  setFormErrors((current) => ({ ...current, pasture: undefined }));
                }}
                disabled={!canCreateHorse}
              />
              {formErrors.pasture ? <span className="field-error">{formErrors.pasture}</span> : null}
            </label>
          </div>
          <div className="inline-actions">
            <button
              className="button button--ghost"
              type="button"
              onClick={() =>
                setForm((current) => ({
                  ...current,
                  owner: workspaceProfile.defaultOwnerName,
                  ownerEntity: workspaceProfile.defaultOwnerEntity,
                  barn: workspaceProfile.defaultBarn,
                  pasture: workspaceProfile.defaultPasture,
                }))
              }
              disabled={!canCreateHorse}
            >
              Use ranch defaults
            </button>
            <button
              className="button button--primary"
              type="button"
              onClick={handleCreateHorse}
              disabled={!canCreateHorse || !canSubmitHorseCreate(form)}
            >
              Create horse record
            </button>
          </div>
        </section>
      ) : null}

      {horses.length === 0 && !createOpen ? (
        <section className="hc-onboard" aria-label="Get started with sale-ready horse records">
          <span className="hc-onboard__eyebrow">Start here</span>
          <h2 className="hc-onboard__title">Build your first sale-ready horse record.</h2>
          <p className="hc-onboard__copy">
            XBAR is more than a records shelf. Bring in a horse&apos;s documents and it assembles the profile, checks
            the sale packet for missing documents, and keeps the horse ready to show to buyers.
          </p>
          <div className="hc-onboard__paths">
            <button className="hc-path" type="button" onClick={() => setNewHorseParam(true)} disabled={!canCreateHorse}>
              <span className="hc-path__step">Start fast</span>
              <strong>Add a horse</strong>
              <p>Name, owner, and barn is enough. The sale-readiness checklist appears on the record immediately.</p>
              <em>Add Horse →</em>
            </button>
            <Link className="hc-path" to="/documents?upload=1">
              <span className="hc-path__step">Start from documents</span>
              <strong>Upload documents</strong>
              <p>
                Drop registration papers, Coggins, and vet records. XBAR reads them and files each one toward a
                horse&apos;s sale packet.
              </p>
              <em>Upload Documents →</em>
            </Link>
            <Link className="hc-path" to="/documents?upload=1">
              <span className="hc-path__step">Coming from a spreadsheet</span>
              <strong>Import a CSV</strong>
              <p>Upload a CSV export from your old system and work through it in the document review queue.</p>
              <em>Import CSV →</em>
            </Link>
          </div>
          <ol className="hc-onboard__flow" aria-label="The XBAR path to a clean sale">
            <li>Upload documents</li>
            <li>Horse profile</li>
            <li>Missing-document check</li>
            <li>Sale packet</li>
            <li>Buyer follow-up</li>
            <li>Close cleaner</li>
          </ol>
        </section>
      ) : null}

      {horses.length > 0 ? (
        <>
          <section className="portfolio-toolbar" aria-label="Find horses">
            <div className="hc-roster-search">
              <Search size={19} aria-hidden="true" />
              <input
                ref={searchInput}
                value={search}
                inputMode="search"
                enterKeyHint="search"
                onChange={(event) => setFilter('search', event.target.value)}
                className="field-input field-input--wide"
                placeholder={
                  compact ? 'Name, owner, registration or barn' : 'Search name, owner, registration, or barn'
                }
                aria-label="Search horse records"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Clear horse search"
                  onClick={() => {
                    setFilter('search', '');
                    searchInput.current?.focus();
                  }}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="portfolio-toolbar__controls" ref={controls}>
              <div className="inline-actions hc-visibility" role="group" aria-label="Horse roster visibility">
                {[false, true].map((archived) => (
                  <button
                    key={String(archived)}
                    type="button"
                    className={
                      compact
                        ? 'hc-compact-action'
                        : `button button--${showingArchived === archived ? 'primary' : 'ghost'} button--compact`
                    }
                    aria-pressed={showingArchived === archived}
                    onClick={() => setFilter('archived', archived ? '1' : '')}
                  >
                    {archived ? `Archived (${archivedCount})` : `Active (${horses.length - archivedCount})`}
                  </button>
                ))}
              </div>
              <SurfaceTabs
                items={views}
                className="hc-view-mode"
                active={viewMode}
                onChange={(mode) => setFilter('view', mode)}
              />
              <SurfaceTabs
                items={segments}
                active={segmentFilter}
                onChange={(segment) => setFilter('segment', segment === 'All' ? '' : segment)}
                className="surface-tabs--wrap"
              />
            </div>
          </section>
          {(!compact || showingArchived) && (
            <p className="panel__hint">
              Archiving hides a horse from the active roster. Records, care reminders, buyer packets, and plan usage are
              retained. Restore any time from Archived.
            </p>
          )}

          <div className="hc-filter-summary">
            <span role="status">
              {filtered.length} of {roster.length} {roster.length === 1 ? 'horse' : 'horses'}
            </span>
            <button
              type="button"
              className={compact ? 'hc-compact-action' : 'button button--ghost button--compact'}
              aria-pressed={documentsOnly}
              onClick={() => setFilter('documents', documentsOnly ? '' : 'missing')}
            >
              Document gaps ({horsesWithDocumentGaps.length})
            </button>
          </div>
          {documentsOnly ? (
            <section className="hc-document-gaps" aria-labelledby="document-gaps-title">
              <h2 id="document-gaps-title">Sale document gaps</h2>
              <p>
                Missing or awaiting review in the existing sale-packet checklist. Requirements depend on the horse and
                sale.
              </p>
              {filtered.map((horse) => (
                <div key={horse.id} className="hc-document-gaps__horse">
                  <strong>{horse.name}</strong>
                  <ul>
                    {(documentActionsById.get(horse.id) ?? []).map((action) => (
                      <li key={action.key}>
                        <span>
                          <strong>{action.label}</strong>
                          <small>{action.detail}</small>
                        </span>
                        <Link
                          className="button button--ghost button--compact"
                          to={action.path}
                          aria-label={`${action.action} for ${horse.name}`}
                        >
                          {action.action}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          ) : null}

          {viewMode === 'List' ? (
            filtered.length ? (
              <ul
                role="list"
                className="hc-horse-list"
                aria-label={showingArchived ? 'Archived horses' : 'Active horses'}
              >
                {filtered.map((horse) => {
                  const media = primaryHorseMedia(horse);
                  const identity = horse.registrationNumber || horse.aqhaNumber || horse.location.barn;
                  return (
                    <li
                      key={horse.id}
                      onContextMenu={(event) => {
                        if ((event.target as HTMLElement).closest('a')) return;
                        event.preventDefault();
                        openHorseMenu(horse.id, event.clientX, event.clientY);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== 'F10' || !event.shiftKey) return;
                        event.preventDefault();
                        const bounds = event.currentTarget.getBoundingClientRect();
                        openHorseMenu(horse.id, bounds.right, bounds.bottom);
                      }}
                    >
                      <button
                        type="button"
                        className="hc-review"
                        aria-label={`Quick review ${horse.name}`}
                        aria-describedby={`hc-info-${horse.id}`}
                        onClick={(event) => {
                          event.currentTarget.focus({ preventScroll: true });
                          openHorseDetails(horse);
                        }}
                      >
                        <span className="hc-portrait" aria-hidden="true">
                          <HorseMediaPreview
                            src={media.src}
                            storagePath={media.storagePath}
                            name={horse.name}
                            imageClassName="hc-portrait-image"
                            fallbackClassName="hc-monogram"
                          />
                        </span>
                        <span className="hc-info">
                          <strong dir="auto">{horse.name}</strong>
                          <span id={`hc-info-${horse.id}`}>
                            {horse.sex} · <bdi>{identity}</bdi>
                          </span>
                        </span>
                        <span className="hc-row-status">{horse.status}</span>
                      </button>
                      <ActionMenuButton
                        label={`Open actions for ${horse.name}`}
                        onOpen={(x, y) => openHorseMenu(horse.id, x, y)}
                      >
                        <DotsIcon className="icon-button__icon" />
                      </ActionMenuButton>
                      <Link to={`/horses/${horse.id}`} aria-label={`Open ${horse.name} horse record`}>
                        <ChevronRight size={21} aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              emptyRoster
            )
          ) : viewMode === 'Cards' ? (
            filtered.length ? (
              <div className="horse-grid">
                {filtered.map((horse) => {
                  const saved = sharedListings.some(
                    (listing) => listing.horseId === horse.id && listing.state !== 'Archived',
                  );
                  const toggling = togglingListingId === horse.id;
                  const packet = packets.get(horse.id)!;
                  const valueLabel = horse.segment === 'Sale Prospect' && horse.sale.askPrice ? 'Ask' : 'Insured';
                  const accessLabel = saved ? 'Released' : 'Private';
                  const showSaleSignals = horse.segment === 'Sale Prospect' || horse.status === 'Sale Prep';
                  const openProofSlots = documentActionsById.get(horse.id)?.length ?? 0;
                  const readiness = saleReadinessById.get(horse.id) ?? 0;
                  const primaryMedia = primaryHorseMedia(horse);
                  return (
                    <div
                      key={horse.id}
                      className="horse-card horse-card--interactive"
                      role="group"
                      aria-label={`Open ${horse.name} horse record`}
                      title="Select to review this horse without leaving your list."
                      onClick={(event) => {
                        event.currentTarget
                          .querySelector<HTMLButtonElement>('.horse-card__title button')
                          ?.focus({ preventScroll: true });
                        openHorseDetails(horse);
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        openHorseMenu(horse.id, event.clientX, event.clientY);
                      }}
                    >
                      <div className="horse-card__media">
                        <HorseMediaPreview
                          src={primaryMedia.src}
                          storagePath={primaryMedia.storagePath}
                          name={horse.name}
                          imageClassName="horse-card__image"
                          fallbackClassName="horse-card__image-fallback"
                        />
                        <div className="horse-card__media-top">
                          <div className="status-inline">
                            <Pill tone={statusTone[horse.status]}>
                              {horse.status === 'Sale Prep' ? 'Buyer Prep' : horse.status}
                            </Pill>
                            <Pill tone={packet.buyerProfileTone}>{packet.buyerProfileStatus}</Pill>
                          </div>
                          <ActionMenuButton
                            className="icon-button icon-button--compact"
                            label={`Open actions for ${horse.name}`}
                            onOpen={(x, y) => openHorseMenu(horse.id, x, y)}
                          >
                            <DotsIcon className="icon-button__icon" />
                          </ActionMenuButton>
                        </div>
                        <div className="horse-card__media-bottom">
                          <div className="horse-card__kicker">{horse.segment}</div>
                          <div className="horse-card__title">
                            <button
                              type="button"
                              aria-label={`Quick review ${horse.name}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                openHorseDetails(horse);
                              }}
                            >
                              {horse.name}
                            </button>
                          </div>
                          <div className="horse-card__subtitle">
                            {horse.sex} · {horseAgeLabel(horse)} · {horse.location.barn}
                          </div>
                        </div>
                      </div>

                      <div className="horse-card__body">
                        <div className="horse-card__metric-band">
                          <div className="horse-card__metric">
                            <span>{showSaleSignals ? 'Sale packet' : 'Sale readiness'}</span>
                            <strong>
                              {showSaleSignals
                                ? `${packet.saleSlots.filter((slot) => slot.status === 'ready').length}/${packet.saleSlots.length}`
                                : formatPercent(readiness)}
                            </strong>
                          </div>
                          <div className="horse-card__metric">
                            <span>{valueLabel}</span>
                            <strong>{formatCompactCurrency(horse.sale.askPrice || horse.insuredValue)}</strong>
                          </div>
                          <div className="horse-card__metric">
                            <span>Release</span>
                            <strong>{accessLabel}</strong>
                          </div>
                        </div>

                        <div className="horse-card__facts">
                          <span className="horse-card__fact">
                            <strong>Legal owner</strong>
                            {horse.owner}
                          </span>
                          <span className="horse-card__fact">
                            <strong>Location</strong>
                            {horse.location.barn}
                          </span>
                          <span className="horse-card__fact">
                            <strong>Registry</strong>
                            {horse.aqhaNumber || horse.registrationNumber || 'Pending'}
                          </span>
                        </div>

                        {showSaleSignals ? (
                          <div className="horse-card__readiness">
                            <div className="horse-card__readiness-head">
                              <span>Sale readiness</span>
                              <strong>{formatPercent(readiness)}</strong>
                            </div>
                            <ProgressBar value={readiness} tone={scoreTone(readiness)} />
                          </div>
                        ) : (
                          <div className="horse-card__readiness horse-card__readiness--meta">
                            <div className="horse-card__readiness-head">
                              <span>Operating posture</span>
                              <strong>{horse.status === 'Sale Prep' ? 'Buyer Prep' : horse.status}</strong>
                            </div>
                            <div className="inline-metrics">
                              <span>
                                {horse.gallery.filter((asset) => asset.status !== 'Archived').length} media assets
                              </span>
                              <span>{packet.readyCount} documents ready</span>
                              <span>{horse.location.barn}</span>
                            </div>
                          </div>
                        )}

                        <div className="horse-card__footer">
                          <div className="status-inline">
                            {saved ? (
                              <Pill tone="blue">Buyer packet live</Pill>
                            ) : (
                              <Pill tone={openProofSlots ? 'amber' : 'emerald'}>
                                {openProofSlots ? `${openProofSlots} document gaps` : 'Documents clear'}
                              </Pill>
                            )}
                            <span>
                              {showSaleSignals
                                ? `${horse.sale.watchlistCount} watching`
                                : `${horse.sale.inquiryCount} leads`}
                            </span>
                          </div>
                          <div className="inline-actions inline-actions--card">
                            <button
                              className="button button--ghost button--compact"
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                openHorseDetails(horse);
                              }}
                            >
                              Quick review
                            </button>
                            <button
                              className="button button--ghost button--compact"
                              type="button"
                              aria-busy={toggling}
                              onClick={async (event) => {
                                event.stopPropagation();
                                await handleSavedHorseToggle(horse.id);
                              }}
                              disabled={!canManageSharedAccess || toggling}
                            >
                              {toggling ? 'Updating…' : saved ? 'Hold packet' : 'Stage packet'}
                            </button>
                            <Link
                              to={`/horses/${horse.id}`}
                              className="button button--primary button--compact"
                              onClick={(event) => event.stopPropagation()}
                            >
                              Horse record
                            </Link>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              emptyRoster
            )
          ) : filtered.length ? (
            <div className="table-shell">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Horse record</th>
                    <th>Program</th>
                    <th>Legal owner</th>
                    <th>Location</th>
                    <th>Documents</th>
                    <th>Readiness</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((horse) => (
                    <tr
                      key={horse.id}
                      className="table-row--interactive"
                      tabIndex={0}
                      aria-label={`Open ${horse.name} horse record`}
                      title="Press Enter to open. Press Shift+F10 for actions."
                      onClick={(event) => {
                        event.currentTarget.focus({ preventScroll: true });
                        openHorseDetails(horse);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          openHorseDetails(horse);
                        }
                        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                          event.preventDefault();
                          const bounds = event.currentTarget.getBoundingClientRect();
                          openHorseMenu(horse.id, bounds.left + 32, bounds.top + 32);
                        }
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        openHorseMenu(horse.id, event.clientX, event.clientY);
                      }}
                    >
                      <td>
                        <span className="table-link">{horse.name}</span>
                      </td>
                      <td>{horse.segment}</td>
                      <td>{horse.owner}</td>
                      <td>
                        {horse.location.barn} · {horse.location.pasture}
                      </td>
                      <td>{horse.documents.length}</td>
                      <td>{saleReadinessById.get(horse.id) ?? '—'}</td>
                      <td>
                        <Pill tone={statusTone[horse.status]}>
                          {horse.status === 'Sale Prep' ? 'Buyer Prep' : horse.status}
                        </Pill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            emptyRoster
          )}
        </>
      ) : null}

      <ContextMenu
        open={Boolean(menuState && menuHorse)}
        x={menuState?.x ?? 0}
        y={menuState?.y ?? 0}
        items={menuItems}
        onClose={() => setMenuState(null)}
      />
    </div>
  );
}
