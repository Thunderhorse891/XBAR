import { resolveDocumentHorseMatch } from '@/lib/xbarRuntime';
import { DocumentCamera } from '@/components/DocumentCamera';
import { HorseMediaPreview } from '@/components/HorseMediaPreview';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { buildHorseDocumentActions } from '@/lib/horseDocumentActions';
import '../styles/catalogDocuments.css';
import '../styles/workspaceDocuments.css';
import { WorkspaceWave } from '@/components/WorkspaceWave';
import { useDayKey } from '@/hooks/useDayKey';
import { useDocumentReviewSave } from '@/hooks/useDocumentReviewSave';
import { reviewFactRows, reviewSelectionCurrent } from '@/lib/documentFactReview';
import { recordHealthRows, summarizeRecords } from '@/lib/recordsHealth';
import { ArrowUpRight, Check, ChevronRight, ChevronDown, FileText, Upload } from 'lucide-react';
import { documentsForReview, documentShareStatus } from '@/features/documents/review';
import { getWorkspacePersistReceipt } from '@/lib/workspaceStorage';
import { isBuyerSafeDocumentType } from '../../api/_lib/packet-types.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { DocumentLibrary } from '@/components/DocumentLibrary';
import { inspectDocumentHorseIdentity } from '@/lib/ownershipDocumentReview';
import { ConfirmActionDialog } from '@/components/ConfirmActionDialog';
import { documentDuplicateNeedsReview } from '@/lib/documentDuplicates';
import { ContextMenu } from '@/components/ContextMenu';
import { billingPath, billingPathForTier } from '@/lib/billingRoutes';
import { openStoredFileInTab } from '@/lib/openStoredFile';
import { localFilesMayBeTemporary } from '@/lib/localFileVault';
import { hasStoredFile, storedFileLabel } from '@/lib/storedFiles';
import { formatDateTimeLabel } from '@/lib/format';
import { downloadLegalHtml, legalDocuments, openPrintableLegalDocument } from '@/lib/legalDocuments';
import { useUiStore } from '@/store/useUiStore';
import { useCloudStore } from '@/store/useCloudStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import { extractionProducedNothing, readableProcessingNote } from '@/lib/documentIntelligence';
import { buildHorseEnrichmentFromEntities, normalizeOwnershipRecord } from '@/store/xbarStoreLogic';
import type { DocumentRecord, DocumentSource, HorseRecord, SalePacketBuild } from '@/types/xbar';
import { documentIntakeDisclosure, documentSources } from '@/features/documents/constants';
import { useEffectiveSubscription } from '@/hooks/useOwnerPreview';
import { isNavigableFileUrl } from '@/lib/navigableFileUrl';
import { canPresentPurchaseFlow } from '@/lib/nativePlatform';
import {
  PIPELINE_STAGES,
  buildProofLinks,
  computeStageBuckets,
  computeStageCounts,
  stageFromParam,
  type PipelineStage,
} from '@/features/documents/pipeline';

const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const SHARED_ACCESS_PATH = '/shared-access';

type SurfaceId = 'review' | 'buyer' | 'intake' | 'batches' | 'duplicates' | 'processing' | 'proof';

function DocumentSection({
  title,
  description,
  action,
  children,
  onContextMenu,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children?: ReactNode;
  onContextMenu?: (event: MouseEvent) => void;
}) {
  return (
    <section className="cat-panel cd-section" onContextMenu={onContextMenu}>
      <div className="cd-line">
        <h2>{title}</h2>
        {action}
      </div>
      {description ? <p>{description}</p> : null}
      {children}
    </section>
  );
}

export default function Documents() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const storedDocuments = useXbarStore((state) => state.documents);
  const horses = useXbarStore((state) => state.horses);
  const documents = useMemo(() => documentsForReview(storedDocuments, horses), [storedDocuments, horses]);
  const dayKey = useDayKey();
  const intakeBatches = useXbarStore((state) => state.intakeBatches);
  const subscription = useEffectiveSubscription();
  const ownershipRecords = useXbarStore((state) => state.ownershipRecords);
  const salePacketBuilds = useXbarStore((state) => state.salePacketBuilds);
  const createDocumentIntake = useXbarStore((state) => state.createDocumentIntake);
  const intakeProgress = useXbarStore((state) => state.documentIntakeProgress);
  const reviewDocument = useXbarStore((state) => state.reviewDocument);
  const createHorseFromDocument = useXbarStore((state) => state.createHorseFromDocument);
  const discardDocument = useXbarStore((state) => state.discardDocument);
  const ensureOwnershipRecord = useXbarStore((state) => state.ensureOwnershipRecord);
  const linkOwnershipProof = useXbarStore((state) => state.linkOwnershipProof);
  const updateHorse = useXbarStore((state) => state.updateHorse);
  const pushToast = useUiStore((state) => state.pushToast);
  const canUploadDocuments = useCurrentRoleCapability('uploadDocuments');
  const canReviewDocuments = useCurrentRoleCapability('reviewDocuments');
  const canManageOwnership = useCurrentRoleCapability('manageOwnership');
  // Applying OCR facts writes to the horse record (updateHorse → editHorse),
  // so the action needs edit rights, not just document review rights.
  const canEditHorses = useCurrentRoleCapability('editHorse');
  const canCreateHorses = useCurrentRoleCapability('createHorse');
  const session = useCloudStore((state) => state.session);
  const workspaceProfile = useXbarStore((state) => state.workspaceProfile);
  const currentUserName =
    session?.user?.user_metadata?.full_name ||
    session?.user?.email?.split('@')[0] ||
    workspaceProfile.ranchManagerName ||
    workspaceProfile.defaultOwnerName ||
    'Ranch Staff';

  const [files, setFiles] = useState<File[]>([]);
  const [source, setSource] = useState<DocumentSource>('Bulk Intake');
  const requestedHorseId = searchParams.get('horse') ?? '';
  const fromHorseProfile = searchParams.get('from') === 'profile';
  const requestedHorse = horses.find((horse) => horse.id === requestedHorseId);
  const [horseId, setHorseId] = useState(requestedHorse?.id ?? '');
  useEffect(() => {
    setHorseId(requestedHorse?.id ?? '');
  }, [requestedHorseId, requestedHorse?.id]);
  const [duplicateReview, setDuplicateReview] = useState<{
    copy: DocumentRecord;
    original?: DocumentRecord;
    target: HorseRecord;
    scope: string;
  } | null>(null);
  const [uploadedBy, setUploadedBy] = useState(currentUserName);
  const [batchLabel, setBatchLabel] = useState('Live upload batch');
  const [approvedId, setApprovedId] = useState('');
  const documentPage = useRef<HTMLDivElement>(null);
  const activeReview = useRef<HTMLElement>(null);
  const approvalNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (approvedId) approvalNotice.current?.focus();
  }, [approvedId]);
  const [reviewError, setReviewError] = useState<{ id: string; message: string } | null>(null);
  const [selectedId, setSelectedId] = useState(searchParams.get('document') ?? '');
  const [receiptId, setReceiptId] = useState('');
  const [intakeOutcome, setIntakeOutcome] = useState<{ ok: boolean; message: string; warning?: boolean } | null>(null);
  useEffect(() => {
    setSelectedId(searchParams.get('document') ?? '');
    setApprovedId('');
    setReviewError(null);
  }, [searchParams]);
  const [createHorseFromBatch, setCreateHorseFromBatch] = useState(false);
  const selectUploadHorse = (nextHorseId: string) => {
    setHorseId(nextHorseId);
    setIntakeOutcome(null);
    if (nextHorseId) setCreateHorseFromBatch(false);
    // Contextual intake has one target: its banner, document scope, and saved
    // assignment must all follow an explicit change in the horse selector.
    if (searchParams.has('horse')) {
      const next = new URLSearchParams(searchParams);
      if (nextHorseId) next.set('horse', nextHorseId);
      else {
        next.delete('horse');
        next.delete('requirement');
        next.delete('from');
      }
      setSearchParams(next, { replace: true, preventScrollReset: true });
    }
  };
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const intakeScreenRef = useRef({ active: true, horseId: requestedHorseId });
  useEffect(() => {
    setIntakeOutcome(null);
    setReceiptId('');
    const screen = { active: true, horseId: requestedHorseId };
    intakeScreenRef.current = screen;
    return () => {
      screen.active = false;
    };
  }, [requestedHorseId]);
  const requestedDocumentAction = requestedHorse
    ? buildHorseDocumentActions(
        requestedHorse,
        documents,
        ownershipRecords.find((record) => record.horseId === requestedHorse.id),
      ).find((action) => action.key === searchParams.get('requirement'))
    : undefined;
  const [formErrors, setFormErrors] = useState<{ uploadedBy?: string; files?: string }>({});
  const { scope, saving, unconfirmed, saveReview } = useDocumentReviewSave(currentUserName);
  const [assignments, setAssignments] = useState<{ scope: string; values: Record<string, string> }>({
    scope,
    values: {},
  });
  const reviewAssignments: Record<string, string> = assignments.scope === scope ? assignments.values : {};
  const [proofSelections, setProofSelections] = useState<Record<string, string>>({});
  const [menuState, setMenuState] = useState<
    | { type: 'document'; documentId: string; x: number; y: number }
    | { type: 'surface'; surfaceId: SurfaceId; x: number; y: number }
    | null
  >(null);
  const [openingDocumentId, setOpeningDocumentId] = useState('');
  const [openingPacketId, setOpeningPacketId] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const uploadOpen = searchParams.get('upload') === '1';
  // ?stage= opens a named stage, e.g. Processing for an upload still being read.
  const requestedStage = stageFromParam(searchParams.get('stage'));
  // New rows arrive before the persistence receipt. Keep the intake stage in
  // place until that receipt resolves, including on an initially empty ranch.
  const overviewPath = !requestedStage && !uploadOpen && !requestedHorseId && !searchParams.has('document');
  const overview =
    overviewPath && documents.length > 0 && !isSubmitting && !intakeOutcome?.warning && intakeOutcome?.ok !== false;
  const filter = searchParams.get('filter');
  const list = filter === 'all' || filter === 'current' ? filter : 'review';
  const rows = useMemo(
    () => (overview ? recordHealthRows(horses, storedDocuments, dayKey) : []),
    [overview, horses, storedDocuments, dayKey],
  );
  const health = summarizeRecords(rows);
  const visibleRows = useMemo(() => {
    if (list === 'all') return [...rows.filter((row) => !row.current), ...rows.filter((row) => row.current)];
    return rows.filter((row) => row.current === (list === 'current'));
  }, [rows, list]);
  const horseNames = useMemo(() => new Map(horses.map((horse) => [horse.id, horse.name])), [horses]);
  const [activeStage, setActiveStage] = useState<PipelineStage>(
    uploadOpen ? 'Upload' : (requestedStage ?? (documents.length === 0 && canUploadDocuments ? 'Upload' : 'Review')),
  );
  const [allViews, setAllViews] = useState(false);
  const intakeStageRevision = useRef(0);
  const selectStage = (stage: PipelineStage) => {
    // Increment synchronously so an intake resolving in the next microtask
    // cannot override a newer choice, including leaving and returning to Upload.
    intakeStageRevision.current += 1;
    setActiveStage(stage);
    setReviewError(null);
    setApprovedId('');
    const next = new URLSearchParams(searchParams);
    next.delete('upload');
    next.delete('details');
    next.delete('document');
    if (next.get('from') === 'search') next.delete('from');
    next.set('stage', stage);
    setSearchParams(next, { replace: true, preventScrollReset: true });
  };

  useEffect(() => {
    intakeStageRevision.current += 1;
    if (uploadOpen) {
      setActiveStage('Upload');
    } else if (requestedStage) {
      setActiveStage(requestedStage);
    }
  }, [uploadOpen, requestedStage, overviewPath]);

  // Data arriving on the current route is not a stage selection and must not
  // cancel the upload's own navigation via intakeStageRevision.
  useEffect(() => {
    if (overview) setActiveStage('Review');
  }, [overview]);

  const scopedDocuments = useMemo(
    () =>
      requestedHorse
        ? documents.filter((document) => document.horseId === requestedHorse.id || !document.horseId)
        : documents,
    [documents, requestedHorse],
  );
  // Stage counts and visible rows share the same horse scope.
  const stageBuckets = useMemo(
    () => computeStageBuckets(scopedDocuments, horses, intakeBatches),
    [scopedDocuments, horses, intakeBatches],
  );
  const { queuedDocuments, reviewQueue, readyDocuments, proofDocuments, processingBatches } = stageBuckets;

  const reviewIds = useMemo(() => new Set(reviewQueue.map((row) => row.id)), [reviewQueue]);
  // Proof chain context: which documents already back an ownership requirement.
  const proofLinksByDocumentId = useMemo(() => buildProofLinks(ownershipRecords), [ownershipRecords]);
  const stageCounts: Record<PipelineStage, number> = computeStageCounts(scopedDocuments, stageBuckets);
  const targetHorse = horses.find((horse) => horse.id === horseId);
  const receiptDocuments = receiptId ? scopedDocuments.filter((record) => record.batchId === receiptId) : [];
  // A stale deep link must never offer another horse's file for approval.
  const reviewingReady =
    searchParams.get('details') === '1' && selectedId && requestedHorse
      ? readyDocuments.find((item) => item.id === selectedId && item.horseId === requestedHorse.id)
      : undefined;
  const pending =
    reviewingReady ??
    (selectedId
      ? reviewQueue.find((doc) => doc.id === selectedId)
      : (reviewQueue.find((item) => item.batchId === receiptId && documentDuplicateNeedsReview(item)) ??
        reviewQueue.find((item) => item.batchId === receiptId) ??
        reviewQueue.find(documentDuplicateNeedsReview) ??
        reviewQueue[0]));
  const approved = documents.find((doc) => doc.id === approvedId && doc.state === 'Ready');
  const chooseDocument = (id: string) => {
    setSelectedId(id);
    setReviewError(null);
    setApprovedId('');
    const next = new URLSearchParams(searchParams);
    if (id) next.set('document', id);
    else next.delete('document');
    next.set('stage', 'Review');
    next.delete('upload');
    setSearchParams(next, { replace: true, preventScrollReset: true });
  };

  // The workspace scrolls within main on phones. Focus the requested file only
  // after its identity is resolved, not the previously selected review.
  useEffect(() => {
    if ((activeStage === 'Library' || activeStage === 'Processing') && selectedId) {
      const target = documentPage.current?.querySelector<HTMLElement>('[aria-current="true"][tabindex="-1"]');
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    }
    if (activeStage === 'Review' && selectedId && selectedId === pending?.id && !approvedId) {
      activeReview.current?.focus({ preventScroll: true });
      activeReview.current?.scrollIntoView({ block: 'start' });
    }
  }, [activeStage, selectedId, pending?.id, approvedId, overview]);

  const applyExtractedFacts = (document: DocumentRecord) => {
    const targetId = reviewAssignments[document.id] ?? document.horseId ?? '';
    const targets = horses.filter((item) => item.id === targetId);
    const horse = targets.length === 1 ? targets[0] : undefined;
    const identityReview = horse && inspectDocumentHorseIdentity(document, horse);
    if (!horse || !identityReview || identityReview.conflictReason || identityReview.missingIdentityReason) {
      pushToast({
        title: identityReview?.missingIdentityReason ? 'Source identity missing' : 'Facts need review',
        message:
          identityReview?.conflictReason ||
          identityReview?.missingIdentityReason ||
          'Choose a horse that matches the original document before applying its facts.',
        tone: 'warning',
      });
      return;
    }
    // Re-read facts from the original. Legacy cached entities may contain fields
    // copied from a selected profile that never appeared in this source.
    const { patch, applied } = buildHorseEnrichmentFromEntities(identityReview.sourceEntities, horse);
    if (!applied.length) {
      pushToast({
        title: 'Nothing new to apply',
        message: `This file has no new values for the empty fields on ${horse.name}’s record.`,
        tone: 'info',
      });
      return;
    }
    const result = updateHorse(horse.id, patch);
    if (!result.ok) {
      pushToast({ title: 'Apply blocked', message: result.message, tone: 'error' });
      return;
    }
    return {
      id: horse.id,
      title: 'Facts applied to record',
      message: `${horse.name} · ${applied.join(', ')}.`,
      summary: `OCR facts accepted from "${document.title}": ${applied.join(', ')}`,
    };
  };

  const createHorseFromReview = (document: DocumentRecord) => {
    const result = createHorseFromDocument(document.id);
    if (!result.ok || !result.id) {
      pushToast({ title: 'Could not create horse', message: result.message, tone: 'error' });
      return;
    }
    const attached = horses.some((horse) => horse.id === result.id);
    return {
      id: result.id,
      title: attached ? 'Document attached' : 'Horse created',
      message: result.message,
      summary: attached
        ? `Attached "${document.title}" to an existing horse during review`
        : `Horse created from document "${document.title}" during review`,
    };
  };

  const menuDocument =
    menuState?.type === 'document' ? documents.find((document) => document.id === menuState.documentId) : undefined;
  const menuHorseId = menuDocument ? (reviewAssignments[menuDocument.id] ?? menuDocument.horseId) : undefined;

  const goToStage = (stage: PipelineStage) => {
    selectStage(stage);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const openSurfaceMenu = (surfaceId: SurfaceId, event: MouseEvent) => {
    event.preventDefault();
    setMenuState({ type: 'surface', surfaceId, x: event.clientX, y: event.clientY });
  };

  // Packets generated in the browser live in this device's vault, so their
  // address has to be created on demand — a `blob:` URL persisted at generation
  // time would already be dead by the time this list rendered it.
  const openPacket = async (packet: SalePacketBuild) => {
    setOpeningPacketId(packet.id);
    const result = await openStoredFileInTab(packet);
    setOpeningPacketId('');

    if (!result.ok) {
      pushToast({ title: 'Packet unavailable', message: result.message, tone: 'error' });
    }
  };

  const openDocument = async (
    document: Pick<DocumentRecord, 'id' | 'title' | 'fileUrl' | 'storagePath' | 'localFileKey'>,
  ) => {
    setOpeningDocumentId(document.id);
    const result = await openStoredFileInTab(document);
    setOpeningDocumentId('');

    if (!result.ok) {
      pushToast({ title: 'File unavailable', message: result.message, tone: 'error' });
    }
  };

  const approveDocument = (document: DocumentRecord, targetHorseId?: string, keepDuplicate = false) => {
    if (saving || unconfirmed(document.id) || document.state === 'Ready') return;
    const target = horses.find((horse) => horse.id === (targetHorseId ?? document.horseId));
    if (!target) {
      setReviewError({ id: document.id, message: 'Choose the horse first.' });
      return;
    }
    const original = storedDocuments.find((item) => item.id === document.id);
    if (!original) return;
    if (documentDuplicateNeedsReview(document) && !keepDuplicate) {
      setDuplicateReview({
        copy: original,
        original: storedDocuments.find((item) => item.id === original.duplicateOfId),
        target,
        scope,
      });
      return;
    }
    if (keepDuplicate && (!duplicateReview || !comparisonCurrent || !sameComparison())) {
      setDuplicateReview(null);
      return;
    }
    setDuplicateReview(null);
    void saveReview(
      original,
      target,
      () => {
        const result = reviewDocument(document.id, target.id, keepDuplicate);
        if (!result.ok) pushToast({ title: 'Approval blocked', message: result.message, tone: 'error' });
        if (!result.ok) {
          setReviewError({ id: document.id, message: result.message });
          return;
        }
        return {
          id: target.id,
          title: 'File approved',
          message: result.message,
          summary: 'Approved ' + document.title + ' for ' + target.name,
        };
      },
      true,
    ).then((confirmed) => {
      if (!confirmed) return;
      setDuplicateReview(null);
      setIntakeOutcome(null);
      setReviewError(null);
      setSelectedId('');
      setApprovedId(document.id);
    });
  };
  const archiveDocument = (id: string) => {
    if (saving || unconfirmed(id)) return;
    const result = discardDocument(id);
    if (result.ok) {
      setIntakeOutcome(null);
      chooseDocument('');
    } else setReviewError({ id, message: result.message });
    pushToast({
      title: result.ok ? 'Document archived' : 'Archive blocked',
      message: result.message,
      tone: result.ok ? 'warning' : 'error',
    });
  };
  // A comparison only describes the specific two files the reviewer saw.
  // A sync may replace either record without changing its identifier.
  function sameComparison() {
    if (!duplicateReview || scope !== duplicateReview.scope || !canReviewDocuments) return false;
    const { copy, original, target } = duplicateReview;
    const latest = useXbarStore.getState();
    return (
      reviewSelectionCurrent(latest, copy, target) &&
      latest.documents.find((item) => item.id === copy.duplicateOfId) === original &&
      (!copy.duplicateOfId ||
        Boolean(original && latest.documents.filter((item) => item.id === copy.duplicateOfId).length === 1)) &&
      (reviewAssignments[copy.id] ?? copy.horseId) === target.id
    );
  }
  const comparisonCurrent = sameComparison();
  const duplicateDocument = comparisonCurrent ? duplicateReview?.copy : undefined;
  const originalDocument = comparisonCurrent ? duplicateReview?.original : undefined;
  useEffect(() => {
    if (duplicateReview && !comparisonCurrent) {
      setDuplicateReview(null);
      if (duplicateReview.scope === scope)
        setReviewError({
          id: duplicateReview.copy.id,
          message: 'The file or horse changed. Compare the originals again.',
        });
    }
  }, [comparisonCurrent, duplicateReview, scope]);

  const menuItems = menuDocument
    ? [
        ...(hasStoredFile(menuDocument)
          ? [
              {
                id: 'open-file',
                label: 'Open file',
                onSelect: () => {
                  void openDocument(menuDocument);
                },
              },
            ]
          : []),
        ...(canReviewDocuments && menuDocument.state !== 'Ready' && !saving && !unconfirmed(menuDocument.id)
          ? [
              {
                id: 'approve',
                label: 'Approve document',
                onSelect: () => {
                  approveDocument(menuDocument, menuHorseId);
                },
              },
              {
                id: 'discard',
                label: 'Archive document',
                onSelect: () => archiveDocument(menuDocument.id),
                tone: 'danger' as const,
              },
            ]
          : []),
        ...(menuHorseId
          ? [
              {
                id: 'open-horse',
                label: 'Open horse profile',
                onSelect: () => navigate(`/horses/${menuHorseId}`),
              },
            ]
          : []),
      ]
    : menuState?.type === 'surface'
      ? [
          ...(menuState.surfaceId === 'review'
            ? [
                ...(reviewQueue[0] && hasStoredFile(reviewQueue[0])
                  ? [
                      {
                        id: 'open-next',
                        label: 'Open next file in queue',
                        onSelect: () => {
                          void openDocument(reviewQueue[0]);
                        },
                      },
                    ]
                  : []),
                {
                  id: 'go-upload-from-review',
                  label: 'Upload records',
                  onSelect: () => goToStage('Upload'),
                },
              ]
            : []),
          ...(menuState.surfaceId === 'buyer'
            ? [
                {
                  id: 'open-shared',
                  label: 'Shared Access (Sale Listings)',
                  onSelect: () => navigate(SHARED_ACCESS_PATH),
                },
                {
                  id: 'go-proof-from-buyer',
                  label: 'Ownership',
                  onSelect: () => goToStage('Proof'),
                },
              ]
            : []),
          ...(menuState.surfaceId === 'intake'
            ? [
                ...(canUploadDocuments
                  ? [
                      {
                        id: 'choose-files',
                        label: 'Choose files',
                        onSelect: () => fileInputRef.current?.click(),
                      },
                    ]
                  : []),
                {
                  id: 'go-processing-from-intake',
                  label: 'Go to Text extraction stage',
                  onSelect: () => goToStage('Processing'),
                },
                // Neutral navigation, but gated for the same reason as the
                // pitch above: a store build reaches billing from the nav, so
                // nothing is lost, and leaving one route ungated in this file
                // is how a real CTA slips back in beside it.
                ...(canPresentPurchaseFlow()
                  ? [
                      {
                        id: 'open-subscriptions',
                        label: 'Open Billing page',
                        onSelect: () => navigate(billingPath),
                      },
                    ]
                  : []),
              ]
            : []),
          ...(menuState.surfaceId === 'batches'
            ? [
                {
                  id: 'go-processing-from-batches',
                  label: 'Go to Text extraction stage',
                  onSelect: () => goToStage('Processing'),
                },
                {
                  id: 'go-review-from-batches',
                  label: 'Review documents',
                  onSelect: () => goToStage('Review'),
                },
              ]
            : []),
          ...(menuState.surfaceId === 'duplicates'
            ? [
                {
                  id: 'go-review-from-duplicates',
                  label: 'Review documents',
                  onSelect: () => goToStage('Review'),
                },
              ]
            : []),
          ...(menuState.surfaceId === 'processing'
            ? [
                {
                  id: 'go-upload-from-processing',
                  label: 'Upload records',
                  onSelect: () => goToStage('Upload'),
                },
                {
                  id: 'go-review-from-processing',
                  label: 'Review documents',
                  onSelect: () => goToStage('Review'),
                },
              ]
            : []),
          ...(menuState.surfaceId === 'proof'
            ? [
                {
                  id: 'open-ownership',
                  label: 'Open Ownership page',
                  onSelect: () => navigate('/ownership'),
                },
                {
                  id: 'go-share-from-proof',
                  label: 'Share',
                  onSelect: () => goToStage('Share'),
                },
              ]
            : []),
        ]
      : [];

  const handleIntake = async () => {
    if (submittingRef.current) return;
    const nextErrors: { uploadedBy?: string; files?: string } = {};
    if (!uploadedBy.trim()) {
      nextErrors.uploadedBy = 'Uploaded by is required.';
    }
    if (!files.length) {
      nextErrors.files = 'Select at least one file.';
    }

    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      return;
    }

    if (horseId && !targetHorse) {
      setIntakeOutcome({ ok: false, message: 'The selected horse is unavailable. Choose a horse before continuing.' });
      return;
    }
    const submissionScreen = intakeScreenRef.current;
    const submissionStageRevision = intakeStageRevision.current;
    submittingRef.current = true;
    setIsSubmitting(true);
    setIntakeOutcome(null);
    setReceiptId('');
    try {
      const before = getWorkspacePersistReceipt();
      const result = await createDocumentIntake({
        files,
        horseId: horseId || undefined,
        source,
        uploadedBy,
        label: batchLabel,
        createHorseFromBatch,
      });
      const receipt = getWorkspacePersistReceipt();
      const records =
        result.ok && result.id
          ? useXbarStore.getState().documents.filter((record) => record.batchId === result.id)
          : [];
      const saved = Boolean(
        result.ok &&
        receipt &&
        receipt !== before &&
        receipt.name === 'xbar-live-workspace' &&
        (await receipt.completed.catch(() => false)),
      );
      const incomplete = records.length !== files.length || records.some((record) => !hasStoredFile(record));
      const warning = result.ok && (!saved || incomplete);
      const message = [
        result.message,
        result.ok && !saved ? 'Device save not confirmed. Keep XBAR open and check storage before reloading.' : '',
        result.ok && incomplete ? 'Check the originals in Library before adding any missing files again.' : '',
        result.ok && saved && session ? 'Cloud sync runs separately.' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const heading = warning ? 'Check saved files' : result.ok ? 'Added to review queue' : 'Upload needs attention';
      // A completed intake must not navigate over a newer screen or horse selection.
      if (!submissionScreen.active || intakeScreenRef.current !== submissionScreen) {
        if (!intakeScreenRef.current.active) return;
        pushToast({ title: heading, message, tone: result.ok ? 'info' : 'error' });
        if (result.ok) {
          setFiles([]);
          if (fileInputRef.current) fileInputRef.current.value = '';
        }
        return;
      }
      setIntakeOutcome({ ok: result.ok, message, warning });
      setReceiptId(result.ok ? (result.id ?? '') : '');
      if (result.ok) {
        const createdHorseIds = result.createdHorseIds ?? [];
        setFiles([]);
        if (fileInputRef.current) fileInputRef.current.value = '';
        setBatchLabel('Live upload batch');
        setCreateHorseFromBatch(false);
        // Report completion and clear only successfully accepted files, but
        // let the user's newer stage selection win over automatic routing.
        if (intakeStageRevision.current !== submissionStageRevision) return;
        if (warning) return;
        if (result.duplicateCount || result.heldForReviewCount) {
          goToStage('Review');
        } else if (createdHorseIds.length === 1) {
          pushToast({ title: 'Horse created', message, tone: 'info' });
          navigate(`/horses/${createdHorseIds[0]}`);
        } else if (createdHorseIds.length > 1) {
          goToStage('Proof');
        } else {
          goToStage('Review');
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The document intake did not finish.';
      if (submissionScreen.active && intakeScreenRef.current === submissionScreen) {
        setIntakeOutcome({ ok: false, message });
      }
      pushToast({ title: 'Document intake interrupted', message, tone: 'error' });
    } finally {
      submittingRef.current = false;
      if (intakeScreenRef.current.active) setIsSubmitting(false);
    }
  };

  const handleCreateOwnershipRecord = (targetHorseId: string) => {
    const result = ensureOwnershipRecord(targetHorseId);
    pushToast({
      title: result.ok ? 'Ownership record ready' : 'Ownership record blocked',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
  };

  // Linking must never create a replacement if the displayed record disappeared.
  const handleLinkProof = (recordId: string, document: DocumentRecord) => {
    const requirementId = proofSelections[document.id];
    if (!requirementId) {
      pushToast({
        title: 'Pick a requirement',
        message: 'Choose which ownership requirement this document satisfies.',
        tone: 'warning',
      });
      return;
    }
    const result = linkOwnershipProof(recordId, requirementId, document.id);
    pushToast({
      title: result.ok ? 'Document linked' : 'Document link blocked',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
    if (result.ok) {
      setProofSelections((current) => ({ ...current, [document.id]: '' }));
    }
  };

  // Packet generation is the guided premium workflow (release gate, margin,
  // buyer capture, and buyer-folder logging) — see SalePacketWizard.

  const shareGroups = useMemo(() => {
    if (activeStage !== 'Share') return [];
    const byHorse = new Map<string, DocumentRecord[]>();
    for (const document of readyDocuments) {
      if (!document.horseId || documentShareStatus(document) !== 'Ready to Share') continue;
      const group = byHorse.get(document.horseId);
      if (group) group.push(document);
      else byHorse.set(document.horseId, [document]);
    }
    return horses.flatMap((horse) => {
      const linked = byHorse.get(horse.id);
      return linked ? [{ horse, documents: linked }] : [];
    });
  }, [activeStage, horses, readyDocuments]);
  const unassignedReadyDocuments =
    activeStage === 'Share' ? readyDocuments.filter((document) => !document.horseId) : [];
  const stages = PIPELINE_STAGES.map((stage) => ({
    ...stage,
    label: stage.id === 'Processing' ? 'Reading' : stage.label,
    count: ['Processing', 'Review', 'Library'].includes(stage.id) ? stageCounts[stage.id] : undefined,
  }));

  const primaryViews: PipelineStage[] = ['Upload', 'Review', 'Library'];
  const expanded = allViews || !primaryViews.includes(activeStage);
  const renderReview = (document: DocumentRecord) => {
    const targetId = reviewAssignments[document.id] ?? document.horseId ?? '';
    const selected = horses.find((item) => item.id === targetId);
    const approvedFile = document.state === 'Ready';
    const buyerType = isBuyerSafeDocumentType(document.type);
    const source = inspectDocumentHorseIdentity(document, selected);
    const original = storedDocuments.find((item) => item.id === document.id);
    const match =
      !document.horseId && canCreateHorses
        ? resolveDocumentHorseMatch(horses, document.title + ' ' + document.extractedTextPreview, source.sourceIdentity)
        : undefined;
    const existingMatch = match && !match.needsReview ? match.match?.horse : undefined;
    const blocker =
      source.conflictReason ||
      (Object.values(original?.entities ?? {}).some(Boolean) ? source.missingIdentityReason : undefined);
    const readName = source.sourceEntities.horseName?.trim().toLowerCase();
    const matches =
      canReviewDocuments && (!selected || blocker) && readName
        ? horses.filter(
            (horse) => !horse.archive && horse.id !== targetId && horse.name.trim().toLowerCase() === readName,
          )
        : [];
    const suggested =
      matches.length === 1 && !inspectDocumentHorseIdentity(document, matches[0]).conflictReason
        ? matches[0]
        : undefined;
    const assign = (id: string) => {
      setAssignments({ scope, values: { ...reviewAssignments, [document.id]: id } });
      setReviewError(null);
    };
    const locked = saving || unconfirmed(document.id);
    const showChanges =
      !locked &&
      canReviewDocuments &&
      canEditHorses &&
      selected &&
      !source.conflictReason &&
      !source.missingIdentityReason &&
      reviewSelectionCurrent({ documents: storedDocuments, horses }, original, selected);
    const columns = reviewFactRows(source.sourceEntities, showChanges ? selected : undefined);
    const additions = columns.filter((item) => item.addition).length;
    return (
      <article
        key={document.id}
        ref={activeReview}
        className="cat-panel cd-detail"
        role="group"
        tabIndex={0}
        aria-label={`${document.title} review actions`}
        onKeyDown={(event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            const bounds = event.currentTarget.getBoundingClientRect();
            setMenuState({ type: 'document', documentId: document.id, x: bounds.left + 32, y: bounds.top + 32 });
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenuState({ type: 'document', documentId: document.id, x: event.clientX, y: event.clientY });
        }}
      >
        <div className="cd-line cd-file-head">
          <div>
            <p className="cat-eyebrow">
              {document.type} · {storedFileLabel(document)}
            </p>
            <h2>{document.fileName || document.title}</h2>
            <p>
              {formatDateTimeLabel(document.uploadedAt)} · {document.source}
            </p>
          </div>
          {hasStoredFile(document) ? (
            <button
              type="button"
              className="cat-btn"
              onClick={() => void openDocument(document)}
              disabled={openingDocumentId === document.id}
            >
              {openingDocumentId === document.id ? 'Opening…' : 'Open file'}{' '}
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
          ) : (
            <p role="note">The original is missing. Upload a new copy before sharing.</p>
          )}
        </div>
        {document.batchReviewNote ? <p role="note">{document.batchReviewNote}</p> : null}
        {documentDuplicateNeedsReview(document) ? (
          <p role="note">{document.duplicateReason || 'Possible duplicate. Compare both files before approving.'}</p>
        ) : null}
        {extractionProducedNothing(document.processingNote) ? (
          <span>{document.type} · nothing could be read from this file</span>
        ) : null}
        {readableProcessingNote(document.processingNote) ? (
          <p role="note">
            {readableProcessingNote(document.processingNote)}
            {extractionProducedNothing(document.processingNote)
              ? ' Enter the details by hand below, or upload a clearer scan of the same document.'
              : ''}
          </p>
        ) : null}
        <div className="cd-assignment">
          {selected && (
            <div aria-hidden="true">
              <HorseMediaPreview
                {...primaryHorseMedia(selected)}
                name={selected.name}
                imageClassName="cd-portrait"
                fallbackClassName="cd-portrait"
                emptyLabel=""
              />
            </div>
          )}
          <label className="cd-field">
            <span>Assign horse</span>
            <select
              value={targetId}
              onChange={(event) => assign(event.target.value)}
              disabled={approvedFile || !canReviewDocuments || locked}
            >
              <option value="">Select horse</option>
              {horses.map((horse) => (
                <option key={horse.id} value={horse.id}>
                  {horse.name}
                  {horse.registrationNumber ? ` · ${horse.registrationNumber}` : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        {blocker || suggested ? (
          <div className="cd-conflict" role="status">
            {blocker ? (
              <>
                <strong>Check the horse before approval</strong>
                <p>{blocker}</p>
              </>
            ) : null}
            {suggested && (
              <button type="button" className="cat-btn" disabled={locked} onClick={() => assign(suggested.id)}>
                Select {suggested.name}
              </button>
            )}
          </div>
        ) : null}
        {columns.length ? (
          <section className="cd-facts">
            <h3>From the file</h3>
            {showChanges && (
              <p>
                {additions
                  ? `Review ${additions} ${additions === 1 ? 'addition' : 'additions'} for ${selected.name}.`
                  : `No empty fields to fill for ${selected.name}.`}{' '}
                Check against the original.
              </p>
            )}
            <dl>
              {columns.map(({ label, value, addition, existing }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    <span>{value}</span>
                    {showChanges && (
                      <small data-fill={addition ? true : undefined}>
                        {addition
                          ? 'Fill empty field'
                          : existing
                            ? existing === value
                              ? 'Already on record'
                              : `Keep ${existing} on record`
                            : 'File only'}
                      </small>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}
        {canReviewDocuments && canEditHorses && selected && columns.length > 0 && (additions > 0 || blocker) ? (
          <button
            className="cat-btn cat-primary cd-full"
            type="button"
            disabled={locked}
            onClick={() => void saveReview(original, selected, () => applyExtractedFacts(document))}
          >
            {blocker ? 'Check horse details' : 'Approve horse details'}
          </button>
        ) : null}
        {reviewError?.id === document.id ? <p role="alert">{reviewError.message}</p> : null}
        {saving && <p role="status">Saving on this device…</p>}
        {unconfirmed(document.id) && (
          <p role="alert">Keep XBAR open. Check device storage and the horse record before reloading.</p>
        )}
        {!canReviewDocuments ? (
          <p role="note">Only a document reviewer can approve this file.</p>
        ) : !canEditHorses && selected && columns.length > 0 ? (
          <p role="note">You can approve the file. A horse editor can add the details.</p>
        ) : !selected && !canCreateHorses ? (
          <p>Choose an existing horse.</p>
        ) : null}
        <div className="cd-actions">
          {!document.horseId && canCreateHorses ? (
            <button
              type="button"
              className={selected ? 'cat-btn' : 'cat-btn cat-primary'}
              disabled={locked}
              onClick={() => void saveReview(original, undefined, () => createHorseFromReview(document))}
            >
              {existingMatch ? 'Attach to ' + existingMatch.name : 'Create new horse'}
            </button>
          ) : null}
          {canReviewDocuments && selected && !approvedFile && (
            <button
              className={additions ? 'cat-btn' : 'cat-btn cat-primary'}
              type="button"
              onClick={() => approveDocument(document, targetId)}
              disabled={locked}
            >
              {documentDuplicateNeedsReview(document) ? 'Review duplicate' : 'Approve file'}
            </button>
          )}
          {selected && (
            <Link className="cat-btn" to={'/horses/' + encodeURIComponent(selected.id)}>
              Open horse
            </Link>
          )}
          {canReviewDocuments && !approvedFile && (
            <button className="cat-btn" type="button" disabled={locked} onClick={() => archiveDocument(document.id)}>
              Archive
            </button>
          )}
        </div>
        {canReviewDocuments && !approvedFile && selected && !blocker && (
          <p>
            {!buyerType
              ? 'Seller only.'
              : !hasStoredFile(document)
                ? 'Sharing needs the original file.'
                : 'File approval allows buyer selection. Nothing is sent.'}
          </p>
        )}
      </article>
    );
  };

  return (
    <div ref={documentPage} className="cat-page cat-docs xb-documents" data-overview={overview}>
      <header className="cat-header">
        <div>
          <h1 className="cat-title">Documents</h1>
          {overview ? (
            <p className="xb-record-total">
              {health.total} {health.total === 1 ? 'record' : 'records'} · {health.total - health.current} to review
            </p>
          ) : !requestedHorseId && documents.length ? (
            <Link className="xb-record-return" to="/documents" onClick={() => setIntakeOutcome(null)}>
              Records overview
            </Link>
          ) : null}
        </div>
        {overview && (
          <Link className="xb-library-shortcut" to="/documents?stage=Library">
            Library <ChevronRight size={15} aria-hidden />
          </Link>
        )}
        {!overview && activeStage !== 'Upload' && canUploadDocuments ? (
          <button
            type="button"
            className={`cat-btn ${activeStage === 'Review' && pending ? '' : 'cat-primary'}`}
            onClick={() => goToStage('Upload')}
          >
            <Upload size={17} aria-hidden="true" />
            Upload Records
          </button>
        ) : null}
      </header>
      {overview && (
        <section className="xb-inbox" aria-label="Records health">
          <div className="xb-facade xb-record-meter">
            <WorkspaceWave />
            <div>
              <b>Records health</b>
              <strong>{health.percent === null ? '—' : health.percent + '%'}</strong>
            </div>
            <div aria-hidden="true" className="xb-record-bar">
              <span style={{ width: (health.percent ?? 0) + '%' }} />
            </div>
            <p>
              {health.total
                ? `${health.current} of ${health.total} record${health.total === 1 ? '' : 's'} up to date`
                : 'No active records to score'}
            </p>
          </div>
          <div className="xb-record-filter" role="group" aria-label="Filter active records">
            {(
              [
                ['all', 'All'],
                ['review', 'To review'],
                ['current', 'Current'],
              ] as const
            ).map(([value, label]) => (
              <button
                type="button"
                key={value}
                aria-pressed={list === value}
                onClick={() => setSearchParams({ filter: value }, { replace: true, preventScrollReset: true })}
              >
                {label}
              </button>
            ))}
          </div>
          <h2>{list === 'all' ? 'All active records' : list === 'review' ? 'Needs attention' : 'Current records'}</h2>
          {!visibleRows.length ? (
            <p className="xb-record-empty">
              {!health.total
                ? 'Archived originals are in the library.'
                : list === 'review'
                  ? 'No active records need attention.'
                  : 'No records are current yet.'}
            </p>
          ) : null}
          {visibleRows.map(({ document: doc, current, reason, expiresOn }) => {
            const inReview = reviewIds.has(doc.id);
            const available = hasStoredFile(doc) && (!doc.fileUrl?.trim() || isNavigableFileUrl(doc.fileUrl));
            const needsFile = !available && canUploadDocuments;
            const horseName = horseNames.get(doc.horseId ?? '');
            const action = inReview
              ? canReviewDocuments
                ? 'Review'
                : 'View'
              : doc.state === 'Queued'
                ? 'Reading'
                : needsFile
                  ? 'Upload'
                  : available
                    ? 'Open'
                    : 'Library';
            return (
              <button
                type="button"
                className="xb-record-row"
                key={doc.id}
                disabled={openingDocumentId === doc.id}
                onClick={() => {
                  if (inReview) {
                    chooseDocument(doc.id);
                  } else if (doc.state === 'Queued') goToStage('Processing');
                  else if (needsFile)
                    navigate(
                      '/documents?stage=Upload' +
                        (horseName && doc.horseId ? '&from=profile&horse=' + encodeURIComponent(doc.horseId) : ''),
                    );
                  else if (available) void openDocument(doc);
                  else goToStage('Library');
                }}
              >
                <span className="xb-record-icon">
                  {current ? <Check size={18} aria-hidden /> : <FileText size={18} aria-hidden />}
                </span>
                <span className="xb-record-copy">
                  <b>{doc.title || doc.fileName || doc.type}</b>
                  <small>
                    {horseName ?? 'Unassigned'}
                    {reason && reason !== 'Needs review' ? ' · ' + reason : ''}
                    {!current && expiresOn ? ' · ' + shortDate.format(new Date(expiresOn + 'T12:00:00')) : ''}
                  </small>
                </span>
                {current ? (
                  <ChevronRight aria-hidden size={18} />
                ) : (
                  <span className="xb-record-action">{openingDocumentId === doc.id ? 'Opening…' : action}</span>
                )}
              </button>
            );
          })}
        </section>
      )}
      <div className="cd-nav" data-expanded={expanded}>
        <div
          className="cd-tabs"
          id="record-views"
          role="tablist"
          aria-label="Document views"
          onKeyDown={(event) => {
            const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
            if (!keys.includes(event.key)) return;
            event.preventDefault();
            const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')).filter(
              (tab) => tab.getClientRects().length > 0,
            );
            const current = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
            const index =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? tabs.length - 1
                  : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            tabs[index]?.click();
            tabs[index]?.focus();
          }}
        >
          {stages.map((stage) => (
            <button
              type="button"
              key={stage.id}
              role="tab"
              data-secondary={!primaryViews.includes(stage.id)}
              id={`cd-tab-${stage.id}`}
              aria-selected={activeStage === stage.id}
              aria-controls="cd-view"
              tabIndex={activeStage === stage.id ? 0 : -1}
              onClick={() => selectStage(stage.id)}
            >
              {stage.label}
              {stage.count !== undefined ? ` (${stage.count})` : ''}
            </button>
          ))}
        </div>
        {primaryViews.includes(activeStage) && (
          <button
            type="button"
            className="cd-more"
            aria-label={expanded ? 'Hide additional document views' : 'More document views'}
            aria-expanded={expanded}
            aria-controls="record-views"
            onClick={() => setAllViews((v) => !v)}
          >
            <ChevronDown size={18} aria-hidden />
          </button>
        )}
      </div>
      <div role="tabpanel" className="cd-view" id="cd-view" aria-labelledby={`cd-tab-${activeStage}`}>
        {requestedHorseId && !requestedHorse ? (
          <div className="cd-receipt" role="alert">
            The requested horse is unavailable. Check the horse before continuing.
          </div>
        ) : null}
        {requestedHorse && !reviewingReady ? (
          <div className="cd-context">
            <span>Documents for {requestedHorse.name} and unassigned uploads</span>
            <button
              className="cat-btn"
              onClick={() =>
                navigate(
                  fromHorseProfile
                    ? `/horses/${encodeURIComponent(requestedHorse.id)}`
                    : `/sale-packets?horse=${encodeURIComponent(requestedHorse.id)}&resume=1`,
                )
              }
            >
              {fromHorseProfile ? 'Back to horse' : 'Return to sale packet'}
            </button>
          </div>
        ) : null}
        {requestedDocumentAction ? (
          <div className="hc-upload-context" role="status">
            <strong>
              {uploadOpen ? `Upload ${requestedDocumentAction.label}` : requestedDocumentAction.action} for{' '}
              {requestedHorse?.name}
            </strong>
            <span>{requestedDocumentAction.detail}</span>
            {!uploadOpen && requestedDocumentAction.intent === 'view' ? (
              <button type="button" className="cat-btn" onClick={() => navigate(requestedDocumentAction.uploadPath)}>
                Upload replacement {requestedDocumentAction.label}
              </button>
            ) : null}
          </div>
        ) : null}
        {intakeOutcome ? (
          <div className="cd-receipt" role={intakeOutcome.ok && !intakeOutcome.warning ? 'status' : 'alert'}>
            <strong>
              {!intakeOutcome.ok
                ? 'Upload needs attention'
                : intakeOutcome.warning
                  ? 'Check saved files'
                  : 'Added to review queue'}
            </strong>
            {receiptDocuments.map((record) => (
              <span key={record.id}>
                {record.fileName || record.title} ·{' '}
                {horses.find((horse) => horse.id === record.horseId)?.name ?? 'Unassigned'} · {storedFileLabel(record)}
              </span>
            ))}
            <span>{intakeOutcome.message}</span>
            {localFilesMayBeTemporary() && receiptDocuments.some((record) => record.localFileKey) ? (
              <span>Keep your original. This browser may clear local files when you close it.</span>
            ) : null}
            {!intakeOutcome.ok ? <span>Your file selection is still here. Check it before retrying.</span> : null}
          </div>
        ) : null}
        {activeStage === 'Library' ? (
          <DocumentLibrary
            currentId={searchParams.get('from') === 'search' ? (searchParams.get('document') ?? '') : selectedId}
            onShowLibrary={
              searchParams.get('from') === 'search' ? () => navigate('/documents?stage=Library') : undefined
            }
            documents={scopedDocuments}
            horses={horses}
            openingDocumentId={openingDocumentId}
            onOpen={(document) => void openDocument(document)}
            onDetails={
              canEditHorses && canReviewDocuments
                ? (document) => {
                    navigate(
                      '/documents?stage=Review&details=1&document=' +
                        encodeURIComponent(document.id) +
                        '&horse=' +
                        encodeURIComponent(document.horseId ?? ''),
                    );
                  }
                : undefined
            }
            onReview={(document) => {
              const reviewHorseId = document.horseId || requestedHorse?.id;
              navigate(
                `/documents?stage=${document.state === 'Ready' ? 'Proof' : document.state === 'Queued' ? 'Processing' : 'Review'}&document=${encodeURIComponent(document.id)}${reviewHorseId ? `&horse=${encodeURIComponent(reviewHorseId)}` : ''}${fromHorseProfile ? '&from=profile' : ''}`,
              );
            }}
          />
        ) : null}

        {activeStage === 'Upload' ? (
          <>
            <section className="cat-panel cd-upload" onContextMenu={(event) => openSurfaceMenu('intake', event)}>
              <div className="cd-line">
                <h2>{scopedDocuments.length ? 'Upload records' : 'No documents yet'}</h2>
                <span>
                  {subscription.usage.storageUsedGb} / {subscription.usage.storageLimitGb} GB used
                </span>
              </div>
              {!canUploadDocuments ? <p role="note">Your role can view documents but cannot upload them.</p> : null}
              <fieldset id="documents-intake" disabled={isSubmitting || !canUploadDocuments}>
                <label className="cd-field">
                  <span>Attach to horse</span>
                  <select value={horseId} onChange={(event) => selectUploadHorse(event.target.value)}>
                    <option value="">Suggest a match for review</option>
                    {horses.map((horse) => (
                      <option key={horse.id} value={horse.id}>
                        {horse.name}
                        {horse.registrationNumber ? ` · ${horse.registrationNumber}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <DocumentCamera input={fileInputRef} disabled={isSubmitting} />
                <label className="cd-files">
                  <Upload size={24} aria-hidden="true" />
                  <strong>{files.length ? 'Change files' : 'Choose photos or files'}</strong>
                  <span>Registration papers, PDFs, TXT or CSV</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.txt,.csv,image/*"
                    aria-label="Files"
                    onChange={(event) => {
                      setFiles(Array.from(event.target.files ?? []));
                      setIntakeOutcome(null);
                      setFormErrors((current) => ({ ...current, files: undefined }));
                    }}
                  />
                </label>
                {formErrors.files ? <span role="alert">{formErrors.files}</span> : null}
                {files.length ? (
                  <ul className="cd-picked" aria-label="Selected files">
                    {files.map((file, i) => (
                      <li key={i}>
                        <FileText size={21} aria-hidden="true" />
                        <div>
                          <strong>{file.name}</strong>
                          <span>{targetHorse?.name ?? 'Match during review'}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {!horseId && canCreateHorses ? (
                  <div className="cd-line">
                    <span>For unmatched files</span>
                    <button
                      type="button"
                      className="cat-btn"
                      aria-pressed={createHorseFromBatch}
                      onClick={() => setCreateHorseFromBatch((current) => !current)}
                      disabled={!canUploadDocuments || !canCreateHorses || Boolean(horseId)}
                    >
                      {createHorseFromBatch ? 'Create horse profiles' : 'Review only'}
                    </button>
                  </div>
                ) : null}
                <details open={!uploadedBy.trim() || undefined}>
                  <summary>Upload details</summary>
                  <div className="cd-fields">
                    <label className="cd-field">
                      <span>Batch label</span>
                      <input value={batchLabel} onChange={(event) => setBatchLabel(event.target.value)} />
                    </label>
                    <label className="cd-field">
                      <span>Source</span>
                      <select value={source} onChange={(event) => setSource(event.target.value as DocumentSource)}>
                        {documentSources.map((item) => (
                          <option key={item} value={item}>
                            {item}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="cd-field">
                      <span>Uploaded by</span>
                      <input
                        value={uploadedBy}
                        onChange={(event) => {
                          setUploadedBy(event.target.value);
                          setFormErrors((current) => ({ ...current, uploadedBy: undefined }));
                        }}
                      />
                      {formErrors.uploadedBy ? <span role="alert">{formErrors.uploadedBy}</span> : null}
                    </label>
                  </div>
                </details>
              </fieldset>
              <p className="stack-item__copy">{documentIntakeDisclosure}</p>
              <div className="cd-submit">
                <button
                  className="cat-btn cat-primary"
                  type="button"
                  onClick={handleIntake}
                  disabled={
                    !canUploadDocuments || isSubmitting || !files.length || Boolean(requestedHorseId && !requestedHorse)
                  }
                >
                  {isSubmitting
                    ? 'Uploading…'
                    : intakeOutcome && !intakeOutcome.ok
                      ? 'Retry upload'
                      : 'Upload for Review'}
                </button>
                <span role="status">
                  {isSubmitting
                    ? intakeProgress
                      ? `Reading ${intakeProgress.processed} of ${intakeProgress.total} files. Keep this page open.`
                      : 'Saving records. Keep this page open.'
                    : ''}
                </span>
              </div>
            </section>
            <DocumentSection
              title="Recent uploads"

              onContextMenu={(event) => openSurfaceMenu('batches', event)}
            >
              {intakeBatches.length ? (
                <div id="documents-batches" className="stack-list">
                  {intakeBatches.map((batch) => (
                    <div
                      key={batch.id}
                      className="cd-item"
                      onContextMenu={(event) => openSurfaceMenu('batches', event)}
                    >
                      <div className="stack-item__top">
                        <div>
                          <div className="stack-item__title">{batch.label}</div>
                          <div className="stack-item__copy">
                            {batch.fileCount} files · {batch.source} · {formatDateTimeLabel(batch.receivedAt)}
                          </div>
                        </div>
                        <span>{batch.state}</span>
                      </div>
                      <div className="inline-metrics">
                        <span>
                          {batch.processedCount}/{batch.fileCount} logged
                        </span>
                        <span>{batch.matchedCount} matched</span>
                        <span>{batch.needsReviewCount} waiting</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p>No recent uploads.</p>
              )}
            </DocumentSection>
          </>
        ) : null}

        {activeStage === 'Processing' ? (
          <DocumentSection
            title="Reading files"
            description="Review extracted text against the original."

            onContextMenu={(event) => openSurfaceMenu('processing', event)}
          >
            {queuedDocuments.length || processingBatches.length ? (
              <div className="stack-list">
                {processingBatches.map((batch) => (
                  <div key={batch.id} className="cd-item">
                    <div className="stack-item__top">
                      <div>
                        <div className="stack-item__title">{batch.label}</div>
                        <div className="stack-item__copy">
                          Batch still processing · {batch.processedCount}/{batch.fileCount} files logged ·{' '}
                          {formatDateTimeLabel(batch.receivedAt)}
                        </div>
                      </div>
                      <span>{batch.state}</span>
                    </div>
                  </div>
                ))}
                {queuedDocuments.map((document) => {
                  const horse = horses.find((item) => item.id === document.horseId);
                  const entityRows = [
                    { label: 'Horse name', value: document.entities.horseName },
                    { label: 'Registration #', value: document.entities.registrationNumber },
                    { label: 'Owner', value: document.entities.ownerName },
                    { label: 'Exam date', value: document.entities.examDate },
                    { label: 'Veterinarian', value: document.entities.veterinarian },
                  ].filter((row) => Boolean(row.value));
                  return (
                    <div
                      key={document.id}
                      className="cd-item"
                      aria-current={document.id === selectedId || undefined}
                      tabIndex={document.id === selectedId ? -1 : undefined}
                    >
                      <div className="stack-item__top">
                        <div>
                          <div className="stack-item__title">{document.title}</div>
                          <div className="stack-item__copy">
                            {document.type} · {document.source} · {horse?.name ?? 'No horse match yet'}
                          </div>
                        </div>
                        <span>Reading text</span>
                      </div>
                      {entityRows.length ? (
                        <div className="inline-metrics">
                          {entityRows.map((row) => (
                            <span key={row.label}>
                              {row.label}: {row.value}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="stack-item__copy">
                          No fields extracted yet — this file is still in the OCR queue.
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <DocumentSection
                title="Nothing is processing"
                description="New uploads will appear here."
                action={
                  <button className="cat-btn" type="button" onClick={() => goToStage('Upload')}>
                    Upload records
                  </button>
                }
              />
            )}
          </DocumentSection>
        ) : null}

        {activeStage === 'Review' && saving && !pending && <p role="status">Saving on this device…</p>}
        {activeStage === 'Review' &&
        (!overview ||
          approved ||
          (list === 'review' && pending && visibleRows.some((row) => row.document.id === pending.id))) ? (
          <>
            {approved ? (
              <div role="status" className="cd-receipt cd-approved" tabIndex={-1} ref={approvalNotice}>
                <div>
                  <strong>
                    <Check aria-hidden="true" size={18} /> {approved.fileName || approved.title} approved
                  </strong>
                  <span>
                    {horses.find((horse) => horse.id === approved.horseId)?.name} · {documentShareStatus(approved)}
                  </span>
                </div>
                {approved.horseId && canReviewDocuments && canEditHorses && (
                  <Link
                    className="cat-btn"
                    to={
                      '/documents?stage=Review&details=1&document=' +
                      encodeURIComponent(approved.id) +
                      '&horse=' +
                      encodeURIComponent(approved.horseId)
                    }
                  >
                    Review horse details
                  </Link>
                )}
                {pending ? (
                  <button
                    type="button"
                    className="cat-btn"
                    onClick={() => {
                      chooseDocument(pending.id);
                      activeReview.current?.focus({ preventScroll: true });
                      activeReview.current?.scrollIntoView({ block: 'start' });
                    }}
                  >
                    Next record <ChevronRight size={16} aria-hidden />
                  </button>
                ) : null}
                {approved.horseId && documentShareStatus(approved) === 'Ready to Share' ? (
                  <Link className="cat-btn" to={`/sale-packets?horse=${encodeURIComponent(approved.horseId)}`}>
                    Buyer Packet <ArrowUpRight size={18} aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
            ) : null}
            {pending ? (
              <div id="documents-review" className="cd-review">
                {!overview && !reviewingReady && (
                  <section
                    className="cd-queue"
                    aria-label="Records awaiting review"
                    onContextMenu={(event) => openSurfaceMenu('review', event)}
                  >
                    <h2>
                      Needs Review <span>{reviewQueue.length}</span>
                    </h2>
                    <div className="cd-rows">
                      {reviewQueue.map((item) => {
                        const selected = pending.id === item.id;
                        return (
                          <div
                            key={item.id}
                            role={selected ? undefined : 'group'}
                            aria-label={selected ? undefined : `${item.title} review actions`}
                          >
                            <button
                              type="button"
                              aria-current={selected ? 'true' : undefined}
                              onClick={() => chooseDocument(item.id)}
                            >
                              <FileText size={20} aria-hidden="true" />
                              <span>
                                <strong>{item.fileName || item.title}</strong>
                                <small>{horses.find((horse) => horse.id === item.horseId)?.name ?? 'Unassigned'}</small>
                              </span>
                              <ChevronRight size={18} aria-hidden="true" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    {reviewQueue.length > 1 ? (
                      <label className="cd-field cd-switch">
                        <span>Record to review</span>
                        <select value={pending.id} onChange={(event) => chooseDocument(event.target.value)}>
                          {reviewQueue.map((item, i) => (
                            <option key={item.id} value={item.id}>
                              {i + 1} of {reviewQueue.length} · {item.fileName || item.title}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </section>
                )}
                {renderReview(pending)}
              </div>
            ) : (
              <div className="cat-panel cd-empty">
                {!saving && !approved && (
                  <h2>{selectedId ? 'This file is no longer in the review queue' : 'Review queue is clear'}</h2>
                )}
                {selectedId && reviewQueue.length ? (
                  <button type="button" className="cat-btn" onClick={() => goToStage('Review')}>
                    Review remaining records
                  </button>
                ) : null}
                {scopedDocuments.length ? (
                  <button type="button" className="cat-btn" onClick={() => goToStage('Library')}>
                    View library
                  </button>
                ) : null}
              </div>
            )}
          </>
        ) : null}

        {activeStage === 'Proof' ? (
          <DocumentSection
            title="Ownership"
            description={
              canManageOwnership
                ? 'Attach approved documents to the horse ownership record.'
                : 'Only an admin can create ownership records or link documents.'
            }
            onContextMenu={(event) => openSurfaceMenu('proof', event)}
          >
            {proofDocuments.length ? (
              <div className="stack-list">
                {proofDocuments.map((document) => {
                  const horse = horses.find((item) => item.id === document.horseId);
                  const record = ownershipRecords.find((item) => item.horseId === document.horseId);
                  const normalized = record ? normalizeOwnershipRecord(record, storedDocuments, horse) : undefined;
                  const requirements = normalized?.proofRequirements ?? [];
                  const linkedLabels = proofLinksByDocumentId.get(document.id) ?? [];
                  return (
                    <div key={document.id} className="cd-item">
                      <div className="stack-item__top">
                        <div>
                          <div className="stack-item__title">{document.title}</div>
                          <div className="stack-item__copy">
                            {document.type} · {horse?.name ?? 'Unknown horse'} · approved{' '}
                            {formatDateTimeLabel(document.uploadedAt)}
                          </div>
                        </div>
                        <div className="inline-actions inline-actions--card">
                          {linkedLabels.length ? (
                            linkedLabels.map((label) => <span key={label}>Linked: {label}</span>)
                          ) : (
                            <span>Not linked yet</span>
                          )}
                        </div>
                      </div>
                      {canManageOwnership && record && normalized ? (
                        <div className="inline-actions">
                          <label className="field-stack">
                            <span className="field-label">Use for ownership record</span>
                            <select
                              className="cd-select"
                              value={proofSelections[document.id] ?? ''}
                              onChange={(event) =>
                                setProofSelections((current) => ({ ...current, [document.id]: event.target.value }))
                              }
                            >
                              <option value="">Select ownership requirement</option>
                              {requirements.map((requirement) => (
                                <option key={requirement.id} value={requirement.id}>
                                  {requirement.label} — {requirement.status}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            className="cat-btn"
                            type="button"
                            onClick={() => handleLinkProof(record.id, document)}
                            disabled={!proofSelections[document.id]}
                          >
                            Link document
                          </button>
                        </div>
                      ) : !record ? (
                        <div className="inline-actions">
                          <span className="stack-item__copy">
                            No ownership record exists for {horse?.name ?? 'this horse'} yet.
                          </span>
                          {canManageOwnership && (
                            <button
                              className="cat-btn"
                              type="button"
                              onClick={() => document.horseId && handleCreateOwnershipRecord(document.horseId)}
                            >
                              Create ownership record
                            </button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : (
              <DocumentSection
                title="No approved documents ready for ownership"
                description="Approve a file and match it to a horse first."
                action={
                  <button className="cat-btn" type="button" onClick={() => goToStage('Review')}>
                    Review documents
                  </button>
                }
              />
            )}
          </DocumentSection>
        ) : null}

        {activeStage === 'Share' ? (
          <>
            <DocumentSection
              title="Buyer packets"

              action={
                <button className="cat-btn" type="button" onClick={() => navigate(SHARED_ACCESS_PATH)}>
                  Shared Access
                </button>
              }

              onContextMenu={(event) => openSurfaceMenu('buyer', event)}
            >
              {subscription.tier === 'Starter' ? (
                <p className="panel__description" style={{ marginBottom: 12 }}>
                  Starter records the packet build. Upgrading to Professional unlocks the watermarked PDF and Buyer
                  follow-up.{' '}
                  {canPresentPurchaseFlow() ? (
                    <button
                      className="cat-btn"
                      type="button"
                      onClick={() => navigate(billingPathForTier('Professional'))}
                    >
                      View Billing
                    </button>
                  ) : null}
                </p>
              ) : null}
              {shareGroups.length ? (
                <div className="stack-list">
                  {shareGroups.map((group) => (
                    <div key={group.horse.id} className="cd-item">
                      <div className="stack-item__top">
                        <div>
                          <div className="stack-item__title">{group.horse.name}</div>
                          <div className="stack-item__copy">
                            {group.documents.length} approved {group.documents.length === 1 ? 'document' : 'documents'}:{' '}
                            {group.documents.map((document) => document.title).join(', ')}
                          </div>
                        </div>
                        <button
                          className="cat-btn"
                          type="button"
                          onClick={() => navigate(`/sale-packets?horse=${encodeURIComponent(group.horse.id)}`)}
                        >
                          Preview Buyer Packet
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <DocumentSection
                  title="No documents ready to share"
                  description="Approve a file and match it to a horse first."
                  action={
                    <button className="cat-btn" type="button" onClick={() => goToStage('Review')}>
                      Review documents
                    </button>
                  }
                />
              )}
              {unassignedReadyDocuments.length ? (
                <p className="panel__description" style={{ marginTop: 12, marginBottom: 0 }}>
                  {unassignedReadyDocuments.length} approved{' '}
                  {unassignedReadyDocuments.length === 1 ? 'document is' : 'documents are'} not matched to a horse and
                  cannot join a packet yet.
                </p>
              ) : null}
            </DocumentSection>

            <DocumentSection title="Generated packets">
              {salePacketBuilds.length ? (
                <div className="stack-list">
                  {salePacketBuilds.map((packet) => {
                    const horse = horses.find((item) => item.id === packet.horseId);
                    return (
                      <div key={packet.id} className="cd-item">
                        <div className="stack-item__top">
                          <div>
                            <div className="stack-item__title">
                              {horse?.name ?? 'Unknown horse'} · {packet.fileName ?? 'Sale packet'}
                            </div>
                            <div className="stack-item__copy">
                              {packet.documentIds.length} documents · watermark "{packet.watermark}" ·{' '}
                              {formatDateTimeLabel(packet.createdAt)} by {packet.createdBy}
                            </div>
                          </div>
                          <div className="inline-actions" style={{ alignItems: 'center' }}>
                            {/* Scheme-checked: a packet record can arrive in an imported backup, and
                              a `javascript:` href navigates this origin when the link is clicked. */}
                            {isNavigableFileUrl(packet.downloadUrl) ? (
                              <a className="cat-btn" href={packet.downloadUrl} target="_blank" rel="noreferrer">
                                Download PDF
                              </a>
                            ) : packet.localFileKey ? (
                              <button
                                className="cat-btn"
                                type="button"
                                onClick={() => void openPacket(packet)}
                                disabled={openingPacketId === packet.id}
                              >
                                {openingPacketId === packet.id ? 'Opening...' : 'Open packet'}
                              </button>
                            ) : null}
                            <span>{packet.status}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <DocumentSection title="No sale packets yet" />
              )}
            </DocumentSection>

            <DocumentSection title="Terms and policies">
              <div className="stack-list">
                {legalDocuments.map((legalDoc) => (
                  <div key={legalDoc.id} className="cd-item">
                    <div className="stack-item__top">
                      <div>
                        <div className="stack-item__title">{legalDoc.shortTitle}</div>
                        <div className="stack-item__copy">{legalDoc.purpose}</div>
                      </div>
                      <div className="inline-actions">
                        <button
                          className="cat-btn"
                          type="button"
                          onClick={() => {
                            const opened = openPrintableLegalDocument(legalDoc);
                            pushToast({
                              title: opened ? 'Legal document opened' : 'Preview blocked',
                              message: opened
                                ? `${legalDoc.shortTitle} opened in a printable PDF-ready tab.`
                                : 'Allow popups to preview and print the legal document.',
                              tone: opened ? 'success' : 'error',
                            });
                          }}
                        >
                          Preview / print
                        </button>
                        <button
                          className="cat-btn"
                          type="button"
                          onClick={() => {
                            // The toast used to fire regardless of whether a file
                            // appeared. In a store build none does -- WKWebView
                            // ignores an anchor's download attribute -- so the
                            // customer was told the export worked and then could
                            // not find it.
                            void downloadLegalHtml(legalDoc).then((saved) => {
                              pushToast(
                                saved.ok
                                  ? {
                                      title: 'Legal document exported',
                                      message: `${legalDoc.shortTitle} downloaded as a print-ready file.`,
                                      tone: 'success',
                                    }
                                  : {
                                      title: 'Legal document was not saved',
                                      message: saved.reason,
                                      tone: 'warning',
                                    },
                              );
                            });
                          }}
                        >
                          Download
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </DocumentSection>
          </>
        ) : null}
      </div>
      <ConfirmActionDialog
        open={Boolean(duplicateReview && duplicateDocument)}
        tone="legal"
        title="Review possible duplicate"
        consequences={[
          duplicateDocument?.duplicateReason || 'A related document is already on file.',
          'Keeping a copy preserves both files. You can cancel and archive the extra from the review queue.',
        ]}
        proofSummary={
          <div className="inline-actions">
            {duplicateDocument ? (
              <button className="button button--ghost" onClick={() => void openDocument(duplicateDocument)}>
                Open new file
              </button>
            ) : null}
            {originalDocument ? (
              <button className="button button--ghost" onClick={() => void openDocument(originalDocument)}>
                Open existing file
              </button>
            ) : null}
          </div>
        }
        acknowledgements={['I compared the files and want to keep this copy attached to the selected horse.']}
        confirmLabel="Keep copy and approve"
        onConfirm={() => {
          if (duplicateDocument) approveDocument(duplicateDocument, duplicateReview?.target.id, true);
        }}
        onCancel={() => setDuplicateReview(null)}
      />
      <ContextMenu
        open={Boolean(menuItems.length)}
        x={menuState?.x ?? 0}
        y={menuState?.y ?? 0}
        items={menuItems}
        onClose={() => setMenuState(null)}
      />
    </div>
  );
}
