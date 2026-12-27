import { buildHorseDocumentActions } from '@/lib/horseDocumentActions';
import './horseActionFlows.css';
import './documents.css';
import {
  ArrowUpRight,
  ChevronDown,
  FileText,
  LockKeyhole,
  Plus,
  X,
  FileCheck2,
  FileUp,
  FolderOpen,
  ListChecks,
  ScanText,
  Share2,
  ToggleLeft,
  ToggleRight,
  UploadCloud,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { DocumentEvidence } from '@/components/DocumentEvidence';
import { identifierOnAnotherHorse } from '@/lib/xbarRuntime';
import { documentDateSourceKey } from '@/lib/documentDateReview';
import type { HorseRecord, ReviewedDates } from '@/types/xbar';
import { DocumentUploadStatus } from '@/components/DocumentUploadStatus';
import type { ActionResult } from '@/store/xbarStoreTypes';
import { DocumentLibrary } from '@/components/DocumentLibrary';
import {
  documentWithFreshSource,
  documentIdentityCacheNeedsReview,
  inspectDocumentHorseIdentity,
} from '@/lib/ownershipDocumentReview';
import { ConfirmActionDialog } from '@/components/ConfirmActionDialog';
import { documentDuplicateNeedsReview } from '@/lib/documentDuplicates';
import { ContextMenu } from '@/components/ContextMenu';
import { Panel, Pill } from '@/components/app-ui';
import { EmptyState } from '@/components/EmptyState';
import { SalePacketWizard } from '@/components/SalePacketWizard';
import { billingPath, billingPathForTier } from '@/lib/billingRoutes';
import { openStoredFileInTab } from '@/lib/openStoredFile';
import { hasStoredFile, storedFileLabel } from '@/lib/storedFiles';
import { formatDateTimeLabel } from '@/lib/format';
import { downloadLegalHtml, legalDocuments, openPrintableLegalDocument } from '@/lib/legalDocuments';
import { buildDocumentTrustProfile } from '@/lib/xbarPhaseTwo';
import { useUiStore } from '@/store/useUiStore';
import { useCloudStore } from '@/store/useCloudStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import { extractionProducedNothing, readableProcessingNote } from '@/lib/documentIntelligence';
import { buildHorseEnrichmentFromEntities, normalizeOwnershipRecord } from '@/store/xbarStoreLogic';
import type { DocumentRecord, DocumentSource, SalePacketBuild } from '@/types/xbar';
import { documentIntakeDisclosure, documentSources } from '@/features/documents/constants';
import { useEffectiveSubscription } from '@/hooks/useOwnerPreview';
import { isNavigableFileUrl } from '@/lib/navigableFileUrl';
import { canPresentPurchaseFlow } from '@/lib/nativePlatform';
import {
  PIPELINE_STAGES,
  buildProofLinks,
  computeHeroStatus,
  computeStageBuckets,
  computeStageCounts,
  stageFromParam,
  type PipelineStage,
} from '@/features/documents/pipeline';

const SHARED_ACCESS_PATH = '/shared-access';
const stageIcons = {
  Upload: FileUp,
  Processing: ScanText,
  Review: ListChecks,
  Proof: FileCheck2,
  Share: Share2,
  Library: FolderOpen,
};

type SurfaceId = 'review' | 'buyer' | 'intake' | 'batches' | 'duplicates' | 'processing' | 'proof';

export default function Documents() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const storedDocuments = useXbarStore((state) => state.documents);
  const horses = useXbarStore((state) => state.horses);
  // Display the same source-read identities and facts used by review actions.
  // Keep obsolete cache values in storage, outside the current review view.
  const documents = useMemo(
    () =>
      storedDocuments.map((document) => {
        const source = documentWithFreshSource(document);
        // An old operational warning still needs explicit approval before proof
        // attestation; a fresh ambiguity also belongs in review.
        return document.state === 'Ready' &&
          (document.identityReviewRequired ||
            source.identityReviewRequired ||
            documentIdentityCacheNeedsReview(
              document,
              horses.find((horse) => horse.id === document.horseId),
            ))
          ? { ...source, state: 'Needs Review' as const }
          : source;
      }),
    [storedDocuments, horses],
  );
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
  const recordAuditEvent = useXbarStore((state) => state.recordAuditEvent);
  const pushToast = useUiStore((state) => state.pushToast);
  const canUploadDocuments = useCurrentRoleCapability('uploadDocuments');
  const canReviewDocuments = useCurrentRoleCapability('reviewDocuments');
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
  const fromHome = searchParams.get('from') === 'home';
  const requestedHorse = horses.find((horse) => horse.id === requestedHorseId);
  const [horseId, setHorseId] = useState(requestedHorse?.id ?? '');
  useEffect(() => {
    setHorseId(requestedHorse?.id ?? '');
  }, [requestedHorseId, requestedHorse?.id]);
  const [duplicateReview, setDuplicateReview] = useState<{ documentId: string; horseId?: string } | null>(null);
  const [uploadedBy, setUploadedBy] = useState(currentUserName);
  const [batchLabel, setBatchLabel] = useState('Live upload batch');
  const [packetBuildingHorseId, setPacketBuildingHorseId] = useState('');
  const [createHorseFromBatch, setCreateHorseFromBatch] = useState(false);
  const selectUploadHorse = (nextHorseId: string) => {
    setHorseId(nextHorseId);
    if (nextHorseId) setCreateHorseFromBatch(false);
    // Contextual intake has one target: its banner, document scope, and saved
    // assignment must all follow an explicit change in the horse selector.
    if (searchParams.has('horse')) {
      const next = new URLSearchParams(searchParams);
      if (nextHorseId) next.set('horse', nextHorseId);
      else {
        next.delete('horse');
        next.delete('requirement');
        if (!fromHome) next.delete('from');
      }
      setSearchParams(next, { replace: true, preventScrollReset: true });
    }
  };
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const intakeScreenRef = useRef({ active: true, query: searchParams.toString() });
  useEffect(() => {
    const screen = { active: true, query: searchParams.toString() };
    intakeScreenRef.current = screen;
    return () => {
      screen.active = false;
    };
  }, [searchParams]);
  const [intakeOutcome, setIntakeOutcome] = useState<ActionResult | null>(null);
  useEffect(() => {
    if (intakeProgress?.retryKey) setIntakeOutcome(null);
  }, [intakeProgress?.retryKey]);
  const requestedDocumentAction = requestedHorse
    ? buildHorseDocumentActions(
        requestedHorse,
        documents,
        ownershipRecords.find((record) => record.horseId === requestedHorse.id),
      ).find((action) => action.key === searchParams.get('requirement'))
    : undefined;
  const [formErrors, setFormErrors] = useState<{ uploadedBy?: string; files?: string }>({});
  const [dateEdits, setDateEdits] = useState<Record<string, ReviewedDates>>({});
  const [reviewAssignments, setReviewAssignments] = useState<Record<string, string>>({});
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
  const [activeStage, setActiveStage] = useState<PipelineStage>(
    uploadOpen ? 'Upload' : (requestedStage ?? (documents.length === 0 && canUploadDocuments ? 'Upload' : 'Review')),
  );
  // A library search and the next-review button must land on the chosen
  // record, even when several records for that horse are waiting.
  const [focusRecord, setFocusRecord] = useState<string>();
  const focusTarget = useRef<HTMLElement | null>(null);
  const dateTarget = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!focusRecord) return;
    const row = dateTarget.current?.dataset.record === focusRecord ? dateTarget.current : focusTarget.current;
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'center' });
    setFocusRecord(undefined);
  }, [focusRecord]);
  const intakeStageRevision = useRef(0);
  const selectStage = (stage: PipelineStage) => {
    // Increment synchronously so an intake resolving in the next microtask
    // cannot override a newer choice, including leaving and returning to Upload.
    intakeStageRevision.current += 1;
    setActiveStage(stage);
  };

  useEffect(() => {
    if (uploadOpen) {
      setActiveStage('Upload');
    } else if (requestedStage) {
      setActiveStage(requestedStage);
    }
  }, [uploadOpen, requestedStage]);

  const scopedDocuments = useMemo(
    () =>
      requestedHorse
        ? documents.filter((document) => document.horseId === requestedHorse.id || !document.horseId)
        : documents,
    [documents, requestedHorse],
  );
  // Wait for the scoped document to load before focusing a dashboard link.
  // Never widen a horse filter or move focus again on unrelated store changes.
  const recordParam = searchParams.get('record');
  const linkedRecord =
    recordParam && !uploadOpen && (!requestedHorseId || requestedHorse)
      ? scopedDocuments.find((record) => record.id === recordParam)
      : undefined;
  const linkedRecordId = linkedRecord?.id;
  const dateHorse =
    linkedRecord?.state === 'Ready' && linkedRecord.horseId
      ? horses.find((horse) => horse.id === linkedRecord.horseId && !horse.archive)
      : undefined;
  const workspaceId = useCloudStore((state) => state.workspaceId);
  useEffect(() => {
    if (requestedStage && linkedRecordId) {
      setActiveStage(requestedStage);
      setFocusRecord(linkedRecordId);
    }
  }, [requestedStage, linkedRecordId]);
  // Stage counts and visible rows share the same horse scope.
  const stageBuckets = useMemo(
    () => computeStageBuckets(scopedDocuments, horses, intakeBatches),
    [scopedDocuments, horses, intakeBatches],
  );
  const {
    queuedDocuments,
    reviewQueue,
    readyDocuments,
    proofDocuments,
    duplicates,
    buyerSafeDocuments,
    processingBatches,
  } = stageBuckets;

  // Proof chain context: which documents already back an ownership requirement.
  const proofLinksByDocumentId = useMemo(() => buildProofLinks(ownershipRecords), [ownershipRecords]);
  const proofLinkedCount = scopedDocuments.filter((document) => proofLinksByDocumentId.has(document.id)).length;

  const stageCounts: Record<PipelineStage, number> = computeStageCounts(scopedDocuments, stageBuckets);

  const heroStatus = scopedDocuments.length
    ? computeHeroStatus(stageBuckets)
    : { label: 'No documents yet', tone: 'blue' as const };

  // Point to a real in-scope record. Never confirm or assign a match here.
  const nextReview =
    reviewQueue.find((doc) => doc.identityReviewRequired || doc.batchReviewNote) ??
    reviewQueue.find(documentDuplicateNeedsReview) ??
    reviewQueue.find((doc) => !doc.horseId) ??
    reviewQueue[0];
  const nextReason =
    nextReview?.identityReviewRequired || nextReview?.batchReviewNote
      ? 'Check identity'
      : nextReview && documentDuplicateNeedsReview(nextReview)
        ? 'Compare copies'
        : nextReview?.horseId
          ? 'Check original'
          : 'Match horse';
  const openRecord = (document: DocumentRecord) => {
    const stage =
      document.state === 'Ready' && document.horseId ? 'Proof' : document.state === 'Queued' ? 'Processing' : 'Review';
    const reviewHorseId = document.horseId || requestedHorse?.id;
    selectStage(stage);
    // A pending batch belongs to the selection the seller made. Looking up
    // another original cannot silently retarget those files to another horse.
    setFocusRecord(document.id);
    if (files.length || isSubmitting) return;
    navigate(
      `/documents?stage=${stage}&record=${encodeURIComponent(document.id)}${reviewHorseId ? `&horse=${encodeURIComponent(reviewHorseId)}` : ''}${fromHome ? '&from=home' : fromHorseProfile ? '&from=profile' : ''}`,
      { preventScrollReset: true },
    );
  };

  const applyExtractedFacts = (document: DocumentRecord) => {
    const targetId = reviewAssignments[document.id] ?? document.horseId ?? '';
    const horse = horses.find((item) => item.id === targetId);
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
    const sharedIdentifier = identifierOnAnotherHorse(horses, identityReview.sourceEntities, horse.id);
    if (sharedIdentifier) {
      pushToast({
        title: `Check the ${sharedIdentifier}`,
        message: `Another horse has this ${sharedIdentifier}. Compare both profiles before applying facts.`,
        tone: 'warning',
      });
      return;
    }
    const { patch, applied } = buildHorseEnrichmentFromEntities(identityReview.sourceEntities, horse);
    if (!applied.length) {
      pushToast({
        title: 'Nothing new to apply',
        message: `${horse.name} already has values for every fact this document extracted. Existing data is never overwritten.`,
        tone: 'info',
      });
      return;
    }
    const result = updateHorse(horse.id, patch);
    if (result.ok) {
      recordAuditEvent({
        actor: currentUserName,
        action: 'updated',
        entityType: 'horse',
        entityId: horse.id,
        summary: `OCR facts accepted from "${document.title}": ${applied.join(', ')}`,
        context: { documentId: document.id },
      });
    }
    pushToast({
      title: result.ok ? 'Facts applied to record' : 'Apply blocked',
      message: result.ok ? `${horse.name} updated: ${applied.join(', ')}. Logged to the audit trail.` : result.message,
      tone: result.ok ? 'success' : 'error',
    });
  };

  const createHorseFromReview = (document: DocumentRecord) => {
    const result = createHorseFromDocument(document.id);
    pushToast({
      title: result.ok ? 'Horse created' : 'Could not create horse',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
    if (result.ok) {
      recordAuditEvent({
        actor: currentUserName,
        action: 'created',
        entityType: 'horse',
        entityId: result.id ?? '',
        summary: `Horse created from document "${document.title}" during review`,
        context: { documentId: document.id },
      });
      if (result.id) {
        navigate(`/horses/${result.id}`);
      }
    }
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
    if (documentDuplicateNeedsReview(document) && !keepDuplicate) {
      setDuplicateReview({ documentId: document.id, horseId: targetHorseId });
      return;
    }
    const result = reviewDocument(document.id, targetHorseId, keepDuplicate, dateEdits[document.id]);
    pushToast({
      title: result.ok ? 'Document approved' : 'Approval blocked',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
    if (result.ok) setDuplicateReview(null);
  };
  const duplicateDocument = documents.find((document) => document.id === duplicateReview?.documentId);
  const originalDocument = documents.find((document) => document.id === duplicateDocument?.duplicateOfId);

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
        ...(canReviewDocuments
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
                onSelect: () => {
                  const result = discardDocument(menuDocument.id);
                  pushToast({
                    title: result.ok ? 'Document archived' : 'Archive blocked',
                    message: result.message,
                    tone: result.ok ? 'warning' : 'error',
                  });
                },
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
                  label: 'Upload documents',
                  onSelect: () => goToStage('Upload'),
                },
              ]
            : []),
          ...(menuState.surfaceId === 'buyer'
            ? [
                {
                  id: 'open-shared',
                  label: 'Open Shared Access workspace (Sale Listings)',
                  onSelect: () => navigate(SHARED_ACCESS_PATH),
                },
                {
                  id: 'go-proof-from-buyer',
                  label: 'Go to Ownership stage',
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
                  label: 'Upload documents',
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
                  label: 'Go to Share stage',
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

    const submissionScreen = intakeScreenRef.current;
    const submissionStageRevision = intakeStageRevision.current;
    submittingRef.current = true;
    setIsSubmitting(true);
    setIntakeOutcome(null);
    try {
      const result = await createDocumentIntake({
        files,
        horseId: horseId || undefined,
        source,
        uploadedBy,
        label: batchLabel,
        createHorseFromBatch,
      });
      // Persistent completion and per-file states already live on this
      // screen. Send a toast only on navigation, warnings, or errors.
      if (!result.ok || result.warning || !submissionScreen.active || result.createdHorseIds?.length)
        pushToast({
          title: result.ok
            ? result.warning
              ? 'Original files need attention'
              : 'Document intake updated'
            : 'Document upload blocked',
          message: result.message,
          tone: result.ok ? (result.warning ? 'warning' : 'success') : 'error',
        });
      // A completed intake must not navigate over a newer screen or horse selection.
      if (!submissionScreen.active || intakeScreenRef.current !== submissionScreen) {
        if (intakeScreenRef.current.active) {
          setFiles([]);
          if (fileInputRef.current) fileInputRef.current.value = '';
        }
        return;
      }
      setIntakeOutcome(result);
      if (result.ok) {
        const createdHorseIds = result.createdHorseIds ?? [];
        setFiles([]);
        if (fileInputRef.current) fileInputRef.current.value = '';
        setBatchLabel('Live upload batch');
        setCreateHorseFromBatch(false);
        // Report completion and clear only successfully accepted files, but
        // let the user's newer stage selection win over automatic routing.
        if (intakeStageRevision.current !== submissionStageRevision) return;
        if (result.warning) return;
        if (!requestedHorse) setSearchParams({});
        if (result.duplicateCount || result.heldForReviewCount) {
          goToStage('Review');
        } else if (createdHorseIds.length === 1) {
          navigate(`/horses/${createdHorseIds[0]}`);
        } else if (createdHorseIds.length > 1) {
          goToStage('Proof');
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

  const handleLinkProof = (document: DocumentRecord) => {
    if (!document.horseId) {
      return;
    }
    let recordId = ownershipRecords.find((record) => record.horseId === document.horseId)?.id;
    if (!recordId) {
      const ensured = ensureOwnershipRecord(document.horseId);
      if (!ensured.ok || !ensured.recordId) {
        pushToast({ title: 'Ownership record blocked', message: ensured.message, tone: 'error' });
        return;
      }
      recordId = ensured.recordId;
    }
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

  const shareGroups = horses
    .map((horse) => ({ horse, documents: readyDocuments.filter((document) => document.horseId === horse.id) }))
    .filter((group) => group.documents.length > 0);
  const unassignedReadyDocuments = readyDocuments.filter((document) => !document.horseId);

  return (
    <div className="documents-workspace">
      <div className="documents-heading">
        <h1>Your Documents</h1>
        <Pill tone={heroStatus.tone}>{heroStatus.label}</Pill>
      </div>
      <div className="documents-stages" role="tablist" aria-label="Document pipeline stages">
        {PIPELINE_STAGES.map((stage, index) => {
          const Icon = stageIcons[stage.id];
          const count = stageCounts[stage.id];
          return (
            <button
              key={stage.id}
              type="button"
              role="tab"
              aria-label={`${stage.id === 'Library' ? '' : `${index + 1}. `}${stage.label} (${count})`}
              aria-selected={activeStage === stage.id}
              tabIndex={activeStage === stage.id ? 0 : -1}
              onKeyDown={(event) => {
                const length = PIPELINE_STAGES.length;
                const targets: Record<string, number> = {
                  ArrowLeft: (index + length - 1) % length,
                  ArrowRight: (index + 1) % length,
                  Home: 0,
                  End: length - 1,
                };
                const next = targets[event.key];
                if (next === undefined) return;
                event.preventDefault();
                event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                selectStage(PIPELINE_STAGES[next].id);
              }}
              onClick={() => selectStage(stage.id)}
            >
              <span>
                <Icon size={19} aria-hidden="true" />
                {count && stage.id !== 'Upload' ? count : null}
              </span>
              {stage.label}
            </button>
          );
        })}
      </div>
      {fromHome ? (
        <div className="inline-actions">
          {requestedHorse && <span>Documents for {requestedHorse.name} and unassigned uploads</span>}
          <button type="button" className="button button--ghost" onClick={() => navigate('/')}>
            Back to home
          </button>
        </div>
      ) : requestedHorse ? (
        <div className="inline-actions">
          <span>Documents for {requestedHorse.name} and unassigned uploads</span>
          <button
            className="button button--ghost"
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
          <span>{requestedDocumentAction.detail} Check the identity on each original.</span>
          {!uploadOpen && requestedDocumentAction.intent === 'view' ? (
            <button
              type="button"
              className="button button--ghost"
              onClick={() => navigate(requestedDocumentAction.uploadPath)}
            >
              Upload replacement {requestedDocumentAction.label}
            </button>
          ) : null}
        </div>
      ) : null}
      <DocumentUploadStatus files={intakeOutcome?.files} horseId={requestedHorse?.id} />
      {intakeOutcome ? (
        <div
          className={`hc-upload-outcome${intakeOutcome.ok && !intakeOutcome.warning ? '' : ' hc-upload-outcome--error'}`}
          role={intakeOutcome.ok && !intakeOutcome.warning ? 'status' : 'alert'}
        >
          <strong>
            {intakeOutcome.ok && !intakeOutcome.warning
              ? intakeOutcome.cloudSaved
                ? 'Files saved to cloud'
                : 'Intake finished'
              : 'Upload needs attention'}
          </strong>
          <span>{intakeOutcome.message}</span>
          {intakeOutcome.ok && !intakeOutcome.warning ? (
            <button
              type="button"
              className="documents-dismiss"
              aria-label="Dismiss completed upload summary"
              onClick={() => setIntakeOutcome(null)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          ) : null}
          {!intakeOutcome.ok ? (
            <span>Your file selection is still here. Review any saved files before retrying.</span>
          ) : null}
        </div>
      ) : null}
      {stageBuckets.unmatchedDocuments.length || stageBuckets.staleReviewCount ? (
        <div className="documents-alerts">
          {stageBuckets.unmatchedDocuments.length ? (
            <span>{stageBuckets.unmatchedDocuments.length} without a horse</span>
          ) : null}
          {stageBuckets.staleReviewCount ? <span>{stageBuckets.staleReviewCount} waiting over 3 days</span> : null}
        </div>
      ) : null}

      {nextReview && activeStage !== 'Review' && activeStage !== 'Library' && !files.length && !isSubmitting ? (
        <button
          type="button"
          className="documents-next"
          onClick={() => {
            selectStage('Review');
            setFocusRecord(nextReview.id);
          }}
        >
          <ListChecks size={20} aria-hidden="true" />
          <span>
            <strong>{nextReason}</strong> <span>{nextReview.title}</span>
          </span>
          <ArrowUpRight size={20} aria-hidden="true" />
        </button>
      ) : null}
      {(activeStage === 'Library' || activeStage === 'Proof') &&
        linkedRecord &&
        dateHorse &&
        canReviewDocuments &&
        hasStoredFile(linkedRecord) &&
        (linkedRecord.type === 'Coggins' || linkedRecord.type === 'Vet Record') &&
        !documentDuplicateNeedsReview(linkedRecord) &&
        !linkedRecord.batchReviewNote && (
          <section ref={dateTarget} tabIndex={-1} data-record={linkedRecord.id} aria-label="Review approved dates">
            <ApprovedDateReview
              key={JSON.stringify([
                workspaceId,
                session?.user.id,
                dateHorse.id,
                documentDateSourceKey(linkedRecord),
                linkedRecord.reviewedDates,
              ])}
              record={linkedRecord}
              horse={dateHorse}
              opening={Boolean(openingDocumentId)}
              onOpen={() => void openDocument(linkedRecord)}
            />
          </section>
        )}
      {activeStage === 'Library' ? (
        <DocumentLibrary
          key={linkedRecordId}
          initiallyArchived={linkedRecord?.state === 'Archived'}
          focusRecord={focusRecord}
          onFocusTarget={(row) => {
            focusTarget.current = row;
          }}
          documents={scopedDocuments}
          horses={horses}
          openingDocumentId={openingDocumentId}
          onOpen={(document) => void openDocument(document)}
          onReview={openRecord}
        />
      ) : null}

      {activeStage === 'Upload' ? (
        <>
          <Panel
            title="Upload documents"
            action={
              <span className="documents-storage">
                {subscription.usage.storageUsedGb}/{subscription.usage.storageLimitGb} GB used
              </span>
            }
            className="cursor-context-menu documents-upload"
            onContextMenu={(event) => openSurfaceMenu('intake', event)}
          >
            <fieldset id="documents-intake" className="hc-upload-fields" disabled={isSubmitting}>
              <label className="documents-picker">
                <span className="documents-upload-icon">
                  {files.length ? <Plus size={22} aria-hidden="true" /> : <UploadCloud size={24} aria-hidden="true" />}
                </span>
                <span>
                  <strong>{files.length ? 'Add more files' : 'Choose files'}</strong>
                  <small aria-live="polite">
                    {files.length
                      ? `${files.length} file${files.length === 1 ? '' : 's'} selected`
                      : 'Photos, PDFs, text or CSV'}
                  </small>
                </span>
                <input
                  ref={fileInputRef}
                  aria-label="Files"
                  type="file"
                  multiple
                  accept=".pdf,.txt,.csv,image/*"
                  onChange={(event) => {
                    const picked = Array.from(event.target.files ?? []);
                    if (!picked.length) return;
                    // Separate camera captures must not displace earlier picks.
                    // Keep same-name scans for the intake duplicate check.
                    setFiles((current) => [...current, ...picked]);
                    setIntakeOutcome(null);
                    setFormErrors((current) => ({ ...current, files: undefined }));
                  }}
                  disabled={!canUploadDocuments}
                />
              </label>
              {formErrors.files ? <span className="field-error">{formErrors.files}</span> : null}
              {files.length ? (
                <ul className="documents-selection" aria-label="Selected files">
                  {files.map((file, index) => (
                    <li key={index}>
                      <FileText size={17} aria-hidden="true" />
                      <span>{file.name}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${file.name}`}
                        disabled={!canUploadDocuments}
                        onClick={() => {
                          setFiles((current) => current.filter((_, item) => item !== index));
                          if (fileInputRef.current) fileInputRef.current.value = '';
                        }}
                      >
                        <X size={18} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="documents-target">
                <label className="field-stack">
                  <span className="field-label">Attach to horse</span>
                  <select
                    className="field-input"
                    value={horseId}
                    onChange={(event) => selectUploadHorse(event.target.value)}
                    disabled={!canUploadDocuments}
                  >
                    <option value="">Suggest from filename</option>
                    {horses.map((horse) => (
                      <option key={horse.id} value={horse.id}>
                        {horse.name}
                      </option>
                    ))}
                  </select>
                </label>
                {!horseId && canCreateHorses ? (
                  <div className="documents-mode">
                    <span className="field-label" id="documents-horse-mode">
                      New horses
                    </span>
                    <button
                      type="button"
                      className="button button--ghost"
                      aria-pressed={createHorseFromBatch}
                      aria-describedby="documents-horse-mode"
                      onClick={() => setCreateHorseFromBatch((current) => !current)}
                      disabled={!canUploadDocuments || !canCreateHorses || Boolean(horseId)}
                    >
                      {createHorseFromBatch ? (
                        <ToggleRight size={22} aria-hidden="true" />
                      ) : (
                        <ToggleLeft size={22} aria-hidden="true" />
                      )}
                      {createHorseFromBatch ? 'Create horse profiles' : 'Review only'}
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="documents-privacy">
                <LockKeyhole size={15} aria-hidden="true" />
                <p className="stack-item__copy">{documentIntakeDisclosure}</p>
              </div>
              {!canUploadDocuments ? <p className="field-error">Your role can’t upload documents.</p> : null}
              <div role="status" aria-live="polite" className="documents-progress">
                {isSubmitting
                  ? intakeProgress
                    ? intakeProgress.phase === 'Confirming cloud records'
                      ? 'Checking files and cloud records. Keep this screen open.'
                      : `Reading ${intakeProgress.processed} of ${intakeProgress.total} files. Keep this screen open.`
                    : 'Saving files. Keep this screen open.'
                  : null}
              </div>
              <button
                className="button button--primary"
                type="button"
                onClick={handleIntake}
                disabled={!canUploadDocuments || isSubmitting || !uploadedBy.trim() || !files.length}
              >
                {isSubmitting ? 'Adding files…' : intakeOutcome && !intakeOutcome.ok ? 'Retry upload' : 'Add docs'}
              </button>
              <details className="documents-details">
                <summary>
                  Batch details
                  <ChevronDown size={18} aria-hidden="true" />
                </summary>
                <div className="form-grid">
                  <label className="field-stack">
                    <span className="field-label">Batch label</span>
                    <input
                      className="field-input"
                      value={batchLabel}
                      onChange={(event) => setBatchLabel(event.target.value)}
                      disabled={!canUploadDocuments}
                    />
                  </label>
                  <label className="field-stack">
                    <span className="field-label">Source</span>
                    <select
                      className="field-input"
                      value={source}
                      onChange={(event) => setSource(event.target.value as DocumentSource)}
                      disabled={!canUploadDocuments}
                    >
                      {documentSources.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field-stack">
                    <span className="field-label">Uploaded by</span>
                    <input
                      className="field-input"
                      value={uploadedBy}
                      onChange={(event) => {
                        setUploadedBy(event.target.value);
                        setFormErrors((current) => ({ ...current, uploadedBy: undefined }));
                      }}
                      disabled={!canUploadDocuments}
                    />
                    {formErrors.uploadedBy ? <span className="field-error">{formErrors.uploadedBy}</span> : null}
                  </label>
                </div>
              </details>
              {!uploadedBy.trim() ? <span className="field-error">Add your name in Batch details.</span> : null}
            </fieldset>
          </Panel>

          {intakeBatches.length ? (
            <Panel
              title="Recent uploads"
              className="cursor-context-menu"
              onContextMenu={(event) => openSurfaceMenu('batches', event)}
            >
              <div id="documents-batches" className="stack-list">
                {intakeBatches.map((batch) => (
                  <div
                    key={batch.id}
                    className="stack-item"
                    onContextMenu={(event) => openSurfaceMenu('batches', event)}
                  >
                    <div className="stack-item__top">
                      <div>
                        <div className="stack-item__title">{batch.label}</div>
                        <div className="stack-item__copy">
                          {batch.fileCount} files · {batch.source} · {formatDateTimeLabel(batch.receivedAt)}
                        </div>
                      </div>
                      <Pill tone={batch.state === 'Completed' ? 'blue' : 'amber'}>{batch.state}</Pill>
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
            </Panel>
          ) : null}
        </>
      ) : null}

      {activeStage === 'Processing' ? (
        <Panel
          title="Text extraction"
          description="Check the text against the original."
          className="cursor-context-menu"
          onContextMenu={(event) => openSurfaceMenu('processing', event)}
        >
          {queuedDocuments.length || processingBatches.length ? (
            <div className="stack-list">
              {processingBatches.map((batch) => (
                <div key={batch.id} className="stack-item">
                  <div className="stack-item__top">
                    <div>
                      <div className="stack-item__title">{batch.label}</div>
                      <div className="stack-item__copy">
                        Batch still processing · {batch.processedCount}/{batch.fileCount} files logged ·{' '}
                        {formatDateTimeLabel(batch.receivedAt)}
                      </div>
                    </div>
                    <Pill tone="amber">{batch.state}</Pill>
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
                    className="stack-item"
                    tabIndex={-1}
                    ref={
                      document.id === focusRecord
                        ? (node) => {
                            focusTarget.current = node;
                          }
                        : undefined
                    }
                  >
                    <div className="stack-item__top">
                      <div>
                        <div className="stack-item__title">{document.title}</div>
                        <div className="stack-item__copy">
                          {document.type} · {document.source} · {horse?.name ?? 'No horse match yet'}
                        </div>
                      </div>
                      <Pill tone="amber">In OCR · {Math.round(document.confidence * 100)}% confidence</Pill>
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
            <EmptyState
              compact
              title="Nothing is processing"
              description="Upload a file to read its text."
              action={
                <button
                  className="button button--ghost button--compact"
                  type="button"
                  onClick={() => goToStage('Upload')}
                >
                  Upload documents
                </button>
              }
            />
          )}
        </Panel>
      ) : null}

      {activeStage === 'Review' ? (
        <>
          <Panel
            title="Review documents"
            description={
              reviewQueue.length
                ? 'Approval records your review. XBAR does not independently verify these records.'
                : undefined
            }
            className="cursor-context-menu documents-review"
            onContextMenu={(event) => openSurfaceMenu('review', event)}
          >
            {reviewQueue.length ? (
              <div id="documents-review" className="table-shell">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Document</th>
                      <th>Current horse</th>
                      <th>Status</th>
                      <th>Assign horse</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviewQueue.map((document) => {
                      const trust = buildDocumentTrustProfile(document, horses);
                      const selectedHorse = horses.find(
                        (horse) => horse.id === (reviewAssignments[document.id] ?? document.horseId),
                      );
                      const conflict =
                        selectedHorse && inspectDocumentHorseIdentity(document, selectedHorse).conflictReason;
                      return (
                        <tr
                          key={document.id}
                          className="table-row--contextual"
                          ref={
                            document.id === focusRecord
                              ? (node) => {
                                  focusTarget.current = node;
                                }
                              : undefined
                          }
                          role="group"
                          tabIndex={0}
                          aria-label={`${document.title} review actions`}
                          title="Use the row actions or press Shift+F10 for more document actions."
                          onKeyDown={(event) => {
                            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                              event.preventDefault();
                              const bounds = event.currentTarget.getBoundingClientRect();
                              setMenuState({
                                type: 'document',
                                documentId: document.id,
                                x: bounds.left + 32,
                                y: bounds.top + 32,
                              });
                            }
                          }}
                          onContextMenu={(event) => {
                            event.preventDefault();
                            setMenuState({
                              type: 'document',
                              documentId: document.id,
                              x: event.clientX,
                              y: event.clientY,
                            });
                          }}
                        >
                          <td>
                            <div className="table-cell__stack">
                              <strong className="documents-file">
                                <FileText size={18} aria-hidden="true" />
                                {document.title}
                              </strong>
                              {extractionProducedNothing(document.processingNote) ? (
                                <span>{document.type} · nothing could be read from this file</span>
                              ) : (
                                document.title.toLowerCase() !== document.type.toLowerCase() && (
                                  <span>{document.type}</span>
                                )
                              )}
                              <DocumentEvidence
                                document={document}
                                horse={selectedHorse}
                                disabled={!canReviewDocuments}
                                edits={dateEdits[document.id]}
                                onEdit={(draft) => setDateEdits((current) => ({ ...current, [document.id]: draft }))}
                              />
                              {document.batchReviewNote ? (
                                <span role="note" className="field-error">
                                  {document.batchReviewNote}
                                </span>
                              ) : null}
                              {/* Only ever present when the reader stopped
                                  short of the whole file. Silence here used to
                                  mean "read in full" and did not. */}
                              {readableProcessingNote(document.processingNote) ? (
                                <span
                                  className={
                                    extractionProducedNothing(document.processingNote) ? 'field-error' : 'xs-muted'
                                  }
                                  role="note"
                                >
                                  {readableProcessingNote(document.processingNote)}
                                  {extractionProducedNothing(document.processingNote)
                                    ? ' Enter the details by hand below, or upload a clearer scan of the same document.'
                                    : ''}
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td>
                            <div className="table-cell__stack">
                              <span>{selectedHorse?.name ?? 'Unassigned'}</span>
                              {!selectedHorse && document.entities.horseName ? (
                                <span>Source lists {document.entities.horseName}</span>
                              ) : null}
                              <span>{document.source}</span>
                            </div>
                          </td>
                          <td>
                            <div className="table-cell__stack">
                              <Pill
                                tone={
                                  document.state === 'Ready'
                                    ? 'blue'
                                    : document.state === 'Matched'
                                      ? 'blue'
                                      : trust.tone
                                }
                              >
                                {document.state}
                              </Pill>
                              <span>
                                {document.duplicateReason ||
                                  (document.duplicateRisk === 'Possible Duplicate'
                                    ? 'Duplicate check'
                                    : selectedHorse
                                      ? 'Check against original'
                                      : 'Choose a horse')}
                              </span>
                            </div>
                          </td>
                          <td>
                            <select
                              className="field-input field-input--compact"
                              aria-label={`Assign horse for ${document.title}`}
                              value={reviewAssignments[document.id] ?? document.horseId ?? ''}
                              onChange={(event) =>
                                setReviewAssignments((current) => ({
                                  ...current,
                                  [document.id]: event.target.value,
                                }))
                              }
                              disabled={!canReviewDocuments}
                            >
                              <option value="">Select horse</option>
                              {horses.map((horse) => (
                                <option key={horse.id} value={horse.id}>
                                  {horse.name}
                                  {horse.registrationNumber ? ` · ${horse.registrationNumber}` : ''}
                                </option>
                              ))}
                            </select>
                            {conflict ? (
                              <p className="field-error documents-conflict" role="status">
                                Identity mismatch. Check the source before approving.
                              </p>
                            ) : null}
                          </td>
                          <td>
                            <div className="inline-actions inline-actions--card">
                              {hasStoredFile(document) ? (
                                <button
                                  className="button button--ghost button--compact"
                                  type="button"
                                  onClick={() => void openDocument(document)}
                                  disabled={openingDocumentId === document.id}
                                  title={storedFileLabel(document)}
                                >
                                  {openingDocumentId === document.id ? 'Opening...' : 'Open file'}
                                </button>
                              ) : null}
                              {!document.horseId ? (
                                <button
                                  className="button button--ghost button--compact"
                                  type="button"
                                  onClick={() => createHorseFromReview(document)}
                                  disabled={!canCreateHorses}
                                  title={
                                    canCreateHorses
                                      ? 'Create a new horse record from this paper and attach it.'
                                      : 'Your role cannot create horse records.'
                                  }
                                >
                                  New horse
                                </button>
                              ) : null}
                              <button
                                className="button button--ghost button--compact"
                                type="button"
                                onClick={() => applyExtractedFacts(document)}
                                disabled={!canReviewDocuments || !canEditHorses}
                                title={
                                  canEditHorses
                                    ? 'Copy extracted facts into empty fields on the horse record (never overwrites).'
                                    : 'Applying facts edits the horse record, which your role cannot do.'
                                }
                              >
                                Apply facts
                              </button>
                              <button
                                className="button button--primary button--compact"
                                type="button"
                                onClick={() => {
                                  approveDocument(document, reviewAssignments[document.id] ?? document.horseId);
                                }}
                                disabled={!canReviewDocuments}
                              >
                                <FileCheck2 size={17} aria-hidden="true" />{' '}
                                {documentDuplicateNeedsReview(document) ? 'Review duplicate' : 'Approve'}
                              </button>
                              <button
                                className="button button--ghost button--compact"
                                type="button"
                                onClick={() => {
                                  const result = discardDocument(document.id);
                                  pushToast({
                                    title: result.ok ? 'Document archived' : 'Archive blocked',
                                    message: result.message,
                                    tone: result.ok ? 'warning' : 'error',
                                  });
                                }}
                                disabled={!canReviewDocuments}
                              >
                                Archive
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                title="Review queue is clear"
                description="No documents need review."
                action={
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() => goToStage('Upload')}
                  >
                    Upload documents
                  </button>
                }
              />
            )}
          </Panel>

          {duplicates.length ? (
            <Panel
              title="Possible duplicates"
              className="cursor-context-menu"
              onContextMenu={(event) => openSurfaceMenu('duplicates', event)}
            >
              <div id="documents-duplicates" className="stack-list">
                {duplicates.map((document) => {
                  const trust = buildDocumentTrustProfile(document, horses);
                  return (
                    <div
                      key={document.id}
                      className="stack-item"
                      onContextMenu={(event) => openSurfaceMenu('duplicates', event)}
                    >
                      <div className="stack-item__top">
                        <div className="stack-item__title">{document.title}</div>
                        <Pill tone="rose">{document.duplicateRisk}</Pill>
                      </div>
                      <div className="stack-item__copy">{trust.duplicateSummary}</div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          ) : null}
        </>
      ) : null}

      {activeStage === 'Proof' ? (
        <Panel
          title="Ownership"
          meta={proofLinkedCount ? <Pill tone="blue">{proofLinkedCount} linked</Pill> : null}
          description="Attach approved documents to the horse ownership record."
          className="cursor-context-menu"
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
                  <div
                    key={document.id}
                    className="stack-item"
                    tabIndex={-1}
                    ref={
                      document.id === focusRecord
                        ? (node) => {
                            focusTarget.current = node;
                          }
                        : undefined
                    }
                  >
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
                          linkedLabels.map((label) => (
                            <Pill key={label} tone="blue">
                              Linked: {label}
                            </Pill>
                          ))
                        ) : (
                          <Pill tone="slate">Not linked yet</Pill>
                        )}
                      </div>
                    </div>
                    {record && normalized ? (
                      <div className="inline-actions">
                        <label className="field-stack" style={{ minWidth: 'min(260px, 100%)', maxWidth: '100%' }}>
                          <span className="field-label">Use for ownership record</span>
                          <select
                            className="field-input field-input--compact"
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
                          className="button button--ghost button--compact"
                          type="button"
                          onClick={() => handleLinkProof(document)}
                          disabled={!proofSelections[document.id]}
                        >
                          Link document
                        </button>
                      </div>
                    ) : (
                      <div className="inline-actions">
                        <span className="stack-item__copy">
                          No ownership record exists for {horse?.name ?? 'this horse'} yet.
                        </span>
                        <button
                          className="button button--ghost button--compact"
                          type="button"
                          onClick={() => document.horseId && handleCreateOwnershipRecord(document.horseId)}
                        >
                          Create ownership record
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              title="No approved documents ready for ownership"
              description="Assign a horse and approve its documents first."
              action={
                <button
                  className="button button--ghost button--compact"
                  type="button"
                  onClick={() => goToStage('Review')}
                >
                  Review documents
                </button>
              }
            />
          )}
        </Panel>
      ) : null}

      {activeStage === 'Share' ? (
        <>
          <Panel
            title="Share documents"
            meta={
              buyerSafeDocuments.length ? <Pill tone="blue">{buyerSafeDocuments.length} ready for profile</Pill> : null
            }
            description="Bundle each horse's approved documents into a watermarked sale packet."
            action={
              <button
                className="button button--ghost button--compact"
                type="button"
                onClick={() => navigate(SHARED_ACCESS_PATH)}
              >
                Open Shared Access workspace
              </button>
            }
            className="cursor-context-menu"
            onContextMenu={(event) => openSurfaceMenu('buyer', event)}
          >
            {subscription.tier === 'Starter' ? (
              <p className="panel__description" style={{ marginBottom: 12 }}>
                Starter records the packet build. Upgrading to Professional unlocks the watermarked PDF and Buyer
                follow-up.{' '}
                {canPresentPurchaseFlow() ? (
                  <button
                    className="button button--ghost button--compact"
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
                  <div key={group.horse.id} className="stack-item">
                    <div className="stack-item__top">
                      <div>
                        <div className="stack-item__title">{group.horse.name}</div>
                        <div className="stack-item__copy">
                          {group.documents.length} approved {group.documents.length === 1 ? 'document' : 'documents'}:{' '}
                          {group.documents.map((document) => document.title).join(', ')}
                        </div>
                      </div>
                      <button
                        className="button button--primary button--compact"
                        type="button"
                        onClick={() => setPacketBuildingHorseId(group.horse.id)}
                      >
                        Start sale packet generator
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                title="No documents are share-ready"
                description="Assign a horse and approve its documents first."
                action={
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() => goToStage('Review')}
                  >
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
          </Panel>

          <Panel title="Generated sale packets">
            {salePacketBuilds.length ? (
              <div className="stack-list">
                {salePacketBuilds.map((packet) => {
                  const horse = horses.find((item) => item.id === packet.horseId);
                  return (
                    <div key={packet.id} className="stack-item">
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
                            <a
                              className="button button--ghost button--compact"
                              href={packet.downloadUrl}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Download PDF
                            </a>
                          ) : packet.localFileKey ? (
                            <button
                              className="button button--ghost button--compact"
                              type="button"
                              onClick={() => void openPacket(packet)}
                              disabled={openingPacketId === packet.id}
                            >
                              {openingPacketId === packet.id ? 'Opening...' : 'Open packet'}
                            </button>
                          ) : null}
                          <Pill
                            tone={
                              packet.status === 'shared' ? 'blue' : packet.status === 'generated' ? 'blue' : 'amber'
                            }
                          >
                            {packet.status}
                          </Pill>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                compact
                title="No sale packets yet"
                description="Generate a packet above and it will be listed here for hand-off."
              />
            )}
          </Panel>

          <Panel
            title="Legal & commerce documents"
            description="XBAR LLC™ terms, policies, and the equine records disclaimer — include them with buyer hand-offs."
          >
            <div className="stack-list">
              {legalDocuments.map((legalDoc) => (
                <div key={legalDoc.id} className="stack-item">
                  <div className="stack-item__top">
                    <div>
                      <div className="stack-item__title">{legalDoc.shortTitle}</div>
                      <div className="stack-item__copy">{legalDoc.purpose}</div>
                    </div>
                    <div className="inline-actions">
                      <button
                        className="button button--ghost button--compact"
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
                        className="button button--ghost button--compact"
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
          </Panel>
        </>
      ) : null}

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
          if (duplicateDocument) approveDocument(duplicateDocument, duplicateReview?.horseId, true);
        }}
        onCancel={() => setDuplicateReview(null)}
      />
      <SalePacketWizard
        open={Boolean(packetBuildingHorseId)}
        initialHorseId={packetBuildingHorseId || null}
        onClose={() => setPacketBuildingHorseId('')}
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

// Re-check one approved original without changing its horse or sending it back
// through intake. Reuse approval so source, identity and proof checks still run.
function ApprovedDateReview({
  record,
  horse,
  opening,
  onOpen,
}: {
  record: DocumentRecord;
  horse: HorseRecord;
  opening: boolean;
  onOpen: () => void;
}) {
  const [draft, setDraft] = useState<ReviewedDates>();
  const pushToast = useUiStore((state) => state.pushToast);
  const approve = () => {
    if (!draft) return;
    const store = useXbarStore.getState();
    const current = store.documents.find((item) => item.id === record.id);
    if (
      !current ||
      current.state !== 'Ready' ||
      current.horseId !== horse.id ||
      !store.horses.some((item) => item.id === horse.id && !item.archive) ||
      !hasStoredFile(current) ||
      current.identityReviewRequired ||
      current.batchReviewNote ||
      JSON.stringify(current.reviewedDates) !== JSON.stringify(record.reviewedDates)
    ) {
      pushToast({ title: 'Record changed', message: 'Check the original again before approving.', tone: 'warning' });
      return;
    }
    const result = store.reviewDocument(record.id, horse.id, false, draft);
    if (result.ok) setDraft(undefined);
    pushToast({
      title: result.ok ? 'Dates approved' : 'Approval blocked',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
  };
  return (
    <Panel title={record.title} description={horse.name}>
      <button type="button" className="button button--ghost" onClick={onOpen} disabled={opening}>
        Open original
      </button>
      <DocumentEvidence document={record} horse={horse} disabled={false} edits={draft} onEdit={setDraft} />
      {draft && (
        <div className="inline-actions">
          <button type="button" className="button button--primary" onClick={approve}>
            Approve dates
          </button>
          <button type="button" className="button button--ghost" onClick={() => setDraft(undefined)}>
            Cancel
          </button>
        </div>
      )}
    </Panel>
  );
}
