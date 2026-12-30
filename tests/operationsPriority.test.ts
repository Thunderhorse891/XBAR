import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAlertDigest } from '../src/lib/alertCenter.js';
import { buildOperationsPriorities } from '../src/lib/operationsPriority.js';

const now = new Date('2026-06-05T12:00:00');
const documentBase = {
  uploadedBy: 'Manager',
  source: 'Manual Upload' as const,
  confidence: 1,
  duplicateRisk: 'Low' as const,
  extractedTextPreview: '',
  summary: '',
  entities: {},
};
const leadBase = {
  channel: 'Referral' as const,
  horseId: 'horse-1',
  lastTouch: '2026-05-20',
  savedListing: false,
  shareReady: false,
};

function priorities() {
  return buildOperationsPriorities(
    {
      horseNames: { 'horse-1': 'Blue Moon' },
      careRows: [
        {
          horseId: 'horse-1',
          horseName: 'Blue Moon',
          priority: 2,
          signals: [
            { key: 'coggins', label: 'Coggins', status: 'due', detail: 'Coggins overdue', dueDate: '2026-06-04' },
          ],
        },
      ],
      transferRows: [
        {
          horseId: 'horse-1',
          horseName: 'Blue Moon',
          transferStatus: 'Attention Required',
          dueDate: '2026-06-05',
          pendingCount: 1,
          reasons: ['Transfer packet missing'],
        },
      ],
      documents: [
        {
          ...documentBase,
          id: 'doc-1',
          title: 'Registration review',
          type: 'Registration',
          uploadedAt: '2026-06-03',
          state: 'Needs Review',
        },
      ],
      salesLeads: [
        { ...leadBase, id: 'lead-overdue', name: 'Avery', stage: 'New', nextFollowUp: '2026-06-01' },
        { ...leadBase, id: 'lead-later', name: 'Morgan', stage: 'New', nextFollowUp: '2026-06-20' },
      ],
    },
    now,
  );
}

test('daily briefing ranks ownership and overdue work first', () => {
  const result = priorities();
  assert.equal(result.top[0]?.kind, 'Ownership');
  // Only the Coggins and buyer have missed deadlines. Uploading a file does not set one.
  assert.equal(result.overdueCount, 2);
  assert.equal(result.items.find((item) => item.kind === 'Documents')?.timing, 'Unscheduled');
  assert.equal(result.dueCount, 4);
});
test('overdue sales follow-ups become due even when the lead is new', () => {
  const result = priorities();
  const lead = result.items.find((item) => item.id === 'sale-lead-overdue');
  assert.equal(lead?.urgency, 'Due');
  assert.equal(lead?.timing, 'Overdue');
});
test('future new leads stay clear until their follow-up approaches', () => {
  const result = priorities();
  const lead = result.items.find((item) => item.id === 'sale-lead-later');
  assert.equal(lead?.urgency, 'Clear');
  assert.equal(
    result.top.some((item) => item.id === 'sale-lead-later'),
    false,
  );
});

test('undated and invalid care dates stay visible without inflating urgency or the alert digest', () => {
  const result = buildOperationsPriorities(
    {
      horseNames: {},
      transferRows: [],
      documents: [],
      salesLeads: [],
      careRows: [
        {
          horseId: 'h1',
          horseName: 'Blue Moon',
          priority: 6,
          signals: [
            { key: 'wormer', label: 'Wormer', status: 'due', detail: 'No wormer on record yet' },
            { key: 'dental', label: 'Dental Float', status: 'due', detail: 'Check date', dueDate: '2026-02-30' },
            { key: 'coggins', label: 'Coggins', status: 'due', detail: 'Coggins overdue', dueDate: '2026-06-04' },
          ],
        },
      ],
    },
    now,
  );
  assert.equal(result.dueCount, 1);
  assert.equal(result.overdueCount, 1);
  assert.equal(result.watchCount, 2);
  assert.equal(result.top[0].id, 'care-h1-coggins');
  for (const item of result.items.slice(1)) {
    assert.equal(item.timing, 'Unscheduled');
    assert.equal(item.dueDate, undefined);
    assert.match(item.title, /^Check .* records for Blue Moon$/);
    assert.equal(item.route, '/medical?horse=h1');
  }
  assert.deepEqual(
    buildAlertDigest(result.items, now).alerts.map((item) => item.id),
    ['care-h1-coggins'],
  );
});

test('file receipt and buyer contact dates are history, never deadlines', () => {
  const result = buildOperationsPriorities(
    {
      careRows: [],
      transferRows: [],
      horseNames: {},
      documents: [
        {
          ...documentBase,
          id: 'scan/2',
          title: 'Registration',
          type: 'Registration',
          state: 'Needs Review',
          uploadedAt: '2025-05-01',
        },
      ],
      salesLeads: [{ ...leadBase, id: 'lead', name: 'Test', stage: 'Offer' }],
    },
    now,
  );
  assert.equal(result.overdueCount, 0);
  assert.ok(result.items.every((item) => item.timing === 'Unscheduled'));
  assert.equal(
    result.items.find((item) => item.kind === 'Documents')?.route,
    '/documents?stage=Review&document=scan%2F2',
  );
  assert.equal(priorities().top[0]?.route, '/ownership?horse=horse-1');
});
