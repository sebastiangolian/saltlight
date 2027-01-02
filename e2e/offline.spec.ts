import { createServer, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { extname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { newGame, open, veteran } from './helpers';

test('after the first visit the game works without a network', async ({ page, context }) => {
  await open(page);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => new Promise<void>((done) => {
    if (navigator.serviceWorker.controller) done();
    else navigator.serviceWorker.addEventListener('controllerchange', () => done(), { once: true });
  })));
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Saltlight' })).toBeVisible();
  await newGame(page);
  await expect(page.locator('.goal')).toContainText('Clear the pier');
});

test.describe('a new version', () => {
  const slow = { timeout: 60_000 };
  const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
  /** The game of the build in versions that differ in their names, from a server that lets the browser keep everything for ten minutes, as that of the game does. */
  const host = {
    version: 1,
    /** What a navigation gets. The worker asks past the memory of the browser. */
    page: (answer: () => void): void => answer(),
    worker: (answer: () => void): void => answer(),
  };
  let server: Server;
  let url = '';
  const entry = /index-([\w-]+)\.js/g;
  const named = (text: string, version = host.version): string => text.replaceAll(entry, `index-v${version}.js`).replaceAll(/'saltlight-[0-9a-f]{12}'/g, `'saltlight-v${version}'`);

  test.beforeEach(async () => {
    Object.assign(host, { version: 1, page: (answer: () => void) => answer(), worker: (answer: () => void) => answer() });
    const real = /index-[\w-]+\.js/.exec(readFileSync('dist/index.html', 'utf8'))![0];
    server = createServer((request, response: ServerResponse) => {
      const path = new URL(request.url!, 'http://x').pathname.replace(/\/$/, '/index.html');
      const answer = (): void => {
        try {
          const file = readFileSync(`dist${path.replace(/index-v\d+\.js/, real)}`);
          response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'max-age=600' });
          response.end(path === '/sw.js' || path === '/index.html' ? named(file.toString()) : file);
        } catch {
          response.writeHead(404).end();
        }
      };
      // To store it, the worker asks with `reload`.
      if (path === '/index.html' && request.headers.pragma !== 'no-cache') host.page(answer);
      else if (path === '/sw.js') host.worker(answer);
      else answer();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://localhost:${(server.address() as AddressInfo).port}/`;
  });
  test.afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  /** Which version every page was that has been opened, and how often a new worker has come to the last one. While one page makes way for another, nobody answers. */
  const pages = (page: Page): Promise<string[]> => page.evaluate(() => JSON.parse(sessionStorage.getItem('pages') ?? '[]') as string[]).catch(() => []);
  const came = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { came: number }).came).catch(() => -1);
  /** Opens the game once, until the browser keeps it. */
  const visit = async (page: Page): Promise<void> => {
    await page.addInitScript(() => {
      Object.assign(window, { came: 0 });
      navigator.serviceWorker.addEventListener('controllerchange', () => (window as unknown as { came: number }).came++);
      document.addEventListener('DOMContentLoaded', () => {
        const version = /index-(v\d+)\.js/.exec(document.documentElement.innerHTML)?.[1];
        if (version) sessionStorage.setItem('pages', JSON.stringify([...(JSON.parse(sessionStorage.getItem('pages') ?? '[]') as string[]), version]));
      });
    });
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Saltlight' })).toBeVisible();
    await expect.poll(() => came(page), slow).toBe(1);
    expect(await pages(page)).toEqual(['v1']);
  };
  /** Comes back to it, and the page is not there in time: the one that is kept is shown, and the new version arrives behind it. */
  const back = async (page: Page): Promise<void> => {
    host.version = 2;
    let asked = 0;
    host.page = (answer) => { if (asked++ > 0) answer(); };
    await page.goto('about:blank');
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Saltlight' })).toBeVisible();
  };

  test('is there at the next visit, although the browser still remembers the page before', async ({ page }) => {
    await visit(page);
    host.version = 2;
    await page.goto('about:blank');
    await page.goto(url);
    await expect.poll(() => pages(page), slow).toEqual(['v1', 'v2']);
  });

  test('that comes while the title stands there untouched is taken at once', async ({ page }) => {
    await visit(page);
    await back(page);
    await expect.poll(() => pages(page), slow).toEqual(['v1', 'v1', 'v2']);
    await expect(page.getByRole('heading', { name: 'Saltlight' })).toBeVisible();
  });

  test('is not taken twice in a row, whatever the server sends', async ({ page }) => {
    await visit(page);
    // Every worker is a newer one, and the page is always the old one.
    host.worker = (answer) => { host.version++; answer(); };
    host.page = (answer) => { const { version } = host; host.version = 1; answer(); host.version = version; };
    await page.goto('about:blank');
    await page.goto(url);
    await expect.poll(async () => (await pages(page)).length, slow).toBe(3);
    await expect.poll(() => came(page), slow).toBe(1);
    // Nothing happens, so there is nothing to wait for.
    await page.waitForTimeout(1500);
    expect(await pages(page)).toEqual(['v1', 'v1', 'v1']);
  });

  test('waits for the next way to the title when somebody has touched something', async ({ page }) => {
    await visit(page);
    let send = (): void => {};
    host.worker = (answer) => { send = answer; };
    await back(page);
    await page.getByRole('heading', { name: 'Saltlight' }).tap();
    await expect.poll(() => { send(); send = () => {}; return came(page); }, slow).toBe(1);
    await page.waitForTimeout(1500);
    expect(await pages(page)).toEqual(['v1', 'v1']);
    await page.getByRole('button', { name: 'Settings' }).tap();
    await page.getByRole('button', { name: 'Back' }).tap();
    await expect.poll(() => pages(page), slow).toEqual(['v1', 'v1', 'v2']);
  });

  test('is not taken while something could not be saved', async ({ page }) => {
    await visit(page);
    await page.evaluate((campaign) => localStorage.setItem('saltlight', JSON.stringify({ campaign, settings: {} })), veteran());
    await page.addInitScript(() => {
      const { setItem } = Storage.prototype;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (this === localStorage) throw new DOMException('full', 'QuotaExceededError');
        setItem.call(this, key, value);
      };
    });
    await back(page);
    await expect.poll(() => came(page), slow).toBe(1);
    await page.waitForTimeout(1500);
    expect(await pages(page)).toEqual(['v1', 'v1']);
  });
});
