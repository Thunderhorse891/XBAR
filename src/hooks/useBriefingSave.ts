import { useSyncExternalStore } from 'react';
import type { TimelineEvent } from '@/types/xbar';
import { getWorkspacePersistReceipt, type WorkspacePersistReceipt } from '@/lib/workspaceStorage';

// Keep only device-write status across route changes. The exact post-edit
// object scopes the feedback to the current version, even if IDs are reused.
type WriteState = 'pending' | 'device' | 'unconfirmed';
const writes = new WeakMap<TimelineEvent, WriteState>();
const listeners = new Set<() => void>();
let revision = 0;
function report(event: TimelineEvent, state: WriteState) {
  writes.set(event, state);
  revision++;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useBriefingSave() {
  useSyncExternalStore(subscribe, () => revision);
  return (event: TimelineEvent) => writes.get(event);
}
export async function observeBriefingSave(event: TimelineEvent, before: WorkspacePersistReceipt | null) {
  const receipt = getWorkspacePersistReceipt();
  report(event, 'pending');
  try {
    const saved = receipt && receipt !== before && receipt.name === 'xbar-live-workspace' && (await receipt.completed);
    report(event, saved ? 'device' : 'unconfirmed');
    return Boolean(saved);
  } catch {
    report(event, 'unconfirmed');
    return false;
  }
}
