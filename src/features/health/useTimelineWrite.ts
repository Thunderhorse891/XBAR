import { useRef, useState } from 'react';
import { observeBriefingSave } from '../../hooks/useBriefingSave';
import { getWorkspacePersistReceipt } from '@/lib/workspaceStorage';
import { useCloudStore } from '@/store/useCloudStore';
import { useXbarStore } from '@/store/useXbarStore';
import { useUiStore } from '@/store/useUiStore';

type Mutation = () => { ok: boolean; message: string; id?: string };
export function useTimelineWrite(timeline: 'medicalTimeline' | 'breedingTimeline') {
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const pushToast = useUiStore((s) => s.pushToast);
  async function write(horseId: string, title: string, mutate: Mutation) {
    if (lock.current) return false;
    lock.current = true;
    setSaving(true);
    try {
      const before = getWorkspacePersistReceipt();
      const session = useCloudStore.getState();
      const result = mutate();
      if (!result.ok) {
        pushToast({ title: 'Change blocked', message: result.message, tone: 'error' });
        return false;
      }
      const current = () =>
        useXbarStore
          .getState()
          .horses.find((h) => h.id === horseId)
          ?.[timeline].find((e) => e.id === result.id);
      const event = current();
      const saved = event && (await observeBriefingSave(event, before));
      const cloud = useCloudStore.getState();
      if (
        cloud.session?.user.id !== session.session?.user.id ||
        cloud.workspaceId !== session.workspaceId ||
        !event ||
        current() !== event
      )
        return false;
      if (!saved) {
        pushToast({
          title: 'Device save not confirmed',
          message: 'Keep XBAR open. Check storage and the timeline before entering this again.',
          tone: 'error',
        });
        return false;
      }
      pushToast({
        title,
        message: cloud.session ? 'Saved on this device. Check Cloud status for sync.' : 'Saved on this device.',
        tone: 'success',
      });
      return true;
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  return { write, saving };
}
