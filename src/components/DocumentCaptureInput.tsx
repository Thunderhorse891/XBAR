/** Capture joins the normal document intake; selecting a photo does not save it. */
export function DocumentCaptureInput({ disabled, onCapture }: { disabled: boolean; onCapture: (file: File) => void }) {
  return (
    <label className="field-stack field-stack--wide">
      <span className="field-label">Capture document photo</span>
      <input
        className="field-input field-input--file"
        type="file"
        aria-label="Capture document photo"
        accept="image/*"
        capture="environment"
        disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (!disabled && file) onCapture(file);
          // Allow another shot (including the same camera filename) without losing the queue.
          event.currentTarget.value = '';
        }}
      />
      <span className="stack-item__copy">Photo selected only. Choose Add docs to read, save and review it.</span>
    </label>
  );
}
