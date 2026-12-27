import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { XbarMark } from '@/components/BrandMark';
import { readRecordsOwner } from '@/lib/recordsOwner';
import { workspaceWriteBlockReason } from '@/lib/workspaceWriteGate';
import { useCloudStore } from '@/store/useCloudStore';
import { useWorkspaceHydrated, useWorkspaceReady } from '@/store/useXbarStore';
import '@/routes/cleanEntryExperience.css';

export function RequireWorkspaceWrites({ children }: { children: ReactNode }) {
  const cloud = useCloudStore();
  const location = useLocation();
  const hydrated = useWorkspaceHydrated();
  const hasProfile = useWorkspaceReady();
  const owner = readRecordsOwner();
  const reason = workspaceWriteBlockReason(cloud, owner);
  // Settings normally stays available for recovery. A known foreign copy
  // must never reach the layout, including its header and sync controls.
  if (
    cloud.session &&
    owner &&
    owner !== 'local' &&
    owner !== (cloud.workspaceId || `account:${cloud.session.user.id}`)
  ) {
    if (!cloud.autosaveReady || cloud.status === 'loading') {
      return <main className="app-loading-shell">Checking ranch connection...</main>;
    }
    return (
      <main className="clean-entry-shell">
        <section className="clean-auth-card" aria-labelledby="owner-check-title">
          <XbarMark tone="mono" />
          <h1 id="owner-check-title">Check the ranch account</h1>
          <p role="alert">
            This device has records for a different ranch. Sign in with the account that saved them or open this account
            on a separate device.
          </p>
          <button
            type="button"
            className="clean-primary-button"
            onClick={async () => {
              const result = await cloud.signOut();
              if (!result.ok) window.alert(result.message);
            }}
          >
            Sign out
          </button>
        </section>
      </main>
    );
  }
  // Keep the existing recovery/export and account controls reachable. Store
  // action guards and the drawer's submit guard protect writes on these routes.
  if (!reason || location.pathname === '/settings' || location.pathname === '/billing') return <>{children}</>;
  // An empty account has no ranch role yet. The outer write guard must
  // route a confirmed first sign-in to setup before it can require that role.
  // Never mount the editing layout to get to setup.
  if (
    location.pathname === '/' &&
    hydrated &&
    !hasProfile &&
    cloud.status === 'signed-in' &&
    cloud.session &&
    cloud.workspaceReady &&
    !cloud.workspaceId &&
    (!cloud.recoveryContext ||
      (cloud.recoveryContext.userId === cloud.session.user.id &&
        cloud.recoveryContext.workspaceId === null &&
        cloud.recoveryContext.workspaceRole === cloud.workspaceRole)) &&
    cloud.autosaveReady &&
    cloud.autosaveUnlocked &&
    !cloud.syncConflict &&
    cloud.syncState === 'idle'
  ) {
    return <Navigate to="/setup" replace />;
  }
  const pending = cloud.status === 'loading' || (Boolean(cloud.session) && !cloud.autosaveReady);
  return (
    <main className="clean-entry-shell">
      <section className="clean-auth-card" aria-labelledby="ranch-connection-title">
        <XbarMark tone="mono" />
        <h1 id="ranch-connection-title">
          {pending ? 'Checking ranch connection' : 'Connect your ranch before adding records'}
        </h1>
        <p role={pending ? 'status' : 'alert'}>{reason}</p>
        <p>Opening Settings does not replace or upload records. Review both copies before choosing a sync action.</p>
        <div className="clean-action-stack">
          {!cloud.workspaceId && !pending && !cloud.syncConflict && cloud.syncState !== 'error' ? (
            <Link className="clean-primary-button" to="/setup">
              Finish ranch setup
            </Link>
          ) : null}
          <Link className="clean-secondary-button" to="/settings">
            Open Settings
          </Link>
          <Link className="clean-secondary-button" to="/login">
            Sign-in options
          </Link>
        </div>
      </section>
    </main>
  );
}
