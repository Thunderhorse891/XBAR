import { pendingDocuments } from '@/store/documentUploadRecovery';
import { readRecordsOwner } from '@/lib/recordsOwner';
import { useEffect, useRef } from 'react';
import { isRelationalCloudEnabled } from '@/lib/platformConfig';
import { createLatestWriteGate } from '@/lib/authBootstrap';
import { acknowledgeCloudDeletions, pendingCloudDeletions } from '@/lib/cloudDeletionQueue';
import { loadWorkspaceBackupFromCloud, saveWorkspaceBackupToCloud } from '@/lib/cloudWorkspace';
import { mergeCloudSubscription, withCloudSubscription } from '@/lib/cloudSubscription';
import {
  decideCloudReconciliation,
  getWorkspacePayload,
  hasMeaningfulWorkspace,
  serializeWorkspaceBackup,
} from '@/lib/cloudSyncPolicy';
import { promoteLocalVaultFiles } from '@/lib/workspacePromotion';
import { vaultOwnerId } from '@/lib/vaultOwner';
import { alignRelationalRecoveryMetadata, restorePersistedState } from '@/store/xbarStoreHelpers';
import { useCloudStore } from '@/store/useCloudStore';
import { useUiStore } from '@/store/useUiStore';
import { useWorkspaceHydrated, useXbarStore } from '@/store/useXbarStore';

export function CloudBootstrap() {
  const initialize = useCloudStore((state) => state.initialize);
  const cloudStatus = useCloudStore((state) => state.status);
  const session = useCloudStore((state) => state.session);
  const workspaceId = useCloudStore((state) => state.workspaceId);
  const workspaceReady = useCloudStore((state) => state.workspaceReady);
  const workspaceRole = useCloudStore((state) => state.workspaceRole);
  const autosaveReady = useCloudStore((state) => state.autosaveReady);
  const autosaveUnlocked = useCloudStore((state) => state.autosaveUnlocked);
  const manualCloudCopy = useCloudStore((state) => state.manualCloudCopy);
  const setLastSyncAt = useCloudStore((state) => state.setLastSyncAt);
  const setSyncState = useCloudStore((state) => state.setSyncState);
  const setWorkspaceAccessProfile = useCloudStore((state) => state.setWorkspaceAccessProfile);
  const setAutosaveReady = useCloudStore((state) => state.setAutosaveReady);
  const settleStagedStorageBytes = useCloudStore((state) => state.settleStagedStorageBytes);
  const setCurrentRole = useXbarStore((state) => state.setCurrentRole);
  const pushToast = useUiStore((state) => state.pushToast);
  const importWorkspaceBackup = useXbarStore((state) => state.importWorkspaceBackup);
  const exportWorkspaceBackup = useXbarStore((state) => state.exportWorkspaceBackup);
  const workspaceHydrated = useWorkspaceHydrated();
  const uploadUser = session?.user.id;
  // Resume only after reconciliation. A failed attempt stays in Documents
  // for manual retry; normal renders and autosaves never create a retry loop.
  useEffect(() => {
    if (!workspaceHydrated || !uploadUser || !workspaceId || !autosaveReady || !autosaveUnlocked) return;
    let active = true;
    let running = false;
    const resume = async () => {
      if (running || !navigator.onLine) return;
      running = true;
      try {
        for (const entry of await pendingDocuments(uploadUser, workspaceId)) {
          const state = useXbarStore.getState();
          if (!active) return;
          if (state.documents.some((d) => d.id === entry.pendingUpload?.documentId && d.state === 'Archived')) continue;
          const result = await state.retryDocumentUpload(entry.key);
          if (active && !result.cloudSaved)
            pushToast({
              id: 'document-retry',
              title: 'Upload needs attention',
              message: result.message,
              tone: 'warning',
            });
        }
      } catch {
        if (active)
          pushToast({
            id: 'document-retry',
            title: 'Pending uploads unavailable',
            message: 'Check this browser’s storage and reopen Documents.',
            tone: 'warning',
          });
      } finally {
        running = false;
      }
    };
    void resume();
    window.addEventListener('online', resume);
    return () => {
      active = false;
      window.removeEventListener('online', resume);
    };
  }, [workspaceHydrated, uploadUser, workspaceId, autosaveReady, autosaveUnlocked, pushToast]);
  const hydrationKeyRef = useRef('');
  /*
   * Which hydration run is allowed to write.
   *
   * `workspaceReady` is a dependency of the hydration effect, so every re-sync
   * for the same account -- an ordinary token refresh does it -- tears the
   * effect down and builds it again. Tying a run's validity to the effect's
   * lifecycle therefore killed runs that nothing was actually wrong with, and
   * the returning key was read as "already hydrated", so nothing restarted and
   * the autosave lock the run had taken was never released: cloud autosave
   * stopped, silently, until the rancher reloaded.
   *
   * Validity belongs to the run, not to the effect. A run keeps writing across
   * those churns and is retired only when something genuinely replaces it -- a
   * different account, a different workspace, a sign-out -- which is the same
   * rule the store applies to its own session writes, so it is the same gate.
   */
  const hydrationGateRef = useRef(createLatestWriteGate());
  /*
   * Whether this page load has ever held a session.
   *
   * Signing out does NOT swap the workspace records: the store keeps whatever
   * the cloud workspace had, while `vaultOwnerId()` drops back to `'local'`.
   * Treating that as settled would sweep the local workspace's files against a
   * cloud workspace's keys and delete them — the same mismatch the settle gate
   * exists to prevent, reached from the other side.
   */
  const sawSessionRef = useRef(false);
  const lastPersistedSignatureRef = useRef('');
  /*
   * The copy this device last saved to, or loaded from, the cloud -- the
   * baseline a save diffs against so it writes only what changed here (see
   * src/lib/relationalDiff.ts). Null whenever this device's copy is not known
   * to match the cloud's; a save then writes every record, as before.
   */
  const lastPersistedBackupRef = useRef<unknown>(null);

  useEffect(() => {
    const current = useCloudStore.getState();
    if (
      !manualCloudCopy ||
      manualCloudCopy.userId !== current.session?.user.id ||
      manualCloudCopy.workspaceId !== current.workspaceId
    )
      return;
    // Unlocking alone left the old device copy as the autosave baseline.
    // The freshly pulled records were then treated as local edits and saved
    // back against unrelated history, producing false concurrency conflicts.
    lastPersistedBackupRef.current = manualCloudCopy.backup;
    lastPersistedSignatureRef.current = serializeWorkspaceBackup(manualCloudCopy.backup);
  }, [manualCloudCopy]);

  useEffect(() => {
    let dispose: (() => void) | void;
    void initialize().then((cleanup) => {
      dispose = cleanup;
    });
    return () => {
      dispose?.();
    };
  }, [initialize]);

  useEffect(() => {
    if (!workspaceHydrated) return;
    setCurrentRole(workspaceRole);
  }, [setCurrentRole, workspaceHydrated, workspaceRole]);

  useEffect(() => {
    if (!workspaceHydrated) return;

    if (cloudStatus !== 'signed-in' || !session?.user.id) {
      hydrationKeyRef.current = '';
      useCloudStore.getState().setRecoveryContext(undefined);
      // Whatever was loading was loading for somebody else.
      hydrationGateRef.current.retireInFlight();
      lastPersistedSignatureRef.current = serializeWorkspaceBackup(exportWorkspaceBackup());
      lastPersistedBackupRef.current = null;

      /*
       * A workspace with no session to wait for is already settled.
       *
       * Locking unconditionally here was wrong in a slow, quiet way: the vault
       * sweep waits on these flags, so a browser that is signed out — or has no
       * Supabase project at all — never reclaimed the blobs left behind by
       * deleted documents, receipts and packets. Nothing is lost, but IndexedDB
       * fills, and the first thing a full quota breaks is saving the next file.
       *
       * Two states are NOT settled, for different reasons:
       *
       *   `loading`  initialization may still produce a session, and the
       *              records on screen would then be replaced by reconciliation.
       *   after a sign-out  the store still holds the cloud workspace's records
       *              while the vault owner has dropped back to `'local'`.
       *              Sweeping there deletes the local workspace's own files.
       *
       * So it settles only when this page load has never had a session, which
       * is the case where `'local'` really does own what is on screen.
       */
      const resolved = cloudStatus === 'signed-out' || cloudStatus === 'unavailable';
      const settled = resolved && !sawSessionRef.current;
      setAutosaveReady(settled, settled);
      setSyncState('idle');
      return;
    }

    sawSessionRef.current = true;

    /*
     * `session` is now published before the workspace profile resolves, so a
     * session alone is not enough to start hydrating: the key would form
     * against an empty workspace id, and on an account switch it would pair
     * the new user with the PREVIOUS account's workspace.
     *
     * Returning here rather than in the branch above is the whole point.
     * That branch clears `hydrationKeyRef`, and this state is transient --
     * every sync sets `workspaceReady` false and then true again -- so
     * clearing on the way through made the same user and workspace hydrate
     * once per sync instead of once. Two cycles were observed for an ordinary
     * recovery load before this returned early instead. The key still changes
     * on a genuine account or workspace switch, so those still re-run, once.
     *
     * What the suite pins is that PLACEMENT, not this gate's existence:
     * deleting the line outright still passes, because hydration re-derives the
     * workspace from its own profile fetch, so a key formed against an
     * unresolved workspace changes only WHEN hydration re-runs, not what it
     * reads. Kept anyway -- starting work against a workspace id that is known
     * to be provisional is worth refusing on its own terms -- but recorded as
     * unproven rather than left to look tested.
     */
    if (!workspaceReady) return;

    const hydrationKey = `${session.user.id}:${workspaceId || 'primary'}`;
    if (hydrationKeyRef.current === hydrationKey) return;
    hydrationKeyRef.current = hydrationKey;
    useCloudStore.getState().setRecoveryContext(undefined);
    setAutosaveReady(false, false);
    const ticketOwns = hydrationGateRef.current.begin();
    const owns = () => {
      const current = useCloudStore.getState();
      // Auth publishes a new identity before React retires this effect. A
      // delayed previous-account response must not win during that interval.
      // workspaceReady may temporarily be false for a same-user token refresh.
      return ticketOwns() && current.session?.user.id === session.user.id && current.workspaceId === workspaceId;
    };

    /*
     * A promotion that only half-moved the files must say so.
     *
     * `promoteLocalVaultFiles` returns the keys it could not retag — an
     * IndexedDB write can fail mid-move — and deliberately leaves the
     * records-owner marker unwritten so the `connected` branch retries on the
     * next load. But its return value was DISCARDED, so this reported a clean
     * reconciliation: `vaultOwnerId()` has already moved to the cloud owner, so
     * every entry still tagged `'local'` is refused by file opening, backup
     * export and packet attachment, while the screen said everything was fine
     * until the rancher happened to reload.
     *
     * Reported as an error, but NOT locked. Those are separate arguments to
     * `finish` for a reason: the RECORDS pushed successfully, and withholding
     * their autosave because a file blob failed to be retagged would turn a
     * partial file problem into a total sync outage. The rancher is told which
     * part did not move and that it will be retried; their ranch work keeps
     * saving in the meantime.
     */
    const promotionMessage = (failed: string[], ok: string) =>
      failed.length === 0
        ? ok
        : `${failed.length} of this device's files could not be moved to the cloud workspace and cannot be opened yet. They are retried automatically the next time this ranch loads.`;

    /*
     * `matched`: the exact copy known to equal the cloud's -- captured BEFORE
     * any await, never re-exported here. Exporting the live state at this
     * point would fold in an edit made while vault files were being promoted,
     * mark it as already in the cloud, and neither the diff nor the autosave
     * signature would ever send it.
     */
    const finish = (
      unlocked: boolean,
      state: 'idle' | 'error',
      message: string,
      matched: unknown = null,
      conflict = false,
    ) => {
      if (!owns()) return;
      lastPersistedSignatureRef.current = serializeWorkspaceBackup(matched ?? exportWorkspaceBackup());
      lastPersistedBackupRef.current = matched;
      setSyncState(state, message, conflict);
      // `unlocked` is false for `conflict-lock` and for a failed remote load.
      // Ready means hydration stopped; unlocked means it settled on a copy.
      setAutosaveReady(true, unlocked);
    };

    const hydrate = async () => {
      let local = exportWorkspaceBackup();
      // Captured with `local`, before any await: a deletion made while the cloud
      // copy loads is not reflected in `local`, so it must not be acknowledged
      // by a push of `local`. It stays queued for the first autosave instead.
      const deletions = pendingCloudDeletions();
      setSyncState('syncing', 'Reconciling this ranch with cloud records...');
      const remote = await loadWorkspaceBackupFromCloud();
      if (!owns()) return;
      useCloudStore.getState().setRecoveryContext('recoveryContext' in remote ? remote.recoveryContext : undefined);
      if ('authoritativeSubscription' in remote && remote.authoritativeSubscription) {
        // Entitlements are server-owned, independent of any ranch-data conflict.
        // Updating only this field preserves local horses/documents and prevents
        // a stale Starter snapshot from trapping an already-granted owner.
        useXbarStore.setState((current) => ({
          subscription: mergeCloudSubscription(current.subscription, remote.authoritativeSubscription),
        }));
        local = withCloudSubscription(local, remote.authoritativeSubscription);
      }
      // Relational storage does not contain these three device histories yet.
      // Its normalized empty arrays cannot establish a history conflict. Only
      // compare them as local data after the record set and returned authority
      // are pinned to this same account/ranch. Snapshot comparisons stay exact.
      const sameRanchRelationalHistory =
        remote.ok &&
        remote.source === 'relational' &&
        Boolean(workspaceId) &&
        remote.workspaceId === workspaceId &&
        readRecordsOwner() === workspaceId &&
        remote.backup.workspace.auditEvents.length === 0 &&
        remote.backup.workspace.salePacketBuilds.length === 0 &&
        remote.backup.workspace.buyerRoomEvents.length === 0;
      // The records owner may already be saved when a reload interrupts the
      // first import. Copying the server's members into an empty device here
      // would make it look as if the device had its own competing records.
      if (sameRanchRelationalHistory && remote.ok && hasMeaningfulWorkspace(local)) {
        // Ordinary saves never write access rows. Compare their authoritative
        // cloud view and the same proof normalization used by the cloud loader,
        // rather than locking on legacy placeholders/unattested proof flags.
        local = {
          ...local,
          workspace: {
            ...local.workspace,
            ...alignRelationalRecoveryMetadata(local.workspace, remote.backup.workspace),
          },
        };
      }
      const comparisonBackup =
        remote.ok && sameRanchRelationalHistory
          ? {
              ...remote.backup,
              workspace: {
                ...remote.backup.workspace,
                auditEvents: local.workspace.auditEvents,
                salePacketBuilds: local.workspace.salePacketBuilds,
                buyerRoomEvents: local.workspace.buyerRoomEvents,
                // These device counters depend on local files/packet history,
                // not relational rows. Document/file identities compare exactly.
                subscription: {
                  ...remote.backup.workspace.subscription,
                  usage: {
                    ...remote.backup.workspace.subscription.usage,
                    storageUsedGb: local.workspace.subscription.usage.storageUsedGb,
                    salePacketsGenerated: local.workspace.subscription.usage.salePacketsGenerated,
                  },
                },
              },
            }
          : remote.ok
            ? remote.backup
            : undefined;
      const decision = decideCloudReconciliation({
        local,
        remoteAuthoritativeEmpty: remote.ok && 'authoritativeEmpty' in remote && remote.authoritativeEmpty,
        ...(remote.ok ? { remote: comparisonBackup } : { remoteError: remote.message }),
      });

      if (decision === 'import-remote' && remote.ok) {
        const imported = importWorkspaceBackup(remote.backup);
        // Synchronously after the import: exactly the cloud copy, as installed.
        const installed = imported.ok ? exportWorkspaceBackup() : null;
        if (imported.ok && remote.updatedAt) setLastSyncAt(remote.updatedAt);
        finish(
          imported.ok,
          imported.ok ? 'idle' : 'error',
          imported.ok ? 'Cloud workspace loaded safely.' : imported.message,
          installed,
        );
        return;
      }

      if (decision === 'push-local') {
        const recordsOwner = readRecordsOwner();
        if (recordsOwner !== 'local' && recordsOwner !== vaultOwnerId()) {
          finish(
            false,
            'error',
            'These local records cannot be verified for this account. Autosave is locked until you review an explicit Push or restore in Settings.',
          );
          return;
        }
        const saved = await saveWorkspaceBackupToCloud(local, {
          deletions,
          expectedRecoveryContext: useCloudStore.getState().recoveryContext,
        });
        if (saved.ok && saved.deletionsApplied) acknowledgeCloudDeletions(deletions);
        if (!owns()) return;
        if (saved.ok && saved.updatedAt) setLastSyncAt(saved.updatedAt);
        if (saved.ok && saved.workspaceId && saved.workspaceId !== workspaceId) {
          setWorkspaceAccessProfile(saved.workspaceId, 'Admin');
        }

        /*
         * The device's files come with the records.
         *
         * This branch is a promotion: the local workspace won reconciliation
         * and has just become this account's cloud workspace. Its vault entries
         * are still owned by `'local'`, and every ownership check now compares
         * against the new owner — so without this the rancher signs in and
         * their documents stop opening, exporting and attaching, while the
         * records still name them.
         */
        let promotionFailed: string[] = [];
        if (saved.ok) {
          const promoted = await promoteLocalVaultFiles(
            local.workspace as Parameters<typeof promoteLocalVaultFiles>[0],
            vaultOwnerId(),
          );
          if (!owns()) return;
          promotionFailed = promoted.failed;
        }

        // `retryable`: the relational write failed but the snapshot landed.
        // Locking autosave there would contradict the "will retry" the
        // message promises; autosave is what retries it.
        finish(
          saved.ok || saved.retryable === true,
          saved.ok && promotionFailed.length === 0 ? 'idle' : 'error',
          saved.ok ? promotionMessage(promotionFailed, saved.message) : saved.message,
          saved.ok ? local : null,
        );
        return;
      }

      if (decision === 'connected') {
        if (sameRanchRelationalHistory && remote.ok) {
          // Apply to the current store, not the captured copy: edits made while
          // loading must survive and differ from `local`, the saved baseline.
          useXbarStore.setState((current) => alignRelationalRecoveryMetadata(current, remote.backup.workspace));
        }
        if (remote.ok && remote.updatedAt) setLastSyncAt(remote.updatedAt);

        /*
         * Promotion is retried here, and this is the decision a retry lands on.
         *
         * Once the push has succeeded the two copies agree, so every later load
         * decides `connected` rather than `push-local`. Adopting only there
         * meant a move that half-failed was never attempted again, and the
         * files left behind stayed refused. Both decisions mean the same thing
         * about ownership — the local records ARE this workspace's — so both
         * may hand the files over. `import-remote` does not: its records came
         * from the cloud, and a `'local'` file they happen to name is another
         * workspace's, not this one's.
         */
        const promoted = await promoteLocalVaultFiles(
          local.workspace as Parameters<typeof promoteLocalVaultFiles>[0],
          vaultOwnerId(),
        );
        if (!owns()) return;

        finish(
          true,
          promoted.failed.length === 0 ? 'idle' : 'error',
          promotionMessage(promoted.failed, 'Cloud workspace connected.'),
          local,
        );
        return;
      }

      if (decision === 'empty-ready') {
        finish(true, 'idle', remote.ok ? 'Cloud workspace ready.' : remote.message, remote.ok ? local : null);
        return;
      }

      finish(
        false,
        'error',
        decision === 'conflict-lock'
          ? 'Local and cloud both contain different ranch work. Autosave is locked until you choose Push cloud or Pull cloud in Settings.'
          : remote.ok
            ? 'Cloud workspace needs review.'
            : remote.message,
        null,
        decision === 'conflict-lock',
      );
    };

    /*
     * A rejection has to settle the run too.
     *
     * Every decision branch inside `hydrate` ends in `finish`, but a throw on
     * the way there -- a vault promotion failing hard, a serializer meeting a
     * record it cannot read -- skipped all of them and left `autosaveReady`
     * false for the rest of the page's life. That already stopped cloud
     * autosave silently; now that RequireWorkspaceSetup waits on the same flag
     * before it will call a workspace unfinished, it would also hold the app on
     * its loading shell. `finish` is gated on `owns()`, so a superseded run
     * still writes nothing.
     */
    void hydrate().catch(() => {
      finish(
        false,
        'error',
        'This ranch could not be reconciled with the cloud. The records on this device are unchanged and autosave is paused until you choose Push cloud or Pull cloud in Settings.',
      );
    });
    /*
     * No cleanup that invalidates the run.
     *
     * React tears this effect down on every dependency change, including the
     * transient `workspaceReady` flip that a same-account re-sync produces.
     * Cancelling there is what stranded the run; the gate above retires a run
     * when it is genuinely superseded instead.
     */
  }, [
    cloudStatus,
    exportWorkspaceBackup,
    importWorkspaceBackup,
    session?.user.id,
    setAutosaveReady,
    setLastSyncAt,
    setSyncState,
    setWorkspaceAccessProfile,
    workspaceHydrated,
    workspaceId,
    workspaceReady,
  ]);

  useEffect(() => {
    if (
      !workspaceHydrated ||
      cloudStatus !== 'signed-in' ||
      !autosaveReady ||
      !autosaveUnlocked ||
      !isRelationalCloudEnabled()
    )
      return;
    let disposed = false;
    let loading = false;
    let generation = 0;
    const unsubscribe = useCloudStore.subscribe((next, previous) => {
      if (
        next.workspaceId !== previous.workspaceId ||
        next.session?.user.id !== previous.session?.user.id ||
        next.workspaceRole !== previous.workspaceRole
      )
        generation += 1;
    });
    const reportRefreshFailure = () =>
      pushToast({
        id: 'cloud-refresh-failed',
        title: 'Teammate updates unavailable',
        message:
          'The latest cloud records could not be loaded completely. This device’s records were kept unchanged; refresh will retry.',
        tone: 'warning',
        duration: 10000,
      });
    const owns = () => {
      const cloud = useCloudStore.getState();
      return (
        !disposed &&
        cloud.status === 'signed-in' &&
        cloud.session?.user.id === session?.user.id &&
        cloud.workspaceId === workspaceId &&
        cloud.manualCloudCopy === manualCloudCopy &&
        cloud.autosaveReady &&
        cloud.autosaveUnlocked
      );
    };
    const refresh = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (loading || !owns() || useCloudStore.getState().syncState !== 'idle' || pendingCloudDeletions().length) return;
      const ticket = generation;
      try {
        const local = exportWorkspaceBackup();
        const signature = serializeWorkspaceBackup(local);
        // Never replace a local edit, failed save, or unknown baseline.
        if (!lastPersistedBackupRef.current || signature !== lastPersistedSignatureRef.current) return;
        loading = true;
        const remote = await loadWorkspaceBackupFromCloud({
          requireAuthoritative: true,
          expectedContext: { userId: session?.user.id ?? '', workspaceId },
        });
        if (
          !owns() ||
          ticket !== generation ||
          useCloudStore.getState().syncState !== 'idle' ||
          pendingCloudDeletions().length ||
          serializeWorkspaceBackup(exportWorkspaceBackup()) !== signature
        )
          return;
        if (!remote.ok || remote.source !== 'relational' || remote.workspaceId !== workspaceId) {
          reportRefreshFailure();
          return;
        }
        if (remote.authoritativeEmpty) {
          if (hasMeaningfulWorkspace(local)) reportRefreshFailure();
          return;
        }
        const payload = getWorkspacePayload(remote.backup);
        if (!payload) return;
        // Auxiliary local-only collections are preserved when the relational
        // source does not supply them. A partial/failed cloud load is never installed.
        const next = restorePersistedState({
          ...local.workspace,
          ...payload,
          // Like initial hydration, take cloud entitlements and retain device
          // usage. Relational subscription rows do not track local file bytes;
          // their empty/stale counters must not reset storage on focus refresh.
          subscription: mergeCloudSubscription(local.workspace.subscription, remote.backup.workspace.subscription),
          // Relational history persistence is a separate migration. Default
          // empty arrays from normalization must not erase this device's history.
          auditEvents: local.workspace.auditEvents,
          salePacketBuilds: local.workspace.salePacketBuilds,
          buyerRoomEvents: local.workspace.buyerRoomEvents,
        });
        useXbarStore.setState(next);
        const installed = exportWorkspaceBackup();
        lastPersistedBackupRef.current = installed;
        lastPersistedSignatureRef.current = serializeWorkspaceBackup(installed);
        if (remote.updatedAt) setLastSyncAt(remote.updatedAt);
      } catch {
        if (owns() && ticket === generation) reportRefreshFailure();
      } finally {
        loading = false;
      }
    };
    const onFocus = () => {
      void refresh();
    };
    const interval = window.setInterval(onFocus, 300000);
    window.addEventListener('focus', onFocus);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [
    workspaceHydrated,
    cloudStatus,
    autosaveReady,
    autosaveUnlocked,
    manualCloudCopy,
    session?.user.id,
    workspaceId,
    exportWorkspaceBackup,
    setLastSyncAt,
    pushToast,
  ]);

  useEffect(() => {
    if (!workspaceHydrated) return;
    if (cloudStatus !== 'signed-in' || !autosaveReady || !autosaveUnlocked) return;
    let disposed = false;
    let syncTimeout: number | undefined;
    let saving = false;
    let retryDelay = 1600;
    const userId = session?.user.id;
    const owns = () => {
      const current = useCloudStore.getState();
      return (
        !disposed &&
        current.status === 'signed-in' &&
        current.session?.user.id === userId &&
        current.workspaceId === workspaceId &&
        current.manualCloudCopy === manualCloudCopy &&
        current.autosaveReady &&
        current.autosaveUnlocked
      );
    };
    const schedulePersist = (delay: number) => {
      if (!owns()) return;
      if (syncTimeout) window.clearTimeout(syncTimeout);
      syncTimeout = window.setTimeout(() => {
        void persistCurrent();
      }, delay);
    };

    const persistCurrent = async () => {
      if (!owns() || saving) return;
      saving = true;
      let needsRetry = true;
      try {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          setSyncState('error', 'Offline. Ranch changes remain local and will retry when the connection returns.');
          retryDelay = Math.min(retryDelay * 2, 30000);
          return;
        }
        const backup = exportWorkspaceBackup();
        /*
         * Read before the request and released only for this amount. The document
         * intake counts bytes it has put in the bucket so the capacity check can
         * add them to the server's total; once the server holds those rows they
         * are inside that total and would otherwise be counted twice. Releasing
         * the captured amount rather than zeroing is what keeps an upload that
         * lands while this save is in flight -- and so is not in this snapshot --
         * still counted.
         */
        const stagedAtSnapshot = useCloudStore.getState().stagedStorageBytes;
        const signature = serializeWorkspaceBackup(backup);
        if (signature === lastPersistedSignatureRef.current) {
          needsRetry = false;
          return;
        }
        setSyncState('syncing', 'Saving ranch changes to cloud...');
        /*
         * Only what a person deleted is deleted. This device's copy can be older
         * than the cloud's -- another phone, or a server-side import, may have
         * added rows since it loaded -- so a row it lacks is not a row to remove.
         * The queue is captured before the request and only that capture is
         * acknowledged: a deletion made while the save is in flight is not in it.
         */
        const deletions = pendingCloudDeletions();
        const result = await saveWorkspaceBackupToCloud(backup, {
          deletions,
          baseline: lastPersistedBackupRef.current ?? undefined,
          expectedRecoveryContext: useCloudStore.getState().recoveryContext,
          expectedContext: { userId: userId ?? '', workspaceId },
        });
        if (!owns()) return;
        if (result.ok && result.deletionsApplied) acknowledgeCloudDeletions(deletions);
        /*
         * Keyed on whether the DOCUMENT ROWS reached the database, which is a
         * different question from `ok` in both directions -- so this sits outside
         * the branch rather than inside the success half.
         *
         * `ok` without the rows: with the snapshot fallback enabled a rejected
         * relational save still reports success once the legacy snapshot lands.
         * The rancher's work is safe, but `xbar_workspace_storage_bytes` reads
         * `documents` and nothing was added to it, so releasing the reservation
         * would leave the uploaded objects counted by nobody.
         *
         * The rows without `ok`: the relational save is a sequence of statements,
         * not a transaction. The documents upsert can commit and a later table
         * still fail. Those bytes are then in the server's total, and holding the
         * reservation as well counts them twice -- refusing batches that fit,
         * until some later save happens to succeed.
         */
        if (result.relationalRowsPersisted) settleStagedStorageBytes(stagedAtSnapshot);
        if (result.ok) {
          if (result.workspaceId && result.workspaceId !== workspaceId) {
            setWorkspaceAccessProfile(result.workspaceId, 'Admin');
          }
          const latestSignature = serializeWorkspaceBackup(exportWorkspaceBackup());
          lastPersistedSignatureRef.current = signature;
          // The copy just saved -- not the live state, which may have moved on
          // while the request was in flight and is not in the cloud yet.
          lastPersistedBackupRef.current = backup;
          if (result.updatedAt) setLastSyncAt(result.updatedAt);
          retryDelay = 1600;
          if (latestSignature === signature) {
            needsRetry = false;
            setSyncState('idle', result.message);
          } else {
            setSyncState('syncing', 'Newer ranch changes are waiting to save...');
          }
        } else {
          retryDelay = Math.min(retryDelay * 2, 30000);
          const message = `${result.message} Changes remain local and will retry.`;
          setSyncState('error', message);
          pushToast({
            id: 'cloud-autosave-failed',
            title: 'Cloud save paused',
            message,
            tone: 'error',
            duration: 10000,
          });
        }
      } catch (error) {
        retryDelay = Math.min(retryDelay * 2, 30000);
        if (owns()) {
          const detail = error instanceof Error ? error.message : 'Cloud save failed.';
          setSyncState('error', `${detail} Changes remain local and will retry.`);
        }
      } finally {
        saving = false;
        // Recheck the LIVE snapshot, even when its debounce fired while the
        // request was in flight. A failed request leaves the baseline intact.
        if (owns() && needsRetry) {
          schedulePersist(retryDelay);
        }
      }
    };

    const queuePersist = () => schedulePersist(1600);
    const unsubscribe = useXbarStore.subscribe(queuePersist);
    window.addEventListener('online', queuePersist);
    queuePersist();

    return () => {
      disposed = true;
      if (syncTimeout) window.clearTimeout(syncTimeout);
      unsubscribe();
      window.removeEventListener('online', queuePersist);
    };
  }, [
    autosaveReady,
    autosaveUnlocked,
    cloudStatus,
    manualCloudCopy,
    exportWorkspaceBackup,
    pushToast,
    setLastSyncAt,
    setSyncState,
    setWorkspaceAccessProfile,
    settleStagedStorageBytes,
    session?.user.id,
    workspaceHydrated,
    workspaceId,
  ]);

  return null;
}
