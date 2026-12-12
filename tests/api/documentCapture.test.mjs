import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentCaptureInput } from '../../src/components/DocumentCaptureInput.tsx';
import { renderRoute, nodes } from '../helpers/recordWorkflowHarness.mjs';

test('capture requests the rear camera with an accessible label and never claims a save', () => {
  const html = renderToStaticMarkup(DocumentCaptureInput({ disabled: false, onCapture() {} }));
  assert.match(html, /Capture document photo/);
  assert.match(html, /capture="environment"/);
  assert.match(html, /accept="image\/\*"/);
  assert.match(html, /Photo selected only/);
  assert.doesNotMatch(html, /Cloud Saved|Syncing|multiple/);
});

test('capture retains exact file bytes, resets for repeat shots, and cancellation is inert', () => {
  const files = [];
  const tree = DocumentCaptureInput({ disabled: false, onCapture: (file) => files.push(file) });
  const input = tree.props.children.find((x) => x.type === 'input');
  const file = new File(['synthetic image bytes'], 'image.jpg', { type: 'image/jpeg' });
  const target = { files: [file], value: 'image.jpg' };
  input.props.onChange({ currentTarget: target });
  assert.equal(files[0], file);
  assert.equal(target.value, '');
  input.props.onChange({ currentTarget: { files: [], value: '' } });
  assert.equal(files.length, 1);
  input.props.onChange({ currentTarget: { files: [file], value: 'image.jpg' } });
  assert.equal(files.length, 2);
});

test('disabled capture cannot enqueue even a dispatched change', () => {
  const tree = DocumentCaptureInput({
    disabled: true,
    onCapture() {
      assert.fail('denied');
    },
  });
  const input = tree.props.children.find((x) => x.type === 'input');
  assert.equal(input.props.disabled, true);
  input.props.onChange({ currentTarget: { files: [new File(['x'], 'x.jpg')], value: 'x.jpg' } });
});

test('actual Documents capture appends to normal intake without replacing a selected original', async () => {
  const f = await renderRoute('Documents', { currentUserName: 'Synthetic Seller' }, 'upload=1');
  const original = new File(['original'], 'original.pdf', { type: 'application/pdf' });
  const photo = new File(['photo'], 'scan.jpg', { type: 'image/jpeg' });
  const picker = nodes(f.tree, (n) => n.type === 'input' && n.props.multiple)[0];
  picker.props.onChange({ target: { files: [original] } });
  f.render();
  const camera = nodes(f.tree, (n) => n.type === 'DocumentCaptureInput')[0];
  assert.ok(camera, 'Documents must expose the explicit camera entry');
  assert.equal(camera.props.disabled, false);
  camera.props.onCapture(photo);
  f.render();
  let submitted;
  f.state.createDocumentIntake = async (input) => {
    submitted = input;
    return { ok: false, message: 'Synthetic failure' };
  };
  f.render();
  const add = nodes(f.tree, (n) => n.type === 'button' && n.props.children === 'Add docs')[0];
  await add.props.onClick();
  assert.deepEqual(submitted.files, [original, photo]);
  f.render();
  const retry = nodes(f.tree, (n) => n.type === 'button' && n.props.children === 'Retry upload')[0];
  assert.ok(retry, 'a failed intake must expose Retry');
  await retry.props.onClick();
  assert.deepEqual(submitted.files, [original, photo]);
});

test('actual Documents disables capture while intake is pending and for a role without upload capability', async () => {
  const f = await renderRoute('Documents', { currentUserName: 'Synthetic Seller' }, 'upload=1');
  const camera = () => nodes(f.tree, (n) => n.type === 'DocumentCaptureInput')[0];
  camera().props.onCapture(new File(['photo'], 'scan.jpg', { type: 'image/jpeg' }));
  let finish;
  f.state.createDocumentIntake = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  f.render();
  const pending = nodes(f.tree, (n) => n.type === 'button' && n.props.children === 'Add docs')[0].props.onClick();
  f.render();
  assert.equal(camera().props.disabled, true);
  finish({ ok: false, message: 'Synthetic interruption' });
  await pending;
  f.render();
  assert.equal(camera().props.disabled, false);
  f.state.currentRole = 'Viewer';
  f.render();
  assert.equal(camera().props.disabled, true);
});
