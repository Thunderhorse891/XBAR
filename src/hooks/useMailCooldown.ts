import { useEffect, useRef, useState } from 'react';
import { sha256 } from '@/lib/sha256';

const WAIT_MS = 60_000;

// A convenience guard against accidental repeat taps. The provider owns rate
// limits across sessions. Never save the address or credentials in the marker.
export function useMailCooldown(action: 'confirmation' | 'reset' | 'code', email: string) {
  const key = 'xbar-mail-' + action;
  const recipient = sha256(email.trim().toLowerCase());
  const [marker, setMarker] = useState(() => {
    try {
      return sessionStorage.getItem(key) || '';
    } catch {
      return '';
    }
  });
  const [now, setNow] = useState(Date.now);
  const [addressKey, expires] = marker.split(':');
  const until = Number(expires);
  const seconds =
    addressKey === recipient && Number.isFinite(until) && until <= now + WAIT_MS
      ? Math.max(0, Math.ceil((until - now) / 1000))
      : 0;
  const active = seconds > 0;
  const claimed = useRef('');
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [active, marker]);

  const start = () => {
    const time = Date.now();
    const [lastRecipient, lastUntil] = claimed.current.split(':');
    if (active || (lastRecipient === recipient && time < Number(lastUntil))) return false;
    const value = recipient + ':' + (time + WAIT_MS);
    claimed.current = value;
    setNow(time);
    setMarker(value);
    try {
      sessionStorage.setItem(key, value);
    } catch {
      // If storage is blocked the same screen still enforces the wait.
    }
    return true;
  };
  return { seconds, start };
}
