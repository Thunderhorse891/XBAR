import { useState } from 'react';
import { documentShareStatus } from '@/features/documents/review';
import { hasStoredFile, storedFileLabel } from '@/lib/storedFiles';
import type { DocumentRecord, HorseRecord } from '@/types/xbar';

/** Browsing only: recovery mutations await an authoritative cloud lifecycle guard. */
export function DocumentLibrary({
  documents,
  horses,
  openingDocumentId,
  currentId,
  onShowLibrary,
  onOpen,
  onDownload,
  onReview,
  onDetails,
}: {
  documents: DocumentRecord[];
  horses: HorseRecord[];
  openingDocumentId: string;
  currentId?: string;
  onShowLibrary?: () => void;
  onOpen: (document: DocumentRecord) => void;
  onDownload?: (document: DocumentRecord) => void;
  onReview: (document: DocumentRecord) => void;
  onDetails?: (document: DocumentRecord) => void;
}) {
  const [showArchived, setArchived] = useState(false);
  // A search result may have changed state since it was indexed. Resolve its
  // ID against the current library and never substitute a different file.
  const matches = onShowLibrary && currentId ? documents.filter((doc) => doc.id === currentId) : [];
  const selected = matches.length === 1 ? matches[0] : undefined;
  const archived = onShowLibrary ? selected?.state === 'Archived' : showArchived;
  const activeCount = documents.filter((document) => document.state !== 'Archived').length;
  const visible = onShowLibrary
    ? selected
      ? [selected]
      : []
    : documents.filter((document) => (document.state === 'Archived') === archived);
  return (
    <section className="cat-panel cd-library">
      <h2>Document library</h2>
      {onShowLibrary ? (
        <button type="button" className="cat-btn" onClick={onShowLibrary}>
          Browse library
        </button>
      ) : (
        <div className="inline-actions" role="group" aria-label="Document library filter">
          <button className="cat-btn" aria-pressed={!archived} onClick={() => setArchived(false)}>
            Active ({activeCount})
          </button>
          <button className="cat-btn" aria-pressed={archived} onClick={() => setArchived(true)}>
            Archived ({documents.length - activeCount})
          </button>
        </div>
      )}
      {archived ? (
        <p className="cd-label">Archived originals stay here. Restore and move controls aren’t available yet.</p>
      ) : null}
      {visible.length ? (
        <div className="cd-table-wrap">
          <table className="cd-table">
            <thead>
              <tr>
                <th>Document</th>
                <th>Horse</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((document) => (
                <tr
                  key={document.id}
                  aria-current={document.id === currentId || undefined}
                  tabIndex={document.id === currentId ? -1 : undefined}
                  aria-label={`${document.title} library actions`}
                >
                  <td>
                    <strong>{document.fileName || document.title}</strong>
                    <div className="cd-label">{storedFileLabel(document)}</div>
                  </td>
                  <td>{horses.find((horse) => horse.id === document.horseId)?.name ?? 'Unassigned'}</td>
                  <td>
                    {archived ? 'Archived' : document.state === 'Queued' ? 'Reading' : documentShareStatus(document)}
                  </td>
                  <td>
                    <div className="inline-actions inline-actions--card">
                      {hasStoredFile(document) ? (
                        <button
                          className="cat-btn"
                          disabled={Boolean(openingDocumentId)}
                          onClick={() => onOpen(document)}
                        >
                          {openingDocumentId === document.id ? 'Opening...' : 'Open file'}
                        </button>
                      ) : (
                        <span>No original file attached</span>
                      )}
                      {onDownload && hasStoredFile(document) ? (
                        <button
                          className="cat-btn"
                          disabled={Boolean(openingDocumentId)}
                          onClick={() => onDownload(document)}
                        >
                          Download original
                        </button>
                      ) : null}
                      {document.state === 'Ready' && document.horseId && onDetails && (
                        <button type="button" className="cat-btn" onClick={() => onDetails(document)}>
                          Review horse details
                        </button>
                      )}
                      {!archived ? (
                        <button className="cat-btn" onClick={() => onReview(document)}>
                          {document.state === 'Ready'
                            ? 'Ownership'
                            : document.state === 'Queued'
                              ? 'Reading'
                              : 'Review'}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>
          {onShowLibrary
            ? 'This document is unavailable. Search again or browse the library.'
            : archived
              ? 'No archived documents'
              : 'No active documents'}
        </p>
      )}
    </section>
  );
}
