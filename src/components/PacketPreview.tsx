import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Link2, RotateCcw } from 'lucide-react';
import { ensurePdfWorkerConfigured } from '@/lib/documentIntelligence';
import { saveBlobAsFile } from '@/lib/fileDownload';
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from 'pdfjs-dist';

type Source = { blob?: Blob; url?: string; name: string; notices: string[]; expiresAt?: number };

// Rendering and downloading use the same Blob. A transient read failure must
// retry the existing PDF, never generate a second billable packet.
export function PacketPreview({ source, onShareReady }: { source: Source; onShareReady: (ready: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [artifact, setArtifact] = useState<{ blob: Blob; pdf: PDFDocumentProxy }>();
  const [page, setPage] = useState(1);
  const [rendered, setRendered] = useState(0);
  const [status, setStatus] = useState('');
  const [manual, setManual] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [expired, setExpired] = useState(false);
  const { url, blob: local, expiresAt } = source;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  useEffect(() => {
    const controller = new AbortController();
    let task: PDFDocumentLoadingTask | undefined;
    setArtifact(undefined);
    setRendered(0);
    setError('');
    setStatus('');
    setManual(false);
    void (async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      let blob = local;
      if (!blob && url) {
        const response = await fetch(url, {
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
        if (!response.ok) throw Error('The private link is unavailable. Check the connection or expiration.');
        blob = await response.blob();
      }
      if (!blob) throw Error('This packet has no PDF. Return to the horse and prepare a new packet.');
      const { getDocument } = await ensurePdfWorkerConfigured();
      const data = await blob.arrayBuffer();
      if (controller.signal.aborted) return;
      task = getDocument({ data });
      const pdf = await task.promise;
      if (!controller.signal.aborted) setArtifact({ blob, pdf });
    })().catch(() => {
      if (!controller.signal.aborted)
        setError('Could not open the PDF. Check your connection or the link expiry, then retry.');
    });
    return () => {
      controller.abort();
      void task?.destroy();
    };
  }, [attempt, local, url]);
  useEffect(() => {
    if (!artifact || !canvas.current) return;
    let abandoned = false;
    let cancel: (() => void) | undefined;
    const target = canvas.current;
    void (async () => {
      const sheet = await artifact.pdf.getPage(page);
      if (abandoned) return;
      const base = sheet.getViewport({ scale: 1 });
      const viewport = sheet.getViewport({ scale: Math.min(1250 / base.width, 1680 / base.height) });
      target.width = viewport.width;
      target.height = viewport.height;
      const job = sheet.render({ canvas: target, viewport });
      cancel = () => job.cancel();
      await job.promise;
      const content = await sheet.getTextContent();
      if (!abandoned) {
        setText(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
        setRendered(page);
      }
    })().catch(() => {
      if (!abandoned) setError('This page could not be displayed. Retry the preview.');
    });
    return () => {
      abandoned = true;
      cancel?.();
    };
  }, [artifact, page]);

  const ready = Boolean(!error && artifact && rendered === page);
  useEffect(() => {
    onShareReady(Boolean(ready && url && !expired));
  }, [ready, url, expired, onShareReady]);
  const copy = async () => {
    if (!url || expired || !ready) return;
    try {
      await navigator.clipboard.writeText(url);
      setManual(false);
      setStatus('Private link copied.');
    } catch {
      setStatus('Clipboard unavailable. Select and copy the link below.');
      setManual(true);
    }
  };
  const save = async () => {
    if (!ready || !artifact) return;
    const result = await saveBlobAsFile(source.name, artifact.blob);
    setStatus(result.ok ? (result.via === 'browser' ? 'Download requested.' : 'Share sheet opened.') : result.reason);
  };
  const notice = url
    ? expired
      ? 'Link expired. Prepare a new packet to share again.'
      : 'Anyone with this link can open the PDF' +
        (expiresAt ? ' until ' + new Date(expiresAt).toLocaleString() : '') +
        '.'
    : 'Private links require a connected cloud workspace. This PDF stays on your device.';
  return (
    <section className="packet-viewer" aria-label="Buyer preview">
      {source.notices.length > 0 && (
        <div className="packet-warning" role="alert">
          <strong>Files missing from the PDF</strong>
          <ul>
            {source.notices.map((entry, i) => (
              <li key={i}>{entry}</li>
            ))}
          </ul>
        </div>
      )}
      {error ? (
        <div role="alert" className="packet-warning">
          {error}{' '}
          <button type="button" className="cat-btn" onClick={() => setAttempt((value) => value + 1)}>
            <RotateCcw size={16} />
            Retry preview
          </button>
        </div>
      ) : (
        <>
          <div className="packet-navigation">
            <button
              className="cat-btn"
              aria-label="Previous page"
              disabled={!ready || page <= 1}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft size={18} />
            </button>
            <span role="status">{ready ? 'Page ' + page + ' of ' + artifact?.pdf.numPages : 'Loading PDF…'}</span>
            <button
              className="cat-btn"
              aria-label="Next page"
              disabled={!ready || page === (artifact?.pdf.numPages ?? 1)}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          <canvas
            ref={canvas}
            role="img"
            aria-label={'Buyer PDF, page ' + page}
            style={{ display: ready ? 'block' : 'none' }}
          />
          {ready && text.trim() && <p className="sr-only">{text}</p>}
        </>
      )}
      <div className="packet-output">
        <div className="packet-buttons">
          <button
            className={'cat-btn' + (url && !expired ? ' cat-primary' : '')}
            type="button"
            aria-describedby="packet-privacy"
            disabled={!ready || !url || expired}
            onClick={() => void copy()}
          >
            <Link2 size={16} />
            Copy Private Link
          </button>
          <button
            className={'cat-btn' + (!url || expired ? ' cat-primary' : '')}
            type="button"
            disabled={!ready}
            onClick={() => void save()}
          >
            <Download size={16} />
            Download PDF
          </button>
        </div>
        <p id="packet-privacy">{notice}</p>
        <div role="status">{status}</div>
        {manual && url && !expired && (
          <input aria-label="Private link" readOnly value={url} onFocus={(e) => e.target.select()} />
        )}
      </div>
    </section>
  );
}
