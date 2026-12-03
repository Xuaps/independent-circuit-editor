import { expect, test, type Dialog, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { inspectProject, place, revealObjects } from './helpers/authoring';
import { editorUpdateBuilds, expectBuildCache, openEditorBuild, scratchSourceRevision, withEditorUpdateServer } from './helpers/editor-update-builds';
import { expectSourceRevision, expectSourceRevisionFits } from './helpers/source-revision';

const editorReady = (page: Page) => page.getByText('Editor update ready', { exact: true });
const statusDetails = (page: Page) => page.locator('.file-feedback');
const recoveryKey = 'independent-circuit:recovery:v1';
const recovery = (page: Page) => page.evaluate(key => localStorage.getItem(key), recoveryKey);
const projectBytes = (page: Page) => page.getByTestId('project-json').textContent();
const lampSelection = (page: Page) => page.getByRole('checkbox', { name: /^Select .* · Lamp$/ });

async function expectControlled(page: Page, origin: string) {
  await expect.poll(() => page.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration('/');
    const controller = navigator.serviceWorker.controller;
    return r && controller === r.active && controller?.state === 'activated'
      ? { scope: r.scope, url: controller.scriptURL } : null;
  })).toEqual({ scope: `${origin}/`, url: `${origin}/service-worker.js` });
}

type LifecycleProbe = {
  controller: ServiceWorker | null;
  controllerChanges: number;
  candidates: ServiceWorker[];
};

type UpdateCall = {
  receiver: ServiceWorkerRegistration;
  controlsPage: boolean;
  result: 'pending' | 'resolved' | 'rejected';
};

declare global {
  interface Window {
    editorUpdateLifecycle: LifecycleProbe;
    editorUpdateCalls: UpdateCall[];
  }
}

async function watchRegistration(page: Page) {
  await page.evaluate(async () => {
    const r = (await navigator.serviceWorker.getRegistration('/'))!;
    const probe = window.editorUpdateLifecycle = {
      controller: navigator.serviceWorker.controller, controllerChanges: 0, candidates: [],
    } as LifecycleProbe;
    navigator.serviceWorker.addEventListener('controllerchange', () => { probe.controllerChanges++; });
    const observe = () => {
      if (r.installing && !probe.candidates.includes(r.installing)) probe.candidates.push(r.installing);
    };
    r.addEventListener('updatefound', observe);
    observe();
  });
}

const registrationState = (page: Page) => page.evaluate(async () => {
  const r = (await navigator.serviceWorker.getRegistration('/'))!;
  const probe = window.editorUpdateLifecycle;
  return {
    sameActive: !!r.active && r.active === probe.controller && navigator.serviceWorker.controller === probe.controller,
    active: r.active?.state ?? null,
    changes: probe.controllerChanges,
    installing: r.installing?.state ?? null,
    waiting: r.waiting?.state ?? null,
    installedReplacement: !!r.waiting && r.waiting !== r.active && r.waiting !== probe.controller && probe.candidates.includes(r.waiting),
    candidates: probe.candidates.map(worker => worker.state),
  };
});
const activeA = { sameActive: true, active: 'activated', changes: 0 };
const noCandidate = { ...activeA, installing: null, waiting: null, installedReplacement: false, candidates: [] };
const waitingB = { ...activeA, installing: null, waiting: 'installed', installedReplacement: true, candidates: ['installed'] };

const nativeCheck = (page: Page) => page.evaluate(async () => {
  const r = (await navigator.serviceWorker.getRegistration('/'))!;
  try { await r.update(); return 'resolved'; } catch { return 'rejected'; }
});

async function makeDraft(page: Page) {
  await inspectProject(page);
  await place(page, 'Lamp', 200, 200);
  await revealObjects(page);
  await lampSelection(page).check();
  await expect(page.getByTestId('design-status')).toContainText('Unsaved changes');
  const bytes = (await projectBytes(page))!;
  await expect.poll(() => recovery(page)).toBe(bytes);
  await expectDraft(page, bytes);
  return bytes;
}

async function expectDraft(page: Page, bytes: string) {
  expect(await projectBytes(page)).toBe(bytes);
  expect(await recovery(page)).toBe(bytes);
  await expect(page.getByTestId('design-status')).toContainText('Unsaved changes');
  await expect(page.getByRole('button', { name: 'Undo (1)', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Redo (0)', exact: true })).toBeDisabled();
  await expect(lampSelection(page)).toBeChecked();
}

async function closeEditor(page: Page) {
  const handleDialog = (dialog: Dialog) => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss();
  page.on('dialog', handleDialog);
  try {
    await Promise.all([page.waitForEvent('close', { timeout: 5_000 }), page.close({ runBeforeUnload: true })]);
  } finally { page.off('dialog', handleDialog); }
}

// Build A once; separate contexts/origins keep each lifecycle independent even on RED.
test('Files editor-update awareness follows actual production workers and preserves a verified draft', async ({ browser }, info) => {
  test.setTimeout(95_000);
  // Verify builds B once from its actual checkout. Do not use the build env or
  // manifest as the expected value. Ordinary local builds are unstamped.
  const expectedB = process.env.GITHUB_ACTIONS === 'true'
    ? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trimEnd()
    : undefined;
  if (expectedB !== undefined) {
    expect(expectedB).toMatch(/^[a-f0-9]{40}$/);
    expect(expectedB).not.toBe(scratchSourceRevision);
  }
  const builds = await editorUpdateBuilds();
  const { a, b } = builds;

  await test.step('first install: installing A has no controller and no false ready cue', async () => {
    await withEditorUpdateServer(builds, info, async ({ origin, hold }) => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const completeInstall = hold('/relay-interlock.circuit.json');
        await openEditorBuild(page, origin, a);
        await expect.poll(() => page.evaluate(async () => {
          const r = await navigator.serviceWorker.getRegistration('/');
          return { state: r?.installing?.state, active: !!r?.active, waiting: !!r?.waiting, controlled: !!navigator.serviceWorker.controller };
        })).toEqual({ state: 'installing', active: false, waiting: false, controlled: false });
        await expect(editorReady(page)).toBeHidden();
        completeInstall();
        await expectControlled(page, origin);
        await expectBuildCache(page, a);
        await expect(editorReady(page)).toBeHidden();
        console.log('editor-update first install: observed uncontrolled installing A, then active A; never ready');
      } finally { await context.close(); }
    });
  });

  await test.step('unchanged native update and real failed B install leave the A draft usable', async () => {
    await withEditorUpdateServer(builds, info, async ({ origin, publishB, sent }) => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await openEditorBuild(page, origin, a);
        await expectControlled(page, origin);
        await watchRegistration(page);
        const bytes = await makeDraft(page);
        expect(await nativeCheck(page)).toBe('resolved');
        expect(await registrationState(page)).toEqual(noCandidate);
        await expect(editorReady(page)).toBeHidden();

        publishB({ missingEntry: true });
        const update = nativeCheck(page);
        await expect.poll(() => registrationState(page)).toEqual({ ...noCandidate, candidates: ['redundant'] });
        const outcome = await update;
        expect(sent.filter(r => r.build === 'B' && r.status === 404).map(r => r.path)).toEqual([b.entryPath]);
        expect(sent).toContainEqual({ build: 'B', path: '/service-worker.js', status: 200 });
        expect(await page.evaluate(name => caches.has(name), b.cacheName)).toBe(false);
        await expectBuildCache(page, a);
        await expect(editorReady(page)).toBeHidden();
        await lampSelection(page).uncheck();
        await lampSelection(page).check();
        await expectDraft(page, bytes);
        console.log(`editor-update native negatives: unchanged resolved/no candidate; B update ${outcome}, actual B entry 404 and candidate redundant; A draft/selection/history intact`);
      } finally { await context.close(); }
    });
  });

  await test.step('installed B behind two controlled A editors: ready with status closed and normal close/reopen', async () => {
    await withEditorUpdateServer(builds, info, async ({ origin, hold, publishB, sent }) => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage(), other = await context.newPage();
        await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
        await openEditorBuild(other, origin, a);
        await expectControlled(other, origin);
        await openEditorBuild(page, origin, a);
        await expectControlled(page, origin);
        await watchRegistration(page);
        await watchRegistration(other);
        await inspectProject(other);
        const otherBytes = await projectBytes(other);
        const bytes = await makeDraft(page);
        const status = statusDetails(page), summary = status.locator('summary');
        await expect(status).not.toHaveAttribute('open', '');
        await summary.focus();
        await summary.press('Enter');
        await expect(summary).toBeFocused();
        const { link, full } = await expectSourceRevision(status, scratchSourceRevision);
        await expectSourceRevisionFits(page, status, full);
        await link.focus();
        await link.press('Tab');
        await expect(full).toBeFocused();
        await full.selectText();
        expect(await full.evaluate((field: HTMLInputElement) => [field.selectionStart, field.selectionEnd])).toEqual([0, 40]);
        await summary.press('Enter');
        await expect(status).not.toHaveAttribute('open', '');

        const downloading = page.waitForEvent('download', { timeout: 5_000 });
        const [download] = await Promise.all([downloading, page.getByRole('button', { name: 'Download copy', exact: true }).click()]);
        const copy = await readFile(await download.path());
        expect(copy.toString()).toBe(bytes);
        const copyContext = await browser.newContext();
        try {
          const verification = await copyContext.newPage();
          await openEditorBuild(verification, origin, a);
          const prompt = verification.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
            const kind = dialog.type();
            await (kind === 'prompt' ? dialog.accept('Discard') : dialog.dismiss());
            expect(kind).toBe('prompt');
          });
          await Promise.all([prompt, verification.getByLabel('Open circuit file', { exact: true }).setInputFiles({
            name: download.suggestedFilename(), mimeType: 'application/json', buffer: copy,
          })]);
          await expect(verification.getByRole('heading', { name: 'Objects (1 symbols)', exact: true })).toBeVisible();
          await inspectProject(verification);
          expect(await projectBytes(verification)).toBe(bytes);
        } finally { await copyContext.close(); }
        await expectDraft(page, bytes);

        const completeInstall = hold(b.entryPath);
        publishB();
        const update = nativeCheck(page);
        await expect.poll(() => registrationState(page)).toEqual({ ...noCandidate, installing: 'installing', candidates: ['installing'] });
        await expect(editorReady(page)).toBeHidden();
        completeInstall();
        expect(await update).toBe('resolved');
        await expect.poll(() => registrationState(page)).toEqual(waitingB);
        await expectBuildCache(page, a);
        await expectBuildCache(page, b);
        expect(sent).toContainEqual({ build: 'B', path: '/service-worker.js', status: 200 });
        expect(sent).toContainEqual({ build: 'B', path: b.entryPath, status: 200 });
        expect(await registrationState(other)).toMatchObject(activeA);
        expect(await projectBytes(other)).toBe(otherBytes);
        await expect(statusDetails(page)).not.toHaveAttribute('open', '');
        console.log('editor-update decisive RED precondition: actual same-root activated A and distinct installed registration.waiting B; both cached shell/entry hashes match; copy reopened byte-exact; status closed');

        const ready = editorReady(page);
        await expect.soft(ready, 'An actual installed waiting replacement must be visible with Files status closed').toBeVisible({ timeout: 3_000 });
        if (await ready.isVisible()) {
          const how = page.getByRole('button', { name: 'How to update safely', exact: true });
          const keep = page.getByRole('button', { name: 'Keep working', exact: true });
          await how.click();
          await expect(keep).toBeVisible();
          await expect(page.getByRole('dialog')).toHaveCount(0);
          const guidance = page.getByRole('region', { name: 'Editor update guidance' });
          await expect(guidance).toBeVisible();
          await expect(guidance).toContainText(/save your design or download and reopen the copy to verify it/i);
          await expect(guidance).toContainText(/check for work you want to keep in every open editor tab or window/i);
          await expect(guidance).toContainText(/close all tabs and windows for this editor, including this one, then reopen it online in your normal browser window/i);
          await keep.click();
          await expect(keep).toBeHidden();
          await expect(ready).toBeVisible();
          await expect(how).toBeVisible();
          await expect(statusDetails(page)).not.toHaveAttribute('open', '');
          expect(await registrationState(page)).toEqual(waitingB);
          await expectDraft(page, bytes);
        }

        const desktop = page.viewportSize()!;
        await page.setViewportSize({ width: 390, height: 844 });
        await summary.click();
        const compact = await expectSourceRevision(status, scratchSourceRevision);
        await expectSourceRevisionFits(page, status, compact.full);
        await context.setOffline(true);
        try {
          expect(await page.evaluate(() => navigator.onLine)).toBe(false);
          await expectSourceRevision(status, scratchSourceRevision);
          await expectBuildCache(page, a);
          expect(await registrationState(page)).toEqual(waitingB);
          await expectDraft(page, bytes);
        } finally { await context.setOffline(false); }
        await summary.click();
        await expect(status).not.toHaveAttribute('open', '');
        await page.setViewportSize(desktop);

        await closeEditor(other);
        expect(context.pages()).toEqual([page]);
        expect(await registrationState(page)).toEqual(waitingB);
        await lampSelection(page).uncheck();
        await lampSelection(page).check();
        await expectDraft(page, bytes);
        await closeEditor(page);
        expect(context.pages()).toHaveLength(0);

        const reopened = await context.newPage();
        await openEditorBuild(reopened, origin, b);
        await expectControlled(reopened, origin);
        await expectBuildCache(reopened, b);
        expect(await reopened.evaluate(name => caches.has(name), a.cacheName)).toBe(false);
        const restore = reopened.getByRole('dialog', { name: 'Recover your unsaved design' });
        await expect(restore).toBeVisible();
        expect(await recovery(reopened)).toBe(bytes);
        await restore.getByRole('button', { name: 'Restore recovery', exact: true }).click();
        await inspectProject(reopened);
        expect(await projectBytes(reopened)).toBe(bytes);
        await expect(reopened.getByRole('button', { name: 'Undo (0)', exact: true })).toBeDisabled();
        await expect(editorReady(reopened)).toBeHidden();
        const freshStatus = statusDetails(reopened);
        await freshStatus.locator('summary').click();
        if (expectedB !== undefined) {
          await expectSourceRevision(freshStatus, expectedB);
          console.log(`editor-update source commits: scratch A ${scratchSourceRevision} retained online/offline; untouched B ${expectedB} equals Verify checkout after fresh navigation`);
        } else {
          await expect(freshStatus.getByText('Source commit in this tab: unavailable.', { exact: true })).toBeVisible();
          await expect(freshStatus.getByRole('textbox', { name: 'Full source commit', exact: true })).toHaveCount(0);
        }
        console.log('editor-update close/reopen: one close left A usable; last close and normal online navigation executed B; explicit Restore recovered exact bytes');
      } finally { await context.close(); }
    });
  });

  await test.step('deliberate Files checks use the actual root registration once per click', async () => {
    await withEditorUpdateServer(builds, info, async ({ origin, hold, publishB }) => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        // Count calls without substituting a registration, promise, or worker; each call still runs natively.
        await page.addInitScript(() => {
          const calls = window.editorUpdateCalls = [] as UpdateCall[];
          const update = ServiceWorkerRegistration.prototype.update;
          ServiceWorkerRegistration.prototype.update = function (this: ServiceWorkerRegistration) {
            const call: UpdateCall = { receiver: this, controlsPage: !!this.active && this.active === navigator.serviceWorker.controller, result: 'pending' };
            calls.push(call);
            const result = update.call(this);
            void result.then(() => { call.result = 'resolved'; }, () => { call.result = 'rejected'; });
            return result;
          };
        });
        const calls = () => page.evaluate(async () => {
          const r = await navigator.serviceWorker.getRegistration('/');
          return window.editorUpdateCalls.map(c => ({ sameRegistration: c.receiver === r, scope: c.receiver.scope, controlsPage: c.controlsPage, result: c.result }));
        });
        const expectedCall = { sameRegistration: true, scope: `${origin}/`, controlsPage: true, result: 'resolved' };
        await openEditorBuild(page, origin, a);
        await expectControlled(page, origin);
        await watchRegistration(page);
        const bytes = await makeDraft(page);
        expect(await calls()).toEqual([]);
        const check = page.getByRole('button', { name: 'Check for editor update', exact: true });
        if (!await check.isVisible()) await statusDetails(page).locator('summary').click();
        await expect.soft(check, 'Files offers an explicit same-origin update check').toBeVisible({ timeout: 3_000 });
        if (!await check.isVisible()) return;

        await check.click();
        await expect(page.getByText('No editor update is ready to open yet', { exact: true })).toBeVisible();
        await expect(page.getByText(/up[ -]to[ -]date|latest (?:build|version)/i)).toBeHidden();
        await expect(editorReady(page)).toBeHidden();
        await expect.poll(calls).toEqual([expectedCall]);
        expect(await registrationState(page)).toEqual(noCandidate);
        await expectDraft(page, bytes);

        const completeCheck = hold('/service-worker.js');
        publishB();
        await check.click();
        await expect(page.getByText('Checking for an editor update…', { exact: true })).toBeVisible();
        await expect.poll(calls).toEqual([expectedCall, { ...expectedCall, result: 'pending' }]);
        expect(await registrationState(page)).toEqual(noCandidate);
        await expect(editorReady(page)).toBeHidden();
        await expectDraft(page, bytes);
        completeCheck();
        await expect.poll(() => registrationState(page)).toEqual(waitingB);
        await expect(editorReady(page)).toBeVisible();
        await expectBuildCache(page, b);
        await expect.poll(calls).toEqual([expectedCall, expectedCall]);
        await expectDraft(page, bytes);
      } finally { await context.close(); }
    });
  });
});
