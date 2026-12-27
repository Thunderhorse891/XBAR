import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const fixture = {
  cloud: {
    status: 'signed-in',
    session: { user: { id: 'user' } },
    workspaceId: 'ranch',
    autosaveReady: true,
    autosaveUnlocked: true,
    workspaceRole: 'Admin',
  },
  owner: 'ranch',
  pathname: '/horses',
};
globalThis.__writeScreen = fixture;
const result = await build({
  entryPoints: ['src/components/RequireWorkspaceWrites.tsx'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  jsx: 'automatic',
  plugins: [
    {
      name: 'controlled-screen',
      setup(b) {
        b.onResolve({ filter: /^(react(?:-router-dom|\/jsx-runtime)?$|@\/|.*\.css$)/ }, ({ path }) =>
          path === '@/lib/workspaceWriteGate' ? undefined : { path, namespace: 'fixture' },
        );
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
          const sources = {
            'react/jsx-runtime':
              'export const jsx=(type,props)=>({type,props});export const jsxs=jsx;export const Fragment="fragment";',
            'react-router-dom':
              'export const Navigate="redirect";export const Link="link";export const useLocation=()=>({pathname:f.pathname});',
            '@/components/BrandMark': 'export const XbarMark="brand";',
            '@/lib/recordsOwner': 'export const readRecordsOwner=()=>f.owner;',
            '@/store/useXbarStore':
              'export const useWorkspaceHydrated=()=>!f.cold;export const useWorkspaceReady=()=>!!f.profile;',
            '@/store/useCloudStore': 'export const useCloudStore=()=>f.cloud;',
          };
          if (path.endsWith('.css')) return { contents: '' };
          if (!sources[path]) throw new Error(`Uncontrolled import: ${path}`);
          return { contents: 'const f=globalThis.__writeScreen;' + sources[path] };
        });
      },
    },
  ],
});
const mod = { exports: {} };
new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports);
const render = () => mod.exports.RequireWorkspaceWrites({ children: 'editable-workflow' });
test('screen hides all entry surfaces during reconciliation and conflict, with explicit recovery routes', () => {
  fixture.cloud.autosaveReady = false;
  let text = JSON.stringify(render());
  assert.doesNotMatch(text, /editable-workflow/);
  assert.match(text, /Checking ranch connection/);
  fixture.cloud.autosaveReady = true;
  fixture.cloud.autosaveUnlocked = false;
  text = JSON.stringify(render());
  assert.doesNotMatch(text, /editable-workflow/);
  assert.match(text, /Open Settings/);
  assert.match(text, /does not replace or upload records/);
  fixture.pathname = '/settings';
  assert.match(JSON.stringify(render()), /editable-workflow/, 'existing recovery/export/account page stays reachable');
});
test('the ready and offline same-ranch screen renders, but a missing binding does not', () => {
  fixture.pathname = '/documents';
  fixture.cloud.autosaveUnlocked = true;
  fixture.cloud.syncState = 'error';
  assert.match(JSON.stringify(render()), /editable-workflow/);
  fixture.owner = '';
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/);
  fixture.cloud.session = null;
  fixture.cloud.status = 'signed-out';
  assert.match(JSON.stringify(render()), /editable-workflow/, 'intentional device-only entry remains available');
});

test('settled records remain accessible when only local-file promotion is incomplete', () => {
  fixture.cloud = {
    status: 'signed-in',
    session: { user: { id: 'user' } },
    workspaceId: 'ranch',
    workspaceRole: 'Admin',
    autosaveReady: true,
    autosaveUnlocked: true,
  };
  fixture.owner = 'local';
  fixture.pathname = '/horses';
  assert.match(JSON.stringify(render()), /editable-workflow/);
  fixture.cloud.autosaveUnlocked = false;
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/, 'local ownership alone never unlocks a conflict');
});

test('settled snapshot recovery requires the same account, ranch and permission', () => {
  fixture.cloud = {
    status: 'signed-in',
    session: { user: { id: 'user' } },
    workspaceId: '',
    workspaceRole: 'Admin',
    autosaveReady: true,
    autosaveUnlocked: true,
    recoveryContext: { userId: 'user', workspaceId: 'ranch', workspaceRole: 'Admin' },
  };
  fixture.owner = 'account:user';
  fixture.pathname = '/horses';
  assert.match(JSON.stringify(render()), /editable-workflow/);
  fixture.cloud.recoveryContext.userId = 'another-user';
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/);
  fixture.cloud.recoveryContext.userId = 'user';
  fixture.cloud.recoveryContext.workspaceRole = 'Pending access';
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/);
  fixture.cloud.recoveryContext.workspaceRole = 'Owner';
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/, 'a changed recovery role is not settled access');
  fixture.cloud.recoveryContext.workspaceRole = 'Admin';
  fixture.cloud.recoveryContext.workspaceId = undefined;
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/, 'recovery must carry an explicit scope');
  fixture.cloud.recoveryContext.workspaceId = 'ranch';
  fixture.owner = 'account:another-user';
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/, 'another account vault cannot authorize entry');
  fixture.owner = 'account:user';
  fixture.cloud.autosaveUnlocked = false;
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/, 'a verified grant does not settle a conflict');
});

test('verified legacy account snapshots with no relational ranch remain editable', () => {
  fixture.cloud = {
    status: 'signed-in',
    session: { user: { id: 'legacy-user' } },
    workspaceId: '',
    workspaceRole: 'Admin',
    autosaveReady: true,
    autosaveUnlocked: true,
    recoveryContext: { userId: 'legacy-user', workspaceId: null, workspaceRole: 'Admin' },
  };
  fixture.owner = 'account:legacy-user';
  fixture.pathname = '/horses';
  assert.match(JSON.stringify(render()), /editable-workflow/);
  fixture.cloud.recoveryContext = undefined;
  assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/, 'an unverified first setup still waits');
});

test('home offers setup automatically only for a reconciled empty account with no existing profile', () => {
  fixture.pathname = '/';
  fixture.owner = 'account:user';
  const fresh = {
    status: 'signed-in',
    session: { user: { id: 'user' } },
    workspaceReady: true,
    workspaceId: '',
    workspaceRole: 'Pending access',
    autosaveReady: true,
    autosaveUnlocked: true,
    syncState: 'idle',
  };
  fixture.cloud = fresh;
  assert.deepEqual(render(), { type: 'redirect', props: { to: '/setup', replace: true } });
  const scope = { userId: 'user', workspaceId: null, workspaceRole: 'Pending access' };
  fixture.cloud = { ...fresh, recoveryContext: scope };
  assert.deepEqual(render(), { type: 'redirect', props: { to: '/setup', replace: true } });
  for (const override of [
    { recoveryContext: { ...scope, userId: 'other' } },
    { recoveryContext: { ...scope, workspaceRole: 'Admin' } },
    { recoveryContext: { ...scope, workspaceId: undefined } },
    { workspaceReady: false },
    { workspaceId: 'ranch' },
    { autosaveReady: false },
    { autosaveUnlocked: false },
    { syncConflict: true },
    { syncState: 'error' },
    { recoveryContext: { userId: 'user', workspaceId: 'ranch', workspaceRole: 'Admin' } },
  ]) {
    fixture.cloud = { ...fresh, ...override };
    assert.notEqual(render().type, 'redirect');
    assert.doesNotMatch(JSON.stringify(render()), /editable-workflow/);
  }
  fixture.cloud = fresh;
  fixture.cold = true;
  assert.notEqual(render().type, 'redirect');
  fixture.cold = false;
  fixture.profile = true;
  assert.notEqual(render().type, 'redirect');
  fixture.profile = false;
  fixture.owner = 'account:other';
  assert.notEqual(render().type, 'redirect');
});
