import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { sortBuyerRoomEvents } from '@/lib/buyerDealRoom';
import { loadPublicBuyerRoomEventsFromCloud } from '@/lib/cloudWorkspace';
import { useXbarStore } from '@/store/useXbarStore';
import { useCloudStore } from '@/store/useCloudStore';
import type { BuyerRoomEvent, HorseRecord } from '@/types/xbar';

function when(at: string) {
  const date = new Date(at);
  if (!Number.isFinite(+date)) return '';
  const mins = Math.floor((Date.now() - date.getTime()) / 60000);
  if (mins >= 0 && mins < 60) return mins < 1 ? 'Just now' : mins + 'm ago';
  if (mins >= 60 && mins < 1440) return Math.floor(mins / 60) + 'h ago';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const labels = {
  'packet-shared': 'shared a packet',
  'packet-viewed': 'viewed a packet',
  'packet-downloaded': 'downloaded a packet',
};

type Props = { roster: HorseRecord[] };

export function PacketActivity({ roster }: Props) {
  // Re-mount when identity changes, so even a late fetch can never mix two
  // ranches' activity. Viewing the dashboard never writes into the store.
  const workspaceId = useCloudStore((s) => s.workspaceId);
  const accountId = useCloudStore((s) => s.session?.user.id);
  return (
    <ActivityList
      key={JSON.stringify([workspaceId, accountId])}
      roster={roster}
      connected={Boolean(workspaceId && accountId)}
    />
  );
}

function ActivityList({ roster, connected }: Props & { connected: boolean }) {
  const stored = useXbarStore((s) => s.buyerRoomEvents);
  const [expanded, setExpanded] = useState(false);
  const [remote, setRemote] = useState<BuyerRoomEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void loadPublicBuyerRoomEventsFromCloud().then((result) => {
      if (!live) return;
      if (result.ok) setRemote(result.events);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [connected]);
  const byId = useMemo(() => new Map(roster.map((h) => [h.id, h.name])), [roster]);
  const rows = useMemo(() => {
    const unique = new Map([...stored, ...(remote ?? [])].map((e) => [e.id, e]));
    return sortBuyerRoomEvents(
      Array.from(unique.values()).filter(
        (e) => byId.has(e.horseId) && Object.prototype.hasOwnProperty.call(labels, e.kind),
      ),
    );
  }, [byId, stored, remote]);
  return (
    <section className="xb-activity" aria-labelledby="packet-activity">
      <div className="ranch-heading">
        <h2 id="packet-activity">Packet activity</h2>
        {rows.length > 2 ? (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Show less' : 'View all'}
          </button>
        ) : (
          <Link to="/sales">View all</Link>
        )}
      </div>
      {failed && (
        <p role="status" className="xb-note">
          Couldn’t refresh activity. Only saved events are shown.
        </p>
      )}
      {!rows.length && !failed && (
        <p className="xb-note">
          {connected && !remote ? 'Checking for activity…' : 'Shared links and packet downloads will appear here.'}
        </p>
      )}
      {(expanded ? rows : rows.slice(0, 2)).map((e) => {
        const name = e.actor?.trim() || 'Visitor';
        const initials = name
          .split(/\s+/)
          .slice(0, 2)
          .map((w) => w[0])
          .join('')
          .toUpperCase();
        // A public listing view is not proof of a file download or PDF view.
        const label =
          e.kind === 'packet-viewed' && e.id.startsWith('public-share-')
            ? 'opened a shared profile'
            : labels[e.kind as keyof typeof labels];
        return (
          <Link key={e.id} className="xb-event" to={'/sale-packets?horse=' + encodeURIComponent(e.horseId)}>
            <span aria-hidden>{initials}</span>
            <span>
              <strong>{name}</strong> {label}
              <small>{byId.get(e.horseId)}</small>
            </span>
            <time dateTime={e.at}>{when(e.at)}</time>
          </Link>
        );
      })}
    </section>
  );
}
