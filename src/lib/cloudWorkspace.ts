import { hasMeaningfulWorkspace } from '@/lib/cloudSyncPolicy';
import { loadCompleteCloudRows } from '@/lib/cloudLoadPagination';
import { apiConfig, isRelationalCloudEnabled, isSnapshotFallbackEnabled, supabaseConfig } from '@/lib/platformConfig';
import { publicShareEventToBuyerRoomEvent, type PublicShareEventRow } from '@/lib/buyerDealRoom';
import {
  buildDocumentStoragePath,
  buildMediaStoragePath,
  explainUnopenableCloudDocument,
  isWorkspaceStorageKey,
} from '@/lib/documentStoragePath';
import { hasRoleCapability } from '@/lib/permissions';
import { createId, todayStamp } from '@/lib/xbarRuntime';
import { WORKSPACE_SCHEMA_VERSION, restorePersistedState, selectPersistedState } from '@/store/xbarStoreHelpers';
import { intakeIdentityChanged, type IntakeIdentity } from '@/store/xbarStoreLogic';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { isNavigableFileUrl } from '@/lib/navigableFileUrl';
import { openLocalFile } from '@/lib/localFileVault';
import { vaultOwnerId } from '@/lib/vaultOwner';
import { idsToRemove, type CloudDeletion, type RowRemoval } from '@/lib/cloudDeletionQueue';
import { changedRecords, mergeConcurrentFields, stableStringify } from '@/lib/relationalDiff';
import { baselineCloudSubscription, subscriptionFromCloudRow, withCloudSubscription } from '@/lib/cloudSubscription';
import type { Session } from '@supabase/supabase-js';
import type {
  DocumentRecord,
  BuyerRoomEvent,
  ExpenseReceipt,
  HorseRecord,
  IntakeBatch,
  OwnershipRecord,
  RanchAsset,
  SalesLead,
  SharedChannel,
  SharedListingRecord,
  SubscriptionProfile,
  UserRole,
  WorkspaceAccessRole,
  WorkspaceInvitationRecord,
  WorkspaceMemberRecord,
  WorkspaceProfile,
} from '@/types/xbar';

type CloudWorkspaceBackup = {
  app?: string;
  version?: number;
  exportedAt?: string;
  workspace?: {
    horses?: HorseRecord[];
    documents?: DocumentRecord[];
    intakeBatches?: IntakeBatch[];
    ownershipRecords?: OwnershipRecord[];
    expenseReceipts?: ExpenseReceipt[];
    ranchAssets?: RanchAsset[];
    subscription?: SubscriptionProfile;
    salesLeads?: SalesLead[];
    sharedListings?: SharedListingRecord[];
    workspaceMembers?: WorkspaceMemberRecord[];
    workspaceInvitations?: WorkspaceInvitationRecord[];
    workspaceProfile?: WorkspaceProfile;
  };
};

class WorkspaceSaveAccessError extends Error {}
class WorkspaceSaveConflictError extends WorkspaceSaveAccessError {}

type RelationalMirrorResult = {
  allowSnapshotFallback?: boolean;
  ok: boolean;
  message: string;
  workspaceId?: string;
  /*
   * Whether the DOCUMENTS upsert committed, which is not the same question as
   * whether the save succeeded.
   *
   * The relational save is a sequence of independent statements, not a
   * transaction: `documents` goes up, then six more tables. If a later one
   * fails, `ok` is false while those document rows are already committed and
   * already counted by `xbar_workspace_storage_bytes`. A caller holding a
   * reservation for those bytes has to release it anyway, or it counts them
   * twice -- once in the server total and once in its own staged figure.
   */
  documentsPersisted?: boolean;
  recoveryBackup?: CloudWorkspaceBackup;
};

export type CloudRecoveryContext = { userId: string; workspaceId: string | null; workspaceRole: WorkspaceAccessRole };

export type CloudSaveOptions = {
  /** Snapshot-only ranch pin, separate from its account-scoped UI/vault identity. */
  expectedRecoveryContext?: CloudRecoveryContext;
  /** Pin an autosave to the account and ranch that supplied its snapshot. */
  expectedContext?: { userId: string; workspaceId: string };
  /** Records a person deleted on this device; see `cloudDeletionQueue`. */
  deletions?: readonly CloudDeletion[];
  /**
   * Make the cloud match this device exactly, removing every row it lacks.
   * Only for an explicit "Push cloud" -- never for autosave or bootstrap.
   */
  replace?: boolean;
  /**
   * The copy this device last saved or loaded. Only records that differ from
   * it are written (see `relationalDiff`); without it, every record is.
   * Ignored by `replace`, which writes everything.
   */
  baseline?: unknown;
};

type CloudSaveResult = {
  ok: boolean;
  message: string;
  updatedAt?: string;
  recoveryContext?: CloudRecoveryContext;
  workspaceId?: string;
  /*
   * Whether the deletions sent with this save are now in the cloud copy every
   * device loads. Only then may a caller forget them: a relational save that
   * failed part-way may never have reached the table a deletion was for.
   */
  deletionsApplied?: boolean;
  /*
   * Not saved, but nothing to settle by hand either: the relational write
   * failed after the legacy snapshot landed, so the work is safe and the next
   * save simply tries again. A caller that would otherwise lock autosave on
   * `ok: false` keeps it running for this one.
   */
  retryable?: boolean;
  /*
   * Whether the RELATIONAL rows were written, which is not the same question as
   * `ok`. With the snapshot fallback enabled a rejected relational save still
   * reports success once the legacy snapshot lands, and callers that care about
   * what the database now holds -- the document capacity gate, which reads
   * `xbar_workspace_storage_bytes` -- cannot tell the two apart from `ok`.
   */
  relationalRowsPersisted?: boolean;
};

type WorkspaceAccessProfile = {
  workspaceId: string | null;
  workspaceRole: WorkspaceAccessRole;
  source: 'workspace-owner' | 'workspace-membership' | 'session';
  lookupFailed?: boolean;
};

type RelationalWorkspaceRow = {
  [key: string]: unknown;
  payload?: unknown;
  updated_at?: string | null;
};

const userRoles: UserRole[] = ['Admin', 'Ranch Manager', 'Owner', 'Medical Lead', 'Sales Lead'];

function normalizeWorkspaceRole(value: unknown): UserRole | null {
  return typeof value === 'string' && userRoles.includes(value as UserRole) ? (value as UserRole) : null;
}

function normalizeWorkspaceEmail(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function resolveSessionRole(session: Session): WorkspaceAccessRole {
  return (
    normalizeWorkspaceRole(session.user.app_metadata?.workspace_role) ??
    normalizeWorkspaceRole(session.user.app_metadata?.role) ??
    'Pending access'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function extractPayloadList<T>(rows: RelationalWorkspaceRow[] | null | undefined): T[] {
  return (rows ?? []).flatMap((row) => (isRecord(row.payload) ? [row.payload as T] : []));
}

function extractPayloadItem<T>(row: RelationalWorkspaceRow | null | undefined): T | undefined {
  return row && isRecord(row.payload) ? (row.payload as T) : undefined;
}

function pickNewestTimestamp(values: Array<string | null | undefined>) {
  return (
    values
      .filter((value): value is string => Boolean(value))
      .sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? ''
  );
}

function normalizeBackup(backup: unknown): CloudWorkspaceBackup | null {
  if (!backup || typeof backup !== 'object') {
    return null;
  }

  const payload = backup as CloudWorkspaceBackup;
  if (!payload.workspace || typeof payload.workspace !== 'object') {
    return null;
  }

  return payload;
}

async function getActiveSession() {
  const client = getSupabaseClient();
  if (!client) {
    return null;
  }

  const { data, error } = await client.auth.getSession();
  if (error) {
    throw error;
  }

  return data.session;
}

async function acceptPendingWorkspaceInvitation(session: Session) {
  const client = getSupabaseClient();
  if (!client || !session.user.email) {
    return null;
  }

  const normalizedEmail = normalizeWorkspaceEmail(session.user.email);
  if (!normalizedEmail) {
    return null;
  }

  const { data: invitation, error: invitationError } = await client
    .from('workspace_invitations')
    .select('workspace_id, invitation_id, role, email, payload')
    .eq('status', 'pending')
    .eq('email', normalizedEmail)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (invitationError || !invitation?.workspace_id) {
    return null;
  }

  // The server verifies the current confirmed email, locks the pending invite,
  // and applies its assigned role atomically. Client-selected roles are not
  // authorization, and two browser writes could leave a half-accepted invite.
  const { data: accepted, error } = await client.rpc('xbar_accept_workspace_invitation', {
    p_workspace_id: invitation.workspace_id,
    p_invitation_id: invitation.invitation_id,
  });
  const role = normalizeWorkspaceRole(accepted?.role);
  if (error || typeof accepted?.workspaceId !== 'string' || !role) {
    return null;
  }

  return {
    workspaceId: accepted.workspaceId,
    role,
  };
}

export async function loadWorkspaceAccessProfile(
  sessionOverride?: Session | null,
  options: { forEntitlements?: boolean } = {},
): Promise<WorkspaceAccessProfile> {
  const session = sessionOverride ?? (await getActiveSession());
  if (!session?.user) {
    return {
      workspaceId: null,
      workspaceRole: 'Pending access',
      source: 'session',
    };
  }

  if (!isRelationalCloudEnabled() && !options.forEntitlements) {
    // Refresh verified capabilities without changing the account-scoped vault
    // namespace used by snapshot-only builds, including on token refresh.
    const verified = await loadWorkspaceAccessProfile(session, { forEntitlements: true });
    return {
      workspaceId: null,
      workspaceRole: verified.workspaceRole,
      source: 'session',
      ...(verified.lookupFailed ? { lookupFailed: true } : {}),
    };
  }
  const readOnly = options.forEntitlements;

  const client = getSupabaseClient();
  if (!client) {
    return {
      workspaceId: null,
      workspaceRole: resolveSessionRole(session),
      source: 'session',
    };
  }

  const { data: ownedWorkspace, error: ownedWorkspaceError } = await client
    .from('workspaces')
    .select('id')
    .eq('owner_user_id', session.user.id)
    .eq('workspace_key', 'primary')
    .maybeSingle();

  if (ownedWorkspaceError) {
    return { workspaceId: null, workspaceRole: 'Pending access', source: 'session', lookupFailed: true };
  }

  if (!ownedWorkspaceError && ownedWorkspace?.id) {
    return {
      workspaceId: ownedWorkspace.id as string,
      workspaceRole: 'Admin',
      source: 'workspace-owner',
    };
  }

  // A billing read may resolve snapshot-only accounts, but must not accept an
  // invitation or change membership as a side effect of reading entitlements.
  const acceptedInvitation = readOnly ? null : await acceptPendingWorkspaceInvitation(session);
  if (acceptedInvitation?.workspaceId) {
    return {
      workspaceId: acceptedInvitation.workspaceId,
      workspaceRole: acceptedInvitation.role,
      source: 'workspace-membership',
    };
  }

  const { data: membership, error: membershipError } = await client
    .from('workspace_memberships')
    .select('workspace_id, role')
    .eq('user_id', session.user.id)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();

  if (!membershipError && membership?.workspace_id) {
    return {
      workspaceId: membership.workspace_id as string,
      workspaceRole: normalizeWorkspaceRole(membership.role) ?? 'Pending access',
      source: 'workspace-membership',
    };
  }

  return {
    workspaceId: null,
    workspaceRole: membershipError
      ? 'Pending access'
      : isRelationalCloudEnabled()
        ? 'Admin'
        : resolveSessionRole(session),
    source: 'session',
    lookupFailed: Boolean(membershipError),
  };
}

/*
 * Re-read just the subscription profile for one workspace.
 *
 * The billing screen polls this after a completed Stripe checkout: the page
 * comes back to /billing via a full navigation, and the only thing that can
 * tell it the payment landed is the row the webhook writes on
 * `checkout.session.completed`. It reads the same canonical columns as the
 * workspace backup load and maps through the same `subscriptionFromCloudRow`,
 * so a polled profile and a hydrated one can never disagree.
 *
 * A failed read is `ok: false`, never a stale profile: the poll treats unknown
 * as "not yet", and confirming from a read that errored would report a payment
 * the deployment cannot see.
 */
export async function refreshWorkspaceSubscriptionProfile(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<{ ok: true; profile: SubscriptionProfile | null } | { ok: false; message: string }> {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Supabase is not configured for this build.' };
  }
  if (!workspaceId) {
    return { ok: false, message: 'No cloud workspace is connected for this session.' };
  }

  const query = client
    .from('workspace_subscription_profiles')
    .select('tier, billing_state, monthly_rate, billing_period, payload, updated_at')
    .eq('workspace_id', workspaceId);
  if (signal) query.abortSignal(signal);
  const { data, error } = await query.maybeSingle();

  if (error) {
    return { ok: false, message: error.message };
  }

  // A row that has never been written is not an error; it is "not yet".
  return { ok: true, profile: data ? (subscriptionFromCloudRow(data) ?? null) : null };
}

export async function loadPublicBuyerRoomEventsFromCloud(): Promise<
  { ok: true; events: BuyerRoomEvent[] } | { ok: false; message: string }
> {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Cloud buyer activity is unavailable in this build.' };
  }

  try {
    const session = await getActiveSession();
    if (!session?.user) {
      return { ok: false, message: 'Sign in to refresh buyer activity from shared links.' };
    }

    const accessProfile = await loadWorkspaceAccessProfile(session);
    if (!accessProfile.workspaceId) {
      return { ok: false, message: 'No cloud workspace is connected for buyer activity.' };
    }

    const { data, error } = await client
      .from('public_share_events')
      .select('id, listing_id, horse_id, event_type, metadata, viewed_at, created_at')
      .eq('workspace_id', accessProfile.workspaceId)
      .order('viewed_at', { ascending: false })
      .limit(1000);

    if (error) {
      return { ok: false, message: error.message };
    }

    const events = ((data ?? []) as PublicShareEventRow[])
      .map(publicShareEventToBuyerRoomEvent)
      .filter((event): event is BuyerRoomEvent => Boolean(event));

    return { ok: true, events };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Unable to refresh buyer activity.',
    };
  }
}

export async function recordBuyerRoomSellerResponseInCloud(input: {
  replyToEventId: string;
  note: string;
}): Promise<
  | { ok: true; cloudAttempted: boolean; message: string; event?: BuyerRoomEvent }
  | { ok: false; cloudAttempted: true; message: string }
> {
  if (!input.replyToEventId.startsWith('public-share-')) {
    return { ok: true, cloudAttempted: false, message: 'Seller response recorded in the local buyer timeline.' };
  }

  const client = getSupabaseClient();
  if (!client) {
    return { ok: true, cloudAttempted: false, message: 'Seller response recorded in the local buyer timeline.' };
  }

  try {
    const session = await getActiveSession();
    if (!session?.user) {
      return { ok: true, cloudAttempted: false, message: 'Seller response recorded in the local buyer timeline.' };
    }

    const accessProfile = await loadWorkspaceAccessProfile(session);
    if (!accessProfile.workspaceId) {
      return { ok: true, cloudAttempted: false, message: 'Seller response recorded in the local buyer timeline.' };
    }

    const base = apiConfig.baseUrl ? apiConfig.baseUrl.replace(/\/$/, '') : '';
    const response = await fetch(`${base}/api/buyer/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        workspaceId: accessProfile.workspaceId,
        replyToEventId: input.replyToEventId,
        note: input.note,
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      event?: PublicShareEventRow;
    };
    if (!response.ok || !payload.ok) {
      return {
        ok: false,
        cloudAttempted: true,
        message: payload.message ?? 'The seller response could not be recorded in the cloud buyer timeline.',
      };
    }

    const event = payload.event ? (publicShareEventToBuyerRoomEvent(payload.event) ?? undefined) : undefined;
    return {
      ok: true,
      cloudAttempted: true,
      message: payload.message ?? 'Seller response recorded in the cloud buyer timeline.',
      event,
    };
  } catch (error) {
    return {
      ok: false,
      cloudAttempted: true,
      message:
        error instanceof Error
          ? error.message
          : 'The seller response could not be recorded in the cloud buyer timeline.',
    };
  }
}

async function ensurePrimaryWorkspace(session: Session, backup: CloudWorkspaceBackup, options: CloudSaveOptions) {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Supabase is not configured for this build.');
  }

  const profile = backup.workspace?.workspaceProfile;
  const updatedAt = backup.exportedAt ?? new Date().toISOString();
  const workspaceName = profile?.ranchName?.trim() || 'Primary Ranch';
  const businessName = profile?.businessName?.trim() || 'XBAR';

  // Match the workspace used by reads. A teammate must not bootstrap a new
  // personally owned ranch from the shared ranch's snapshot. Lookup failures
  // are not evidence that this account has no workspace.
  const { data: ownedWorkspace, error: ownedError } = await client
    .from('workspaces')
    .select('id')
    .eq('owner_user_id', session.user.id)
    .eq('workspace_key', 'primary')
    .maybeSingle();
  if (ownedError) throw new WorkspaceSaveAccessError(ownedError.message);

  let workspaceId = typeof ownedWorkspace?.id === 'string' ? ownedWorkspace.id : '';
  // The owner holds every Admin capability; a member is whatever their row says.
  let memberRole = 'Admin';
  if (!ownedWorkspace?.id) {
    const { data: memberships, error: membershipError } = await client
      .from('workspace_memberships')
      .select('workspace_id, role')
      .eq('user_id', session.user.id)
      .eq('status', 'active')
      .limit(2);
    if (membershipError) throw new WorkspaceSaveAccessError(membershipError.message);
    if ((memberships?.length ?? 0) > 1) {
      throw new WorkspaceSaveAccessError(
        'Multiple ranch memberships were found. Saving is paused until your ranch administrator resolves the active membership.',
      );
    }
    const membership = memberships?.[0];
    if (membership?.workspace_id) {
      /*
       * Staff save what their role may change (audit F04). The database decides
       * table by table (20261002120000_staff_write_policies.sql), and a save
       * writes only the records this device changed (relationalDiff), so a
       * Medical Lead's treatment reaches the cloud without the save touching
       * the sales or listing tables the role has no right to.
       */
      memberRole = typeof membership.role === 'string' ? membership.role : '';
      workspaceId = membership.workspace_id as string;
    } else if (
      backup.workspace?.workspaceMembers?.some(
        (member) =>
          member.source === 'Invite' &&
          normalizeWorkspaceEmail(member.email) === normalizeWorkspaceEmail(session.user.email),
      )
    ) {
      // A previously invited snapshot is not a request to create a personal ranch.
      throw new WorkspaceSaveAccessError(
        'Your shared ranch access could not be verified. Refresh your access before saving.',
      );
    }
  }

  if (options.expectedContext && workspaceId !== options.expectedContext.workspaceId) {
    throw new WorkspaceSaveAccessError(
      'Your active ranch changed before the save. No snapshot was written to the new ranch.',
    );
  }
  if (!workspaceId) {
    const { data: workspaceRow, error: workspaceError } = await client
      .from('workspaces')
      .upsert(
        {
          owner_user_id: session.user.id,
          workspace_key: 'primary',
          name: workspaceName,
          business_name: businessName,
          updated_at: updatedAt,
        },
        { onConflict: 'owner_user_id,workspace_key' },
      )
      .select('id')
      .single();

    if (workspaceError || !workspaceRow?.id) {
      throw new Error(workspaceError?.message ?? 'Unable to create the primary workspace record.');
    }

    workspaceId = workspaceRow.id as string;

    // This branch has established personal workspace ownership. Owner is the
    // client-access role, not the ranch administrator, and Starter has no
    // client seats. Do not derive this owner membership from session metadata.
    const membershipRole = 'Admin';
    const { error: membershipError } = await client.from('workspace_memberships').upsert(
      {
        workspace_id: workspaceId,
        user_id: session.user.id,
        email: normalizeWorkspaceEmail(session.user.email),
        display_name: session.user.user_metadata?.full_name ?? session.user.user_metadata?.name ?? membershipRole,
        role: membershipRole,
        status: 'active',
        payload: {
          id: `member-${normalizeWorkspaceEmail(session.user.email) || session.user.id}`,
          email: normalizeWorkspaceEmail(session.user.email),
          role: membershipRole,
          status: 'Active',
          joinedAt: updatedAt,
          source: 'Owner',
        },
        updated_at: updatedAt,
      },
      { onConflict: 'workspace_id,email' },
    );

    if (membershipError) {
      throw new Error(membershipError.message);
    }
  }

  const baselineProfile = options.replace ? undefined : normalizeBackup(options.baseline)?.workspace?.workspaceProfile;
  // A profile edit captured before a demotion must not be acknowledged by a
  // specialist save that is forbidden to write it. Keep the pending change local.
  if (memberRole !== 'Admin' && baselineProfile && stableStringify(profile) !== stableStringify(baselineProfile)) {
    throw new WorkspaceSaveAccessError(
      'Only a ranch administrator can save this pending profile change. It remains on this device.',
    );
  }
  // An unchanged profile is skipped for specialists without blocking their work.
  if (memberRole !== 'Admin') {
    return { workspaceId, role: memberRole };
  }
  if (baselineProfile && stableStringify(profile) === stableStringify(baselineProfile)) {
    return { workspaceId, role: memberRole };
  }
  const persistedProfile = await writeConcurrentRow({
    table: 'workspace_profiles',
    idColumn: 'workspace_id',
    workspaceId,
    baseline: baselineProfile,
    normalizeRemote: (payload) =>
      restorePersistedState({ ...normalizeBackup(options.baseline)?.workspace, workspaceProfile: payload })
        .workspaceProfile,
    overwrite: options.replace === true,
    row: {
      workspace_id: workspaceId,
      ranch_name: workspaceName,
      business_name: businessName,
      default_owner_name: profile?.defaultOwnerName ?? '',
      default_owner_entity: profile?.defaultOwnerEntity ?? '',
      ranch_manager_name: profile?.ranchManagerName ?? '',
      operations_email: profile?.operationsEmail ?? '',
      default_barn: profile?.defaultBarn ?? '',
      default_pasture: profile?.defaultPasture ?? '',
      payload: profile ?? {},
      updated_at: updatedAt,
    },
  });

  return { workspaceId, role: memberRole, persistedProfile };
}

// Canonical columns and payload must describe the same merged record.
const payloadColumns: Record<string, Record<string, string>> = {
  horses: {
    name: 'name',
    barn_name: 'barnName',
    segment: 'segment',
    status: 'status',
    registration_number: 'registrationNumber',
    owner_name: 'owner',
  },
  documents: {
    horse_id: 'horseId',
    title: 'title',
    document_type: 'type',
    source: 'source',
    state: 'state',
    confidence: 'confidence',
    duplicate_risk: 'duplicateRisk',
    size_bytes: 'fileSizeBytes',
  },
  intake_batches: { label: 'label', source: 'source', state: 'state', received_at: 'receivedAt' },
  ownership_records: {
    horse_id: 'horseId',
    legal_owner: 'legalOwner',
    transfer_status: 'transferStatus',
    compliance_deadline: 'complianceDeadline',
  },
  expense_receipts: {
    horse_id: 'horseId',
    title: 'title',
    category: 'category',
    vendor: 'vendor',
    amount: 'amount',
    receipt_date: 'receiptDate',
  },
  ranch_assets: { name: 'name', category: 'category', status: 'status', location: 'location', condition: 'condition' },
  sales_leads: {
    horse_id: 'horseId',
    lead_name: 'name',
    channel: 'channel',
    stage: 'stage',
    last_touch: 'lastTouch',
    next_follow_up: 'nextFollowUp',
  },
  shared_listings: {
    horse_id: 'horseId',
    share_path: 'sharePath',
    access_mode: 'accessMode',
    share_token: 'shareToken',
    token_issued_at: 'tokenIssuedAt',
    state: 'state',
    channels: 'channels',
  },
  workspace_profiles: {
    ranch_name: 'ranchName',
    business_name: 'businessName',
    default_owner_name: 'defaultOwnerName',
    default_owner_entity: 'defaultOwnerEntity',
    ranch_manager_name: 'ranchManagerName',
    operations_email: 'operationsEmail',
    default_barn: 'defaultBarn',
    default_pasture: 'defaultPasture',
  },
};

function restoreCloudState(raw: unknown) {
  return restorePersistedState(raw, { generateMissingSharingTokens: false });
}

// Normalize comparison defaults without replacing unknown raw fields or values.
function preserveRawFields(defaults: unknown, raw: unknown): unknown {
  if (!isRecord(defaults) || !isRecord(raw)) return raw;
  return Object.fromEntries(
    [...new Set([...Object.keys(defaults), ...Object.keys(raw)])].map((key) => [
      key,
      Object.prototype.hasOwnProperty.call(raw, key) ? preserveRawFields(defaults[key], raw[key]) : defaults[key],
    ]),
  );
}

// Conflicts were checked against the normalized comparison. Persist only that
// verified delta into the raw payload, without materializing unrelated defaults.
function applyComparedChanges(before: unknown, after: unknown, raw: unknown): unknown {
  if (stableStringify(before) === stableStringify(after)) return raw;
  if (!isRecord(before) || !isRecord(after)) return after;
  const result = isRecord(raw) ? { ...raw } : {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const value = applyComparedChanges(before[key], after[key], isRecord(raw) ? raw[key] : undefined);
    if (value === undefined) delete result[key];
    else Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return result;
}

async function writeConcurrentRow(params: {
  table: string;
  idColumn: string;
  workspaceId: string;
  row: Record<string, unknown>;
  baseline?: unknown;
  normalizeRemote?: (payload: unknown) => unknown;
  overwrite: boolean;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase is not configured for this build.');
  const { table, idColumn, workspaceId, row, baseline, overwrite } = params;
  const confirmed = (data: unknown) => isRecord(data) && data[idColumn] === row[idColumn];
  if (overwrite) {
    const { data, error } = await client
      .from(table)
      .upsert(row, { onConflict: idColumn === 'workspace_id' ? 'workspace_id' : `workspace_id,${idColumn}` })
      .select(idColumn)
      .single();
    if (error || !confirmed(data)) throw new Error(error?.message ?? `No ${table} row was saved.`);
    return row.payload;
  }
  const { data: remote, error: readError } = await client
    .from(table)
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq(idColumn, row[idColumn])
    .maybeSingle();
  if (readError) throw new WorkspaceSaveConflictError(`Cloud conflict check failed for ${table}: ${readError.message}`);
  if (!remote) {
    if (baseline)
      throw new WorkspaceSaveConflictError(
        `Cloud conflict: ${table} record was removed by another device. Your local change is retained.`,
      );
    const { data, error } = await client.from(table).insert(row).select(idColumn).single();
    if (error || !confirmed(data))
      throw new WorkspaceSaveConflictError(error?.message ?? `Cloud conflict: no ${table} record was inserted.`);
    return row.payload;
  }
  let payload: unknown;
  try {
    const restored = baseline && params.normalizeRemote ? params.normalizeRemote(remote.payload) : remote.payload;
    const comparison = preserveRawFields(restored, remote.payload);
    if (table === 'workspace_profiles' && isRecord(comparison) && isRecord(restored) && isRecord(remote.payload)) {
      for (const key of [
        'ranchName',
        'businessName',
        'defaultOwnerName',
        'defaultOwnerEntity',
        'ranchManagerName',
        'operationsEmail',
        'contactPhone',
        'website',
        'defaultBarn',
        'defaultPasture',
        'setupCompleteAt',
      ]) {
        const raw = remote.payload[key];
        if (typeof raw === 'string' && raw.trim() === restored[key]) comparison[key] = restored[key];
      }
    }
    const merged = mergeConcurrentFields(baseline, row.payload, comparison);
    payload = applyComparedChanges(comparison, merged, remote.payload);
  } catch (error) {
    throw new WorkspaceSaveConflictError(
      error instanceof Error ? error.message : 'Cloud conflict: the record changed.',
    );
  }
  if (!isRecord(payload) || !isRecord(remote.payload))
    throw new WorkspaceSaveConflictError(`Cloud conflict: invalid ${table} payload.`);
  if (stableStringify(payload) === stableStringify(remote.payload)) return remote.payload;
  const update: Record<string, unknown> = { ...row, payload };
  for (const [column, key] of Object.entries(payloadColumns[table] ?? {})) {
    const editedHere =
      !isRecord(baseline) ||
      !isRecord(row.payload) ||
      stableStringify(row.payload[key]) !== stableStringify(baseline[key]);
    update[column] = editedHere
      ? (payload[key] ?? row[column])
      : Object.prototype.hasOwnProperty.call(remote, column)
        ? remote[column]
        : payload[key];
  }
  if (table === 'shared_listings')
    update.published_at = payload.state === 'Live' ? (remote.published_at ?? row.updated_at) : null;
  if (table === 'documents') {
    const stateEdited = !isRecord(baseline) || (isRecord(row.payload) && row.payload.state !== baseline.state);
    // An explicit approval/revocation must update both review representations.
    // Ordinary edits must not clear (or overwrite) an independent server hold.
    if (stateEdited) update.needs_review = update.state !== 'Ready';
    else delete update.needs_review;
  }
  if (typeof remote.updated_at !== 'string')
    throw new WorkspaceSaveConflictError(`Cloud conflict: ${table} has no revision.`);
  // Both revision and payload are pinned: older writers may omit updated_at.
  let query = client
    .from(table)
    .update(update)
    .eq('workspace_id', workspaceId)
    .eq(idColumn, row[idColumn])
    .eq('updated_at', remote.updated_at)
    .eq('payload', JSON.stringify(remote.payload));
  if (table === 'documents' && 'needs_review' in update && typeof remote.needs_review === 'boolean')
    query = query.eq('needs_review', remote.needs_review);
  const { data, error } = await query.select(idColumn).maybeSingle();
  if (error || !confirmed(data))
    throw new WorkspaceSaveConflictError(
      error?.message ?? `Cloud conflict: ${table} changed while saving. Your local change is retained.`,
    );
  return payload;
}

function normalizationPreservesStoredFields(stored: unknown, normalized: unknown): boolean {
  if (isRecord(stored) && isRecord(normalized)) {
    return Object.keys(stored).every((key) => normalizationPreservesStoredFields(stored[key], normalized[key]));
  }
  return stableStringify(stored) === stableStringify(normalized);
}

const REPLACEMENT_BATCH_ROWS = 100;
const REPLACEMENT_BATCH_BYTES = 512 * 1024;

function* replacementBatches(rows: Record<string, unknown>[]) {
  const shapes = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    // PostgREST computes array columns before JSON drops undefined values.
    // Keep identical defined-column shapes together so omissions retain the
    // old single-row defaults/preservation semantics; explicit null stays null.
    const defined = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
    const shape = Object.keys(defined).sort().join(',');
    const group = shapes.get(shape) ?? [];
    group.push(defined);
    shapes.set(shape, group);
  }
  const encoder = new TextEncoder();
  for (const group of shapes.values()) {
    let batch: Record<string, unknown>[] = [];
    let bytes = 2;
    for (const row of group) {
      const rowBytes = encoder.encode(JSON.stringify(row)).byteLength + 1;
      if (batch.length && (batch.length >= REPLACEMENT_BATCH_ROWS || bytes + rowBytes > REPLACEMENT_BATCH_BYTES)) {
        yield batch;
        batch = [];
        bytes = 2;
      }
      batch.push(row);
      bytes += rowBytes;
    }
    if (batch.length) yield batch;
  }
}

async function verifyReplacementContext(expected: CloudRecoveryContext) {
  try {
    const session = await getActiveSession();
    const access =
      session?.user.id === expected.userId
        ? await loadWorkspaceAccessProfile(session, { forEntitlements: true })
        : null;
    if (
      !access ||
      access.lookupFailed ||
      access.workspaceId !== expected.workspaceId ||
      access.workspaceRole !== expected.workspaceRole
    ) {
      throw new Error('The account, ranch or permissions changed.');
    }
  } catch {
    throw new WorkspaceSaveAccessError(
      'Cloud replacement stopped because current account, ranch or permissions could not be verified. Earlier confirmed batches may have saved; your local copy is retained.',
    );
  }
}

async function replaceWorkspaceRows(params: {
  table:
    | 'horses'
    | 'documents'
    | 'intake_batches'
    | 'ownership_records'
    | 'expense_receipts'
    | 'ranch_assets'
    | 'sales_leads'
    | 'shared_listings';
  idColumn: string;
  workspaceId: string;
  rows: Record<string, unknown>[];
  removal: RowRemoval;
  baselineRecords?: { id?: unknown }[];
  overwrite?: boolean;
  overwriteContext?: CloudRecoveryContext;
  onPersisted?: (id: string, payload: unknown) => void;
  normalizeRemote?: (payload: unknown) => unknown;
}) {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Supabase is not configured for this build.');
  }

  const { table, idColumn, workspaceId, rows, removal } = params;
  const nextIds = new Set(rows.map((row) => String(row[idColumn])));
  if (
    params.overwrite &&
    (nextIds.size !== rows.length ||
      rows.some((row) => row.workspace_id !== workspaceId || typeof row[idColumn] !== 'string' || !row[idColumn]))
  ) {
    throw new WorkspaceSaveConflictError(
      'Cloud replacement incomplete: invalid or repeated record identities. Earlier tables may have saved; your local copy is retained.',
    );
  }

  // Only a Push cloud (`absent`) reads what the cloud holds; an ordinary save
  // deletes the ids a person deleted and nothing else -- see RowRemoval.
  let existingIds: string[] = [];
  if (removal.mode === 'absent') {
    if (params.overwriteContext) await verifyReplacementContext(params.overwriteContext);
    const { data: existingRows, error: existingError } = await loadCompleteCloudRows<Record<string, unknown>>({
      table,
      idColumn,
      readPage: (from, to) =>
        client
          .from(table)
          .select(`${idColumn},updated_at`, { count: 'exact' })
          .eq('workspace_id', workspaceId)
          .order(idColumn, { ascending: true })
          .range(from, to)
          .returns<Record<string, unknown>[]>(),
    });

    if (existingError) {
      throw new WorkspaceSaveConflictError(
        `Cloud replacement incomplete: ${existingError.message} Earlier confirmed batches may have saved; your local copy is retained.`,
      );
    }

    existingIds = ((existingRows ?? []) as unknown as Array<Record<string, unknown>>).map((row) =>
      String(row[idColumn] ?? ''),
    );
  }
  const staleIds = idsToRemove(removal, nextIds, existingIds);

  if (params.overwrite && params.overwriteContext) {
    for (const batch of replacementBatches(rows)) {
      await verifyReplacementContext(params.overwriteContext);
      const expected = new Map(batch.map((row) => [row[idColumn], row]));
      if (
        expected.size !== batch.length ||
        batch.some((row) => row.workspace_id !== workspaceId || typeof row[idColumn] !== 'string' || !row[idColumn])
      ) {
        throw new WorkspaceSaveConflictError(
          'Cloud replacement contains invalid or repeated record identities. Your local copy is retained.',
        );
      }
      const { data, error } = await client
        .from(table)
        .upsert(batch, { onConflict: `workspace_id,${idColumn}` })
        .select(`${idColumn},workspace_id,payload`);
      const confirmed = new Set<string>();
      if (!error && Array.isArray(data)) {
        for (const saved of data) {
          if (!isRecord(saved)) break;
          const requested = expected.get(saved[idColumn]);
          if (
            !requested ||
            saved.workspace_id !== workspaceId ||
            typeof saved[idColumn] !== 'string' ||
            confirmed.has(saved[idColumn]) ||
            stableStringify(saved.payload) !== stableStringify(requested.payload)
          )
            break;
          confirmed.add(saved[idColumn]);
        }
      }
      if (error || !Array.isArray(data) || data.length !== batch.length || confirmed.size !== batch.length) {
        throw new WorkspaceSaveConflictError(
          `Cloud replacement incomplete for ${table}: ${error?.message ?? 'not every requested record was confirmed'}. Earlier confirmed batches may have saved; your local copy is retained.`,
        );
      }
      // Overwrite payloads were verified unchanged. The recovery copy already
      // contains them; per-row merge callbacks would add quadratic copying.
    }
  } else {
    for (const row of rows) {
      const payload = await writeConcurrentRow({
        table,
        idColumn,
        workspaceId,
        row,
        baseline: params.baselineRecords?.find((record) => record.id === row[idColumn]),
        normalizeRemote: params.normalizeRemote,
        overwrite: params.overwrite === true,
      });
      params.onPersisted?.(String(row[idColumn]), payload);
    }
  }
  // Ordinary deletes also compare the version this device actually saw.
  // An explicit administrator replacement retains its separate whole-copy contract.
  for (const id of staleIds) {
    if (params.overwriteContext) await verifyReplacementContext(params.overwriteContext);
    const { data: remote, error: readError } = await client
      .from(table)
      .select('payload, updated_at')
      .eq('workspace_id', workspaceId)
      .eq(idColumn, id)
      .maybeSingle();
    if (readError)
      throw new WorkspaceSaveConflictError(`Cloud conflict check failed for ${table}: ${readError.message}`);
    if (!remote) continue;
    const baseline = params.baselineRecords?.find((record) => record.id === id);
    const normalizedRemote = params.normalizeRemote ? params.normalizeRemote(remote.payload) : remote.payload;
    if (
      !params.overwrite &&
      (!baseline ||
        !normalizationPreservesStoredFields(remote.payload, normalizedRemote) ||
        stableStringify(params.normalizeRemote ? params.normalizeRemote(baseline) : baseline) !==
          stableStringify(normalizedRemote))
    ) {
      throw new WorkspaceSaveConflictError(
        `Cloud conflict: ${table} changed before deletion. The remote record was preserved.`,
      );
    }
    const { data, error } = await client
      .from(table)
      .delete()
      .eq('workspace_id', workspaceId)
      .eq(idColumn, id)
      .eq('updated_at', remote.updated_at)
      .eq('payload', JSON.stringify(remote.payload))
      .select(idColumn)
      .maybeSingle();
    if (error || !isRecord(data) || data[idColumn] !== id)
      throw new WorkspaceSaveConflictError(error?.message ?? `Cloud conflict: no ${table} deletion was confirmed.`);
  }
}

async function saveWorkspaceSnapshotToCloud(
  backup: unknown,
  session: Session,
  updatedAt: string,
  workspaceId?: string,
) {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Supabase is not configured for this build.' } as const;
  }

  const { error } = await client.from(supabaseConfig.workspaceTable).upsert(
    {
      user_id: session.user.id,
      workspace_key: 'primary',
      payload:
        isRecord(backup) && workspaceId
          ? {
              ...backup,
              cloudWorkspaceId: workspaceId,
              cloudUserId: session.user.id,
              snapshotPurpose: 'device-recovery',
            }
          : backup,
      updated_at: updatedAt,
    },
    { onConflict: 'user_id,workspace_key' },
  );

  if (error) {
    return { ok: false, message: error.message } as const;
  }

  return {
    ok: true,
    message: 'Legacy snapshot backup updated.',
    updatedAt,
  } as const;
}

async function saveWorkspaceBackupToRelationalCloud(
  backup: unknown,
  session: Session,
  options: CloudSaveOptions,
): Promise<RelationalMirrorResult> {
  const source = normalizeBackup(backup);
  if (!source) {
    return {
      ok: false,
      message: 'Workspace backup payload is missing the normalized mirror data.',
    };
  }

  // True only after every requested document write is confirmed. A partial
  // replacement keeps reservations conservative until retry; later-table
  // failure after complete document writes still reports their persistence.
  let documentsPersisted = false;

  try {
    // Persisted workspace data is JSON, and Safari 13 does not expose structuredClone.
    // Clone inside the guarded path before any write; never mutate the caller's snapshot.
    let normalized: CloudWorkspaceBackup;
    try {
      const copy = normalizeBackup(JSON.parse(JSON.stringify(source)));
      if (!copy) throw new Error('Invalid workspace shape');
      normalized = copy;
    } catch {
      throw new WorkspaceSaveAccessError(
        'The workspace snapshot could not be serialized safely. No cloud records were changed.',
      );
    }
    const { workspaceId, role, persistedProfile } = await ensurePrimaryWorkspace(session, normalized, options);
    // Push cloud deletes every cloud record this device lacks. That is the
    // ranch administrator's call, never a staff save's.
    if (options.replace && role !== 'Admin') {
      throw new WorkspaceSaveAccessError(
        'Only a ranch administrator can replace the cloud copy. Your changes are still on this device.',
      );
    }
    const updatedAt = normalized.exportedAt ?? new Date().toISOString();
    const workspace = normalized.workspace ?? {};
    if (isRecord(persistedProfile)) workspace.workspaceProfile = persistedProfile as unknown as WorkspaceProfile;
    const recoveryWorkspace = workspace as unknown as Record<string, unknown>;
    const capture = (slice: string) => (id: string, payload: unknown) => {
      const records = recoveryWorkspace[slice];
      if (Array.isArray(records))
        recoveryWorkspace[slice] = records.map((record) => (isRecord(record) && record.id === id ? payload : record));
    };
    // Only what changed since this device's last saved or loaded copy is
    // written, so an older copy never rewrites rows another device has since
    // saved (see relationalDiff). A replace writes everything.
    const baseline = options.replace ? undefined : (normalizeBackup(options.baseline)?.workspace ?? undefined);
    const changed = <T extends { id?: unknown }>(current: T[] | undefined, before: T[] | undefined) =>
      changedRecords(current ?? [], baseline ? (before ?? []) : undefined);
    const normalizeRemote = (slice: string) => (payload: unknown) => {
      if (!baseline || !isRecord(payload)) return payload;
      const before = (baseline as unknown as Record<string, unknown>)[slice];
      const records = Array.isArray(before)
        ? before.map((record) => (isRecord(record) && record.id === payload.id ? payload : record))
        : [payload];
      const normalized = restoreCloudState({ ...baseline, [slice]: records }) as unknown as Record<string, unknown>;
      const restored = normalized[slice];
      return Array.isArray(restored)
        ? restored.find((record) => isRecord(record) && record.id === payload.id)
        : payload;
    };
    const deletions = options.deletions ?? [];
    const removal = (table: string): RowRemoval =>
      options.replace
        ? { mode: 'absent' }
        : {
            mode: 'listed',
            ids: deletions.filter((entry) => entry.table === table).map((entry) => entry.id),
          };

    // Access changes use explicit cloud operations. An old ranch snapshot must
    // never re-create members or reopen accepted/revoked invitations.

    await replaceWorkspaceRows({
      table: 'horses',
      onPersisted: capture('horses'),
      normalizeRemote: normalizeRemote('horses'),
      baselineRecords: baseline?.horses,
      overwrite: options.replace === true,
      overwriteContext: options.replace ? { userId: session.user.id, workspaceId, workspaceRole: 'Admin' } : undefined,
      idColumn: 'horse_id',
      removal: removal('horses'),
      workspaceId,
      rows: changed(workspace.horses, baseline?.horses).map((horse) => ({
        workspace_id: workspaceId,
        horse_id: horse.id,
        name: horse.name,
        barn_name: horse.barnName,
        segment: horse.segment,
        status: horse.status,
        registration_number: horse.registrationNumber,
        owner_name: horse.owner,
        payload: horse,
        updated_at: updatedAt,
      })),
    });

    await replaceWorkspaceRows({
      table: 'documents',
      onPersisted: capture('documents'),
      normalizeRemote: normalizeRemote('documents'),
      baselineRecords: baseline?.documents,
      overwrite: options.replace === true,
      overwriteContext: options.replace ? { userId: session.user.id, workspaceId, workspaceRole: 'Admin' } : undefined,
      idColumn: 'document_id',
      removal: removal('documents'),
      workspaceId,
      rows: changed(workspace.documents, baseline?.documents).map((document) => ({
        workspace_id: workspaceId,
        document_id: document.id,
        horse_id: document.horseId ?? '',
        title: document.title,
        document_type: document.type,
        source: document.source,
        state: document.state,
        needs_review: document.state !== 'Ready',
        confidence: document.confidence,
        duplicate_risk: document.duplicateRisk,
        // Persist the upload size so the server-side storage-limit trigger and
        // xbar_workspace_storage_bytes count this direct-to-Storage upload path,
        // not just the API-generated documents. Zero when the file was never
        // sized (e.g. metadata-only rows).
        size_bytes: document.fileSizeBytes ?? 0,
        payload: document,
        updated_at: updatedAt,
      })),
    });

    documentsPersisted = true;

    await replaceWorkspaceRows({
      table: 'intake_batches',
      onPersisted: capture('intakeBatches'),
      normalizeRemote: normalizeRemote('intakeBatches'),
      baselineRecords: baseline?.intakeBatches,
      overwrite: options.replace === true,
      overwriteContext: options.replace ? { userId: session.user.id, workspaceId, workspaceRole: 'Admin' } : undefined,
      idColumn: 'intake_batch_id',
      removal: removal('intake_batches'),
      workspaceId,
      rows: changed(workspace.intakeBatches, baseline?.intakeBatches).map((batch) => ({
        workspace_id: workspaceId,
        intake_batch_id: batch.id,
        label: batch.label,
        source: batch.source,
        state: batch.state,
        received_at: batch.receivedAt,
        payload: batch,
        updated_at: updatedAt,
      })),
    });

    await replaceWorkspaceRows({
      table: 'ownership_records',
      onPersisted: capture('ownershipRecords'),
      normalizeRemote: normalizeRemote('ownershipRecords'),
      baselineRecords: baseline?.ownershipRecords,
      overwrite: options.replace === true,
      overwriteContext: options.replace ? { userId: session.user.id, workspaceId, workspaceRole: 'Admin' } : undefined,
      idColumn: 'ownership_record_id',
      removal: removal('ownership_records'),
      workspaceId,
      rows: changed(workspace.ownershipRecords, baseline?.ownershipRecords).map((record) => ({
        workspace_id: workspaceId,
        ownership_record_id: record.id,
        horse_id: record.horseId,
        legal_owner: record.legalOwner,
        transfer_status: record.transferStatus,
        compliance_deadline: record.complianceDeadline,
        payload: record,
        updated_at: updatedAt,
      })),
    });

    await replaceWorkspaceRows({
      table: 'expense_receipts',
      onPersisted: capture('expenseReceipts'),
      normalizeRemote: normalizeRemote('expenseReceipts'),
      baselineRecords: baseline?.expenseReceipts,
      overwrite: options.replace === true,
      overwriteContext: options.replace ? { userId: session.user.id, workspaceId, workspaceRole: 'Admin' } : undefined,
      idColumn: 'receipt_id',
      removal: removal('expense_receipts'),
      workspaceId,
      rows: changed(workspace.expenseReceipts, baseline?.expenseReceipts).map((receipt) => ({
        workspace_id: workspaceId,
        receipt_id: receipt.id,
        horse_id: receipt.horseId ?? '',
        title: receipt.title,
        category: receipt.category,
        vendor: receipt.vendor,
        amount: receipt.amount,
        receipt_date: receipt.receiptDate,
        payload: receipt,
        updated_at: updatedAt,
      })),
    });

    await replaceWorkspaceRows({
      table: 'ranch_assets',
      onPersisted: capture('ranchAssets'),
      normalizeRemote: normalizeRemote('ranchAssets'),
      baselineRecords: baseline?.ranchAssets,
      overwrite: options.replace === true,
      overwriteContext: options.replace ? { userId: session.user.id, workspaceId, workspaceRole: 'Admin' } : undefined,
      idColumn: 'asset_id',
      removal: removal('ranch_assets'),
      workspaceId,
      rows: changed(workspace.ranchAssets, baseline?.ranchAssets).map((asset) => ({
        workspace_id: workspaceId,
        asset_id: asset.id,
        name: asset.name,
        category: asset.category,
        status: asset.status,
        location: asset.location,
        condition: asset.condition,
        payload: asset,
        updated_at: updatedAt,
      })),
    });

    await replaceWorkspaceRows({
      table: 'sales_leads',
      onPersisted: capture('salesLeads'),
      normalizeRemote: normalizeRemote('salesLeads'),
      baselineRecords: baseline?.salesLeads,
      overwrite: options.replace === true,
      overwriteContext: options.replace ? { userId: session.user.id, workspaceId, workspaceRole: 'Admin' } : undefined,
      idColumn: 'lead_id',
      removal: removal('sales_leads'),
      workspaceId,
      rows: changed(workspace.salesLeads, baseline?.salesLeads).map((lead) => ({
        workspace_id: workspaceId,
        lead_id: lead.id,
        horse_id: lead.horseId,
        lead_name: lead.name,
        channel: lead.channel,
        stage: lead.stage,
        last_touch: lead.lastTouch,
        next_follow_up: lead.nextFollowUp ?? '',
        payload: lead,
        updated_at: updatedAt,
      })),
    });

    await replaceWorkspaceRows({
      table: 'shared_listings',
      onPersisted: capture('sharedListings'),
      normalizeRemote: normalizeRemote('sharedListings'),
      baselineRecords: baseline?.sharedListings,
      overwrite: options.replace === true,
      overwriteContext: options.replace ? { userId: session.user.id, workspaceId, workspaceRole: 'Admin' } : undefined,
      idColumn: 'listing_id',
      removal: removal('shared_listings'),
      workspaceId,
      rows: changed(workspace.sharedListings, baseline?.sharedListings).map((listing) => ({
        workspace_id: workspaceId,
        listing_id: listing.id,
        horse_id: listing.horseId,
        share_path: listing.sharePath,
        access_mode: listing.accessMode,
        share_token: listing.shareToken,
        token_issued_at: listing.tokenIssuedAt || updatedAt,
        published_at: listing.state === 'Live' ? updatedAt : null,
        state: listing.state,
        channels: listing.channels,
        payload: listing,
        updated_at: updatedAt,
      })),
    });

    return {
      ok: true,
      message: 'Relational workspace updated.',
      workspaceId,
      recoveryBackup: normalized,
      documentsPersisted,
    };
  } catch (error) {
    return {
      ok: false,
      message:
        options.replace && !(error instanceof WorkspaceSaveAccessError)
          ? `Cloud replacement incomplete: ${error instanceof Error ? error.message : 'The request failed.'} Earlier confirmed writes may have saved; your local copy is retained.`
          : error instanceof Error
            ? error.message
            : 'Unable to update the relational workspace.',
      allowSnapshotFallback: !options.replace && !(error instanceof WorkspaceSaveAccessError),
      documentsPersisted,
    };
  }
}

async function loadWorkspaceBackupFromRelationalCloud(session: Session, expectedWorkspaceId?: string) {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Supabase is not configured for this build.' } as const;
  }

  // A record read must not accept an invitation or treat failed identity lookup as absence.
  const accessProfile = await loadWorkspaceAccessProfile(session, { forEntitlements: true });
  if (accessProfile.lookupFailed)
    return {
      ok: false,
      incomplete: true,
      message: 'Cloud load incomplete: workspace access could not be verified. Your local records are unchanged.',
    } as const;
  if (!accessProfile.workspaceId) {
    return { ok: false, message: 'No relational workspace exists for this account yet.' } as const;
  }

  const workspaceId = accessProfile.workspaceId;
  if (expectedWorkspaceId !== undefined && workspaceId !== expectedWorkspaceId) {
    return {
      ok: false,
      message: 'Your active ranch changed before refresh. Local records were kept unchanged.',
    } as const;
  }
  const readTable = (table: string, idColumn: string, columns = 'payload, updated_at') =>
    loadCompleteCloudRows<RelationalWorkspaceRow>({
      table,
      idColumn,
      readPage: (from, to) =>
        client
          .from(table)
          .select(`${idColumn}, ${columns}`, { count: 'exact' })
          .eq('workspace_id', workspaceId)
          .order(idColumn, { ascending: true })
          .range(from, to)
          .returns<RelationalWorkspaceRow[]>(),
    });
  const [
    membershipsResult,
    invitationsResult,
    horsesResult,
    documentsResult,
    intakeBatchesResult,
    ownershipRecordsResult,
    expenseReceiptsResult,
    ranchAssetsResult,
    salesLeadsResult,
    sharedListingsResult,
    subscriptionResult,
    profileResult,
  ] = await Promise.all([
    readTable('workspace_memberships', 'id', 'email, role, status, payload, updated_at'),
    readTable('workspace_invitations', 'invitation_id'),
    readTable('horses', 'horse_id'),
    readTable('documents', 'document_id'),
    readTable('intake_batches', 'intake_batch_id'),
    readTable('ownership_records', 'ownership_record_id'),
    readTable('expense_receipts', 'receipt_id'),
    readTable('ranch_assets', 'asset_id'),
    readTable('sales_leads', 'lead_id'),
    readTable('shared_listings', 'listing_id'),
    client
      .from('workspace_subscription_profiles')
      .select('tier, billing_state, monthly_rate, billing_period, payload, updated_at')
      .eq('workspace_id', workspaceId)
      .maybeSingle(),
    client.from('workspace_profiles').select('payload, updated_at').eq('workspace_id', workspaceId).maybeSingle(),
  ]);

  const errors = [
    membershipsResult.error,
    invitationsResult.error,
    horsesResult.error,
    documentsResult.error,
    intakeBatchesResult.error,
    ownershipRecordsResult.error,
    expenseReceiptsResult.error,
    ranchAssetsResult.error,
    salesLeadsResult.error,
    sharedListingsResult.error,
    subscriptionResult.error,
    profileResult.error,
  ].filter(Boolean);

  if (errors.length) {
    return {
      ok: false,
      incomplete: true,
      message: errors[0]?.message ?? 'Cloud load incomplete: unable to read all relational workspace data.',
    } as const;
  }

  if (profileResult.data && !isRecord(profileResult.data.payload))
    return {
      ok: false,
      incomplete: true,
      message: 'Cloud load incomplete: the stored ranch profile is invalid. Your local records are unchanged.',
    } as const;
  if (
    membershipsResult.data?.some(
      (row) => !isRecord(row.payload) || typeof row.payload.joinedAt !== 'string' || !row.payload.joinedAt.trim(),
    ) ||
    invitationsResult.data?.some(
      (row) => !isRecord(row.payload) || typeof row.payload.invitedAt !== 'string' || !row.payload.invitedAt.trim(),
    )
  )
    return {
      ok: false,
      incomplete: true,
      message:
        'Cloud load incomplete: a stored membership or invitation is missing its original date. Your local records are unchanged.',
    } as const;
  if (
    sharedListingsResult.data?.some((row) => {
      const payload = row.payload;
      return (
        !isRecord(payload) ||
        ((payload.accessMode ?? 'Private Token') === 'Private Token' &&
          payload.state !== 'Archived' &&
          (typeof payload.shareToken !== 'string' || !payload.shareToken.trim()))
      );
    })
  )
    return {
      ok: false,
      incomplete: true,
      message:
        'Cloud load incomplete: a private listing is missing its persisted token and needs explicit repair. Your local records are unchanged.',
    } as const;
  for (const [result, idColumn] of [
    [invitationsResult, 'invitation_id'],
    [horsesResult, 'horse_id'],
    [documentsResult, 'document_id'],
    [intakeBatchesResult, 'intake_batch_id'],
    [ownershipRecordsResult, 'ownership_record_id'],
    [expenseReceiptsResult, 'receipt_id'],
    [ranchAssetsResult, 'asset_id'],
    [salesLeadsResult, 'lead_id'],
    [sharedListingsResult, 'listing_id'],
  ] as const) {
    if (
      result.data?.some(
        (row) =>
          !isRecord(row.payload) ||
          typeof row.payload.id !== 'string' ||
          !row.payload.id ||
          row.payload.id !== row[idColumn],
      )
    )
      return {
        ok: false,
        incomplete: true,
        message:
          'Cloud load incomplete: a stored record payload or identity is invalid. Your local records are unchanged.',
      } as const;
  }
  const backup: CloudWorkspaceBackup = {
    app: 'XBAR',
    // The constant, never a literal: this was hardcoded 8 and would have gone
    // on claiming 8 the moment the schema moved, so a cloud snapshot would
    // import as already-current and skip the very normalization the bump
    // exists to run.
    version: WORKSPACE_SCHEMA_VERSION,
    exportedAt: pickNewestTimestamp([
      ...(membershipsResult.data ?? []).map((row) => row.updated_at),
      ...(invitationsResult.data ?? []).map((row) => row.updated_at),
      ...(horsesResult.data ?? []).map((row) => row.updated_at),
      ...(documentsResult.data ?? []).map((row) => row.updated_at),
      ...(intakeBatchesResult.data ?? []).map((row) => row.updated_at),
      ...(ownershipRecordsResult.data ?? []).map((row) => row.updated_at),
      ...(expenseReceiptsResult.data ?? []).map((row) => row.updated_at),
      ...(ranchAssetsResult.data ?? []).map((row) => row.updated_at),
      ...(salesLeadsResult.data ?? []).map((row) => row.updated_at),
      ...(sharedListingsResult.data ?? []).map((row) => row.updated_at),
      subscriptionResult.data?.updated_at,
      profileResult.data?.updated_at,
    ]),
    workspace: {
      workspaceMembers: (membershipsResult.data ?? []).map((row) => {
        // Payload and original joining date were verified before normalization.
        const payload = row.payload as Record<string, unknown>;
        return {
          ...payload,
          id: typeof payload.id === 'string' && payload.id.trim() ? payload.id : row.id,
        } as unknown as WorkspaceMemberRecord;
      }),
      workspaceInvitations: extractPayloadList<WorkspaceInvitationRecord>(invitationsResult.data),
      horses: extractPayloadList<HorseRecord>(horsesResult.data),
      documents: extractPayloadList<DocumentRecord>(documentsResult.data),
      intakeBatches: extractPayloadList<IntakeBatch>(intakeBatchesResult.data),
      ownershipRecords: extractPayloadList<OwnershipRecord>(ownershipRecordsResult.data),
      expenseReceipts: extractPayloadList<ExpenseReceipt>(expenseReceiptsResult.data),
      ranchAssets: extractPayloadList<RanchAsset>(ranchAssetsResult.data),
      salesLeads: extractPayloadList<SalesLead>(salesLeadsResult.data),
      sharedListings: extractPayloadList<SharedListingRecord>(sharedListingsResult.data),
      subscription: subscriptionFromCloudRow(subscriptionResult.data),
      workspaceProfile: extractPayloadItem<WorkspaceProfile>(profileResult.data),
    },
  };

  // Billing metadata and a blank profile do not prove that ranch records exist.
  const hasWorkspaceData = hasMeaningfulWorkspace(backup);

  const authoritativeSubscription = subscriptionFromCloudRow(subscriptionResult.data) ?? baselineCloudSubscription();
  const authoritative = withCloudSubscription(backup, authoritativeSubscription);
  try {
    const normalized = {
      ...authoritative,
      workspace: selectPersistedState(restoreCloudState(authoritative.workspace)),
    };
    for (const key of [
      'workspaceMembers',
      'workspaceInvitations',
      'horses',
      'documents',
      'intakeBatches',
      'ownershipRecords',
      'expenseReceipts',
      'ranchAssets',
      'salesLeads',
      'sharedListings',
    ] as const) {
      const sourceCount = backup.workspace?.[key]?.length ?? 0;
      const derivedOwner =
        key === 'workspaceMembers' &&
        sourceCount === 0 &&
        accessProfile.source === 'workspace-owner' &&
        normalized.workspace.workspaceMembers.length === 1 &&
        normalized.workspace.workspaceMembers[0].source === 'Owner';
      if (!derivedOwner && normalized.workspace[key].length !== sourceCount)
        return {
          ok: false,
          incomplete: true,
          message: `Cloud load incomplete: ${key} could not be restored without changing its record count. Your local records are unchanged.`,
        } as const;
    }
    return {
      ok: true,
      source: 'relational',
      authoritativeEmpty: !hasWorkspaceData,
      workspaceId,
      backup: normalized,
      authoritativeSubscription,
      updatedAt: backup.exportedAt ?? '',
    } as const;
  } catch {
    return {
      ok: false,
      incomplete: true,
      message: 'Cloud load incomplete: a stored record could not be restored. Your local records are unchanged.',
    } as const;
  }
}

export async function saveWorkspaceBackupToCloud(
  backup: unknown,
  options: CloudSaveOptions = {},
): Promise<CloudSaveResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Supabase is not configured for this build.' };
  }

  const session = await getActiveSession();
  if (!session?.user) {
    return { ok: false, message: 'Sign in before syncing this workspace.' };
  }

  if (options.expectedContext && session.user.id !== options.expectedContext.userId) {
    return { ok: false, message: 'Your account changed before the save. Your changes remain on this device.' };
  }

  const updatedAt = new Date().toISOString();
  if (isRelationalCloudEnabled()) {
    const relational = await saveWorkspaceBackupToRelationalCloud(backup, session, options);
    if (relational.ok) {
      if (isSnapshotFallbackEnabled()) {
        const snapshot = await saveWorkspaceSnapshotToCloud(
          relational.recoveryBackup ?? backup,
          session,
          updatedAt,
          relational.workspaceId,
        );
        return {
          ok: true,
          message: snapshot.ok
            ? 'Cloud sync complete. Relational workspace updated.'
            : `Relational workspace updated, but snapshot backup failed: ${snapshot.message}`,
          updatedAt,
          workspaceId: relational.workspaceId,
          relationalRowsPersisted: relational.documentsPersisted === true,
          deletionsApplied: true,
        };
      }

      return {
        ok: true,
        message: 'Cloud sync complete. Relational workspace updated.',
        updatedAt,
        workspaceId: relational.workspaceId,
        relationalRowsPersisted: relational.documentsPersisted === true,
        deletionsApplied: true,
      };
    }

    if (!isSnapshotFallbackEnabled() || relational.allowSnapshotFallback === false) {
      return {
        relationalRowsPersisted: relational.documentsPersisted === true,
        ok: false,
        message: relational.message,
        updatedAt,
      };
    }

    const snapshot = await saveWorkspaceSnapshotToCloud(backup, session, updatedAt);
    if (snapshot.ok) {
      /*
       * NOT a success. The snapshot is a safety copy, but every device loads
       * the RELATIONAL tables first (`loadWorkspaceBackupFromCloud`), and those
       * are what this save failed to write -- part-way, possibly: the tables go
       * up one statement at a time. Reporting `ok` here told the rancher the
       * ranch was saved while the next device to open it loaded the older, or
       * half-written, relational copy. It is reported as failed so autosave
       * keeps the change and retries, and the snapshot is mentioned so nobody
       * thinks the work is gone.
       *
       * `relationalRowsPersisted` is the DOCUMENTS question, not the `ok`
       * question, and on this path the answer is usually no: nothing a caller
       * reads from `documents` has moved.
       *
       * Usually, but not always. The relational save is a sequence of
       * statements rather than a transaction, so the documents upsert can
       * commit and a later table still fail. Those rows are then in the
       * database and in `xbar_workspace_storage_bytes`, and a reservation held
       * for them counts the same bytes twice -- refusing uploads that fit.
       * Asserting `false` here would cause exactly that, so the flag is
       * forwarded rather than assumed either way.
       */
      return {
        ok: false,
        retryable: true,
        message: `Cloud save incomplete: ${relational.message} A backup copy was saved; your changes stay on this device and will retry.`,
        updatedAt,
        relationalRowsPersisted: relational.documentsPersisted === true,
      };
    }

    return {
      ok: false,
      message: `${relational.message} ${snapshot.message}`.trim(),
      updatedAt,
      relationalRowsPersisted: relational.documentsPersisted === true,
    };
  }

  const snapshotAccess = await loadWorkspaceAccessProfile(session, { forEntitlements: true });
  if (
    snapshotAccess.lookupFailed ||
    (options.expectedContext && !options.expectedContext.workspaceId && !options.expectedRecoveryContext) ||
    (options.expectedContext?.workspaceId && snapshotAccess.workspaceId !== options.expectedContext.workspaceId) ||
    (options.expectedRecoveryContext &&
      (options.expectedRecoveryContext.userId !== session.user.id ||
        options.expectedRecoveryContext.workspaceId !== snapshotAccess.workspaceId ||
        options.expectedRecoveryContext.workspaceRole !== snapshotAccess.workspaceRole)) ||
    (await getActiveSession())?.user.id !== session.user.id
  ) {
    return {
      ok: false,
      message: 'The current account and ranch could not be verified. No recovery snapshot was written.',
    };
  }
  const snapshot = await saveWorkspaceSnapshotToCloud(
    backup,
    session,
    updatedAt,
    snapshotAccess.workspaceId ?? undefined,
  );
  if (!snapshot.ok) {
    return { ok: false, message: snapshot.message, updatedAt };
  }

  // Snapshot-only builds store the whole workspace as one document, so the
  // device's copy -- deletions and all -- is what was written.
  return {
    ok: true,
    message: 'Cloud sync complete. Legacy snapshot updated.',
    updatedAt,
    deletionsApplied: true,
    recoveryContext: {
      userId: session.user.id,
      workspaceId: snapshotAccess.workspaceId,
      workspaceRole: snapshotAccess.workspaceRole,
    },
  };
}

export async function loadWorkspaceBackupFromCloud(
  options: {
    requireAuthoritative?: boolean;
    expectedContext?: { userId: string; workspaceId: string };
  } = {},
) {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Supabase is not configured for this build.' } as const;
  }

  const session = await getActiveSession();
  if (!session?.user) {
    return { ok: false, message: 'Sign in before pulling cloud data.' } as const;
  }

  if (options.expectedContext && options.expectedContext.userId !== session.user.id) {
    return { ok: false, message: 'Your account changed before refresh. Local records were kept unchanged.' } as const;
  }
  if (options.requireAuthoritative && !isRelationalCloudEnabled()) {
    return { ok: false, message: 'Authoritative ranch refresh is unavailable in snapshot-only mode.' } as const;
  }

  let relationalError: { ok: false; message: string; incomplete?: boolean } | undefined;
  if (isRelationalCloudEnabled()) {
    const relational = await loadWorkspaceBackupFromRelationalCloud(session, options.expectedContext?.workspaceId);
    if (relational.ok) {
      return relational;
    }

    relationalError = relational;
  }

  // A snapshot preserves ranch records, not the authority to grant a plan.
  // It can still say Starter after an operator grant, or paid after cancellation.
  // Read the same canonical row as relational loading before trusting either.
  const access = await loadWorkspaceAccessProfile(session, { forEntitlements: true });
  if (access.lookupFailed) {
    return {
      ok: false,
      message: 'The cloud workspace could not be verified. Your local records are unchanged.',
    } as const;
  }
  if (options.expectedContext && access.workspaceId !== options.expectedContext.workspaceId) {
    return {
      ok: false,
      message: 'Your active ranch changed before refresh. Local records were kept unchanged.',
    } as const;
  }
  // Legacy snapshot-only accounts may not own a relational workspace yet.
  // Their records still load, with baseline access rather than a snapshot grant.
  const subscription = access.workspaceId
    ? await refreshWorkspaceSubscriptionProfile(access.workspaceId)
    : { ok: true as const, profile: null };
  if (!subscription.ok) return subscription;
  const authoritativeSubscription = subscription.profile ?? baselineCloudSubscription();

  // Entitlement reads are independent of record availability. A missing or
  // unreadable snapshot must not leave a stale grant or cancellation in place.
  if (relationalError && (relationalError.incomplete || options.requireAuthoritative || !isSnapshotFallbackEnabled())) {
    return { ...relationalError, authoritativeSubscription } as const;
  }

  const { data, error } = await client
    .from(supabaseConfig.workspaceTable)
    .select('payload, updated_at')
    .eq('user_id', session.user.id)
    .eq('workspace_key', 'primary')
    .maybeSingle();

  const currentSession = await getActiveSession();
  const currentAccess =
    currentSession?.user.id === session.user.id
      ? await loadWorkspaceAccessProfile(currentSession, { forEntitlements: true })
      : null;
  if (
    !currentAccess ||
    currentAccess.lookupFailed ||
    currentAccess.workspaceId !== access.workspaceId ||
    currentAccess.workspaceRole !== access.workspaceRole
  ) {
    return {
      ok: false,
      message: 'Your account or ranch changed while loading the recovery snapshot. Local records were kept unchanged.',
    } as const;
  }

  const recoveryContext: CloudRecoveryContext = {
    userId: session.user.id,
    workspaceId: access.workspaceId,
    workspaceRole: access.workspaceRole,
  };

  if (error) {
    return { ok: false, message: error.message, authoritativeSubscription, recoveryContext } as const;
  }

  if (!data?.payload) {
    return {
      ok: false,
      // A failed relational read is not proof that the ranch is empty. Keep
      // reconciliation locked rather than inviting an automatic local push.
      message: relationalError?.message ?? 'No cloud workspace has been saved for this account yet.',
      authoritativeSubscription,
      recoveryContext,
    } as const;
  }

  const recovery = isRecord(data.payload) ? data.payload : {};
  const boundUser = recovery.cloudUserId;
  const boundWorkspace = recovery.cloudWorkspaceId;
  // An account-level recovery copy is not proof that it belongs to the ranch
  // currently selected. Unbound legacy copies remain usable only while the
  // account has no resolved relational ranch; never guess that association.
  if (
    (boundUser !== undefined && boundUser !== session.user.id) ||
    (access.workspaceId
      ? boundUser !== session.user.id || boundWorkspace !== access.workspaceId
      : boundWorkspace !== undefined)
  ) {
    return {
      ok: false,
      message:
        'This recovery snapshot cannot be verified for the current account and ranch. Local records were kept unchanged.',
      authoritativeSubscription,
      recoveryContext,
    } as const;
  }
  return {
    ok: true,
    source: 'snapshot',
    recoveryContext,
    backup: withCloudSubscription(data.payload, authoritativeSubscription),
    authoritativeSubscription,
    updatedAt: typeof data.updated_at === 'string' ? data.updated_at : '',
  } as const;
}

export async function uploadMediaAssetToCloud(params: { file: File; horseId: string; target: IntakeIdentity }) {
  const client = getSupabaseClient();
  if (!client) {
    return null;
  }

  const session = await getActiveSession();
  if (!session?.user) {
    return null;
  }

  // Workspace first, like documents: the storage policy grants a photo to the
  // members of the workspace named by its first segment, and to no one else.
  // The earlier uploader-first key made a photo readable through any gallery
  // that listed its path -- and a gallery is something an owner can edit.
  //
  // The workspace is the one the batch started in (resolved once by the
  // caller, not re-queried per file), and the file is written only while the
  // same account is still signed in: a photo must never be filed under a ranch
  // the uploader has just switched away from.
  const { target } = params;
  if (!isWorkspaceStorageKey(target.workspaceId) || session.user.id !== target.userId) {
    return null;
  }
  const path = buildMediaStoragePath({
    workspaceId: target.workspaceId,
    horseId: params.horseId,
    objectId: createId('media'),
    originalFileName: params.file.name,
  });
  if (!path) {
    return null;
  }
  const { data, error } = await client.storage.from(supabaseConfig.mediaBucket).upload(path, params.file, {
    upsert: false,
    contentType: params.file.type || undefined,
  });

  if (error) {
    throw error;
  }
  if (data?.path !== path) throw new Error('Photo storage did not confirm the original file.');

  // The horse-media bucket is private, so there is deliberately no public URL
  // here. Callers persist `storagePath` and every render resolves a
  // short-lived signed URL via getHorseMediaSignedUrl (workspace members) or
  // the token-gated buyer media endpoint (shared listings).
  return {
    storagePath: path,
  };
}

/**
 * How long a signed horse-media URL stays valid, in seconds.
 *
 * Fifteen minutes covers an in-app browsing session; the URL is re-resolved on
 * every render, so a stale link never lingers. Buyer-facing links minted by
 * the server for shared listings use their own (longer) TTL defined next to
 * that endpoint.
 */
export const HORSE_MEDIA_SIGNED_URL_TTL_SECONDS = 15 * 60;

/**
 * Mint a short-lived signed URL for a horse-media object.
 *
 * The caller must be signed in and a member of the workspace the object's
 * path is filed under (its first segment); the storage policy enforces it. Returns null when the client is unavailable, the
 * session is missing, or storage refuses -- the render layer treats null as
 * "no image" and shows its fallback, never a broken link.
 */
export async function getHorseMediaSignedUrl(
  storagePath: string,
  expiresInSeconds: number = HORSE_MEDIA_SIGNED_URL_TTL_SECONDS,
): Promise<string | null> {
  const client = getSupabaseClient();
  if (!client) {
    return null;
  }

  const session = await getActiveSession();
  if (!session?.user) {
    return null;
  }

  const { data, error } = await client.storage
    .from(supabaseConfig.mediaBucket)
    .createSignedUrl(storagePath, expiresInSeconds);

  if (error || !data?.signedUrl) {
    return null;
  }

  return data.signedUrl;
}

/**
 * Put a document's bytes where the whole ranch can reach them.
 *
 * Keyed to the WORKSPACE, not to the person uploading. It used to be keyed to
 * `session.user.id`, and since `horse-documents` is a private bucket whose
 * policy compares that first segment against membership, every teammate saw the
 * document listed and was refused when they opened it. The object path and the
 * `documents` row now answer to the same workspace.
 *
 * When no workspace resolves -- a build with cloud sync off, a session whose
 * membership has not loaded, a signed-out tab -- this returns `null` rather than
 * writing the file somewhere unreadable. The caller reads `null` as "the cloud
 * did not take this file" and keeps the bytes on the device, which is a file the
 * customer still has rather than one nobody can open.
 */
export async function uploadDocumentAssetToCloud(params: {
  /** A staged document uses the same immutable key even if the upload response is lost. */
  documentId?: string;
  reconcile?: boolean;
  onChecking?: () => void;
  file: File;
  horseId?: string;
  /*
   * Who this upload is FOR, captured by the caller before its batch began.
   *
   * This function resolves the destination from the LIVE session, which is the
   * right thing for a one-off upload and the wrong thing inside a long intake:
   * another tab can sign a different account in while files and OCR are still
   * in flight, and then these bytes -- one customer's Coggins, registration
   * papers, vet records -- are written under the REPLACEMENT workspace's
   * prefix, where that workspace's members can read them.
   *
   * The intake's own identity check catches the switch at commit time, but by
   * then the object exists. It stops the row, not the file. So the caller says
   * whose upload this is and it is refused rather than misfiled, which leaves
   * nothing to clean up afterwards: a refusal returns null, the same as any
   * other failed upload, and the file stays on the device as metadata only.
   *
   * Omit both to keep the old behaviour for callers with no batch to belong to.
   */
  expectedIdentity?: IntakeIdentity;
}) {
  const client = getSupabaseClient();
  if (!client) {
    return null;
  }

  const session = await getActiveSession();
  if (!session?.user) {
    return null;
  }

  const accessProfile = await loadWorkspaceAccessProfile(session, params.documentId ? { forEntitlements: true } : {});
  if (
    params.documentId &&
    (!params.expectedIdentity || !hasRoleCapability(accessProfile.workspaceRole, 'uploadDocuments'))
  )
    return null;
  if (
    params.expectedIdentity &&
    intakeIdentityChanged(params.expectedIdentity, {
      userId: session.user.id ?? '',
      workspaceId: accessProfile.workspaceId ?? '',
    })
  ) {
    return null;
  }

  const path = buildDocumentStoragePath({
    workspaceId: accessProfile.workspaceId,
    horseId: params.horseId,
    objectId: params.documentId ?? createId('document'),
    originalFileName: params.file.name,
  });
  if (!path) {
    return null;
  }

  // Read through Storage with the current session, never through the local vault,
  // a thumbnail or a cached signed URL. Compare small slices to bound phone memory.
  const verify = async (): Promise<'verified' | 'missing' | 'unconfirmed'> => {
    if ((await getActiveSession())?.user.id !== session.user.id) return 'unconfirmed';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const { data, error } = await client.storage
        .from(supabaseConfig.documentBucket)
        .download(path, {}, { cache: 'no-store', signal: controller.signal });
      if (error) {
        const status = String((error as { statusCode?: unknown }).statusCode ?? '');
        return status === '404' || (status === '400' && /object not found/i.test(error.message))
          ? 'missing'
          : 'unconfirmed';
      }
      if (!data || !data.size || data.size !== params.file.size) return 'unconfirmed';
      const chunk = 256 * 1024;
      for (let offset = 0; offset < data.size; offset += chunk) {
        const original = new Uint8Array(await params.file.slice(offset, offset + chunk).arrayBuffer());
        const retrieved = new Uint8Array(await data.slice(offset, offset + chunk).arrayBuffer());
        if (original.length !== retrieved.length || original.some((value, index) => value !== retrieved[index]))
          return 'unconfirmed';
      }
      return (await getActiveSession())?.user.id === session.user.id ? 'verified' : 'unconfirmed';
    } finally {
      clearTimeout(timer);
    }
  };
  if (params.reconcile) {
    const status = await verify();
    if (status === 'verified') return { storagePath: path };
    // A timeout, permission error or different file is not proof of absence.
    if (status !== 'missing' || (await getActiveSession())?.user.id !== session.user.id) return null;
  }
  const { data, error } = await client.storage.from(supabaseConfig.documentBucket).upload(path, params.file, {
    upsert: false,
    contentType: params.file.type || undefined,
  });

  if (error) {
    throw error;
  }
  if (data?.path !== path) throw new Error('Document storage did not confirm the original file.');

  if (params.documentId) {
    params.onChecking?.();
    if ((await verify()) !== 'verified') return null;
  }

  return {
    storagePath: path,
  };
}

/**
 * Read the database's authoritative total for objects charged to this
 * workspace. The RPC is security-definer and resolves membership server-side;
 * callers must not fall back to a cached subscription total when it cannot be
 * read, because doing so can upload bytes that the documents trigger rejects.
 */
export async function loadWorkspaceStorageBytes(): Promise<number> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Cloud storage usage is unavailable.');
  }

  const session = await getActiveSession();
  if (!session?.user) {
    throw new Error('Sign in again before uploading documents.');
  }

  const accessProfile = await loadWorkspaceAccessProfile(session);
  if (!accessProfile.workspaceId) {
    throw new Error('Finish workspace setup before uploading documents.');
  }

  const { data, error } = await client.rpc('xbar_workspace_storage_bytes', {
    p_workspace_id: accessProfile.workspaceId,
  });
  if (error) throw error;

  const bytes = typeof data === 'number' ? data : Number(data);
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new Error('Cloud storage usage returned an invalid value.');
  }
  return bytes;
}

export type UploadedRecordReference = { id: string; storagePath: string };

/** Read the exact references ordinary autosave must persist. Never performs a
 * second write, adopts another ranch, or accepts a recovery snapshot as proof. */
export async function confirmUploadedRecordReferences(params: {
  identity: IntakeIdentity;
  kind: 'documents' | 'photos';
  records: UploadedRecordReference[];
}): Promise<boolean> {
  const { identity, kind, records } = params;
  if (!identity.userId || !isWorkspaceStorageKey(identity.workspaceId) || !records.length) return false;
  if (records.some((record) => !record.id || !record.storagePath.startsWith(`${identity.workspaceId.toLowerCase()}/`)))
    return false;
  const client = getSupabaseClient();
  if (!client) return false;
  const timeout = new AbortController();
  let expire: (value: false) => void = () => {};
  const expired = new Promise<false>((resolve) => {
    expire = resolve;
  });
  const timer = setTimeout(() => {
    timeout.abort();
    expire(false);
  }, 5000);
  try {
    const read = async () => {
      const session = await getActiveSession();
      if (session?.user.id !== identity.userId) return false;
      const access = await loadWorkspaceAccessProfile(session, { forEntitlements: true });
      if (access.lookupFailed || access.workspaceId !== identity.workspaceId) return false;
      const table = kind === 'documents' ? 'documents' : 'horses';
      const idColumn = kind === 'documents' ? 'document_id' : 'horse_id';
      for (let start = 0; start < records.length; start += 50) {
        const expected = records.slice(start, start + 50);
        const { data, error } = await client
          .from(table)
          .select(`${idColumn}, payload`)
          .eq('workspace_id', identity.workspaceId)
          .in(idColumn, [...new Set(expected.map((record) => record.id))])
          .abortSignal(timeout.signal);
        if (error || !Array.isArray(data)) return false;
        if (
          !expected.every((record) =>
            data.some((row) => {
              const values: Record<string, unknown> = row;
              if (values[idColumn] !== record.id || !isRecord(values.payload)) return false;
              if (kind === 'documents') return values.payload.storagePath === record.storagePath;
              return (
                Array.isArray(values.payload.gallery) &&
                values.payload.gallery.some(
                  (asset: unknown) =>
                    isRecord(asset) && asset.storagePath === record.storagePath && asset.status !== 'Archived',
                )
              );
            }),
          )
        )
          return false;
      }
      return (await getActiveSession())?.user.id === identity.userId;
    };
    return await Promise.race([read(), expired]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Give ordinary autosave its debounce window, then distinguish verified rows
 * from pending work. Retrying this read cannot re-upload or duplicate bytes. */
export async function waitForUploadedRecordReferences(params: Parameters<typeof confirmUploadedRecordReferences>[0]) {
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 1600));
      if (await confirmUploadedRecordReferences(params)) return true;
      // Each bounded confirmation verifies account/ranch access itself. An
      // extra auth read here can stall outside that deadline and never return
      // the pending result for records and originals already retained.
    }
    return false;
  } catch {
    // The file/reference is already retained. A failed confirmation must not
    // turn it into a failed intake that invites uploading the bytes twice.
    return false;
  }
}

/**
 * Resolve a record to something the browser can open.
 *
 * The on-device vault is consulted before cloud storage, and deliberately so:
 * a file kept locally needs no session, no network and no signed URL, so
 * checking it first is both faster and the only branch that works for the
 * workspaces this product says it supports. `release` is present only for those
 * — an object URL holds the blob in memory until it is revoked.
 */
export async function getDocumentAccessUrl(
  document: Pick<DocumentRecord, 'fileUrl' | 'storagePath' | 'localFileKey'>,
): Promise<
  | {
      ok: true;
      url: string;
      release?: () => void;
      /**
       * False when the file must be downloaded rather than rendered in a tab.
       * Absent for cloud URLs, which are served from Supabase's origin and
       * cannot reach this app's storage whatever their type.
       */
      inlineSafe?: boolean;
      fileName?: string;
    }
  | { ok: false; message: string }
> {
  const directFileUrl = document.fileUrl?.trim();
  if (directFileUrl) {
    /*
     * The scheme is checked HERE, at the point the string leaves the record.
     *
     * `fileUrl` is workspace data, and workspace data can arrive in an imported
     * backup. `openStoredFile` assigns this to a same-origin `about:blank`, so
     * a `javascript:` URL in a backup runs with this app's origin and reads the
     * vault. Refusing at the source means every caller is covered, including
     * ones added later that never think about it.
     */
    if (!isNavigableFileUrl(directFileUrl)) {
      return {
        ok: false,
        message: 'This document points at an address this app will not open. Re-upload the file to fix the record.',
      } as const;
    }

    return {
      ok: true,
      url: directFileUrl,
    } as const;
  }

  if (document.localFileKey) {
    const handle = await openLocalFile(document.localFileKey, vaultOwnerId());
    if (handle) {
      return {
        ok: true,
        url: handle.url,
        release: handle.release,
        // Carried through so the caller downloads rather than navigating. The
        // url is already inert either way; this is what stops a blank tab.
        inlineSafe: handle.inlineSafe,
        fileName: handle.name,
      } as const;
    }
    if (!document.storagePath) {
      return {
        ok: false,
        message: 'This file was saved on a different device or browser, and is not stored on this one.',
      } as const;
    }
  }

  if (!document.storagePath) {
    return {
      ok: false,
      message: 'This document does not have a stored file attached yet.',
    } as const;
  }

  const client = getSupabaseClient();
  if (!client) {
    return {
      ok: false,
      message: 'Cloud storage is not configured for this build.',
    } as const;
  }

  const session = await getActiveSession();
  if (!session?.user) {
    return {
      ok: false,
      message: 'Sign in to open files stored in cloud storage.',
    } as const;
  }

  const { data, error } = await client.storage
    .from(supabaseConfig.documentBucket)
    .createSignedUrl(document.storagePath, 60 * 5);
  if (error || !data?.signedUrl) {
    // A refusal here is usually not a broken link. Documents uploaded before
    // shared storage sit under the uploader's own id, so a teammate sees the
    // record and is turned away at the file -- and "Object not found" tells
    // them nothing they can act on. The workspace is only looked up on this
    // path, so a normal open still costs one request.
    const accessProfile = await loadWorkspaceAccessProfile(session);
    const legacyExplanation = explainUnopenableCloudDocument({
      storagePath: document.storagePath,
      viewerUserId: session.user.id,
      workspaceId: accessProfile.workspaceId,
      refusalStatus: (error as { status?: number } | null)?.status,
    });
    return {
      ok: false,
      message: legacyExplanation ?? error?.message ?? 'Unable to generate a secure file link for this document.',
    } as const;
  }

  return {
    ok: true,
    url: data.signedUrl,
  } as const;
}

async function getCloudWorkspaceContext() {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, message: 'Supabase is not configured for this build.' } as const;
  }

  const session = await getActiveSession();
  if (!session?.user) {
    return { ok: false, message: 'Sign in before changing cloud workspace access.' } as const;
  }

  const accessProfile = await loadWorkspaceAccessProfile(session);
  if (!accessProfile.workspaceId) {
    return { ok: false, message: 'No cloud workspace is connected to this account yet.' } as const;
  }

  return {
    ok: true,
    client,
    session,
    workspaceId: accessProfile.workspaceId,
  } as const;
}

export async function createWorkspaceInvitationInCloud(invitation: WorkspaceInvitationRecord) {
  const context = await getCloudWorkspaceContext();
  if (!context.ok) {
    return context;
  }

  const { error } = await context.client.from('workspace_invitations').insert({
    workspace_id: context.workspaceId,
    invitation_id: invitation.id,
    email: normalizeWorkspaceEmail(invitation.email),
    role: invitation.role,
    status: invitation.status.toLowerCase(),
    invited_by_user_id: context.session.user.id,
    payload: invitation,
    updated_at: invitation.invitedAt,
  });

  if (error) {
    return { ok: false, message: error.message } as const;
  }

  return { ok: true, message: 'Workspace invitation saved to cloud.' } as const;
}

export async function revokeWorkspaceInvitationInCloud(invitationId: string, acceptedAt?: string) {
  const context = await getCloudWorkspaceContext();
  if (!context.ok) {
    return context;
  }

  const nextStatus = acceptedAt ? 'accepted' : 'revoked';
  const { data: existing, error: existingError } = await context.client
    .from('workspace_invitations')
    .select('payload')
    .eq('workspace_id', context.workspaceId)
    .eq('invitation_id', invitationId)
    .maybeSingle();

  if (existingError || !existing?.payload) {
    return { ok: false, message: existingError?.message ?? 'Invite not found in cloud workspace.' } as const;
  }

  const payload =
    existing.payload && typeof existing.payload === 'object'
      ? {
          ...(existing.payload as Record<string, unknown>),
          status: acceptedAt ? 'Accepted' : 'Revoked',
          ...(acceptedAt ? { acceptedAt } : { revokedAt: new Date().toISOString() }),
        }
      : existing.payload;

  const { error } = await context.client
    .from('workspace_invitations')
    .update({
      status: nextStatus,
      payload,
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_id', context.workspaceId)
    .eq('invitation_id', invitationId);

  if (error) {
    return { ok: false, message: error.message } as const;
  }

  return {
    ok: true,
    message: acceptedAt ? 'Workspace invite accepted in cloud.' : 'Workspace invite revoked in cloud.',
  } as const;
}

export async function removeWorkspaceMemberFromCloud(member: WorkspaceMemberRecord) {
  const context = await getCloudWorkspaceContext();
  if (!context.ok) {
    return context;
  }

  const normalizedEmail = normalizeWorkspaceEmail(member.email);
  const { error } = await context.client
    .from('workspace_memberships')
    .delete()
    .eq('workspace_id', context.workspaceId)
    .eq('email', normalizedEmail);

  if (error) {
    return { ok: false, message: error.message } as const;
  }

  return { ok: true, message: 'Workspace member removed from cloud.' } as const;
}

export async function upsertSharedListingInCloud(
  listing: SharedListingRecord,
  contextAtStart: { previous?: SharedListingRecord; expectedIdentity: IntakeIdentity },
) {
  const context = await getCloudWorkspaceContext();
  if (!context.ok) {
    return context;
  }

  if (
    intakeIdentityChanged(contextAtStart.expectedIdentity, {
      userId: context.session.user.id,
      workspaceId: context.workspaceId,
    }) ||
    (contextAtStart.previous && contextAtStart.previous.id !== listing.id)
  )
    return {
      ok: false,
      message: 'The account, workspace or listing changed. Reload before changing buyer access.',
    } as const;

  try {
    // Use the same field merge and atomic revision/payload comparison as
    // autosave. Explicit access actions must not restore another tab's token,
    // overwrite its restrictions, or recreate a deleted listing.
    const normalizeListing = (payload: unknown) => restoreCloudState({ sharedListings: [payload] }).sharedListings[0];
    const saved = await writeConcurrentRow({
      table: 'shared_listings',
      idColumn: 'listing_id',
      workspaceId: context.workspaceId,
      baseline: contextAtStart.previous,
      normalizeRemote: normalizeListing,
      overwrite: false,
      row: {
        workspace_id: context.workspaceId,
        listing_id: listing.id,
        horse_id: listing.horseId,
        share_path: listing.sharePath,
        access_mode: listing.accessMode,
        share_token: listing.shareToken,
        token_issued_at: listing.tokenIssuedAt || new Date().toISOString(),
        published_at: listing.state === 'Live' ? new Date().toISOString() : null,
        state: listing.state,
        channels: listing.channels,
        payload: listing,
        updated_at: new Date().toISOString(),
      },
    });
    return { ok: true, message: 'Shared listing saved to cloud.', listing: normalizeListing(saved) } as const;
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Shared listing could not be saved.',
    } as const;
  }
}

export async function updateSharedListingChannelsInCloud(params: {
  listing: SharedListingRecord;
  channel: SharedChannel;
  expectedIdentity: IntakeIdentity;
  state?: SharedListingRecord['state'];
}) {
  const payload = params.listing;
  const nextListing: SharedListingRecord = {
    ...payload,
    channels: payload.channels.includes(params.channel) ? payload.channels : [...payload.channels, params.channel],
    state: params.state ?? (payload.state === 'Draft' ? 'Live' : payload.state),
    lastSharedAt: todayStamp(),
    updatedAt: todayStamp(),
  };

  return upsertSharedListingInCloud(nextListing, { previous: payload, expectedIdentity: params.expectedIdentity });
}
