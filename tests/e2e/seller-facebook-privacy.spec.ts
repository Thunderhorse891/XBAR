import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

type ShareWindow = typeof window & {
  dialogs: string[];
  finish: (change: string) => void;
  lastToast: string;
};

// Render the seller page offline. Let a listing change between the user's click
// and a successful channel response, even if the usual store check was green.
test('seller Facebook actions share public listings only and recheck access after approval', async ({ page }) => {
  await page.context().setOffline(true);
  const { outputFiles } = await build({
    bundle: true,
    format: 'esm',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    define: {
      'import.meta.env': JSON.stringify({
        VITE_FACEBOOK_APP_ID: 'synthetic',
        VITE_PUBLIC_APP_URL: 'https://synthetic.invalid',
      }),
    },
    stdin: {
      resolveDir: process.cwd(),
      loader: 'jsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { MemoryRouter } from 'react-router-dom';
        import SharedAccess from './src/routes/SharedAccess';
        window.dialogs = [];
        window.open = url => { window.dialogs.push(String(url)); return null; };
        createRoot(document.getElementById('app')).render(<MemoryRouter><SharedAccess /></MemoryRouter>);
      `,
    },
    plugins: [
      {
        name: 'seller-listing-fixture',
        setup(builder) {
          builder.onResolve({ filter: /\/(useXbarStore|useUiStore|xbarPhaseTwo)$/ }, () => ({
            path: 'fixture',
            namespace: 'fixture',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            resolveDir: process.cwd(),
            contents: `
            import { create } from 'zustand';
            export const useUiStore = select => select({
              surfaceModes:{}, pushToast: toast => window.lastToast = toast.title,
            });
            const horses = ['Private', 'Public', 'Change'].map(id => ({ id, name:id + ' mare', sale:{} }));
            const listings = horses.map(({id}) => ({
              id:'listing-' + id, horseId:id, sharePath:'/profiles/' + id, channels:[], state:'Live',
              releaseConfirmedAt:'2026-01-01', releaseConfirmedBy:'Seller',
              accessMode:id === 'Private' ? 'Private Token' : 'Public Link', shareToken:'SYNTHETIC_SECRET',
            }));
            export const buildHorsePacketCompleteness = horse => ({sharePath:'/profiles/' + horse.id});
            export const useXbarStore = create(set => ({
              horses, sharedListings:listings, ownershipRecords:[], documents:[], salesLeads:[],
              recordSharedChannel: async id => {
                if (id === 'Change') await new Promise(resolve => {
                  window.finish = change => {
                    set({sharedListings:listings.map(item => item.horseId === id ? {...item,accessMode:change} : item)});
                    resolve();
                  };
                });
                return {ok:true,id};
              },
            }));
          `,
          }));
        },
      },
    ],
  });
  await page.setContent('<div id="app"></div>');
  await page.addScriptTag({ type: 'module', content: outputFiles[0].text });
  const row = (name: string) => page.locator('.stack-item--interactive').filter({ hasText: name + ' mare' });
  const action = { name: 'Post to Facebook', exact: true };
  const menu = page.getByRole('menuitem', action);
  const dialogs = () => page.evaluate(() => (window as ShareWindow).dialogs);
  await expect(row('Private').getByRole('button', { name: 'Copy link' })).toBeVisible();
  await expect(row('Private').getByRole('link', { name: 'Open listing' })).toHaveAttribute(
    'href',
    /\?t=SYNTHETIC_SECRET$/,
  );
  await expect(row('Private').getByRole('button', action)).toHaveCount(0);
  await row('Private').getByText('Private mare').dispatchEvent('contextmenu', { clientX: 80, clientY: 60 });
  await expect(page.getByRole('menuitem', { name: 'Rotate token' })).toBeVisible();
  await expect(menu).toHaveCount(0);
  await page.keyboard.press('Escape');
  await row('Public').getByRole('button', action).click();
  await row('Public').getByText('Public mare').dispatchEvent('contextmenu', { clientX: 80, clientY: 60 });
  await menu.click();
  await expect.poll(dialogs).toHaveLength(2);
  for (const dialog of await dialogs()) {
    expect(new URL(dialog).searchParams.get('href')).toBe('https://synthetic.invalid/app/profiles/Public');
    expect(dialog).not.toContain('SYNTHETIC_SECRET');
  }
  await row('Change').getByRole('button', action).click();
  await page.evaluate(() => (window as ShareWindow).finish('Private Token'));
  await expect.poll(() => page.evaluate(() => (window as ShareWindow).lastToast)).toBe('Facebook share blocked');
  expect(await dialogs()).toHaveLength(2);
});
