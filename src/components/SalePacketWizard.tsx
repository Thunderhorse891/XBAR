import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { type RemoteSalePacketSeal, createSalePacketRemote, hasBackendIdentity } from '@/lib/backendApi';
import {
  type LocalSalePacket,
  buildValidatedLocalSalePacket,
  isBuyerSafeDocumentType,
} from '@/lib/localSalePacketGenerator';
import { resolvePacketAttachments } from '@/lib/localPacketAttachments';
import { beginVaultWrite, endVaultWrite, storeLocalFile } from '@/lib/localFileVault';
import { openStoredFileInTab } from '@/lib/openStoredFile';
import { vaultOwnerId } from '@/lib/vaultOwner';
import { readRecordsOwner } from '@/lib/recordsOwner';
import type { DocumentRecord, SaleCredentialSeal } from '@/types/xbar';
import { packetExportGate } from '@/lib/subscriptionGates';
import {
  packetDocumentAction,
  packetHoldAction,
  packetFailureGuidance,
  type PacketFailureGuidance,
} from '@/lib/salePacketGuidance';
import { clearPacketDraft, readPacketDraft, savePacketDraft } from '@/lib/salePacketDraft';
import { buildSaleHold } from '@/lib/saleTrustEngine';
import { documentsForReview, documentShareStatus } from '@/features/documents/review';
import { PacketPreview } from './PacketPreview';
import { HorseMediaPreview } from './HorseMediaPreview';
import { primaryHorseMedia } from '@/lib/horseMedia';
import { hasRoleCapability } from '@/lib/permissions';
import { isNavigableFileUrl } from '@/lib/navigableFileUrl';
import { ArrowRight, FileText } from 'lucide-react';
import { buildShareText } from '@/lib/verificationBadge';
import { realWorkspaceName } from '@/lib/workspaceIdentity';
import { CURRENT_COGGINS_DAYS, hasCurrentReadyDocument } from '@/lib/documentCurrency';
import { useCloudStore } from '@/store/useCloudStore';
import { useUiStore } from '@/store/useUiStore';
import { useXbarStore } from '@/store/useXbarStore';
import { canPresentPurchaseFlow } from '@/lib/nativePlatform';

/*
 * The core paid workflow: select horse → release gate (title/transfer is a
 * HARD gate, stale Coggins requires explicit disclosure) → choose proof →
 * buyer + watermark → preview the resulting PDF → explicitly copy or download.
 * A named buyer also creates a follow-up lead. No email is sent on generation.
 */

function packetIdentityKey() {
  const cloud = useCloudStore.getState();
  return JSON.stringify([
    cloud.session?.user.id ?? '',
    cloud.workspaceId,
    cloud.workspaceRole,
    cloud.autosaveReady,
    cloud.autosaveUnlocked,
    useXbarStore.getState().currentRole,
    vaultOwnerId(),
    readRecordsOwner(),
  ]);
}

const STEPS = ['Choose a horse', 'Review disclosures', 'Select records', 'Prepare a copy', 'Review selection'] as const;

type BuyerPacketForm = {
  buyerName: string;
  buyerEmail: string;
  watermark: string;
};

export function SalePacketWizard({
  open,
  initialHorseId,
  initialDocumentIds,
  onClose,
}: {
  open: boolean;
  initialHorseId?: string | null;
  initialDocumentIds?: string[];
  onClose: () => void;
}) {
  const horses = useXbarStore((state) => state.horses);
  const storedDocuments = useXbarStore((state) => state.documents);
  const documents = useMemo(() => documentsForReview(storedDocuments, horses), [storedDocuments, horses]);
  const ownershipRecords = useXbarStore((state) => state.ownershipRecords);
  const salesLeads = useXbarStore((state) => state.salesLeads);
  const createSalePacketBuild = useXbarStore((state) => state.createSalePacketBuild);
  const logBuyerRoomEvent = useXbarStore((state) => state.logBuyerRoomEvent);
  const createSalesLead = useXbarStore((state) => state.createSalesLead);
  const workspaceProfile = useXbarStore((state) => state.workspaceProfile);
  const currentRole = useXbarStore((state) => state.currentRole);
  const subscription = useXbarStore((state) => state.subscription);
  const session = useCloudStore((state) => state.session);
  const workspaceId = useCloudStore((state) => state.workspaceId);
  const pushToast = useUiStore((state) => state.pushToast);
  const navigate = useNavigate();

  const draftScope = `${session?.user?.id ?? 'local'}:${vaultOwnerId()}`;
  const previousDraftScope = useRef(draftScope);
  const [step, setStep] = useState(0);
  const [generationFailure, setGenerationFailure] = useState<PacketFailureGuidance | null>(null);
  const [horseId, setHorseId] = useState<string>(initialHorseId ?? '');
  const [selectedDocIds, setSelectedDocIds] = useState<string[] | null>(initialDocumentIds ?? null);
  const [cogginsDisclosed, setCogginsDisclosed] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const generation = useRef({ epoch: 0, mounted: false, busy: false });
  const publishing = useRef(false);
  const selection = useRef({ open, horseId: horseId || initialHorseId || '' });
  selection.current = { open, horseId: horseId || initialHorseId || '' };
  useEffect(() => {
    const activeGeneration = generation.current;
    activeGeneration.mounted = true;
    let identity = packetIdentityKey();
    const invalidate = () => {
      const wasBusy = generation.current.busy;
      generation.current.epoch += 1;
      generation.current.busy = false;
      setIsGenerating(false);
      setGenerated(null);
      if (wasBusy)
        setGenerationFailure(
          packetFailureGuidance(
            { message: 'The ranch, horse records or permissions changed. Review this packet and generate it again.' },
            canPresentPurchaseFlow,
          ),
        );
    };
    const checkIdentity = () => {
      const next = packetIdentityKey();
      if (next !== identity) {
        identity = next;
        invalidate();
      }
    };
    const cloudStop = useCloudStore.subscribe(checkIdentity);
    const workspaceStop = useXbarStore.subscribe((state, previous) => {
      checkIdentity();
      if (
        !publishing.current &&
        (state.workspaceProfile !== previous.workspaceProfile ||
          state.horses !== previous.horses ||
          state.documents !== previous.documents ||
          state.ownershipRecords !== previous.ownershipRecords)
      )
        invalidate();
    });
    return () => {
      activeGeneration.mounted = false;
      activeGeneration.epoch += 1;
      activeGeneration.busy = false;
      cloudStop();
      workspaceStop();
    };
  }, []);
  const [generated, setGenerated] = useState<{
    packetId: string;
    downloadUrl?: string;
    blob?: Blob;
    name: string;
    notices: string[];
    expiresAt?: number;
    openOriginal: () => Promise<void>;
    sealCode?: string;
  } | null>(null);
  const buyerForm = useForm<BuyerPacketForm>({
    defaultValues: { buyerName: '', buyerEmail: '', watermark: '' },
  });
  const buyerName = buyerForm.watch('buyerName');
  const buyerEmail = buyerForm.watch('buyerEmail');
  const watermark = buyerForm.watch('watermark');

  useEffect(() => {
    if (previousDraftScope.current !== draftScope) {
      previousDraftScope.current = draftScope;
      setHorseId('');
      setStep(0);
      setSelectedDocIds(null);
      setCogginsDisclosed(false);
      setGenerated(null);
      setGenerationFailure(null);
      buyerForm.reset({ buyerName: '', buyerEmail: '', watermark: '' });
      return;
    }
    if (!open || !initialHorseId) return;
    const draft = readPacketDraft(draftScope, initialHorseId);
    if (!draft) return;
    clearPacketDraft(draftScope, initialHorseId);
    setHorseId(draft.horseId);
    setStep(Math.min(draft.step, 1));
    setSelectedDocIds(initialDocumentIds ?? draft.selectedDocIds);
    setCogginsDisclosed(false);
    buyerForm.reset({ buyerName: draft.buyerName, buyerEmail: draft.buyerEmail, watermark: draft.watermark });
  }, [open, initialHorseId, initialDocumentIds, draftScope, buyerForm]);

  const effectiveHorseId = horseId || initialHorseId || '';
  const horse = horses.find((item) => item.id === effectiveHorseId);

  const phase = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) phase.current?.focus();
  }, [step, generated, open]);
  const [logged, setLogged] = useState(false);
  const [shareError, setShareError] = useState('');
  const [previewReady, setPreviewReady] = useState(false);
  const media = horse ? primaryHorseMedia(horse) : null;
  const canManage = hasRoleCapability(currentRole, 'manageSales');

  // Title/transfer problems hard-block release; a stale Coggins can be
  // disclosed and acknowledged, never silently ignored.
  const saleHold = horse
    ? buildSaleHold(
        horse,
        documents,
        ownershipRecords.find((record) => record.horseId === horse.id),
      )
    : null;
  const ownershipBlockers = (saleHold?.reasons ?? []).filter((reason) =>
    /ownership|transfer|registry|legal.owner/i.test(reason),
  );
  const cogginsBlocked = !hasCurrentReadyDocument(
    documents.filter((document) => document.horseId === effectiveHorseId && document.type === 'Coggins'),
    CURRENT_COGGINS_DAYS,
  );
  const careHold = horse?.status === 'Medical Review';
  /*
   * Buyer-safe types only, which is both what gets offered and what gets
   * selected by default.
   *
   * `Breeding Contract` is a Ready document on the horse and was therefore
   * ticked automatically — a commercial agreement with a third party, sent to a
   * stranger under the heading "approved documents". Listing its title was
   * already wrong; embedding its full contents makes it a disclosure.
   */
  const readyDocs = documents.filter(
    (document) =>
      document.horseId === effectiveHorseId &&
      document.state === 'Ready' &&
      isBuyerSafeDocumentType(document.type) &&
      documentShareStatus(document) === 'Ready to Share',
  );
  const eligibleDocIds = new Set(readyDocs.map((document) => document.id));
  const staleSelectedDocIds = (selectedDocIds ?? []).filter((id) => !eligibleDocIds.has(id));
  const docSelection =
    selectedDocIds?.filter((id) => eligibleDocIds.has(id)) ?? readyDocs.map((document) => document.id);
  // Cloud entitlements are authoritative; a stale local snapshot must not
  // prevent the server from checking an already-paid workspace.
  const planBlock = hasBackendIdentity({ workspaceId, accessToken: session?.access_token ?? '' })
    ? null
    : packetExportGate(subscription);
  const defaultWatermark = `Copy for ${buyerName.trim() || 'buyer review'} – ${new Date().toISOString().slice(0, 10)}`;
  const effectiveWatermark = watermark.trim() || defaultWatermark;

  if (!open || !canManage) return null;

  const reset = () => {
    generation.current.epoch += 1;
    generation.current.busy = false;
    setIsGenerating(false);
    clearPacketDraft(draftScope, effectiveHorseId);
    setGenerationFailure(null);
    setStep(0);
    setHorseId('');
    setSelectedDocIds(null);
    setCogginsDisclosed(false);
    buyerForm.reset();
    setGenerated(null);
  };
  const close = () => {
    reset();
    onClose();
  };

  const goToRepair = (to: string) => {
    generation.current.epoch += 1;
    generation.current.busy = false;
    savePacketDraft(draftScope, { horseId: effectiveHorseId, step, selectedDocIds, buyerName, buyerEmail, watermark });
    onClose();
    const returnTo = `/sale-packets?horse=${encodeURIComponent(effectiveHorseId)}&resume=1`;
    navigate(`${to}${to.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(returnTo)}`);
  };

  const sharePacket = async (url: string, sealCode?: string) => {
    const text = buildShareText(
      horse?.name ?? '',
      sealCode,
      realWorkspaceName(workspaceProfile.businessName) || realWorkspaceName(workspaceProfile.ranchName),
    );
    setShareError('');
    try {
      await navigator.share({ title: 'Buyer packet', text, url });
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError'))
        setShareError('Sharing failed. Copy the private link instead.');
    }
  };

  const stepBlockReason = !horse
    ? 'Select a horse to continue.'
    : step === 1 && ownershipBlockers.length
      ? 'Complete each ownership requirement before continuing.'
      : step === 1 && (cogginsBlocked || careHold) && !cogginsDisclosed
        ? 'Acknowledge the buyer disclosure to continue.'
        : step === 2 && staleSelectedDocIds.length > 0
          ? 'Some selected documents are no longer approved for this horse. Review the updated selection.'
          : step === 2 && docSelection.length === 0
            ? 'Include at least one approved document.'
            : step === 3 && buyerEmail.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyerEmail.trim())
              ? 'Enter a valid buyer email or leave it blank.'
              : '';

  const generate = async () => {
    if (!horse || isGenerating || generation.current.busy) return;
    if (ownershipBlockers.length || ((cogginsBlocked || careHold) && !cogginsDisclosed)) {
      setStep(1);
      return;
    }
    if (!docSelection.length || staleSelectedDocIds.length) {
      setStep(2);
      return;
    }
    if (planBlock) {
      setGenerationFailure(
        packetFailureGuidance({ message: planBlock, code: 'sale_packet_limit_reached' }, canPresentPurchaseFlow),
      );
      return;
    }
    const epoch = generation.current.epoch;
    const identity = packetIdentityKey();
    const ownerAtStart = vaultOwnerId();
    const current = () =>
      generation.current.mounted &&
      generation.current.epoch === epoch &&
      packetIdentityKey() === identity &&
      selection.current.open &&
      selection.current.horseId === horse.id;
    generation.current.busy = true;
    setGenerationFailure(null);
    setIsGenerating(true);
    setPreviewReady(false);
    setShareError('');
    setLogged(false);
    /*
     * The generated packet's bytes go into the on-device vault, and the record
     * that references them is only created by `createSalePacketBuild` further
     * down. Between the two the blob is unreferenced, which is what the orphan
     * sweep deletes — the same window the intake and the backup import have.
     */
    try {
      await beginVaultWrite();
      if (!current()) return;
      const auth = { workspaceId, accessToken: session?.access_token ?? '' };
      let downloadUrl: string | undefined;
      let serverSeal: RemoteSalePacketSeal | undefined;
      let expiresAt: number | undefined;
      let preview: { blob: Blob; notices: string[] } | undefined;
      let actualIds = docSelection;
      let localPacket: LocalSalePacket | undefined;
      let localSeal: SaleCredentialSeal | undefined;
      let localFileKey: string | undefined;
      /*
       * What the cloud left out, which was previously thrown away.
       *
       * `unavailableDocuments` has always been in the response type and was read
       * by nothing, so a selection the server could not embed — a file still only
       * in the on-device vault, one detached since the wizard loaded, one past
       * the attachment cap, one whose download failed — vanished silently and the
       * summary reported the packet ready. The local branch has said which files
       * are missing since it was fixed; this is the same sentence for the other
       * branch.
       */
      let remoteUnavailable: string[] = [];

      if (hasBackendIdentity(auth)) {
        const remote = await createSalePacketRemote(auth, {
          horseId: horse.id,
          buyerName: buyerName.trim() || undefined,
          // The API sends an email immediately when buyerEmail is supplied.
          // Keep the follow-up contact private until the seller chooses to share.
          watermarkText: effectiveWatermark,
          documentIds: docSelection,
        });
        if (!current()) return;
        if (!remote.ok) {
          setGenerationFailure(packetFailureGuidance(remote, canPresentPurchaseFlow));
          return;
        }
        if (!isNavigableFileUrl(remote.downloadUrl) || !/^https:\/\//i.test(remote.downloadUrl)) {
          setGenerationFailure(
            packetFailureGuidance(
              {
                code: 'packet_link_unavailable',
                message: 'The service did not return a private PDF link.',
              },
              canPresentPurchaseFlow,
            ),
          );
          return;
        }
        downloadUrl = remote.downloadUrl;
        actualIds = remote.includedDocumentIds;
        expiresAt = Date.now() + remote.expiresInSeconds * 1000;
        serverSeal = remote.seal;

        remoteUnavailable = remote.unavailableDocuments ?? [];
      } else {
        /*
         * No cloud identity — render the packet here.
         *
         * This branch used to produce no document at all: the build was recorded,
         * `downloadUrl` stayed undefined, and the toast told the seller to sign in
         * to the cloud to get the PDF. A workspace running the way this product
         * says it can run therefore had no artifact to send a buyer, even though
         * the generator that makes one has been in the repository the whole time.
         */
        // The documents themselves, not just their titles. The cloud path appends
        // each selected file into the packet PDF; the local path listed them and
        // contained none of them, while this wizard told the seller they were
        // "bundled" — so a buyer could open a supposedly complete packet with no
        // Coggins and no registration in it, and nothing saying so.
        const resolved = await resolvePacketAttachments(
          docSelection
            .map((id) => readyDocs.find((record) => record.id === id))
            .filter((record): record is DocumentRecord => Boolean(record)),
          ownerAtStart,
        );
        if (!current()) return;

        localPacket = await buildValidatedLocalSalePacket({
          horse,
          workspaceProfile,
          documents,
          ownershipRecord: ownershipRecords.find((record) => record.horseId === horse.id),
          selectedDocumentIds: docSelection,
          generatedBy: currentRole,
          watermark: effectiveWatermark,
          attachments: resolved.attachments,
          unattached: resolved.unattached,
        });
        if (!current()) return;
        const { renderBuyerPdf } = await import('@/lib/buyerPacketPdf');
        preview = await renderBuyerPdf({
          horse,
          profile: workspaceProfile,
          ownershipRecord: ownershipRecords.find((item) => item.horseId === horse.id),
          buyer: buyerName.trim(),
          watermark: effectiveWatermark,
          missingCoggins: cogginsBlocked,
          careHold,
          files: resolved.attachments,
          missing: resolved.unattached,
        });
        if (!current()) return;
        actualIds = resolved.attachments.map((file) => file.id);
        localSeal = { ...localPacket.credential, anchor: 'local' as const };

        // Kept in the on-device vault rather than only as an object URL: a
        // `blob:` address dies with the page, so the packet the seller went back
        // to send the next morning was a dead link.
        try {
          localFileKey = await storeLocalFile(
            new Blob([localPacket.html], { type: 'text/html' }),
            localPacket.fileName,
            'text/html',
            ownerAtStart,
            // XBAR wrote this file, so it may open as a document and run the
            // verifier the CSP allows. An uploaded .html never gets that.
            { generated: true },
          );
        } catch {
          throw new Error('Could not save the packet on this device. Check available storage and retry.');
        }
      }

      if (!current()) return;
      publishing.current = true;
      const build = createSalePacketBuild({
        horseId: horse.id,
        buyerName: buyerName.trim() || undefined,
        buyerEmail: buyerEmail.trim() || undefined,
        watermark: effectiveWatermark,
        documentIds: actualIds,
        includesBillOfSale: readyDocs.some((doc) => doc.type === 'Bill of Sale' && actualIds.includes(doc.id)),
        createdBy: currentRole,
        downloadUrl,
        serverSeal,
        localSeal,
        localFileKey,
        fileName: localPacket?.fileName,
      });
      publishing.current = false;
      setIsGenerating(false);

      if (!build.ok || !build.packet) {
        setGenerationFailure(packetFailureGuidance({ message: build.message }, canPresentPurchaseFlow));
        return;
      }

      // Preparing a packet creates a lead, but does not prove it was shared.
      if (buyerName.trim()) {
        const existingLead = salesLeads.some(
          (lead) => lead.horseId === horse.id && lead.name.toLowerCase() === buyerName.trim().toLowerCase(),
        );
        if (!existingLead) {
          publishing.current = true;
          createSalesLead({ name: buyerName.trim(), channel: 'Referral', horseId: horse.id, shareReady: true });
          publishing.current = false;
        }
      }

      // Opening the stored original now requires an explicit click. The
      // normal preview renders inline without starting a download or a popup.
      const original = build.packet;
      const openOriginal = async () => {
        if (!current()) return;
        let packetDelivery: 'tab' | 'download' | 'none' = 'none';
        if (downloadUrl && typeof window !== 'undefined') {
          packetDelivery = window.open(downloadUrl, '_blank', 'noopener,noreferrer') ? 'tab' : 'none';
          if (packetDelivery === 'none') {
            pushToast({
              title: 'Packet ready — tab was blocked',
              message: 'Your browser blocked the new tab. Use the download button below to open the packet.',
              tone: 'warning',
            });
          }
        } else if (localFileKey) {
          const opened = await openStoredFileInTab(original);
          packetDelivery = opened.ok ? opened.delivery : 'none';
          if (!opened.ok) {
            pushToast({ title: 'Packet could not be opened', message: opened.message, tone: 'warning' });
          }
        }
        if (!current()) return;
        const packetStored = Boolean(downloadUrl || localFileKey);
        pushToast({
          title: downloadUrl
            ? remoteUnavailable.length
              ? 'Sale packet PDF ready — some files not included'
              : 'Sale packet PDF ready'
            : localFileKey
              ? localPacket?.unattachedDocuments.length
                ? 'Sale packet ready — some files not included'
                : 'Sale packet ready on this device'
              : 'Sale packet recorded',
          message: downloadUrl
            ? /*
               * Read off the delivery, exactly as the local branch below does.
               *
               * Recording `packetDelivery` on the cloud path was only half the fix:
               * the summary still announced a tab unconditionally, so a seller
               * whose popup was blocked got "your browser blocked the new tab"
               * immediately followed by "opened in a new tab" — and the second one
               * is the reassuring one. Two toasts, one of them false, about whether
               * the buyer packet is on screen.
               *
               * Two outcomes rather than the local branch's three: this path only
               * ever sets 'tab' or 'none', because `window.open` cannot report a
               * download.
               */
              `Watermarked PDF ${packetDelivery === 'tab' ? 'opened in a new tab' : 'is ready — use the download button below to open it'}.${remoteUnavailable.length ? ` Not included: ${remoteUnavailable.join(', ')}.` : ''}`
            : localFileKey
              ? // Says what is in it. A count the seller can check against what they
                // selected is the difference between finding a missing Coggins now
                // and the buyer finding it.
                `${localPacket?.attachedFiles ?? 0} of ${docSelection.length} document${docSelection.length === 1 ? '' : 's'} embedded in the packet, saved on this device${packetDelivery === 'tab' ? ' and opened in a new tab' : packetDelivery === 'download' ? ' and downloaded to this device' : ' — open it from Sale packets when you are ready'}.${localPacket?.unattachedDocuments.length ? ` Not included: ${localPacket.unattachedDocuments.map((item) => item.title).join(', ')}.` : ''}`
              : `${build.message} The packet could not be saved on this device, so only the record was kept. Buyer follow-up is tracking this buyer either way.`,
          /*
           * A packet nothing could open is not a success, on either path. Both
           * branches push their own warning toast when delivery fails, and a
           * success-toned summary beside it says the opposite.
           */
          tone:
            packetStored &&
            packetDelivery !== 'none' &&
            !localPacket?.unattachedDocuments.length &&
            !remoteUnavailable.length
              ? 'success'
              : 'warning',
        });
      };
      clearPacketDraft(draftScope, effectiveHorseId);
      setGenerated({
        packetId: original.id,
        name: (original.fileName ?? 'buyer-packet.pdf').replace(/\.html?$/i, '.pdf'),
        downloadUrl,
        expiresAt,
        blob: preview?.blob,
        notices: preview?.notices ?? remoteUnavailable,
        openOriginal,
        sealCode: serverSeal?.sealCode,
      });
    } catch (error) {
      if (!current()) return;
      setGenerationFailure(
        packetFailureGuidance(
          error instanceof Error ? error : { message: 'The packet could not be generated.' },
          canPresentPurchaseFlow,
        ),
      );
    } finally {
      publishing.current = false;
      if (generation.current.epoch === epoch) {
        generation.current.busy = false;
        if (generation.current.mounted) setIsGenerating(false);
      }
      endVaultWrite();
    }
  };

  const cogginsAction = horse && packetDocumentAction(horse.id, documents, ['Coggins'], 'Coggins');
  const logSharing = () => {
    if (!horse || !generated || logged) return;
    const result = logBuyerRoomEvent({
      horseId: horse.id,
      kind: 'packet-shared',
      actor: currentRole,
      packetId: generated.packetId,
      note: `Seller confirmed the packet was shared. Recipient: ${[buyerName.trim(), buyerEmail.trim()].filter(Boolean).join(' — ') || 'not specified'}.`,
    });
    if (result.ok) setLogged(true);
    pushToast({
      title: result.ok ? 'Sharing logged' : 'Sharing not logged',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
  };
  const failure =
    generationFailure ??
    (planBlock
      ? packetFailureGuidance({ message: planBlock, code: 'sale_packet_limit_reached' }, canPresentPurchaseFlow)
      : null);
  const next = () => {
    if (stepBlockReason) return;
    if (step === 2) setSelectedDocIds(docSelection);
    setGenerationFailure(null);
    setStep(step + 1);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value && !isGenerating) close();
      }}
    >
      <DialogContent
        className={generated ? 'catalog packet-modal packet-preview-mode' : 'catalog packet-modal'}
        aria-label="Buyer Packet"
      >
        <div className="packet-top">
          <div className="cat-eyebrow">Buyer Packet {generated ? '' : ' · ' + (step + 1) + ' of ' + STEPS.length}</div>
          <DialogTitle className="sr-only">Buyer Packet</DialogTitle>
          <h2>{generated ? 'Buyer preview' : STEPS[step]}</h2>
          <DialogDescription className="sr-only">{horse?.name ?? 'Select a horse'}</DialogDescription>
        </div>
        <div key={generated ? 'preview' : step} className="packet-body" ref={phase} tabIndex={-1}>
          {step === 0 ? (
            <div className="packet-fields">
              <label>
                Horse
                <select
                  value={effectiveHorseId}
                  onChange={(e) => {
                    setHorseId(e.target.value);
                    setSelectedDocIds(null);
                    setCogginsDisclosed(false);
                    buyerForm.reset();
                  }}
                >
                  <option value="" disabled>
                    Choose a horse
                  </option>
                  {horses.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {horse && media ? (
                <div className="packet-cover">
                  <HorseMediaPreview
                    {...media}
                    name={horse.name}
                    imageClassName="packet-image"
                    fallbackClassName="packet-image"
                    emptyLabel=""
                  />
                  <div>
                    <h3>{horse.name}</h3>
                    <p>{[horse.breed, horse.sex, horse.color].filter(Boolean).join(' · ')}</p>
                  </div>
                </div>
              ) : (
                <p>That horse is unavailable. Choose another record.</p>
              )}
              <p>
                {readyDocs.length
                  ? `${readyDocs.length} ${readyDocs.length === 1 ? 'record' : 'records'} available to select.`
                  : 'No shareable records for this horse.'}{' '}
                Seller-only files stay private.
              </p>
            </div>
          ) : null}

          {step === 1 && horse && (
            <div className="packet-fields">
              <h3>{horse.name}</h3>
              {ownershipBlockers.length ? (
                <div className="packet-warning">
                  <strong>Ownership review needed before building this packet.</strong>
                  {[
                    ...new Map(
                      ownershipBlockers.map((blocker) => {
                        const action = packetHoldAction(blocker, horse, documents);
                        return [action.to, action] as const;
                      }),
                    ).values(),
                  ].map((action) => (
                    <button key={action.to} type="button" className="packet-link" onClick={() => goToRepair(action.to)}>
                      {action.label}
                      <ArrowRight size={16} />
                    </button>
                  ))}
                  <details>
                    <summary>See {ownershipBlockers.length} open requirements</summary>
                    <ul>
                      {ownershipBlockers.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  </details>
                </div>
              ) : cogginsBlocked || careHold ? (
                <div>
                  <label className="packet-check">
                    <input
                      type="checkbox"
                      checked={cogginsDisclosed}
                      onChange={(e) => setCogginsDisclosed(e.target.checked)}
                    />
                    <span>
                      {cogginsBlocked ? 'No current Coggins is on file. ' : ''}
                      {careHold ? 'This horse is under medical review. ' : ''}I will disclose this to the buyer.
                    </span>
                  </label>
                  {cogginsBlocked && cogginsAction && (
                    <button className="packet-link" onClick={() => goToRepair(cogginsAction.to)}>
                      {cogginsAction.label}
                      <ArrowRight size={16} />
                    </button>
                  )}
                  {careHold && (
                    <button
                      className="packet-link"
                      onClick={() => goToRepair('/medical?horse=' + encodeURIComponent(horse.id))}
                    >
                      Review medical hold <ArrowRight size={16} />
                    </button>
                  )}
                </div>
              ) : (
                <p>No pending ownership or Coggins actions for this packet.</p>
              )}
            </div>
          )}
          {step === 2 && (
            <div>
              {staleSelectedDocIds.length > 0 && (
                <div className="packet-warning" role="alert">
                  Some selected records changed. Confirm the new selection.
                  <button className="packet-link" onClick={() => setSelectedDocIds(docSelection)}>
                    Use current approved selection
                  </button>
                </div>
              )}
              {readyDocs.length ? (
                <>
                  <p>Open each file and check for private details before including it.</p>
                  {readyDocs.map((doc) => (
                    <div key={doc.id} className="packet-check">
                      <label>
                        <input
                          type="checkbox"
                          aria-label={'Include ' + doc.title}
                          checked={docSelection.includes(doc.id)}
                          onChange={(e) =>
                            setSelectedDocIds(
                              e.target.checked ? [...docSelection, doc.id] : docSelection.filter((id) => id !== doc.id),
                            )
                          }
                        />
                        <span>
                          {doc.title}
                          {doc.type.toLowerCase() !== doc.title.toLowerCase() && <small>{doc.type}</small>}
                          {hasBackendIdentity({ workspaceId, accessToken: session?.access_token ?? '' }) &&
                            doc.mimeType &&
                            !['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'].includes(
                              doc.mimeType.toLowerCase(),
                            ) && (
                              <small>
                                Uncheck this file or replace it with a PDF, JPEG or PNG before generating the packet.
                              </small>
                            )}
                        </span>
                      </label>
                      <button
                        className="packet-link"
                        aria-label={'Open ' + doc.title}
                        type="button"
                        onClick={() =>
                          void openStoredFileInTab(doc).then((result) => {
                            if (!result.ok)
                              pushToast({ title: 'File unavailable', message: result.message, tone: 'error' });
                          })
                        }
                      >
                        Open
                      </button>
                    </div>
                  ))}
                </>
              ) : (
                <p>No shareable records for this horse.</p>
              )}
              <button
                className="packet-link"
                onClick={() =>
                  goToRepair(
                    '/documents?horse=' +
                      encodeURIComponent(effectiveHorseId) +
                      '&stage=' +
                      (documents.some((d) => d.horseId === effectiveHorseId && d.state === 'Needs Review')
                        ? 'Review'
                        : 'Upload'),
                  )
                }
              >
                Upload or review records <ArrowRight size={16} />
              </button>
            </div>
          )}
          {step === 3 && (
            <div className="packet-fields">
              <label>
                Buyer name
                <input {...buyerForm.register('buyerName')} placeholder="Optional" />
                <small>A name adds a buyer to Sales.</small>
              </label>
              <label>
                Buyer email
                <input {...buyerForm.register('buyerEmail')} type="email" placeholder="Optional" />
                <small>For your records. No email will be sent.</small>
              </label>
              <label>
                Watermark
                <input {...buyerForm.register('watermark')} maxLength={96} placeholder={defaultWatermark} />
                <small>Appears on every PDF page.</small>
              </label>
            </div>
          )}
          {step === 4 && !generated && horse && (
            <div className="packet-fields">
              <h3>{horse.name}</h3>
              <p>Watermark · {effectiveWatermark}</p>
              <div>
                {readyDocs
                  .filter((doc) => docSelection.includes(doc.id))
                  .map((doc) => (
                    <div className="packet-doc" key={doc.id}>
                      <FileText size={16} />
                      {doc.title}
                    </div>
                  ))}
              </div>
              {failure ? (
                <div className="packet-warning" role="alert">
                  <strong>{failure.message}</strong>
                  <p>{failure.help}</p>
                  {failure.action && (
                    <button className="packet-link" type="button" onClick={() => goToRepair(failure.action!.to)}>
                      {failure.action.label}
                      <ArrowRight size={16} />
                    </button>
                  )}
                </div>
              ) : (
                <p>Generating uses one packet from your plan. Preview the PDF before sharing.</p>
              )}
              {isGenerating && <p role="status">Building the PDF…</p>}
            </div>
          )}
          {generated && (
            <PacketPreview onShareReady={setPreviewReady} source={{ ...generated, url: generated.downloadUrl }} />
          )}
          {stepBlockReason && <p className="packet-hint">{stepBlockReason}</p>}
        </div>
        <footer className="packet-footer">
          {generated ? (
            <details>
              <summary>More actions</summary>
              {!generated.downloadUrl && (
                <p>
                  The saved HTML also includes sale and ownership details, care dates and file metadata. Review it
                  before sharing.
                </p>
              )}
              <button className="packet-link" type="button" onClick={() => void generated.openOriginal()}>
                {generated.downloadUrl ? 'Open original PDF' : 'Open saved HTML original'}
              </button>
              {generated.downloadUrl && typeof navigator.share === 'function' && (
                <button
                  className="packet-link"
                  type="button"
                  disabled={!previewReady}
                  onClick={() => void sharePacket(generated.downloadUrl!, generated.sealCode)}
                >
                  Share from device
                </button>
              )}
              {shareError && <p role="alert">{shareError}</p>}
              <button className="packet-link" type="button" onClick={logSharing} disabled={logged}>
                {logged ? 'Sharing logged' : 'Log that I shared the packet'}
              </button>
              <button
                className="packet-link"
                type="button"
                onClick={() => {
                  close();
                  navigate('/sales');
                }}
              >
                Open Sales
              </button>
            </details>
          ) : (
            <button
              type="button"
              className="cat-btn"
              onClick={
                step === 0
                  ? close
                  : () => {
                      setStep(step - 1);
                      setGenerationFailure(null);
                    }
              }
              disabled={isGenerating}
            >
              {step === 0 ? 'Cancel' : 'Back'}
            </button>
          )}
          {generated ? (
            <button type="button" className="cat-btn" onClick={close}>
              Done
            </button>
          ) : step === 4 && generationFailure?.stopRetry ? (
            <button type="button" className="cat-btn" onClick={close}>
              Close
            </button>
          ) : step === 4 ? (
            <button
              type="button"
              className="cat-btn cat-primary"
              disabled={isGenerating || !horse}
              onClick={() => void generate()}
            >
              {isGenerating ? 'Building PDF…' : generationFailure ? 'Retry sale packet' : 'Generate sale packet'}
            </button>
          ) : (
            <button type="button" className="cat-btn cat-primary" disabled={Boolean(stepBlockReason)} onClick={next}>
              Continue <ArrowRight size={16} />
            </button>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
