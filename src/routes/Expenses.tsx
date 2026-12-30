import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useCloudStore } from '@/store/useCloudStore';
import { useDayKey } from '@/hooks/useDayKey';
import { recordedReceipts } from '@/lib/receiptFacts';
import { settlementStatus } from '@/lib/ranchLedger';
import { getWorkspacePersistReceipt } from '@/lib/workspaceStorage';
import { monthKeyOf } from '@/lib/receiptMonths';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CommandBrief } from '@/components/CommandBrief';
import { EmptyState } from '@/components/EmptyState';
import { MetricCard, Panel, Pill, ProgressBar } from '@/components/app-ui';
import { requestFeatureUpgrade } from '@/store/useUpgradeStore';
import {
  formatCompactCurrency,
  formatCurrency,
  formatCurrencyCents,
  formatDateLabel,
  localIsoDate,
} from '@/lib/format';
import { buildProfitPortfolio } from '@/lib/profitIntelligence';
import { profitIntelligenceGate } from '@/lib/subscriptionGates';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useCurrentRoleWorkspace, useXbarStore } from '@/store/useXbarStore';
import { PRICED_BY_UNIT_CATEGORIES, parseReceiptQuantity } from '@/store/xbarStoreLogic';
import type { ExpenseCategory, ExpenseReceipt } from '@/types/xbar';
import { EXPENSE_CATEGORIES } from '@/features/expenses/constants';
import { matchesSearch } from '@/features/expenses/helpers';
import type { ExpenseFilter } from '@/features/expenses/types';
import './operationsExperience.css';
import { useEffectiveSubscription } from '@/hooks/useOwnerPreview';
import { openStoredFileInTab } from '@/lib/openStoredFile';
import { hasStoredFile, storedFileLabel } from '@/lib/storedFiles';
import { canPresentPurchaseFlow } from '@/lib/nativePlatform';

const RANCH_WIDE = 'Ranch-wide';

function monthKey(year: number, monthIndex: number) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

export default function Expenses() {
  const account = useCloudStore((state) => state.session?.user.id);
  const workspace = useCloudStore((state) => state.workspaceId);
  const remoteRole = useCloudStore((state) => state.workspaceRole);
  const role = useXbarStore((state) => state.currentRole);
  // Remount before a different account can see a draft or its file.
  return <ExpenseWorkspace key={JSON.stringify([account, workspace, remoteRole, role])} />;
}

function ExpenseWorkspace() {
  const navigate = useNavigate();
  const pushToast = useUiStore((state) => state.pushToast);
  const horses = useXbarStore((state) => state.horses);
  const expenseReceipts = useXbarStore((state) => state.expenseReceipts);
  const salesLeads = useXbarStore((state) => state.salesLeads);
  const subscription = useEffectiveSubscription();
  const addExpenseReceipt = useXbarStore((state) => state.addExpenseReceipt);
  const updateHorse = useXbarStore((state) => state.updateHorse);
  const roleWorkspace = useCurrentRoleWorkspace();
  const canManageBudget = useCurrentRoleCapability('manageAssets');
  const canUpload = useCurrentRoleCapability('uploadDocuments');
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<ExpenseFilter>('All');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [savingReceipt, setSavingReceipt] = useState(false);
  const [matchingId, setMatchingId] = useState('');
  const match = expenseReceipts.find((row) => row.id === matchingId);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [openingReceiptId, setOpeningReceiptId] = useState('');
  const profitPortfolio = useMemo(
    () => buildProfitPortfolio(horses, expenseReceipts, salesLeads),
    [expenseReceipts, horses, salesLeads],
  );
  // Deep link: /expenses?horse=<id> preselects that horse's pricing form (e.g. the
  // "Invested" card on a horse profile), so callers never land on horses[0] by
  // accident. Falls back to the first horse when the param is missing/unknown.
  const [searchParams] = useSearchParams();
  const requestedHorseId = searchParams.get('horse');
  // Deep link: /expenses?log=Wormer&horse=<id> opens the receipt form ready to
  // log that care for that horse — how a sale-readiness care gap is closed,
  // since the care board reads horse-tagged Wormer and Dental Float receipts.
  const requestedLog = searchParams.get('log');
  const logCategory = EXPENSE_CATEGORIES.find((category) => category === requestedLog);
  const logHorseId = requestedHorseId && horses.some((horse) => horse.id === requestedHorseId) ? requestedHorseId : '';
  const [intakeOpen, setIntakeOpen] = useState(
    Boolean(logCategory) || requestedLog === 'receipt' || requestedLog === 'bill',
  );
  const [bill, setBill] = useState(requestedLog === 'bill');
  const [billDueOn, setBillDueOn] = useState('');
  const [profitHorseId, setProfitHorseId] = useState(
    (requestedHorseId && horses.some((horse) => horse.id === requestedHorseId) ? requestedHorseId : horses[0]?.id) ??
      '',
  );
  const profitHorse = horses.find((horse) => horse.id === profitHorseId) ?? horses[0];
  const profitProfile = profitPortfolio.find((profile) => profile.horseId === profitHorse?.id);
  const [costBasis, setCostBasis] = useState(String(profitHorse?.costBasis ?? 0));
  const [askingPrice, setAskingPrice] = useState(String(profitHorse?.sale.askPrice ?? 0));
  const profitGate = profitIntelligenceGate(subscription);
  const firstFieldRef = useRef<HTMLSelectElement | null>(null);
  const [draft, setDraft] = useState({
    horseId: logCategory ? logHorseId : '',
    title: '',
    category: logCategory ?? ('Feed' as ExpenseCategory),
    vendor: '',
    amount: '',
    receiptDate: localIsoDate(),
    quantity: '',
    unit: '',
    notes: '',
    uploadedBy: roleWorkspace.label,
  });

  useEffect(() => {
    if (intakeOpen) {
      firstFieldRef.current?.focus();
    }
  }, [intakeOpen]);

  // Business-control math: month buckets, category trend, horse and vendor totals.
  const day = useDayKey();
  const spend = useMemo(() => {
    const now = new Date(day + 'T12:00:00');
    const included = new Set(recordedReceipts(expenseReceipts, now));
    // Last six month keys, oldest first; index 5 is the current month.
    const keys: string[] = [];
    for (let offset = 5; offset >= 0; offset -= 1) {
      const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      keys.push(monthKey(date.getFullYear(), date.getMonth()));
    }
    const currentKey = keys[5];
    const lastKey = keys[4];
    const trailingKeys = keys.slice(2, 5); // the three full months before the current one

    const monthTotals = new Map<string, number>(keys.map((key) => [key, 0]));
    const categoryMtd = new Map<ExpenseCategory, number>();
    const categoryTrailing = new Map<ExpenseCategory, number>();
    const horseTotals = new Map<string, number>();
    const vendorTotals = new Map<string, number>();
    let receiptsThisMonth = 0;

    included.forEach((receipt) => {
      const key = (receipt.receiptDate ?? '').slice(0, 7);
      const month = receipt.receiptDate.length === 10 ? key : (monthKeyOf(receipt.receiptDate) ?? '');
      if (monthTotals.has(month)) {
        monthTotals.set(month, (monthTotals.get(month) ?? 0) + receipt.amount);
      }
      if (month === currentKey) {
        receiptsThisMonth += 1;
        categoryMtd.set(receipt.category, (categoryMtd.get(receipt.category) ?? 0) + receipt.amount);
      }
      if (trailingKeys.includes(month)) {
        categoryTrailing.set(receipt.category, (categoryTrailing.get(receipt.category) ?? 0) + receipt.amount);
      }
      const horseBucket = receipt.horseId ?? RANCH_WIDE;
      horseTotals.set(horseBucket, (horseTotals.get(horseBucket) ?? 0) + receipt.amount);
      const vendorBucket = receipt.vendor.trim() || 'Unspecified vendor';
      vendorTotals.set(vendorBucket, (vendorTotals.get(vendorBucket) ?? 0) + receipt.amount);
    });

    const thisMonthTotal = monthTotals.get(currentKey) ?? 0;
    const lastMonthTotal = monthTotals.get(lastKey) ?? 0;
    const trailingAverage = trailingKeys.reduce((sum, key) => sum + (monthTotals.get(key) ?? 0), 0) / 3;
    const momDelta = lastMonthTotal > 0 ? ((thisMonthTotal - lastMonthTotal) / lastMonthTotal) * 100 : null;

    const trend = keys.map((key) => {
      const [year, month] = key.split('-').map(Number);
      return {
        key,
        label: new Date(year, month - 1, 1).toLocaleDateString('en-US', { month: 'short' }),
        total: monthTotals.get(key) ?? 0,
      };
    });
    const trendMax = Math.max(...trend.map((item) => item.total), 1);

    const categories = Array.from(categoryMtd.entries())
      .map(([category, amount]) => ({ category, amount }))
      .sort((left, right) => right.amount - left.amount);

    // Worst category vs its own trailing 3-month average.
    let categoryRisk: { category: ExpenseCategory; overagePercent: number } | null = null;
    categories.forEach(({ category, amount }) => {
      const average = (categoryTrailing.get(category) ?? 0) / 3;
      if (average > 0 && amount > average) {
        const overagePercent = Math.round((amount / average - 1) * 100);
        if (!categoryRisk || overagePercent > categoryRisk.overagePercent) {
          categoryRisk = { category, overagePercent };
        }
      }
    });

    const topHorses = Array.from(horseTotals.entries())
      .map(([id, amount]) => ({
        id,
        name: id === RANCH_WIDE ? RANCH_WIDE : (horses.find((horse) => horse.id === id)?.name ?? 'Unknown horse'),
        amount,
      }))
      .sort((left, right) => right.amount - left.amount)
      .slice(0, 5);

    const topVendors = Array.from(vendorTotals.entries())
      .map(([vendor, amount]) => ({ vendor, amount }))
      .sort((left, right) => right.amount - left.amount)
      .slice(0, 5);

    return {
      included,
      thisMonthTotal,
      lastMonthTotal,
      trailingAverage,
      momDelta,
      receiptsThisMonth,
      trend,
      trendMax,
      categories,
      categoryRisk: categoryRisk as { category: ExpenseCategory; overagePercent: number } | null,
      topHorses,
      topVendors,
    };
  }, [expenseReceipts, horses, day]);

  const heroStatus =
    spend.trailingAverage > 0 && spend.thisMonthTotal > spend.trailingAverage * 1.2
      ? { label: 'Spend over trend', tone: 'rose' as const }
      : spend.trailingAverage > 0 && spend.thisMonthTotal > spend.trailingAverage
        ? { label: 'Above trend', tone: 'amber' as const }
        : { label: 'Within trend', tone: 'blue' as const };

  const heroRisks = spend.categoryRisk
    ? [
        {
          label: `${spend.categoryRisk.category} running ${spend.categoryRisk.overagePercent}% above trend`,
          severity: spend.categoryRisk.overagePercent >= 50 ? ('rose' as const) : ('amber' as const),
        },
      ]
    : [];

  // The scan behind the number. A receipt held only in the cloud needs a signed
  // URL and a session; one held on this device needs neither — both go through
  // the same resolver so the button behaves the same either way.
  const openReceiptFile = async (receipt: ExpenseReceipt) => {
    setOpeningReceiptId(receipt.id);
    const result = await openStoredFileInTab(receipt);
    setOpeningReceiptId('');

    if (!result.ok) {
      pushToast({ title: 'Receipt unavailable', message: result.message, tone: 'error' });
    }
  };

  const filteredReceipts = useMemo(() => {
    return expenseReceipts
      .filter((receipt) => {
        const horse = horses.find((item) => item.id === receipt.horseId);
        return (
          (categoryFilter === 'All' || receipt.category === categoryFilter) &&
          matchesSearch(
            [receipt.title, receipt.vendor, receipt.category, receipt.notes, horse?.name, horse?.barnName],
            query,
          )
        );
      })
      .sort((left, right) => Date.parse(right.receiptDate) - Date.parse(left.receiptDate));
  }, [categoryFilter, expenseReceipts, horses, query]);

  function handleReceiptSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!match) void saveReceipt();
  }

  async function saveReceipt(confirmed?: string) {
    if (savingReceipt) return;
    setSavingReceipt(true);
    const prior = getWorkspacePersistReceipt();

    const result = await addExpenseReceipt({
      horseId: draft.horseId || undefined,
      title: draft.title,
      category: draft.category,
      vendor: draft.vendor,
      amount: Number(draft.amount),
      receiptDate: draft.receiptDate,
      ...(bill ? { billDueOn } : {}),
      ...(confirmed ? { distinctFromReceiptId: confirmed } : {}),
      // Only receipts bought by the unit carry a quantity; the store refuses half a pair.
      ...(PRICED_BY_UNIT_CATEGORIES.has(draft.category)
        ? { quantity: parseReceiptQuantity(draft.quantity), unit: draft.unit.trim() || undefined }
        : {}),
      notes: draft.notes,
      uploadedBy: draft.uploadedBy,
      file: receiptFile,
    });
    const persist = getWorkspacePersistReceipt();
    const saved =
      result.ok &&
      persist &&
      persist !== prior &&
      persist.name === 'xbar-live-workspace' &&
      (await persist.completed.catch(() => false));
    if (!mounted.current) return;
    setMatchingId(result.matchingReceiptId ?? '');
    if (result.matchingReceiptId) {
      setSavingReceipt(false);
      return;
    }
    const entry = useXbarStore.getState().expenseReceipts.find((item) => item.id === result.id);
    const missingFile = Boolean(result.ok && receiptFile && (!entry || !hasStoredFile(entry)));
    const savedLabel = bill ? 'Bill saved on this device' : 'Receipt saved on this device';
    pushToast({
      title: !result.ok ? 'Entry blocked' : saved ? savedLabel : 'Device save unconfirmed',
      message: !result.ok
        ? result.message
        : [
            !saved && 'Keep XBAR open and check storage before reloading.',
            missingFile && 'The file could not be saved. Keep the original.',
            saved && bill && 'Review it under Bills due in Money.',
            saved && !bill && !missingFile && result.message,
          ]
            .filter(Boolean)
            .join(' '),
      tone: !result.ok ? 'error' : !saved || missingFile ? 'warning' : 'success',
    });
    if (result.ok) {
      setBillDueOn('');
      setDraft((current) => ({
        ...current,
        horseId: '',
        title: '',
        vendor: '',
        amount: '',
        quantity: '',
        unit: '',
        notes: '',
      }));
      setReceiptFile(null);
      if (fileInput.current) fileInput.current.value = '';
      firstFieldRef.current?.focus();
    }
    setSavingReceipt(false);
  }

  const momDeltaLabel =
    spend.momDelta === null ? '—' : `${spend.momDelta >= 0 ? '+' : ''}${Math.round(spend.momDelta)}%`;

  const pricing = (
    <details className="expense-pricing" open={Boolean(requestedHorseId && !logCategory)}>
      <summary>
        <h2>Sale pricing and margins</h2>
        <ChevronDown size={20} aria-hidden="true" />
      </summary>
      <div className="ops-workspace ops-workspace--split">
        <section className="ops-panel ops-panel--wide">
          <div className="ops-section-heading">
            <div>
              <h2>Break-even by horse</h2>
            </div>
            <Pill tone={profitGate ? 'amber' : 'emerald'}>{profitGate ? 'Ranch Ops' : 'Live margin'}</Pill>
          </div>
          {profitProfile ? (
            <>
              <div className="metric-grid">
                <MetricCard
                  label="Cost basis"
                  value={formatCompactCurrency(profitProfile.costBasis)}
                  detail="Acquisition or retained basis"
                />
                <MetricCard
                  label="Linked spend"
                  value={formatCompactCurrency(profitProfile.spend)}
                  detail="Horse receipts"
                  tone="blue"
                />
                <MetricCard
                  label="Break-even"
                  value={profitProfile.costsKnown ? formatCompactCurrency(profitProfile.breakEven) : 'Unknown'}
                  detail="Cost basis plus linked spend"
                  tone="amber"
                />
                <MetricCard
                  label="Safe sale price"
                  value={profitProfile.costsKnown ? formatCompactCurrency(profitProfile.safeSalePrice) : 'Unknown'}
                  detail="Break-even + 15% buffer"
                  tone={!profitProfile.costsKnown ? 'amber' : profitProfile.profitLoss >= 0 ? 'emerald' : 'rose'}
                />
              </div>
              <div className="stack-list">
                {profitPortfolio.slice(0, 8).map((profile) => (
                  <button
                    className={`stack-item stack-item--interactive${profile.horseId === profitProfile.horseId ? ' stack-item--selected' : ''}`}
                    type="button"
                    key={profile.horseId}
                    onClick={() => {
                      const horse = horses.find((item) => item.id === profile.horseId);
                      setProfitHorseId(profile.horseId);
                      setCostBasis(String(horse?.costBasis ?? 0));
                      setAskingPrice(String(horse?.sale.askPrice ?? 0));
                    }}
                  >
                    <div className="stack-item__top">
                      <div>
                        <div className="stack-item__title">{profile.horseName}</div>
                        <div className="stack-item__copy">
                          Break-even {profile.costsKnown ? formatCurrency(profile.breakEven) : 'Unknown'} · sale value{' '}
                          {formatCurrency(profile.salePrice)}
                        </div>
                      </div>
                      <Pill
                        tone={
                          !profile.costsKnown || profile.salePrice <= 0
                            ? 'amber'
                            : profile.profitLoss >= 0
                              ? 'emerald'
                              : 'rose'
                        }
                      >
                        {profile.costsKnown && profile.salePrice > 0
                          ? formatCurrency(profile.profitLoss)
                          : 'Unknown profit'}
                      </Pill>
                    </div>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <EmptyState
              compact
              title="No horses to price yet"
              description="Add a horse and link receipts to calculate break-even."
            />
          )}
        </section>
        <aside className="ops-panel ops-panel--form">
          <div className="ops-section-heading ops-section-heading--compact">
            <div>
              <span className="section-eyebrow">Sale price</span>
              <h2>{profitHorse?.name ?? 'Select horse'}</h2>
            </div>
            <Pill tone={profitGate ? 'amber' : 'blue'}>
              {profitGate ? 'Ranch Ops' : canManageBudget ? 'Editable' : 'Read only'}
            </Pill>
          </div>
          {profitGate ? (
            <div className="stack-item">
              <div className="stack-item__copy">{profitGate}</div>
              {canPresentPurchaseFlow() ? (
                <button
                  className="button button--primary button--compact"
                  type="button"
                  onClick={() => requestFeatureUpgrade('profitIntelligence')}
                >
                  View Ranch Ops
                </button>
              ) : null}
            </div>
          ) : (
            <div className="ops-form">
              <label className="field-stack">
                <span className="field-label">Cost basis</span>
                <input
                  className="field-input"
                  type="number"
                  min="0"
                  value={costBasis}
                  onChange={(event) => setCostBasis(event.target.value)}
                />
              </label>
              <label className="field-stack">
                <span className="field-label">Asking price</span>
                <input
                  className="field-input"
                  type="number"
                  min="0"
                  value={askingPrice}
                  onChange={(event) => setAskingPrice(event.target.value)}
                />
              </label>
              <button
                className="button button--primary ops-full-button"
                type="button"
                disabled={!profitHorse || !canManageBudget}
                onClick={() => {
                  if (!profitHorse) return;
                  const result = updateHorse(profitHorse.id, {
                    costBasis: Number(costBasis),
                    askPrice: Number(askingPrice),
                  });
                  pushToast({
                    title: result.ok ? 'Sale economics updated' : 'Pricing update blocked',
                    message: result.message,
                    tone: result.ok ? 'success' : 'error',
                  });
                }}
              >
                Save pricing
              </button>
            </div>
          )}
        </aside>
      </div>
    </details>
  );

  const receiptForm = intakeOpen ? (
    <aside id="expense-intake" className="ops-panel ops-panel--form">
      <div className="ops-section-heading ops-section-heading--compact">
        <div>
          <h2>{bill ? 'Add bill' : 'Log receipt'}</h2>
        </div>
        <div className="inline-actions inline-actions--card">
          {!canManageBudget ? <Pill tone="slate">Read only</Pill> : null}
          <button
            className="button button--ghost button--compact"
            type="button"
            disabled={savingReceipt}
            onClick={() => setIntakeOpen(false)}
          >
            Close
          </button>
        </div>
      </div>

      <form className="ops-form" onChangeCapture={() => setMatchingId('')} onSubmit={handleReceiptSubmit}>
        <label className="field-stack">
          <span className="field-label">Category</span>
          <select
            ref={firstFieldRef}
            className="field-input"
            value={draft.category}
            onChange={(event) =>
              setDraft((current) => ({ ...current, category: event.target.value as ExpenseCategory }))
            }
            disabled={!canManageBudget || savingReceipt}
          >
            {EXPENSE_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </label>
        <label className="field-stack">
          <span className="field-label">Horse</span>
          <select
            className="field-input"
            value={draft.horseId}
            onChange={(event) => setDraft((current) => ({ ...current, horseId: event.target.value }))}
            disabled={!canManageBudget || savingReceipt}
          >
            <option value="">Ranch-wide</option>
            {horses.map((horse) => (
              <option key={horse.id} value={horse.id}>
                {horse.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field-stack">
          <span className="field-label">{bill ? 'Bill label' : 'Receipt label'}</span>
          <input
            className="field-input"
            value={draft.title}
            onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
            placeholder="Feed delivery"
            disabled={!canManageBudget || savingReceipt}
          />
        </label>
        <label className="field-stack">
          <span className="field-label">Vendor</span>
          <input
            className="field-input"
            value={draft.vendor}
            onChange={(event) => setDraft((current) => ({ ...current, vendor: event.target.value }))}
            placeholder="Co-op, vet, farrier"
            disabled={!canManageBudget || savingReceipt}
          />
        </label>
        <label className="field-stack">
          <span className="field-label">Amount</span>
          <input
            className="field-input"
            type="number"
            min="0"
            step="0.01"
            value={draft.amount}
            onChange={(event) => setDraft((current) => ({ ...current, amount: event.target.value }))}
            placeholder="240.00"
            disabled={!canManageBudget || savingReceipt}
          />
        </label>
        {PRICED_BY_UNIT_CATEGORIES.has(draft.category) ? (
          <>
            <label className="field-stack">
              <span className="field-label">Quantity (optional)</span>
              <input
                className="field-input"
                inputMode="decimal"
                value={draft.quantity}
                onChange={(event) => setDraft((current) => ({ ...current, quantity: event.target.value }))}
                placeholder="40"
                disabled={!canManageBudget || savingReceipt}
              />
            </label>
            <label className="field-stack">
              <span className="field-label">Unit</span>
              <input
                className="field-input"
                value={draft.unit}
                onChange={(event) => setDraft((current) => ({ ...current, unit: event.target.value }))}
                placeholder="bale, bag, ton"
                disabled={!canManageBudget || savingReceipt}
              />
            </label>
          </>
        ) : null}
        <label className="field-stack">
          <span className="field-label">{bill ? 'Bill date' : 'Receipt date'}</span>
          <input
            className="field-input"
            type="date"
            value={draft.receiptDate}
            onChange={(event) => setDraft((current) => ({ ...current, receiptDate: event.target.value }))}
            disabled={!canManageBudget || savingReceipt}
          />
        </label>
        {bill && (
          <label className="field-stack">
            <span className="field-label">Due date</span>
            <input
              className="field-input"
              type="date"
              required
              min={draft.receiptDate}
              value={billDueOn}
              onChange={(e) => setBillDueOn(e.target.value)}
              disabled={!canManageBudget || savingReceipt}
            />
          </label>
        )}
        <label className="field-stack">
          <span className="field-label">Uploaded by</span>
          <input
            className="field-input"
            value={draft.uploadedBy}
            onChange={(event) => setDraft((current) => ({ ...current, uploadedBy: event.target.value }))}
            disabled={!canManageBudget || savingReceipt}
          />
        </label>
        <label className="field-stack">
          <span className="field-label">{bill ? 'Bill file' : 'Receipt file'}</span>
          <input
            className="field-input"
            type="file"
            ref={fileInput}
            accept=".pdf,image/*"
            onChange={(event) => setReceiptFile(event.target.files?.[0] ?? null)}
            disabled={!canManageBudget || savingReceipt}
          />
        </label>
        <label className="field-stack field-stack--wide">
          <span className="field-label">Notes</span>
          <textarea
            className="field-textarea"
            rows={3}
            value={draft.notes}
            onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))}
            placeholder="Optional note."
            disabled={!canManageBudget || savingReceipt}
          />
        </label>
        {bill && <small>Bill costs count once, on the bill date. Workspace members can see them.</small>}
        {match && (
          <div className="field-stack field-stack--wide" role="alert">
            <strong>Possible duplicate</strong>
            <span>
              {match.title} · {match.vendor} · {formatCurrencyCents(match.amount)} · {match.receiptDate}
            </span>
            {match.billDueOn && (
              <button
                type="button"
                className="button button--ghost"
                onClick={() => navigate('/financials?bill=' + encodeURIComponent(match.id))}
              >
                Review existing bill
              </button>
            )}
            <button
              type="button"
              className="button button--ghost"
              onClick={() => {
                setMatchingId('');
                setIntakeOpen(false);
              }}
            >
              Keep existing cost
            </button>
            <button
              className="button button--primary"
              type="button"
              onClick={(event) => {
                if (event.currentTarget.form?.reportValidity()) void saveReceipt(match.id);
              }}
              disabled={!canManageBudget || savingReceipt}
            >
              Add as a separate cost
            </button>
          </div>
        )}
        {!match && (
          <button
            className="button button--primary ops-full-button"
            type="submit"
            disabled={!canManageBudget || savingReceipt}
          >
            {savingReceipt ? 'Saving…' : bill ? 'Save unpaid bill' : 'Log receipt'}
          </button>
        )}
        {receiptFile ? <Pill tone="slate">{receiptFile.name}</Pill> : null}
      </form>
    </aside>
  ) : null;

  const charts =
    spend.included.size > 0 ? (
      <>
        <div className="ops-workspace ops-workspace--columns">
          <Panel title="Category breakdown" meta={<Pill tone="blue">This month</Pill>}>
            {spend.categories.length ? (
              <div className="stack-list">
                {spend.categories.map(({ category, amount }) => {
                  const share = spend.thisMonthTotal > 0 ? (amount / spend.thisMonthTotal) * 100 : 0;
                  const isRiskCategory = spend.categoryRisk?.category === category;
                  return (
                    <div key={category} className="stack-item">
                      <div className="stack-item__top">
                        <div className="stack-item__title">{category}</div>
                        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                          {formatCurrency(amount)} · {Math.round(share)}%
                        </span>
                      </div>
                      <ProgressBar
                        value={share}
                        tone={
                          isRiskCategory
                            ? spend.categoryRisk && spend.categoryRisk.overagePercent >= 50
                              ? 'rose'
                              : 'amber'
                            : 'blue'
                        }
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                compact
                title="No spend this month"
                description="Log a receipt and the category split appears here."
              />
            )}
          </Panel>

          <Panel title="6-month trend">
            <div className="stack-list">
              {spend.trend.map((month, index) => (
                <div key={month.key} className="stack-item">
                  <div className="stack-item__top">
                    <div className="stack-item__title">
                      {month.label}
                      {index === spend.trend.length - 1 ? ' (current)' : ''}
                    </div>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(month.total)}</span>
                  </div>
                  <ProgressBar
                    value={(month.total / spend.trendMax) * 100}
                    tone={index === spend.trend.length - 1 ? 'blue' : 'slate'}
                  />
                </div>
              ))}
            </div>
          </Panel>
        </div>

        <div className="ops-workspace ops-workspace--columns">
          <Panel
            title="Cost per horse"
            description="Top five. Unlinked receipts count as ranch-wide."
            meta={<Pill tone="slate">All time</Pill>}
          >
            {spend.topHorses.length ? (
              <div className="stack-list">
                {spend.topHorses.map((row) => (
                  <div key={row.id} className="stack-item">
                    <div className="stack-item__top">
                      <div className="stack-item__title">{row.name}</div>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(row.amount)}</span>
                    </div>
                    <ProgressBar value={(row.amount / (spend.topHorses[0]?.amount || 1)) * 100} tone="blue" />
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState compact title="No horse costs yet" description="Link receipts to horses to see costs." />
            )}
          </Panel>

          <Panel title="Top five vendors" meta={<Pill tone="slate">All time</Pill>}>
            {spend.topVendors.length ? (
              <div className="stack-list">
                {spend.topVendors.map((row) => (
                  <div key={row.vendor} className="stack-item">
                    <div className="stack-item__top">
                      <div className="stack-item__title">{row.vendor}</div>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(row.amount)}</span>
                    </div>
                    <ProgressBar value={(row.amount / (spend.topVendors[0]?.amount || 1)) * 100} tone="slate" />
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState compact title="No vendors yet" description="Add a vendor to a receipt." />
            )}
          </Panel>
        </div>
      </>
    ) : null;
  const receipts =
    expenseReceipts.length > 0 ? (
      <section className="ops-panel ops-panel--wide">
        <div className="ops-section-heading">
          <h2>Bills &amp; receipts</h2>
          <Pill tone="blue">{filteredReceipts.length} shown</Pill>
        </div>

        <div className="ops-toolbar">
          <label className="ops-search">
            <span className="sr-only">Search expenses</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search vendor, horse, category, receipt..."
            />
          </label>
          <select
            value={categoryFilter}
            onChange={(event) => setCategoryFilter(event.target.value as ExpenseFilter)}
            aria-label="Filter expense category"
          >
            <option value="All">All categories</option>
            {EXPENSE_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </div>

        {filteredReceipts.length ? (
          <div className="ops-record-grid">
            {filteredReceipts.map((receipt) => {
              const horse = horses.find((item) => item.id === receipt.horseId);
              const status = receipt.billDueOn ? settlementStatus(receipt, day) : null;
              const content = (
                <>
                  <div className="ops-record-card__top">
                    <div>
                      <span>{receipt.category}</span>
                      <strong>{receipt.title}</strong>
                    </div>
                    <Pill tone="blue">
                      {Number.isFinite(receipt.amount) ? formatCurrencyCents(receipt.amount) : 'Amount unknown'}
                    </Pill>
                  </div>
                  {receipt.notes && <p>{receipt.notes}</p>}
                  <div className="ops-record-meta">
                    <span>{horse?.name ?? RANCH_WIDE}</span>
                    <span>{receipt.vendor || 'Vendor pending'}</span>
                    {receipt.billDueOn && (
                      <span>
                        {!status
                          ? 'Review bill'
                          : status.amountCents
                            ? 'Paid ' + status.latest?.on
                            : 'Due ' + receipt.billDueOn}
                      </span>
                    )}
                    {!spend.included.has(receipt) && <span>Excluded from totals · check date and amount</span>}
                    <span>{formatDateLabel(receipt.receiptDate)}</span>
                    {hasStoredFile(receipt) ? <span>{storedFileLabel(receipt)}</span> : null}
                  </div>
                </>
              );

              // A receipt with a file gets explicit actions instead of a
              // card-wide click target: a button cannot be nested inside a
              // button, and the scan is the evidence behind the number — there
              // was previously no way to look at it at all.
              if (hasStoredFile(receipt)) {
                return (
                  <article key={receipt.id} className="ops-record-card ops-record-card--static">
                    {content}
                    <div className="inline-actions inline-actions--card">
                      <button
                        className="button button--ghost button--compact"
                        type="button"
                        onClick={() => void openReceiptFile(receipt)}
                        disabled={openingReceiptId === receipt.id}
                      >
                        {openingReceiptId === receipt.id ? 'Opening...' : 'Open receipt'}
                      </button>
                      {receipt.horseId ? (
                        <button
                          className="button button--ghost button--compact"
                          type="button"
                          onClick={() => navigate(`/horses/${receipt.horseId}`)}
                        >
                          Open horse
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              }

              return receipt.horseId ? (
                <button
                  key={receipt.id}
                  className="ops-record-card"
                  type="button"
                  onClick={() => (receipt.horseId ? navigate(`/horses/${receipt.horseId}`) : undefined)}
                >
                  {content}
                </button>
              ) : (
                <article
                  key={receipt.id}
                  className="ops-record-card ops-record-card--static"
                  title="Ranch-wide receipt with no linked horse record."
                >
                  {content}
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState compact title="No receipts match" description="Adjust the search or category filter." />
        )}
      </section>
    ) : !intakeOpen ? (
      <EmptyState compact title="No receipts yet" description="Receipts show costs by horse and category." />
    ) : null;

  return (
    <div className="ops-experience">
      <CommandBrief
        eyebrow="Budget & Expenses"
        entity="Spending"
        status={spend.trailingAverage > 0 ? heroStatus : undefined}
        evidence={
          spend.included.size
            ? [
                { label: 'This month', value: formatCurrencyCents(spend.thisMonthTotal) },
                { label: 'Last month', value: formatCurrencyCents(spend.lastMonthTotal) },
                { label: 'Change', value: momDeltaLabel },
                { label: 'Receipts this month', value: String(spend.receiptsThisMonth) },
              ]
            : []
        }
        risks={heroRisks}
        nextAction={
          canManageBudget && !intakeOpen
            ? {
                label: 'Log a receipt',
                onClick: () => {
                  setBill(false);
                  setIntakeOpen(true);
                },
              }
            : undefined
        }
        secondaryActions={[
          ...(canManageBudget && !intakeOpen
            ? [
                {
                  label: 'Add bill',
                  onClick: () => {
                    setBill(true);
                    setIntakeOpen(true);
                  },
                },
              ]
            : []),
          ...(canUpload ? [{ label: 'Upload document', onClick: () => navigate('/documents?upload=1') }] : []),
        ]}
        variant="compact"
      />

      {receiptForm}
      {pricing}
      {searchParams.get('view') === 'receipts' ? (
        <>
          {receipts}
          {charts}
        </>
      ) : (
        <>
          {charts}
          {receipts}
        </>
      )}
      <div className="ops-workspace ops-workspace--columns">
        <Panel title="Related records">
          <div className="ops-link-list">
            <button type="button" onClick={() => navigate('/medical')}>
              Health records
            </button>
            <button type="button" onClick={() => navigate('/horses')}>
              Horse profiles
            </button>
          </div>
        </Panel>
      </div>
    </div>
  );
}
