import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { blankV2 } from '../fixtures/catalog-selector-lessons';
import { timedNcProfile } from '../fixtures/catalog-timed-nc-v5';
import { browseParts, connect, graph, inspectProject, open, partBrowser, place, reveal, revealObjects, runtimeMenu } from './helpers/authoring';

const v1 = { formatVersion: 1, modelSet: { id: 'core.dc', version: 1 } };
const v2 = { formatVersion: 2, modelSet: { id: 'core.dc', version: 2 } };
const switchName = /maintained.*switch|switch.*SPST/i;
const palette = (page: Page) => page.getByRole('complementary', { name: 'Palette and objects' });
const switchTile = (page: Page) => palette(page).getByRole('button', { name: switchName });
const profileLabel = (page: Page, version: 1 | 2 | 5) => page.locator('header.project-bar .project-identity')
  .getByText(new RegExp(`\\b(?:v\\s*|version\\s+|core\\.dc:\\s*)${version}\\b`, 'i'));
const newDesign = (page: Page) => page.getByRole('button', { name: 'New', exact: true });
const upload = (page: Page, bytes: Buffer) => page.getByLabel('Open circuit file', { exact: true })
  .setInputFiles({ name: 'lesson.circuit.json', mimeType: 'application/json', buffer: bytes });

async function chooseReplacement(page: Page, choice: 'Cancel' | 'Discard' | 'Save', action: () => Promise<void>) {
  const handled = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
    const type = dialog.type(), message = dialog.message();
    await dialog.accept(choice);
    expect(type).toBe('prompt');
    expect(message).toContain('Unsaved or unconfirmed work');
  });
  await Promise.all([handled, action()]);
  await expect(newDesign(page)).toBeEnabled();
}

async function openV2(page: Page) {
  await open(page);
  await chooseReplacement(page, 'Discard', () => upload(page, Buffer.from(JSON.stringify(blankV2))));
  expect(await graph(page)).toEqual(blankV2);
  await expect(profileLabel(page, 2)).toBeVisible();
}

test('a blank browser design identifies the expanded v5 catalog and still offers the maintained switch', async ({ page }) => {
  await open(page);
  const blank = await graph(page);
  expect(blank, 'New browser documents use core.dc v5').toMatchObject(timedNcProfile);
  expect(blank.sheets[0]).toMatchObject({ instances: [], wires: [], junctions: [], annotations: [] });
  await expect(profileLabel(page, 5)).toBeVisible();
  await browseParts(page, 'Switches & buttons');
  await expect(switchTile(page)).toBeEnabled();
  const part = await place(page, (await switchTile(page).innerText()).trim(), 300, 100);
  expect(part.definition.id).toBe('core.switch.spst');
  expect(await graph(page)).toMatchObject(timedNcProfile);
});

test('uploaded v1 self-hold keeps its profile and edit history on Cancel; guarded New starts blank v5', async ({ page }) => {
  const sample = await readFile('examples/p0/selfhold.circuit.json');
  await open(page);
  await chooseReplacement(page, 'Discard', () => upload(page, sample));
  const opened = await graph(page);
  expect(opened).toEqual(JSON.parse(sample.toString()));
  expect(opened).toMatchObject(v1);
  await expect(partBrowser(page).getByRole('heading', { level: 4 })).toHaveText(['Power & lamps', 'Switches & buttons', 'Relays']);
  await browseParts(page, 'Switches & buttons');
  await expect(switchTile(page)).toHaveCount(0); // A disabled tile would still be found by role.
  const search = page.getByLabel('Find a part', { exact: true });
  await search.fill('switch');
  await expect(switchTile(page)).toHaveCount(0);
  const guidance = palette(page).getByText(/\b(?:new|separate|another)\b/i)
    .filter({ hasText: /\b(?:v\s*5|version\s+5|core\.dc:\s*5|expanded)\b/i })
    .filter({ hasText: /\b(?:design|document|project)\b/i });
  await expect.soft(guidance, 'v1 search explains that the switch requires a separate new expanded design')
    .toBeVisible({ timeout: 1_000 });
  await search.fill('');

  await place(page, 'Lamp', 800, 400);
  const draft = await graph(page);
  expect(draft).toMatchObject(v1);
  const history = page.getByRole('navigation', { name: 'History', exact: true });
  const undo = history.getByRole('button', { name: 'Undo (1)', exact: true });
  const redo = history.getByRole('button', { name: 'Redo (1)', exact: true });
  await expect(undo).toBeEnabled();
  await chooseReplacement(page, 'Cancel', () => newDesign(page).click());
  await expect(page.getByTestId('file-status')).toContainText('Switch canceled');
  expect(await graph(page)).toEqual(draft);
  await browseParts(page, 'Switches & buttons');
  await expect(switchTile(page)).toHaveCount(0);
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(redo).toBeEnabled();
  expect(await graph(page)).toEqual({ ...opened, revision: draft.revision + 1 });
  await redo.click();
  await expect(undo).toBeEnabled();
  expect(await graph(page)).toEqual({ ...draft, revision: draft.revision + 2 });
  await expect.soft(profileLabel(page, 1), 'The active v1 document retains a visible profile label')
    .toBeVisible({ timeout: 1_000 });

  await chooseReplacement(page, 'Discard', () => newDesign(page).click());
  const fresh = await graph(page);
  expect(fresh, 'Discard authorizes a separate new v5 document, not conversion').toMatchObject(timedNcProfile);
  expect(fresh.projectId).not.toBe(draft.projectId);
  expect(fresh.devices).toEqual([]);
  expect(fresh.sheets[0]).toMatchObject({ instances: [], wires: [], junctions: [], annotations: [] });
  await expect(profileLabel(page, 5)).toBeVisible();
  await expect(switchTile(page)).toBeEnabled();
  await expect(history.getByRole('button', { name: 'Undo (0)' })).toBeDisabled();
});

test('native Save-to-New preserves the exact edited canonical v1 design before opening blank v5', async ({ page }) => {
  await page.addInitScript(() => {
    let staged = '';
    Object.defineProperty(window, 'showSaveFilePicker', { value: async () => ({ name: 'legacy.circuit.json', createWritable: async () => ({
      write: async (text: string) => { staged = text; },
      close: async () => { (window as Window & { savedLegacy?: string }).savedLegacy = staged; },
    }) }) });
  });
  const sample = await readFile('examples/p0/selfhold.circuit.json');
  await open(page);
  await chooseReplacement(page, 'Discard', () => upload(page, sample));
  const original = await graph(page);
  await revealObjects(page);
  await palette(page).getByRole('button', { name: 'K1 · Relay coil', exact: true }).click();
  await reveal(page, 'Device settings and linked symbols');
  await page.getByLabel('Device name', { exact: true }).fill('LegacyRelay');
  await page.getByRole('button', { name: 'Rename device', exact: true }).click();
  await expect.poll(async () => (await graph(page)).revision).toBe(original.revision + 1);
  const draft = await graph(page);
  expect(draft).toEqual({ ...original, revision: 2,
    devices: original.devices.map(device => device.id === 'device_relay' ? { ...device, name: 'LegacyRelay' } : device) });
  await chooseReplacement(page, 'Save', () => newDesign(page).click());
  const saved = await page.evaluate(() => (window as Window & { savedLegacy?: string }).savedLegacy);
  expect(saved).toBeDefined();
  const bytes = Buffer.from(saved!, 'utf8');
  expect(JSON.parse(bytes.toString())).toEqual(draft);
  // Independently captured from the protected v1 CLI applying the same single rename to the own v1 example.
  expect(bytes.length).toBe(5540);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe('de71099e47ed1e33f7fbdb6a4d10020189ad246ff3729470b8c0cbc6cda44719');
  await expect(profileLabel(page, 5)).toBeVisible();
  const fresh = await graph(page);
  expect(fresh).toMatchObject({ ...timedNcProfile, revision: 0, devices: [] });
  expect(fresh.projectId).not.toBe(original.projectId);
  expect(fresh.sheets[0]!.instances).toEqual([]);
});

test('restoring a pre-existing canonical v1 record keeps its exact document and recovery bytes', async ({ page }) => {
  const project = JSON.parse(await readFile('examples/p0/selfhold.circuit.json', 'utf8'));
  const recovery = { key: 'independent-circuit:recovery:v1', bytes: JSON.stringify(project) };
  // Seed only the app record in Playwright's fresh, disposable context.
  await page.addInitScript(({ key, bytes }) => localStorage.setItem(key, bytes), recovery);
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: 'Recover your unsaved design' });
  await expect(dialog).toBeVisible();
  const storage = () => page.evaluate(() => Object.entries(localStorage));
  expect(await storage()).toEqual([[recovery.key, recovery.bytes]]);
  await dialog.getByRole('button', { name: 'Restore recovery', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await inspectProject(page);
  const restored = await graph(page);
  expect(restored).toEqual(project);
  expect(restored).toMatchObject(v1);
  await browseParts(page, 'Switches & buttons');
  await expect(switchTile(page)).toHaveCount(0);
  expect(await storage()).toEqual([[recovery.key, recovery.bytes]]);
});

test('a switched lamp stays on after release and focus loss, steps off, and matches CLI verification without saving live state', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
  await openV2(page);
  const source = await place(page, 'DC source', 100, 100);
  await browseParts(page, 'Switches & buttons');
  await expect(switchTile(page), 'Expanded Build palette offers exactly one maintained SPST').toHaveCount(1);
  const part = await place(page, (await switchTile(page).innerText()).trim(), 300, 100);
  const lamp = await place(page, 'Lamp', 500, 100);
  await reveal(page, 'Explicit wiring');
  const terminals = await page.getByRole('combobox', { name: 'Wire from', exact: true })
    .evaluate(control => Array.from((control as HTMLSelectElement).options, option => option.value));
  const switchEnds = terminals.filter(value => value.startsWith(`${part.id}/`));
  expect(switchEnds).toHaveLength(2);
  await connect(page, `${source.id}/plus`, switchEnds[0]!);
  await connect(page, switchEnds[1]!, `${lamp.id}/p1`);
  await connect(page, `${lamp.id}/p2`, `${source.id}/minus`);
  const design = await graph(page);
  expect(design).toMatchObject(v2);

  const run = page.getByRole('button', { name: 'Run', exact: true });
  const worker = page.waitForEvent('worker', { timeout: 5_000 });
  await run.click();
  await worker;
  const simulation = page.getByRole('region', { name: 'Simulation', exact: true });
  const mode = (name: string) => simulation.getByRole('heading', { name: `Simulation — ${name}`, exact: true });
  const maintainedName = { name: /maintained/i };
  const maintained = simulation.getByRole('group', maintainedName).or(simulation.getByRole('region', maintainedName));
  const setOn = maintained.getByRole('button', { name: /\bon\b/i });
  const setOff = maintained.getByRole('button', { name: /\boff\b/i });
  const closed = simulation.locator(`[data-observable="${part.id}/closed"]`);
  const lit = simulation.locator(`[data-observable="${lamp.id}/lit"]`);
  await expect(mode('Running')).toBeVisible();
  await reveal(page, 'Live values and electrical details');
  async function committed(value: boolean) {
    // Runtime details expose the worker's acknowledged observables, not the controls' intent.
    await expect(closed).toContainText(`closed: ${value}`);
    await expect(lit).toContainText(`lit: ${value}`);
  }
  await committed(false);
  await setOn.press('Enter'); // Includes key-up.
  await committed(true);
  // Headless tabs do not reliably alter OS focus; use the app's existing browser lifecycle boundary.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(mode('Paused')).toBeVisible();
  const step = page.getByRole('button', { name: 'Step +1 ms', exact: true });
  const clock = page.getByTestId('runtime-clock');
  const time = Number((await clock.textContent())!.match(/\d+/)![0]);
  await step.click();
  await expect(clock).toHaveText(`Virtual time: ${time + 1} ms`);
  await committed(true);

  const downloading = page.waitForEvent('download', { timeout: 5_000 });
  await page.getByRole('button', { name: 'Download copy', exact: true }).click();
  const file = (await (await downloading).path())!;
  const bytes = await readFile(file);
  expect(JSON.parse(bytes.toString())).toEqual(design);
  await setOff.click();
  const pending = page.getByTestId('pending-intents');
  await expect(pending).toContainText('Pending intent (1)');
  await committed(true);
  await step.click();
  await expect(pending).toContainText('Pending intent (0)');
  await committed(false);
  expect(await graph(page)).toEqual(design);

  const observations = ([[0, false], [10, true], [20, true], [30, false], [40, false]] as const).flatMap(([atMs, value]) => [
    { atMs, target: { kind: 'instance', id: part.id }, observable: 'closed', expected: { quality: 'known', value } },
    { atMs, target: { kind: 'instance', id: lamp.id }, observable: 'lit', expected: { quality: 'known', value } },
  ]);
  const scenario = {
    format: 'circuit-scenario', formatVersion: 2,
    target: { projectId: design.projectId, revision: design.revision, modelSet: design.modelSet },
    untilMs: 40, limits: { maxEvents: 1000, maxDeltaCycles: 128, maxTraceEntries: 1000 },
    inputs: [
      { atMs: 10, sequence: 1, actions: [{ instanceId: part.id, action: 'setOn', payload: {} }] },
      { atMs: 20, sequence: 2, actions: [{ instanceId: part.id, action: 'setOn', payload: {} }] },
      { atMs: 30, sequence: 3, actions: [{ instanceId: part.id, action: 'setOff', payload: {} }] },
      { atMs: 40, sequence: 4, actions: [{ instanceId: part.id, action: 'setOff', payload: {} }] },
    ],
    probes: [], expect: { outcome: { stage: 'run', status: 'completed' }, observations },
  };
  const verified = spawnSync(process.execPath, [resolve('dist/cli/index.js'), 'verify', file, '--scenario', '-'], {
    encoding: 'utf8', input: JSON.stringify(scenario), timeout: 5_000, killSignal: 'SIGKILL',
  });
  expect(verified.error).toBeUndefined();
  expect(verified.status, verified.stdout + verified.stderr).toBe(0);
  expect(verified.stdout.trim().split('\n')).toHaveLength(1);
  expect(JSON.parse(verified.stdout)).toMatchObject({
    apiVersion: 2, command: 'verify', ok: true, exitCode: 0,
    result: { verificationOutcome: 'passed', observed: { runOutcome: 'completed', trace: { complete: true } } },
  });
  expect(await readFile(file)).toEqual(bytes);

  await setOn.click();
  await expect(pending).toContainText('Pending intent (1)');
  await step.click();
  await committed(true);
  const stop = page.getByRole('button', { name: 'Stop simulation', exact: true });
  const trace = page.getByTestId('runtime-trace');
  await setOff.click();
  await expect(pending).toContainText('Pending intent (1)');
  await committed(true);
  const beforeStop = await trace.textContent();
  await stop.click();
  await expect(mode('Editing')).toBeVisible();
  await expect(closed).toContainText('unknown (STOPPED)');
  await expect(lit).toContainText('unknown (STOPPED)');
  await expect(trace).toHaveText(/^\[.+\]$/);

  expect(await trace.textContent()).toBe(beforeStop);
  await expect(pending).toContainText('Pending intent (0)');

  // A same-document restart must clear the maintained position without Reset or reopen.
  await run.click();
  await expect(mode('Running')).toBeVisible();
  await reveal(page, 'Live values and electrical details');
  await committed(false);
  await expect(pending).toContainText('Pending intent (0)');
  expect(await graph(page)).toEqual(design);
  await stop.click();
  await expect(mode('Editing')).toBeVisible();
  await expect(trace).toHaveText(/^\[.+\]$/);
  await runtimeMenu(page);
  await page.getByRole('button', { name: 'Reset runtime', exact: true }).click();
  await expect(trace).toHaveCount(0);
  await expect(clock).toHaveText('Virtual time: 0 ms');
  await chooseReplacement(page, 'Discard', () => upload(page, bytes));
  expect(await graph(page)).toEqual(design);
  await run.click();
  await expect(mode('Running')).toBeVisible();
  await reveal(page, 'Live values and electrical details');
  await committed(false);
  expect(await graph(page)).toEqual(design);
});

const narrowWidth = 390;
async function inNarrowViewport(control: Locator, label: string) {
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeInViewport();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(narrowWidth);
  test.info().annotations.push({ type: '390 CSS px geometry', description: `${label}: ${JSON.stringify(box)}` });
}

test('390 CSS px: v1 switch search names the guarded New path without offering conversion', async ({ page }) => {
  await page.setViewportSize({ width: narrowWidth, height: 844 });
  await open(page);
  const sample = await readFile('examples/p0/selfhold.circuit.json');
  await chooseReplacement(page, 'Discard', () => upload(page, sample));
  await expect(profileLabel(page, 1)).toBeVisible();
  await page.getByLabel('Find a part').fill('switch');
  await expect(switchTile(page)).toHaveCount(0);
  const guidance = palette(page).getByText(/expanded v5 design/i);
  await inNarrowViewport(guidance, 'v1 search guidance');
  await expect.soft(guidance).toContainText(/choose New.*replaces.*this tab/i, { timeout: 1_000 });
  await expect.soft(guidance).toContainText(/save or verify a downloaded copy/i, { timeout: 1_000 });
  await expect.soft(guidance).toContainText(/download.*not.*confirm/i, { timeout: 1_000 });
  await expect.soft(guidance).toContainText(/save, discard, or cancel/i, { timeout: 1_000 });
  await inNarrowViewport(newDesign(page), 'New');
  await chooseReplacement(page, 'Discard', () => newDesign(page).click());
  await expect(profileLabel(page, 5)).toBeVisible();
  await expect(switchTile(page)).toBeEnabled();
});

test('390 CSS px: per-switch paused intent is visible before acknowledgement without opening technical details', async ({ page }) => {
  await page.setViewportSize({ width: narrowWidth, height: 844 });
  await openV2(page);
  await place(page, 'DC source', 100, 100);
  await browseParts(page, 'Switches & buttons');
  const name = (await switchTile(page).innerText()).trim();
  await place(page, name, 300, 100);
  await place(page, name, 500, 100);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Maintained switch controls', exact: true });
  const setOn = panel.getByRole('button', { name: 'Set S1 ON', exact: true });
  const setOff = panel.getByRole('button', { name: 'Set S1 OFF', exact: true });
  const first = setOff.locator('..');
  const second = panel.getByRole('button', { name: 'Set S2 OFF', exact: true }).locator('..');
  await inNarrowViewport(setOn, 'Set S1 ON');
  await setOn.click();
  await expect(first).toContainText('Committed: ON (closed)');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Simulation — Paused', exact: true })).toBeVisible();
  await inNarrowViewport(setOff, 'Set S1 OFF');
  await setOff.click();
  const pending = first.getByText(/^Pending:/);
  await expect(pending).toHaveText('Pending: OFF · Step or Resume to apply', { timeout: 1_000 });
  await inNarrowViewport(pending, 'S1 pending OFF');
  await expect(first).toContainText('Committed: ON (closed)');
  await expect(second).toContainText('Committed: OFF (open)');
  await expect(second.getByText(/^Pending:/)).toHaveCount(0);
  await expect(page.getByTestId('pending-intents')).toBeHidden();

  await setOn.click();
  await expect(pending).toHaveText('Pending: 2 commands (last: ON) · Step or Resume to apply');
  await setOff.click();
  await expect(pending).toHaveText('Pending: 3 commands (last: OFF) · Step or Resume to apply');
  await inNarrowViewport(pending, 'S1 pending 3 commands');
  await expect(first).toContainText('Committed: ON (closed)');
  await page.getByRole('button', { name: 'Step +1 ms', exact: true }).click();
  await expect(first).toContainText('Committed: OFF (open)');
  await expect(pending).toHaveCount(0);
  await expect(page.getByTestId('pending-intents')).toBeHidden();
});
