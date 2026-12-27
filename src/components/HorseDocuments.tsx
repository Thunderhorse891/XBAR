import { readRecordsOwner } from '@/lib/recordsOwner';
import { vaultOwnerId } from '@/lib/vaultOwner';
import { isSupabaseConfigured } from '@/lib/platformConfig';
import { useEffect, useRef, useState, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { DocumentLibrary } from '@/components/DocumentLibrary';
import '@/styles/catalogDocuments.css';
import { openStoredFileInTab } from '@/lib/openStoredFile';
import { downloadStoredFile } from '@/lib/downloadStoredFile';
import { documentsForReview, documentShareStatus } from '@/features/documents/review';
import { buildHorseDocumentActions } from '@/lib/horseDocumentActions';
import { Check, ChevronRight, Clock3, FileText, LockKeyhole, Minus } from 'lucide-react';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import { useCloudStore } from '@/store/useCloudStore';
import { useUiStore } from '@/store/useUiStore';
import type { HorseRecord, DocumentRecord } from '@/types/xbar';

function useLinkedDocuments(horse: HorseRecord) {
  const allDocuments = useXbarStore((s) => s.documents);
  return useMemo(() => {
    const linked = allDocuments.filter(
      (doc) => doc.horseId === horse.id || (!doc.horseId && horse.documents.includes(doc.id)),
    );
    return documentsForReview(linked, [horse]);
  }, [horse, allDocuments]);
}

function documentPath(horse: HorseRecord, doc: DocumentRecord, readyStage: 'Library' | 'Proof' = 'Library') {
  const stage = doc.state === 'Ready' ? readyStage : doc.state === 'Queued' ? 'Processing' : 'Review';
  return `/documents?${new URLSearchParams({ horse: horse.id, from: 'profile', stage, document: doc.id })}`;
}

const statusIcons = {
  'Ready to Share': Check,
  'Seller only': LockKeyhole,
  'Needs Review': Clock3,
  Missing: Minus,
};

export function HorseDocumentSummary({ horse, onShowAll }: { horse: HorseRecord; onShowAll: () => void }) {
  const documents = useLinkedDocuments(horse).filter((doc) => doc.state !== 'Archived');
  const owner = useXbarStore((s) => s.ownershipRecords.find((record) => record.horseId === horse.id));
  const canUpload = useCurrentRoleCapability('uploadDocuments');
  // Use current signed-in file state. A summary never grants permission to share.
  const records = documents
    .map(
      (doc) =>
        ({
          id: doc.id,
          title: doc.fileName || doc.title,
          type: doc.state === 'Queued' ? 'Processing' : doc.type,
          status: documentShareStatus(doc),
          path: documentPath(horse, doc),
        }) as const,
    )
    .sort((a, b) => Number(b.status === 'Needs Review') - Number(a.status === 'Needs Review'));
  const missing = buildHorseDocumentActions(horse, documents, owner)
    .filter((action) => action.intent === 'upload')
    .map((action) => ({
      id: `missing-${action.key}`,
      title: canUpload ? action.action : action.label,
      type: canUpload ? '' : 'Ask a team member with upload access.',
      status: 'Missing' as const,
      path: canUpload ? action.uploadPath : null,
    }));
  const visible = records.slice(0, 6);
  const rows = [
    ...visible.filter((row) => row.status === 'Needs Review'),
    ...missing,
    ...visible.filter((row) => row.status !== 'Needs Review'),
  ];
  return (
    <section className="horse-documents">
      <div className="horse-doc-heading">
        <h2>Documents</h2>
        <button type="button" onClick={onShowAll}>
          View library{records.length > 6 ? ' (' + records.length + ')' : ''}{' '}
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
      {rows.map((record) => {
        const StatusIcon = statusIcons[record.status];
        const contents = (
          <>
            <FileText size={20} strokeWidth={1.6} aria-hidden="true" />
            <span className="horse-doc-title">
              {record.title}
              {record.type && <small>{record.type}</small>}
            </span>
            <span data-status={record.status}>
              <StatusIcon size={15} aria-hidden="true" />
              {record.status}
            </span>
            {record.path && <ChevronRight size={16} aria-hidden="true" />}
          </>
        );
        return record.path ? (
          <Link key={record.id} className="horse-doc-row" to={record.path}>
            {contents}
          </Link>
        ) : (
          <div key={record.id} className="horse-doc-row">
            {contents}
          </div>
        );
      })}
    </section>
  );
}

export function HorseDocuments({ horse }: { horse: HorseRecord }) {
  const navigate = useNavigate();
  const documents = useLinkedDocuments(horse);
  const pushToast = useUiStore((s) => s.pushToast);
  const [busyId, setBusyId] = useState('');
  const pending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const open = async (doc: DocumentRecord, download: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusyId(doc.id);
    const state = useXbarStore.getState();
    const original = state.documents.find((item) => item.id === doc.id);
    const cloud = useCloudStore.getState();
    const recordedOwner = readRecordsOwner();
    const owner = vaultOwnerId();
    const contextReady = () => {
      const current = useCloudStore.getState();
      const recorded = readRecordsOwner();
      if (recorded && recorded !== vaultOwnerId()) return false;
      return (
        !(isSupabaseConfigured() || current.session || current.workspaceId) ||
        Boolean(recorded && current.session?.user.id && current.workspaceReady && current.autosaveReady)
      );
    };
    const sameContext = () => {
      const current = useCloudStore.getState();
      const records = useXbarStore.getState();
      return (
        contextReady() &&
        readRecordsOwner() === recordedOwner &&
        vaultOwnerId() === owner &&
        current.workspaceId === cloud.workspaceId &&
        current.session?.user.id === cloud.session?.user.id &&
        current.workspaceRole === cloud.workspaceRole &&
        records.currentRole === state.currentRole &&
        records.workspaceProfile === state.workspaceProfile &&
        records.documents.find((item) => item.id === doc.id) === original
      );
    };
    let invalidated = false;
    const reconcile = () => {
      if (!sameContext()) invalidated = true;
    };
    const unsubscribeCloud = useCloudStore.subscribe(reconcile);
    const unsubscribeRecords = useXbarStore.subscribe(reconcile);
    const isCurrent = () => {
      reconcile();
      return alive.current && !invalidated;
    };
    try {
      if (!contextReady()) {
        pushToast({
          title: 'Ranch still loading',
          message: 'Wait for this ranch to finish loading before opening its documents.',
          tone: 'error',
        });
        return;
      }
      if (
        !original ||
        ['fileUrl', 'storagePath', 'localFileKey', 'horseId'].some(
          (field) => original[field as keyof DocumentRecord] !== doc[field as keyof DocumentRecord],
        )
      ) {
        pushToast({
          title: 'File changed',
          message: 'Open this document again before downloading its original.',
          tone: 'error',
        });
        return;
      }
      const result = download
        ? await downloadStoredFile(original, isCurrent)
        : await openStoredFileInTab(original, isCurrent);
      if (alive.current && !result.ok) pushToast({ title: 'File unavailable', message: result.message, tone: 'error' });
    } finally {
      unsubscribeCloud();
      unsubscribeRecords();
      pending.current = false;
      if (alive.current) setBusyId('');
    }
  };
  return (
    <DocumentLibrary
      documents={documents}
      horses={[horse]}
      openingDocumentId={busyId}
      onOpen={(doc) => void open(doc, false)}
      onDownload={(doc) => void open(doc, true)}
      onReview={(doc) => navigate(documentPath(horse, doc, 'Proof'))}
    />
  );
}
