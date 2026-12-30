import { type FormEvent, useState } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ActionButton } from '@/components/saas';
import { featureGate } from '@/lib/commercialEngine';
import { formatCurrencyCents, formatDateLabel } from '@/lib/format';
import { ledgerCents, settlementStatus } from '@/lib/ranchLedger';
import { getWorkspacePersistReceipt } from '@/lib/workspaceStorage';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import type { ExpenseReceipt, SalesLead } from '@/types/xbar';

const money = (cents: number) => formatCurrencyCents(cents / 100);

function PaymentEditor({
  source,
  day,
  editable,
}: {
  source: ExpenseReceipt | SalesLead;
  day: string;
  editable: boolean;
}) {
  const [editing, setEditing] = useState<ExpenseReceipt | SalesLead | null>(null);
  const [busy, setBusy] = useState(false);
  const pushToast = useUiStore((s) => s.pushToast);
  const status = settlementStatus(source, day);
  if (!status) return <small>Check the amount, dates and sale status.</small>;
  const bill = 'receiptDate' in source;
  const paid = status.amountCents > 0;
  const label = bill ? (paid ? 'Reopen bill' : 'Mark paid') : paid ? 'Update payment' : 'Record payment';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || busy || !status) return;
    const data = new FormData(event.currentTarget);
    const amountCents = bill ? (paid ? 0 : status.limit) : ledgerCents(Number(data.get('amount')));
    const on = String(data.get('date') ?? day);
    const prior = getWorkspacePersistReceipt();
    const result = useXbarStore.getState().recordSettlement({ source: editing, amountCents: amountCents ?? -1, on });
    if (!result.ok) {
      pushToast({ title: 'Payment unchanged', message: result.message, tone: 'error' });
      return;
    }
    setBusy(true);
    setEditing(null);
    const receipt = getWorkspacePersistReceipt();
    const saved =
      receipt &&
      receipt !== prior &&
      receipt.name === 'xbar-live-workspace' &&
      (await receipt.completed.catch(() => false));
    setBusy(false);
    pushToast(
      saved
        ? { title: 'Payment saved on this device', message: 'Cloud sync runs separately.', tone: 'success' }
        : {
            title: 'Device save unconfirmed',
            message: 'Keep XBAR open and check storage before reloading.',
            tone: 'warning',
          },
    );
  }
  return (
    <>
      {editable && !editing && (
        <ActionButton disabled={busy} onClick={() => setEditing(source)}>
          {busy ? 'Saving…' : label}
        </ActionButton>
      )}
      {editable && editing && (
        <form className="fin-entry" onSubmit={submit}>
          {editing !== source ? (
            <p role="alert">Record changed. Cancel and check the new amount.</p>
          ) : (
            <>
              {!bill && (
                <label>
                  Total received including deposits
                  <input
                    className="field-input"
                    type="number"
                    name="amount"
                    inputMode="decimal"
                    required
                    min={paid ? 0 : 0.01}
                    max={status.limit / 100}
                    step="0.01"
                    defaultValue={paid ? (status.amountCents / 100).toFixed(2) : ''}
                  />
                  <small>Enter the total to date. This replaces the prior total.</small>
                </label>
              )}
              {bill && paid ? (
                <p>Return {money(status.limit)} to bills due?</p>
              ) : (
                <label>
                  {bill ? 'Paid on' : 'Last payment date'}
                  <input
                    className="field-input"
                    type="date"
                    name="date"
                    min={bill ? source.receiptDate : undefined}
                    max={day}
                    required
                    defaultValue={bill ? day : (status.latest?.on ?? day)}
                  />
                </label>
              )}
              <small>Workspace members can see these entries.</small>
              <button className="button button--primary" type="submit">
                {bill ? (paid ? 'Confirm reopening' : 'Confirm paid in full') : 'Save received total'}
              </button>
            </>
          )}
          <ActionButton onClick={() => setEditing(null)}>Cancel</ActionButton>
        </form>
      )}
      {status.latest && (
        <details className="fin-history">
          <summary>
            Payment history
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          {source.paymentHistory
            ?.slice()
            .reverse()
            .map((entry, index) => (
              <small key={index}>
                {entry.on} · {bill && entry.amountCents === 0 ? 'Reopened' : money(entry.amountCents)} ·{' '}
                {entry.actorRole ?? entry.actor}
              </small>
            ))}
        </details>
      )}
    </>
  );
}

export function RanchLedger({ day }: { day: string }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const reviewBill = params.get('bill');
  const receipts = useXbarStore((s) => s.expenseReceipts);
  const leads = useXbarStore((s) => s.salesLeads);
  const horses = useXbarStore((s) => s.horses);
  const subscription = useXbarStore((s) => s.subscription);
  const canPay = useCurrentRoleCapability('manageAssets');
  const canRecord = useCurrentRoleCapability('manageSales') && !featureGate(subscription, 'buyerDealRoom');
  const bills = receipts
    .filter((r) => r.billDueOn !== undefined)
    .map((source) => ({ source, status: settlementStatus(source, day) }))
    .sort(
      (a, b) =>
        Number(b.source.id === reviewBill) - Number(a.source.id === reviewBill) ||
        Number(!!a.status?.amountCents) - Number(!!b.status?.amountCents) ||
        String(a.source.billDueOn).localeCompare(String(b.source.billDueOn)),
    );
  const unpaid = bills.filter(({ status }) => status && !status.amountCents);
  const overdue = unpaid.filter(({ source }) => source.billDueOn! < day).length;
  const sold = leads.filter((lead) => lead.outcome === 'Won' || lead.paymentHistory?.length);
  const horseNames = new Map(horses.map((horse) => [horse.id, horse.name]));
  const counts = new Map<string, number>();
  for (const lead of sold) {
    if (lead.outcome === 'Won') counts.set(lead.horseId, (counts.get(lead.horseId) ?? 0) + 1);
  }
  const sales = sold.map((source) => ({
    source,
    status: counts.get(source.horseId) === 1 && horseNames.has(source.horseId) ? settlementStatus(source, day) : null,
  }));
  const paid = sales.filter(({ status }) => status?.latest);
  const conflicts = sales.filter(({ source, status }) => !status && source.paymentHistory !== undefined).length;
  return (
    <>
      <details>
        <summary>
          <span>
            Revenue received
            <small>
              {paid.length
                ? paid.length + ' of ' + sales.length + ' sales recorded'
                : conflicts
                  ? 'Check recorded payments'
                  : 'No payments recorded'}
              {conflicts > 0 && ' · ' + conflicts + ' excluded'}
            </small>
          </span>
          <strong>{paid.length ? money(paid.reduce((sum, row) => sum + row.status!.amountCents, 0)) : '—'}</strong>
          <ChevronDown size={18} aria-hidden="true" />
        </summary>
        {sales.map(({ source, status }) => (
          <div className="fin-entry" key={source.id}>
            <button className="fin-summary__record" type="button" onClick={() => navigate('/buyers/' + source.id)}>
              <span>
                {horseNames.get(source.horseId) || source.name}
                <small>{status ? money(status.limit) + ' agreed' : 'Review sale'}</small>
              </span>
              <strong>{status?.latest ? money(status.amountCents) : '—'}</strong>
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
            {status && <PaymentEditor source={source} day={day} editable={canRecord} />}
          </div>
        ))}
        <ActionButton onClick={() => navigate('/sales')}>Open sales</ActionButton>
      </details>
      <details open={Boolean(reviewBill)}>
        <summary>
          <span>
            Bills due
            <small>
              {bills.length ? unpaid.length + ' unpaid' : 'No bills recorded'}
              {overdue > 0 && ' · ' + overdue + ' overdue'}
              {bills.some((row) => !row.status) && ' · Check records'}
            </small>
          </span>
          <strong>
            {bills.some((row) => row.status) ? money(unpaid.reduce((sum, row) => sum + row.status!.limit, 0)) : '—'}
          </strong>
          <ChevronDown size={18} aria-hidden="true" />
        </summary>
        {canPay && <ActionButton onClick={() => navigate('/expenses?log=bill')}>Add bill</ActionButton>}
        {bills.map(({ source, status }) => (
          <div className="fin-entry" key={source.id}>
            <div>
              {source.title} · {source.vendor}
            </div>
            {status && (
              <small>
                {money(status.limit)} ·{' '}
                {status.amountCents && status.latest
                  ? 'Paid ' + status.latest.on
                  : 'Due ' + formatDateLabel(source.billDueOn + 'T12:00:00')}
              </small>
            )}
            <PaymentEditor source={source} day={day} editable={canPay} />
          </div>
        ))}
      </details>
    </>
  );
}
