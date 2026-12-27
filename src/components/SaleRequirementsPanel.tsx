import './saleRules.css';
import { useRef, useState } from 'react';
import { CalendarDays, ChevronRight, Truck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { ActionButton, StatusChip } from '@/components/saas';
import { hasRoleCapability } from '@/lib/permissions';
import {
  assessSaleRequirements,
  checkStatuses,
  deadlineLabels,
  meetsRule,
  saleDocuments,
  saleRulesError,
  type SaleAssessment,
  type SaleCheck,
} from '@/lib/saleRequirements';
import { stableStringify } from '@/lib/relationalDiff';
import {
  deviceWorkspaceSaveUnconfirmed,
  didCommitWorkspaceWriteAfter,
  getWorkspacePersistReceipt,
} from '@/lib/workspaceStorage';
import { useCloudStore } from '@/store/useCloudStore';
import { useHorseRecord, useXbarStore } from '@/store/useXbarStore';
import type { SaleDeadline, SaleDocument, SaleRequirements } from '@/types/xbar';

function ruleAction(check: SaleCheck, alreadyReviewed: boolean) {
  if (check.status === 'processing') return { label: 'Check progress', stage: 'Processing' };
  if (alreadyReviewed && (check.status === 'review' || check.status === 'conflict'))
    return { label: 'Check original', stage: 'Library' };
  if (check.status === 'review' || check.status === 'conflict') return { label: 'Review documents', stage: 'Review' };
  if (check.status === 'unknown') return { label: 'Check original', stage: 'Library' };
  if (!meetsRule(check)) return { label: 'Upload document', stage: 'Upload' };
  return null;
}

export function SaleRequirementsPanel({
  horseId,
  checks,
  compact = false,
}: {
  horseId: string;
  checks: SaleAssessment;
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const horse = useHorseRecord(horseId);
  const documents = useXbarStore((state) => state.documents);
  const currentRole = useXbarStore((state) => state.currentRole);
  const workspaceId = useCloudStore((state) => state.workspaceId);
  const userId = useCloudStore((state) => state.session?.user.id);
  const [editing, setEditing] = useState<{ previous?: SaleRequirements; draft: SaleRequirements }>();
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  if (!horse) return null;
  const canEdit = !horse.archive && hasRoleCapability(currentRole, 'editHorse');
  const saved = horse.sale?.requirements;
  const draft = canEdit ? editing?.draft : undefined;
  const rules = draft ?? saved;
  const result = draft ? assessSaleRequirements(horse, documents, new Date(), draft) : checks;
  const update = (patch: Partial<SaleRequirements>) => {
    if (!editing) return;
    setMessage('');
    setEditing({ ...editing, draft: { ...editing.draft, ...patch } });
  };
  const setDeadline = (type: SaleDocument, stage: string) => {
    const required = { ...draft?.required };
    if (stage === 'sale' || stage === 'pickup') required[type] = stage;
    else delete required[type];
    update({ required, ...(!required.Coggins ? { cogginsMonths: undefined } : {}) });
  };

  const save = async () => {
    if (pending.current || !draft || !editing || result.error) return;
    pending.current = true;
    setSaving(true);
    const sameWorkspace = () => {
      const cloud = useCloudStore.getState();
      return cloud.workspaceId === workspaceId && cloud.session?.user.id === userId;
    };
    try {
      if (!sameWorkspace()) return;
      const previous = getWorkspacePersistReceipt();
      const outcome = useXbarStore.getState().setSaleRequirements(horseId, draft, editing.previous);
      if (!outcome.ok) {
        setMessage(outcome.message);
        return;
      }
      const persisted = await didCommitWorkspaceWriteAfter(previous);
      if (!sameWorkspace()) return;
      const applied = useXbarStore.getState().horses.find((item) => item.id === horseId)?.sale.requirements;
      if (outcome.id !== horseId || stableStringify(applied) !== stableStringify(draft)) {
        setMessage('Sale rules changed. Review the current horse before trying again.');
        return;
      }
      setEditing(undefined);
      setMessage(
        persisted
          ? 'Sale rules saved on this device.' + (userId ? ' Check cloud sync separately.' : '')
          : deviceWorkspaceSaveUnconfirmed,
      );
    } catch {
      setMessage('Could not confirm these rules. Check the horse record before trying again.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  function nextCheck(stage: SaleDeadline) {
    const rows = result[stage];
    const check = rows.find((item) => !meetsRule(item)) ?? rows.find((item) => item.status === 'expiring') ?? rows[0];
    if (!check) return null;
    const action = ruleAction(
      check,
      documents.some((doc) => doc.id === check.documentId && doc.state === 'Ready'),
    );
    const canAct =
      action &&
      (action.stage === 'Library' ||
        hasRoleCapability(currentRole, action.stage === 'Upload' ? 'uploadDocuments' : 'reviewDocuments'));
    const content = (
      <>
        {stage === 'sale' ? <CalendarDays size={19} aria-hidden /> : <Truck size={19} aria-hidden />}
        <span>
          <small>
            {deadlineLabels[stage]} · {check.deadline}
          </small>
          <strong>
            {check.status === 'meets' ? 'Selected checks met' : check.type + ' · ' + checkStatuses[check.status]}
          </strong>
          {check.status !== 'meets' && check.status !== 'missing' && <span>{check.detail}</span>}
          {check.cutoff && <span>Required draw date · {check.cutoff} or later</span>}
          {action && <b>{canAct ? action.label : 'Ask a workspace admin'}</b>}
        </span>
      </>
    );
    return canAct ? (
      <button
        type="button"
        className="packet-check"
        onClick={() => navigate('/documents?' + new URLSearchParams({ horse: horseId, stage: action.stage }))}
      >
        {content}
        <ChevronRight size={16} aria-hidden />
      </button>
    ) : (
      <div className="packet-check">{content}</div>
    );
  }

  return (
    <div className="sale-rules" aria-label="Sale paperwork" role="region">
      {compact && !draft && !result.error && (
        <div className="packet-checks">
          {nextCheck('sale')}
          {nextCheck('pickup')}
        </div>
      )}
      {draft ? (
        <fieldset disabled={saving} style={{ margin: 0, border: 0, padding: 0, minWidth: 0 }}>
          <legend style={{ fontWeight: 600, marginBottom: 12 }}>Sale rules for {horse.name}</legend>
          <div className="sale-rules__fields">
            <label>
              <span className="xs-field-label">Sale date</span>
              <input
                className="xs-input"
                type="date"
                value={draft.saleDate}
                onChange={(e) => update({ saleDate: e.target.value })}
              />
            </label>
            <label>
              <span className="xs-field-label">Pickup date</span>
              <input
                className="xs-input"
                type="date"
                value={draft.pickupDate ?? ''}
                min={draft.saleDate}
                onChange={(e) => update({ pickupDate: e.target.value })}
              />
            </label>
            {saleDocuments.map((type) => (
              <label key={type}>
                <span className="xs-field-label">{type}</span>
                <select
                  className="xs-select"
                  value={draft.required[type] ?? ''}
                  onChange={(e) => setDeadline(type, e.target.value)}
                >
                  <option value="">No check selected</option>
                  <option value="sale">{deadlineLabels.sale}</option>
                  <option value="pickup">{deadlineLabels.pickup}</option>
                </select>
              </label>
            ))}
            {draft.required.Coggins && (
              <label>
                <span className="xs-field-label">Coggins collection window</span>
                <select
                  className="xs-select"
                  value={draft.cogginsMonths ?? ''}
                  onChange={(e) =>
                    update({ cogginsMonths: e.target.value === '6' ? 6 : e.target.value === '12' ? 12 : undefined })
                  }
                >
                  <option value="">Choose window</option>
                  <option value="6">6 calendar months</option>
                  <option value="12">12 calendar months</option>
                </select>
              </label>
            )}
            <label>
              <span className="xs-field-label">Expiry warning in days (optional)</span>
              <input
                type="number"
                className="xs-input"
                min="0"
                inputMode="numeric"
                value={draft.warningDays ?? ''}
                onChange={(e) => update({ warningDays: e.target.value ? Number(e.target.value) : undefined })}
              />
            </label>
          </div>
          <p>Use the dates and requirements in your sale terms.</p>
          <div className="xs-toolbar">
            <ActionButton variant="primary" disabled={!!result.error || saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save sale rules'}
            </ActionButton>
            <ActionButton
              onClick={() => {
                setEditing(undefined);
                setMessage('');
              }}
            >
              Cancel
            </ActionButton>
          </div>
        </fieldset>
      ) : canEdit ? (
        <ActionButton
          variant={saved || compact ? 'default' : 'primary'}
          icon={<CalendarDays size={16} aria-hidden />}
          onClick={() => {
            setMessage('');
            setEditing({
              previous: saved,
              draft: saved && !saleRulesError(saved) ? saved : { saleDate: '', required: {} },
            });
          }}
        >
          {saved ? 'Edit sale rules' : 'Set sale rules'}
        </ActionButton>
      ) : (
        <p>Only a horse editor can change sale rules on an active record.</p>
      )}
      {message && <p role="status">{message}</p>}
      {compact && !draft && !result.error ? null : result.error ? (
        draft || saved ? (
          <p role="status">{result.error}</p>
        ) : null
      ) : (
        <div aria-live="polite">
          {draft && <p>Preview only. Save to apply these rules.</p>}
          {(['sale', 'pickup'] as SaleDeadline[]).map((stage) => {
            const rows = result[stage];
            if (!rows.length) return null;
            return (
              <section key={stage} aria-label={deadlineLabels[stage]}>
                <h3>
                  {deadlineLabels[stage]} · {rows[0]!.deadline}
                </h3>
                {rows.map((check) => {
                  const action = ruleAction(
                    check,
                    documents.some((doc) => doc.id === check.documentId && doc.state === 'Ready'),
                  );
                  const canAct =
                    action &&
                    (action.stage === 'Library' ||
                      hasRoleCapability(
                        currentRole,
                        action.stage === 'Upload' ? 'uploadDocuments' : 'reviewDocuments',
                      ));
                  return (
                    <div key={check.type} className="sale-rules__item">
                      <div className="xs-toolbar">
                        <strong>{check.type}</strong>
                        <StatusChip
                          tone={
                            check.status === 'meets' ? 'success' : check.status === 'expiring' ? 'warning' : 'danger'
                          }
                        >
                          {checkStatuses[check.status]}
                        </StatusChip>
                      </div>
                      {check.cutoff && (
                        <p>
                          {rules?.cogginsMonths} months · Collected on or after <strong>{check.cutoff}</strong>.
                        </p>
                      )}
                      <p>{check.detail}</p>
                      {!draft &&
                        action &&
                        (canAct ? (
                          <ActionButton
                            onClick={() =>
                              navigate(
                                '/documents?' +
                                  new URLSearchParams({ horse: horseId, stage: action.stage, from: 'profile' }),
                              )
                            }
                          >
                            {action.label}
                          </ActionButton>
                        ) : (
                          <p>Ask a workspace admin to help with this step.</p>
                        ))}
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
