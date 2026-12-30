import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const historical = readFileSync('supabase/migrations/20261001090000_workspace_keyed_storage_expand.sql', 'utf8');
const candidate = readFileSync('supabase/migrations/20261005122848_public_listing_projection.sql', 'utf8');
const runner = readFileSync('tests/database/verify-public-listing-projection.sh', 'utf8');

test('projection preserves selected-row release and token conditions verbatim', () => {
  const gate = (source) =>
    source.slice(
      source.indexOf(
        '  if not found then',
        source.indexOf('create or replace function public.xbar_resolve_public_listing_legacy('),
      ),
      source.indexOf(
        '\n  select\n    (payload::jsonb',
        source.indexOf('create or replace function public.xbar_resolve_public_listing_legacy('),
      ),
    );
  const original = gate(historical).trim();
  assert.ok(candidate.includes(original));
  assert.match(
    candidate,
    /where sl\.share_path = p_share_path\s+and sl\.state <> 'Archived'\s+order by sl\.updated_at desc\s+limit 1/,
  );
});

test('candidate changes only the existing resolver body without expanding privileges', () => {
  assert.equal((candidate.match(/create or replace function/gi) ?? []).length, 1);
  assert.match(
    candidate,
    /xbar_resolve_public_listing_legacy\(\s+p_share_path text,\s+p_share_token text default null\s+\)\s+returns jsonb\s+language plpgsql\s+security definer\s+set search_path to 'public'/,
  );
  const executable = candidate.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(executable, /\b(grant|revoke|drop|alter|insert|update|delete)\b/i);
  assert.doesNotMatch(candidate, /listing_row\.payload\s*\|\||payload::jsonb\s*-/);
});

test('runtime harness is isolated and executes the historical trigger, correction and idempotence', () => {
  for (const guard of ['PGHOST', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'recovery_fixture', 'synthetic-ci-only'])
    assert.ok(runner.includes(guard));
  assert.ok(runner.indexOf('exit 2') < runner.indexOf('psql -X'));
  assert.ok(runner.includes('expect_fixed=0'));
  assert.equal((runner.match(/expect_fixed=1/g) ?? []).length, 3);
  assert.ok(runner.includes('expect_fixed=closed'));
  const fixture = readFileSync('tests/database/public-listing-projection.sql', 'utf8');
  assert.match(fixture, /set local role anon/);
  assert.match(fixture, /987654/);
  assert.match(fixture, /PRIVATE_SENTINEL/);
  assert.match(fixture, /rollback;/);
});

test('projected primary-first media remains compatible with the actual buyer picker', async () => {
  const { build } = await import('esbuild');
  const { createRequire } = await import('node:module');
  const compiled = await build({
    entryPoints: ['src/lib/horseMedia.ts'],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    plugins: [
      {
        name: 'config',
        setup(b) {
          b.onResolve({ filter: /platformConfig\.js$/ }, () => ({ path: 'config', namespace: 'fixture' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const apiConfig={baseUrl:""};',
          }));
        },
      },
    ],
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  const selected = {
    id: 'selected',
    status: 'Approved',
    kind: 'Conformation',
    storagePath: 'synthetic/media-selected.jpg',
    isPrimary: true,
  };
  const older = { id: 'older', status: 'Approved', kind: 'Hero', url: 'https://example.invalid/older.jpg' };
  assert.equal(
    module.exports.primaryHorseMedia({ profileImage: '', gallery: [selected, older] }).storagePath,
    selected.storagePath,
  );
  assert.match(candidate, /order by coalesce\(asset -> 'isPrimary' = 'true'::jsonb, false\) desc/);
  assert.match(candidate, /and asset ->> 'url' <> ''/);
});

test('the final legacy resolver withholds all documents and keeps the original link and photo gates', () => {
  const patch = readFileSync('supabase/migrations/20261226180500_private_legacy_document_fields.sql', 'utf8');
  const executable = patch.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(executable, /\b(?:grant|revoke|alter|drop|delete|insert|update)\b/i);
  assert.doesNotMatch(executable, /\b(?:from|join)\s+(?:public\.)?documents\b/i);
  assert.equal((executable.match(/'documents'/g) ?? []).length, 1);
  assert.match(executable, /'documents',\s*'\[\]'::jsonb/);
  const source = (text) =>
    text.slice(
      text.indexOf('  select\n    sl.workspace_id'),
      text.indexOf("  select coalesce(\n    jsonb_agg(\n      jsonb_build_object(\n        'id', document_id,"),
    );
  const expected = source(candidate).trim();
  assert.match(expected, /releaseConfirmedAt/);
  assert.match(expected, /share_token/);
  assert.match(expected, /gallery_payload/);
  assert.ok(patch.includes(expected));
  const fixture = readFileSync('tests/database/legacy-listing-no-documents.sql', 'utf8');
  assert.match(fixture, /set local role anon/);
  assert.match(fixture, /result -> 'documents' is distinct from '\[\]'::jsonb/);
  assert.match(fixture, /rollback;\s*$/);
  assert.match(runner, /legacy-listing-no-documents\.sql/);
  assert.ok(runner.lastIndexOf('-f "$private_projection"') > runner.lastIndexOf('fail-closed.sql'));
});
