import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const require = createRequire(import.meta.url);
const source = await readFile('src/routes/OwnerDashboard.tsx', 'utf8');
const ast = ts.createSourceFile('OwnerDashboard.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let list;
function visit(node) {
  if (
    ts.isJsxElement(node) &&
    node.openingElement.tagName.getText(ast) === 'ul' &&
    node.getText(ast).includes('readiness.readiness.checks.billing')
  )
    list = node.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(list, 'render the actual owner-readiness list');
const compiled = transformSync(
  `import React from 'react'; export default function List({readiness}) { return (${list}); }`,
  { loader: 'tsx', format: 'cjs' },
).code;
const m = { exports: {} };
new Function('require', 'module', 'exports', compiled)(require, m, m.exports);
function render(checks, email = true) {
  return renderToStaticMarkup(
    createElement(m.exports.default, {
      readiness: { readiness: { checks, subsystems: { email, remindersCron: true }, warnings: [] } },
    }),
  );
}

test('configured but unverified checkout is not falsely described as unavailable', () => {
  const html = render({ billingReady: false, billingConfigured: true, checkoutVerified: false });
  assert.doesNotMatch(html, /Purchases are currently unavailable/);
  assert.match(html, /Checkout has not been independently verified by this check/);
});
test('missing billing configuration and missing email remain actionable independently', () => {
  const html = render({ billingReady: false, billingConfigured: false, checkoutVerified: false }, false);
  assert.match(html, /Purchases are currently unavailable/);
  assert.match(html, /Email service is currently unavailable/);
});
test('older readiness responses retain compatibility without inventing payment proof', () => {
  assert.match(render({ billingReady: false }), /Purchases are currently unavailable/);
  assert.doesNotMatch(
    render({ billingReady: true }),
    /Purchases are currently unavailable|Checkout has not been independently verified/,
  );
});

test('an explicit missing configuration cannot be overridden by an older readiness flag', () => {
  const html = render({ billingReady: true, billingConfigured: false, checkoutVerified: false });
  assert.match(html, /Purchases are currently unavailable/);
  assert.doesNotMatch(html, /Checkout has not been independently verified/);
});
