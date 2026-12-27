import assert from 'node:assert/strict';
import test from 'node:test';
import { sellerInbox } from '../src/lib/sellerInbox.js';
import type { DocumentRecord, HorseRecord, SaleRequirements } from '../src/types/xbar.js';

const day = '2027-06-01';
const rules: SaleRequirements = {
  saleDate: '2027-06-12',
  pickupDate: '2027-06-14',
  cogginsMonths: 6,
  required: { Coggins: 'sale', 'Vet Record': 'pickup' },
};
const horse = (id: string, requirements?: SaleRequirements) =>
  ({ id, name: 'Copper', sale: { requirements } }) as HorseRecord;
const record = (fields: Partial<DocumentRecord> = {}) =>
  ({
    id: 'r&1',
    title: 'Coggins test',
    horseId: 'h1',
    type: 'Coggins',
    state: 'Ready',
    storagePath: 'private/original.pdf',
    entities: { collectionDate: '2027-05-13' },
    ...fields,
  }) as DocumentRecord;

test('a review for the right horse wins over missing documents with earlier deadlines and keeps its record link', () => {
  const actions = sellerInbox(
    [horse('h1', rules), horse('h2', { ...rules, saleDate: '2027-06-02' })],
    [record({ state: 'Needs Review', identityReviewRequired: true })],
    day,
  );
  assert.equal(actions.length, 4);
  assert.deepEqual(
    actions.map((a) => a.kind),
    ['conflict', 'sale', 'pickup', 'pickup'],
  );
  assert.equal(actions[0].to, '/documents?stage=Review&record=r%261&from=home&horse=h1');
  assert.equal(actions[0].horseId, 'h1');
  assert.equal(actions[1].to, '/documents?horse=h2&upload=1&from=home');
  assert.match(actions[0].reason, /Before sale/);
  assert.match(actions[2].reason, /At pickup/);
});
test('a six month cutoff requests a newer test only when required, while an unknown date opens the original', () => {
  const old = record({ entities: { collectionDate: '2026-12-11' } });
  const actions = sellerInbox([horse('h1', rules)], [old], day);
  assert.equal(actions[0].label, 'Upload Coggins');
  assert.match(actions[0].reason, /Too old/);
  assert.equal(sellerInbox([horse('h1', { ...rules, cogginsMonths: 12 })], [old], day).length, 1);
  const unknown = sellerInbox([horse('h1', rules)], [record({ entities: {} })], day);
  assert.equal(unknown[0].to, '/documents?stage=Library&record=r%261&from=home&horse=h1');
  assert.match(unknown[0].reason, /Unknown/);
});
test('unassigned duplicates are review actions, archived records and archived horses stay out', () => {
  const archived = { ...horse('old'), archive: {} } as HorseRecord;
  const actions = sellerInbox(
    [archived],
    [
      record({ id: '1', state: 'Archived', identityReviewRequired: true }),
      record({ id: '2', horseId: 'old', state: 'Matched' }),
      record({ horseId: undefined, duplicateRisk: 'Possible Duplicate', state: 'Needs Review' }),
    ],
    day,
  );
  assert.equal(actions.length, 1);
  assert.equal(actions[0].horseId, null);
  assert.equal(actions[0].label, 'Compare duplicate');
  assert.ok(!actions[0].to.includes('horse='));
});
test('an invalid rule links to the selected horse’s sale panel and a valid replacement clears only its gap', () => {
  assert.equal(
    sellerInbox([horse('A&B', { ...rules, pickupDate: '' })], [], day)[0].to,
    '/horses/A%26B?tab=Ready+to+Sell',
  );
  const complete = sellerInbox(
    [horse('h1', rules)],
    [record({ storagePath: undefined, id: 'no-original' }), record()],
    day,
  );
  assert.deepEqual(
    complete.map((item) => item.kind),
    ['pickup'],
  );
});
