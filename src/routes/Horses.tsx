import { HORSE_SEGMENTS } from '@/lib/recordOptions';
import {
  ArrowRight,
  CalendarCheck2,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  LayoutGrid,
  List,
  ListFilter,
  Plus,
  Search,
  Table2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ContextMenu } from '@/components/ContextMenu';
import { ActionMenuButton } from '@/components/InteractionSystem';
import { EmptyState } from '@/components/EmptyState';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { isHorsePhotoAsset } from '@/lib/animalPassport';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Pill, SurfaceTabs } from '@/components/app-ui';
import { DotsIcon } from '@/components/icons';
import { buildPublicShareUrl } from '@/lib/facebookSharing';
import { formatDateLabel } from '@/lib/format';
import { useUiStore } from '@/store/useUiStore';
import { useCloudStore } from '@/store/useCloudStore';
import {
  deviceWorkspaceSaveUnconfirmed,
  didCommitWorkspaceWriteAfter,
  getWorkspacePersistReceipt,
} from '@/lib/workspaceStorage';
import { buildHorsePacketCompleteness } from '@/lib/xbarPhaseTwo';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import type { HorseSegment, HorseSex, HorseStatus } from '@/types/xbar';
import { canSubmitHorseCreate, horseCreateFieldErrors } from '@/lib/horseCreateGate';
import { proposeHorseNameRepairs } from '@/lib/horseNameRepair';
import { assessSaleRequirements, checkStatuses, meetsRule } from '@/lib/saleRequirements';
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
const viewIcons = { List, Cards: LayoutGrid, Table: Table2 };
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
  const canUploadDocuments = useCurrentRoleCapability('uploadDocuments');
  const canReviewDocuments = useCurrentRoleCapability('reviewDocuments');
  const applyHorseNameRepairs = useXbarStore((state) => state.applyHorseNameRepairs);
  const [searchParams, setSearchParams] = useSearchParams();
  const searchInput = useRef<HTMLInputElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [showSegments, setShowSegments] = useState(false);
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
  const createOpen = searchParams.get('new') === '1';
  const requestedSegment = searchParams.get('segment');
  const segmentFilter: SegmentFilter = segments.find((segment) => segment === requestedSegment) ?? 'All';
  const search = searchParams.get('search') ?? '';
  const documentsOnly = searchParams.get('documents') === 'missing';
  const query = rosterSearchKey(search.trim());
  const hasFilters = Boolean(query || segmentFilter !== 'All' || documentsOnly);

  useEffect(() => {
    // Reveal a restored segment within its strip, without scrolling the page.
    if (!compact || createOpen) return;
    const strip = controls.current?.querySelector<HTMLElement>('.surface-tabs--wrap');
    const selected = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!strip || !selected) return;
    const bounds = strip.getBoundingClientRect();
    const tab = selected.getBoundingClientRect();
    if (tab.left < bounds.left || tab.right > bounds.right) {
      strip.scrollLeft += tab.left - bounds.left - (bounds.width - tab.width) / 2;
    }
  }, [compact, createOpen, segmentFilter, horses.length, showSegments]);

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
  const togglingListingId = useRef<string | null>(null);
  const [form, setForm] = useState(() =>
    createHorseFormDefaults({
      defaultOwnerName: workspaceProfile.defaultOwnerName,
      defaultOwnerEntity: workspaceProfile.defaultOwnerEntity,
      defaultBarn: workspaceProfile.defaultBarn,
      defaultPasture: workspaceProfile.defaultPasture,
    }),
  );

  const creationPending = useRef(false);
  const [creatingHorse, setCreatingHorse] = useState(false);
  const { key: routeKey } = useLocation();
  // Back then Forward can return to the same URL and location key. Once the
  // user leaves, a pending save no longer owns navigation.
  const createRouteEpoch = useRef(0);
  useLayoutEffect(
    () => () => {
      createRouteEpoch.current += 1;
    },
    [routeKey],
  );

  const showingArchived = searchParams.get('archived') === '1';
  const archivedCount = horses.filter((horse) => Boolean(horse.archive)).length;
  const activeSharedHorseIds = new Set(
    sharedListings.filter((listing) => listing.state !== 'Archived').map((listing) => listing.horseId),
  );

  const setNewHorseParam = (open: boolean) => {
    if (creationPending.current) return;
    const nextParams = new URLSearchParams(searchParams);
    if (open) nextParams.set('new', '1');
    else nextParams.delete('new');
    setSearchParams(nextParams);
  };

  // Only checks chosen for this horse can establish which required files are missing.
  const saleReadinessById = useMemo(
    () => new Map(horses.map((horse) => [horse.id, assessSaleRequirements(horse, documents)])),
    [horses, documents],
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
  // Only route to a specific sale deadline when the seller configured one.
  // Attachments and their approval stay in the reviewed document flow.
  const nextStep = (horse: (typeof horses)[number]) => {
    if (horse.archive || documentsOnly) return null;
    const checks = saleReadinessById.get(horse.id);
    if (!checks) return null;
    const issue =
      checks.sale.find((item) => !meetsRule(item)) ??
      checks.pickup.find((item) => !meetsRule(item)) ??
      checks.sale.find((item) => item.status === 'expiring') ??
      checks.pickup.find((item) => item.status === 'expiring');
    const sale = issue && checks.sale.includes(issue);
    const linked = documents.filter((doc) => doc.horseId === horse.id && doc.state !== 'Archived');
    const pending = linked.filter((doc) => doc.state === 'Needs Review' || doc.state === 'Matched');
    const params = new URLSearchParams({ horse: horse.id, from: 'profile' });
    let destination = `/horses/${encodeURIComponent(horse.id)}?tab=Ready+to+Sell`;
    let label = checks.error ? 'Check sale rules' : 'Review sale rules';
    let Icon = CalendarCheck2;
    if (issue) {
      label = `${issue.type} · ${checkStatuses[issue.status]}`;
    } else if (pending.length) {
      Icon = FileCheck2;
      label = canReviewDocuments
        ? `Review ${pending.length} ${pending.length === 1 ? 'record' : 'records'}`
        : 'View records awaiting review';
      destination = canReviewDocuments
        ? `/documents?${params}&stage=Review`
        : `/horses/${encodeURIComponent(horse.id)}?tab=Documents`;
    } else if (!linked.length && !horse.sale.requirements && canUploadDocuments) {
      Icon = Upload;
      label = 'Upload records';
      destination = `/documents?${params}&upload=1`;
    } else if (!horse.sale.requirements && canEditHorse) {
      label = 'Set sale rules';
    } else if (!checks.error && checks.summary === 'Rules met') {
      label = 'Review packet';
      destination = `/sale-packets?horse=${encodeURIComponent(horse.id)}`;
    }
    return (
      <Link
        className="hc-next-step"
        to={destination}
        aria-label={`${label} for ${horse.name}${issue ? `, ${sale ? 'before sale' : 'at pickup'} ${formatDateLabel(issue.deadline)}` : ''}`}
        onClick={(event) => event.stopPropagation()}
      >
        <Icon size={18} aria-hidden="true" />
        <span>
          {label}
          {issue && (
            <small>
              {sale ? 'Before sale' : 'At pickup'} · {formatDateLabel(issue.deadline)}
            </small>
          )}
        </span>
        <ArrowRight size={17} aria-hidden="true" />
      </Link>
    );
  };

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

  const configured = horses
    .filter((horse) => !horse.archive)
    .map((horse) => saleReadinessById.get(horse.id))
    .filter((checks) => checks && !checks.error);
  const saleRulesMetCount = configured.filter((checks) => checks?.sale.length && checks.sale.every(meetsRule)).length;
  const saleGapsCount = configured.filter((checks) => checks?.sale.some((item) => !meetsRule(item))).length;
  const missingDocumentCount = horsesWithDocumentGaps.length;
  const buyerPacketsLiveCount = activeSharedHorseIds.size;

  const handleSavedHorseToggle = async (horseId: string) => {
    if (togglingListingId.current) return;
    togglingListingId.current = horseId;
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
      togglingListingId.current = null;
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
      description: `${horse.segment} in ${horse.location.barn}`,
      facts: [
        { label: 'Sex / age', value: `${horse.sex} · ${horseAgeLabel(horse)}` },
        { label: 'Status', value: horse.status },
        { label: 'Legal owner', value: horse.owner },
        { label: 'Location', value: `${horse.location.barn} | ${horse.location.pasture}` },
        { label: 'Registration', value: horse.aqhaNumber || horse.registrationNumber || 'Pending' },
        { label: 'Sale rules', value: saleReadinessById.get(horse.id)?.summary ?? 'Set rules' },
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

  const handleCreateHorse = async () => {
    if (creationPending.current) return;
    const nextErrors = horseCreateFieldErrors(form);
    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;

    creationPending.current = true;
    setCreatingHorse(true);
    const { session, workspaceId } = useCloudStore.getState();
    const location = window.location.href;
    const routeEpoch = createRouteEpoch.current;
    try {
      const previous = getWorkspacePersistReceipt();
      const result = addHorse(form);
      if (!result.ok || !result.id) {
        pushToast({ title: 'Horse record blocked', message: result.message, tone: 'error' });
        return;
      }

      const receipt = didCommitWorkspaceWriteAfter(previous);
      // This exact draft already became a horse in memory. Do not leave a
      // resubmittable draft if the user navigates away while the receipt settles.
      setForm(
        createHorseFormDefaults({
          defaultOwnerName: workspaceProfile.defaultOwnerName,
          defaultOwnerEntity: workspaceProfile.defaultOwnerEntity,
          defaultBarn: workspaceProfile.defaultBarn,
          defaultPasture: workspaceProfile.defaultPasture,
        }),
      );
      const persisted = await receipt;
      const currentCloud = useCloudStore.getState();
      if (currentCloud.session?.user.id !== session?.user.id || currentCloud.workspaceId !== workspaceId) return;
      pushToast({
        title: persisted ? 'Horse record created' : 'Device save not confirmed',
        message: persisted
          ? `Saved on this device.${session?.user ? ' Cloud sync runs separately; check Cloud status.' : ''}`
          : deviceWorkspaceSaveUnconfirmed,
        tone: persisted ? 'success' : 'warning',
        ...(persisted ? {} : { duration: Infinity }),
      });
      if (window.location.href !== location || createRouteEpoch.current !== routeEpoch) return;
      creationPending.current = false;
      setNewHorseParam(false);
      navigate(`/horses/${result.id}`);
    } finally {
      creationPending.current = false;
      setCreatingHorse(false);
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
      description={hasFilters ? 'Try another name or clear your filters.' : 'Switch rosters to see your horses.'}
      action={
        hasFilters ? (
          <button type="button" className="button button--primary button--compact" onClick={clearFilters}>
            Clear filters
          </button>
        ) : (
          <button
            type="button"
            className="button button--primary button--compact"
            onClick={() => setFilter('archived', showingArchived ? '' : '1')}
          >
            {showingArchived ? 'View active horses' : 'View archived horses'}
          </button>
        )
      }
    />
  );

  return (
    <div className={compact ? 'hc-workspace hc-workspace--compact' : 'hc-workspace'}>
      {!createOpen && (
        <section className={horses.length ? 'hc-roster-head' : 'hc-roster-head hc-start'}>
          <div className="hc-roster-head__body">
            <div className="hc-heading">
              <h1 className="xs-title">Horses</h1>
              {compact && horses.length > 0 && (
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
            </div>
            {horses.length === 0 ? (
              <>
                <img className="hc-start-cover" src="/ranch-cover.webp" alt="" />
                <h2>Start with a name or a document.</h2>
              </>
            ) : (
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
                  <span>Sale checks met</span>
                  <strong>{saleRulesMetCount}</strong>
                </div>
                <div className={`hc-kpi${saleGapsCount ? ' hc-kpi--blocked' : ' hc-kpi--quiet'}`}>
                  <span>Sale gaps</span>
                  <strong>{saleGapsCount}</strong>
                </div>
                <button
                  type="button"
                  onClick={() => setFilter('documents', 'missing')}
                  className={`hc-kpi${missingDocumentCount ? ' hc-kpi--gaps' : ' hc-kpi--quiet'}`}
                >
                  <span>Horses with gaps</span>
                  <strong>{missingDocumentCount}</strong>
                </button>
                <div className="hc-kpi">
                  <span>Staged listings</span>
                  <strong>{buyerPacketsLiveCount}</strong>
                </div>
              </div>
            )}
            <div className="inline-actions hc-roster-head__actions">
              <button
                className="hc-action hc-action--primary"
                type="button"
                onClick={() => setNewHorseParam(true)}
                disabled={creatingHorse || !canCreateHorse}
              >
                <Plus size={21} aria-hidden="true" /> Add Horse
              </button>
              <Link to="/documents?upload=1" aria-label="Upload Documents" className="hc-action">
                <Upload size={20} aria-hidden="true" />
                {compact && horses.length ? 'Upload' : 'Upload Documents'}
              </Link>
            </div>
            {horses.length === 0 && <p>Photos, PDFs or CSV files</p>}
          </div>
        </section>
      )}

      {/*
        Only when there is something to repair, and never a silent bulk edit:
        every proposed rename is listed with the document it came from, and
        nothing changes until the person presses the button.
      */}
      {!createOpen && nameRepairs.length > 0 && !repairsDismissed ? (
        <section className="panel" aria-labelledby="horse-name-repair-title">
          <div className="panel__header">
            <div>
              <div className="panel__eyebrow">Names to recover</div>
              <h2 className="panel__title" id="horse-name-repair-title">
                {nameRepairs.length === 1
                  ? '1 horse is named by its registration number'
                  : `${nameRepairs.length} horses are named by their registration numbers`}
              </h2>
              <p className="panel__hint">Compare each name with its document. Only selected names will change.</p>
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
        <section className="hc-create">
          <div className="panel__header">
            <h1 className="panel__title">Add a horse</h1>
            <button
              className="hc-action"
              type="button"
              onClick={() => setNewHorseParam(false)}
              disabled={creatingHorse}
            >
              <X size={18} aria-hidden="true" />
              Close
            </button>
          </div>
          {creatingHorse ? <p role="status">Saving horse to this device…</p> : null}
          <div className="form-grid hc-create-basics">
            <label className="field-stack hc-registered">
              <span className="field-label">Registered name</span>
              <input
                className="field-input"
                value={form.name}
                placeholder="As shown on the papers"
                autoComplete="off"
                onChange={(event) => {
                  setForm((current) => ({ ...current, name: event.target.value }));
                  setFormErrors((current) => ({ ...current, name: undefined }));
                }}
                disabled={creatingHorse || !canCreateHorse}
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
                disabled={creatingHorse || !canCreateHorse}
              />
              {formErrors.barnName ? <span className="field-error">{formErrors.barnName}</span> : null}
            </label>
            <label className="field-stack">
              <span className="field-label">Sex</span>
              <select
                className="field-input"
                value={form.sex}
                onChange={(event) => setForm((current) => ({ ...current, sex: event.target.value as HorseSex }))}
                disabled={creatingHorse || !canCreateHorse}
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
                disabled={creatingHorse || !canCreateHorse}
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
                disabled={creatingHorse || !canCreateHorse}
              />
              {formErrors.ownerEntity ? <span className="field-error">{formErrors.ownerEntity}</span> : null}
            </label>
          </div>
          <details className="hc-create-details">
            <summary>
              <span>
                Registration, program &amp; location
                <small>
                  {form.segment} · {form.status}
                </small>
              </span>
              <ChevronDown size={20} aria-hidden="true" />
            </summary>
            <div className="form-grid">
              <label className="field-stack">
                <span className="field-label">Program segment</span>
                <select
                  className="field-input"
                  value={form.segment}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, segment: event.target.value as HorseSegment }))
                  }
                  disabled={creatingHorse || !canCreateHorse}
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
                  onChange={(event) =>
                    setForm((current) => ({ ...current, status: event.target.value as HorseStatus }))
                  }
                  disabled={creatingHorse || !canCreateHorse}
                >
                  {horseStatuses.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-stack">
                <span className="field-label">AQHA number</span>
                <input
                  className="field-input"
                  value={form.aqhaNumber}
                  onChange={(event) => setForm((current) => ({ ...current, aqhaNumber: event.target.value }))}
                  disabled={creatingHorse || !canCreateHorse}
                />
              </label>
              <label className="field-stack">
                <span className="field-label">Registration number</span>
                <input
                  className="field-input"
                  value={form.registrationNumber}
                  onChange={(event) => setForm((current) => ({ ...current, registrationNumber: event.target.value }))}
                  disabled={creatingHorse || !canCreateHorse}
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
                  disabled={creatingHorse || !canCreateHorse}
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
                  disabled={creatingHorse || !canCreateHorse}
                />
                {formErrors.pasture ? <span className="field-error">{formErrors.pasture}</span> : null}
              </label>
            </div>
            <button
              className="hc-action"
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
              disabled={creatingHorse || !canCreateHorse}
            >
              Use ranch defaults
            </button>
          </details>
          <div className="inline-actions hc-create-actions">
            {!canSubmitHorseCreate(form) && (
              <p role="status" id="horse-create-requirements">
                {Object.values(horseCreateFieldErrors(form))[0]}
              </p>
            )}
            <button
              className="hc-action hc-action--primary"
              type="button"
              aria-describedby={!canSubmitHorseCreate(form) ? 'horse-create-requirements' : undefined}
              onClick={handleCreateHorse}
              disabled={creatingHorse || !canCreateHorse || !canSubmitHorseCreate(form)}
            >
              <Plus size={20} aria-hidden="true" /> Create horse record
            </button>
          </div>
        </section>
      ) : null}

      {horses.length > 0 && !createOpen ? (
        <>
          <section className="portfolio-toolbar" aria-label="Find horses">
            <div className="hc-roster-tools">
              <div className="hc-roster-search">
                <Search size={19} aria-hidden="true" />
                <input
                  ref={searchInput}
                  value={search}
                  inputMode="search"
                  enterKeyHint="search"
                  onChange={(event) => setFilter('search', event.target.value)}
                  className="field-input field-input--wide"
                  placeholder={compact ? 'Search horses' : 'Search name, owner, registration, or barn'}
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
              {compact && (
                <button
                  type="button"
                  className="hc-filter-toggle"
                  aria-label={segmentFilter === 'All' ? 'Filter by program' : 'Clear program filter'}
                  aria-expanded={showSegments || segmentFilter !== 'All'}
                  aria-controls="hc-programs"
                  onClick={() => {
                    if (segmentFilter !== 'All') {
                      setFilter('segment', '');
                      setShowSegments(false);
                    } else setShowSegments((show) => !show);
                  }}
                >
                  {segmentFilter !== 'All' ? <X size={20} /> : <ListFilter size={20} />}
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
              <Tabs value={viewMode} onValueChange={(mode) => setFilter('view', mode)}>
                <TabsList className="surface-tabs hc-view-mode" aria-label="Roster layout">
                  {views.map((view) => {
                    const Icon = viewIcons[view];
                    return (
                      <TabsTrigger
                        key={view}
                        value={view}
                        aria-label={view}
                        title={view}
                        className={`surface-tab${view === viewMode ? ' surface-tab--active' : ''}`}
                      >
                        <Icon size={19} aria-hidden="true" />
                        {!compact && view}
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
              </Tabs>
              <div id="hc-programs" hidden={compact && !showSegments && segmentFilter === 'All'}>
                <SurfaceTabs
                  items={segments}
                  active={segmentFilter}
                  onChange={(segment) => setFilter('segment', segment === 'All' ? '' : segment)}
                  className="surface-tabs--wrap"
                />
              </div>
            </div>
          </section>
          {showingArchived && (
            <p className="panel__hint">
              Archived horses keep their records, reminders, packets and plan usage. Restore any time.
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
              <p>Check missing or unreviewed documents against each sale’s requirements.</p>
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
                  const media = primaryHorseMedia(horse, (gallery) => gallery.find(isHorsePhotoAsset));
                  const identity =
                    horse.registrationNumber || horse.aqhaNumber || horse.barnName || horse.location.barn;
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
                            {horse.sex}
                            {identity && (
                              <>
                                {' '}
                                · <bdi>{identity}</bdi>
                              </>
                            )}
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
                      {nextStep(horse)}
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
                  const primaryMedia = primaryHorseMedia(horse, (gallery) => gallery.find(isHorsePhotoAsset));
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
                            {horse.location.barn ? (
                              <>
                                {' '}
                                {horse.sex} · {horseAgeLabel(horse)} · {horse.location.barn}
                              </>
                            ) : (
                              <>
                                {horse.sex} · {horseAgeLabel(horse)}
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="horse-card__body">
                        <div className="hc-card-identifiers">
                          <span>
                            Registry <strong>{horse.aqhaNumber || horse.registrationNumber || 'Pending'}</strong>
                          </span>
                          <span>{saved ? 'Listing staged' : horse.owner}</span>
                        </div>
                        {nextStep(horse)}
                        <Link
                          to={`/horses/${horse.id}`}
                          className="hc-action hc-action--primary"
                          onClick={(event) => event.stopPropagation()}
                        >
                          Horse record <ChevronRight size={18} aria-hidden="true" />
                        </Link>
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
                    <th>Sale rules</th>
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
                      <td>{saleReadinessById.get(horse.id)?.summary ?? 'Set rules'}</td>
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
