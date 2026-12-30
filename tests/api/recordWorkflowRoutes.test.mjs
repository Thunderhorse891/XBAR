import assert from 'node:assert/strict';
import test from 'node:test';
import { renderRoute, nodes, action } from '../helpers/recordWorkflowHarness.mjs';

test('Equipment Add opens the existing form without creating a placeholder record', async () => {
  const f = await renderRoute('Equipment');
  action(f, 'Add Equipment');
  assert.deepEqual(f.calls, [['create', { action: 'Add Equipment' }]]);
});
test('Equipment filters asset category and opens the selected existing asset', async () => {
  const asset = (id, category) => ({
    id,
    name: id,
    category,
    location: 'West',
    condition: 'Excellent',
    status: 'Available',
  });
  const f = await renderRoute('Equipment', {
    ranchAssets: [asset('tractor', 'Equipment'), asset('medical', 'Medical Kit')],
  });
  assert.equal(nodes(f.tree, (n) => n.props.children === 'medical').length, 0);
  action(f, 'Open details');
  assert.deepEqual(f.calls, [['navigate', '/assets?asset=tractor']]);
});
test('Open Group passes the canonical Young Stock filter and excludes archived horses', async () => {
  const f = await renderRoute('HerdGroups');
  f.state.horses = [
    ...f.state.horses,
    { ...f.horse, id: 'archived', segment: 'Broodmare', archive: { id: 'archive' } },
  ];
  f.render();
  assert.equal(nodes(f.tree, (n) => n.props.children === 'Broodmare').length, 0);
  assert.equal(nodes(f.tree, (n) => n.props.children === 'Open Group').length, 1);
  action(f, 'Open Group');
  assert.deepEqual(f.calls, [['navigate', '/horses?segment=Young+Stock']]);
});
test('horse profile preserves its horse for document upload and packet creation', async () => {
  const f = await renderRoute('AnimalProfile');
  action(f, 'Upload Records');
  action(f, 'Buyer Packet');
  assert.deepEqual(f.calls, [
    ['navigate', '/documents?horse=horse-context&from=profile&upload=1'],
    ['navigate', '/sale-packets?horse=horse-context'],
  ]);
});
test('Young Stock URL is a real roster filter, not an unrecognized value falling back to All', async () => {
  const f = await renderRoute('Horses', {}, 'segment=Young+Stock');
  const programs = nodes(f.tree, (n) => n.type === 'select' && n.props['aria-label'] === 'Filter by program');
  assert.equal(programs.length, 1);
  assert.equal(programs[0].props.value, 'Young Stock');
  assert.equal(nodes(f.tree, (n) => n.type === 'option' && n.props.value === 'Young Stock').length, 1);
  programs[0].props.onChange({ target: { value: 'All' } });
  f.render();
  assert.equal(f.params, '');
});

test('Equipment category selection changes the visible records and preserves the URL filter', async () => {
  const asset = (id, category) => ({
    id,
    name: id,
    category,
    location: 'West',
    condition: 'Excellent',
    status: 'Available',
  });
  const f = await renderRoute('Equipment', {
    ranchAssets: [asset('tractor', 'Equipment'), asset('trailer', 'Transport')],
  });
  const select = nodes(f.tree, (n) => n.type === 'select')[0];
  select.props.onChange({ target: { value: 'Transport' } });
  f.render();
  assert.equal(f.params, 'category=Transport');
  assert.equal(nodes(f.tree, (n) => n.props.children === 'tractor').length, 0);
  action(f, 'Open details');
  assert.deepEqual(f.calls, [['navigate', '/assets?asset=trailer']]);
});

test('asset details initialize from the requested asset rather than the first record', async () => {
  const asset = (id, location) => ({
    id,
    name: id,
    category: 'Equipment',
    location,
    condition: 'Excellent',
    status: 'Available',
    assignedTo: '',
    nextService: '2026-12-01',
    notes: '',
  });
  const f = await renderRoute(
    'RanchAssets',
    { ranchAssets: [asset('first', 'East'), asset('requested', 'West')] },
    'asset=requested',
  );
  assert.equal(nodes(f.tree, (n) => n.type === 'select' && n.props.value === 'requested').length, 1);
  assert.equal(nodes(f.tree, (n) => n.type === 'input' && n.props.value === 'West').length, 1);
  assert.equal(nodes(f.tree, (n) => n.type === 'input' && n.props.value === 'East').length, 0);
});

test('roles without asset management see disabled creation and no repair mutation', async () => {
  const f = await renderRoute('Equipment', {
    currentRole: 'Owner',
    ranchAssets: [
      { id: 'tractor', name: 'Tractor', category: 'Equipment', condition: 'Service Soon', location: 'West' },
    ],
  });
  const create = nodes(f.tree, (n) => n.props.children === 'Add Equipment')[0];
  assert.equal(create.props.disabled, true);
  assert.equal(nodes(f.tree, (n) => n.props.children === 'Mark Repaired').length, 0);
});

test('same-route unavailable asset clears the old editor and later hydration opens only the requested record', async () => {
  const asset = (id, location) => ({
    id,
    name: id,
    category: 'Equipment',
    location,
    condition: 'Excellent',
    status: 'Available',
    assignedTo: '',
    nextService: '',
    notes: '',
  });
  const f = await renderRoute('RanchAssets', { ranchAssets: [asset('a', 'East')] }, 'asset=a');
  f.params = 'asset=missing';
  f.render();
  assert.equal(nodes(f.tree, (n) => n.type === 'input' && n.props.value === 'East').length, 0);
  assert.equal(nodes(f.tree, (n) => n.props.children === 'Save asset changes')[0].props.disabled, true);
  f.state.ranchAssets = [...f.state.ranchAssets, asset('missing', 'West')];
  f.render();
  assert.equal(nodes(f.tree, (n) => n.type === 'select' && n.props.value === 'missing').length, 1);
  assert.equal(nodes(f.tree, (n) => n.type === 'input' && n.props.value === 'West').length, 1);
  assert.equal(nodes(f.tree, (n) => n.props.children === 'Save asset changes')[0].props.disabled, false);
});

test('breeding context-menu selection hydrates the selected horse economics before saving', async () => {
  const f = await renderRoute('Breeding');
  const horse = (id, fee) => ({
    ...f.horse,
    id,
    name: id,
    segment: 'Stud',
    breedingEconomics: {
      studFee: fee,
      bookedMares: 2,
      breedingCosts: 30,
      mareProductionValue: 40,
      foalProjectedValue: 50,
    },
  });
  f.state.horses = [horse('first', 100), horse('second', 900)];
  f.state.subscription = { ...f.state.subscription, tier: 'Enterprise', status: 'active' };
  f.state.updateBreedingEconomics = (id, economics) => {
    f.calls.push(['save', id, economics]);
    return { ok: true };
  };
  f.render();
  const select = () => nodes(f.tree, (n) => n.type === 'select')[0];
  select().props.onChange({ target: { value: 'first' } });
  f.render();
  const rows = nodes(f.tree, (n) => typeof n.props.onContextMenu === 'function');
  rows[1].props.onContextMenu({ preventDefault() {}, clientX: 0, clientY: 0 });
  f.render();
  nodes(f.tree, (n) => n.type === 'ContextMenu')[0]
    .props.items.find((i) => i.id === 'prepare-event')
    .onSelect();
  f.render();
  action(f, 'Save revenue model');
  assert.deepEqual(
    f.calls.find((c) => c[0] === 'save'),
    ['save', 'second', f.state.horses[1].breedingEconomics],
  );
});

test('breeding empty or removed selection never silently saves another horse', async () => {
  const f = await renderRoute('Breeding');
  f.state.horses = [
    { ...f.horse, id: 'first', segment: 'Stud' },
    { ...f.horse, id: 'second', segment: 'Stud' },
  ];
  f.state.subscription = { ...f.state.subscription, tier: 'Enterprise', status: 'active' };
  f.render();
  assert.equal(nodes(f.tree, (n) => n.props.children === 'Save revenue model').length, 0);
  nodes(f.tree, (n) => n.type === 'select')[0].props.onChange({ target: { value: 'first' } });
  f.render();
  f.state.horses = f.state.horses.slice(1);
  f.render();
  assert.equal(nodes(f.tree, (n) => n.props.children === 'Save revenue model').length, 0);
});

test('switching mares keeps notes and reminder drafts separate until the operator returns', async () => {
  const f = await renderRoute('Breeding');
  f.state.horses = ['one', 'two'].map((id) => ({ ...f.horse, id, sex: 'Mare' }));
  f.render();
  const pick = (value) => {
    nodes(f.tree, (n) => n.type === 'select')[0].props.onChange({ target: { value } });
    f.render();
  };
  const note = () => nodes(f.tree, (n) => n.type === 'textarea')[0].props;
  const reminder = () => nodes(f.tree, (n) => n.type === 'input' && n.props.type === 'date').at(-1).props;
  pick('one');
  note().onChange({ target: { value: 'Visit for mare one' } });
  reminder().onChange({ target: { value: '2026-12-30' } });
  f.render();
  pick('two');
  assert.equal(note().value, '');
  assert.equal(reminder().value, '');
  pick('one');
  assert.equal(note().value, 'Visit for mare one');
  assert.equal(reminder().value, '2026-12-30');
});
