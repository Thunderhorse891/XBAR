import type { WorkspaceSetupCloudStatus } from './workspaceSetupGate';
import type { CloudRecoveryContext } from './cloudWorkspace';

export type WorkspaceWriteContext = {
  status: WorkspaceSetupCloudStatus;
  session: { user: { id: string } } | null;
  workspaceId: string;
  autosaveReady: boolean;
  autosaveUnlocked: boolean;
  workspaceRole: string;
  recoveryContext?: CloudRecoveryContext;
};

// This is a device-write guard, not server authorization. A known, settled
// ranch can still accept offline edits; an unresolved identity/conflict cannot.
export function workspaceWriteBlockReason(cloud: WorkspaceWriteContext, recordsOwner: string): string | null {
  if (cloud.status === 'loading') return 'Please wait while XBAR checks this device’s ranch access.';
  if (!cloud.session)
    return cloud.status === 'signed-in'
      ? 'Ranch access is not verified. Open Settings or sign in again before adding records.'
      : null;
  if (cloud.workspaceRole === 'Pending access') return 'Please wait while XBAR verifies your ranch permissions.';
  const recovery = cloud.recoveryContext;
  const verifiedRecovery =
    !cloud.workspaceId &&
    recovery?.userId === cloud.session.user.id &&
    // The verified loader explicitly returns null for a legacy account-only
    // snapshot. A missing context/scope is still unresolved first setup.
    (recovery.workspaceId === null || Boolean(recovery.workspaceId)) &&
    recovery.workspaceRole === cloud.workspaceRole &&
    recovery.workspaceRole !== 'Pending access';
  if (!cloud.workspaceId && !verifiedRecovery)
    return 'Finish ranch setup before adding records. If setup already finished, open Settings to check the cloud connection.';
  if (!cloud.autosaveReady) return 'Please wait while XBAR checks this device’s records against your ranch.';
  // Snapshot recovery uses the account's vault namespace. A settled local
  // promotion may still have files left to move; that must not stop records
  // which reconciliation already acknowledged from continuing to save.
  const expectedOwner = verifiedRecovery ? `account:${cloud.session.user.id}` : cloud.workspaceId;
  if (!cloud.autosaveUnlocked || (recordsOwner !== expectedOwner && recordsOwner !== 'local'))
    return 'New records and uploads are paused because this device’s ranch records are not connected to cloud saving. Existing work is unchanged. Open Settings to review the connection before adding more.';
  return null;
}
