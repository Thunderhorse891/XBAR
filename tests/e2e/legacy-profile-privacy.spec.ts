import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

type LinkTestWindow = typeof window & {
  go: (path: string) => void;
  finishSlow: () => void;
  dialog: string;
};

// Render the real route and RPC parser in a network-free memory router. The
// fixture deliberately returns more than a legacy listing is allowed to show.
test('legacy buyer links discard records, stale tokens and delayed results', async ({ page }) => {
  await page.context().setOffline(true);
  const { outputFiles } = await build({
    bundle: true,
    format: 'esm',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    define: {
      'import.meta.env': JSON.stringify({
        VITE_SUPABASE_URL: 'https://synthetic.invalid',
        VITE_SUPABASE_ANON_KEY: 'synthetic',
        VITE_PUBLIC_SHARE_LOCAL_PREVIEW: 'true',
        VITE_FACEBOOK_APP_ID: 'synthetic',
        VITE_PUBLIC_APP_URL: 'https://synthetic.invalid',
      }),
    },
    stdin: {
      resolveDir: process.cwd(),
      loader: 'jsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
        import BuyerProfile from './src/routes/BuyerProfile';
        window.open = url => { window.dialog = String(url); return null; };
        function App() {
          window.go = useNavigate();
          return <Routes><Route path="/profiles/:id" element={<BuyerProfile />} /></Routes>;
        }
        createRoot(document.getElementById('app')).render(
          <MemoryRouter initialEntries={['/profiles/first?t=SYNTHETIC_SECRET']}><App /></MemoryRouter>
        );
      `,
    },
    plugins: [
      {
        name: 'synthetic-listing',
        setup(builder) {
          const fixture = `
          const profile = id => ({
            horse: {id, name: id + ' horse', sale:{listingState:'Market Ready'}, bloodline:{}, gallery:[],
              readiness:{packetStatus:'PRIVATE_STATUS',score:95}},
            documents:[{title:'PRIVATE_TITLE',summary:'PRIVATE_SUMMARY',state:'Ready',horseId:id}],
            sharedListing:{id,horseId:id,sharePath:'/profiles/'+id,state:'Live',accessMode:id === 'public' ? 'Public Link' : 'Private Token',shareToken:'SYNTHETIC_SECRET'},
          });
          const local = profile('local');
          export const useXbarStore = select => select({sharedListings:[local.sharedListing],documents:local.documents});
          export const useHorseRecord = id => id === 'local' ? local.horse : null;
          export const useUiStore = select => select({pushToast: () => {}});
          export const getSupabaseClient = () => ({
            async rpc(name, params) {
              if (name !== 'xbar_resolve_public_listing') return {};
              const id = params.p_share_path.split('/').pop();
              if (id === 'slow') await new Promise(resolve => window.finishSlow = resolve);
              return {data: id === 'local' ? null : profile(id),error:null};
            },
          });
          export const getHorseMediaSignedUrl = async () => null;
        `;
          builder.onResolve({ filter: /\/(useXbarStore|useUiStore|supabaseClient|cloudWorkspace)(?:\.js)?$/ }, () => ({
            path: 'fixture',
            namespace: 'fixture',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: fixture }));
        },
      },
    ],
  });
  await page.setContent('<title>XBAR</title><meta property="og:title" content="XBAR"><div id="app"></div>');
  await page.addScriptTag({ type: 'module', content: outputFiles[0].text });
  const go = (url: string) => page.evaluate((path) => (window as LinkTestWindow).go(path), url);
  const heading = (name: string) => page.getByRole('heading', { name, exact: true });
  const publicLink = page.getByRole('link', { name: 'Open public view' });
  const facebook = page.getByRole('button', { name: 'Post to Facebook' });
  await expect(heading('first horse')).toBeVisible();
  await expect(publicLink).toHaveCount(0);
  await expect(facebook).toHaveCount(0);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'XBAR');
  await expect(page.locator('meta[content*="SYNTHETIC_SECRET"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('PRIVATE_');
  await page.getByRole('button', { name: 'Request document' }).click();
  await page.getByLabel('Your name').fill('Prior buyer');
  // A stale response echoes the old valid token even though the URL changed.
  await go('/profiles/first?t=wrong');
  await expect(heading('Sale profile unavailable')).toBeVisible();
  await expect(heading('first horse')).toHaveCount(0);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'XBAR');
  await go('/profiles/slow?t=SYNTHETIC_SECRET');
  await page.waitForFunction(() => typeof (window as LinkTestWindow).finishSlow === 'function');
  await go('/profiles/second?t=SYNTHETIC_SECRET');
  await expect(heading('second horse')).toBeVisible();
  await page.evaluate(() => (window as LinkTestWindow).finishSlow());
  await page.getByRole('button', { name: 'Request document' }).click();
  await expect(page.getByLabel('Your name')).toHaveValue('');
  await expect(heading('second horse')).toBeVisible();
  await go('/profiles/public?t=SYNTHETIC_SECRET');
  await expect(heading('public horse')).toBeVisible();
  const clean = 'https://synthetic.invalid/app/profiles/public';
  await expect(publicLink).toHaveAttribute('href', clean);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', /public horse/);
  await expect(page.locator('meta[content*="SYNTHETIC_SECRET"]')).toHaveCount(0);
  await facebook.click();
  const dialog = new URL(await page.evaluate(() => (window as LinkTestWindow).dialog));
  expect(dialog.searchParams.get('href')).toBe(clean);
  expect(dialog.href).not.toContain('SYNTHETIC_SECRET');
  await go('/profiles/local?t=SYNTHETIC_SECRET&preview=local');
  await expect(heading('local horse')).toBeVisible();
  await expect(publicLink).toHaveCount(0);
  await expect(facebook).toHaveCount(0);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'XBAR');
  await expect(page.locator('meta[name="twitter:title"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('PRIVATE_');
  await expect(page.getByText(/This profile does not include documents/)).toBeVisible();
  await go('/profiles/local?t=SYNTHETIC_SECRET');
  await expect(heading('Sale profile unavailable')).toBeVisible();
});
