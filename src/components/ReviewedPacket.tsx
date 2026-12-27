import { useEffect, useState } from 'react';
import { Download, Eye, FileText, LockKeyhole, Link2, Copy as CopyIcon, Unlink } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { XbarMark } from '@/components/BrandMark';
import { buildApiUrl, hasBackendIdentity } from '@/lib/backendApi';
import { saveBlobAsFile } from '@/lib/fileDownload';
import { useCloudStore } from '@/store/useCloudStore';
import './reviewedPacket.css';

type Field = { label: string; value: string };
type Copy = { name: string; fields: Field[]; records: { type: string; dates: Field[] }[] };
type Options = Omit<Copy, 'fields'> & { fields: (Field & { id: string })[] };
type Auth = { workspaceId: string; accessToken: string };
type Link = { id: string; url: string; expiresAt: string; emailed: boolean };
type Item = { share_id: string; horse_id: string; created_at: string; expires_at: string };
type Request = Record<string, unknown>;

async function request(params: Request, auth?: Auth) {
  const response = await fetch(buildApiUrl('/api/buyer/packet'), {
    method: 'POST',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer ' + auth.accessToken } : {}) },
    body: JSON.stringify({ ...params, workspaceId: auth?.workspaceId }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.message || 'Packet service unavailable. Please try again.');
  }
  return response;
}
async function read<T>(params: Request, auth?: Auth): Promise<T> {
  const result = await (await request(params, auth)).json();
  if (!result.ok) throw new Error('Could not confirm this action. Check the active links.');
  return result;
}
function reason(error: unknown) {
  return error instanceof Error ? error.message : 'Could not open this packet. Try again.';
}

function Facts({ items }: { items: Field[] }) {
  return (
    <dl>
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
function BuyerCopy({ copy, params, auth }: { copy: Copy; params: Request; auth?: Auth }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(output: 'pdf' | number) {
    setBusy(true);
    setError('');
    try {
      const file = await (await request({ ...params, output }, auth)).blob();
      if (file.type !== 'application/pdf' || file.size === 0) throw new Error('The file could not be verified.');
      const result = await saveBlobAsFile(
        output === 'pdf' ? 'XBAR-packet.pdf' : 'XBAR-record-' + (output + 1) + '.pdf',
        file,
      );
      if (!result.ok) setError(result.reason);
    } catch (e) {
      setError(reason(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="xb-copy" aria-label="Buyer packet">
      <header className="xb-copy__cover">
        <div>
          <XbarMark title="XBAR" width={86} height={48} />
          <span>
            <LockKeyhole size={14} aria-hidden />
            Private packet
          </span>
        </div>
        <h2>{copy.name}</h2>
        <div className="xb-copy__label">Seller-reviewed records</div>
      </header>
      {copy.fields.length > 0 && <Facts items={copy.fields} />}
      <button type="button" className="xs-btn xs-btn--primary" disabled={busy} onClick={() => void save('pdf')}>
        <Download size={18} aria-hidden /> Download packet PDF
      </button>
      {copy.records.map((record, i) => (
        <section key={i}>
          <h3>
            <FileText size={18} aria-hidden />
            {record.type}
          </h3>
          {record.dates.length ? <Facts items={record.dates} /> : <p>No dates provided.</p>}
          <button type="button" className="xs-btn" disabled={busy} onClick={() => void save(i)}>
            <Download size={16} aria-hidden /> Download {record.type} summary
          </button>
        </section>
      ))}
      <p>Seller summaries only. Ask for original certificates and verify them independently.</p>
      {busy && <p role="status">Checking access and preparing the PDF…</p>}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}

export default function PacketReader() {
  const { hash } = useLocation();
  return <PacketPage key={hash} token={hash.slice(1)} />;
}
function PacketPage({ token }: { token: string }) {
  const [copy, setCopy] = useState<Copy>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    const load = () => {
      setCopy(undefined);
      setError('');
      void read<{ copy: Copy }>({ action: 'open', token, output: 'page' })
        .then((data) => {
          if (current) setCopy(data.copy);
        })
        .catch((e) => {
          if (current) setError(reason(e));
        });
    };
    load();
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) load();
    };
    window.addEventListener('pageshow', restore);
    return () => {
      current = false;
      window.removeEventListener('pageshow', restore);
    };
  }, [token, attempt]);
  return (
    <main className="xb-reader">
      {copy ? (
        <BuyerCopy copy={copy} params={{ action: 'open', token }} />
      ) : (
        <div className="xb-copy">
          <XbarMark title="XBAR" />
          {error ? (
            <>
              <h2>Packet unavailable</h2>
              <p role="alert">{error}</p>
              <button type="button" className="xs-btn" onClick={() => setAttempt((a) => a + 1)}>
                Try again
              </button>
            </>
          ) : (
            <p role="status">Checking packet access…</p>
          )}
        </div>
      )}
    </main>
  );
}

export function PacketRelease({ auth, packetId, buyerEmail }: { auth: Auth; packetId: string; buyerEmail: string }) {
  const [options, setOptions] = useState<Options>();
  const [fields, setFields] = useState<string[]>([]);
  const [records, setRecords] = useState<number[]>([]);
  const [preview, setPreview] = useState<{ copy: Copy; approval: string }>();
  const [link, setLink] = useState<Link>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [send, setSend] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const selection = { packetId, fields, records };
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await fn();
    } catch (e) {
      setMessage(reason(e));
    } finally {
      setBusy(false);
    }
  };
  const previewParams = { action: 'preview', ...selection };
  const publish = () =>
    run(async () => {
      if (!preview) return;
      const result = await read<Link>(
        { action: 'publish', ...selection, approval: preview.approval, email: send ? buyerEmail : undefined },
        auth,
      );
      setLink(result);
      if (send) setMessage(result.emailed ? 'Link sent.' : 'Link created. Email delivery was not confirmed.');
    });
  return (
    <div className="xb-release">
      <h3>
        <LockKeyhole size={17} aria-hidden /> Private buyer link
      </h3>
      {revoked ? (
        <p role="status">Link revoked. New requests for the page and downloads are blocked.</p>
      ) : link ? (
        <div>
          <p>
            Anyone with this link can open the approved copy until {new Date(link.expiresAt).toLocaleString()}. Revoking
            cannot recall files already saved.
          </p>
          <input
            type="text"
            aria-label="Private buyer link"
            value={link.url}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            className="xs-btn xs-btn--primary"
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await navigator.clipboard.writeText(link.url);
                setMessage('Link copied.');
              })
            }
          >
            <CopyIcon size={17} aria-hidden /> Copy buyer link
          </button>
          <button
            className="xs-btn"
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await read({ action: 'revoke', id: link.id }, auth);
                setRevoked(true);
              })
            }
          >
            <Unlink size={17} aria-hidden /> Revoke link
          </button>
        </div>
      ) : !options ? (
        <>
          <p>
            Share selected facts and dates as PDF summaries. Originals, file names, owner details and notes stay
            private.
          </p>
          <button
            type="button"
            className="xs-btn xs-btn--primary"
            disabled={busy}
            onClick={() =>
              void run(async () =>
                setOptions((await read<{ options: Options }>({ action: 'options', packetId }, auth)).options),
              )
            }
          >
            Choose what buyers see
          </button>
        </>
      ) : preview ? (
        <>
          <h4>Buyer preview</h4>
          <BuyerCopy copy={preview.copy} params={{ ...previewParams, approval: preview.approval }} auth={auth} />
          <p>
            Check for personal details. Anyone with this link can view this copy for 72 hours. Revoking blocks future
            access only.
          </p>
          {buyerEmail && (
            <label>
              <input type="checkbox" checked={send} disabled={busy} onChange={(e) => setSend(e.target.checked)} />
              Also email the link to {buyerEmail}. Your seller name and reply address will appear in the email.
            </label>
          )}
          <button
            type="button"
            className="xs-btn"
            disabled={busy}
            onClick={() => {
              setPreview(undefined);
              setSend(false);
              setMessage('');
            }}
          >
            Edit selection
          </button>
          <button type="button" className="xs-btn xs-btn--primary" disabled={busy} onClick={() => void publish()}>
            {send ? 'Approve and email link' : 'Approve and create link'}
          </button>
        </>
      ) : (
        <fieldset disabled={busy}>
          <legend>{options.name} · Choose the details to publish</legend>
          <p>The horse’s name is included. Select at least one record.</p>
          {options.fields.length > 0 && <h4>Horse details</h4>}
          {options.fields.map((field) => (
            <label key={field.id}>
              <input
                type="checkbox"
                checked={fields.includes(field.id)}
                onChange={(e) =>
                  setFields(e.target.checked ? [...fields, field.id] : fields.filter((f) => f !== field.id))
                }
              />
              {field.label} · {field.value}
            </label>
          ))}
          <h4>Record summaries · {records.length} selected</h4>
          {options.records.map((record, i) => (
            <label key={i}>
              <input
                type="checkbox"
                checked={records.includes(i)}
                onChange={(e) => setRecords(e.target.checked ? [...records, i] : records.filter((r) => r !== i))}
              />
              {record.type} · {record.dates.map((d) => d.label + ' ' + d.value).join(' · ') || 'No dates provided'}
            </label>
          ))}
          <button
            type="button"
            className="xs-btn xs-btn--primary"
            disabled={!records.length || busy}
            onClick={() =>
              void run(async () =>
                setPreview(await read<{ copy: Copy; approval: string }>({ ...previewParams, output: 'page' }, auth)),
              )
            }
          >
            <Eye size={16} aria-hidden /> Preview buyer copy
          </button>
        </fieldset>
      )}
      {busy && <p role="status">Checking packet…</p>}
      {message && <p role="status">{message}</p>}
    </div>
  );
}

export function ActiveLinks({ horses }: { horses: { id: string; name: string }[] }) {
  const workspaceId = useCloudStore((s) => s.workspaceId);
  const session = useCloudStore((s) => s.session);
  const auth = { workspaceId: workspaceId || '', accessToken: session?.access_token || '' };
  if (!hasBackendIdentity(auth)) return null;
  return <LinkList key={workspaceId + ':' + session?.user.id} auth={auth} horses={horses} />;
}
function LinkList({ auth, horses }: { auth: Auth; horses: { id: string; name: string }[] }) {
  const [links, setLinks] = useState<Item[]>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function update(id?: string) {
    setBusy(true);
    setMessage('');
    try {
      if (id) await read({ action: 'revoke', id }, auth);
      const result = await read<{ links: Item[] }>({ action: 'list' }, auth);
      setLinks(result.links);
      if (id) setMessage('Link revoked. Previously saved copies remain with their recipients.');
    } catch (e) {
      setMessage(reason(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="xb-release xb-links">
      <button className="xs-btn" type="button" disabled={busy} onClick={() => void update()}>
        <Link2 size={18} aria-hidden />
        {links ? 'Refresh active links' : 'Manage private buyer links'}
      </button>
      {busy && <p role="status">Checking access…</p>}
      {links?.length === 0 && <p>No active buyer links.</p>}
      {links?.map((link) => (
        <div key={link.share_id}>
          {horses.find((h) => h.id === link.horse_id)?.name || 'Archived horse'} · Created{' '}
          {new Date(link.created_at).toLocaleString()} · Expires {new Date(link.expires_at).toLocaleString()}
          <button className="xs-btn" type="button" disabled={busy} onClick={() => void update(link.share_id)}>
            <Unlink size={17} aria-hidden /> Revoke link
          </button>
        </div>
      ))}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
