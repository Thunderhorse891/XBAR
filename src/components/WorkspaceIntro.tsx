import { useEffect, useRef } from 'react';

// Keep this presentation out of the auth and workspace-loading paths. The
// dialog can be skipped immediately and never holds up a data operation.
export function WorkspaceIntro({ ranchName, onClose }: { ranchName: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const timer = window.setTimeout(onClose, 2800);
    return () => {
      window.clearTimeout(timer);
      dialog.close();
    };
  }, [onClose]);
  return (
    <dialog ref={ref} className="xb-intro" onCancel={onClose} aria-label="XBAR">
      <button type="button" onClick={onClose} aria-label="Skip XBAR intro">
        <span className="xb-metal">
          <img
            src={import.meta.env.BASE_URL + 'brand/xbar-original-lockup-480.png'}
            alt="XBAR"
            width="480"
            height="270"
          />
        </span>
        <strong>
          Ranch records.
          <br />
          <span>Ready to share.</span>
        </strong>
        <small>{ranchName}</small>
        <span className="xb-skip-intro">Skip</span>
      </button>
    </dialog>
  );
}
