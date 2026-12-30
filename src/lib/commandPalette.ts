import { canonicalRoutes } from './routeCanon.js';
// Universal command-palette index and search.
//
// The palette (⌘K / Ctrl+K) is XBAR's fast path to everything a rancher has in
// the workspace — not just navigation. This module is the pure, framework-free
// core: it turns the live store into a flat, ranked, grouped index so the React
// shell stays a thin renderer and the ranking is unit-testable.
//
// Everything indexed here is real workspace data. Nothing is invented: people
// are derived from the owners already on horse records and ownership transfers,
// expenses from logged receipts, and so on.

// The lib depends only on the handful of fields it actually reads, declared as
// minimal structural shapes rather than Pick<> of the full store records. This
// keeps the palette decoupled from unrelated record churn; the real HorseRecord,
// DocumentRecord, etc. structurally satisfy these at the call site.
export interface HorseLike {
  id: string;
  name: string;
  segment: string;
  breed: string;
  registrationNumber: string;
  owner: string;
  location: { barn?: string };
}
export interface DocumentLike {
  id: string;
  title: string;
  type: string;
  state: string;
}
export interface SalesLeadLike {
  id: string;
  name: string;
  stage: string;
}
export interface ExpenseLike {
  id: string;
  title: string;
  vendor: string;
  category: string;
  amount: number;
}
export interface OwnershipLike {
  id: string;
  legalOwner: string;
  horseId: string;
}

export type CommandGroup = 'Navigate' | 'Horses' | 'People' | 'Documents' | 'Buyers' | 'Expenses';

// Groups render in this order; it also decides which results a rancher sees
// first when a query matches across categories.
export const COMMAND_GROUP_ORDER: readonly CommandGroup[] = [
  'Navigate',
  'Horses',
  'People',
  'Documents',
  'Buyers',
  'Expenses',
];

export interface CommandEntry {
  id: string;
  label: string;
  /** Secondary line shown under the label. */
  detail: string;
  /** Route to navigate to when the entry is chosen. */
  path: string;
  group: CommandGroup;
  /** Extra searchable text (registration numbers, vendors, breeds) not shown. */
  keywords: string;
}

export interface CommandSearchGroup {
  group: CommandGroup;
  items: CommandEntry[];
}

// Static navigation targets — always available, even in an empty workspace.
export const ROUTE_COMMANDS: readonly CommandEntry[] = (
  [
    ['dashboard', 'Home', 'Daily ranch operations', '/'],
    ['horses', 'Horse registry', 'All horse records', '/horses'],
    ['documents', 'Documents', 'Source records and review', '/documents'],
    ['expiring', 'Expiring soon', 'Coggins, health certificates, insurance and contracts', '/expiring'],
    ['ownership', 'Ownership', 'Transfers and documents', '/ownership'],
    ['medical', 'Health', 'Care overview and records', canonicalRoutes.health],
    ['breeding', 'Breeding pipeline', 'Breeding overview and records', canonicalRoutes.breeding],
    ['sales', 'Sales', 'Buyer pipeline and listings', '/sales'],
    ['financials', 'Money', 'Profit per animal and ranch P&L', '/financials'],
    ['costs', 'Costs', 'Cost per horse per day and supplier prices', '/costs'],
    ['expenses', 'Expenses', 'Receipts and cost tracking', '/expenses'],
    ['reminders', 'Tasks and reminders', 'Daily work queue', '/reminders'],
    ['assets', 'Equipment', 'Equipment overview and asset records', canonicalRoutes.equipment],
  ] as const
).map(([id, label, detail, path]) => ({ id, label, detail, path, group: 'Navigate' as const, keywords: '' }));

export interface CommandSources {
  horses: HorseLike[];
  documents: DocumentLike[];
  salesLeads: SalesLeadLike[];
  expenseReceipts: ExpenseLike[];
  ownershipRecords: OwnershipLike[];
  /** Route to a buyer's follow-up view; injected so the lib stays route-agnostic. */
  buyerPath: (leadId: string) => string;
}

function formatUsd(amount: number): string {
  const rounded = Math.max(0, Math.round(Number(amount) || 0));
  return `$${rounded.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

function personKey(name: string): string {
  return name.trim().toLowerCase();
}

// Build the People group from the owners already present on horse records and
// ownership transfers, counting distinct horses per person so the detail line
// ("caretaker of N horses") reflects real holdings rather than row counts.
function buildPeopleEntries(horses: HorseLike[], ownershipRecords: OwnershipLike[]): CommandEntry[] {
  const horsesByPerson = new Map<string, { name: string; horseIds: Set<string> }>();

  const add = (rawName: string, horseId: string) => {
    const name = rawName.trim();
    if (!name) return;
    const key = personKey(name);
    const existing = horsesByPerson.get(key);
    if (existing) {
      if (horseId) existing.horseIds.add(horseId);
    } else {
      horsesByPerson.set(key, { name, horseIds: new Set(horseId ? [horseId] : []) });
    }
  };

  for (const horse of horses) add(horse.owner, horse.id);
  for (const record of ownershipRecords) add(record.legalOwner, record.horseId);

  return [...horsesByPerson.values()].map(({ name, horseIds }) => {
    const count = horseIds.size;
    return {
      // Encode the full normalized name so distinct people never collide on the
      // React key: "Anne-Marie" vs "Anne Marie", or any non-ASCII name, each map
      // to a unique id (personKey already de-duplicates true duplicates).
      id: `person-${encodeURIComponent(personKey(name))}`,
      label: name,
      detail: count === 1 ? 'Owner · 1 horse' : `Owner · ${count} horses`,
      path: '/ownership',
      group: 'People' as const,
      keywords: 'owner buyer contact person',
    };
  });
}

/** Flatten the live workspace into a single searchable index. Pure. */
export function buildCommandEntries(sources: CommandSources): CommandEntry[] {
  const { horses, documents, salesLeads, expenseReceipts, ownershipRecords, buyerPath } = sources;

  const horseEntries: CommandEntry[] = horses.map((horse) => ({
    id: `horse-${horse.id}`,
    label: horse.name,
    detail: [horse.segment, horse.location?.barn].filter(Boolean).join(' · ') || 'Horse record',
    path: `/horses/${horse.id}`,
    group: 'Horses',
    keywords: [horse.breed, horse.registrationNumber].filter(Boolean).join(' '),
  }));

  const documentEntries: CommandEntry[] = documents.map((document) => ({
    id: `document-${document.id}`,
    label: document.title,
    detail: `${document.type} · ${document.state}`,
    path: '/documents?' + new URLSearchParams({ stage: 'Library', from: 'search', document: document.id }),
    group: 'Documents',
    keywords: `${document.type} ${document.state}`,
  }));

  const buyerEntries: CommandEntry[] = salesLeads.map((lead) => ({
    id: `lead-${lead.id}`,
    label: lead.name,
    detail: `${lead.stage} buyer`,
    path: buyerPath(lead.id),
    group: 'Buyers',
    keywords: `${lead.stage} buyer prospect`,
  }));

  const expenseEntries: CommandEntry[] = expenseReceipts.map((expense) => ({
    id: `expense-${expense.id}`,
    label: expense.title,
    detail: `${expense.category} · ${expense.vendor || 'No vendor'} · ${formatUsd(expense.amount)}`,
    path: '/expenses',
    group: 'Expenses',
    keywords: `${expense.category} ${expense.vendor} receipt cost`,
  }));

  return [
    ...ROUTE_COMMANDS,
    ...horseEntries,
    ...buildPeopleEntries(horses, ownershipRecords),
    ...documentEntries,
    ...buyerEntries,
    ...expenseEntries,
  ];
}

// Security gate for the private index. InteractionShell is mounted outside the
// route auth guard (it lives on /login too) and the workspace persists across
// sign-out, so the palette must only surface private records — owner names,
// receipt amounts, horse and document titles — to a viewer entitled to the app.
// This mirrors RequireCloudAuth's grant rule and is pure so it can be tested.
export interface PrivateIndexAccess {
  supabaseConfigured: boolean;
  hasLocalEntry: boolean;
  hasSession: boolean;
  status: string;
}

export function isPrivateIndexAllowed({
  supabaseConfigured,
  hasLocalEntry,
  hasSession,
  status,
}: PrivateIndexAccess): boolean {
  if (hasLocalEntry) return true; // local single-user entry
  if (!supabaseConfigured) return true; // no cloud: local build, full access
  return hasSession && status !== 'signed-out';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Lower is a better match. Label hits always beat metadata hits, and an exact /
// prefix / word-start label match is preferred in that order, so typing "war"
// surfaces the horse "Warrior" above a document that merely mentions "warranty".
export function scoreCommandEntry(entry: CommandEntry, normalizedQuery: string): number {
  if (!normalizedQuery) return 0;
  const label = entry.label.toLowerCase();
  if (label === normalizedQuery) return 0;
  if (label.startsWith(normalizedQuery)) return 1;
  if (new RegExp(`\\b${escapeRegExp(normalizedQuery)}`).test(label)) return 2;
  if (label.includes(normalizedQuery)) return 3;
  // Group name is part of the metadata haystack so a category query ("buyers",
  // "people", "expenses") surfaces that category's records.
  if (`${entry.detail} ${entry.keywords} ${entry.group}`.toLowerCase().includes(normalizedQuery)) return 4;
  return Number.POSITIVE_INFINITY;
}

export interface SearchOptions {
  /** Max results shown per group. */
  limitPerGroup?: number;
  /** Groups shown (in order) when the query is empty. */
  emptyStateGroups?: readonly CommandGroup[];
}

// Rank and group entries for a query. An empty query returns the navigation
// group so the palette opens to a useful default rather than a blank sheet.
export function searchCommandEntries(
  entries: CommandEntry[],
  rawQuery: string,
  options: SearchOptions = {},
): CommandSearchGroup[] {
  const { limitPerGroup = 6, emptyStateGroups = ['Navigate'] } = options;
  const normalized = rawQuery.trim().toLowerCase();

  const byGroup = new Map<CommandGroup, { entry: CommandEntry; score: number; order: number }[]>();
  const push = (entry: CommandEntry, score: number, order: number) => {
    const bucket = byGroup.get(entry.group);
    if (bucket) bucket.push({ entry, score, order });
    else byGroup.set(entry.group, [{ entry, score, order }]);
  };

  entries.forEach((entry, order) => {
    if (!normalized) {
      if (emptyStateGroups.includes(entry.group)) push(entry, 0, order);
      return;
    }
    const score = scoreCommandEntry(entry, normalized);
    if (Number.isFinite(score)) push(entry, score, order);
  });

  const groups = normalized ? COMMAND_GROUP_ORDER : emptyStateGroups;
  const result: CommandSearchGroup[] = [];
  for (const group of groups) {
    const ranked = byGroup.get(group);
    if (!ranked || ranked.length === 0) continue;
    ranked.sort((a, b) => a.score - b.score || a.order - b.order);
    result.push({ group, items: ranked.slice(0, limitPerGroup).map((row) => row.entry) });
  }
  return result;
}
