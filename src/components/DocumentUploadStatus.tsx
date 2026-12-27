import { useEffect, useState } from 'react';
import { pendingDocuments } from '@/store/documentUploadRecovery';
import { useCloudStore } from '@/store/useCloudStore';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import type { DocumentFileProgress } from '@/store/xbarStoreTypes';

type Pending = Awaited<ReturnType<typeof pendingDocuments>>;
type Row = DocumentFileProgress & { retryKey?: string };

export function DocumentUploadStatus({ files, horseId }: { files?: DocumentFileProgress[]; horseId?: string }) {
  const userId = useCloudStore((s) => s.session?.user.id);
  const workspaceId = useCloudStore((s) => s.workspaceId);
  const canUpload = useCurrentRoleCapability('uploadDocuments');
  const documents = useXbarStore((s) => s.documents);
  const progress = useXbarStore((s) => s.documentIntakeProgress);
  const retry = useXbarStore((s) => s.retryDocumentUpload);
  const pushToast = useUiStore((s) => s.pushToast);
  const [pending, setPending] = useState<Pending>([]);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    setPending([]);
    setUnavailable(false);
    if (userId && workspaceId && !progress && canUpload) {
      void pendingDocuments(userId, workspaceId).then(
        (entries) => {
          if (active) setPending(entries);
        },
        () => {
          if (active) setUnavailable(true);
        },
      );
    }
    return () => {
      active = false;
    };
  }, [userId, workspaceId, progress, canUpload]);

  const rows = new Map<string, Row>();
  for (const file of progress?.files ?? files ?? []) rows.set(file.id, file);
  for (const entry of pending) {
    const task = entry.pendingUpload;
    if (!task || task.userId !== userId || entry.workspaceId !== workspaceId) continue;
    const record = documents.find((document) => document.id === task.documentId);
    const target = record?.horseId ?? task.horseId;
    if (record?.state === 'Archived' || (horseId && target && target !== horseId)) continue;
    rows.set(task.documentId, {
      id: task.documentId,
      name: entry.name,
      retryKey: entry.key,
      review: record?.state,
      status: record?.storagePath ? 'Record pending' : 'Only on this device',
    });
  }
  if (!rows.size && !unavailable && !progress?.retryKey) return null;
  return (
    <section className="hc-file-status" aria-label="File status" aria-live="polite">
      {unavailable ? (
        <span>Could not check pending uploads. Keep this browser’s data and reopen Documents.</span>
      ) : null}
      {progress?.retryKey ? <span>Checking saved file…</span> : null}
      {[...rows.values()].map((file) => (
        <div className="hc-filter-summary" key={file.id}>
          <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <strong>{file.name}</strong>
            <div>
              {file.status}
              {file.review ? ` · ${file.review === 'Ready' ? 'Seller reviewed' : file.review}` : ''}
            </div>
            {file.status === 'Retry' ? <small>No stored copy. Select this file again.</small> : null}
          </div>
          {file.retryKey && canUpload ? (
            <button
              className="button button--ghost"
              disabled={Boolean(progress)}
              aria-label={`Retry ${file.name}`}
              onClick={async () => {
                const result = await retry(file.retryKey!);
                pushToast({
                  title: result.cloudSaved ? 'File saved' : 'Upload needs attention',
                  message: result.message,
                  tone: result.cloudSaved ? 'success' : 'warning',
                });
              }}
            >
              Retry
            </button>
          ) : null}
        </div>
      ))}
    </section>
  );
}
