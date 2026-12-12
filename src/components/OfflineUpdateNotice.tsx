import { useSyncExternalStore } from 'react';
import { getOfflineUpdatePending, subscribeOfflineUpdate } from '../lib/offlineRuntime';

export function OfflineUpdateNotice() {
  const pending = useSyncExternalStore(subscribeOfflineUpdate, getOfflineUpdatePending, () => false);
  if (!pending) return null;
  return (
    <aside role="status" aria-live="polite" className="offline-update-notice">
      <strong>An XBAR update is ready.</strong> Finish signing in, save your work, and wait for uploads and sync to
      complete. Then close all XBAR tabs and reopen XBAR to update.
    </aside>
  );
}
