import type { ExpenseReceipt, SalesLead, SettlementEntry } from '../types/xbar.js';
import { recordedOfferPrice } from './financialPrices.js';
import { receiptDay } from './receiptFacts.js';

export type SettlementChange = {
  source: ExpenseReceipt | SalesLead;
  amountCents: number;
  on: string;
};

export function ledgerDay(day: unknown): day is string {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && receiptDay(day) !== null;
}

// Reject fractions of a cent rather than silently changing an entered payment.
export function ledgerCents(amount: number) {
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) && cents >= 0 && cents / 100 === amount ? cents : null;
}

export function validSettlementHistory(entries: unknown): entries is SettlementEntry[] {
  return (
    Array.isArray(entries) &&
    entries.every(
      (entry) =>
        entry &&
        ledgerDay(entry.on) &&
        Number.isSafeInteger(entry.amountCents) &&
        entry.amountCents >= 0 &&
        typeof entry.at === 'string' &&
        Number.isFinite(Date.parse(entry.at)) &&
        (entry.actorRole === undefined || typeof entry.actorRole === 'string') &&
        typeof entry.actor === 'string' &&
        entry.actor.trim().length > 0,
    )
  );
}

export function validBill(receipt: Pick<ExpenseReceipt, 'receiptDate' | 'billDueOn' | 'amount'>, today: string) {
  return (
    ledgerDay(receipt.billDueOn) &&
    ledgerDay(receipt.receiptDate) &&
    receipt.receiptDate <= today &&
    receipt.billDueOn >= receipt.receiptDate &&
    (ledgerCents(receipt.amount) ?? 0) > 0
  );
}

export function settlementLimit(source: ExpenseReceipt | SalesLead, today: string) {
  if ('receiptDate' in source) return validBill(source, today) ? ledgerCents(source.amount) : null;
  if (source.stage !== 'Closed' || source.outcome !== 'Won') return null;
  return ledgerCents(recordedOfferPrice(source.counterOfferAmount, source.offerAmount));
}

// A payment is a user-confirmed cumulative total for one bill or sale. Never
// add successive corrections, agreed prices or buyer deposits to that total.
export function settlementStatus(source: ExpenseReceipt | SalesLead, today: string) {
  const limit = settlementLimit(source, today);
  const entries = source.paymentHistory === undefined ? [] : source.paymentHistory;
  if (!limit || !validSettlementHistory(entries)) return null;
  const latest = entries[entries.length - 1];
  if (
    latest &&
    (latest.on > today ||
      latest.amountCents > limit ||
      ('receiptDate' in source &&
        (latest.on < source.receiptDate || (latest.amountCents !== 0 && latest.amountCents !== limit))))
  )
    return null;
  return { limit, latest, amountCents: latest?.amountCents ?? 0 };
}

export function validateSettlement({ source, amountCents, on }: SettlementChange, today: string) {
  const status = settlementStatus(source, today);
  if (!status) return 'Review the original record before recording a payment.';
  if (!ledgerDay(on) || on > today) return 'Enter a valid date on or before today.';
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 || amountCents > status.limit)
    return 'Enter a total between zero and the agreed price, to the cent.';
  if ('receiptDate' in source && (on < source.receiptDate || (amountCents !== status.limit && amountCents !== 0)))
    return 'Confirm the full bill amount on or after the bill date.';
  if (amountCents === status.amountCents && (amountCents === 0 || status.latest?.on === on))
    return 'This payment is already recorded.';
  return null;
}

// Require review before a bill and its receipt could both enter spending.
// An explicit confirmation names the exact match the person inspected.
export function matchingBillCost(
  receipts: ExpenseReceipt[],
  input: Pick<ExpenseReceipt, 'horseId' | 'vendor' | 'title' | 'receiptDate' | 'amount' | 'billDueOn'>,
) {
  const key = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const cents = ledgerCents(input.amount);
  if (!cents) return;
  return receipts.find(
    (existing) =>
      (input.billDueOn || existing.billDueOn) &&
      existing.receiptDate === input.receiptDate &&
      ledgerCents(existing.amount) === cents &&
      (existing.horseId || '') === (input.horseId?.trim() || '') &&
      key(existing.title) === key(input.title) &&
      key(existing.vendor) === key(input.vendor),
  );
}
