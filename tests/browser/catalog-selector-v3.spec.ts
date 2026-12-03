import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { blankV2, controllerDefinition, observerDefinition, selectorProfile, selectorScenario, spstWitness } from '../fixtures/catalog-selector-lessons';
import { timedNcProfile } from '../fixtures/catalog-timed-nc-v5';
import { browseParts, revealObjects, bind, connect, graph, inspectProject, open, place, reveal, runtimeMenu } from './helpers/authoring';

const controllerName = 'A/B selector (controller)';
const observerName = 'Linked selector contact (2 terminals)';
const v3Label = 'Expanded v3 · includes A/B selector';
const palette = (page: Page) => page.getByRole('complementary', { name: 'Palette and objects' });
const tile = (page: Page, name: string) => palette(page).getByRole('button', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const label = (page: Page, text: string) => page.locator('header.project-bar .project-identity').getByText(text, { exact: true });
const upload = (page: Page, bytes: Buffer) => page.getByLabel('Open circuit file', { exact: true })
  .setInputFiles({ name: 'lesson.circuit.json', mimeType: 'application/json', buffer: bytes });

test.beforeEach(async ({ page }) => {
  // Pin the download branch without replacing the real Blob download or file input.
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
});

async function replace(page: Page, choice: 'Cancel' | 'Discard', trigger: () => Promise<void>) {
  const prompt = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
    expect(dialog.type()).toBe('prompt');
    expect(dialog.message()).toContain('Unsaved or unconfirmed work');
    await dialog.accept(choice);
  });
  await Promise.all([prompt, trigger()]);
  await expect(button(page, 'New')).toBeEnabled();
}

async function download(page: Page) {
  const pending = page.waitForEvent('download', { timeout: 5_000 });
  await button(page, 'Download copy').click();
  const path = (await (await pending).path())!;
  return { path, bytes: await readFile(path) };
}

async function renameDevice(page: Page, instanceId: string, deviceId: string, name: string) {
  const before = await graph(page);
  const select = button(page, 'Select / Cancel (Escape)');
  await select.click(); // Placing a part leaves its placement tool active.
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  const symbol = page.locator(`[data-instance="${instanceId}"]`);
  await symbol.click();
  await expect(symbol).toHaveClass('selected');
  await reveal(page, 'Device settings and linked symbols');
  await page.getByLabel('Device name', { exact: true }).fill(name);
  await button(page, 'Rename device').click();
  await expect.poll(async () => (await graph(page)).devices.find(d => d.id === deviceId)?.name).toBe(name);
  expect((await graph(page)).sheets).toEqual(before.sheets);
}

for (const version of [1, 2]) {
  test(`v${version} selector search is passive and guarded New opens a separate v5 without converting the draft`, async ({ page }) => {
    const bytes = version === 1 ? await readFile('examples/p0/selfhold.circuit.json') : Buffer.from(JSON.stringify(blankV2));
    await open(page);
    await replace(page, 'Discard', () => upload(page, bytes));
    expect(await graph(page)).toEqual(JSON.parse(bytes.toString()));
    await expect(label(page, version === 1 ? 'Core v1 · 7 parts' : 'Expanded v2 · includes maintained switch')).toBeVisible();
    await place(page, 'Lamp', 800, 400);
    const draft = await graph(page);
    expect(draft).toMatchObject({ formatVersion: version, modelSet: { id: 'core.dc', version } });
    const search = page.getByLabel('Find a part', { exact: true });
    for (const query of ['A/B selector', 'linked selector contact']) {
      await search.fill(query);
      await expect(tile(page, controllerName)).toHaveCount(0);
      await expect(tile(page, observerName)).toHaveCount(0);
      const guidance = palette(page).getByText(/expanded v5/i).filter({ visible: true });
      expect(await guidance.count(), `${query} gives visible current-profile guidance`).toBe(1);
      await expect(guidance).toHaveText(/choose New.*Expanded v5.*replaces.*this tab.*without converting.*save or verify a downloaded copy.*download.*not.*confirmation.*save, discard, or cancel/i);
      await expect(guidance.getByRole('button')).toHaveCount(0);
    }
    await search.fill('');
    expect(JSON.parse((await download(page)).bytes.toString())).toEqual(draft);
    await expect(page.getByTestId('file-status')).toContainText('NOT confirmed saved');
    await replace(page, 'Cancel', () => button(page, 'New').click());
    expect(await graph(page)).toEqual(draft);
    await replace(page, 'Discard', () => button(page, 'New').click());
    const fresh = await graph(page);
    expect(fresh).toMatchObject({ ...timedNcProfile, revision: 0, devices: [] });
    expect(fresh.projectId).not.toBe(draft.projectId);
    expect(fresh.sheets[0]).toMatchObject({ instances: [], wires: [], junctions: [], annotations: [] });
    await expect(page.locator('header.project-bar .project-identity')).toContainText(/\bv5\b/i);
    await browseParts(page, 'A/B selection');
    await expect(tile(page, controllerName)).toBeEnabled();
    await expect(tile(page, observerName)).toBeEnabled();
  });
}

test('pre-existing v2 recovery retains its exact document, profile and stored bytes', async ({ page }) => {
  const { design } = spstWitness();
  const recovery = { key: 'independent-circuit:recovery:v1', text: JSON.stringify(design) };
  await page.addInitScript(({ key, text }) => localStorage.setItem(key, text), recovery);
  await page.goto('/');
  await page.getByRole('dialog', { name: 'Recover your unsaved design' }).getByRole('button', { name: 'Restore recovery', exact: true }).click();
  await inspectProject(page);
  expect(await graph(page)).toEqual(design);
  await expect(label(page, 'Expanded v2 · includes maintained switch')).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), recovery.key)).toBe(recovery.text);
});

test('explicitly wired v3 A/B selector binds an unassigned contact, switches known lamps, and reopens design only', async ({ page }) => {
  await open(page);
  const blankV3 = { ...blankV2, ...selectorProfile };
  await replace(page, 'Discard', () => upload(page, Buffer.from(JSON.stringify(blankV3))));
  expect(await graph(page), 'explicitly opening v3 preserves the selector profile').toEqual(blankV3);
  await expect(label(page, v3Label)).toBeVisible();
  const source = await place(page, 'DC source', 100, 280);
  const controller = await place(page, controllerName, 320, 380);
  const lampB = await place(page, 'Lamp', 550, 380);
  const lampA = await place(page, 'Lamp', 550, 160);
  const observer = await place(page, observerName, 320, 160);
  expect(controller.definition).toEqual({ id: controllerDefinition, version: 1 });
  expect(observer.definition).toEqual({ id: observerDefinition, version: 1 });
  expect(observer.deviceId).toBeNull();
  expect(controller.deviceId).toEqual(expect.any(String));
  const { id: controllerId, deviceId } = controller;
  const lessonName = 'LessonSelector', spareName = 'SpareSelector';
  await renameDevice(page, controllerId, deviceId!, lessonName);
  const ids = { controller: controllerId, observer: observer.id, lampA: lampA.id, lampB: lampB.id };
  for (const [leg, lamp] of [[controller, lampB], [observer, lampA]] as const) {
    await connect(page, `${source.id}/plus`, `${leg.id}/p1`);
    await connect(page, `${leg.id}/p2`, `${lamp.id}/p1`);
    await connect(page, `${lamp.id}/p2`, `${source.id}/minus`);
  }
  const unassigned = await graph(page);
  expect(unassigned.sheets[0]!.wires).toHaveLength(6);
  await revealObjects(page);
  await tile(page, `Unassigned · ${observerName}`).click();
  const binding = page.getByRole('combobox', { name: 'Bound device', exact: true });
  await expect(binding).toHaveValue('');
  await expect(binding.locator('option:checked')).toHaveText('Unassigned');
  await expect(page.getByText(/(?:shares|shared|same).*position.*(?:not|does not).*wir/i)).toBeVisible();

  const simulation = page.getByRole('region', { name: 'Simulation', exact: true });
  const mode = (state: string) => simulation.getByRole('heading', { name: `Simulation — ${state}`, exact: true });
  const run = button(page, 'Run'), stop = button(page, 'Stop simulation');
  const step = button(page, 'Step +1 ms'), resume = button(page, 'Resume');
  await run.click();
  await expect(mode('Faulted')).toBeVisible();
  await expect(simulation.getByRole('alert')).toContainText('UNBOUND_INSTANCE');
  expect(await graph(page)).toEqual(unassigned);
  await stop.click();
  await expect(run).toBeVisible();
  await bind(page, deviceId!);
  const bound = await graph(page);
  expect(bound).toEqual({ ...unassigned, revision: unassigned.revision + 1, sheets: unassigned.sheets.map(sheet => ({
    ...sheet, instances: sheet.instances.map(i => i.id === observer.id ? { ...i, deviceId } : i),
  })) });

  // A separate, unwired controller tests local intent without changing the two-branch lesson's owner or wiring.
  const spare = await place(page, controllerName, 740, 380);
  expect(spare.deviceId).toEqual(expect.any(String));
  expect(spare.deviceId).not.toBe(deviceId);
  await renameDevice(page, spare.id, spare.deviceId!, spareName);
  const design = await graph(page);
  expect(design.sheets[0]!.wires).toEqual(bound.sheets[0]!.wires);
  expect(design.sheets[0]!.instances.filter(i => i.id !== spare.id)).toEqual(bound.sheets[0]!.instances);

  const actionName = (position: 'A' | 'B') => new RegExp(`\\bSelect ${position}\\b`);
  const committedText = /Committed position: [AB]\b/;
  function controls(name: string, otherName: string) {
    // Scope by the visible device name and its controls, excluding common ancestors for both devices.
    const row = simulation.locator(':is(section, div, fieldset, article, li, [role="group"]):visible')
      .filter({ hasNotText: otherName, has: page.getByText(name).filter({ visible: true }) })
      .filter({ has: page.getByText(committedText).filter({ visible: true }) })
      .filter({ has: page.getByRole('button', { name: actionName('A') }) })
      .filter({ has: page.getByRole('button', { name: actionName('B') }) }).first();
    return {
      a: row.getByRole('button', { name: actionName('A') }), b: row.getByRole('button', { name: actionName('B') }),
      position: row.getByText(committedText), pending: row.getByText(/^Pending:.*Step or Resume/i),
    };
  }
  const lesson = controls(lessonName, spareName), other = controls(spareName, lessonName);
  const observable = (id: string, field: string) => simulation.locator(`[data-observable="${id}/${field}"]`);
  const details = simulation.getByText('Live values and electrical details', { exact: true });
  const clock = simulation.getByTestId('runtime-clock');
  const trace = simulation.getByTestId('runtime-trace');
  const technicalPending = simulation.getByTestId('pending-intents');
  async function positions(lessonB: boolean, spareB: boolean) {
    for (const [controls, selectedB] of [[lesson, lessonB], [other, spareB]] as const) {
      await expect(controls.position).toBeVisible();
      await expect(controls.position).toContainText(`Committed position: ${selectedB ? 'B' : 'A'}`);
    }
  }
  async function committed(selectedB: boolean, spareB = false) {
    await positions(selectedB, spareB);
    for (const [id, field, value] of [[controllerId, 'closed', selectedB], [observer.id, 'closed', !selectedB],
      [lampA.id, 'lit', !selectedB], [lampB.id, 'lit', selectedB], [spare.id, 'closed', spareB]] as const) {
      await expect(observable(id, field)).toContainText(`${field}: ${value}`);
    }
  }
  async function lessonPending(position: 'A' | 'B') {
    await expect(lesson.pending).toBeVisible();
    await expect(lesson.pending).toContainText(new RegExp(`\\b${position}\\b`));
    await expect(other.pending).toHaveCount(0);
  }
  async function freshA() {
    await run.click();
    await expect(mode('Running')).toBeVisible();
    await reveal(page, 'Live values and electrical details');
    await committed(false);
    await expect(lesson.pending).toHaveCount(0);
    await expect(other.pending).toHaveCount(0);
  }
  const worker = page.waitForEvent('worker', { timeout: 5_000 });
  await freshA();
  expect((await worker).url()).toContain('worker');
  await expect(simulation.getByRole('button', { name: actionName('A') })).toHaveCount(2);
  await expect(simulation.getByRole('button', { name: actionName('B') })).toHaveCount(2);
  await lesson.b.press('Enter'); // Keydown and keyup are one maintained selection, not a Hold input.
  await committed(true);
  await lesson.b.click(); // Already-selected B is not a toggle.
  await committed(true);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(mode('Paused')).toBeVisible();
  await expect(lesson.pending).toHaveCount(0);
  await expect(other.pending).toHaveCount(0);
  const time = Number((await clock.textContent())!.match(/\d+/)![0]);
  await step.click(); // The release+focus fence cannot change the selected position.
  await expect(clock).toHaveText(`Virtual time: ${time + 1} ms`);
  await committed(true);

  const saved = await download(page);
  expect(JSON.parse(saved.bytes.toString())).toEqual(design);
  await details.click(); // The pending and committed positions must not require technical details.
  await lesson.a.click();
  await lessonPending('A');
  await positions(true, false);
  await expect(technicalPending).toBeHidden();
  await reveal(page, 'Live values and electrical details');
  await expect(technicalPending).toContainText(`${controllerId}: selectA`);
  await committed(true);
  await step.click();
  await committed(false);
  await expect(lesson.pending).toHaveCount(0);
  await lesson.a.click();
  await lessonPending('A');
  await step.click();
  await committed(false);

  await other.b.click();
  await expect(other.pending).toBeVisible();
  await expect(other.pending).toContainText(/\bB\b/);
  await expect(lesson.pending).toHaveCount(0);
  await committed(false);
  await step.click();
  await committed(false, true);
  await expect(other.pending).toHaveCount(0);

  await lesson.b.click();
  await lessonPending('B');
  await committed(false, true);
  await resume.click();
  await expect(mode('Running')).toBeVisible();
  await committed(true, true);
  await expect(lesson.pending).toHaveCount(0);
  await button(page, 'Pause').click();
  await expect(mode('Paused')).toBeVisible();
  await lesson.a.click();
  await lessonPending('A');
  await committed(true, true); // Pending A is distinct from committed B.
  await expect(technicalPending).toContainText(`Pending intent (1): ${controllerId}: selectA`);
  await expect(trace).toHaveText(/^\[.+\]$/);
  const beforeStop = await trace.textContent();
  await stop.click();
  await expect(mode('Editing')).toBeVisible();
  for (const [id, field] of [[controllerId, 'closed'], [observer.id, 'closed'], [spare.id, 'closed'],
    [lampA.id, 'lit'], [lampB.id, 'lit']] as const) {
    await expect(observable(id, field)).toContainText('unknown (STOPPED)');
  }
  await expect(technicalPending).toContainText('Pending intent (0)');
  await expect(trace).toHaveText(/^\[.+\]$/);
  expect(await trace.textContent(), 'Stop retains the acknowledged trace without committing queued A').toBe(beforeStop);
  expect(await graph(page)).toEqual(design);
  await freshA();
  await lesson.b.click();
  await committed(true);
  await runtimeMenu(page);
  await button(page, 'Reset runtime').click();
  await expect(run).toBeVisible();
  await expect(trace).toHaveCount(0);
  expect(await graph(page)).toEqual(design);
  await freshA();
  await stop.click();

  await renameDevice(page, controllerId, deviceId!, 'ChangedDraft');
  expect(await graph(page)).toEqual({ ...design, revision: design.revision + 1,
    devices: design.devices.map(d => d.id === deviceId ? { ...d, name: 'ChangedDraft' } : d) });
  const fileStatus = page.getByTestId('file-status');
  await expect(fileStatus).not.toContainText('Design opened — unconfirmed');
  await replace(page, 'Discard', () => upload(page, saved.bytes));
  await expect(fileStatus).toContainText('Design opened — unconfirmed. No overwrite handle associated.');
  const reopened = await graph(page);
  expect(reopened).toEqual(design);
  expect(reopened).toMatchObject(selectorProfile);
  await expect(label(page, v3Label)).toBeVisible();
  expect((await download(page)).bytes).toEqual(saved.bytes);
  await freshA();

  const verified = spawnSync(process.execPath, [resolve('dist/cli/index.js'), 'verify', saved.path, '--scenario', '-'], {
    encoding: 'utf8', input: JSON.stringify(selectorScenario(design, ids)), timeout: 5_000, killSignal: 'SIGKILL',
  });
  expect(verified.error).toBeUndefined();
  expect(verified.signal).toBeNull();
  expect(verified.status, verified.stdout + verified.stderr).toBe(0);
  expect(JSON.parse(verified.stdout)).toMatchObject({ apiVersion: 3, command: 'verify', ok: true, exitCode: 0,
    result: { verificationOutcome: 'passed', observed: { runOutcome: 'completed', trace: { complete: true } } } });
  expect(await readFile(saved.path)).toEqual(saved.bytes);
});
