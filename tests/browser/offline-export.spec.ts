import { advanced, graph, inspectProject, moreFiles } from './helpers/authoring';
import { test, expect } from '@playwright/test';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
let oracle: typeof import('../../src/core/persistence') & typeof import('../../src/core/domain/geometry') & typeof import('../../src/core/catalog');
let oracleDir: string;
const comparisonAssetPath = '/pushbutton-comparison.circuit.json';
const interlockAssetPath = '/relay-interlock.circuit.json';
const timedAssetPath = '/timed-changeover.circuit.json';
test.beforeAll(async () => {
  oracleDir = await mkdtemp(join(tmpdir(), 'export-oracle-'));
  const outfile = join(oracleDir, 'oracle.mjs');
  await build({ stdin: { contents: "export {decodeProject} from './src/core/persistence'; export {portPosition} from './src/core/domain/geometry'; export {getDefinition} from './src/core/catalog';", resolveDir: process.cwd() }, outfile, bundle: true, platform: 'node', format: 'esm' });
  oracle = await import(pathToFileURL(outfile).href);
});
test.afterAll(async () => { if (oracleDir) await rm(oracleDir, { recursive: true, force: true }); });

for (const stalePath of ['/', '/index.html']) {
  test(`production service worker rejects a stale 200 shell at ${stalePath}`, async ({ page }) => {
    const dist = 'dist/ui';
    const html = await readFile(join(dist, 'index.html'));
    const worker = await readFile(join(dist, 'service-worker.js'));
    expect(worker.toString()).toContain(JSON.stringify(createHash('sha256').update(html).digest('hex')));
    // Keep the module references intact so checking asset names is not sufficient.
    const stale = Buffer.concat([html, Buffer.from('<!-- stale shell -->')]);
    const files = new Map([
      ['/fixture', Buffer.from('<!doctype html><title>Offline install fixture</title>')],
      ['/', stalePath === '/' ? stale : html],
      ['/index.html', stalePath === '/index.html' ? stale : html],
      ['/service-worker.js', worker],
      ['/selfhold.circuit.json', await readFile(join(dist, 'selfhold.circuit.json'))],
      [comparisonAssetPath, await readFile(join(dist, comparisonAssetPath.slice(1)))],
      [interlockAssetPath, await readFile(join(dist, interlockAssetPath.slice(1)))],
      [timedAssetPath, await readFile(join(dist, timedAssetPath.slice(1)))],
    ]);
    for (const name of await readdir(join(dist, 'assets'))) {
      files.set(`/assets/${name}`, await readFile(join(dist, 'assets', name)));
    }
    const served = new Map<string, number>();
    const server = createServer((request, response) => {
      const path = request.url ?? '';
      const body = files.get(path);
      const status = body ? 200 : 404;
      served.set(path, status);
      const mime = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css'
        : path.endsWith('.json') ? 'application/json' : 'text/html';
      response.writeHead(status, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
      response.end(body);
    });
    try {
      await once(server.listen(0, '127.0.0.1'), 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP listener');
      await page.goto(`http://127.0.0.1:${address.port}/fixture`);
      const state = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.register('/service-worker.js');
        const candidate = registration.installing ?? registration.waiting ?? registration.active;
        if (!candidate) throw new Error('Expected a service worker candidate');
        return await new Promise<ServiceWorkerState>(resolve => {
          const observe = () => {
            if (candidate.state === 'redundant' || candidate.state === 'installed' || candidate.state === 'activated') {
              candidate.removeEventListener('statechange', observe);
              resolve(candidate.state);
            }
          };
          candidate.addEventListener('statechange', observe);
          observe();
        });
      });
      expect(state).toBe('redundant');
      for (const path of files.keys()) expect(served.get(path), path).toBe(200);
      expect(await page.evaluate(() => caches.keys())).toEqual([]);
    } finally {
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    }
  });
}

test('real production service worker precache controls page and restarts offline with example', async ({ page, context }) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/'); await page.locator('.file-feedback > summary').click(); await expect(page.getByText('Offline ready', { exact: false })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  expect(await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration('/');
    return !!registration?.active && registration.active === navigator.serviceWorker.controller;
  })).toBe(true);
  const cache = await page.evaluate(async () => { const keys = await caches.keys(); const own = keys.filter(k => k.startsWith('independent-circuit-static-')); return { own, paths: await Promise.all(own.map(async k => (await (await caches.open(k)).keys()).map(r => new URL(r.url).pathname))), controlled: !!navigator.serviceWorker.controller }; });
  expect(cache.controlled).toBe(true); expect(cache.own).toHaveLength(1); expect(cache.own[0]).toMatch(/[a-f0-9]{20}$/);
  expect(cache.paths[0]).toContain('/index.html'); expect(cache.paths[0]).toContain('/selfhold.circuit.json'); expect(cache.paths[0]).toContain(comparisonAssetPath);
  expect(cache.paths[0]?.every(p => ['/', '/index.html', '/selfhold.circuit.json', comparisonAssetPath, interlockAssetPath, timedAssetPath].includes(p) || p.startsWith('/assets/'))).toBe(true);
  await page.evaluate(async () => { await (await caches.open('unrelated-cache')).put('/other', new Response('keep')); });
  await context.setOffline(true); await page.reload();
  await expect(page.getByRole('heading', { name: 'Independent Circuit Editor' })).toBeVisible(); await page.locator('.file-feedback > summary').click(); await expect(page.getByText('Offline ready', { exact: false })).toBeVisible();
  page.once('dialog', d => d.accept('Discard')); await moreFiles(page); await page.getByRole('button', { name: 'Load example', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Objects (7 symbols)' })).toBeVisible();
  expect(cache.paths[0]?.some(p => /assets\/worker-.*\.js$/.test(p))).toBe(true);
  const runtimeWorkers: string[] = []; page.on('worker', w => runtimeWorkers.push(w.url()));
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('[data-observable="device_relay/energized"]')).toContainText('false');
  await page.locator('[data-actuator="instance_start"]').focus(); await page.keyboard.press(' ');
  await expect(page.locator('[data-observable="device_relay/energized"]')).toContainText('true');
  expect(runtimeWorkers.some(p => /worker-.*\.js/.test(p))).toBe(true);
  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  expect(await page.evaluate(() => caches.has('unrelated-cache'))).toBe(true); expect(errors).toEqual([]);
  // Real registration of the same built worker at a distinct script URL exercises
  // conservative waiting/activation, not a mocked service worker or changed asset build.
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Lamp', exact: true }).click(); await advanced(page); await page.getByRole('button', { name: 'Place at coordinates', exact: true }).click();
  await expect(page.locator('header')).toContainText('Unsaved changes');
  await page.evaluate(async () => { await navigator.serviceWorker.register('/service-worker.js?waiting-policy'); });
  await expect.poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/'))?.waiting)).toBe(true);
  await expect(page.getByRole('heading', { name: 'Objects (8 symbols)' })).toBeVisible(); await expect(page.locator('header')).toContainText('Unsaved changes');
});

test('the built Build sidebar keeps Object list closed through a 7 → 0 → 7 download round trip', async ({ page }) => {
  // Use the ordinary production-preview project and the same page throughout. This
  // seam selects the browser download path; it does not exercise a native picker.
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Independent Circuit Editor', exact: true })).toBeVisible();
  const buildPane = page.getByRole('complementary', { name: 'Palette and objects', exact: true });
  const heading = buildPane.getByRole('heading', { level: 3, name: /^Objects \(\d+ symbols\)$/ });
  const summary = buildPane.locator('summary').filter({ hasText: /^Object list$/ });
  async function expectClosedCount(symbols: number) {
    await expect(heading).toHaveCount(1);
    await expect(heading).toBeVisible();
    await expect(heading).toHaveText(`Objects (${symbols} symbols)`);
    await expect(summary).toHaveCount(1);
    await expect(summary).toBeVisible();
    await expect(summary.locator('..')).not.toHaveAttribute('open');
  }
  async function discardAnd(action: () => Promise<unknown>) {
    const answered = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
      const kind = dialog.type(), choice = dialog.defaultValue();
      if (kind === 'prompt' && choice === 'Cancel') await dialog.accept('Discard');
      else await dialog.dismiss();
      expect([kind, choice]).toEqual(['prompt', 'Cancel']);
    });
    await Promise.all([answered, action()]);
  }

  const lesson = JSON.parse(await readFile('public/selfhold.circuit.json', 'utf8'));
  await moreFiles(page);
  await discardAnd(() => page.getByRole('button', { name: 'Load example', exact: true }).click());
  await expectClosedCount(7);
  await inspectProject(page);
  expect(await graph(page)).toEqual(lesson);

  const builtWorkers = (await readdir('dist/ui/assets')).filter(path => /^worker-[\w-]+\.js$/.test(path));
  expect(builtWorkers).toHaveLength(1);
  const workerURL = new URL(`/assets/${builtWorkers[0]}`, page.url()).href;
  await Promise.all([
    page.waitForEvent('worker', { predicate: worker => worker.url() === workerURL, timeout: 5_000 }),
    page.getByRole('button', { name: 'Run', exact: true }).click(),
  ]);
  const relay = page.locator('[data-observable="device_relay/energized"]');
  const pressed = page.locator('[data-observable="device_start/pressed"]');
  await expect(relay).toContainText(/energized: false$/);
  await page.locator('[data-actuator="instance_start"]').focus();
  await page.keyboard.down(' ');
  try {
    await expect(pressed).toContainText(/pressed: true$/);
    await expect(relay).toContainText(/energized: true$/);
  } finally { await page.keyboard.up(' '); }
  await expect(pressed).toContainText(/pressed: false$/);
  await expect(relay).toContainText(/energized: true$/);
  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Simulation — Editing', exact: true })).toBeVisible();
  expect(await graph(page)).toEqual(lesson);

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 5_000 }),
    page.getByRole('button', { name: 'Download copy', exact: true }).click(),
  ]);
  expect(await download.failure()).toBeNull();
  const bytes = await readFile(await download.path());
  expect(JSON.parse(bytes.toString('utf8'))).toEqual(lesson);
  await discardAnd(() => page.getByRole('button', { name: 'New', exact: true }).click());
  await expectClosedCount(0);
  expect((await graph(page)).sheets).toMatchObject([{ instances: [], junctions: [], wires: [], annotations: [] }]);

  await discardAnd(() => page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
    name: download.suggestedFilename(), mimeType: 'application/json', buffer: bytes,
  }));
  await expectClosedCount(7);
  expect(await graph(page)).toEqual(lesson);
});

test('real production service worker caches and runs the pushbutton comparison offline', async ({ page, context }) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/'); await page.locator('.file-feedback > summary').click(); await expect(page.getByText('Offline ready', { exact: false })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const cache = await page.evaluate(async () => { const keys = await caches.keys(); const own = keys.filter(k => k.startsWith('independent-circuit-static-')); return { own, paths: await Promise.all(own.map(async k => (await (await caches.open(k)).keys()).map(r => new URL(r.url).pathname))), controlled: !!navigator.serviceWorker.controller }; });
  expect(cache.controlled).toBe(true); expect(cache.own).toHaveLength(1); expect(cache.paths[0]).toContain(comparisonAssetPath);
  await context.setOffline(true); await page.reload();
  await expect(page.getByRole('heading', { name: 'Independent Circuit Editor' })).toBeVisible(); await page.locator('.file-feedback > summary').click(); await expect(page.getByText('Offline ready', { exact: false })).toBeVisible();
  await inspectProject(page);
  page.once('dialog', d => d.accept('Discard')); await moreFiles(page); await page.getByRole('button', { name: /pushbutton comparison/i }).click(); await expect(page.getByRole('heading', { name: 'Objects (5 symbols)' })).toBeVisible();
  const lesson = await graph(page), instances = lesson.sheets[0]!.instances;
  const noButton = instances.find(i => i.definition.id === 'core.pushbutton.no')!;
  const ncButton = instances.find(i => i.definition.id === 'core.pushbutton.nc')!;
  const lamps = instances.filter(i => i.definition.id === 'core.lamp');
  const copy = (instance: typeof noButton) => `${lesson.devices.find(d => d.id === instance.deviceId)?.name ?? ''} ${instance.label}`;
  const noLamp = lamps.find(lamp => /\bNO\b|normally open/i.test(copy(lamp)))!;
  const ncLamp = lamps.find(lamp => /\bNC\b|normally closed/i.test(copy(lamp)))!;
  expect(noButton && ncButton && noLamp && ncLamp).toBeTruthy();
  const runtimeWorkers: string[] = []; page.on('worker', w => runtimeWorkers.push(w.url()));
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const noLit = page.locator(`[data-observable="${noLamp.id}/lit"]`), ncLit = page.locator(`[data-observable="${ncLamp.id}/lit"]`);
  await expect(noLit).toContainText('false'); await expect(ncLit).toContainText('true');
  await page.locator(`[data-actuator="${noButton.id}"]`).focus(); await page.keyboard.down(' ');
  await expect(noLit).toContainText('true'); await expect(ncLit).toContainText('true'); await page.keyboard.up(' ');
  await expect(noLit).toContainText('false'); await expect(ncLit).toContainText('true');
  await page.locator(`[data-actuator="${ncButton.id}"]`).focus(); await page.keyboard.down('Enter');
  await expect(noLit).toContainText('false'); await expect(ncLit).toContainText('false'); await page.keyboard.up('Enter');
  await expect(noLit).toContainText('false'); await expect(ncLit).toContainText('true');
  expect(runtimeWorkers.some(p => /worker-.*\.js/.test(p))).toBe(true);
  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  expect(await graph(page)).toEqual(lesson); expect(errors).toEqual([]);
});

test('real production service worker caches and runs the relay interlock lesson after offline reload', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await page.locator('.file-feedback > summary').click();
  await expect(page.getByText('Offline ready', { exact: false })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const ownCachePaths = await page.evaluate(async () => {
    const own = (await caches.keys()).filter(key => key.startsWith('independent-circuit-static-'));
    return await Promise.all(own.map(async key => (await (await caches.open(key)).keys()).map(request => new URL(request.url).pathname)));
  });
  expect(ownCachePaths).toHaveLength(1);
  expect(ownCachePaths[0], 'The active production cache must precache the explicit relay interlock lesson path').toContain(interlockAssetPath);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Independent Circuit Editor' })).toBeVisible();
  await page.locator('.file-feedback > summary').click();
  await expect(page.getByText('Offline ready', { exact: false })).toBeVisible();
  await inspectProject(page);
  expect(await graph(page)).toMatchObject({ formatVersion: 5, sheets: [{ instances: [] }] });
  await moreFiles(page);
  const load = page.getByRole('button', { name: 'Load relay interlock lesson', exact: true });
  await expect(load).toBeEnabled();
  const response = page.waitForResponse(r => new URL(r.url()).pathname === interlockAssetPath, { timeout: 5_000 });
  const prompt = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
    const details = { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() };
    const message = 'Unsaved or unconfirmed work. Type Save, Discard, or Cancel. Only APPLIED form changes are saved.';
    if (details.type !== 'prompt' || details.message !== message || details.defaultValue !== 'Cancel') await dialog.dismiss();
    expect(details).toEqual({ type: 'prompt', message, defaultValue: 'Cancel' });
    await dialog.accept('Discard');
  });
  const [cachedLesson] = await Promise.all([response, prompt, load.click()]);
  expect(cachedLesson.ok()).toBe(true);
  expect(cachedLesson.fromServiceWorker()).toBe(true);
  await expect(page.getByRole('heading', { name: 'Objects (9 symbols)', exact: true })).toBeVisible();
  const lesson = await graph(page);
  expect(lesson).toMatchObject({ projectId: 'project_ab_interlock', title: 'Relay interlock — sequential requests (ideal DC)',
    formatVersion: 2, modelSet: { id: 'core.dc', version: 2 } });

  const worker = page.waitForEvent('worker', { timeout: 5_000 });
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  expect((await worker).url()).toMatch(/\/assets\/worker-.*\.js$/);
  await expect(page.getByRole('heading', { name: 'Simulation — Running', exact: true })).toBeVisible();
  const requestA = lesson.devices.find(d => d.id === 'device_request_a')!.name;
  async function lit(a: boolean) {
    await expect(page.locator('[data-observable="lamp_a/lit"]')).toHaveText(new RegExp(`lit: ${a}$`));
    await expect(page.locator('[data-observable="lamp_b/lit"]')).toHaveText(/lit: false$/);
  }
  await lit(false);
  await page.getByRole('button', { name: `Set ${requestA} ON`, exact: true }).click();
  await lit(true);
  await page.getByRole('button', { name: `Set ${requestA} OFF`, exact: true }).click();
  await lit(false);
  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  expect(await graph(page)).toEqual(lesson);
  expect(errors).toEqual([]);
});

test('the installed production editor opens and runs the timed changeover lesson offline', async ({ page, context }) => {
  await page.goto('/');
  await page.locator('.file-feedback > summary').click();
  await expect(page.getByText('Offline ready', { exact: false })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const active = (await navigator.serviceWorker.getRegistration('/'))?.active;
    return active?.state === 'activated' && active === navigator.serviceWorker.controller;
  })).toBe(true);
  const cached = await page.evaluate(async path => {
    const own = (await caches.keys()).filter(key => key.startsWith('independent-circuit-static-'));
    return own.length === 1 && !!(await (await caches.open(own[0]!)).match(path));
  }, timedAssetPath);
  expect(cached, 'active installation precaches the timed lesson before it has ever been opened').toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Independent Circuit Editor', exact: true })).toBeVisible();
  await inspectProject(page);
  await moreFiles(page);
  const load = page.getByRole('button', { name: 'Load timed changeover lesson', exact: true });
  await expect(load).toBeEnabled();
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === timedAssetPath, { timeout: 5_000 }),
    page.waitForEvent('dialog', { timeout: 5_000 }).then(dialog => dialog.accept('Discard')),
    load.click(),
  ]);
  expect(response.ok()).toBe(true);
  expect(response.fromServiceWorker()).toBe(true);
  // Inspect bytes through the offline page's Fetch API. Chromium can deliver the
  // body to the app while its out-of-page response inspector reports zero bytes.
  const offlineBytes = await page.evaluate(async path => {
    const cachedResponse = await fetch(path);
    if (!cachedResponse.ok) throw new Error(`Offline lesson read returned ${cachedResponse.status}`);
    return [...new Uint8Array(await cachedResponse.arrayBuffer())];
  }, timedAssetPath);
  const shipped = await readFile(join('dist/ui', timedAssetPath.slice(1)));
  expect(Buffer.from(offlineBytes).equals(shipped), 'offline fetch returned the exact shipped lesson').toBe(true);
  await expect(page.getByRole('heading', { name: 'Objects (7 symbols)', exact: true })).toBeVisible();
  const lesson = await graph(page);
  expect(lesson).toMatchObject({ title: 'Timed changeover', projectId: 'project_timed_changeover', formatVersion: 5,
    modelSet: { id: 'core.dc', version: 5 } });
  const [worker] = await Promise.all([
    page.waitForEvent('worker', { timeout: 5_000 }),
    page.getByRole('button', { name: 'Run', exact: true }).click(),
  ]);
  expect(worker.url()).toMatch(/\/assets\/worker-.*\.js$/);
  for (const [id, lit] of [['lamp_nc', true], ['lamp_no', false]] as const) {
    await expect(page.locator(`[data-instance="${id}"] .runtime-glyph`)).toHaveAttribute('data-on', String(lit));
  }
  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  expect(await graph(page)).toEqual(lesson);
});

test('built editor switches to Spanish offline and reloads that preference with the exact recovery draft', async ({ page, context }) => {
  const languageKey = 'independent-circuit:language:v1', draftKey = 'independent-circuit:recovery:v1';
  const english = page.getByRole('combobox', { name: 'Editor language', exact: true });
  const spanish = page.getByRole('combobox', { name: 'Idioma del editor', exact: true });
  await page.goto('/');
  await expect(english).toHaveValue('en');
  await expect.poll(() => page.evaluate(async () => {
    const active = (await navigator.serviceWorker.getRegistration('/'))?.active;
    return active?.state === 'activated' && active === navigator.serviceWorker.controller;
  })).toBe(true);
  await context.setOffline(true);
  try {
    await english.selectOption('es');
    await expect(spanish).toHaveValue('es');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    expect(await page.evaluate(key => localStorage.getItem(key), languageKey)).toBe('es');
    await page.locator('.file-feedback > summary').click();
    await expect(page.getByText('Listo sin conexión', { exact: false })).toBeVisible();
    await page.locator('.file-feedback > summary').click();
    await page.getByRole('button', { name: 'Lámpara', exact: true }).click();
    const openInspector = async () => {
      await page.getByText('Área de trabajo avanzada', { exact: true }).click();
      await page.getByText('Historial y datos del proyecto', { exact: true }).click();
      await page.getByRole('button', { name: 'Inspeccionar JSON del proyecto', exact: true }).click();
    };
    await openInspector();
    await page.getByRole('button', { name: 'Colocar en coordenadas', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Objetos (1 símbolo)', exact: true })).toBeVisible();
    const project = await graph(page);
    const recoveryBytes = () => page.evaluate(key => localStorage.getItem(key), draftKey);
    await expect.poll(async () => JSON.parse((await recoveryBytes()) ?? 'null')).toEqual(project);
    const stored = await recoveryBytes();

    const answerUnload = (dialog: import('@playwright/test').Dialog) => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss();
    page.on('dialog', answerUnload);
    try {
      const reload = await page.reload();
      expect(reload?.fromServiceWorker()).toBe(true);
    } finally { page.off('dialog', answerUnload); }
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    const modal = page.getByRole('dialog', { name: 'Recupera tu diseño sin guardar', exact: true });
    await expect(modal).toBeVisible();
    await expect(page.locator('.editor-language select')).toBeDisabled();
    expect(await recoveryBytes()).toBe(stored);
    await modal.getByRole('button', { name: 'Restaurar recuperación', exact: true }).click();
    await expect(modal).toBeHidden();
    await expect(spanish).toHaveValue('es');
    await expect(page.getByRole('button', { name: 'Deshacer (0)', exact: true })).toBeDisabled();
    await openInspector();
    expect(await graph(page)).toEqual(project);
    expect(await recoveryBytes()).toBe(stored);
  } finally { await context.setOffline(false); }
});

test('actual standalone SVG download parses hostile labels as inert text; design print hides authoring and overlays', async ({ page }) => {
  await page.goto('/'); await page.getByRole('button', { name: 'Text tool', exact: true }).click(); await page.getByLabel('Annotation text', { exact: true }).fill('<script onload="evil()">& text'); await advanced(page); await page.getByRole('button', { name: 'Place at coordinates', exact: true }).click();
  const event = page.waitForEvent('download'); await moreFiles(page); await page.getByRole('button', { name: 'Export design SVG', exact: true }).click(); const downloaded = await event; const text = await readFile((await downloaded.path())!, 'utf8');
  const inspected = await page.evaluate(text => { const doc = new DOMParser().parseFromString(text, 'image/svg+xml'); return { errors: doc.querySelectorAll('parsererror').length, text: doc.documentElement.textContent, dangerous: doc.querySelectorAll('script,foreignObject,image,[href],[onload]').length, family: doc.querySelector('g')?.getAttribute('font-family') }; }, text);
  expect(inspected.errors).toBe(0); expect(inspected.dangerous).toBe(0); expect(inspected.text).toContain('<script onload="evil()">& text'); expect(inspected.family).toBe('sans-serif'); expect(text).not.toMatch(/selected|data-port|onpointer|foreignObject/);
  await moreFiles(page); await page.getByRole('button', { name: 'Design print preview', exact: true }).click(); await expect(page.locator('.print-design')).toBeVisible();
  await page.emulateMedia({ media: 'print' }); await expect(page.locator('.authoring')).toBeHidden(); await expect(page.locator('.file-panel>fieldset')).toBeHidden(); await expect(page.locator('.print-design')).toBeVisible();
  await expect(page.locator('.print-design')).toContainText('page clipped'); expect(await page.locator('.print-design .selected').count()).toBe(0);
});

test('valid uploaded Unicode/control text and prototype-like IDs export portable XML with exact finite geometry and unchanged saved data', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' || m.text().includes('<title>')) errors.push(m.text()); });
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
  const input = JSON.parse(await readFile('examples/p0/selfhold.circuit.json', 'utf8'));
  const text = 'A\u0001\u000b\ufffe\uffff <>&"\t\n\r é漢😀';
  const safe = 'A���� <>&"\t\n\n é漢😀'; // XML parsers normalize literal CR to LF.
  input.title = text;
  // Device names are schema-restricted identifiers; free user text lives in the fields below.
  const ids = ['constructor', 'toString', 'valueOf', 'hasOwnProperty'];
  const sheet = input.sheets[0];
  for (const [n, id] of ids.entries()) {
    const instance = sheet.instances[n], old = instance.id;
    instance.id = id;
    instance.label = text;
    instance.markings.showDeviceName = true;
    instance.markings.showLabel = true;
    instance.markings.showTerminals = true;
    for (const w of sheet.wires) for (const e of [w.from, w.to]) if (e.kind === 'port' && e.instanceId === old) e.instanceId = id;
    for (const port of oracle.getDefinition(instance.definition.id)!.ports) instance.markings.terminalLabels[port.id] = text;
  }
  sheet.annotations.push({ id: 'xml_controls', position: { x: 20, y: 20 }, text });
  // These arrays are unordered design collections; use the codec's canonical ID order for comparison.
  sheet.instances.sort((a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const decoded = oracle.decodeProject(JSON.stringify(input));
  if (!decoded.ok) throw Error(JSON.stringify(decoded.diagnostics));
  expect(decoded.ok).toBe(true);
  const p = decoded.value;
  await page.goto('/');
  page.once('dialog', d => d.accept('Discard'));
  await page.getByLabel('Open circuit file', { exact: true }).setInputFiles({ name: 'unicode.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)) });
  await expect(page.getByRole('heading', { name: 'Objects (7 symbols)' })).toBeVisible();
  await inspectProject(page);
  expect(JSON.parse((await page.getByTestId('project-json').textContent())!)).toEqual(p);
  // Actual canvas body and port coordinates must match stored transforms for all legal IDs.
  for (const instance of p.sheets[0]!.instances.filter(i => ids.includes(i.id))) {
    const { x, y } = instance.transform.position;
    await expect(page.locator(`.drawing g[transform="translate(${x} ${y}) rotate(${instance.transform.rotation}) scale(${instance.transform.mirrorX ? -1 : 1} 1)"]`)).toHaveCount(1);
    for (const port of oracle.getDefinition(instance.definition.id)!.ports) {
      const a = oracle.portPosition(instance, port.id)!;
      await expect(page.locator(`[data-port="${instance.id}/${port.id}"]`)).toHaveAttribute('cx', String(a.x));
      await expect(page.locator(`[data-port="${instance.id}/${port.id}"]`)).toHaveAttribute('cy', String(a.y));
    }
  }
  const event = page.waitForEvent('download');
  await moreFiles(page); await page.getByRole('button', { name: 'Export design SVG', exact: true }).click();
  const svg = await readFile((await (await event).path())!, 'utf8');
  expect(svg).not.toMatch(/NaN|undefined|Infinity/);
  const parsed = await page.evaluate(svg => {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    return { errors: doc.querySelectorAll('parsererror').length, title: doc.querySelector('title')?.textContent, texts: [...doc.querySelectorAll('text')].map(t => t.textContent), transforms: [...doc.querySelectorAll('g[transform]')].map(g => g.getAttribute('transform')), circles: [...doc.querySelectorAll('circle[cx]')].map(c => [c.getAttribute('cx'), c.getAttribute('cy')]), dangerous: [...doc.querySelectorAll('*')].flatMap(e => [...e.attributes].filter(a => /^on/i.test(a.name) || /href/i.test(a.name))).length + doc.querySelectorAll('script,foreignObject,image').length };
  }, svg);
  expect(parsed.errors).toBe(0); expect(parsed.dangerous).toBe(0);
  expect(parsed.title).toBe(`${safe} — design only, page clipped, not physical scale`);
  expect(parsed.texts.filter(t => t === safe).length).toBeGreaterThanOrEqual(13);
  for (const i of p.sheets[0]!.instances) {
    expect(parsed.transforms).toContain(`translate(${i.transform.position.x} ${i.transform.position.y}) rotate(${i.transform.rotation}) scale(${i.transform.mirrorX ? -1 : 1} 1)`);
    for (const port of oracle.getDefinition(i.definition.id)!.ports) { const a = oracle.portPosition(i, port.id)!; expect(parsed.circles).toContainEqual([String(a.x), String(a.y)]); }
  }
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download copy', exact: true }).click();
  const bytes = await readFile((await (await download).path())!);
  const saved = oracle.decodeProject(new Uint8Array(bytes));
  expect(saved.ok).toBe(true); if (saved.ok) expect(saved.value).toEqual(p);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('independent-circuit:recovery:v1'))).not.toBeNull();
  const recovered = await page.evaluate(() => localStorage.getItem('independent-circuit:recovery:v1'));
  expect(JSON.parse(recovered!)).toEqual(p);
  expect(errors).toEqual([]);
});
