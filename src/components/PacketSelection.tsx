import { useMemo, useState } from 'react';
import { ArrowRight, Eye, FileText, LockKeyhole } from 'lucide-react';
import { ConfirmActionDialog } from '@/components/ConfirmActionDialog';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useDayKey } from '@/hooks/useDayKey';
import { buildExpiryRadar } from '@/lib/documentExpiry';
import { readPacketDraft, savePacketDraft } from '@/lib/salePacketDraft';
import { realWorkspaceName } from '@/lib/workspaceIdentity';
import { useUiStore } from '@/store/useUiStore';
import { useXbarStore } from '@/store/useXbarStore';
import type { DocumentRecord, HorseRecord } from '@/types/xbar';

type PacketSelectionProps = {
  scope: string;
  horse: HorseRecord;
  records: DocumentRecord[];
  onBuild: (ids: string[]) => void;
};

export function PacketHorseDetails({ horse }: { horse: HorseRecord }) {
  return <p>{[horse.foaledOn?.slice(0, 4), horse.sex, horse.breed, horse.color].filter(Boolean).join(' · ')}</p>;
}

// The studio keys this component by account, workspace and horse. Freeze the
// offered IDs when opened so a later upload never silently enters the selection.
export function PacketSelection({ scope, horse, records, onBuild }: PacketSelectionProps) {
  const [ids, setIds] = useState(() => readPacketDraft(scope, horse.id)?.selectedDocIds ?? records.map((r) => r.id));
  const [preview, setPreview] = useState(false);
  const [replaceDraft, setReplaceDraft] = useState<string | null>(null);
  const profile = useXbarStore((s) => s.workspaceProfile);
  const pushToast = useUiStore((s) => s.pushToast);
  const ranch = realWorkspaceName(profile.ranchName) || realWorkspaceName(profile.businessName);
  const dayKey = useDayKey();
  const originals = useXbarStore((s) => s.documents);
  const due = useMemo(() => {
    // Match the expiry radar's saved exam dates, only for eligible files.
    const eligible = new Set(records.map((r) => r.id));
    const dated = originals.filter((r) => r.horseId === horse.id && eligible.has(r.id));
    // Each attachment remains selectable even after a renewal. Run the
    // calendar rule independently so a newer certificate cannot hide it.
    const today = new Date(dayKey + 'T12:00:00');
    const warnings = dated.flatMap((doc) => {
      const { expired, under30 } = buildExpiryRadar([doc], [horse], today);
      return [...expired, ...under30];
    });
    return new Map(warnings.map((item) => [item.documentId, item]));
  }, [records, horse, dayKey, originals]);
  const selected = new Set(ids);
  const included = records.filter((r) => selected.has(r.id));
  const changed = included.length !== ids.length;
  const disabled = changed || !included.length;

  const save = () => {
    setReplaceDraft(null);
    if (disabled) return;
    const previous = readPacketDraft(scope, horse.id);
    savePacketDraft(scope, {
      horseId: horse.id,
      step: 0,
      buyerName: '',
      buyerEmail: '',
      watermark: '',
      ...previous,
      selectedDocIds: ids,
    });
    pushToast({
      title: 'Draft saved for ' + horse.name,
      message: 'This tab keeps one draft until you reload, close the tab or open the builder.',
      tone: 'success',
    });
  };
  const requestSave = () => {
    const other = useXbarStore
      .getState()
      .horses.find((candidate) => candidate.id !== horse.id && readPacketDraft(scope, candidate.id));
    if (other) setReplaceDraft(other.name);
    else save();
  };

  const build = () => {
    setPreview(false);
    onBuild(ids);
  };
  return (
    <>
      <div className="packet-label">
        <h3>{records.length ? 'Choose records' : 'No shareable records'}</h3>
        {records.length > 0 && (
          <span aria-live="polite">
            {included.length} of {records.length} selected
          </span>
        )}
      </div>
      {changed && (
        <div className="packet-warning" role="alert">
          Some records are no longer available. Check your selection.
          <button type="button" className="packet-link" onClick={() => setIds(included.map((r) => r.id))}>
            Use current selection
          </button>
        </div>
      )}
      {records.length ? (
        <>
          <div className="packet-options">
            {records.map((record) => {
              const alert = due.get(record.id);
              return (
                <label key={record.id} className="packet-option">
                  <input
                    type="checkbox"
                    aria-label={'Include ' + record.title}
                    checked={selected.has(record.id)}
                    onChange={(event) =>
                      setIds(event.target.checked ? [...ids, record.id] : ids.filter((id) => id !== record.id))
                    }
                  />
                  <span>{record.title}</span>
                  {alert?.expiresOn && (
                    <time dateTime={alert.expiresOn} title={alert.basis}>
                      {alert.urgency === 'expired'
                        ? 'Overdue'
                        : new Date(alert.expiresOn + 'T12:00:00').toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                          })}
                    </time>
                  )}
                </label>
              );
            })}
          </div>
          <p className="packet-privacy">
            <LockKeyhole size={14} aria-hidden />
            Only selected records appear in the preview.
          </p>
          <Dialog open={preview} onOpenChange={setPreview}>
            <DialogTrigger asChild>
              <button className="cat-btn cat-primary packet-start" disabled={disabled}>
                <Eye size={18} />
                Preview packet
              </button>
            </DialogTrigger>
            <DialogContent className="catalog packet-modal packet-selection-preview">
              <div className="packet-top">
                <DialogTitle>Buyer preview</DialogTitle>
              </div>
              <div className="packet-body">
                <div className="packet-identity">
                  {ranch && <div className="cat-eyebrow">{ranch}</div>}
                  <h3>{horse.name}</h3>
                  <PacketHorseDetails horse={horse} />
                </div>
                <div className="cat-eyebrow">{included.length} selected</div>
                {included.map((r) => (
                  <div key={r.id} className="packet-doc">
                    <FileText size={17} />
                    {r.title}
                  </div>
                ))}
                {changed && <p role="alert">Records changed. Edit your selection before continuing.</p>}
                <DialogDescription>
                  Selection only. Review disclosures and the finished PDF before sharing.
                </DialogDescription>
              </div>
              <footer className="packet-footer">
                <button className="cat-btn cat-primary" disabled={disabled} onClick={build}>
                  Build packet <ArrowRight size={17} />
                </button>
                <button className="cat-btn" onClick={() => setPreview(false)}>
                  Edit selection
                </button>
              </footer>
            </DialogContent>
          </Dialog>
          <ConfirmActionDialog
            open={replaceDraft !== null && !disabled}
            title={'Replace the draft for ' + replaceDraft + '?'}
            consequences={[
              'This tab keeps one draft. Saving the selection for ' +
                horse.name +
                ' will replace the previous selection and buyer details.',
            ]}
            confirmLabel="Replace draft"
            onConfirm={save}
            onCancel={() => setReplaceDraft(null)}
          />
          <div className="packet-pair">
            <button className="cat-btn" disabled={disabled} onClick={requestSave}>
              Save draft
            </button>
            <button className="cat-btn" disabled={disabled} onClick={build}>
              Build packet <ArrowRight size={16} />
            </button>
          </div>
        </>
      ) : (
        <button className="cat-btn cat-primary packet-start" disabled={changed} onClick={build}>
          Build packet <ArrowRight size={18} />
        </button>
      )}
    </>
  );
}
