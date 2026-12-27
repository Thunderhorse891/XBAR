import { hasMeaningfulWorkspace } from '@/lib/cloudSyncPolicy';
import { workspaceWriteBlockReason } from '@/lib/workspaceWriteGate';
import { stableStringify } from '@/lib/relationalDiff';
import { changeHorsePhoto } from '@/lib/horsePhotoGallery';
import { reviewMedia } from '@/lib/mediaApproval';
import { useEffect, useState } from 'react';
import { normalizePacketWebsite, validatePacketProfile } from '../../api/_lib/packet-branding.js';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  buildDocumentRecord,
  identifierOnAnotherHorse,
  documentIdentityReviewNote,
  resolveDocumentHorseMatch,
  buildSubscriptionForTier,
  createId,
  createShareAccessToken,
  estimateStorageGb,
  guessGalleryKind,
  nowStamp,
  todayStamp,
} from '@/lib/xbarRuntime';
import { normalizeWorkspaceEmail, validateWorkspaceInvitation } from '@/lib/workspaceAccess';
import { apiConfig, isRelationalCloudEnabled, isSupabaseConfigured } from '@/lib/platformConfig';
import { useCloudStore } from '@/store/useCloudStore';
import { hasRoleCapability } from '@/lib/permissions';
import { hasHorsePhoto, isHorsePhotoAsset } from '@/lib/animalPassport';
import { groupDocumentBatchCandidates } from '@/lib/documentBatchIdentity';
import { flagDocumentDuplicates, documentDuplicateNeedsReview, fingerprintDocument } from '@/lib/documentDuplicates';
import { validReviewedDates } from '@/lib/documentDateReview';
import { extractionProducedNothing } from '@/lib/documentIntelligence';
import {
  assessOwnershipDocument,
  documentWithFreshSource,
  documentIdentityCacheNeedsReview,
  inspectDocumentHorseIdentity,
  ownershipReviewBlockers,
  ownershipDocumentReviewKey,
} from '@/lib/ownershipDocumentReview';
import { saleRulesError } from '@/lib/saleRequirements';
import { buildSaleHold } from '@/lib/saleTrustEngine';
import { buildPacketCredential } from '@/lib/localSalePacketGenerator';
import { toPacketDisclosure } from '@/lib/salePacketDisclosure';
import { onWorkspaceSettled, vaultOwnerId } from '@/lib/vaultOwner';
import { clearCloudDeletions, queueCloudDeletions } from '@/lib/cloudDeletionQueue';
import { readRecordsOwner, rememberRecordsOwner } from '@/lib/recordsOwner';
import { featureGate } from '@/lib/commercialEngine';
import { hasActivePaidPlan, isCurrentPaidPlan } from '@/lib/subscriptionDecision';
import { applyTrialToProfile, parseTrialStart } from '@/lib/trialSubscription';
import { buildOfferDecision } from '@/lib/profitIntelligence';
import { scheduleBuyerActivityFollowUp } from '@/lib/salesFollowUp';
import {
  createWorkspaceInvitationInCloud,
  getDocumentAccessUrl,
  loadWorkspaceStorageBytes,
  removeWorkspaceMemberFromCloud,
  revokeWorkspaceInvitationInCloud,
  updateSharedListingChannelsInCloud,
  uploadDocumentAssetToCloud,
  uploadMediaAssetToCloud,
  waitForUploadedRecordReferences,
  upsertSharedListingInCloud,
} from '@/lib/cloudWorkspace';
import { didWorkspaceReadFail, workspaceStateStorage } from '@/lib/workspaceStorage';
import {
  beginVaultWrite,
  finishPendingDocument,
  endVaultWrite,
  referencedVaultKeys,
  storeLocalFile,
  sweepLocalFileVault,
} from '@/lib/localFileVault';
import {
  canMarkTransferClear,
  computeOwnershipConfidence,
  createAuditEvent,
  createOwnershipRecord,
  intakeIdentityChanged,
  photoBatchIdentityChanged,
  isStoragePolicyRefusal,
  normalizeOwnershipRecord,
  validateExpenseReceiptInput,
  summarizeBatch,
  validateAssetPatch,
  validateHorseNoteInput,
  validateLeadInput,
  validateLocationPatch,
  validateNewHorseInput,
  workspaceBackupPayload,
} from '@/store/xbarStoreLogic';
import type { IntakeIdentity } from '@/store/xbarStoreLogic';
import type {
  BreedingEconomics,
  HorseRecord,
  HorseNote,
  IntakeBatch,
  OwnershipStake,
  RoleCapability,
  SaleCredentialSeal,
  SalesLead,
  SharedListingRecord,
  WorkspaceInvitationRecord,
} from '@/types/xbar';
import type { BuyerRoomEvent, DocumentRecord, SalePacketBuild, SubscriptionProfile } from '@/types/xbar';
import { medicalCompletionUpdates, reconcileVetVisit, validateMedicalCompletion } from '@/lib/medicalEvidence';
import { proposeHorseNameRepairs } from '@/lib/horseNameRepair';
import type { ActionResult, DocumentFileProgress, XbarStore } from '@/store/xbarStoreTypes';
import { recoverDocument } from '@/store/documentUploadRecovery';
import {
  WORKSPACE_SCHEMA_VERSION,
  buildHorseInputFromDocuments,
  createEmptyWorkspaceState,
  createExpenseReceiptRecord,
  createHorseFromDocuments,
  createHorseRecord,
  createInitialWorkspaceMember,
  createSharedListingRecord,
  createTimelineEvent,
  initialState,
  isWorkspaceSetup,
  looksLikeLegacyDemoWorkspace,
  normalizeUsage,
  promoteDocument,
  requireRoleCapability,
  restorePersistedState,
  restoreWorkspaceProfile,
  selectPersistedState,
  syncDerivedValues,
} from '@/store/xbarStoreHelpers';

/** Rebuild one readable source's derived claims without changing canonical horse data. */
function promoteSourceDocument(horse: HorseRecord, document: DocumentRecord): HorseRecord {
  const review = inspectDocumentHorseIdentity(document, horse);
  if (
    review.conflictReason ||
    !document.extractedTextPreview?.trim() ||
    extractionProducedNothing(document.processingNote)
  ) {
    return { ...horse, documents: [...new Set([...horse.documents, document.id])] };
  }
  // A fixed source cache is insufficient while its previously promoted values
  // remain on the horse. Replace only this source's derived facts, never other
  // sources or the user's canonical horse fields.
  const sourceFacts = horse.documentFacts.filter((fact) => fact.sourceDocumentId === document.id);
  const refreshedHorse = {
    ...horse,
    documentFacts: horse.documentFacts.filter((fact) => fact.sourceDocumentId !== document.id),
  };
  if (review.missingIdentityReason) {
    return { ...refreshedHorse, documents: [...new Set([...horse.documents, document.id])] };
  }
  // A link or source fact may represent an earlier promotion, including a
  // zero-fact source sent back to review. Without a contribution ledger, do not
  // award speculative readiness points or replay attachment side effects.
  const factsOnly = sourceFacts.length > 0 || horse.documents.includes(document.id);
  const promoted = promoteDocument(refreshedHorse, { ...document, entities: review.sourceEntities }, { factsOnly });
  return {
    ...promoted,
    documentFacts: promoted.documentFacts.map((fact) => {
      if (fact.sourceDocumentId !== document.id) return fact;
      // Preserve human decisions only for an unchanged claim. An acceptance or
      // rejection of an old value must not silently carry onto its replacement.
      const previous = sourceFacts.find(
        (prior) => prior.id === fact.id && prior.label === fact.label && prior.value === fact.value,
      );
      return previous?.decision ? { ...fact, decision: previous.decision } : fact;
    }),
  };
}

/**
 * The subscription a gate INSIDE a store action must evaluate: the real one.
 *
 * These gates decide whether a record may be created — a buyer deal room, a
 * breeding revenue entry, a horse, an invitation, an uploaded asset — so they
 * are write gates, and an owner preview must not relax them.
 *
 * They briefly resolved through `overlayTier`, so that a previewed tier
 * unlocked them the same way it unlocks a screen. The justification was that a
 * preview "only decides which local gate fires first, because every cloud write
 * is still authorized by the API against the real account". That is not true of
 * the ordinary configuration: with relational sync off,
 * `saveWorkspaceBackupToCloud` falls back to a direct
 * `workspace_snapshots` upsert whose RLS checks row ownership and nothing about
 * entitlements. There is no API in that path to refuse anything, so records
 * created under a previewed tier were persisted to the cloud and read back
 * later.
 *
 * Keeping the outer and inner gates in agreement — the reason these were
 * converted in the first place — still holds: both now evaluate the real plan,
 * so an owner previewing Enterprise is refused once, with a message that says
 * they are previewing, rather than passing one gate and failing the next.
 *
 * Named rather than inlined so the intent survives: this is deliberately the
 * real subscription, not an oversight waiting to be "fixed" back to the
 * overlay.
 */
function gateSubscription(subscription: SubscriptionProfile): SubscriptionProfile {
  return subscription;
}

/**
 * Usage for a limit check.
 *
 * Counts and limits both come from the real plan. Overlaying the limits here
 * let a previewed Enterprise allowance authorize records that a Starter
 * workspace then synced to the cloud; `horsesUsed`, `storageUsedGb` and the
 * rest were always real, so only the limit half was ever in question.
 */
function entitledUsage(subscription: SubscriptionProfile): SubscriptionProfile['usage'] {
  return gateSubscription(subscription).usage;
}

/*
 * One document intake at a time, across every entry point.
 *
 * The capacity gate takes its reservation in the same step that installs the
 * records, which is only safe if a second batch cannot start while the first is
 * still uploading and reading. That used to be asserted of the UI -- both entry
 * points disable their submit button during an intake -- and the assertion was
 * wrong: `Documents.tsx` guards on its own `isSubmitting` and
 * `components/saas/flows.tsx` on its own `busy`, two independent component
 * states, so the global create drawer could start an intake while the Documents
 * page was mid-flight. The second preflight then saw neither the first batch's
 * rows nor its reservation, and near the cap both could upload objects before
 * the combined save was rejected.
 *
 * The guarantee belongs here rather than in either screen, because this action
 * is the one thing they share. A failed intake must not wedge the queue, so the
 * chain continues through rejection as well as fulfilment.
 */
let documentIntakeQueue: Promise<unknown> = Promise.resolve();

/*
 * Who a long-running document intake is being performed as. Read at the start
 * of the batch and again at the moment it commits; if it has moved, the batch
 * belongs to an account that is no longer here.
 */
function readIntakeIdentity(): IntakeIdentity {
  const cloud = useCloudStore.getState();
  return { userId: cloud.session?.user?.id ?? '', workspaceId: cloud.workspaceId ?? '' };
}

function recordWriteBlockReason() {
  return workspaceWriteBlockReason(useCloudStore.getState(), readRecordsOwner());
}

function sharedListingContextError(
  horseId: string,
  previous: SharedListingRecord | undefined,
  identity: IntakeIdentity,
): string | null {
  const state = useXbarStore.getState();
  const cloud = useCloudStore.getState();
  const recordedOwner = readRecordsOwner();
  const current = state.sharedListings.find((item) => item.horseId === horseId && item.state !== 'Archived');
  if (
    intakeIdentityChanged(identity, readIntakeIdentity()) ||
    (recordedOwner && recordedOwner !== vaultOwnerId()) ||
    stableStringify(current) !== stableStringify(previous) ||
    !state.horses.some((horse) => horse.id === horseId)
  )
    return 'The account, workspace or listing changed. Reload before changing buyer access.';
  return (
    requireRoleCapability(state.currentRole, 'manageSharedAccess') ??
    (identity.userId ? requireRoleCapability(cloud.workspaceRole, 'manageSharedAccess') : null) ??
    null
  );
}

function serializeDocumentIntake(operation: () => Promise<ActionResult>): Promise<ActionResult> {
  // A queued action belongs to the account that clicked, even if another
  // intake or a reconnect retry delays execution past a session change.
  const origin = readIntakeIdentity();
  const run = async () => {
    if (intakeIdentityChanged(origin, readIntakeIdentity()))
      return { ok: false, message: 'The account or ranch changed. Reopen the original ranch before uploading.' };
    return operation();
  };
  const result = documentIntakeQueue.then(run, run);
  documentIntakeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function horseArchiveContextError(capability: RoleCapability = 'editHorse'): string | null {
  const cloud = useCloudStore.getState();
  const owner = vaultOwnerId();
  const recordedOwner = readRecordsOwner();
  if (recordedOwner && recordedOwner !== owner) {
    return 'These records belong to another workspace. Reopen their workspace before changing the roster.';
  }
  // A configured local record set can remain visible while cloud reconciliation
  // is pending or locked. Never archive it under a new identity or stale role.
  if (isSupabaseConfigured() || cloud.session || cloud.workspaceId) {
    if (
      !cloud.session?.user?.id ||
      !cloud.workspaceReady ||
      !cloud.autosaveReady ||
      !cloud.autosaveUnlocked ||
      !recordedOwner
    ) {
      return 'Wait for this workspace to finish loading, or resolve its sync warning, before changing the roster.';
    }
    return requireRoleCapability(cloud.workspaceRole, capability) ?? null;
  }
  return null;
}

export const useXbarStore = create<XbarStore>()(
  persist(
    (set, get) => ({
      ...initialState,
      setCurrentRole: (role) => set({ currentRole: role }),
      initializeWorkspace: (profile) => {
        const setupDenied = requireRoleCapability(get().currentRole, 'manageSettings');
        if (setupDenied)
          return {
            ok: false,
            message:
              get().currentRole === 'Pending access'
                ? 'Ranch access must be verified before creating or changing a workspace.'
                : setupDenied,
          };
        const businessName = profile.businessName?.trim() ?? '';
        const ranchName = profile.ranchName?.trim() ?? '';
        if (!businessName || !ranchName) {
          return { ok: false, message: 'Business name and ranch name are required to create the workspace.' };
        }

        const current = get();
        const recordsOwner = readRecordsOwner();
        if (
          hasMeaningfulWorkspace({ workspace: selectPersistedState(current) }) &&
          recordsOwner !== 'local' &&
          recordsOwner !== vaultOwnerId()
        ) {
          return {
            ok: false,
            message: 'These existing records need an explicit ownership review before creating a different ranch.',
          };
        }
        const nextProfile = restoreWorkspaceProfile({
          ...current.workspaceProfile,
          ...profile,
          businessName,
          ranchName,
          setupCompleteAt: current.workspaceProfile.setupCompleteAt || nowStamp(),
        });
        const resetLegacyDemo = looksLikeLegacyDemoWorkspace(selectPersistedState(current));
        const seedState = resetLegacyDemo ? createEmptyWorkspaceState() : selectPersistedState(current);
        const createdInitialAdmin = seedState.workspaceMembers.length === 0;
        const workspaceMembers = createdInitialAdmin
          ? [createInitialWorkspaceMember(nextProfile)]
          : seedState.workspaceMembers;
        const derived = syncDerivedValues({
          horses: seedState.horses,
          salesLeads: seedState.salesLeads,
          sharedListings: seedState.sharedListings,
          sharedAccess: seedState.sharedAccess,
          workspaceMembers,
          workspaceInvitations: seedState.workspaceInvitations,
          subscription: seedState.subscription,
        });

        set({
          ...seedState,
          currentRole: createdInitialAdmin ? 'Admin' : current.currentRole,
          subscription: derived.subscription,
          sharedAccess: derived.sharedAccess,
          horses: derived.horses,
          workspaceMembers,
          workspaceProfile: nextProfile,
        });

        /*
         * The CREATION path, which is the one first-run actually takes.
         *
         * `initializeWorkspace` has two success returns, and the marker was
         * only on the second — the profile update. `SetupWorkspace.tsx` calls
         * this action and navigates away, so a brand-new local ranch on a
         * Supabase-configured deployment carried no owner marker at all, and
         * the sweep withheld itself forever: blobs from deleted documents,
         * receipts and packets accumulating until the rancher happened to edit
         * their profile.
         */
        rememberRecordsOwner(vaultOwnerId());

        return {
          ok: true,
          message: resetLegacyDemo
            ? 'Workspace created and legacy starter records were cleared.'
            : 'Workspace created.',
        };
      },
      resetWorkspace: () => {
        // Replace every data slice with the empty initial state. Actions are not
        // part of initialState, so they are preserved by the shallow merge.
        set({ ...initialState });
        // The queued ids named records that are gone from this device now.
        clearCloudDeletions();
      },
      updateWorkspaceProfile: (patch) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSettings');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const current = get();
        const merged = { ...current.workspaceProfile, ...patch };
        try {
          validatePacketProfile(merged);
        } catch (error) {
          return { ok: false, message: error instanceof Error ? error.message : 'Ranch branding is invalid.' };
        }
        const nextProfile = restoreWorkspaceProfile({
          ...merged,
          ...(merged.website !== undefined ? { website: normalizePacketWebsite(merged.website) } : {}),
        });
        const workspaceMembers = current.workspaceMembers.map((member, index) =>
          index === 0 && member.source === 'Owner'
            ? {
                ...member,
                email: normalizeWorkspaceEmail(nextProfile.operationsEmail) || member.email,
              }
            : member,
        );
        const derived = syncDerivedValues({
          horses: current.horses,
          salesLeads: current.salesLeads,
          sharedListings: current.sharedListings,
          sharedAccess: current.sharedAccess,
          workspaceMembers,
          workspaceInvitations: current.workspaceInvitations,
          subscription: current.subscription,
        });
        set({
          workspaceProfile: nextProfile,
          workspaceMembers,
          subscription: derived.subscription,
          sharedAccess: derived.sharedAccess,
          horses: derived.horses,
        });
        // The UPDATE path. Both returns claim the records, because either one
        // can be the moment this browser first has a workspace to own.
        rememberRecordsOwner(vaultOwnerId());
        return { ok: true, message: 'Workspace profile updated.' };
      },
      applySubscriptionTier: (tier, options = {}) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageBilling');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        // Entitlement, not price: the stored rate outlives a cancellation, so
        // this refused to re-apply a tier the workspace had lapsed out of.
        if (isCurrentPaidPlan(state.subscription, tier)) {
          return { ok: false, message: `${tier} is already the active plan.` };
        }

        const subscription = buildSubscriptionForTier(state.subscription, tier, {
          billingState: options.billingState ?? 'Manual Billing',
        });
        const derived = syncDerivedValues({
          horses: state.horses,
          salesLeads: state.salesLeads,
          sharedListings: state.sharedListings,
          sharedAccess: state.sharedAccess,
          workspaceMembers: state.workspaceMembers,
          workspaceInvitations: state.workspaceInvitations,
          subscription,
        });
        set({
          subscription: derived.subscription,
          sharedAccess: derived.sharedAccess,
          horses: derived.horses,
        });
        return { ok: true, message: `${tier} is now active for this workspace. Limits and features updated.` };
      },
      startTrialSubscription: (trialStart) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageBilling');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        if (!parseTrialStart(trialStart)) {
          return { ok: false, message: 'The trial start time was not recognized, so the trial was not started.' };
        }
        // One trial per workspace: a recorded start — active or long expired —
        // can never be restarted.
        if (state.subscription.trialStart) {
          return { ok: false, message: 'This workspace has already used its Professional trial.' };
        }
        if (hasActivePaidPlan(state.subscription)) {
          return {
            ok: false,
            message: 'This workspace already has an active paid plan, so there is no trial to start.',
          };
        }

        const subscription = applyTrialToProfile({ ...state.subscription, trialStart }, new Date());
        const derived = syncDerivedValues({
          horses: state.horses,
          salesLeads: state.salesLeads,
          sharedListings: state.sharedListings,
          sharedAccess: state.sharedAccess,
          workspaceMembers: state.workspaceMembers,
          workspaceInvitations: state.workspaceInvitations,
          subscription,
        });
        set({
          subscription: derived.subscription,
          sharedAccess: derived.sharedAccess,
          horses: derived.horses,
        });
        return { ok: true, message: 'Professional trial started — 14 days of full Professional access.' };
      },
      toggleSharedListing: async (horseId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSharedAccess');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        const listingIdentity = readIntakeIdentity();
        if (!state.horses.some((horse) => horse.id === horseId)) {
          return { ok: false, message: 'Horse record not found for shared access.' };
        }

        const existingListing = state.sharedListings.find(
          (listing) => listing.horseId === horseId && listing.state !== 'Archived',
        );
        const isActive = Boolean(existingListing);
        let cloudListing = existingListing
          ? {
              ...existingListing,
              state: 'Archived' as const,
              updatedAt: todayStamp(),
            }
          : createSharedListingRecord(horseId, {
              state: 'Draft',
            });

        if (isSupabaseConfigured()) {
          const before = sharedListingContextError(horseId, existingListing, listingIdentity);
          if (before) return { ok: false, message: before };
          const cloudResult = await upsertSharedListingInCloud(cloudListing, {
            previous: existingListing,
            expectedIdentity: listingIdentity,
          });
          if (!cloudResult.ok) {
            return { ok: false, message: cloudResult.message };
          }
          cloudListing = cloudResult.listing;
        }
        const changed = sharedListingContextError(horseId, existingListing, listingIdentity);
        if (changed) return { ok: false, message: changed };

        set((state) => {
          const nextSharedListings = existingListing
            ? state.sharedListings.map((listing) =>
                listing.id === existingListing.id
                  ? {
                      ...cloudListing,
                    }
                  : listing,
              )
            : [cloudListing, ...state.sharedListings];

          const horses = state.horses.map((horse) =>
            horse.id === horseId
              ? {
                  ...horse,
                  sale: {
                    ...horse.sale,
                    watchlistCount: Math.max(0, horse.sale.watchlistCount + (existingListing ? -1 : 1)),
                  },
                }
              : horse,
          );

          return {
            sharedListings: nextSharedListings,
            ...syncDerivedValues({
              horses,
              salesLeads: state.salesLeads,
              sharedListings: nextSharedListings,
              sharedAccess: state.sharedAccess,
              workspaceMembers: state.workspaceMembers,
              workspaceInvitations: state.workspaceInvitations,
              subscription: state.subscription,
            }),
          };
        });
        return {
          ok: true,
          message: isActive ? 'Horse removed from shared access.' : 'Horse added to shared access.',
          id: horseId,
        };
      },
      confirmSharedListingRelease: async (horseId, confirmedBy) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSharedAccess');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const state = get();
        const listingIdentity = readIntakeIdentity();
        const horse = state.horses.find((item) => item.id === horseId);
        const listing = state.sharedListings.find((item) => item.horseId === horseId && item.state !== 'Archived');
        if (!horse || !listing) return { ok: false, message: 'Create the buyer listing before confirming release.' };
        const hold = buildSaleHold(
          horse,
          state.documents,
          state.ownershipRecords.find((record) => record.horseId === horseId),
        );
        if (hold.held) return { ok: false, message: `Release blocked: ${hold.reasons[0]}` };
        if (!confirmedBy.trim())
          return { ok: false, message: 'Authorized seller name is required for legal release confirmation.' };

        let nextListing: SharedListingRecord = {
          ...listing,
          releaseConfirmedAt: nowStamp(),
          releaseConfirmedBy: confirmedBy.trim(),
          releaseConfirmationVersion: 'buyer-packet-release-v1',
          updatedAt: todayStamp(),
        };
        if (isSupabaseConfigured()) {
          const before = sharedListingContextError(horseId, listing, listingIdentity);
          if (before) return { ok: false, message: before };
          const cloudResult = await upsertSharedListingInCloud(nextListing, {
            previous: listing,
            expectedIdentity: listingIdentity,
          });
          if (!cloudResult.ok) return cloudResult;
          nextListing = cloudResult.listing;
        }
        const changed = sharedListingContextError(horseId, listing, listingIdentity);
        if (changed) return { ok: false, message: changed };
        const auditEvent = createAuditEvent({
          actor: get().currentRole,
          action: 'status-change',
          entityType: 'shared-access',
          entityId: listing.id,
          summary: `${confirmedBy.trim()} confirmed legal release for the buyer packet.`,
          context: { horseId, releaseVersion: 'buyer-packet-release-v1' },
        });
        set((current) => ({
          sharedListings: current.sharedListings.map((item) => (item.id === listing.id ? nextListing : item)),
          auditEvents: [auditEvent, ...current.auditEvents].slice(0, 500),
        }));
        return { ok: true, message: `${confirmedBy.trim()} confirmed the buyer packet release.`, id: horseId };
      },
      recordSharedChannel: async (horseId, channel) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSharedAccess');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const state = get();
        const listingIdentity = readIntakeIdentity();
        const horse = state.horses.find((item) => item.id === horseId);
        const listing = state.sharedListings.find((item) => item.horseId === horseId && item.state !== 'Archived');
        if (!horse || !listing) return { ok: false, message: 'Create the buyer listing before sharing.' };
        const hold = buildSaleHold(
          horse,
          state.documents,
          state.ownershipRecords.find((record) => record.horseId === horseId),
        );
        if (hold.held) return { ok: false, message: `Buyer packet is on hold: ${hold.reasons[0]}` };
        if (!listing.releaseConfirmedAt || !listing.releaseConfirmedBy) {
          return {
            ok: false,
            message: 'Authorized seller release confirmation is required before sharing the buyer packet.',
          };
        }
        let nextListing: SharedListingRecord = {
          ...listing,
          state: listing.state === 'Draft' ? 'Live' : listing.state,
          channels: listing.channels.includes(channel) ? listing.channels : [...listing.channels, channel],
          lastSharedAt: todayStamp(),
          updatedAt: todayStamp(),
        };
        if (isSupabaseConfigured()) {
          const before = sharedListingContextError(horseId, listing, listingIdentity);
          if (before) return { ok: false, message: before };
          const cloudResult = await updateSharedListingChannelsInCloud({
            listing,
            channel,
            expectedIdentity: listingIdentity,
          });
          if (!cloudResult.ok) {
            return {
              ok: false,
              message: `Buyer packet share was not recorded in the cloud audit trail: ${cloudResult.message}`,
            };
          }
          nextListing = cloudResult.listing;
        }
        const changed = sharedListingContextError(horseId, listing, listingIdentity);
        if (changed) return { ok: false, message: changed };

        // Callers captured the link before awaiting this action. A newer remote
        // archive, release withdrawal or credential change must not distribute
        // that stale link or create a successful-share audit event.
        if (
          nextListing.state !== 'Live' ||
          !nextListing.releaseConfirmedAt ||
          !nextListing.releaseConfirmedBy ||
          nextListing.sharePath !== listing.sharePath ||
          nextListing.accessMode !== listing.accessMode ||
          nextListing.shareToken !== listing.shareToken
        ) {
          set((current) => ({
            sharedListings: current.sharedListings.map((item) => (item.id === listing.id ? nextListing : item)),
          }));
          return {
            ok: false,
            message: 'Buyer access changed on another device. Review the current listing before sharing.',
          };
        }

        const auditEvent = createAuditEvent({
          actor: state.currentRole,
          action: 'shared',
          entityType: 'shared-access',
          entityId: listing.id,
          summary: `Buyer packet shared through ${channel}.`,
          context: { horseId, channel },
        });
        set((current) => ({
          sharedListings: current.sharedListings.map((item) => (item.id === listing.id ? nextListing : item)),
          auditEvents: [auditEvent, ...current.auditEvents].slice(0, 500),
        }));
        return { ok: true, message: 'Buyer packet share recorded.', id: horseId };
      },
      rotateSharedListingToken: async (horseId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSharedAccess');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        const listingIdentity = readIntakeIdentity();
        const existingListing = state.sharedListings.find(
          (listing) => listing.horseId === horseId && listing.state !== 'Archived',
        );
        if (!existingListing) {
          return { ok: false, message: 'Shared listing not found for this horse.' };
        }

        let nextListing: SharedListingRecord = {
          ...existingListing,
          shareToken: createShareAccessToken(),
          tokenIssuedAt: todayStamp(),
          updatedAt: todayStamp(),
        };

        if (isSupabaseConfigured()) {
          const before = sharedListingContextError(horseId, existingListing, listingIdentity);
          if (before) return { ok: false, message: before };
          const cloudResult = await upsertSharedListingInCloud(nextListing, {
            previous: existingListing,
            expectedIdentity: listingIdentity,
          });
          if (!cloudResult.ok) {
            return { ok: false, message: cloudResult.message };
          }
          nextListing = cloudResult.listing;
        }
        const changed = sharedListingContextError(horseId, existingListing, listingIdentity);
        if (changed) return { ok: false, message: changed };

        set((state) => ({
          sharedListings: state.sharedListings.map((listing) =>
            listing.id === existingListing.id
              ? {
                  ...nextListing,
                }
              : listing,
          ),
        }));

        return { ok: true, message: 'Share token rotated.', id: horseId };
      },
      updateSharedListingAccessMode: async (horseId, accessMode) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSharedAccess');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        const listingIdentity = readIntakeIdentity();
        const existingListing = state.sharedListings.find(
          (listing) => listing.horseId === horseId && listing.state !== 'Archived',
        );
        if (!existingListing) {
          return { ok: false, message: 'Shared listing not found for this horse.' };
        }

        const needsToken = accessMode === 'Private Token' && !existingListing.shareToken.trim();
        let nextListing: SharedListingRecord = {
          ...existingListing,
          accessMode,
          ...(needsToken ? { shareToken: createShareAccessToken(), tokenIssuedAt: todayStamp() } : {}),
          updatedAt: todayStamp(),
        };

        if (isSupabaseConfigured()) {
          const before = sharedListingContextError(horseId, existingListing, listingIdentity);
          if (before) return { ok: false, message: before };
          const cloudResult = await upsertSharedListingInCloud(nextListing, {
            previous: existingListing,
            expectedIdentity: listingIdentity,
          });
          if (!cloudResult.ok) {
            return { ok: false, message: cloudResult.message };
          }
          nextListing = cloudResult.listing;
        }
        const changed = sharedListingContextError(horseId, existingListing, listingIdentity);
        if (changed) return { ok: false, message: changed };

        set((state) => ({
          sharedListings: state.sharedListings.map((listing) =>
            listing.id === existingListing.id
              ? {
                  ...nextListing,
                }
              : listing,
          ),
        }));

        return {
          ok: true,
          message: accessMode === 'Public Link' ? 'Sale link is now public.' : 'Sale link now requires a token.',
          id: horseId,
        };
      },
      inviteWorkspaceMember: async (email, role) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSettings');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        const validationError = validateWorkspaceInvitation({
          email,
          role,
          members: state.workspaceMembers,
          invitations: state.workspaceInvitations,
          seatLimit: entitledUsage(state.subscription).seatLimit,
          sharedAccessSeatLimit: entitledUsage(state.subscription).sharedAccessSeatLimit,
        });

        if (validationError) {
          return { ok: false, message: validationError };
        }

        const invite: WorkspaceInvitationRecord = {
          id: createId('invite'),
          email: normalizeWorkspaceEmail(email),
          role,
          status: 'Pending',
          invitedBy:
            state.workspaceProfile.ranchManagerName.trim() ||
            state.workspaceProfile.businessName.trim() ||
            'Workspace Admin',
          invitedAt: nowStamp(),
        };

        if (isSupabaseConfigured()) {
          const cloudResult = await createWorkspaceInvitationInCloud(invite);
          if (!cloudResult.ok) {
            return { ok: false, message: cloudResult.message };
          }

          // Fire invite email via API (best-effort — don't block on failure)
          try {
            const session = useCloudStore.getState().session;
            const accessToken = session?.access_token ?? '';
            const apiBase = apiConfig.baseUrl || (typeof window !== 'undefined' ? window.location.origin : '');
            await fetch(`${apiBase}/api/invite`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
              body: JSON.stringify({
                email: invite.email,
                role: invite.role,
                workspaceId: useCloudStore.getState().workspaceId,
                invitationId: invite.id,
              }),
            });
          } catch {
            /* non-critical */
          }
        }

        const workspaceInvitations = [invite, ...state.workspaceInvitations];
        const derived = syncDerivedValues({
          horses: state.horses,
          salesLeads: state.salesLeads,
          sharedListings: state.sharedListings,
          sharedAccess: state.sharedAccess,
          workspaceMembers: state.workspaceMembers,
          workspaceInvitations,
          subscription: state.subscription,
        });

        set({
          workspaceInvitations,
          subscription: derived.subscription,
          sharedAccess: derived.sharedAccess,
          horses: derived.horses,
        });

        return { ok: true, message: `Invite reserved for ${invite.email}.`, id: invite.id };
      },
      revokeWorkspaceInvitation: async (invitationId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSettings');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        if (!state.workspaceInvitations.some((invite) => invite.id === invitationId && invite.status === 'Pending')) {
          return { ok: false, message: 'Pending invite not found.' };
        }

        if (isSupabaseConfigured()) {
          const cloudResult = await revokeWorkspaceInvitationInCloud(invitationId);
          if (!cloudResult.ok) {
            return { ok: false, message: cloudResult.message };
          }
        }

        const workspaceInvitations = state.workspaceInvitations.map((invite) =>
          invite.id === invitationId
            ? {
                ...invite,
                status: 'Revoked' as const,
                revokedAt: nowStamp(),
              }
            : invite,
        );
        const derived = syncDerivedValues({
          horses: state.horses,
          salesLeads: state.salesLeads,
          sharedListings: state.sharedListings,
          sharedAccess: state.sharedAccess,
          workspaceMembers: state.workspaceMembers,
          workspaceInvitations,
          subscription: state.subscription,
        });

        set({
          workspaceInvitations,
          subscription: derived.subscription,
          sharedAccess: derived.sharedAccess,
          horses: derived.horses,
        });

        return { ok: true, message: 'Invite revoked.', id: invitationId };
      },
      activateWorkspaceInvitation: (invitationId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSettings');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        const invite = state.workspaceInvitations.find((item) => item.id === invitationId && item.status === 'Pending');
        if (!invite) {
          return { ok: false, message: 'Pending invite not found.' };
        }

        const workspaceInvitations = state.workspaceInvitations.map((item) =>
          item.id === invitationId
            ? {
                ...item,
                status: 'Accepted' as const,
                acceptedAt: nowStamp(),
              }
            : item,
        );
        const workspaceMembers = [
          {
            id: createId('member'),
            email: invite.email,
            role: invite.role,
            status: 'Active' as const,
            invitedAt: invite.invitedAt,
            joinedAt: nowStamp(),
            source: 'Invite' as const,
          },
          ...state.workspaceMembers.filter((member) => normalizeWorkspaceEmail(member.email) !== invite.email),
        ];
        const derived = syncDerivedValues({
          horses: state.horses,
          salesLeads: state.salesLeads,
          sharedListings: state.sharedListings,
          sharedAccess: state.sharedAccess,
          workspaceMembers,
          workspaceInvitations,
          subscription: state.subscription,
        });

        set({
          workspaceMembers,
          workspaceInvitations,
          subscription: derived.subscription,
          sharedAccess: derived.sharedAccess,
          horses: derived.horses,
        });

        return { ok: true, message: `${invite.email} is now active.`, id: invitationId };
      },
      removeWorkspaceMember: async (memberId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSettings');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        const member = state.workspaceMembers.find((item) => item.id === memberId);
        if (!member) {
          return { ok: false, message: 'Workspace member not found.' };
        }

        const activeAdmins = state.workspaceMembers.filter((item) => item.status === 'Active' && item.role === 'Admin');
        if (member.role === 'Admin' && member.status === 'Active' && activeAdmins.length <= 1) {
          return { ok: false, message: 'Keep at least one active admin on the workspace.' };
        }

        if (isSupabaseConfigured()) {
          const cloudResult = await removeWorkspaceMemberFromCloud(member);
          if (!cloudResult.ok) {
            return { ok: false, message: cloudResult.message };
          }
        }

        const workspaceMembers = state.workspaceMembers.filter((item) => item.id !== memberId);
        const derived = syncDerivedValues({
          horses: state.horses,
          salesLeads: state.salesLeads,
          sharedListings: state.sharedListings,
          sharedAccess: state.sharedAccess,
          workspaceMembers,
          workspaceInvitations: state.workspaceInvitations,
          subscription: state.subscription,
        });

        set({
          workspaceMembers,
          subscription: derived.subscription,
          sharedAccess: derived.sharedAccess,
          horses: derived.horses,
        });

        return { ok: true, message: `${member.email} removed from the workspace.`, id: memberId };
      },
      addHorse: (input) => {
        const syncBlocked = recordWriteBlockReason();
        if (syncBlocked) return { ok: false, message: syncBlocked };
        const deniedMessage = requireRoleCapability(get().currentRole, 'createHorse');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const validationError = validateNewHorseInput(input);
        if (validationError) {
          return { ok: false, message: validationError };
        }

        const horse = createHorseRecord(input, get().workspaceProfile);
        const ownershipRecord = createOwnershipRecord(horse);
        set((state) => ({
          horses: [horse, ...state.horses],
          ownershipRecords: [ownershipRecord, ...state.ownershipRecords],
          subscription: {
            ...state.subscription,
            usage: { ...state.subscription.usage, horsesUsed: state.horses.length + 1 },
          },
        }));
        return { ok: true, message: `${horse.name} is now live in the horse portfolio.`, id: horse.id };
      },
      retryDocumentUpload: (key) =>
        serializeDocumentIntake(async () => {
          set({ documentIntakeProgress: { retryKey: key, processed: 0, total: 1, phase: 'Checking saved file' } });
          try {
            return await recoverDocument(key, get, set);
          } finally {
            set({ documentIntakeProgress: null });
          }
        }),
      createDocumentIntake: async (intakeInput) =>
        serializeDocumentIntake(async () => {
          const syncBlocked = recordWriteBlockReason();
          if (syncBlocked) return { ok: false, message: syncBlocked };
          const { files, horseId, source, uploadedBy, label, createHorseFromBatch } = intakeInput;
          // Creating horse profiles from a batch creates horses: it needs
          // createHorse, not just the right to upload a paper.
          const deniedMessage =
            requireRoleCapability(get().currentRole, 'uploadDocuments') ??
            (createHorseFromBatch ? requireRoleCapability(get().currentRole, 'createHorse') : undefined);
          if (deniedMessage) {
            return { ok: false, message: deniedMessage };
          }

          const fileList = files.filter(Boolean);
          if (!fileList.length) {
            return { ok: false, message: 'Select at least one file to upload.' };
          }

          if (!uploadedBy.trim()) {
            return { ok: false, message: 'Uploaded by is required before uploading.' };
          }

          /*
           * Whose workspace this batch is FOR, captured before any awaiting
           * starts. See the check beside the commit below.
           */
          const intakeIdentity = readIntakeIdentity();
          const intakeOwner = vaultOwnerId();

          const state = get();
          const storageIncrease = estimateStorageGb(fileList);
          const planUsage = entitledUsage(state.subscription);
          /*
           * When the authoritative total cannot be read we stop uploading, but we
           * do NOT stop the intake. Refusing outright would mean a rancher in a
           * barn with no signal cannot add a document at all -- and keeping the
           * bytes on the device when the cloud will not take them is the whole
           * local-first promise this file makes everywhere else.
           *
           * Declining the upload is also what keeps the storage trigger happy: a
           * document with no `storagePath` carries no `fileSizeBytes`, so it
           * pushes `size_bytes: 0` and cannot be the over-cap row that fails the
           * batched documents upsert and freezes every later table.
           */
          let cloudUploadsAllowed = true;
          let capacityUnverified = false;
          if (isSupabaseConfigured()) {
            try {
              const storedBytes = await loadWorkspaceStorageBytes();
              const incomingBytes = fileList.reduce((total, file) => total + file.size, 0);
              /*
               * The RPC is authoritative about PERSISTED ROWS, not about bytes.
               * It sums `documents` AND `sale_packets`, and a row lands about 1.6
               * seconds after its object does -- CloudBootstrap's autosave
               * debounce. A second batch started inside that window would be
               * measured against a total that predates the first one, and both
               * could pass just under the cap.
               *
               * Staged bytes are ADDED to that total, never compared with it.
               * Comparing was wrong because the two quantities have different
               * scopes: a local document total carries no sale packets, so in a
               * workspace holding more packet bytes than staged document bytes
               * the server total won the comparison and the staged files dropped
               * out of the sum entirely. What the server cannot know yet is
               * exactly this -- objects already in the bucket whose rows have not
               * been accepted -- so it is the one thing the client may add.
               *
               * Counted in exact bytes as each upload succeeds, NOT from
               * `storageUsedGb`: that field goes through `normalizeUsage`,
               * `Math.round(value * 1000) / 1000`, three decimals of a gigabyte
               * or about 1 MiB, so anything under roughly half of that rounds to
               * a zero increment and a run of small batches would keep measuring
               * itself against the pre-upload total.
               *
               * This closes the window within a client. Two devices uploading in
               * the same instant still meet at the storage trigger, which is the
               * backstop and stays one -- a client-side reservation cannot be
               * atomic across devices. A reload before the first push also clears
               * the staged counter; the next autosave lands ~1.6s later and the
               * trigger covers that window too.
               */
              const knownBytes = storedBytes + useCloudStore.getState().stagedStorageBytes;
              if (knownBytes + incomingBytes > planUsage.storageLimitGb * 1024 * 1024 * 1024) {
                // Known to be over cap: refusing is right, and it is the one
                // answer the customer can act on by upgrading.
                return {
                  ok: false,
                  message: 'Storage limit reached for the current plan. Upgrade before adding more files.',
                };
              }
            } catch {
              console.warn('Cloud storage usage could not be checked; keeping this batch on the device.');
              cloudUploadsAllowed = false;
              capacityUnverified = true;
            }
          } else if (planUsage.storageUsedGb + storageIncrease > planUsage.storageLimitGb) {
            return {
              ok: false,
              message: 'Storage limit reached for the current plan. Upgrade before adding more files.',
            };
          }

          // Surface live progress: on-device OCR of a large batch can take a
          // while, so the UI shows "Reading N of M" instead of a silent spinner.
          const totalFiles = fileList.length;
          let processedFiles = 0;
          const progress: DocumentFileProgress[] = fileList.map((file) => ({
            id: createId('doc'),
            name: file.name,
            status: 'Preparing',
          }));
          const showProgress = (index: number, status: DocumentFileProgress['status']) => {
            progress[index] = { ...progress[index], status };
            if (vaultOwnerId() === intakeOwner && readIntakeIdentity().userId === intakeIdentity.userId)
              set({
                documentIntakeProgress: {
                  processed: processedFiles,
                  total: totalFiles,
                  phase: 'Reading documents',
                  files: [...progress],
                },
              });
          };
          showProgress(0, 'Preparing');

          /*
           * Every file's blob is written before the ONE `set` at the end installs
           * the records that reference them. Until then the bytes sit in the vault
           * with nothing pointing at them, which is precisely what the sweep
           * deletes — so a cloud reconciliation settling mid-batch destroyed a
           * file this was in the middle of saving, and the record installed
           * afterwards pointed at a key that no longer existed.
           */
          // Bytes this batch actually put in the on-device vault. `storeLocalFile`
          // can fail -- an exhausted IndexedDB quota is the ordinary way -- and
          // those records are installed as metadata only.
          let localStoredBytes = 0;

          await beginVaultWrite();
          try {
            const selectedHorse = state.horses.find((horse) => horse.id === horseId);
            const batchId = createId('batch');
            // Commit the bytes and their retry identity together, before the
            // first object transfer. The object and row share this immutable ID.
            const staged = await Promise.all(
              fileList.map(async (file, index) => {
                const pendingUpload =
                  isSupabaseConfigured() && intakeIdentity.workspaceId && intakeIdentity.userId
                    ? { userId: intakeIdentity.userId, documentId: progress[index].id, horseId, source, uploadedBy }
                    : undefined;
                try {
                  const localFileKey = await storeLocalFile(file, file.name, file.type, intakeOwner, { pendingUpload });
                  localStoredBytes += file.size;
                  return localFileKey;
                } catch {
                  console.error('On-device file storage failed; keep the original until cloud confirmation.');
                  return undefined;
                }
              }),
            );
            // Fingerprint legacy originals once, using the same authorized file
            // resolver as Open file. Only equal-size candidates can be exact
            // duplicates; no arbitrary remote links are fetched here.
            const incomingSizes = new Set(fileList.map((file) => file.size));
            const legacyHashes = new Map<string, string>();
            let uncheckedLegacy = 0;
            for (const existing of get().documents) {
              if (existing.state === 'Archived' || existing.contentSha256) continue;
              if (existing.fileSizeBytes && !incomingSizes.has(existing.fileSizeBytes)) continue;
              if (existing.fileUrl || (!existing.storagePath && !existing.localFileKey)) {
                uncheckedLegacy += 1;
                continue;
              }
              let release: (() => void) | undefined;
              try {
                const access = await getDocumentAccessUrl(existing);
                if (!access.ok) {
                  uncheckedLegacy += 1;
                  continue;
                }
                release = access.release;
                const response = await fetch(access.url);
                if (!response.ok) throw new Error('Stored original could not be read.');
                const blob = await response.blob();
                legacyHashes.set(existing.id, await fingerprintDocument(blob));
              } catch {
                uncheckedLegacy += 1;
              } finally {
                release?.();
              }
            }
            const duplicateIndex = get().documents.map((document) =>
              legacyHashes.has(document.id) ? { ...document, contentSha256: legacyHashes.get(document.id) } : document,
            );
            let documents: DocumentRecord[] = await Promise.all(
              fileList.map(async (file, index) => {
                let uploadedAsset: Awaited<ReturnType<typeof uploadDocumentAssetToCloud>> = null;
                const syncBlocked = recordWriteBlockReason();
                if (syncBlocked) throw new Error(syncBlocked);
                const documentId = progress[index].id;
                if (cloudUploadsAllowed) {
                  try {
                    if (isSupabaseConfigured()) showProgress(index, 'Uploading');
                    uploadedAsset = await uploadDocumentAssetToCloud({
                      file,
                      documentId,
                      horseId: selectedHorse?.id ?? horseId,
                      expectedIdentity: intakeIdentity,
                      onChecking: () => showProgress(index, 'Checking saved file'),
                    });
                  } catch {
                    console.warn('Cloud document upload could not be confirmed.');
                  }
                }
                const document = await buildDocumentRecord({
                  file,
                  uploadedBy,
                  source,
                  selectedHorse,
                  horses: get().horses,
                  existingDocuments: duplicateIndex,
                });
                const localFileKey = uploadedAsset ? undefined : staged[index];
                processedFiles += 1;
                showProgress(
                  index,
                  uploadedAsset ? 'Checking saved file' : localFileKey ? 'Only on this device' : 'Retry',
                );
                return {
                  ...document,
                  id: documentId,
                  batchId,
                  fileName: file.name,
                  mimeType: file.type || undefined,
                  fileSizeBytes: uploadedAsset ? file.size : undefined,
                  localFileKey,
                  storagePath: uploadedAsset?.storagePath,
                };
              }),
            );
            documents = flagDocumentDuplicates(documents, duplicateIndex);
            const duplicateCount = documents.filter(documentDuplicateNeedsReview).length;
            const currentHorses = get().horses;
            const batchConflicts = new Map<string, string>();
            let createdHorseBundles =
              !selectedHorse && createHorseFromBatch
                ? groupDocumentBatchCandidates(
                    documents.filter((document) => !document.horseId).map(documentWithFreshSource),
                  )
                    .map(({ documents: groupedDocuments, reviewReason }) => {
                      if (reviewReason) {
                        groupedDocuments.forEach((document) => batchConflicts.set(document.id, reviewReason));
                        return null;
                      }
                      // A duplicate hint must never remove contradictory identity
                      // evidence from the batch. Hold the entire group for review.
                      if (groupedDocuments.some(documentDuplicateNeedsReview)) return null;
                      const sourceDocuments = groupedDocuments;
                      const horseInput = buildHorseInputFromDocuments(sourceDocuments, state.workspaceProfile);
                      if (!horseInput) return null;
                      const proposedHorse = createHorseRecord(horseInput, state.workspaceProfile);
                      const sourceScreens = groupedDocuments.map((document) =>
                        inspectDocumentHorseIdentity(document, proposedHorse),
                      );
                      const sourceConflict =
                        sourceScreens.find((screen) => screen.conflictReason)?.conflictReason ||
                        sourceScreens.find((screen) => screen.missingIdentityReason)?.missingIdentityReason ||
                        (new Set(sourceScreens.flatMap((screen) => screen.sourceChips)).size > 1
                          ? 'These sources contain conflicting microchips. Compare the originals before creating a horse.'
                          : undefined);
                      if (sourceConflict) {
                        groupedDocuments.forEach((document) => batchConflicts.set(document.id, sourceConflict));
                        return null;
                      }
                      const resolution = resolveDocumentHorseMatch(
                        currentHorses,
                        groupedDocuments.map((document) => document.extractedTextPreview).join('\n'),
                        {
                          horseName: horseInput.name,
                          registrationNumber: horseInput.registrationNumber,
                          registry: horseInput.registry,
                          microchipId: sourceScreens.flatMap((screen) => screen.sourceChips)[0],
                        },
                      );
                      if (resolution.match || resolution.needsReview) return null;
                      return createHorseFromDocuments(sourceDocuments, state.workspaceProfile);
                    })
                    .filter((bundle): bundle is NonNullable<typeof bundle> => Boolean(bundle))
                : [];
            documents = documents.map((document) =>
              batchConflicts.has(document.id)
                ? { ...document, state: 'Needs Review' as const, batchReviewNote: batchConflicts.get(document.id) }
                : document,
            );
            const availableHorseSlots = Math.max(
              0,
              entitledUsage(state.subscription).horseLimit - currentHorses.length,
            );
            const omittedHorseCount = Math.max(0, createdHorseBundles.length - availableHorseSlots);
            createdHorseBundles = createdHorseBundles.slice(0, availableHorseSlots);

            if (createdHorseBundles.length) {
              const createdDocumentMap = new Map(
                createdHorseBundles.flatMap((bundle) =>
                  bundle.documents.map((document) => [document.id, document] as const),
                ),
              );
              documents = documents.map((document) => {
                const created = createdDocumentMap.get(document.id);
                return created ? { ...created, entities: document.entities } : document;
              });
            }
            // Only the files nobody can open. A document held in the on-device
            // vault has its bytes and opens on this device, so counting it as
            // "metadata only" would report a data-loss event that did not occur.
            const localDocumentCount = documents.filter(
              (document) => !document.storagePath && !document.localFileKey,
            ).length;
            const deviceOnlyFileCount = documents.filter(
              (document) => !document.storagePath && Boolean(document.localFileKey),
            ).length;
            const createdHorses = createdHorseBundles.map((bundle) => bundle.horse);
            const createdOwnershipRecords = createdHorseBundles.map((bundle) => bundle.ownershipRecord);

            const batch: IntakeBatch = {
              id: batchId,
              label: label?.trim() || `${source} upload`,
              receivedAt: nowStamp(),
              source,
              fileCount: documents.length,
              processedCount: documents.length,
              needsReviewCount: documents.filter((document) => document.state === 'Needs Review').length,
              matchedCount: documents.filter((document) => document.state === 'Matched' || document.state === 'Ready')
                .length,
              state: documents.some((document) => document.state === 'Needs Review') ? 'Reviewing' : 'Completed',
            };

            /*
             * What this batch costs the plan.
             *
             * With a cloud project the quota is cloud-stored bytes, so only
             * records that reached the bucket are charged -- a device-only file
             * occupies nothing there.
             *
             * With no cloud project there is no bucket and `storagePath` is never
             * set, so charging by that rule charged nothing at all: every later
             * batch was then measured against the same untouched total and the
             * plan's cap could be walked past indefinitely, all the way to an
             * IndexedDB quota failure. In a local-only build the files on the
             * device ARE the usage.
             */
            const cloudStoredBytes = documents
              .filter((document) => Boolean(document.storagePath))
              .reduce((total, document) => total + (document.fileSizeBytes ?? 0), 0);
            /*
             * Only bytes something actually holds.
             *
             * With a cloud project that is the records that reached the bucket.
             * Without one it is the records the DEVICE kept. Charging the whole
             * `fileList` billed the plan for files that exist nowhere, and the
             * overcharge is permanent: it sits in `storageUsedGb` and pushes
             * every later batch closer to a cap the device never filled.
             */
            const chargedStorageGb =
              (isSupabaseConfigured() ? cloudStoredBytes : localStoredBytes) / (1024 * 1024 * 1024);

            /*
             * Staged in the same synchronous step that installs the records, and
             * deliberately not when each upload returned.
             *
             * A reservation has to mean "bytes the next saved snapshot will
             * account for". Counted at upload time it did not: an autosave queued
             * by an earlier edit could fire during the OCR that follows the
             * upload, capture the reservation, and persist a snapshot that did
             * not contain those records yet -- releasing a reservation for bytes
             * the database had still not been told about. Set here, every
             * exported snapshot holds either both the records and the reservation
             * or neither, and nothing can run between these two statements.
             *
             * Counting at upload time was meant to protect a second batch
             * started mid-flight. That is now prevented where it belongs --
             * this action is serialized, see `serializeDocumentIntake` --
             * rather than assumed of two screens that each guard on their own
             * component state. A second TAB has its own counter regardless and
             * meets the storage trigger.
             */
            /*
             * An intake spans uploads and OCR, which is long enough for another
             * tab to sign a DIFFERENT account in underneath it. The identity is
             * published into this store, so by the time the batch is ready to
             * commit, `get()` can be account B's freshly hydrated workspace --
             * and the two statements below would install account A's documents,
             * A's extracted facts and A's workspace storage paths into it, then
             * hand them to B's next cloud snapshot.
             *
             * Serializing the action does not help: it orders intakes against
             * each other, not against a sign-in. Clearing reservations when the
             * identity is published does not help either -- an intake already
             * running adds them back afterwards.
             *
             * So the batch is abandoned rather than misfiled. What that costs is
             * stated rather than hidden: files uploaded before the switch stay in
             * the cloud under the workspace prefix they were written for, with no
             * document row pointing at them. They are orphaned bytes in the
             * workspace they actually belong to, which is the lesser of the two
             * outcomes by a wide margin -- the alternative puts one customer's
             * records inside another customer's ranch.
             */
            const syncBlocked = recordWriteBlockReason();
            if (syncBlocked) return { ok: false, message: syncBlocked };
            if (intakeIdentityChanged(intakeIdentity, readIntakeIdentity())) {
              return {
                ok: false,
                message:
                  'The account changed while files were uploading. Reopen Documents in the original ranch and check pending files before retrying.',
              };
            }

            if (cloudStoredBytes > 0) useCloudStore.getState().noteStagedStorageBytes(cloudStoredBytes);

            set((current) => {
              const allDocuments = [
                ...documents,
                ...current.documents.map((document) =>
                  legacyHashes.has(document.id)
                    ? { ...document, contentSha256: legacyHashes.get(document.id) }
                    : document,
                ),
              ];
              const nextHorses = current.horses.map((horse) => {
                const matchedDocuments = documents.filter(
                  (document) =>
                    document.horseId === horse.id && (document.state === 'Matched' || document.state === 'Ready'),
                );
                return matchedDocuments.reduce(promoteSourceDocument, horse);
              });

              return {
                documents: allDocuments,
                intakeBatches: [batch, ...current.intakeBatches],
                horses: [...createdHorses, ...nextHorses],
                ownershipRecords: [...createdOwnershipRecords, ...current.ownershipRecords],
                subscription: {
                  ...current.subscription,
                  usage: {
                    ...current.subscription.usage,
                    documentsProcessed: allDocuments.filter((document) => document.state !== 'Archived').length,
                    horsesUsed: createdHorses.length + nextHorses.length,
                    storageUsedGb: normalizeUsage(current.subscription.usage.storageUsedGb + chargedStorageGb),
                  },
                },
              };
            });

            const cloudReferences = documents.flatMap((document) =>
              document.storagePath ? [{ id: document.id, storagePath: document.storagePath }] : [],
            );
            let referencesConfirmed = false;
            if (isSupabaseConfigured() && cloudReferences.length) {
              set(() => ({
                documentIntakeProgress: {
                  processed: totalFiles,
                  total: totalFiles,
                  phase: 'Confirming cloud records',
                  files: [...progress],
                },
              }));
              referencesConfirmed = await waitForUploadedRecordReferences({
                identity: intakeIdentity,
                kind: 'documents',
                records: cloudReferences,
              });
            }
            if (intakeIdentityChanged(intakeIdentity, readIntakeIdentity())) {
              return {
                ok: false,
                message: 'The account changed. Check Documents in the original ranch for pending files.',
              };
            }
            const fileResults = documents.map((document, index): DocumentFileProgress => ({
              ...progress[index],
              review: document.state,
              status: document.storagePath
                ? referencesConfirmed
                  ? 'Saved'
                  : 'Record pending'
                : progress[index].status,
            }));
            // A confirmed reference is the point at which this transient
            // staging copy can be retired. Keep the copy on any uncertainty.
            if (referencesConfirmed) {
              await Promise.all(
                documents.map(async (document, index) => {
                  const key = staged[index];
                  if (!document.storagePath || !key) return;
                  try {
                    await finishPendingDocument(key, intakeOwner, intakeIdentity.userId, document.id);
                  } catch {
                    console.warn('A confirmed upload still has a staged device copy.');
                  }
                }),
              );
            }
            const cloudSavePending = cloudReferences.length > 0 && isSupabaseConfigured() && !referencesConfirmed;
            return {
              ok: true,
              files: fileResults,
              cloudSaved: referencesConfirmed && cloudReferences.length === documents.length,
              warning:
                localDocumentCount > 0 || (isSupabaseConfigured() && deviceOnlyFileCount > 0) || cloudSavePending,
              message: `${documents.length} file${documents.length === 1 ? '' : 's'} entered the document queue.${cloudSavePending ? ' Original files reached Storage, but their cloud records are not confirmed yet. Keep this tab open and check Cloud status in Settings. Automatic saving retries the same records; do not upload these files again while that save is pending.' : ''}${deviceOnlyFileCount ? ` ${deviceOnlyFileCount} file${deviceOnlyFileCount === 1 ? ' saved' : 's saved'} on this device only. Keep the original files and this browser profile.${isSupabaseConfigured() ? ' Cloud storage is unconfirmed. Reconnect or use Retry in Documents.' : ''}` : ''}${batchConflicts.size ? ` ${batchConflicts.size} files need source review. No horse was created from those files.` : ''}${duplicateCount ? ` ${duplicateCount} duplicate warning${duplicateCount === 1 ? '' : 's'} need review: compare files, keep a copy deliberately, or discard the extra. No files were removed.` : ''}${uncheckedLegacy ? ` Exact-file checks could not cover ${uncheckedLegacy} older file${uncheckedLegacy === 1 ? '' : 's'} whose original was unavailable.` : ''}${createdHorses.length ? ` ${createdHorses.length} new horse record${createdHorses.length === 1 ? ' was' : 's were'} created from the upload batch.` : ''}${omittedHorseCount ? ` ${omittedHorseCount} additional horse candidate${omittedHorseCount === 1 ? ' was' : 's were'} left for review because the horse limit was reached.` : ''}${localDocumentCount ? ` ${localDocumentCount} kept as metadata only — this browser could not store the file on this device either.` : ''}${capacityUnverified ? ' Cloud storage could not be reached, so these are on this device only. Reconnect to retry.' : ''}`,
              id: batch.id,
              createdHorseIds: createdHorses.map((horse) => horse.id),
              duplicateCount,
              heldForReviewCount: documents.filter((document) => !document.horseId && document.state === 'Needs Review')
                .length,
            };
          } catch {
            console.warn('Document intake was interrupted.');
            return {
              ok: false,
              message: recordWriteBlockReason() ?? 'Document upload failed. Check the selected files and try again.',
            };
          } finally {
            // Released on every path, including the throw above: leaving the
            // counter raised would make the vault unsweepable for the session.
            endVaultWrite();
            // Always clear progress so the UI never sticks on a stale count.
            set(() => ({ documentIntakeProgress: null }));
          }
        }),
      reviewDocument: (documentId, horseId, keepDuplicate = false, dates) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'reviewDocuments');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        const document = state.documents.find((item) => item.id === documentId);
        if (!document) {
          return { ok: false, message: 'Document not found.' };
        }

        if (document.state === 'Archived' || document.state === 'Queued') {
          return {
            ok: false,
            message: 'Archived documents cannot be approved. Queued documents must finish processing first.',
          };
        }

        const nextHorseId = horseId ?? document.horseId;
        if (!nextHorseId) {
          return { ok: false, message: 'Choose a horse before approving this document.' };
        }

        const matchedHorse = state.horses.find((horse) => horse.id === nextHorseId);
        if (!matchedHorse) {
          return { ok: false, message: 'Selected horse record was not found.' };
        }

        if (dates && !validReviewedDates(document, dates)) {
          return { ok: false, message: 'Check the dates against the current original before approving.' };
        }
        const reviewedDates = dates ?? document.reviewedDates;
        const identityReview = inspectDocumentHorseIdentity({ ...document, reviewedDates }, matchedHorse);
        const sharedIdentifier = identifierOnAnotherHorse(state.horses, identityReview.sourceEntities, matchedHorse.id);
        if (sharedIdentifier) {
          return {
            ok: false,
            message: `This ${sharedIdentifier} is already recorded on another horse. Check both profiles before approval.`,
          };
        }
        if (identityReview.conflictReason) {
          return { ok: false, message: identityReview.conflictReason };
        }
        if (identityReview.missingIdentityReason && (dates || Object.values(document.entities).some(Boolean))) {
          return { ok: false, message: identityReview.missingIdentityReason };
        }
        if (documentDuplicateNeedsReview(document) && !keepDuplicate) {
          return {
            ok: false,
            message: 'Compare the duplicate files, then choose Keep copy and approve or discard the extra.',
          };
        }
        // Every approved source-clear cache must describe the current original,
        // including non-identity facts used by buyer views and trust scoring.
        // Sort keys and omit undefined values so equivalent caches are idempotent.
        const sourceEntitiesChanged =
          !identityReview.missingIdentityReason &&
          JSON.stringify(document.entities, Object.keys(document.entities).sort()) !==
            JSON.stringify(identityReview.sourceEntities, Object.keys(identityReview.sourceEntities).sort());
        const requiresOwnershipRereview =
          !identityReview.missingIdentityReason &&
          Boolean(
            sourceEntitiesChanged ||
            document.identityReviewRequired ||
            document.processingNote?.includes(documentIdentityReviewNote),
          );
        const sourceRefreshAudit = sourceEntitiesChanged
          ? createAuditEvent({
              actor: state.currentRole,
              action: 'updated',
              entityType: 'document',
              entityId: documentId,
              summary: dates
                ? 'Seller corrected dates against the original during document approval.'
                : 'Document extraction cache refreshed from source-read facts during explicit approval.',
              context: {
                horseId: matchedHorse.id,
                previousEntities: JSON.stringify(document.entities),
                sourceEntities: JSON.stringify(identityReview.sourceEntities),
              },
            })
          : undefined;
        const nextDocument: DocumentRecord = {
          ...document,
          reviewedDates: reviewedDates && validReviewedDates(document, reviewedDates) ? reviewedDates : undefined,
          entities: identityReview.missingIdentityReason ? document.entities : identityReview.sourceEntities,
          // Clear only the canonical generated identity warning after explicit
          // source-clear approval. Coverage and document-purpose notes survive.
          processingNote:
            !identityReview.missingIdentityReason && document.processingNote?.includes(documentIdentityReviewNote)
              ? document.processingNote.replace(documentIdentityReviewNote, '').trim()
              : document.processingNote,
          duplicateReviewedAt: documentDuplicateNeedsReview(document)
            ? new Date().toISOString()
            : document.duplicateReviewedAt,
          horseId: nextHorseId,
          state: 'Ready',
          identityReviewRequired: identityReview.sourceIdentityReviewRequired,
          batchReviewNote: undefined,
          // Approval records a human action; it must not inflate OCR confidence.
          confidence: document.confidence,
          duplicateRisk: keepDuplicate ? 'Low' : document.duplicateRisk,
          summary: identityReview.missingIdentityReason
            ? `${document.title} is manually attached to ${matchedHorse.name}. No extracted facts or ownership evidence were approved.`
            : `${document.title} is approved and attached to ${matchedHorse.name}.`,
        };

        set((current) => {
          const nextDocuments = current.documents.map((item) => (item.id === documentId ? nextDocument : item));
          const nextHorses = current.horses.map((horse) => {
            if (horse.id !== matchedHorse.id) return horse;
            // This successful manual action explicitly approves no extracted
            // claims. Clear only this source's old derived facts, even when
            // OCR is absent/failed; automatic failed reads still preserve them.
            if (identityReview.missingIdentityReason) {
              return {
                ...horse,
                documents: [...new Set([...horse.documents, documentId])],
                documentFacts: horse.documentFacts.filter((fact) => fact.sourceDocumentId !== documentId),
              };
            }
            return promoteSourceDocument(horse, nextDocument);
          });
          const nextBatches = current.intakeBatches.map((batch) => summarizeBatch(batch, nextDocuments));

          return {
            documents: nextDocuments,
            horses: nextHorses,
            intakeBatches: nextBatches,
            auditEvents: sourceRefreshAudit ? [sourceRefreshAudit, ...current.auditEvents] : current.auditEvents,
            // Refreshing facts or identity metadata must not preserve an old attestation.
            // Keep its source link and require a new human ownership review.
            ownershipRecords: requiresOwnershipRereview
              ? current.ownershipRecords.map((record) => {
                  const requirements = record.proofRequirements;
                  if (
                    !requirements?.some(
                      (requirement) =>
                        requirement.documentId === documentId &&
                        (requirement.status === 'verified' ||
                          requirement.reviewAttestedAt ||
                          requirement.reviewedSourceKey),
                    )
                  )
                    return record;
                  const proofRequirements = requirements.map((requirement) =>
                    requirement.documentId === documentId &&
                    (requirement.status === 'verified' || requirement.reviewAttestedAt || requirement.reviewedSourceKey)
                      ? {
                          ...requirement,
                          status: 'linked' as const,
                          verifiedBy: undefined,
                          verifiedAt: undefined,
                          reviewAttestedAt: undefined,
                          reviewedSourceKey: undefined,
                        }
                      : requirement,
                  );
                  return { ...record, proofRequirements, confidence: computeOwnershipConfidence(proofRequirements) };
                })
              : current.ownershipRecords,
          };
        });

        return { ok: true, message: `${matchedHorse.name} now has this document attached.`, id: matchedHorse.id };
      },
      createHorseFromDocument: (documentId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'createHorse');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const state = get();
        const document = state.documents.find((item) => item.id === documentId);
        if (!document) {
          return { ok: false, message: 'Document not found.' };
        }
        if (document.state === 'Archived' || document.state === 'Queued') {
          return {
            ok: false,
            message: 'Archived documents cannot be approved. Queued documents must finish processing first.',
          };
        }

        if (document.horseId) {
          return { ok: false, message: 'This document is already linked to a horse.' };
        }

        // Re-read the original before using any cached identity or profile fact.
        // A legacy document can contain copied horse fields absent from the source.
        const sourceReview = inspectDocumentHorseIdentity(document);
        const sourceBlocker = sourceReview.conflictReason || sourceReview.missingIdentityReason;
        if (sourceBlocker) return { ok: false, message: sourceBlocker };
        const sourceDocument = {
          ...document,
          entities: sourceReview.sourceEntities,
          identityReviewRequired: sourceReview.sourceIdentityReviewRequired,
          state: document.identityReviewRequired ? ('Needs Review' as const) : document.state,
        };
        // Re-check current profiles; a paper can outlive changes to the herd.
        const proposed = buildHorseInputFromDocuments([sourceDocument], state.workspaceProfile);
        // Screen source-only proposed identity before attaching or creating.
        // Historical cached identities neither authorize nor veto this choice.
        if (proposed) {
          const { conflictReason } = inspectDocumentHorseIdentity(
            document,
            createHorseRecord(proposed, state.workspaceProfile),
          );
          if (conflictReason) return { ok: false, message: conflictReason };
        }
        const resolution = resolveDocumentHorseMatch(
          state.horses,
          `${document.title} ${document.extractedTextPreview}`,
          sourceReview.sourceEntities,
        );
        if (resolution.needsReview) {
          return {
            ok: false,
            message:
              'This paper has conflicting or ambiguous horse identity. Compare the source and choose the horse explicitly before approving it.',
          };
        }
        const existingHorse = resolution.match?.horse;
        if (existingHorse) {
          const { conflictReason } = inspectDocumentHorseIdentity(document, existingHorse);
          if (conflictReason) return { ok: false, message: conflictReason };
          set((current) => {
            const nextDocuments = current.documents.map((item) =>
              item.id === documentId
                ? {
                    ...item,
                    horseId: existingHorse.id,
                    identityReviewRequired: sourceReview.sourceIdentityReviewRequired,
                    state: item.identityReviewRequired ? ('Needs Review' as const) : item.state,
                    summary: `${item.title} is attached to ${existingHorse.name}. Review the source before approving its facts.`,
                  }
                : item,
            );
            return {
              documents: nextDocuments,
              horses: current.horses.map((horse) =>
                horse.id === existingHorse.id
                  ? {
                      ...horse,
                      documents: [...new Set([...horse.documents, documentId])],
                    }
                  : horse,
              ),
              intakeBatches: current.intakeBatches.map((batch) => summarizeBatch(batch, nextDocuments)),
            };
          });
          return {
            ok: true,
            message: `${existingHorse.name} is already on file — attached this document for review instead of creating a duplicate.`,
            id: existingHorse.id,
          };
        }

        const availableHorseSlots = Math.max(0, entitledUsage(state.subscription).horseLimit - state.horses.length);
        if (availableHorseSlots < 1) {
          return { ok: false, message: 'Your plan’s horse limit is reached. Upgrade to add more horses.' };
        }

        const bundle = createHorseFromDocuments([sourceDocument], state.workspaceProfile);
        if (!bundle) {
          return {
            ok: false,
            message:
              'Not enough was read from this document to create a horse. Add the horse manually, then attach it.',
          };
        }

        const readyDocument = {
          ...(bundle.documents.find((item) => item.id === documentId) ?? document),
          entities: document.entities,
        };
        set((current) => {
          const nextDocuments = current.documents.map((item) => (item.id === documentId ? readyDocument : item));
          const nextBatches = current.intakeBatches.map((batch) => summarizeBatch(batch, nextDocuments));
          return {
            horses: [bundle.horse, ...current.horses],
            documents: nextDocuments,
            ownershipRecords: [bundle.ownershipRecord, ...current.ownershipRecords],
            intakeBatches: nextBatches,
            subscription: {
              ...current.subscription,
              usage: {
                ...current.subscription.usage,
                horsesUsed: current.horses.length + 1,
                documentsProcessed: nextDocuments.filter((item) => item.state !== 'Archived').length,
              },
            },
          };
        });

        return { ok: true, message: `${bundle.horse.name} was created from ${document.title}.`, id: bundle.horse.id };
      },
      discardDocument: (documentId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'reviewDocuments');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const document = get().documents.find((item) => item.id === documentId);
        if (!document) {
          return { ok: false, message: 'Document not found.' };
        }

        set((current) => {
          const nextDocuments = current.documents.map((item) =>
            item.id === documentId
              ? {
                  ...item,
                  state: 'Archived' as const,
                  summary: `${item.title} was discarded from the review queue.`,
                }
              : item,
          );

          return {
            documents: nextDocuments,
            intakeBatches: current.intakeBatches.map((batch) => summarizeBatch(batch, nextDocuments)),
            subscription: {
              ...current.subscription,
              usage: {
                ...current.subscription.usage,
                documentsProcessed: nextDocuments.filter((item) => item.state !== 'Archived').length,
              },
            },
          };
        });

        return { ok: true, message: `${document.title} was removed from active review.`, id: document.id };
      },
      changeHorsePhoto: (horseId, assetId, action) => {
        const contextError = horseArchiveContextError('uploadMedia');
        if (contextError) return { ok: false, message: contextError };
        const denied = requireRoleCapability(get().currentRole, 'uploadMedia');
        if (denied) return { ok: false, message: denied };
        const matches = get().horses.filter((item) => item.id === horseId);
        if (matches.length !== 1) return { ok: false, message: 'A unique horse record could not be found.' };
        const horse = matches[0];
        const result = changeHorsePhoto(horse, assetId, action);
        if (!result.ok) return result;
        if (
          action === 'restore' &&
          (!hasRoleCapability(get().currentRole, 'manageSales') || horseArchiveContextError('manageSales'))
        ) {
          result.gallery = result.gallery.map((asset) =>
            asset.id === assetId && asset.status === 'Approved' ? { ...asset, status: 'Pending' } : asset,
          );
        }
        set((state) => ({
          horses: state.horses.map((item) =>
            item.id === horseId ? { ...item, gallery: result.gallery, profileImage: result.profileImage } : item,
          ),
        }));
        return {
          ok: true,
          message:
            action === 'primary'
              ? 'Primary photo updated.'
              : action === 'restore'
                ? 'Photo restored to the gallery.'
                : 'Photo removed from the gallery. The original is retained and can be restored.',
          id: assetId,
        };
      },
      reviewHorseMedia: async (horseId, assetId, approved) => {
        const contextError = horseArchiveContextError('manageSales');
        if (contextError) return { ok: false, message: contextError };
        const matches = get().horses.filter((item) => item.id === horseId);
        if (matches.length !== 1) return { ok: false, message: 'A unique horse record could not be found.' };
        const result = reviewMedia(matches[0].gallery, assetId, get().currentRole, approved);
        if (!result.ok || !result.gallery) return { ok: false, message: result.message };
        // Keep approval and any unsaved primary/source edits on one autosave
        // baseline. A separate server write creates an atomic-array conflict.
        // The database guard enforces the authenticated review capability.
        set((current) => ({
          horses: current.horses.map((horse) =>
            horse.id === horseId ? { ...horse, gallery: result.gallery! } : horse,
          ),
        }));
        const cloud = useCloudStore.getState();
        const shared = isSupabaseConfigured() || Boolean(cloud.session);
        return {
          ok: true,
          message: shared
            ? 'Media review is queued for cloud save. Confirm sync completes before sharing.'
            : 'Media review saved on this device only.',
          id: assetId,
        };
      },
      uploadHorseMedia: async ({ horseId, files, kind, makePrimary }) => {
        const syncBlocked = recordWriteBlockReason();
        if (syncBlocked) return { ok: false, message: syncBlocked };
        const deniedMessage = requireRoleCapability(get().currentRole, 'uploadMedia');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const fileList = files.filter(Boolean);
        if (!fileList.length) {
          return { ok: false, message: 'Select at least one image to upload.' };
        }

        const state = get();
        const targetHorse = state.horses.find((horse) => horse.id === horseId);
        if (!targetHorse) {
          return { ok: false, message: 'Horse record not found for this media upload.' };
        }
        // Whether a qualifying photo already exists decides if this upload earns
        // the one-time photo readiness credit or is just a replacement.
        const priorHasPhoto = hasHorsePhoto(targetHorse);

        // Pre-flight against the whole selection so we never start uploads that
        // clearly cannot fit; the actual charge below is only for retained files.
        const preflightIncrease = estimateStorageGb(fileList);
        const mediaUsage = entitledUsage(state.subscription);
        if (mediaUsage.storageUsedGb + preflightIncrease > mediaUsage.storageLimitGb) {
          return { ok: false, message: 'Storage limit reached for this plan. Upgrade before uploading more media.' };
        }

        // Photos are filed under the ranch's cloud workspace. A signed-in
        // account with no workspace resolved has nowhere to put them, and
        // "check your connection" would send them looking for the wrong
        // problem -- so say which of the real causes it is.
        const uploadTarget = readIntakeIdentity();
        if (uploadTarget.userId && !uploadTarget.workspaceId) {
          return {
            ok: false,
            message: isRelationalCloudEnabled()
              ? 'XBAR has not connected your ranch workspace yet. If you just signed up, wait for the first sync to finish; otherwise reload the page. Then upload the photos again.'
              : 'Photo storage needs ranch workspace sync, which is turned off in this build, so no photo was stored.',
          };
        }

        // A storage policy refusal is not a connection problem: it means this
        // role may not upload photos to this ranch (or the ranch's photo
        // storage is not set up), and retrying will not change it.
        let refusedByStoragePolicy = false;
        try {
          const results = await Promise.all(
            fileList.map(async (file) => {
              let uploadedAsset: Awaited<ReturnType<typeof uploadMediaAssetToCloud>> = null;
              try {
                uploadedAsset = await uploadMediaAssetToCloud({ file, horseId, target: uploadTarget });
              } catch (error) {
                if (isStoragePolicyRefusal(error)) refusedByStoragePolicy = true;
                console.error('Cloud media upload failed.', error);
              }
              return {
                file,
                stored: Boolean(uploadedAsset?.storagePath),
                asset: {
                  id: createId('media'),
                  label: file.name.replace(/\.[^.]+$/, ''),
                  kind: kind ?? guessGalleryKind(file.name),
                  // The horse-media bucket is private, so there is no durable
                  // URL to store. Renders resolve a short-lived signed URL
                  // from `storagePath` (see HorseMediaPreview); `url` keeps
                  // legacy public URLs and local object URLs working.
                  url: '',
                  storagePath: uploadedAsset?.storagePath,
                  status: 'Pending' as const,
                },
              };
            }),
          );

          // The same account and ranch must still be here to receive them; if
          // not, the stored files stay orphaned in the ranch they were written
          // for rather than being attached to a horse in another one.
          const syncBlocked = recordWriteBlockReason();
          if (syncBlocked) return { ok: false, message: syncBlocked };
          if (photoBatchIdentityChanged(uploadTarget, readIntakeIdentity())) {
            return {
              ok: false,
              message:
                'The signed-in account changed while these photos were uploading, so they were not added. Sign in again and re-upload them.',
            };
          }

          // Only assets that actually stored (a real storagePath) are usable
          // photos. A metadata-only "upload" — cloud unavailable, missing session,
          // or a bucket error — has no renderable image, so it must not become a
          // passport photo, advance readiness, or flip socialReady.
          const uploadedResults = results.filter((result) => result.stored);
          const uploadedAssets = uploadedResults.map((result) => result.asset);
          const failedCount = fileList.length - uploadedAssets.length;

          if (uploadedAssets.length === 0) {
            return {
              ok: false,
              message: refusedByStoragePolicy
                ? "Photo upload was refused by this ranch's storage permissions, so no image was stored. Ask the ranch owner to check your role."
                : 'Photo upload failed — no image was stored. Check your connection and try again.',
            };
          }

          // Charge storage for the bytes actually retained, never for skipped files.
          const chargedIncrease = estimateStorageGb(uploadedResults.map((result) => result.file));

          // Only a real horse photo may become the primary/profile image, so a
          // document scan (e.g. a Pedigree/Document Cover kind) can never become
          // the avatar or satisfy the Photo requirement even when makePrimary.
          const primaryPhotoAsset = makePrimary ? uploadedAssets.find((asset) => isHorsePhotoAsset(asset)) : undefined;

          // The photo readiness credit is a one-time transition (no qualifying
          // photo -> a real one). Replacing an existing photo updates the image
          // but must not keep inflating the completeness score or re-toggle state.
          const projectedProfile = primaryPhotoAsset ? primaryPhotoAsset.url : targetHorse.profileImage;
          const gainedFirstPhoto =
            !priorHasPhoto &&
            hasHorsePhoto({ profileImage: projectedProfile, gallery: [...uploadedAssets, ...targetHorse.gallery] });

          set((current) => ({
            horses: current.horses.map((horse) =>
              horse.id === horseId
                ? {
                    ...horse,
                    profileImage: primaryPhotoAsset ? primaryPhotoAsset.url : horse.profileImage,
                    gallery: [...uploadedAssets, ...horse.gallery].map((asset) =>
                      primaryPhotoAsset ? { ...asset, isPrimary: asset.id === primaryPhotoAsset.id } : asset,
                    ),
                    readiness: gainedFirstPhoto
                      ? {
                          ...horse.readiness,
                          score: Math.min(100, horse.readiness.score + 5),
                          packetStatus:
                            horse.readiness.packetStatus === 'Needs Photos' ? 'Ready' : horse.readiness.packetStatus,
                          blockers: horse.readiness.blockers.filter(
                            (blocker) => blocker !== 'Hero image missing' && blocker !== 'Sale photos missing',
                          ),
                        }
                      : horse.readiness,
                    activity: [
                      {
                        id: createId('activity'),
                        date: todayStamp(),
                        title: 'Media uploaded',
                        summary: `${uploadedAssets.length} media asset${uploadedAssets.length === 1 ? '' : 's'} added to the horse profile.`,
                        owner: 'Media Desk',
                        category: 'Sales' as const,
                      },
                      ...horse.activity,
                    ],
                  }
                : horse,
            ),
            subscription: {
              ...current.subscription,
              usage: {
                ...current.subscription.usage,
                storageUsedGb: normalizeUsage(current.subscription.usage.storageUsedGb + chargedIncrease),
              },
            },
          }));

          const cloudSaved =
            isSupabaseConfigured() &&
            (await waitForUploadedRecordReferences({
              identity: uploadTarget,
              kind: 'photos',
              records: uploadedAssets.map((asset) => ({ id: horseId, storagePath: asset.storagePath! })),
            }));
          return {
            ok: true,
            cloudSaved,
            warning: failedCount > 0 || (isSupabaseConfigured() && !cloudSaved),
            message: `${uploadedAssets.length} photo${uploadedAssets.length === 1 ? '' : 's'} ${cloudSaved ? 'saved to cloud and linked to the horse record' : 'uploaded; the horse record cloud save is not confirmed yet'}.${!cloudSaved && isSupabaseConfigured() ? ' Keep this tab open and check Cloud status in Settings. Automatic saving retries the same reference; do not upload this photo again while saving is pending.' : ''}${failedCount ? ` ${failedCount} could not be uploaded and ${failedCount === 1 ? 'was' : 'were'} skipped.` : ''}`,
            id: horseId,
          };
        } catch (error) {
          console.error('Media upload failed', error);
          return { ok: false, message: 'Media upload failed. Check the selected files and try again.' };
        }
      },
      addExpenseReceipt: async (input) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageAssets');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const validationError = validateExpenseReceiptInput(input);
        if (validationError) {
          return { ok: false, message: validationError };
        }

        const state = get();
        const receiptIdentity = readIntakeIdentity();
        const receiptOwner = vaultOwnerId();
        const receiptRecordsOwner = readRecordsOwner();
        const receiptContextChanged = () =>
          intakeIdentityChanged(receiptIdentity, readIntakeIdentity()) ||
          vaultOwnerId() !== receiptOwner ||
          readRecordsOwner() !== receiptRecordsOwner ||
          Boolean(receiptRecordsOwner && receiptRecordsOwner !== receiptOwner) ||
          Boolean(requireRoleCapability(get().currentRole, 'manageAssets')) ||
          Boolean(
            receiptIdentity.userId && requireRoleCapability(useCloudStore.getState().workspaceRole, 'manageAssets'),
          ) ||
          Boolean(input.horseId && !get().horses.some((horse) => horse.id === input.horseId));
        const interrupted = () => ({
          ok: false,
          message:
            'Your account, workspace, access, or horse record changed during receipt upload. No receipt was added. Reopen the intended workspace and try again.',
        });
        if (input.horseId && !state.horses.some((horse) => horse.id === input.horseId)) {
          return { ok: false, message: 'Horse record not found for this receipt.' };
        }

        const fileList = input.file ? [input.file] : [];
        const storageIncrease = estimateStorageGb(fileList);
        const receiptUsage = entitledUsage(state.subscription);
        if (fileList.length && receiptUsage.storageUsedGb + storageIncrease > receiptUsage.storageLimitGb) {
          return {
            ok: false,
            message: 'Storage limit reached for the current plan. Remove files or upgrade before adding more receipts.',
          };
        }

        /*
         * A receipt is the evidence behind a number an accountant will ask
         * about, and its blob is written before the `set` below installs the
         * record that references it — the same window the intake has.
         */
        await beginVaultWrite();
        try {
          if (receiptContextChanged()) return interrupted();
          let uploadedAsset: Awaited<ReturnType<typeof uploadDocumentAssetToCloud>> = null;
          if (input.file) {
            try {
              uploadedAsset = await uploadDocumentAssetToCloud({
                file: input.file,
                horseId: input.horseId,
                expectedIdentity: receiptIdentity,
              });
            } catch (error) {
              console.error('Cloud receipt upload failed; keeping the file on this device instead.', error);
            }
          }

          if (receiptContextChanged()) return interrupted();

          // Same as the document path: when the cloud did not take the file,
          // the device does. A receipt is the evidence behind a number an
          // accountant will ask about, so storing the amount and discarding the
          // scan is the one outcome that must not happen quietly.
          let localFileKey: string | undefined;
          if (input.file && !uploadedAsset) {
            try {
              localFileKey = await storeLocalFile(input.file, input.file.name, input.file.type, receiptOwner);
            } catch (error) {
              console.error('On-device receipt storage failed; this record will carry no file.', error);
            }
          }
          // A completed upload belongs to the original identity even if the
          // active workspace changed while its bytes were being persisted.
          if (receiptContextChanged()) return interrupted();
          const receipt = createExpenseReceiptRecord(input, {
            localFileKey,
            storagePath: uploadedAsset?.storagePath,
            fileName: input.file?.name,
            mimeType: input.file?.type || undefined,
            fileSizeBytes: input.file?.size,
          });

          set((current) => ({
            expenseReceipts: [receipt, ...current.expenseReceipts],
            horses: current.horses.map((horse) =>
              horse.id === receipt.horseId
                ? {
                    ...horse,
                    activity: [
                      {
                        id: createId('activity'),
                        date: receipt.receiptDate,
                        title: `${receipt.category} receipt logged`,
                        summary: `${receipt.vendor} receipt added for ${receipt.category.toLowerCase()} spend.`,
                        owner: receipt.uploadedBy,
                        category: 'Operations' as const,
                      },
                      ...horse.activity,
                    ],
                  }
                : horse,
            ),
            subscription: {
              ...current.subscription,
              usage: {
                ...current.subscription.usage,
                storageUsedGb: normalizeUsage(current.subscription.usage.storageUsedGb + storageIncrease),
              },
            },
          }));

          // Warn only when the bytes are genuinely gone. A receipt held in the
          // on-device vault opens from this browser, so telling its owner the
          // file "requires cloud storage" would send them to configure Supabase
          // to recover a scan they already have — the same stale warning the
          // document path carried, one function down.
          const receiptFileLost = Boolean(input.file) && !uploadedAsset?.storagePath && !localFileKey;
          return {
            ok: true,
            message: `${receipt.category} receipt logged.${receiptFileLost ? ' The receipt file could not be saved — this browser could not store it on this device, and cloud storage is unavailable.' : ''}`,
            id: receipt.id,
          };
        } catch (error) {
          console.error('Expense receipt upload failed', error);
          return { ok: false, message: 'Receipt upload failed. Check the fields and try again.' };
        } finally {
          endVaultWrite();
        }
      },
      createSalesLead: ({ horseId, name, channel, shareReady }) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSales');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const validationError = validateLeadInput({ horseId, name, channel, shareReady });
        if (validationError) {
          return { ok: false, message: validationError };
        }

        if (!get().horses.some((horse) => horse.id === horseId)) {
          return { ok: false, message: 'Horse record not found for this lead.' };
        }

        const lead: SalesLead = {
          id: createId('lead'),
          name: name.trim(),
          channel,
          horseId,
          stage: 'New',
          lastTouch: todayStamp(),
          nextFollowUp: '',
          notes: '',
          offerStatus: 'Draft',
          depositStatus: 'Not Requested',
          savedListing: false,
          shareReady: Boolean(shareReady),
        };

        set((current) => {
          const salesLeads = [lead, ...current.salesLeads];
          const horses = current.horses.map((horse) =>
            horse.id === horseId
              ? {
                  ...horse,
                  sale: {
                    ...horse.sale,
                    inquiryCount: horse.sale.inquiryCount + 1,
                  },
                  activity: [
                    {
                      id: createId('activity'),
                      date: todayStamp(),
                      title: 'Sale inquiry captured',
                      summary: `${lead.name} entered the pipeline from ${lead.channel}.`,
                      owner: 'Ranch Staff',
                      category: 'Sales' as const,
                    },
                    ...horse.activity,
                  ],
                }
              : horse,
          );

          return {
            salesLeads,
            ...syncDerivedValues({
              horses,
              salesLeads,
              sharedListings: current.sharedListings,
              sharedAccess: current.sharedAccess,
              workspaceMembers: current.workspaceMembers,
              workspaceInvitations: current.workspaceInvitations,
              subscription: current.subscription,
            }),
          };
        });

        return { ok: true, message: `${lead.name} is now in the buyer pipeline.`, id: lead.id };
      },
      updateSalesLead: (leadId, patch) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSales');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }
        if (
          patch.offerAmount !== undefined ||
          patch.counterOfferAmount !== undefined ||
          patch.offerStatus !== undefined ||
          patch.depositAmount !== undefined ||
          patch.depositStatus !== undefined
        ) {
          const planBlocked = featureGate(gateSubscription(get().subscription), 'buyerDealRoom');
          if (planBlocked) return { ok: false, message: planBlocked };
        }

        const lead = get().salesLeads.find((item) => item.id === leadId);
        if (!lead) {
          return { ok: false, message: 'Lead not found.' };
        }

        const nextOfferStatus = patch.offerStatus ?? lead.offerStatus;
        if (nextOfferStatus && ['Accepted', 'Deposit Due', 'Deposit Paid'].includes(nextOfferStatus)) {
          const horse = get().horses.find((item) => item.id === lead.horseId);
          if (!horse) return { ok: false, message: 'Horse record not found for this offer.' };
          const decision = buildOfferDecision(
            horse,
            get().expenseReceipts,
            patch.offerAmount ?? lead.offerAmount ?? 0,
            patch.counterOfferAmount ?? lead.counterOfferAmount ?? 0,
          );
          if (decision.acceptanceBlocked) {
            return { ok: false, message: `${decision.label}. ${decision.recommendation}` };
          }
        }

        set((current) => {
          const salesLeads = current.salesLeads.map((item) =>
            item.id === leadId
              ? {
                  ...item,
                  ...patch,
                  lastTouch: patch.lastTouch ?? item.lastTouch,
                  offerUpdatedAt:
                    patch.offerAmount !== undefined ||
                    patch.counterOfferAmount !== undefined ||
                    patch.offerStatus !== undefined ||
                    patch.depositAmount !== undefined ||
                    patch.depositStatus !== undefined
                      ? nowStamp()
                      : item.offerUpdatedAt,
                }
              : item,
          );

          return {
            salesLeads,
            ...syncDerivedValues({
              horses: current.horses,
              salesLeads,
              sharedListings: current.sharedListings,
              sharedAccess: current.sharedAccess,
              workspaceMembers: current.workspaceMembers,
              workspaceInvitations: current.workspaceInvitations,
              subscription: current.subscription,
            }),
          };
        });

        return { ok: true, message: `${lead.name} updated.`, id: leadId };
      },
      addRanchAsset: (asset) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageAssets');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        if (!asset.name.trim()) return { ok: false, message: 'Asset name is required.' };
        const id = crypto.randomUUID();
        set((state) => ({
          ranchAssets: [
            ...state.ranchAssets,
            {
              id,
              name: asset.name.trim(),
              category: asset.category,
              status: 'Available' as const,
              condition: 'Excellent' as const,
              assignedTo: '',
              location: asset.location.trim(),
              nextService: '',
              notes: '',
            },
          ],
        }));
        return { ok: true, message: 'Asset added.', id };
      },

      updateAsset: (assetId, patch) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageAssets');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        if (!get().ranchAssets.some((asset) => asset.id === assetId)) {
          return { ok: false, message: 'Asset record not found.' };
        }

        const validationError = validateAssetPatch(patch);
        if (validationError) {
          return { ok: false, message: validationError };
        }

        set((state) => ({
          ranchAssets: state.ranchAssets.map((asset) => (asset.id === assetId ? { ...asset, ...patch } : asset)),
        }));
        return { ok: true, message: 'Asset record updated.', id: assetId };
      },
      deleteAsset: (assetId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageAssets');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const state = get();
        const asset = state.ranchAssets.find((a) => a.id === assetId);
        if (!asset) return { ok: false, message: 'Asset not found.' };
        const auditEvent = createAuditEvent({
          actor: state.currentRole,
          action: 'deleted',
          entityType: 'asset',
          entityId: assetId,
          summary: `Equipment asset "${asset.name}" deleted`,
        });
        set({
          ranchAssets: state.ranchAssets.filter((a) => a.id !== assetId),
          auditEvents: [auditEvent, ...state.auditEvents].slice(0, 500),
        });
        queueCloudDeletions([{ table: 'ranch_assets', id: assetId }]);
        return { ok: true, message: `${asset.name} removed from equipment.` };
      },
      addHorseNote: (horseId, note) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'editHorse');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const validationError = validateHorseNoteInput(note);
        if (validationError) {
          return { ok: false, message: validationError };
        }

        if (!get().horses.some((horse) => horse.id === horseId)) {
          return { ok: false, message: 'Horse record not found for this note.' };
        }

        const nextNote: HorseNote = {
          id: createId('note'),
          title: note.title.trim(),
          body: note.body.trim(),
          author: note.author.trim(),
          tone: note.tone,
          createdAt: todayStamp(),
        };

        set((state) => ({
          horses: state.horses.map((horse) =>
            horse.id === horseId
              ? {
                  ...horse,
                  notes: [nextNote, ...horse.notes],
                  activity: [
                    {
                      id: createId('activity'),
                      date: todayStamp(),
                      title: note.title,
                      summary: note.body,
                      owner: note.author,
                      category: 'Operations' as const,
                    },
                    ...horse.activity,
                  ],
                }
              : horse,
          ),
        }));

        return { ok: true, message: 'Horse note saved.', id: nextNote.id };
      },
      addMedicalEvent: (horseId, event) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageMedical');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        if (
          !event.title.trim() ||
          !event.body.trim() ||
          !event.author.trim() ||
          !event.date.trim() ||
          !event.type.trim()
        ) {
          return { ok: false, message: 'Medical events need a type, title, note, owner, and date.' };
        }

        if (!get().horses.some((horse) => horse.id === horseId)) {
          return { ok: false, message: 'Horse record not found for this medical event.' };
        }

        const completionState = event.completionState ?? 'completed';
        const completionError = validateMedicalCompletion(event.date, completionState);
        if (completionError) return { ok: false, message: completionError };
        const nextEvent = createTimelineEvent({
          title: event.title,
          summary: event.body,
          owner: event.author,
          date: event.date,
          category: 'Medical',
          status: event.type,
          severity: event.type === 'Injury' ? 'high' : event.type === 'Treatment' ? 'medium' : undefined,
        });

        const medicalEvent = { ...nextEvent, completionState };
        set((state) => ({
          horses: state.horses.map((horse) =>
            horse.id === horseId
              ? {
                  ...horse,
                  ...medicalCompletionUpdates(horse, medicalEvent),
                  medicalTimeline: [medicalEvent, ...horse.medicalTimeline],
                  activity: [medicalEvent, ...horse.activity],
                }
              : horse,
          ),
        }));

        return { ok: true, message: 'Medical event added.', id: nextEvent.id };
      },
      addBreedingEvent: (horseId, event) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageBreeding');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        if (!event.title.trim() || !event.body.trim() || !event.author.trim() || !event.date.trim()) {
          return { ok: false, message: 'Breeding events need a title, note, owner, and date.' };
        }

        if (!get().horses.some((horse) => horse.id === horseId)) {
          return { ok: false, message: 'Horse record not found for this breeding event.' };
        }

        const nextEvent = createTimelineEvent({
          title: event.title,
          summary: event.body,
          owner: event.author,
          date: event.date,
          category: 'Breeding',
        });

        set((state) => ({
          horses: state.horses.map((horse) =>
            horse.id === horseId
              ? {
                  ...horse,
                  breedingTimeline: [nextEvent, ...horse.breedingTimeline],
                  activity: [nextEvent, ...horse.activity],
                }
              : horse,
          ),
        }));

        return { ok: true, message: 'Breeding event added.', id: nextEvent.id };
      },
      updateBreedingEconomics: (horseId, economics) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageBreeding');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const planBlocked = featureGate(gateSubscription(get().subscription), 'breedingRevenue');
        if (planBlocked) return { ok: false, message: planBlocked };
        if (!get().horses.some((horse) => horse.id === horseId))
          return { ok: false, message: 'Horse record not found.' };
        const normalized = Object.fromEntries(
          Object.entries(economics).map(([key, value]) => [key, Math.max(0, Number(value) || 0)]),
        ) as unknown as BreedingEconomics;
        set((state) => ({
          horses: state.horses.map((horse) =>
            horse.id === horseId ? { ...horse, breedingEconomics: normalized } : horse,
          ),
        }));
        return { ok: true, message: 'Breeding revenue profile updated.', id: horseId };
      },
      deleteBreedingEvent: (horseId, eventId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageBreeding');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const horse = get().horses.find((h) => h.id === horseId);
        if (!horse) return { ok: false, message: 'Horse not found.' };
        const removedBreeding = horse.breedingTimeline.find((e) => e.id === eventId);
        const breedingAudit = createAuditEvent({
          actor: get().currentRole,
          action: 'deleted',
          entityType: 'breeding',
          entityId: eventId,
          summary: `Breeding record "${removedBreeding?.title ?? 'entry'}" deleted from ${horse.name}`,
          context: { horseId },
        });
        set({
          horses: get().horses.map((h) =>
            h.id === horseId ? { ...h, breedingTimeline: h.breedingTimeline.filter((e) => e.id !== eventId) } : h,
          ),
          auditEvents: [breedingAudit, ...get().auditEvents].slice(0, 500),
        });
        return { ok: true, message: 'Breeding event removed.' };
      },
      updateHorseLocation: (horseId, patch) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'editHorse');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const validationError = validateLocationPatch(patch);
        if (validationError) {
          return { ok: false, message: validationError };
        }

        if (!get().horses.some((horse) => horse.id === horseId)) {
          return { ok: false, message: 'Horse record not found for this location update.' };
        }

        set((state) => ({
          horses: state.horses.map((horse) =>
            horse.id === horseId
              ? {
                  ...horse,
                  location: {
                    ...horse.location,
                    ...patch,
                  },
                  activity: [
                    {
                      id: createId('activity'),
                      date: todayStamp(),
                      title: 'Location updated',
                      summary: `Horse location updated to ${patch.barn ?? horse.location.barn} / ${patch.pasture ?? horse.location.pasture}.`,
                      owner: 'Ranch Staff',
                      category: 'Operations' as const,
                    },
                    ...horse.activity,
                  ],
                }
              : horse,
          ),
        }));

        return { ok: true, message: 'Horse location updated.', id: horseId };
      },
      setSaleRequirements: (horseId, requirements, previous) => {
        const denied =
          requireRoleCapability(get().currentRole, 'editHorse') ??
          recordWriteBlockReason() ??
          horseArchiveContextError();
        if (denied) return { ok: false, message: denied };
        const matches = get().horses.filter((item) => item.id === horseId);
        const horse = matches[0];
        if (!horse || matches.length !== 1 || horse.archive)
          return { ok: false, message: 'Choose one active horse to set sale rules.' };
        if (stableStringify(horse.sale.requirements) !== stableStringify(previous))
          return { ok: false, message: 'Sale rules changed. Close this edit and review the current rules.' };
        const error = saleRulesError(requirements);
        if (error) return { ok: false, message: error };
        set((state) => ({
          horses: state.horses.map((item) =>
            item.id === horseId ? { ...item, sale: { ...item.sale, requirements } } : item,
          ),
        }));
        return { ok: true, id: horseId, message: 'Sale rules applied.' };
      },
      updateHorse: (horseId, patch) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'editHorse');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        if (!get().horses.some((h) => h.id === horseId)) return { ok: false, message: 'Horse not found.' };
        set((state) => ({
          horses: state.horses.map((h) => {
            if (h.id !== horseId) return h;
            const registrationNumber = patch.registrationNumber?.trim() ?? h.registrationNumber;
            const aqhaNumber = patch.aqhaNumber?.trim() ?? h.aqhaNumber;
            return {
              ...h,
              name: patch.name?.trim() ?? h.name,
              barnName: patch.barnName?.trim() ?? h.barnName,
              breed: patch.breed?.trim() ?? h.breed,
              color: patch.color?.trim() ?? h.color,
              sex: patch.sex ?? h.sex,
              foaledOn: patch.foaledOn?.trim() ?? h.foaledOn,
              registrationNumber,
              registry: patch.registry?.trim() ?? h.registry,
              aqhaNumber,
              // Adding a registration number promotes the record to "registered".
              registered: Boolean(registrationNumber || aqhaNumber),
              owner: patch.owner?.trim() ?? h.owner,
              ownerEntity: patch.ownerEntity?.trim() ?? h.ownerEntity,
              microchipId: patch.microchipId?.trim() ?? h.microchipId,
              markings: patch.markings?.trim() ?? h.markings,
              segment: patch.segment ?? h.segment,
              status: patch.status ?? h.status,
              costBasis: patch.costBasis !== undefined ? Math.max(0, Number(patch.costBasis) || 0) : h.costBasis,
              sale: patch.askPrice !== undefined ? { ...h.sale, askPrice: patch.askPrice } : h.sale,
              bloodline:
                patch.sire !== undefined || patch.dam !== undefined
                  ? {
                      ...h.bloodline,
                      sire: patch.sire?.trim() ?? h.bloodline.sire,
                      dam: patch.dam?.trim() ?? h.bloodline.dam,
                    }
                  : h.bloodline,
            };
          }),
        }));
        return { ok: true, message: 'Horse record updated.', id: horseId };
      },
      applyHorseNameRepairs: (horseIds) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'editHorse');
        if (deniedMessage) return { ok: false, message: deniedMessage };

        const requested = new Set(horseIds);
        if (requested.size === 0) return { ok: false, message: 'Select at least one horse to rename.' };

        /*
         * Recomputed here rather than trusted from the caller. The screen shows
         * a proposal and the person approves an ID; the NAME is read again from
         * the attached paper at the moment it is applied, so a stale screen
         * cannot write a name that no longer follows from the record.
         */
        const state = get();
        const repairs = proposeHorseNameRepairs({ horses: state.horses, documents: state.documents }).filter((repair) =>
          requested.has(repair.horseId),
        );

        if (repairs.length === 0) {
          return { ok: false, message: 'Those horses no longer have a name to recover from their documents.' };
        }

        const byHorseId = new Map(repairs.map((repair) => [repair.horseId, repair]));
        set((current) => ({
          horses: current.horses.map((horse) => {
            const repair = byHorseId.get(horse.id);
            if (!repair) return horse;
            return {
              ...horse,
              name: repair.proposedName,
              barnName: repair.proposedBarnName ?? horse.barnName,
              activity: [
                createTimelineEvent({
                  title: 'Name recovered from document',
                  summary: `Renamed from "${repair.currentName}" using ${repair.sourceDocumentTitle}.`,
                  owner: current.currentRole,
                  date: todayStamp(),
                  category: 'Operations',
                }),
                ...horse.activity,
              ],
            };
          }),
          auditEvents: [
            ...repairs.map((repair) =>
              createAuditEvent({
                actor: current.currentRole,
                action: 'updated',
                entityType: 'horse',
                entityId: repair.horseId,
                summary: `Horse renamed from "${repair.currentName}" to "${repair.proposedName}" from ${repair.sourceDocumentTitle}`,
              }),
            ),
            ...current.auditEvents,
          ],
        }));

        return {
          ok: true,
          message:
            repairs.length === 1
              ? `Renamed ${repairs[0].currentName} to ${repairs[0].proposedName}.`
              : `Renamed ${repairs.length} horses from their documents.`,
        };
      },
      archiveHorse: (horseId) => {
        const contextError = horseArchiveContextError();
        if (contextError) return { ok: false, message: contextError };
        const state = get();
        const deniedMessage = requireRoleCapability(state.currentRole, 'editHorse');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const matches = state.horses.filter((horse) => horse.id === horseId);
        if (matches.length !== 1) return { ok: false, message: 'A unique horse record could not be found.' };
        const horse = matches[0];
        if (horse.archive) return { ok: false, message: 'This horse is already archived.' };
        const archive = { id: createId('horse-archive'), archivedAt: nowStamp() };
        // Archive is a roster filter, never a deletion or a snapshot of the
        // horse. All history and subsequent edits remain on the same record.
        set({
          horses: state.horses.map((item) => (item.id === horseId ? { ...item, archive } : item)),
          auditEvents: [
            createAuditEvent({
              actor: state.currentRole,
              action: 'updated',
              entityType: 'horse',
              entityId: horseId,
              summary: `Horse record "${horse.name}" archived from the active roster`,
            }),
            ...state.auditEvents,
          ].slice(0, 500),
        });
        return {
          ok: true,
          message: 'Horse archived from the active roster. Records and reminders are retained.',
          id: horseId,
          archiveId: archive.id,
        };
      },
      restoreHorse: (horseId, archiveId, expectedOwnerId) => {
        const contextError = horseArchiveContextError();
        if (contextError) return { ok: false, message: contextError };
        const state = get();
        if (expectedOwnerId !== undefined && expectedOwnerId !== vaultOwnerId()) {
          return {
            ok: false,
            message: 'The workspace has changed. Open Archived horses in the current workspace to restore.',
          };
        }
        const deniedMessage = requireRoleCapability(state.currentRole, 'editHorse');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const matches = state.horses.filter((horse) => horse.id === horseId);
        if (matches.length !== 1) return { ok: false, message: 'A unique horse record could not be found.' };
        const horse = matches[0];
        if (!horse.archive) return { ok: false, message: 'This horse is already in the active roster.' };
        // A toast can outlive a restore/rearchive, a permission change, or a
        // workspace change. Only the exact archive it refers to may be undone.
        if (!archiveId || horse.archive.id !== archiveId) {
          return {
            ok: false,
            message: 'This archive has changed. Open Archived horses and restore the current record.',
          };
        }
        const restored = { ...horse };
        delete restored.archive;
        set({
          horses: state.horses.map((item) => (item.id === horseId ? restored : item)),
          auditEvents: [
            createAuditEvent({
              actor: state.currentRole,
              action: 'updated',
              entityType: 'horse',
              entityId: horseId,
              summary: `Horse record "${horse.name}" restored to the active roster`,
            }),
            ...state.auditEvents,
          ].slice(0, 500),
        });
        return { ok: true, message: 'Horse restored to the active roster.', id: horseId };
      },
      deleteHorse: (horseId) => {
        // Deleting a horse takes its leads and receipts with it, so it needs the
        // capability that creates horses (Admin, Ranch Manager) -- the same rule
        // the database applies to the cloud delete.
        const deniedMessage = requireRoleCapability(get().currentRole, 'createHorse');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const removedHorse = get().horses.find((h) => h.id === horseId);
        const before = get();
        set((state) => {
          const horses = state.horses.filter((h) => h.id !== horseId);
          // Cascade the horse's financial records so the ledger and the Money
          // P&L stay consistent — otherwise its sale leads and expense receipts
          // would be orphaned, silently reclassifying costs and dropping realized
          // proceeds mid-total. Deleting the horse deletes its transactions with it.
          const salesLeads = state.salesLeads.filter((lead) => lead.horseId !== horseId);
          const expenseReceipts = state.expenseReceipts.filter((receipt) => receipt.horseId !== horseId);
          return {
            horses,
            salesLeads,
            expenseReceipts,
            subscription: { ...state.subscription, usage: { ...state.subscription.usage, horsesUsed: horses.length } },
            auditEvents: [
              createAuditEvent({
                actor: state.currentRole,
                action: 'deleted',
                entityType: 'horse',
                entityId: horseId,
                summary: `Horse record "${removedHorse?.name ?? horseId}" deleted with its expenses, sale leads, and timelines`,
              }),
              ...state.auditEvents,
            ].slice(0, 500),
          };
        });
        // A cloud save no longer deletes what this device merely lacks, so the
        // deletion has to be queued -- the horse and the rows it cascaded to.
        queueCloudDeletions([
          { table: 'horses', id: horseId },
          ...before.salesLeads
            .filter((lead) => lead.horseId === horseId)
            .map((lead) => ({ table: 'sales_leads' as const, id: lead.id })),
          ...before.expenseReceipts
            .filter((receipt) => receipt.horseId === horseId)
            .map((receipt) => ({ table: 'expense_receipts' as const, id: receipt.id })),
        ]);
        return { ok: true, message: 'Horse removed from records.', id: horseId };
      },
      updateMedicalEvent: (horseId, eventId, patch) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageMedical');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const existing = get()
          .horses.find((horse) => horse.id === horseId)
          ?.medicalTimeline.find((event) => event.id === eventId);
        if (!existing) return { ok: false, message: 'Medical event not found.' };
        const updated = { ...existing, ...patch };
        const completionError = validateMedicalCompletion(updated.date, updated.completionState);
        if (completionError) return { ok: false, message: completionError };
        set((state) => ({
          horses: state.horses.map((h) => {
            if (h.id !== horseId) return h;
            const medicalTimeline = h.medicalTimeline.map((ev) => (ev.id === eventId ? updated : ev));
            const reconciled = { ...h, ...reconcileVetVisit(h, existing, medicalTimeline) };
            return {
              ...reconciled,
              ...medicalCompletionUpdates(reconciled, updated),
              medicalTimeline,
              activity: h.activity.map((ev) => (ev.id === eventId ? { ...ev, ...patch } : ev)),
            };
          }),
        }));
        return { ok: true, message: 'Medical event updated.', id: eventId };
      },
      deleteMedicalEvent: (horseId, eventId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageMedical');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const medicalHorse = get().horses.find((h) => h.id === horseId);
        const removedMedical = medicalHorse?.medicalTimeline.find((ev) => ev.id === eventId);
        if (!removedMedical) return { ok: false, message: 'Medical event not found.' };
        set((state) => ({
          horses: state.horses.map((h) =>
            h.id === horseId
              ? {
                  ...h,
                  ...reconcileVetVisit(
                    h,
                    removedMedical,
                    h.medicalTimeline.filter((ev) => ev.id !== eventId),
                  ),
                  medicalTimeline: h.medicalTimeline.filter((ev) => ev.id !== eventId),
                  activity: h.activity.filter((ev) => ev.id !== eventId || ev.category !== 'Medical'),
                }
              : h,
          ),
          auditEvents: [
            createAuditEvent({
              actor: state.currentRole,
              action: 'deleted',
              entityType: 'medical',
              entityId: eventId,
              summary: `Medical record "${removedMedical?.title ?? 'entry'}" deleted from ${medicalHorse?.name ?? horseId}`,
              context: { horseId },
            }),
            ...state.auditEvents,
          ].slice(0, 500),
        }));
        return { ok: true, message: 'Medical event removed.', id: eventId };
      },
      updateOwnershipRecord: (recordId, patch) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageOwnership');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const record = get().ownershipRecords.find((item) => item.id === recordId);
        if (!record) {
          return { ok: false, message: 'Ownership record not found.' };
        }

        set((state) => ({
          ownershipRecords: state.ownershipRecords.map((item) =>
            item.id === recordId
              ? {
                  ...item,
                  ...patch,
                }
              : item,
          ),
          horses: state.horses.map((horse) =>
            horse.id === record.horseId
              ? {
                  ...horse,
                  owner: patch.legalOwner ?? horse.owner,
                  ownership: horse.ownership.map((stake, index) =>
                    index === 0
                      ? {
                          ...stake,
                          name: patch.legalOwner ?? stake.name,
                        }
                      : stake,
                  ),
                }
              : horse,
          ),
        }));

        return { ok: true, message: 'Ownership record updated.', id: recordId };
      },
      addOwnershipAuditEntry: (recordId, entry) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageOwnership');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const trimmed = entry.trim();
        if (!trimmed) {
          return { ok: false, message: 'Enter an audit note before saving.' };
        }

        if (!get().ownershipRecords.some((record) => record.id === recordId)) {
          return { ok: false, message: 'Ownership record not found.' };
        }

        set((state) => ({
          ownershipRecords: state.ownershipRecords.map((record) =>
            record.id === recordId
              ? {
                  ...record,
                  auditTrail: [`${todayStamp()} ${trimmed}`, ...record.auditTrail],
                }
              : record,
          ),
        }));

        return { ok: true, message: 'Audit note added.', id: recordId };
      },
      recordAuditEvent: (input) => {
        const event = createAuditEvent(input);
        set((state) => ({ auditEvents: [event, ...state.auditEvents].slice(0, 500) }));
      },
      linkOwnershipProof: (recordId, requirementId, documentId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageOwnership');
        if (deniedMessage) return { ok: false, message: deniedMessage };

        const record = get().ownershipRecords.find((item) => item.id === recordId);
        if (!record) return { ok: false, message: 'Ownership record not found.' };
        const document = get().documents.find((item) => item.id === documentId);
        if (!document) return { ok: false, message: 'Select an uploaded document to use as proof.' };

        const normalized = normalizeOwnershipRecord(
          record,
          get().documents,
          get().horses.find((horse) => horse.id === record.horseId),
        );
        const requirement = normalized.proofRequirements?.find((item) => item.id === requirementId);
        if (!requirement) return { ok: false, message: 'Proof requirement not found.' };
        const assessment = assessOwnershipDocument(
          document,
          get().horses.find((horse) => horse.id === record.horseId),
          requirement.kind,
        );
        if (!assessment.ok) return { ok: false, message: assessment.message };

        const nextRequirements = (normalized.proofRequirements ?? []).map((item) =>
          item.id === requirementId
            ? {
                ...item,
                status: 'linked' as const,
                documentId,
                documentTitle: document.title,
                linkedAt: new Date().toISOString(),
                verifiedAt: undefined,
                verifiedBy: undefined,
                reviewAttestedAt: undefined,
                reviewedSourceKey: undefined,
              }
            : item,
        );
        const auditEvent = createAuditEvent({
          actor: get().currentRole,
          action: 'linked-proof',
          entityType: 'ownership',
          entityId: recordId,
          summary: `${requirement.label} linked to document "${document.title}"`,
          context: { documentId, horseId: record.horseId },
        });

        set((state) => ({
          ownershipRecords: state.ownershipRecords.map((item) =>
            item.id === recordId
              ? {
                  ...normalized,
                  proofRequirements: nextRequirements,
                  confidence: computeOwnershipConfidence(nextRequirements),
                  auditEvents: [auditEvent, ...(normalized.auditEvents ?? [])],
                  auditTrail: [`${todayStamp()} ${auditEvent.summary}`, ...item.auditTrail],
                }
              : item,
          ),
          auditEvents: [auditEvent, ...state.auditEvents].slice(0, 500),
        }));

        return { ok: true, message: `${requirement.label} linked to ${document.title}.`, id: recordId };
      },
      verifyOwnershipProof: (recordId, requirementId, verifiedBy, reviewConfirmed) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageOwnership');
        if (deniedMessage) return { ok: false, message: deniedMessage };

        const record = get().ownershipRecords.find((item) => item.id === recordId);
        if (!record) return { ok: false, message: 'Ownership record not found.' };

        const normalized = normalizeOwnershipRecord(
          record,
          get().documents,
          get().horses.find((horse) => horse.id === record.horseId),
        );
        const requirement = normalized.proofRequirements?.find((item) => item.id === requirementId);
        if (!requirement) return { ok: false, message: 'Proof requirement not found.' };
        if (requirement.status !== 'linked') {
          return { ok: false, message: 'Link a document before verifying.' };
        }

        const document = get().documents.find((item) => item.id === requirement.documentId);
        // Refresh an obsolete operational warning through explicit document
        // approval before creating an attestation that normalization would reject.
        if (
          document &&
          (document.identityReviewRequired ||
            documentIdentityCacheNeedsReview(
              document,
              get().horses.find((horse) => horse.id === record.horseId),
            ))
        ) {
          return { ok: false, message: 'Review and approve this document again before confirming ownership support.' };
        }
        const assessment = assessOwnershipDocument(
          document,
          get().horses.find((horse) => horse.id === record.horseId),
          requirement.kind,
        );
        if (!assessment.ok) return { ok: false, message: assessment.message };
        if (
          !document ||
          !reviewConfirmed ||
          reviewConfirmed.documentId !== document.id ||
          reviewConfirmed.sourceKey !== ownershipDocumentReviewKey(document) ||
          !verifiedBy.trim()
        ) {
          return {
            ok: false,
            message:
              'Open the original and explicitly confirm the horse identity, document purpose, parties, dates and required signatures.',
          };
        }
        const nextRequirements = (normalized.proofRequirements ?? []).map((item) =>
          item.id === requirementId
            ? {
                ...item,
                status: 'verified' as const,
                verifiedAt: new Date().toISOString(),
                reviewAttestedAt: new Date().toISOString(),
                reviewedSourceKey: reviewConfirmed.sourceKey,
                verifiedBy,
              }
            : item,
        );
        const auditEvent = createAuditEvent({
          actor: verifiedBy,
          action: 'verified-proof',
          entityType: 'ownership',
          entityId: recordId,
          summary: `${requirement.label} reviewed by a person against "${requirement.documentTitle ?? 'linked document'}"`,
          context: { horseId: record.horseId },
        });

        set((state) => ({
          ownershipRecords: state.ownershipRecords.map((item) =>
            item.id === recordId
              ? {
                  ...normalized,
                  proofRequirements: nextRequirements,
                  confidence: computeOwnershipConfidence(nextRequirements),
                  auditEvents: [auditEvent, ...(normalized.auditEvents ?? [])],
                  auditTrail: [`${todayStamp()} ${auditEvent.summary}`, ...item.auditTrail],
                }
              : item,
          ),
          auditEvents: [auditEvent, ...state.auditEvents].slice(0, 500),
        }));

        return {
          ok: true,
          message: `${requirement.label} marked reviewed by ${verifiedBy}. XBAR has not independently verified legal ownership.`,
          id: recordId,
        };
      },
      unlinkOwnershipProof: (recordId, requirementId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageOwnership');
        if (deniedMessage) return { ok: false, message: deniedMessage };

        const record = get().ownershipRecords.find((item) => item.id === recordId);
        if (!record) return { ok: false, message: 'Ownership record not found.' };

        const normalized = normalizeOwnershipRecord(
          record,
          get().documents,
          get().horses.find((horse) => horse.id === record.horseId),
        );
        const requirement = normalized.proofRequirements?.find((item) => item.id === requirementId);
        if (!requirement) return { ok: false, message: 'Proof requirement not found.' };

        const nextRequirements = (normalized.proofRequirements ?? []).map((item) =>
          item.id === requirementId
            ? {
                ...item,
                status: 'missing' as const,
                documentId: undefined,
                documentTitle: undefined,
                linkedAt: undefined,
                verifiedAt: undefined,
                verifiedBy: undefined,
                reviewAttestedAt: undefined,
                reviewedSourceKey: undefined,
              }
            : item,
        );
        const auditEvent = createAuditEvent({
          actor: get().currentRole,
          action: 'unlinked-proof',
          entityType: 'ownership',
          entityId: recordId,
          summary: `${requirement.label} unlinked — proof must be re-established`,
          context: { horseId: record.horseId },
        });

        set((state) => ({
          ownershipRecords: state.ownershipRecords.map((item) =>
            item.id === recordId
              ? {
                  ...normalized,
                  proofRequirements: nextRequirements,
                  confidence: computeOwnershipConfidence(nextRequirements),
                  auditEvents: [auditEvent, ...(normalized.auditEvents ?? [])],
                  auditTrail: [`${todayStamp()} ${auditEvent.summary}`, ...item.auditTrail],
                }
              : item,
          ),
          auditEvents: [auditEvent, ...state.auditEvents].slice(0, 500),
        }));

        return { ok: true, message: `${requirement.label} unlinked.`, id: recordId };
      },
      setTransferStatus: (recordId, status, actor) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageOwnership');
        if (deniedMessage) return { ok: false, message: deniedMessage };

        const record = get().ownershipRecords.find((item) => item.id === recordId);
        if (!record) return { ok: false, message: 'Ownership record not found.' };

        const normalized = normalizeOwnershipRecord(
          record,
          get().documents,
          get().horses.find((horse) => horse.id === record.horseId),
        );
        if (status === 'Clear') {
          const horse = get().horses.find((item) => item.id === record.horseId);
          const sourceBlockers = horse
            ? ownershipReviewBlockers(normalized, horse, get().documents)
            : ['Horse record missing.'];
          const proofClearance = canMarkTransferClear(normalized);
          const clearance = {
            ok: proofClearance.ok && sourceBlockers.length === 0,
            blockers: [...proofClearance.blockers, ...sourceBlockers],
          };
          if (!clearance.ok) {
            return {
              ok: false,
              message: `Cannot mark transfer Clear until every proof is verified: ${clearance.blockers.join('; ')}.`,
            };
          }
        }

        const auditEvent = createAuditEvent({
          actor,
          action: 'status-change',
          entityType: 'ownership',
          entityId: recordId,
          summary: `Transfer status changed: ${record.transferStatus} → ${status}`,
          context: { horseId: record.horseId },
        });

        set((state) => ({
          ownershipRecords: state.ownershipRecords.map((item) =>
            item.id === recordId
              ? {
                  ...normalized,
                  transferStatus: status,
                  auditEvents: [auditEvent, ...(normalized.auditEvents ?? [])],
                  auditTrail: [`${todayStamp()} ${auditEvent.summary}`, ...item.auditTrail],
                }
              : item,
          ),
          auditEvents: [auditEvent, ...state.auditEvents].slice(0, 500),
        }));

        return { ok: true, message: `Transfer status set to ${status}.`, id: recordId };
      },
      createSalePacketBuild: (input) => {
        const horse = get().horses.find((item) => item.id === input.horseId);
        if (!horse) {
          return { ok: false, message: 'Horse record not found for this packet.' };
        }

        const slug =
          horse.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'horse';

        // Seal the packet. When the cloud PDF path returned a server-anchored
        // (tamper-PROOF) seal, that is the authoritative credential and is stored
        // as-is. Otherwise (local-only workspace) fall back to the client-side
        // tamper-EVIDENT seal, fingerprinting the same records the packet renders.
        const state = get();
        const credential: SaleCredentialSeal = input.serverSeal
          ? { ...input.serverSeal, anchor: 'server' }
          : input.localSeal
            ? // The seal the browser actually printed onto the packet. Sealing
              // again here would fingerprint the same records at a later
              // instant and produce a different digest, so the code on the
              // document and the code in the app would not match — and matching
              // them is the whole purpose of showing a buyer either one.
              { ...input.localSeal, anchor: 'local' }
            : (() => {
                const packetOwnership = state.ownershipRecords.find((record) => record.horseId === input.horseId);
                return {
                  ...buildPacketCredential({
                    horse,
                    documents: state.documents,
                    ownershipRecord: packetOwnership,
                    // The seller contact block is buyer-visible and sealed —
                    // the seal gets the real profile, never an empty default.
                    workspaceProfile: state.workspaceProfile,
                    // Explicit, like the generator's — the seal covers the
                    // buyer-safe allowlist, never the raw record.
                    disclosure: toPacketDisclosure(horse, packetOwnership, state.workspaceProfile),
                    selectedDocumentIds: input.documentIds,
                    generatedBy: input.createdBy,
                    // The same watermark stored on the packet record below, so
                    // the seal recorded here attributes the copy to the buyer
                    // it was actually issued to.
                    watermark: input.watermark,
                  }),
                  anchor: 'local' as const,
                };
              })();

        const packet: SalePacketBuild = {
          id: createId('packet'),
          horseId: input.horseId,
          createdAt: new Date().toISOString(),
          createdBy: input.createdBy,
          buyerName: input.buyerName,
          buyerEmail: input.buyerEmail,
          watermark: input.watermark,
          documentIds: input.documentIds,
          includesBillOfSale: input.includesBillOfSale,
          status: 'generated',
          // `.pdf` only when a PDF was actually produced. A locally rendered
          // packet is HTML, and a file named `.pdf` that is not one fails to
          // open on the buyer's machine with no explanation.
          fileName: input.fileName ?? `sale-packet-${slug}-${todayStamp()}.pdf`,
          downloadUrl: input.downloadUrl,
          localFileKey: input.localFileKey,
          credential,
        };
        const auditEvent = createAuditEvent({
          actor: input.createdBy,
          action: 'generated',
          entityType: 'sale-packet',
          entityId: packet.id,
          summary: `Sale packet generated for ${horse.name} (${input.documentIds.length} documents${input.includesBillOfSale ? ' + Bill of Sale' : ''})`,
          context: { horseId: input.horseId },
        });

        set((state) => ({
          salePacketBuilds: [packet, ...state.salePacketBuilds],
          subscription: {
            ...state.subscription,
            usage: {
              ...state.subscription.usage,
              salePacketsGenerated: state.subscription.usage.salePacketsGenerated + 1,
            },
          },
          auditEvents: [auditEvent, ...state.auditEvents].slice(0, 500),
        }));

        return { ok: true, message: `Sale packet ready for ${horse.name}.`, id: packet.id, packet };
      },
      logBuyerRoomEvent: (input) => {
        const horse = get().horses.find((item) => item.id === input.horseId);
        if (!horse) {
          return { ok: false, message: 'Horse record not found for this buyer event.' };
        }
        const kindLabels: Record<BuyerRoomEvent['kind'], string> = {
          'packet-shared': 'Packet shared with buyer',
          'packet-viewed': 'Buyer viewed packet',
          'packet-downloaded': 'Buyer downloaded packet',
          question: 'Buyer asked a question',
          'call-requested': 'Buyer requested a call',
          'proof-requested': 'Buyer requested proof',
          offer: 'Buyer submitted an offer',
          'seller-response': 'Seller responded',
          'deal-status': 'Deal status updated',
        };
        const event: BuyerRoomEvent = {
          id: createId('buyer-event'),
          horseId: input.horseId,
          packetId: input.packetId,
          kind: input.kind,
          at: new Date().toISOString(),
          actor: input.actor,
          note: input.note,
          amount: input.amount,
          dealStatus: input.dealStatus,
          replyToEventId: input.replyToEventId,
        };
        const auditEvent = createAuditEvent({
          actor: input.actor,
          action: input.kind === 'packet-shared' ? 'shared' : 'updated',
          entityType: 'sale-packet',
          entityId: input.packetId ?? input.horseId,
          summary: `${kindLabels[input.kind]} — ${horse.name}${input.amount ? ` ($${input.amount.toLocaleString()})` : ''}`,
          context: { horseId: input.horseId },
        });
        set((state) => ({
          buyerRoomEvents: [event, ...state.buyerRoomEvents].slice(0, 1000),
          auditEvents: [auditEvent, ...state.auditEvents].slice(0, 500),
        }));
        return { ok: true, message: `${kindLabels[input.kind]} logged for ${horse.name}.`, id: event.id, event };
      },
      mergeBuyerRoomEvents: (events) => {
        const current = get().buyerRoomEvents;
        const merged = [...events, ...current]
          .filter((event, index, list) => list.findIndex((candidate) => candidate.id === event.id) === index)
          .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
          .slice(0, 1000);
        set({ buyerRoomEvents: merged });
        return {
          ok: true,
          message: events.length
            ? `${events.length} public buyer event${events.length === 1 ? '' : 's'} refreshed.`
            : 'Buyer activity is current.',
        };
      },
      captureBuyerRoomOffer: (eventId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSales');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }
        const planBlocked = featureGate(gateSubscription(get().subscription), 'buyerDealRoom');
        if (planBlocked) {
          return { ok: false, message: planBlocked };
        }

        const event = get().buyerRoomEvents.find((item) => item.id === eventId);
        /*
         * `Number.isFinite`, not truthiness. `event.amount && event.amount > 0`
         * is satisfied by the STRING "1000", which was then written verbatim
         * into `offerAmount` below — and the report sums offers, so a second
         * captured string concatenates rather than adds and the pipeline figure
         * on the banker's export becomes millions.
         *
         * `buildBuyerRoomEvent` already coerces with `Number.isFinite` when it
         * makes an event, so this agrees with the writer rather than trusting
         * it: the amount reaching a money total should not depend on every
         * upstream producer having been careful.
         */
        const offerAmount =
          typeof event?.amount === 'number' && Number.isFinite(event.amount) && event.amount > 0
            ? event.amount
            : undefined;
        if (!event || event.kind !== 'offer' || offerAmount === undefined) {
          return { ok: false, message: 'Buyer offer event not found.' };
        }

        const normalizedActor = event.actor.trim().toLowerCase();
        let lead = get().salesLeads.find(
          (item) => item.horseId === event.horseId && item.name.trim().toLowerCase() === normalizedActor,
        );
        if (!lead) {
          const created = get().createSalesLead({
            horseId: event.horseId,
            name: event.actor,
            channel: 'Site Inquiry',
            shareReady: true,
          });
          if (!created.ok || !created.id) {
            return created;
          }
          lead = get().salesLeads.find((item) => item.id === created.id);
        }
        if (!lead) {
          return { ok: false, message: 'Buyer lead could not be prepared for this offer.' };
        }

        const offerNote = event.note?.trim() ?? '';
        const notes = [lead.notes?.trim(), offerNote && !lead.notes?.includes(offerNote) ? offerNote : '']
          .filter(Boolean)
          .join('\n\n');
        const updated = get().updateSalesLead(lead.id, {
          stage: 'Offer',
          lastTouch: todayStamp(),
          offerAmount,
          offerStatus: 'Submitted',
          shareReady: true,
          notes,
          /*
           * Reopening a closed lead clears its outcome.
           *
           * This reuses an existing lead matched on the buyer, and that lead
           * may already be closed. Leaving `outcome: 'Won'` in place while
           * moving the stage back to `Offer` produces a record that is
           * simultaneously sold and live, which the ranch report then reads
           * both ways at once: `soldHorseIds` counts the horse as sold while
           * the new amount lands in open pipeline.
           *
           * A buyer submitting a fresh offer is the deal being live again, so
           * the outcome no longer describes it. `undefined` rather than a
           * delete because the patch is applied as `{ ...item, ...patch }`.
           */
          outcome: undefined,
        });
        if (!updated.ok) {
          return updated;
        }

        return {
          ok: true,
          id: lead.id,
          message: `${event.actor}'s ${offerAmount.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })} offer is now in the Sales margin workflow.`,
        };
      },
      captureBuyerRoomFollowUp: (eventId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageSales');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }
        const planBlocked = featureGate(gateSubscription(get().subscription), 'buyerDealRoom');
        if (planBlocked) {
          return { ok: false, message: planBlocked };
        }

        const event = get().buyerRoomEvents.find((item) => item.id === eventId);
        if (!event || (event.kind !== 'packet-downloaded' && event.kind !== 'call-requested')) {
          return { ok: false, message: 'Buyer follow-up event not found.' };
        }

        const normalizedActor = event.actor.trim().toLowerCase();
        let lead = get().salesLeads.find(
          (item) =>
            item.stage !== 'Closed' &&
            item.horseId === event.horseId &&
            item.name.trim().toLowerCase() === normalizedActor,
        );
        if (!lead) {
          const created = get().createSalesLead({
            horseId: event.horseId,
            name: event.actor,
            channel: 'Site Inquiry',
            shareReady: true,
          });
          if (!created.ok || !created.id) {
            return created;
          }
          lead = get().salesLeads.find((item) => item.id === created.id);
        }
        if (!lead) {
          return { ok: false, message: 'Buyer lead could not be prepared for follow-up.' };
        }

        const patch = scheduleBuyerActivityFollowUp(lead, event);
        if (!patch) {
          return { ok: false, message: 'Buyer follow-up event not found.' };
        }
        const updated = get().updateSalesLead(lead.id, patch);
        if (!updated.ok) {
          return updated;
        }

        return {
          ok: true,
          id: lead.id,
          message: `Follow-up for ${event.actor} is due today in Sales.`,
        };
      },
      addOwnershipStake: (horseId, stake) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageOwnership');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        if (!stake.name.trim() || !Number.isFinite(stake.share) || stake.share <= 0) {
          return { ok: false, message: 'Co-owner name and share percentage are required.' };
        }

        const targetHorse = get().horses.find((horse) => horse.id === horseId);
        if (!targetHorse) {
          return { ok: false, message: 'Horse record not found for this ownership update.' };
        }

        const horse = get().horses.find((item) => item.id === horseId);
        const currentShareTotal = horse?.ownership.reduce((total, item) => total + item.share, 0) ?? 0;
        if (currentShareTotal + stake.share > 100) {
          return {
            ok: false,
            message: `Ownership split cannot exceed 100%. Current split is ${currentShareTotal}%.`,
          };
        }

        const nextStake: OwnershipStake = {
          id: createId('stake'),
          ...stake,
          name: stake.name.trim(),
          contact: stake.contact.trim(),
        };

        set((state) => ({
          horses: state.horses.map((horse) =>
            horse.id === horseId
              ? {
                  ...horse,
                  ownership: [...horse.ownership, nextStake],
                  activity: [
                    createTimelineEvent({
                      title: 'Ownership updated',
                      summary: `${nextStake.name} added as ${nextStake.role}.`,
                      owner: 'Ownership Desk',
                      date: todayStamp(),
                      category: 'Ownership',
                    }),
                    ...horse.activity,
                  ],
                }
              : horse,
          ),
        }));

        return { ok: true, message: `${nextStake.name} added to the ownership split.`, id: nextStake.id };
      },
      removeOwnershipStake: (horseId, stakeId) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'manageOwnership');
        if (deniedMessage) {
          return { ok: false, message: deniedMessage };
        }

        const horse = get().horses.find((h) => h.id === horseId);
        if (!horse) {
          return { ok: false, message: 'Horse record not found.' };
        }

        const stake = horse.ownership.find((s) => s.id === stakeId);
        if (!stake) {
          return { ok: false, message: 'Ownership stake not found.' };
        }

        set((state) => ({
          horses: state.horses.map((h) =>
            h.id === horseId
              ? {
                  ...h,
                  ownership: h.ownership.filter((s) => s.id !== stakeId),
                  activity: [
                    createTimelineEvent({
                      title: 'Ownership updated',
                      summary: `${stake.name} removed from ownership split.`,
                      owner: 'Ownership Desk',
                      date: todayStamp(),
                      category: 'Ownership',
                    }),
                    ...h.activity,
                  ],
                }
              : h,
          ),
        }));

        return { ok: true, message: `${stake.name} removed from the ownership split.` };
      },
      ensureOwnershipRecord: (horseId) => {
        const existing = get().ownershipRecords.find((r) => r.horseId === horseId);
        if (existing) {
          return { ok: true, message: 'Ownership record already exists.', recordId: existing.id };
        }

        const horse = get().horses.find((h) => h.id === horseId);
        if (!horse) {
          return { ok: false, message: 'Horse record not found.' };
        }

        const newRecord = createOwnershipRecord(horse);
        set((state) => ({
          ownershipRecords: [newRecord, ...state.ownershipRecords],
        }));
        return { ok: true, message: `Ownership record created for ${horse.name}.`, recordId: newRecord.id };
      },
      decideDocumentFact: (horseId, factId, decision) => {
        const deniedMessage = requireRoleCapability(get().currentRole, 'reviewDocuments');
        if (deniedMessage) return { ok: false, message: deniedMessage };
        const horse = get().horses.find((item) => item.id === horseId);
        if (!horse) return { ok: false, message: 'Horse record not found.' };
        if (!horse.documentFacts.some((fact) => fact.id === factId))
          return { ok: false, message: 'OCR fact not found.' };
        set((state) => ({
          horses: state.horses.map((item) =>
            item.id === horseId
              ? {
                  ...item,
                  documentFacts: item.documentFacts.map((fact) => (fact.id === factId ? { ...fact, decision } : fact)),
                  activity: [
                    createTimelineEvent({
                      title: `OCR fact ${decision.toLowerCase()}`,
                      summary: `${factId} was ${decision.toLowerCase()} into the horse record.`,
                      owner: 'Documents',
                      date: todayStamp(),
                      category: 'Operations',
                    }),
                    ...item.activity,
                  ],
                }
              : item,
          ),
        }));
        return { ok: true, message: `OCR fact ${decision.toLowerCase()}.`, id: factId };
      },
      exportWorkspaceBackup: () => ({
        app: 'XBAR',
        version: WORKSPACE_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        workspace: selectPersistedState(get()),
      }),
      importWorkspaceBackup: (backup) => {
        // The same check `workspaceBackupPayload` offers callers that need to
        // know before they change anything — see the file-restore path in
        // Settings, which must not write blobs for a backup this would reject.
        const payload = workspaceBackupPayload(backup);
        if (!payload) {
          return {
            ok: false,
            message: 'Backup file is missing the XBAR workspace payload.',
          };
        }
        const nextState = restorePersistedState(payload);
        set(nextState);
        // A pull or a restore replaces the records wholesale; deletions queued
        // against the set it replaced are not this one's to apply.
        clearCloudDeletions();
        /*
         * These records now belong to whoever imported them, and only this
         * marker can say so later. A cloud import REPLACES the local-only
         * records under the same persist key, so without it a later signed-out
         * session sees `'local'` as the vault owner beside another workspace's
         * records and sweeps every local file away.
         */
        rememberRecordsOwner(vaultOwnerId());
        return {
          ok: true,
          message: `Imported ${nextState.horses.length} horses, ${nextState.documents.length} documents, and ${nextState.salesLeads.length} leads.`,
        };
      },
    }),
    {
      name: 'xbar-live-workspace',
      storage: createJSONStorage(() => workspaceStateStorage),
      version: WORKSPACE_SCHEMA_VERSION,
      migrate: (persistedState) => restorePersistedState(persistedState),
      /*
       * Reclaim file bytes the workspace no longer points at.
       *
       * Records in this app are archived far more often than they are deleted,
       * and deleting a horse cascades to its receipts, so hunting down every
       * removal path is how an orphaned blob survives forever. Reconciling the
       * vault against the rehydrated state catches all of them at once,
       * including paths that do not exist yet. It never throws: failing to
       * reclaim space is not a reason to stop the app from starting.
       */
      onRehydrateStorage: () => (state) => {
        if (!state) return;

        /*
         * Never sweep against a workspace we failed to read.
         *
         * `readIndexedValue` returns null both when there is nothing stored and
         * when the read threw, and persist hydrates the empty initial state
         * either way. On a transient failure — the database briefly locked by
         * another tab, a storage hiccup — the reference set is empty while the
         * vault still holds every document, receipt and packet the ranch owns,
         * and the sweep would delete all of it permanently on a start-up that
         * would have recovered on the next reload.
         *
         * A genuinely empty workspace is a real state and still sweeps; this
         * refuses only the case where "empty" means "unknown".
         */
        if (didWorkspaceReadFail()) return;

        /*
         * Deferred until the workspace has SETTLED, and re-read at that moment.
         *
         * Two separate mistakes lived here. Sweeping at rehydration asked
         * `vaultOwnerId()` before the cloud store had one, so a signed-in reload
         * swept as 'local' and reclaimed nothing. Waiting only for the id was
         * worse: the id is published before CloudBootstrap reconciles remote
         * state, so a browser that last persisted workspace A and reloads signed
         * into B would sweep B's files against A's keys — deleting them
         * permanently before B's records loaded.
         *
         * So it waits for reconciliation, and reads the records that exist then
         * rather than the ones captured at rehydration.
         */
        onWorkspaceSettled(() => {
          const owner = vaultOwnerId();
          const recorded = readRecordsOwner();

          /*
           * Sweep only when the records on screen belong to the vault owner.
           *
           * Settling says reconciliation finished; it does not say WHOSE
           * records finished. One persist key holds one workspace, so importing
           * a cloud backup replaces the local-only records in place — and a
           * later session that cannot produce a sign-in (expired, or an auth
           * read that failed) reports `signed-out`, which puts `'local'` beside
           * another workspace's records. Every `'local'`-owned file is then
           * unreferenced, and the sweep is what deletes them.
           *
           * An unrecorded owner is unknown, not `'local'`. It is only safe to
           * assume otherwise where no cloud workspace could ever have been
           * imported — a deployment with no Supabase project at all — which is
           * also the population that most needs the sweep, since the on-device
           * vault is their only storage.
           */
          if (recorded ? recorded !== owner : isSupabaseConfigured()) return;

          const current = useXbarStore.getState();
          void sweepLocalFileVault(
            referencedVaultKeys(current.documents, current.expenseReceipts, current.salePacketBuilds),
            owner,
          );
        });
      },
      partialize: (state) =>
        selectPersistedState({
          horses: state.horses,
          documents: state.documents,
          intakeBatches: state.intakeBatches,
          ownershipRecords: state.ownershipRecords,
          auditEvents: state.auditEvents,
          salePacketBuilds: state.salePacketBuilds,
          buyerRoomEvents: state.buyerRoomEvents,
          expenseReceipts: state.expenseReceipts,
          ranchAssets: state.ranchAssets,
          subscription: state.subscription,
          roleWorkspaces: state.roleWorkspaces,
          salesLeads: state.salesLeads,
          sharedListings: state.sharedListings,
          sharedAccess: state.sharedAccess,
          workspaceMembers: state.workspaceMembers,
          workspaceInvitations: state.workspaceInvitations,
          workspaceProfile: state.workspaceProfile,
        }),
    },
  ),
);

const pendingRoleWorkspace = {
  role: 'Pending access' as const,
  label: 'Access pending',
  summary: 'Your ranch access must be verified before making changes.',
  primaryModules: [] as string[],
  permissions: [] as string[],
};

export function useCurrentRoleWorkspace() {
  return useXbarStore((state) => {
    const match = state.roleWorkspaces.find((workspace) => workspace.role === state.currentRole);
    return match ?? pendingRoleWorkspace;
  });
}

export function useHorseRecord(id?: string) {
  return useXbarStore((state) => state.horses.find((horse) => horse.id === id));
}

export function useCurrentRoleCapability(capability: RoleCapability) {
  return useXbarStore((state) => hasRoleCapability(state.currentRole, capability));
}

export function useWorkspaceReady() {
  return useXbarStore((state) => isWorkspaceSetup(state.workspaceProfile));
}

export function useWorkspaceHydrated() {
  const [hydrated, setHydrated] = useState(() => useXbarStore.persist.hasHydrated());

  useEffect(() => {
    const unsubscribeHydrate = useXbarStore.persist.onHydrate(() => setHydrated(false));
    const unsubscribeFinish = useXbarStore.persist.onFinishHydration(() => setHydrated(true));
    setHydrated(useXbarStore.persist.hasHydrated());

    return () => {
      unsubscribeHydrate();
      unsubscribeFinish();
    };
  }, []);

  return hydrated;
}
