import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { reviewSelectionCurrent, reviewWritesConfirmed } from '@/lib/documentFactReview';
import { hasRoleCapability } from '@/lib/permissions';
import { isSupabaseConfigured } from '@/lib/platformConfig';
import { readRecordsOwner } from '@/lib/recordsOwner';
import { vaultOwnerId } from '@/lib/vaultOwner';
import { getWorkspacePersistReceipt } from '@/lib/workspaceStorage';
import { useCloudStore } from '@/store/useCloudStore';
import { useUiStore } from '@/store/useUiStore';
import { useXbarStore } from '@/store/useXbarStore';
import type { DocumentRecord, HorseRecord } from '@/types/xbar';

type ReviewChange = { id: string; title: string; message: string; summary: string };

function reviewScope() {
  const cloud = useCloudStore.getState();
  const store = useXbarStore.getState();
  return JSON.stringify([
    cloud.session?.user.id,
    cloud.workspaceId,
    cloud.workspaceRole,
    store.currentRole,
    store.workspaceProfile.setupCompleteAt,
    readRecordsOwner(),
  ]);
}

function canWrite(target?: HorseRecord) {
  const cloud = useCloudStore.getState();
  const owner = readRecordsOwner();
  if (owner && owner !== vaultOwnerId()) return false;
  const connected = isSupabaseConfigured() || cloud.session || cloud.workspaceId;
  if (
    connected &&
    !(owner && cloud.session?.user.id && cloud.workspaceReady && cloud.autosaveReady && cloud.autosaveUnlocked)
  )
    return false;
  const permitted = (role: typeof cloud.workspaceRole) =>
    target
      ? hasRoleCapability(role, 'reviewDocuments') && hasRoleCapability(role, 'editHorse')
      : hasRoleCapability(role, 'createHorse');
  return permitted(useXbarStore.getState().currentRole) && (!connected || permitted(cloud.workspaceRole));
}

export function useDocumentReviewSave(actor: string) {
  const location = useLocation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const scope = reviewScope();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState<Set<string>>(new Set());
  const screen = useRef(0);
  useLayoutEffect(
    () => () => {
      screen.current++;
    },
    [location.key, scope],
  );

  const unconfirmed = (id: string) => uncertain.has(JSON.stringify([scope, id]));
  async function saveReview(
    original: DocumentRecord | undefined,
    target: HorseRecord | undefined,
    change: () => ReviewChange | undefined,
  ) {
    if (busy.current || (original && unconfirmed(original.id))) return;
    const state = useXbarStore.getState();
    if (!original || scope !== reviewScope() || !canWrite(target) || !reviewSelectionCurrent(state, original, target)) {
      pushToast({
        title: 'Review blocked',
        message: 'Check the workspace, permissions and selected record before continuing.',
        tone: 'warning',
      });
      return;
    }

    const documentId = original.id;
    busy.current = true;
    setSaving(true);
    const view = screen.current;
    // A switch away and back is still a different review, even for identical IDs.
    const invalidate = () => {
      if (scope !== reviewScope() || !canWrite(target)) screen.current++;
    };
    const unsubscribeCloud = useCloudStore.subscribe(invalidate);
    const unsubscribeRecords = useXbarStore.subscribe(invalidate);
    const current = () => view === screen.current && scope === reviewScope() && canWrite(target);
    function warn() {
      if (!current()) return;
      setUncertain((previous) => new Set(previous).add(JSON.stringify([scope, documentId])));
      pushToast({
        title: 'Device save not confirmed',
        message:
          'The change or its audit entry may exist only in this session. Keep XBAR open and check storage before reloading.',
        tone: 'warning',
        duration: Infinity,
      });
    }
    try {
      const before = getWorkspacePersistReceipt();
      const result = change();
      if (!result || !current()) return;
      const record = getWorkspacePersistReceipt();
      const created = !target && !state.horses.some((horse) => horse.id === result.id);
      state.recordAuditEvent({
        actor,
        action: created ? 'created' : 'updated',
        entityType: 'horse',
        entityId: result.id,
        summary: result.summary,
        context: { documentId },
      });
      const after = useXbarStore.getState();
      const entry = after.auditEvents[0];
      const updated = after.horses.find((horse) => horse.id === result.id);
      const source = after.documents.find((doc) => doc.id === original.id);
      const confirmed = await reviewWritesConfirmed(before, record, getWorkspacePersistReceipt());
      if (!current()) return;
      const latest = useXbarStore.getState();
      if (
        !confirmed ||
        !entry ||
        entry === state.auditEvents[0] ||
        entry.entityId !== result.id ||
        entry.context?.documentId !== documentId ||
        entry.summary !== result.summary ||
        entry.actor !== actor ||
        !latest.auditEvents.includes(entry) ||
        !updated ||
        !source ||
        (target ? updated === target : source.horseId !== updated.id) ||
        !reviewSelectionCurrent(latest, source, updated)
      )
        return warn();
      pushToast({
        title: result.title,
        message:
          result.message +
          ' Saved on this device.' +
          (useCloudStore.getState().session ? ' Check Cloud status for sync.' : ''),
        tone: 'success',
      });
      if (!target) navigate('/horses/' + encodeURIComponent(result.id));
    } catch {
      warn();
    } finally {
      unsubscribeCloud();
      unsubscribeRecords();
      busy.current = false;
      setSaving(false);
    }
  }
  return { scope, saving, unconfirmed, saveReview };
}
