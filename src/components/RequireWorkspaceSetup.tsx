import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { decideWorkspaceSetupGate } from '@/lib/workspaceSetupGate';
import { readRecordsOwner } from '@/lib/recordsOwner';
import { useCloudStore } from '@/store/useCloudStore';
import { useWorkspaceHydrated, useWorkspaceReady } from '@/store/useXbarStore';

export function RequireWorkspaceSetup({ children }: { children: ReactNode }) {
  const location = useLocation();
  const workspaceHydrated = useWorkspaceHydrated();
  const workspaceReady = useWorkspaceReady();
  const cloudStatus = useCloudStore((state) => state.status);
  // "CloudBootstrap stopped hydrating", which is the signal for whether the
  // cloud still owes this page an answer. Not whether it liked the answer:
  // a conflict lock leaves this true, and a locked workspace is a workspace
  // that has been described, not one that needs setting up.
  const cloudSettled = useCloudStore((state) => state.autosaveReady);

  const syncConflict = useCloudStore((state) => state.syncConflict);
  const workspaceId = useCloudStore((state) => state.workspaceId);
  const recoveryLocked = useCloudStore(
    (state) => Boolean(state.session && state.workspaceId) && !state.autosaveUnlocked && state.syncState === 'error',
  );

  const decision = decideWorkspaceSetupGate({ workspaceHydrated, workspaceReady, cloudStatus, cloudSettled });

  if (decision === 'loading') {
    return <div className="app-loading-shell">Loading ranch workspace...</div>;
  }

  if (decision === 'setup') {
    // A completed but failed read is not evidence of an empty ranch. Do
    // not offer to replace an unknown cloud copy from an empty device.
    if (cloudStatus === 'signed-in' && recoveryLocked) {
      // A successful read with two copies needs a choice, not another
      // reload. Only Settings can resolve it. Write and role guards stay on.
      if (syncConflict && location.pathname === '/settings') {
        if (readRecordsOwner() === workspaceId) return <>{children}</>;
        return (
          <section className="clean-auth-card" role="alert">
            <h1>Check the ranch account</h1>
            <p>
              XBAR could not match this draft to your ranch. Leave the draft on this device and open your cloud records
              on a different device.
            </p>
          </section>
        );
      }
      return (
        <section className="clean-auth-card" aria-labelledby="workspace-retry-title">
          <h1 id="workspace-retry-title">Couldn’t load your ranch</h1>
          <p role="alert">Check your connection and try again. Your ranch records are unchanged.</p>
          <button type="button" className="clean-primary-button" onClick={() => window.location.reload()}>
            Retry ranch connection
          </button>
        </section>
      );
    }
    return <Navigate to="/setup" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }

  return <>{children}</>;
}
