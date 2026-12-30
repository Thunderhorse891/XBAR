import { Camera } from 'lucide-react';
import type { RefObject } from 'react';

// Share the upload pipeline and file list with the normal picker. iOS needs
// the native click in the original tap, before any async work.
export function DocumentCamera({ input, disabled }: { input: RefObject<HTMLInputElement | null>; disabled: boolean }) {
  function capture() {
    const picker = input.current;
    if (!picker) return;
    const accept = picker.accept;
    const multiple = picker.multiple;
    const restore = () => {
      picker.removeEventListener('change', restore);
      picker.removeEventListener('cancel', restore);
      picker.removeAttribute('capture');
      picker.accept = accept;
      picker.multiple = multiple;
    };
    picker.addEventListener('change', restore);
    picker.addEventListener('cancel', restore);
    picker.multiple = false;
    picker.accept = 'image/*';
    picker.setAttribute('capture', 'environment');
    try {
      picker.click();
    } catch {
      restore();
    }
  }
  return (
    <button type="button" className="xs-btn cd-camera" disabled={disabled} onClick={capture}>
      <Camera size={19} aria-hidden /> Take photo
    </button>
  );
}
