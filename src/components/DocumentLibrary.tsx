import { useState } from 'react';
import { Search } from 'lucide-react';
import { Panel, Pill } from '@/components/app-ui';
import { EmptyState } from '@/components/EmptyState';
import { hasStoredFile, storedFileLabel } from '@/lib/storedFiles';
import type { DocumentRecord, HorseRecord } from '@/types/xbar';

/** Browsing only: recovery mutations await an authoritative cloud lifecycle guard. */
export function DocumentLibrary({
  initiallyArchived = false,
  focusRecord,
  onFocusTarget,
  documents,
  horses,
  openingDocumentId,
  onOpen,
  onDownload,
  onReview,
}: {
  initiallyArchived?: boolean;
  focusRecord?: string;
  onFocusTarget?: (row: HTMLTableRowElement | null) => void;
  documents: DocumentRecord[];
  horses: HorseRecord[];
  openingDocumentId: string;
  onOpen: (document: DocumentRecord) => void;
  onDownload?: (document: DocumentRecord) => void;
  onReview: (document: DocumentRecord) => void;
}) {
  const [archived, setArchived] = useState(initiallyArchived);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const byHorse = new Map(horses.map((horse) => [horse.id, horse]));
  const activeCount = documents.filter((document) => document.state !== 'Archived').length;
  const visible = documents.filter((document) => {
    if ((document.state === 'Archived') !== archived) return false;
    if (!term) return true;
    const horse = document.horseId ? byHorse.get(document.horseId) : undefined;
    return [
      document.title,
      document.type,
      horse?.name,
      horse?.barnName,
      horse?.registrationNumber,
      horse?.aqhaNumber,
      document.entities?.horseName,
      document.entities?.registrationNumber,
    ].some((value) => value?.toLowerCase().includes(term));
  });
  return (
    <Panel title="Document library" description="View current and archived originals.">
      <label className="documents-search">
        <Search size={18} aria-hidden="true" />
        <input
          type="search"
          aria-label="Search documents"
          placeholder="File, horse or registration"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className="inline-actions" role="group" aria-label="Document library filter">
        <button
          className={`button button--${archived ? 'ghost' : 'primary'} button--compact`}
          aria-pressed={!archived}
          onClick={() => setArchived(false)}
        >
          Active ({activeCount})
        </button>
        <button
          className={`button button--${archived ? 'primary' : 'ghost'} button--compact`}
          aria-pressed={archived}
          onClick={() => setArchived(true)}
        >
          Archived ({documents.length - activeCount})
        </button>
      </div>
      {archived ? (
        <p className="stack-item__copy">
          Archived originals stay here. Restore and move controls aren’t available yet.
        </p>
      ) : null}
      {visible.length ? (
        <div className="table-shell documents-library">
          <table className="data-table">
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
                  ref={focusRecord === document.id ? onFocusTarget : undefined}
                  tabIndex={-1}
                  aria-label={`${document.title} library actions`}
                >
                  <td>
                    {document.title}
                    <div className="stack-item__copy">{storedFileLabel(document)}</div>
                  </td>
                  <td>{horses.find((horse) => horse.id === document.horseId)?.name ?? 'Unassigned'}</td>
                  <td>
                    <Pill tone="slate">{document.state}</Pill>
                  </td>
                  <td>
                    <div className="inline-actions inline-actions--card">
                      {hasStoredFile(document) ? (
                        <button
                          className="button button--ghost button--compact"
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
                          className="button button--ghost button--compact"
                          disabled={Boolean(openingDocumentId)}
                          onClick={() => onDownload(document)}
                        >
                          Download original
                        </button>
                      ) : null}
                      {!archived ? (
                        <button className="button button--ghost button--compact" onClick={() => onReview(document)}>
                          Review
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : term ? (
        <EmptyState
          title="No matching documents"
          description={archived ? 'Searching archived files.' : 'Searching active files.'}
          action={
            <button type="button" className="button button--ghost" onClick={() => setQuery('')}>
              Clear search
            </button>
          }
        />
      ) : (
        <EmptyState
          title={archived ? 'No archived documents' : 'No active documents'}
          description={
            archived
              ? 'Documents removed from review appear here.'
              : 'Upload a file, or check Archived for retained originals.'
          }
        />
      )}
    </Panel>
  );
}
