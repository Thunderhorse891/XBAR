import { Archive, ArrowDownAZ, CalendarDays, Check, Grid2X2, List, Plus, Search, Upload, Users } from 'lucide-react';
import { useDayKey } from '@/hooks/useDayKey';
import { recordHealthRows, summarizeRecords } from '@/lib/recordsHealth';
import { HORSE_SEGMENTS } from '@/lib/recordOptions';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ContextMenu } from '@/components/ContextMenu';
import { ActionMenuButton } from '@/components/InteractionSystem';
import { EmptyState } from '@/components/EmptyState';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { Pill } from '@/components/app-ui';
import { DotsIcon } from '@/components/icons';
import { buildPublicShareUrl } from '@/lib/facebookSharing';
import { formatCompactCurrency } from '@/lib/format';
import { useUiStore } from '@/store/useUiStore';
import { buildHorsePacketCompleteness } from '@/lib/xbarPhaseTwo';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import type { HorseSegment, HorseSex, HorseStatus } from '@/types/xbar';
import { canSubmitHorseCreate, horseCreateFieldErrors } from '@/lib/horseCreateGate';
import { proposeHorseNameRepairs } from '@/lib/horseNameRepair';
import { documentsForReview } from '@/features/documents/review';
import { buildHorseDocumentActions, horseAgeLabel } from '@/lib/horseDocumentActions';
import { useHorseArchiveActions } from '@/hooks/useHorseArchiveActions';
import './horsesCommand.css';
import './horseActionFlows.css';
import './emblemRoster.css';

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

type ViewMode = 'Cards' | 'Table';
type SegmentFilter = 'All' | HorseSegment;

const statusTone: Record<HorseStatus, 'blue' | 'slate' | 'amber' | 'rose' | 'emerald'> = {
  'In Training': 'blue',
  'Broodmare Program': 'emerald',
  'Sale Prep': 'amber',
  'Medical Review': 'rose',
  Pasture: 'slate',
  Retired: 'slate',
};

const rosterDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const rosterGroups = ['All', 'Mare', 'Gelding', 'Attention'];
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
  const sharedListings = useXbarStore((state) => state.sharedListings);
  const toggleSharedListing = useXbarStore((state) => state.toggleSharedListing);
  const recordSharedChannel = useXbarStore((state) => state.recordSharedChannel);
  const addHorse = useXbarStore((state) => state.addHorse);
  const { handleArchive, handleRestore } = useHorseArchiveActions();
  const workspaceProfile = useXbarStore((state) => state.workspaceProfile);
  const pushToast = useUiStore((state) => state.pushToast);
  const openRightDrawer = useUiStore((state) => state.openRightDrawer);
  const canUpload = useCurrentRoleCapability('uploadDocuments');
  const canCreateHorse = useCurrentRoleCapability('createHorse');
  const canManageSharedAccess = useCurrentRoleCapability('manageSharedAccess');
  const canEditHorse = useCurrentRoleCapability('editHorse');
  const applyHorseNameRepairs = useXbarStore((state) => state.applyHorseNameRepairs);
  const [searchParams, setSearchParams] = useSearchParams();
  const viewMode: ViewMode = searchParams.get('view') === 'Table' ? 'Table' : 'Cards';
  const requestedSegment = searchParams.get('segment');
  const segmentFilter: SegmentFilter = segments.find((segment) => segment === requestedSegment) ?? 'All';
  const search = searchParams.get('search') ?? '';
  const documentsOnly = searchParams.get('documents') === 'missing';
  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true, preventScrollReset: true });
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
  const setNewHorseParam = (open: boolean) => {
    const nextParams = new URLSearchParams(searchParams);
    if (open) nextParams.set('new', '1');
    else nextParams.delete('new');
    setSearchParams(nextParams);
  };

  const { documentActionsById, reviewIds } = useMemo(() => {
    const current = documentsForReview(documents, horses);
    const byHorse = new Map<string, typeof current>();
    const reviewIds = new Set<string>();
    for (const file of current) {
      if (!file.horseId) continue;
      // Match the Documents queue after fresh identity checks, including held Ready records.
      if (file.state === 'Matched' || file.state === 'Needs Review') reviewIds.add(file.id);
      const group = byHorse.get(file.horseId);
      if (group) group.push(file);
      else byHorse.set(file.horseId, [file]);
    }
    const documentActionsById = new Map(
      horses.map((horse) => [
        horse.id,
        buildHorseDocumentActions(
          horse,
          byHorse.get(horse.id) ?? [],
          ownershipRecords.find((record) => record.horseId === horse.id),
        ),
      ]),
    );
    return { documentActionsById, reviewIds };
  }, [horses, documents, ownershipRecords]);
  const dayKey = useDayKey();
  const { health, issues } = useMemo(() => {
    const rows = recordHealthRows(horses, documents, dayKey);
    const issues = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const id = row.document.horseId;
      if (id && !row.current && !issues.has(id)) issues.set(id, row);
    }
    return { health: summarizeRecords(rows), issues };
  }, [horses, documents, dayKey]);
  const group = rosterGroups.find((value) => value === searchParams.get('group')) ?? 'All';
  const sort = searchParams.get('sort') ?? '';
  const visibleHorses = horses.filter((horse) => Boolean(horse.archive) === showingArchived);
  const matches = visibleHorses.filter((horse) => {
    const matchesSearch =
      !search.trim() ||
      [
        horse.name,
        horse.barnName,
        horse.owner,
        horse.ownerEntity,
        horse.aqhaNumber,
        horse.registrationNumber,
        horse.location.barn,
        horse.location.pasture,
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase());
    const matchesSegment = segmentFilter === 'All' || horse.segment === segmentFilter;
    return matchesSearch && matchesSegment;
  });

  const needsAttention = (horse: (typeof matches)[number]) =>
    issues.has(horse.id) || Boolean(documentActionsById.get(horse.id)?.length);
  const attentionCount = matches.filter(needsAttention).length;
  const grouped = matches.filter((horse) =>
    group === 'Attention'
      ? needsAttention(horse)
      : group === 'Mare' || group === 'Gelding'
        ? horse.sex === group
        : true,
  );
  const withGaps = grouped.filter((horse) => documentActionsById.get(horse.id)?.length);
  const gapCount = withGaps.length;
  const filtered = documentsOnly ? withGaps : grouped;
  if (sort === 'asc' || sort === 'desc') {
    const direction = sort === 'asc' ? 1 : -1;
    filtered.sort((a, b) => direction * a.name.localeCompare(b.name));
  }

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
        { label: 'Next document action', value: actions[0]?.action ?? 'None pending' },
      ],
      actions: [
        { label: 'Open horse record', path: `/horses/${horse.id}` },
        ...actions
          .filter((action) => action.intent !== 'upload' || canUpload)
          .map((action) => ({ label: action.action, path: action.path })),
      ],
    });
  };

  const menuHorse =
    filtered.find((horse) => horse.id === menuState?.horseId) ??
    horses.find((horse) => horse.id === menuState?.horseId);
  const menuSaved = menuHorse
    ? sharedListings.some((listing) => listing.horseId === menuHorse.id && listing.state !== 'Archived')
    : false;
  const menuPacket = menuHorse
    ? buildHorsePacketCompleteness(
        menuHorse,
        documents.filter((document) => document.horseId === menuHorse.id),
        ownershipRecords.find((record) => record.horseId === menuHorse.id),
      )
    : undefined;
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

  return (
    <div className="hc-workspace xb-roster">
      <section className="hc-roster-head">
        <div className="hc-roster-head__body">
          <div>
            <h1 className="xs-title">Horses</h1>
            <p className="xb-roster-count" role="status">
              {filtered.length === visibleHorses.length
                ? visibleHorses.length
                : `${filtered.length} of ${visibleHorses.length}`}{' '}
              {showingArchived ? 'archived ' : ''}
              {visibleHorses.length === 1 ? 'horse' : 'horses'}
              {!showingArchived &&
                health.total > 0 &&
                ` · ${health.current} of ${health.total} record${health.total === 1 ? '' : 's'} current`}
            </p>
          </div>
          <div className="inline-actions hc-roster-head__actions">
            {canUpload && (
              <Link
                to="/documents?upload=1"
                className="xb-roster-upload"
                aria-label="Upload Records"
                title="Upload Records"
              >
                <Upload size={18} aria-hidden="true" />
                <span>Upload Records</span>
              </Link>
            )}
            {canCreateHorse && (
              <button
                className="xb-roster-add"
                type="button"
                onClick={() => setNewHorseParam(true)}
                aria-label="Add Horse"
                title="Add Horse"
              >
                <Plus size={19} aria-hidden="true" />
                <span>Add Horse</span>
              </button>
            )}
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
            {canCreateHorse && canUpload
              ? 'Add a horse by name or start with its registration papers.'
              : canUpload
                ? 'Upload the first registration papers for review.'
                : canCreateHorse
                  ? 'Add a horse by name. You can attach records later.'
                  : 'Ask a workspace manager to add the first horse.'}
          </p>
        </section>
      ) : null}

      {horses.length > 0 ? (
        <>
          <section className="xb-roster-tools" aria-label="Find horses">
            <label className="xb-roster-search">
              <Search size={19} aria-hidden="true" />
              <input
                value={search}
                onChange={(event) => setFilter('search', event.target.value)}
                placeholder="Search horses"
                aria-label="Search horse records"
              />
            </label>
            <div className="xb-roster-chips" role="group" aria-label="Horse filters">
              {rosterGroups.map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={group === value}
                  onClick={() => setFilter('group', value === 'All' ? '' : value)}
                >
                  {value === 'All' ? value : value === 'Attention' ? `Attention (${attentionCount})` : `${value}s`}
                </button>
              ))}
            </div>
            <div className="portfolio-toolbar__controls xb-roster-views">
              <select
                aria-label="Filter by program"
                value={segmentFilter}
                onChange={(event) => setFilter('segment', event.target.value === 'All' ? '' : event.target.value)}
              >
                {segments.map((item) => (
                  <option key={item} value={item}>
                    {item === 'All' ? 'All programs' : item}
                  </option>
                ))}
              </select>
              <div role="group" aria-label="Horse roster visibility">
                {[false, true].map((archived) => {
                  const label = archived ? `Archived (${archivedCount})` : `Active (${horses.length - archivedCount})`;
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-label={label}
                      title={label}
                      aria-pressed={showingArchived === archived}
                      onClick={() => {
                        const next = new URLSearchParams(searchParams);
                        if (archived) next.set('archived', '1');
                        else next.delete('archived');
                        setSearchParams(next);
                      }}
                    >
                      {archived ? <Archive size={17} aria-hidden="true" /> : <Users size={17} aria-hidden="true" />}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
              <div role="group" aria-label="Roster layout">
                {(['Cards', 'Table'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={mode === viewMode}
                    aria-label={mode}
                    title={mode}
                    onClick={() => setFilter('view', mode === 'Cards' ? '' : mode)}
                  >
                    {mode === 'Cards' ? (
                      <Grid2X2 size={17} aria-hidden="true" />
                    ) : (
                      <List size={17} aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
              <label className="xb-roster-sort" title="Sort horses" data-sorted={Boolean(sort)}>
                <ArrowDownAZ size={18} aria-hidden="true" />
                <select
                  aria-label="Sort horses"
                  value={sort}
                  onChange={(event) => setFilter('sort', event.target.value)}
                >
                  <option value="">Roster order</option>
                  <option value="asc">Name A–Z</option>
                  <option value="desc">Name Z–A</option>
                </select>
              </label>
            </div>
          </section>
          {showingArchived && (
            <p className="panel__hint">
              Archived horses keep their records and count toward your plan. Open a horse to restore it.
            </p>
          )}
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
                        {action.intent === 'upload' && !canUpload ? (
                          <span>Upload permission needed</span>
                        ) : (
                          <Link
                            className="button button--ghost button--compact"
                            to={action.path}
                            aria-label={`${action.action} for ${horse.name}`}
                          >
                            {action.action}
                          </Link>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          ) : null}

          {viewMode === 'Cards' ? (
            filtered.length ? (
              <div className="horse-grid">
                {filtered.map((horse) => {
                  const saved = sharedListings.some(
                    (listing) => listing.horseId === horse.id && listing.state !== 'Archived',
                  );
                  const toggling = togglingListingId === horse.id;
                  const valueLabel = horse.segment === 'Sale Prospect' && horse.sale.askPrice ? 'Ask' : 'Insured';
                  const accessLabel = saved ? 'Released' : 'Private';
                  const showSaleSignals = horse.segment === 'Sale Prospect' || horse.status === 'Sale Prep';
                  const openProofSlots = documentActionsById.get(horse.id)?.length ?? 0;
                  const nextAction = documentActionsById.get(horse.id)?.[0];
                  const primaryMedia = primaryHorseMedia(horse);
                  const issue = issues.get(horse.id);
                  const requirement = nextAction?.label === 'Registration papers' ? 'Registration' : nextAction?.label;
                  let nextLabel = 'No document gaps';
                  let issuePath = '';
                  if (issue) {
                    // Proof is for ownership. Use the library for approved originals.
                    const { id, state } = issue.document;
                    const stage = reviewIds.has(id) ? 'Review' : state === 'Queued' ? 'Processing' : 'Library';
                    issuePath = '/documents?' + new URLSearchParams({ stage, horse: horse.id, document: id });
                    const expires = issue.expiresOn && rosterDate.format(new Date(issue.expiresOn + 'T12:00:00'));
                    nextLabel =
                      expires && issue.reason === 'Due soon'
                        ? `${issue.document.type} due ${expires}`
                        : `${issue.document.type} · ${issue.reason}`;
                  } else if (nextAction) {
                    nextLabel = `${requirement} ${nextAction.status === 'missing' ? 'missing' : 'to review'}`;
                  }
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
                          emptyLabel={primaryMedia.src || primaryMedia.storagePath ? 'Photo unavailable' : 'No photo'}
                        />
                        <div className="horse-card__media-top">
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
                          <span className="xb-roster-summary">
                            {/^\d{4}-/.test(horse.foaledOn) ? horse.foaledOn.slice(0, 4) + ' · ' : ''}
                            {horse.sex}
                            {!horse.foaledOn &&
                              (horse.age > 0
                                ? ` · ${horseAgeLabel(horse)}`
                                : horse.location.barn
                                  ? ` · ${horse.location.barn}`
                                  : '')}
                          </span>
                          <div className="xb-roster-status" data-clear={!needsAttention(horse)}>
                            {needsAttention(horse) ? (
                              <CalendarDays size={14} aria-hidden="true" />
                            ) : (
                              <Check size={14} aria-hidden="true" />
                            )}
                            {issuePath ? (
                              <Link to={issuePath} onClick={(event) => event.stopPropagation()}>
                                {nextLabel}
                              </Link>
                            ) : nextAction && (nextAction.intent !== 'upload' || canUpload) ? (
                              <Link to={nextAction.path} onClick={(event) => event.stopPropagation()}>
                                {nextLabel}
                              </Link>
                            ) : (
                              nextLabel
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="horse-card__body">
                        <div className="horse-card__metric-band">
                          <div className="horse-card__metric">
                            <span>Status</span>
                            <strong>{horse.status === 'Sale Prep' ? 'Buyer Prep' : horse.status}</strong>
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

                        {nextAction && !documentsOnly && (nextAction.intent !== 'upload' || canUpload) && (
                          <Link className="hc-next" onClick={(event) => event.stopPropagation()} to={nextAction.path}>
                            {nextAction.action} <span aria-hidden>→</span>
                          </Link>
                        )}

                        <div className="horse-card__footer">
                          <div className="status-inline">
                            <span>
                              {openProofSlots
                                ? `${openProofSlots} document ${openProofSlots === 1 ? 'gap' : 'gaps'}`
                                : 'No document gaps'}
                            </span>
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
                              title={
                                !canManageSharedAccess
                                  ? 'Only team members with sharing access can change this listing.'
                                  : undefined
                              }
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
                  <button
                    className="button button--primary button--compact"
                    type="button"
                    onClick={() => setNewHorseParam(true)}
                    disabled={!canCreateHorse}
                  >
                    Create horse record
                  </button>
                }
              />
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
                    <th>Next document action</th>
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
                      <td>{documentActionsById.get(horse.id)?.[0]?.action ?? 'None pending'}</td>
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
                <button
                  className="button button--primary button--compact"
                  type="button"
                  onClick={() => setNewHorseParam(true)}
                  disabled={!canCreateHorse}
                >
                  Create horse record
                </button>
              }
            />
          )}
          <div className="xb-roster-gaps">
            <h2>Ranch records</h2>
            <button
              type="button"
              aria-pressed={documentsOnly}
              onClick={() => setFilter('documents', documentsOnly ? '' : 'missing')}
            >
              Document gaps ({gapCount})
            </button>
          </div>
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
