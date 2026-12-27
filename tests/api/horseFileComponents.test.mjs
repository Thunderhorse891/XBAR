import assert from 'node:assert/strict';
import test from 'node:test';
import { renderRoute, nodes, action } from '../helpers/recordWorkflowHarness.mjs';

test('horse Documents passes actual linked originals to the existing library even with no extracted facts', async () => {
  const doc = (id, horseId) => ({
    id,
    title: id,
    horseId,
    type: 'Other',
    state: 'Needs Review',
    summary: '',
    extractedTextPreview: '',
    entities: {},
    localFileKey: id,
  });
  const f = await renderRoute('components/HorseDocuments', {
    documents: [
      doc('linked', 'horse-context'),
      doc('wrong', 'another-horse'),
      doc('legacy', undefined),
      doc('unassigned', undefined),
    ],
  });
  f.state.horses = [{ ...f.state.horses[0], documents: ['legacy', 'wrong'], documentFacts: [] }];
  f.render();
  const library = nodes(f.tree, (n) => n.type === 'DocumentLibrary')[0];
  assert.deepEqual(
    library.props.documents.map((x) => x.id),
    ['linked', 'legacy'],
  );
  assert.equal(typeof library.props.onDownload, 'function');
  assert.equal(typeof library.props.onOpen, 'function');
  library.props.onReview(library.props.documents[0]);
  assert.deepEqual(f.calls, [['navigate', '/documents?horse=horse-context&from=profile&stage=Review&document=linked']]);
});
test('horse Documents upload uses the current horse and Upload stage', async () => {
  const f = await renderRoute('AnimalProfile');
  action(f, 'Documents');
  f.render();
  assert.equal(nodes(f.tree, (n) => n.type === 'HorseDocuments').length, 1);
  action(f, 'Upload Records');
  assert.deepEqual(f.calls, [['navigate', '/documents?horse=horse-context&from=profile&upload=1']]);
});
test('the overview distinguishes buyer-safe files, private files, pending review and missing records for this horse', async () => {
  const { horse } = await renderRoute('components/HorseDocuments');
  const doc = (id, type, state = 'Ready', horseId = horse.id) => ({
    id,
    type,
    state,
    horseId,
    title: id,
    summary: '',
    extractedTextPreview: '',
    entities: {},
    localFileKey: id,
  });
  const f = await renderRoute(
    'components/HorseDocuments',
    {
      documents: [
        doc('private', 'Breeding Contract'),
        doc('available', 'Vet Record'),
        doc('review', 'Coggins', 'Needs Review'),
        doc('retired', 'Registration', 'Archived'),
        doc('elsewhere', 'Coggins', 'Ready', 'other-horse'),
      ],
    },
    '',
    { exportName: 'HorseDocumentSummary', props: { horse, onShowAll: () => {} } },
  );
  const rows = nodes(f.tree, (n) => n.props.className === 'horse-doc-row').map((node) => ({
    target: new URL(node.props.to, 'https://example.test').searchParams,
    status: nodes(node, (child) => child.props['data-status'])[0].props['data-status'],
  }));
  assert.equal(rows[0].target.get('document'), 'review');
  assert.equal(rows[0].target.get('stage'), 'Review');
  assert.deepEqual(
    rows.filter(({ target }) => target.has('document')).map(({ target, status }) => [target.get('document'), status]),
    [
      ['review', 'Needs Review'],
      ['private', 'Seller only'],
      ['available', 'Ready to Share'],
    ],
  );
  assert.ok(rows.some(({ target, status }) => status === 'Missing' && target.get('upload') === '1'));
  assert.ok(rows.every(({ target }) => target.get('horse') === horse.id));
});
test('gallery exposes all active photos and requires confirmation before recoverable removal', async () => {
  const f = await renderRoute('components/HorsePhotoGallery');
  f.state.horses = [
    {
      ...f.state.horses[0],
      gallery: [
        { id: 'a', label: 'First', kind: 'Conformation', status: 'Approved', url: 'https://example.test/a.jpg' },
        { id: 'b', label: 'Second', kind: 'Sale Still', status: 'Pending', url: 'https://example.test/b.jpg' },
      ],
    },
  ];
  f.state.changeHorsePhoto = (...args) => {
    f.calls.push(args);
    return { ok: true, message: 'Updated' };
  };
  f.render();
  assert.equal(nodes(f.tree, (n) => n.props['aria-label']?.startsWith('View ')).length, 2);
  action(f, 'Remove photo');
  f.render();
  assert.equal(f.calls.length, 0);
  const confirm = nodes(f.tree, (n) => n.type === 'ConfirmActionDialog')[0];
  assert.equal(confirm.props.open, true);
  confirm.props.onConfirm();
  assert.deepEqual(f.calls[0], ['horse-context', 'a', 'remove']);
});
test('a replaced horse while confirmation is open cannot remove a different photo record', async () => {
  const f = await renderRoute('components/HorsePhotoGallery');
  f.state.horses = [
    {
      ...f.state.horses[0],
      gallery: [
        { id: 'a', label: 'First', kind: 'Conformation', status: 'Approved', url: 'https://example.test/a.jpg' },
      ],
    },
  ];
  f.state.changeHorsePhoto = (...args) => {
    f.calls.push(args);
    return { ok: true, message: 'Updated' };
  };
  f.render();
  action(f, 'Remove photo');
  f.render();
  f.state.horses = [{ ...f.state.horses[0], name: 'Different record' }];
  f.render();
  nodes(f.tree, (n) => n.type === 'ConfirmActionDialog')[0].props.onConfirm();
  assert.equal(
    f.calls.some((x) => x[2] === 'remove'),
    false,
  );
  assert.equal(f.calls[0][0], 'toast');
});

test('cancelling photo removal closes confirmation without changing any record', async () => {
  const f = await renderRoute('components/HorsePhotoGallery');
  f.state.horses = [
    {
      ...f.state.horses[0],
      gallery: [
        { id: 'a', label: 'First', kind: 'Conformation', status: 'Approved', url: 'https://example.test/a.jpg' },
      ],
    },
  ];
  f.state.changeHorsePhoto = (...args) => {
    f.calls.push(args);
    return { ok: true, message: 'Updated' };
  };
  f.render();
  action(f, 'Remove photo');
  f.render();
  nodes(f.tree, (n) => n.type === 'ConfirmActionDialog')[0].props.onCancel();
  f.render();
  assert.equal(nodes(f.tree, (n) => n.type === 'ConfirmActionDialog')[0].props.open, false);
  assert.equal(f.calls.length, 0);
});

test('documents already belonging to a different ranch cannot start a download under the new ranch', async () => {
  const f = await renderRoute('components/HorseDocuments', {
    documents: [
      {
        id: 'doc',
        title: 'Original',
        horseId: 'horse-context',
        type: 'Other',
        state: 'Needs Review',
        summary: '',
        extractedTextPreview: '',
        entities: {},
        fileUrl: 'https://example.test/old.pdf',
      },
    ],
  });
  f.cloud = {
    workspaceId: 'ranch-b',
    workspaceRole: 'Admin',
    session: { user: { id: 'account-b' } },
    workspaceReady: true,
    autosaveReady: true,
  };
  const prior = globalThis.window;
  globalThis.window = { localStorage: { getItem: () => 'ranch-a' } };
  try {
    nodes(f.tree, (n) => n.type === 'DocumentLibrary')[0].props.onDownload(
      nodes(f.tree, (n) => n.type === 'DocumentLibrary')[0].props.documents[0],
    );
    await new Promise((done) => setImmediate(done));
    assert.equal(f.calls[0][0], 'toast');
    assert.equal(f.calls[0][1].title, 'Ranch still loading');
  } finally {
    globalThis.window = prior;
  }
});
