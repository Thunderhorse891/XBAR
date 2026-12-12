import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  buyerPreviewMetadata,
  applyBuyerPreviewMetadata,
  NEUTRAL_BUYER_PREVIEW,
} from '../../src/lib/buyerPreviewMetadata.ts';
const publicInput = {
  shareToken: '',
  sharePath: '/profiles/synthetic',
  loaded: true,
  listing: { accessMode: 'Public Link', sharePath: '/profiles/synthetic' },
  horse: { name: 'Synthetic Secret Horse', breed: 'Synthetic breed', sex: 'Mare', age: 8, color: 'Bay' },
  image: 'https://synthetic.invalid/private.jpg',
};
test('private token metadata ignores even authorized horse/image fields and all unavailable states', () => {
  for (const patch of [
    { shareToken: 'secret' },
    { listing: { accessMode: 'Private Token', sharePath: publicInput.sharePath } },
    { loaded: false },
    { listing: undefined },
    { sharePath: '/profiles/next' },
    { horse: undefined },
  ])
    assert.deepEqual(buyerPreviewMetadata({ ...publicInput, ...patch }), NEUTRAL_BUYER_PREVIEW);
  const privateInput = { ...publicInput, shareToken: 'secret' };
  Object.defineProperty(privateInput, 'horse', {
    get() {
      throw Error('Private field was read');
    },
  });
  assert.deepEqual(buyerPreviewMetadata(privateInput), NEUTRAL_BUYER_PREVIEW);
});
function dom() {
  const nodes = [];
  const match = (n, s) => s.includes(`[${n.attribute}="${n.key}"]`);
  const doc = {
    title: 'stale',
    head: {
      appendChild(n) {
        n.parentNode = this;
        nodes.push(n);
      },
    },
    createElement() {
      return {
        setAttribute(k, v) {
          if (k === 'content') this.content = v;
          else {
            this.attribute = k;
            this.key = v;
          }
        },
        remove() {
          nodes.splice(nodes.indexOf(this), 1);
          this.parentNode = null;
        },
      };
    },
    querySelectorAll(s) {
      return nodes.filter((n) => match(n, s));
    },
  };
  return { doc, nodes };
}
test('public to private, revoked and unmounted transitions erase prior title, description, image and URLs', () => {
  const { doc, nodes } = dom();
  const publicMeta = buyerPreviewMetadata(publicInput);
  assert.match(publicMeta.title, /Synthetic Secret Horse/);
  applyBuyerPreviewMetadata(doc, publicMeta);
  assert.ok(nodes.some((n) => n.content === publicInput.image));
  const url = doc.createElement('meta');
  url.setAttribute('property', 'og:url');
  url.setAttribute('content', 'https://synthetic.invalid/?token=secret');
  doc.head.appendChild(url);
  for (const value of [
    buyerPreviewMetadata({ ...publicInput, shareToken: 'secret' }),
    buyerPreviewMetadata({ ...publicInput, loaded: false }),
    undefined,
  ]) {
    applyBuyerPreviewMetadata(doc, value);
    assert.equal(doc.title, 'XBAR');
    assert.doesNotMatch(
      JSON.stringify(nodes.map((n) => [n.key, n.content])),
      /Synthetic Secret Horse|private.jpg|token=secret/,
    );
  }
});
test('initial shell is neutral and route applies metadata before paint with cleanup', () => {
  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /<meta property="og:title" content="XBAR"/);
  assert.doesNotMatch(html, /<meta[^>]+content="[^"<>]*(?:shareToken|Synthetic Secret Horse)/);
  const source = readFileSync('src/routes/BuyerProfile.tsx', 'utf8');
  assert.match(source, /useLayoutEffect\(\(\) => \{[\s\S]*return \(\) => applyBuyerPreviewMetadata\(document\)/);
  assert.match(source, /shareToken, sharePath/);
});
test('actual PDF save button has an explicit visible accessible label, chooser identifies PDF', () => {
  const source = readFileSync('src/routes/BuyerProfile.tsx', 'utf8');
  assert.match(source, /mode === 'packet-downloaded'\s*\? 'Download PDF'/);
  assert.match(source, />\s*Get buyer PDF\s*<\/Button>/);
  assert.doesNotMatch(source, /'Download packet'|>\s*Download buyer packet/);
  assert.match(source, /Your name is required so the seller can respond/);
  assert.match(source, /await loadPublicBuyerProfile\(/);
});

test('rendered actual buyer action form exposes Download PDF as the save button name', async () => {
  const ts = await import('typescript');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const source = readFileSync('src/routes/BuyerProfile.tsx', 'utf8');
  const ast = ts.createSourceFile('BuyerProfile.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const panel = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'BuyerActionPanel');
  assert.ok(panel);
  const output = ts.transpileModule(panel.getText(ast) + '\nexport default BuyerActionPanel;', {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  let hook = 0;
  const useState = (initial) => [hook++ === 0 ? 'packet-downloaded' : initial, () => {}];
  // Only presentation wrappers/hooks are substituted; JSX comes from the actual route function.
  const element =
    (tag) =>
    ({ children, ...props }) =>
      React.createElement(tag, props, children);
  const names = ['Panel', 'Button', 'FieldGroup', 'Field', 'FieldLabel', 'Input'];
  const values = ['section', 'button', 'div', 'div', 'label', 'input'].map(element);
  new Function('require', 'exports', 'useState', ...names, output)(require, exports, useState, ...values);
  const html = renderToStaticMarkup(
    React.createElement(exports.default, {
      sharePath: '/profiles/synthetic',
      shareToken: 'synthetic',
      source: 'rpc',
      onLocalLog() {},
      onDownloadPacket: async () => ({ ok: false }),
    }),
  );
  assert.match(html, /<button[^>]*>Download PDF<\/button>/);
  assert.match(html, /<button[^>]*>Get buyer PDF<\/button>/);
});
