import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Link2, Minus, Plus, RotateCcw } from 'lucide-react';
import { ensurePdfWorkerConfigured } from '@/lib/documentIntelligence';
import { saveBlobAsFile } from '@/lib/fileDownload';
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from 'pdfjs-dist';

type Source = { blob?: Blob; url?: string; name: string; notices: string[]; expiresAt?: number };

// Rendering and downloading use the same Blob. A transient read failure must
// retry the existing PDF, never generate a second billable packet.
// Saved copies can retry the original read. Only the creation wizard supplies
// onShareReady and gets the private link and PDF export controls.
export function PacketPreview({
  source,
  onShareReady,
  onRetry,
}: {
  source: Source;
  onShareReady?: (ready: boolean) => void;
  onRetry?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const focusPoint = useRef<{ x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [reading, setReading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [artifact, setArtifact] = useState<{ blob: Blob; pdf: PDFDocumentProxy }>();
  const [page, setPage] = useState(1);
  const [rendered, setRendered] = useState<{ page: number; zoom: number }>();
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
    setRendered(undefined);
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
      // Rasterise at the new scale, keeping each backing canvas under 8 MP
      // so a large scan cannot exhaust mobile Safari's canvas memory.
      const scale = Math.min(1200 / base.width, 1650 / base.height) * Math.min(2, zoom);
      const viewport = sheet.getViewport({ scale });
      target.width = viewport.width;
      target.height = viewport.height;
      const job = sheet.render({ canvas: target, viewport });
      cancel = () => job.cancel();
      await job.promise;
      // A damaged text layer should not hide a page that rendered successfully.
      const content = await sheet.getTextContent().catch(() => ({ items: [] }));
      if (!abandoned) {
        setText(
          content.items
            .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
            .join('')
            .trim(),
        );
        setRendered({ page, zoom });
      }
    })().catch(() => {
      if (!abandoned) setError('This page could not be displayed. Retry the preview.');
    });
    return () => {
      abandoned = true;
      cancel?.();
    };
  }, [artifact, page, zoom]);

  const ready = Boolean(!error && artifact && rendered?.page === page && rendered.zoom === zoom);
  const magnify = (factor: number) => {
    const view = viewportRef.current;
    if (view && factor > 1) {
      focusPoint.current = {
        x: view.scrollLeft === 0 ? 0 : (view.scrollLeft + view.clientWidth / 2) / zoom,
        y: view.scrollTop === 0 ? 0 : (view.scrollTop + view.clientHeight / 2) / zoom,
      };
    }
    setZoom(factor);
  };
  useLayoutEffect(() => {
    const view = viewportRef.current;
    if (!view || !ready) return;
    const center = focusPoint.current;
    view.scrollLeft = center ? center.x * zoom - view.clientWidth / 2 : 0;
    view.scrollTop = center ? center.y * zoom - view.clientHeight / 2 : 0;
    focusPoint.current = null;
  }, [ready, zoom, reading, page]);
  useEffect(() => {
    onShareReady?.(Boolean(ready && url && !expired));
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
  const pending = error ? 'Retry the preview to inspect the PDF.' : ready ? '' : 'Opening the PDF…';
  return (
    <section className="packet-viewer" aria-label="Buyer preview">
      <div className="packet-navigation">
        <div>
          <button
            type="button"
            className="cat-btn"
            aria-label="Previous page"
            title={pending || (page <= 1 ? 'First page' : 'Previous page')}
            disabled={!ready || page <= 1}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft size={20} />
          </button>
          <span role="status">
            {error ? 'Unavailable' : ready ? 'Page ' + page + ' of ' + artifact?.pdf.numPages : 'Loading PDF…'}
          </span>
          <button
            type="button"
            className="cat-btn"
            aria-label="Next page"
            title={pending || (page === artifact?.pdf.numPages ? 'Last page' : 'Next page')}
            disabled={!ready || page === (artifact?.pdf.numPages ?? 1)}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight size={20} />
          </button>
        </div>
        {!reading && (
          <div>
            <button
              type="button"
              className="cat-btn"
              aria-label="Zoom out"
              title={pending || (zoom === 1 ? 'Already at page width' : 'Zoom out')}
              disabled={!ready || zoom <= 1}
              onClick={() => magnify(zoom - 0.5)}
            >
              <Minus size={17} />
            </button>
            <button
              type="button"
              className="cat-btn"
              aria-label="Fit width"
              title={pending || (zoom === 1 ? 'Already at page width' : 'Fit width')}
              disabled={!ready || zoom === 1}
              onClick={() => magnify(1)}
            >
              {zoom * 100}%
            </button>
            <button
              type="button"
              className="cat-btn"
              aria-label="Zoom in"
              title={pending || (zoom === 3 ? 'Maximum zoom' : 'Zoom in')}
              disabled={!ready || zoom >= 3}
              onClick={() => magnify(zoom + 0.5)}
            >
              <Plus size={17} />
            </button>
          </div>
        )}
        <button
          className="cat-btn packet-mode"
          type="button"
          aria-label={reading ? 'Show PDF' : 'Read page text'}
          title={pending || (reading ? 'Show PDF' : 'Read page text')}
          disabled={!ready}
          onClick={() => setReading(!reading)}
        >
          {reading ? 'PDF' : 'Text'}
        </button>
      </div>
      <div
        className="packet-sheet"
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label={reading ? 'PDF page text' : 'PDF page, ' + zoom * 100 + '% zoom'}
      >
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
            <button
              type="button"
              className="cat-btn"
              onClick={() => {
                if (onRetry) return onRetry();
                setZoom(1);
                setReading(false);
                setAttempt((value) => value + 1);
              }}
            >
              <RotateCcw size={16} />
              Retry preview
            </button>
          </div>
        ) : (
          <>
            <canvas
              ref={canvas}
              role="img"
              aria-label={'Buyer PDF, page ' + page}
              style={{ display: ready && !reading ? 'block' : 'none', width: zoom * 100 + '%' }}
            />
            {ready && (
              <p className={reading ? 'packet-readable' : 'sr-only'}>
                {text || 'No embedded text on this page. Open the PDF view to inspect the image.'}
              </p>
            )}
          </>
        )}
      </div>
      {onShareReady && (
        <div className="packet-output">
          <div className="packet-buttons">
            <button
              className={'cat-btn' + (url && !expired ? ' cat-primary' : '')}
              type="button"
              aria-describedby="packet-privacy"
              title={!url || expired ? notice : pending || 'Copy Private Link'}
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
              title={pending || 'Download PDF'}
              onClick={() => void save()}
            >
              <Download size={16} />
              Download PDF
            </button>
          </div>
          <p id="packet-privacy">{notice}</p>
          <div role="status">{expired && status === 'Private link copied.' ? '' : status}</div>
          {manual && url && !expired && (
            <input aria-label="Private link" readOnly value={url} onFocus={(e) => e.target.select()} />
          )}
        </div>
      )}
    </section>
  );
}
