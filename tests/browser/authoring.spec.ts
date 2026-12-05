import { browseParts, revealObjects, advanced, moreFiles, reveal } from './helpers/authoring';
import { graph, open, place, connect, node, bind, observeBrowser } from './helpers/authoring';
import { test, expect, errors, type Page } from '@playwright/test';
import type { Project } from '../../src/core/domain/types';
import { wireRouteFixture } from '../fixtures/wire-route';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
// Playwright's Node ESM loader does not support the source JSON imports. Bundle
// the real shared oracle for this test host only, never inject state into the app.
let oracle: typeof import('../../src/core/domain/project') & typeof import('../../src/core/compiler') & typeof import('../../src/core/scenario') & typeof import('../../src/core/domain/geometry');
let oracleDirectory: string;
test.beforeAll(async () => {
  oracleDirectory = await mkdtemp(join(tmpdir(), 'circuit-authoring-oracle-'));
  const outfile = join(oracleDirectory, 'oracle.mjs');
  await build({ stdin: { contents: "export {validateProject, runReadiness} from './src/core/domain/project'; export {compileProject} from './src/core/compiler'; export {runScenario} from './src/core/scenario'; export {portPosition} from './src/core/domain/geometry';", resolveDir: process.cwd() }, outfile, bundle: true, platform: 'node', format: 'esm' });
  oracle = await import(pathToFileURL(outfile).href);
});
test.afterAll(async () => { if (oracleDirectory) await rm(oracleDirectory, { recursive: true, force: true }); });

test('blank canvas guide disappears for a junction-only sheet and returns on Undo', async ({ page }) => {
  await open(page);
  const guide = page.getByText('Your circuit starts here', { exact: true });
  const emptySheet = (await graph(page)).sheets[0]!;
  expect(emptySheet).toMatchObject({ instances: [], annotations: [], wires: [], junctions: [] });
  await expect(guide).toBeVisible();

  const id = await node(page, 200, 200);
  expect((await graph(page)).sheets[0]).toEqual({ ...emptySheet, junctions: [{ id, position: { x: 200, y: 200 } }] });
  await expect(guide).toHaveCount(0);

  await page.getByRole('button', { name: /^Undo \(/ }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]).toEqual(emptySheet);
  await expect(guide).toBeVisible();
});

test('compact blank Editing guide offers a passive route to Load example until the first placement', async ({ page }) => {
  const viewport = { width: 1024, height: 768 };
  await page.setViewportSize(viewport);
  const exampleRequests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/selfhold.circuit.json') exampleRequests.push(request.url());
  });
  await open(page);

  const drawing = page.getByRole('region', { name: 'Drawing workspace' });
  const guide = drawing.locator('.blank-canvas');
  const title = guide.getByText('Your circuit starts here', { exact: true });
  const primary = guide.locator('p').filter({ hasText: 'Choose a part in Build.' });
  const primaryText = 'Choose a part in Build. Place repeatedly; Escape returns to Select.';
  const scope = guide.getByText('Own-format · ideal 24 V DC', { exact: true });
  const files = page.getByRole('region', { name: 'Files and recovery' });
  const moreFilesSummary = files.getByText('More files', { exact: true });
  const loadExample = moreFilesSummary.locator('..').getByRole('button', { name: 'Load example', exact: true });

  const blank = await test.step('Read the whole blank project and verify the existing Editing guide', async () => {
    const project = await graph(page);
    expect(project).toMatchObject({ title: 'Untitled circuit', revision: 0, devices: [], sheets: [{ instances: [], wires: [], junctions: [], annotations: [] }] });
    await expect(page.getByText('EDIT', { exact: true })).toBeVisible();
    await expect(title).toBeVisible();
    await expect(primary).toBeVisible();
    await expect(primary).toHaveText(primaryText, { useInnerText: true });
    await expect(scope).toBeVisible();
    await expect(moreFilesSummary).toBeVisible();
    await expect(loadExample).toBeHidden();
    expect(await graph(page)).toEqual(project);
    expect(exampleRequests).toEqual([]);
    return project;
  });

  const hintText = 'Or explore a working circuit: More files → Load example.';
  const hint = guide.getByText(hintText, { exact: true });
  await expect(hint, 'Exact passive example hint in the verified blank Editing guide').toBeVisible();
  await expect(guide.getByRole('link', { includeHidden: true }).or(guide.getByRole('button', { includeHidden: true }))).toHaveCount(0);

  const guideBox = (await guide.boundingBox())!;
  const primaryBox = (await primary.boundingBox())!;
  const scopeBox = (await scope.boundingBox())!;
  const toolsBox = (await drawing.getByRole('navigation', { name: 'Drawing tools' }).boundingBox())!;
  const statusBox = (await drawing.locator('.drawing-status').boundingBox())!;
  const textBox = await hint.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  });
  for (const [label, box] of [['element', (await hint.boundingBox())!], ['text range', textBox]] as const) {
    expect(box.width, `${label} width`).toBeGreaterThan(0);
    expect(box.height, `${label} height`).toBeGreaterThan(0);
    expect(box.x, `${label} left inside guide and viewport`).toBeGreaterThanOrEqual(Math.max(0, guideBox.x));
    expect(box.x + box.width, `${label} right inside guide and viewport`).toBeLessThanOrEqual(Math.min(viewport.width, guideBox.x + guideBox.width));
    expect(box.y, `${label} top below primary guide and toolbar`).toBeGreaterThanOrEqual(Math.max(0, guideBox.y, primaryBox.y + primaryBox.height, toolsBox.y + toolsBox.height));
    expect(box.y + box.height, `${label} bottom above guide scope and status`).toBeLessThanOrEqual(Math.min(viewport.height, guideBox.y + guideBox.height, scopeBox.y, statusBox.y));
  }

  await moreFiles(page);
  await expect(loadExample).toBeVisible();
  await expect(loadExample).toBeEnabled();
  await expect(title).toBeVisible();
  await expect(primary).toBeVisible();
  await expect(primary).toHaveText(primaryText, { useInnerText: true });
  expect(await graph(page)).toEqual(blank);
  await moreFilesSummary.click();
  await expect(loadExample).toBeHidden();
  expect(await graph(page)).toEqual(blank);

  const contact = await place(page, 'Relay NO contact', 200, 200);
  expect(contact).toMatchObject({ definition: { id: 'core.relay.contact.no', version: 1 }, deviceId: null, transform: { position: { x: 200, y: 200 }, rotation: 0, mirrorX: false } });
  await expect(page.getByRole('heading', { name: 'Objects (1 symbols)', exact: true })).toBeVisible();
  await expect(page.getByText(hintText, { exact: true })).toHaveCount(0);
  await expect(guide).toHaveCount(0);
  expect(await graph(page)).toEqual({ ...blank, revision: blank.revision + 1, sheets: [{ ...blank.sheets[0]!, instances: [contact] }] });
  expect(exampleRequests).toEqual([]);
});

test('visible blank authoring makes a complete selfhold/lamp graph with deliberate binding and junctions', async ({ page }) => {
  const browser = observeBrowser(page); await open(page);
  expect((await graph(page)).sheets[0]!.instances).toHaveLength(0);
  const supply = await place(page, 'DC source', 100, 100), stop = await place(page, 'NC pushbutton (Stop)', 300, 100), start = await place(page, 'NO pushbutton', 500, 100), coil = await place(page, 'Relay coil', 700, 100);
  const hold = await place(page, 'Relay NO contact', 500, 300); expect(hold.deviceId).toBeNull(); await bind(page, coil.deviceId!);
  const pilot = await place(page, 'Relay NO contact', 300, 500); await bind(page, coil.deviceId!);
  const lamp = await place(page, 'Lamp', 700, 500);
  const positive = await node(page, 200, 200), beforeStart = await node(page, 400, 200), afterStart = await node(page, 600, 200), ret = await node(page, 800, 400);
  const p = (id: string, port: string) => `${id}/${port}`;
  const pairs = [[p(supply.id, 'plus'), positive], [p(supply.id, 'minus'), ret], [positive, p(stop.id, 'p1')], [p(stop.id, 'p2'), beforeStart], [beforeStart, p(start.id, 'p1')], [p(start.id, 'p2'), afterStart], [beforeStart, p(hold.id, 'p1')], [p(hold.id, 'p2'), afterStart], [afterStart, p(coil.id, 'a1')], [p(coil.id, 'a2'), ret], [positive, p(pilot.id, 'p1')], [p(pilot.id, 'p2'), p(lamp.id, 'p1')], [p(lamp.id, 'p2'), ret]];
  for (const [from, to] of pairs) await connect(page, from!, to!);
  const authored = await graph(page); expect(oracle.validateProject(authored).ok).toBe(true); expect(oracle.runReadiness(authored)).toEqual([]); expect(oracle.compileProject(authored).ok).toBe(true);
  expect(authored.sheets[0]!.wires).toHaveLength(13); expect(authored.sheets[0]!.junctions).toHaveLength(4);
  // Shared headless service validates the UI-authored graph; this is NOT a GUI runtime claim.
  const scenario = { format: 'circuit-scenario', formatVersion: authored.formatVersion, target: { projectId: authored.projectId, revision: authored.revision, modelSet: authored.modelSet }, untilMs: 40, limits: { maxEvents: 100, maxDeltaCycles: 128, maxTraceEntries: 100 }, inputs: [
    { atMs: 10, sequence: 1, actions: [{ instanceId: start.id, action: 'press', payload: {} }] },
    { atMs: 20, sequence: 2, actions: [{ instanceId: start.id, action: 'release', payload: {} }] },
    { atMs: 30, sequence: 3, actions: [{ instanceId: stop.id, action: 'press', payload: {} }] },
    { atMs: 40, sequence: 4, actions: [{ instanceId: stop.id, action: 'release', payload: {} }] }
  ], probes: [] };
  const service = oracle.runScenario(authored, scenario, 'browser_authored'); expect(service.ok).toBe(true);
  if (service.ok) {
    expect(service.value.runOutcome).toBe('completed');
    expect(service.value.trace.entries.map(f => f.atMs)).toEqual([0, 10, 20, 30, 40]);
    for (const [index, active] of [false, true, true, false, false].entries()) {
      const frame = service.value.trace.entries[index]!;
      expect(frame.observations.find(o => o.target.id === coil.deviceId && o.target.kind === 'device' && o.observable === 'energized')!.value).toEqual({ quality: 'known', value: active });
      expect(frame.observations.find(o => o.target.id === lamp.id && o.target.kind === 'instance' && o.observable === 'lit')!.value).toEqual({ quality: 'known', value: active });
    }
  }
  await reveal(page, 'Shared devices'); await page.getByRole('button', { name: 'Linked symbols for K1', exact: true }).click();
  await reveal(page, 'Device settings and linked symbols'); await page.getByLabel('Device name', { exact: true }).fill('Main_relay'); await page.getByRole('button', { name: 'Rename device', exact: true }).click();
  await reveal(page, 'Markings and terminal labels'); await page.getByRole('checkbox', { name: 'showDeviceName', exact: true }).uncheck(); await page.getByRole('button', { name: 'Apply presentation', exact: true }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.find(i => i.id === coil.id)!.markings.showDeviceName).toBe(false);
  const renamed = await graph(page); expect(renamed.devices.find(d => d.id === coil.deviceId)!.name).toBe('Main_relay'); expect(renamed.sheets[0]!.instances.filter(i => i.deviceId === coil.deviceId)).toHaveLength(3); expect(renamed.sheets[0]!.wires).toEqual(authored.sheets[0]!.wires);
  expect(browser.errors).toEqual([]); expect(browser.external).toEqual([]);
});

test('linked device rename refuses a blank name at the field and retains a single exact Undo for a valid rename', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    let writes = 0;
    Object.defineProperty(window, 'deviceNameRecoveryWrites', { get: () => writes });
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) writes++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key),
    writes: (window as Window & { deviceNameRecoveryWrites?: number }).deviceNameRecoveryWrites,
  }), key);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await open(page);
  expect(await graph(page)).toMatchObject({ title: 'Untitled circuit', revision: 0, devices: [], sheets: [{ instances: [], wires: [] }] });
  await moreFiles(page);
  const guard = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
    const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel' &&
      dialog.message() === 'Unsaved or unconfirmed work. Type Save, Discard, or Cancel. Only APPLIED form changes are saved.';
    if (!expected) await dialog.dismiss();
    expect(expected).toBe(true);
    await dialog.accept('Discard');
  });
  await Promise.all([guard, button('Load example').click()]);
  const before: Project = JSON.parse(await readFile(new URL('../../public/selfhold.circuit.json', import.meta.url), 'utf8'));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(page.getByTestId('file-status')).toHaveText('Design opened — unconfirmed. No overwrite handle associated. Only applied changes are saved.');
  await expect(button('New')).toBeEnabled();
  const relayId = 'device_relay';
  expect(before.devices.find(device => device.id === relayId)?.name).toBe('K1');
  const sheet = before.sheets[0]!;
  expect(sheet.instances.filter(instance => instance.deviceId === relayId).map(({ id, label }) => ({ id, label }))).toEqual([
    { id: 'instance_coil', label: 'Main relay' }, { id: 'instance_hold', label: 'Self-hold' }, { id: 'instance_pilot', label: 'Pilot contact' },
  ]);
  expect(sheet.wires).toHaveLength(13);
  await revealObjects(page);
  await button('K1 · Relay coil').click();
  await expect(page.getByRole('heading', { name: 'K1 · Main relay', exact: true })).toBeVisible();
  await reveal(page, 'Device settings and linked symbols');
  const name = page.getByLabel('Device name', { exact: true });
  const rename = button('Rename device');
  await expect(name).toHaveValue('K1');

  // The legitimate install can write recovery. Compare only after the loaded drawing settles.
  const json = page.getByTestId('project-json');
  await page.clock.runFor(301);
  const settled = await recovery();
  const settledWrites = settled.writes;
  if (!settled.bytes || settledWrites === undefined) throw new Error('Expected the settled recovery record and write observer');
  expect(settled.bytes).toBe(await json.textContent());
  expect(settledWrites).toBeGreaterThan(0);
  const expectUnchanged = async () => {
    await page.clock.runFor(301);
    expect(await graph(page)).toEqual(before);
    await expect(button('Undo (0)')).toBeDisabled();
    await expect(button('Redo (0)')).toBeDisabled();
    expect(await recovery()).toEqual(settled);
  };
  await expectUnchanged();

  await name.fill('');
  const original = await name.elementHandle();
  if (!original) throw new Error('Expected the mounted Device name input');
  try {
    await rename.focus();
    await expect(rename).toBeFocused();
    await rename.click();
    expect(await original.evaluate(input => ({
      missing: input instanceof HTMLInputElement && input.validity.valueMissing,
      focused: input.isConnected && input.ownerDocument.activeElement === input,
    }))).toEqual({ missing: true, focused: true });
    await expect(name).toHaveValue('');
  } finally { await original.dispose(); }
  await expectUnchanged();

  // Nonempty malformed input still reaches the existing command validation.
  await name.fill('1K');
  await rename.click();
  await expect(page.getByRole('button', { name: /^INVALID_SHAPE:/ })).toBeVisible();
  await expectUnchanged();

  await name.fill('K_Renamed');
  await rename.click();
  const renamed = { ...before, revision: before.revision + 1,
    devices: before.devices.map(device => device.id === relayId ? { ...device, name: 'K_Renamed' } : device) };
  await expect.poll(() => graph(page)).toEqual(renamed);
  await expect(page.getByRole('heading', { name: 'K_Renamed · Main relay', exact: true })).toBeVisible();
  await expect(button('Undo (1)')).toBeEnabled();
  await expect(button('Redo (0)')).toBeDisabled();
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settledWrites + 1 });

  await button('Undo (1)').click();
  await expect.poll(() => graph(page)).toEqual({ ...before, revision: before.revision + 2 });
  await expect(page.getByRole('heading', { name: 'K1 · Main relay', exact: true })).toBeVisible();
  await expect(button('Undo (0)')).toBeDisabled();
  await expect(button('Redo (1)')).toBeEnabled();
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settledWrites + 2 });
});

test('real focus/key authoring, native property typing, rejected edits and escape preserve graph', async ({ page }) => {
  const browser = observeBrowser(page); await open(page);
  await browseParts(page, 'Relays');
  await page.getByRole('button', { name: 'Relay coil', exact: true }).focus(); await page.keyboard.press('Enter');
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas' }); await canvas.focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('r'); await page.keyboard.press('Enter');
  await expect.poll(async () => (await graph(page)).revision).toBe(1);
  const coil = (await graph(page)).sheets[0]!.instances[0]!; expect(coil.transform.position).toEqual({ x: 110, y: 110 }); expect(coil.transform.rotation).toBe(90);
  await page.getByRole('button', { name: 'Relay NO contact', exact: true }).focus(); await page.keyboard.press('Enter'); await canvas.focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter');
  await expect.poll(async () => (await graph(page)).revision).toBe(2);
  await page.getByRole('combobox', { name: 'Bound device', exact: true }).focus(); await page.keyboard.press('End'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
  await expect.poll(async () => (await graph(page)).revision).toBe(3);
  const contact = (await graph(page)).sheets[0]!.instances.find(i => i.definition.id === 'core.relay.contact.no')!; expect(contact.deviceId).toBe(coil.deviceId);
  const label = page.getByLabel('Symbol label', { exact: true }); await label.fill('W R V Delete Z <img src="https://invalid.example/x">'); await label.focus(); await page.keyboard.press('Control+z');
  expect((await graph(page)).revision).toBe(3); // native input undo, not canvas history
  await label.fill('<script>alert(1)</script>'); await page.getByRole('button', { name: 'Apply presentation', exact: true }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.find(i => i.id === contact.id)!.label).toBe('<script>alert(1)</script>');
  const typed = await graph(page); expect(typed.sheets[0]!.instances.find(i => i.id === contact.id)!.label).toBe('<script>alert(1)</script>'); await expect(page.locator('svg script')).toHaveCount(0);
  await reveal(page, 'Explicit wiring'); await page.getByRole('combobox', { name: 'Wire from', exact: true }).focus(); await page.keyboard.press('Home'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Tab'); await page.keyboard.press('End'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
  await expect.poll(async () => (await graph(page)).sheets[0]!.wires.length).toBe(1);
  const attached = (await graph(page)).sheets[0]!.wires[0]!;
  // select linked contact using visible object navigation, then real canvas shortcuts
  await revealObjects(page);
  await page.getByRole('button', { name: 'K1 · Relay NO contact', exact: true }).click(); await canvas.focus(); await page.keyboard.press('r');
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.find(i => i.id === contact.id)!.transform.rotation).toBe(90);
  await page.keyboard.press('Control+z'); await expect.poll(async () => (await graph(page)).sheets[0]!.instances.find(i => i.id === contact.id)!.transform.rotation).toBe(0);
  await page.keyboard.press('Control+Shift+z'); await expect.poll(async () => (await graph(page)).sheets[0]!.instances.find(i => i.id === contact.id)!.transform.rotation).toBe(90);
  await page.getByRole('button', { name: 'Mirror X', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.find(i => i.id === contact.id)!.transform.mirrorX).toBe(true);
  await reveal(page, 'Exact symbol position'); await page.getByLabel('Symbol X', { exact: true }).fill('300'); await reveal(page, 'Exact symbol position'); await page.getByLabel('Symbol Y', { exact: true }).fill('200'); await page.getByRole('button', { name: 'Move to position', exact: true }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.find(i => i.id === contact.id)!.transform.position).toEqual({ x: 300, y: 200 });
  const transformed = await graph(page); expect(oracle.validateProject(transformed).ok).toBe(true);
  expect(transformed.sheets[0]!.wires[0]!.from).toEqual(attached.from); expect(transformed.sheets[0]!.wires[0]!.to).toEqual(attached.to);
  await browseParts(page, 'Power & lamps');
  const beforeCancel = await graph(page); await page.getByRole('button', { name: 'Lamp', exact: true }).click(); await canvas.focus(); await page.keyboard.press('Escape'); expect(await graph(page)).toEqual(beforeCancel);
  await page.getByRole('button', { name: 'Lamp', exact: true }).click(); await advanced(page); await page.getByLabel('Cursor X', { exact: true }).fill('1.2'); await advanced(page); await page.getByRole('button', { name: 'Place at coordinates', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('rejected'); expect(await graph(page)).toEqual(beforeCancel);
  expect(browser.errors).toEqual([]); expect(browser.external).toEqual([]);
});

test('selection rotation commits during repeated placement without rotating the preview', async ({ page }) => {
  await open(page);
  const first = await place(page, 'Lamp', 200, 200);
  await advanced(page);
  await page.getByLabel('Cursor X', { exact: true }).fill('400');
  await page.getByRole('button', { name: 'Place at coordinates', exact: true }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.length).toBe(2);
  const before = await graph(page), second = before.sheets[0]!.instances.find(i => i.id !== first.id)!;
  const lampTool = page.getByRole('button', { name: 'Lamp', exact: true });
  const rotationOfSecond = async () => (await graph(page)).sheets[0]!.instances.find(i => i.id === second.id)!.transform.rotation;

  await page.getByRole('button', { name: 'Rotate right 90°', exact: true }).click();
  await expect.poll(rotationOfSecond).toBe(90);
  expect((await graph(page)).revision).toBe(before.revision + 1);
  await expect(lampTool).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Tool: Lamp · 0° · Selected 1', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: /^Undo \(/ }).click();
  await expect.poll(() => graph(page)).toEqual({ ...before, revision: before.revision + 2 });
  await page.getByRole('button', { name: 'Rotate left 90°', exact: true }).click();
  await expect.poll(rotationOfSecond).toBe(270);
  await expect(lampTool).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Tool: Lamp · 0° · Selected 1', { exact: true })).toBeVisible();

  const beforePreviewRotation = await graph(page);
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas' });
  await canvas.press('r');
  await expect(page.getByText('Tool: Lamp · 90° · Selected 1', { exact: true })).toBeVisible();
  expect(await graph(page)).toEqual(beforePreviewRotation);
  await page.getByLabel('Cursor X', { exact: true }).fill('600');
  await page.getByRole('button', { name: 'Place at coordinates', exact: true }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.find(i => i.transform.position.x === 600)?.transform.rotation).toBe(90);
  expect(await rotationOfSecond()).toBe(270);
});

test('preview rotation applies only to the next symbol during repeated placement', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page);
  const left = page.getByRole('button', { name: 'Rotate preview left', exact: true });
  const right = page.getByRole('button', { name: 'Rotate preview right', exact: true });
  const previewActions = left.or(right);
  await expect(previewActions).toHaveCount(0);

  const first = await place(page, 'Lamp', 200, 200);
  const before = await graph(page);
  expect(before.sheets[0]!.instances).toEqual([first]);
  expect(first.transform.rotation).toBe(0);
  const lampTool = page.getByRole('button', { name: 'Lamp', exact: true });
  await revealObjects(page);
  const firstObject = page.getByRole('button', { name: 'H1 · Lamp', exact: true });
  async function expectPreview(rotation: number) {
    await expect(lampTool).toHaveAttribute('aria-pressed', 'true');
    await expect(firstObject).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(`Tool: Lamp · ${rotation}° · Selected 1`, { exact: true })).toBeVisible();
    expect(await graph(page)).toEqual(before);
  }
  await expectPreview(0);
  await expect(previewActions, 'Both preview rotation controls after placing the first Lamp with placement active and H1 selected').toHaveCount(2);
  for (const [action, rotation] of [[left, 270], [right, 0], [left, 270]] as const) {
    await action.click();
    await expectPreview(rotation);
  }

  await advanced(page);
  await page.getByLabel('Cursor X', { exact: true }).fill('400');
  await page.getByRole('button', { name: 'Place at coordinates', exact: true }).click();
  await expect.poll(async () => (await graph(page)).revision).toBe(before.revision + 1);
  const instances = (await graph(page)).sheets[0]!.instances;
  expect(instances).toHaveLength(2);
  expect(instances.find(i => i.id === first.id)).toEqual(first);
  expect(instances.find(i => i.id !== first.id)).toMatchObject({
    definition: first.definition, transform: { position: { x: 400, y: 200 }, rotation: 270, mirrorX: false },
  });

  await page.getByRole('button', { name: /^Undo \(/ }).click();
  const undone = { ...before, revision: before.revision + 2 };
  await expect.poll(() => graph(page)).toEqual(undone);
  await page.getByRole('img', { name: 'Circuit drawing canvas' }).press('Escape');
  await expect(page.getByRole('button', { name: 'Select / Cancel (Escape)', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(previewActions).toHaveCount(0);
  expect(await graph(page)).toEqual(undone);
});

test('wired selection rotation preserves named endpoints, undoes atomically and refuses mixed selection', async ({ page }) => {
  await open(page);
  const source = await place(page, 'DC source', 200, 300), lamp = await place(page, 'Lamp', 600, 300);
  await connect(page, `${source.id}/plus`, `${lamp.id}/p1`);
  await connect(page, `${lamp.id}/p2`, `${source.id}/minus`);
  await revealObjects(page);
  await page.getByRole('button', { name: 'H1 · Lamp', exact: true }).click();
  const before = await graph(page);
  const rotateLeft = page.getByRole('button', { name: 'Rotate left 90°', exact: true });
  const rotateRight = page.getByRole('button', { name: 'Rotate right 90°', exact: true });
  await rotateLeft.click();
  await expect.poll(async () => (await graph(page)).revision).toBe(before.revision + 1);
  const after = await graph(page), rotated = after.sheets[0]!.instances.find(i => i.id === lamp.id)!;
  expect(rotated.transform).toEqual({ ...lamp.transform, rotation: 270 });
  const connectivity = (project: Project) => project.sheets[0]!.wires.map(({ id, from, to }) => ({ id, from, to }));
  expect(connectivity(after)).toEqual(connectivity(before));
  for (const [port, supplyPort] of [['p1', 'plus'], ['p2', 'minus']] as const) {
    const lampPoint = oracle.portPosition(rotated, port)!;
    expect(lampPoint).not.toEqual(oracle.portPosition(lamp, port));
    const terminal = page.locator(`[data-port="${lamp.id}/${port}"]`);
    await expect(terminal).toHaveAttribute('cx', String(lampPoint.x));
    await expect(terminal).toHaveAttribute('cy', String(lampPoint.y));
    const wire = after.sheets[0]!.wires.find(w => [w.from, w.to].some(e => e.kind === 'port' && e.instanceId === lamp.id && e.portId === port))!;
    const svgRoute = page.locator(`[data-wire="${wire.id}"] polyline`);
    const supplyPoint = oracle.portPosition(source, supplyPort)!;
    const [from, to] = port === 'p1' ? [supplyPoint, lampPoint] : [lampPoint, supplyPoint];
    await expect(svgRoute).toHaveAttribute('points', new RegExp(`^${from.x},${from.y}(?: \\S+)* ${to.x},${to.y}$`));
  }
  await page.getByRole('button', { name: /^Undo \(/ }).click();
  const undone = { ...before, revision: before.revision + 2 };
  await expect.poll(() => graph(page)).toEqual(undone);

  const selectWire = page.getByRole('checkbox', { name: 'Select Wire 1', exact: true });
  await selectWire.check();
  await rotateRight.click();
  await expect(page.getByRole('status')).toContainText('Normal transforms support symbol-only selections.');
  expect(await graph(page)).toEqual(undone);

  await selectWire.uncheck();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Simulation — Running' })).toBeVisible();
  await expect(rotateLeft).toBeDisabled();
  await expect(rotateRight).toBeDisabled();
  expect(await graph(page)).toEqual(undone);
  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  await expect(rotateLeft).toBeEnabled();
  await expect(rotateRight).toBeEnabled();
});

test('pointer coordinates under zoom/pan, drag, terminal click, detach/delete and history', async ({ page }) => {
  const browser = observeBrowser(page); await open(page);
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas' });
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click(); await advanced(page); await page.getByRole('button', { name: 'Pan right', exact: true }).click();
  await page.getByRole('button', { name: 'DC source', exact: true }).click();
  // File lifecycle controls add vertical content; real pointer coordinates must be in the viewport.
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  // viewBox is 100,0,800,640; use center so aspect-ratio letterboxing cancels.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(async () => (await graph(page)).revision).toBe(1);
  let supply = (await graph(page)).sheets[0]!.instances[0]!; expect(supply.transform.position).toEqual({ x: 500, y: 320 });
  await page.getByRole('button', { name: 'Select / Cancel (Escape)', exact: true }).click();
  const body = page.locator(`[data-instance="${supply.id}"] rect`).first(); const bodyBox = (await body.boundingBox())!;
  await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2); await page.mouse.down(); await page.mouse.move(bodyBox.x + bodyBox.width / 2 + 40, bodyBox.y + bodyBox.height / 2 + 20); await page.mouse.up();
  await expect.poll(async () => (await graph(page)).revision).toBe(2); supply = (await graph(page)).sheets[0]!.instances[0]!; expect(supply.transform.position.x).toBeGreaterThan(500);
  const lamp = await place(page, 'Lamp', 700, 500);
  await page.locator(`[data-port="${supply.id}/plus"]`).click(); await page.locator(`[data-port="${lamp.id}/p1"]`).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.wires.length).toBe(1);
  const connected = await graph(page), wire = connected.sheets[0]!.wires[0]!;
  await page.getByRole('button', { name: 'Detach from end', exact: true }).click(); expect((await graph(page)).sheets[0]!.wires[0]!.from.kind).toBe('dangling');
  await page.getByRole('button', { name: /^Undo \(/ }).click(); expect((await graph(page)).sheets[0]!.wires[0]).toEqual(wire);
  await revealObjects(page);
  await page.getByRole('button', { name: 'H1 · Lamp', exact: true }).click();
  const beforeCancel = await graph(page); page.once('dialog', d => d.dismiss()); await page.getByRole('button', { name: 'Delete selection', exact: true }).click(); expect(await graph(page)).toEqual(beforeCancel);
  page.once('dialog', d => d.accept()); await page.getByRole('button', { name: 'Delete selection', exact: true }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.length).toBe(1); expect((await graph(page)).sheets[0]!.wires[0]!.to.kind).toBe('dangling');
  await page.getByRole('button', { name: /^Undo \(/ }).click(); expect((await graph(page)).sheets[0]).toEqual(beforeCancel.sheets[0]);
  expect(browser.errors).toEqual([]); expect(browser.external).toEqual([]);
});

test('Delete after clicking the wired H1 lamp detaches only its wire ends and Undo restores them', async ({ page }) => {
  const browser = observeBrowser(page);
  await open(page);
  const blank = await graph(page);
  expect(blank).toMatchObject({ title: 'Untitled circuit', revision: 0, devices: [], sheets: [{ instances: [], wires: [], junctions: [], annotations: [] }] });
  await moreFiles(page);
  const discardBlank = page.waitForEvent('dialog', { timeout: 5000 }).then(async dialog => {
    const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel' && dialog.message().startsWith('Unsaved or unconfirmed work.');
    if (!expected) await dialog.dismiss();
    expect(expected, 'the app must ask before replacing the verified blank').toBe(true);
    await dialog.accept('Discard');
  });
  await Promise.all([discardBlank, page.getByRole('button', { name: 'Load example', exact: true }).click()]);
  const before: Project = JSON.parse(await readFile(new URL('../../public/selfhold.circuit.json', import.meta.url), 'utf8'));
  await expect.poll(() => graph(page)).toEqual(before);

  const sheet = before.sheets[0]!;
  const lamp = sheet.instances.find(i => i.id === 'instance_lamp')!;
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas' });
  const symbol = canvas.locator(`g[data-instance="${lamp.id}"]`);
  const fit = page.getByRole('button', { name: 'Fit circuit', exact: true });
  await fit.click();
  await expect(fit).toBeFocused();
  await symbol.locator('.design-glyph > path:not([data-lead])').click({ button: 'left' });
  await expect(symbol).toHaveClass('selected');
  await expect(page.getByText('Tool: select · Selected 1', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'H1 · Pilot lamp', exact: true })).toBeVisible();
  expect(await graph(page)).toEqual(before);
  const focus = await canvas.evaluate(svg => {
    const active = document.activeElement;
    return { inCanvas: svg.contains(active), name: active?.tagName === 'BUTTON' ? active.textContent?.trim() : active?.getAttribute('aria-label') ?? active?.tagName };
  });

  const confirmation = { type: 'confirm', message: 'Remove selected objects? Incident wire ends will become explicitly dangling. Devices are removed only when selected in the device list.' };
  async function pressDelete(accept: boolean) {
    const response = page.waitForEvent('dialog', { timeout: 2000 }).then(async dialog => {
      const actual = { type: dialog.type(), message: dialog.message() };
      if (accept && actual.type === confirmation.type && actual.message === confirmation.message) await dialog.accept();
      else await dialog.dismiss();
      return actual;
    }, error => {
      if (!(error instanceof errors.TimeoutError)) throw error;
      return null;
    });
    const [actual] = await Promise.all([response, page.keyboard.press('Delete')]);
    if (actual === null) {
      await expect(symbol).toHaveClass('selected');
      expect(await graph(page)).toEqual(before);
      expect(browser.errors).toEqual([]); expect(browser.external).toEqual([]);
    }
    expect(actual, `Delete confirmation after the H1 click (active element: ${focus.name}; no dialog leaves H1 selected and graph unchanged)`).toEqual(confirmation);
  }

  // Dismiss the first confirmation to prove the key alone cannot mutate the design.
  await pressDelete(false);
  expect(focus.inCanvas).toBe(true);
  expect(await graph(page)).toEqual(before);
  await pressDelete(true);
  await expect.poll(() => graph(page)).toEqual({
    ...before, revision: before.revision + 1, sheets: [{
      ...sheet, instances: sheet.instances.filter(i => i.id !== lamp.id), wires: sheet.wires.map(wire => {
        if (wire.id === 'wire_lamp_return') return { ...wire, from: { kind: 'dangling', position: oracle.portPosition(lamp, 'p2')! } };
        if (wire.id === 'wire_pilot_output') return { ...wire, to: { kind: 'dangling', position: oracle.portPosition(lamp, 'p1')! } };
        return wire;
      }),
    }],
  });
  await expect(symbol).toHaveCount(0);
  await page.getByRole('button', { name: /^Undo \(/ }).click();
  await expect.poll(() => graph(page)).toEqual({ ...before, revision: before.revision + 2 });
  await expect(symbol).toBeVisible();
  expect(browser.errors).toEqual([]); expect(browser.external).toEqual([]);
});

test('explicit split+branch/relocation, independent copy, duplicate-name rejection and text-only safety', async ({ page }) => {
  const browser = observeBrowser(page); await open(page);
  const a = await place(page, 'Relay coil', 100, 100), b = await place(page, 'Relay coil', 700, 100);
  await reveal(page, 'Device settings and linked symbols'); await page.getByLabel('Device name', { exact: true }).fill('K1'); const before = await graph(page); await page.getByRole('button', { name: 'Rename device', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('DUPLICATE'); expect(await graph(page)).toEqual(before);
  await connect(page, `${a.id}/a1`, `${b.id}/a1`);
  // Add an unrelated vertical wire crossing the first without a node at the crossing.
  const y = oracle.portPosition(a, 'a1')!.y;
  const upper = await node(page, 400, y - 100), lower = await node(page, 400, y + 100);
  await connect(page, upper, lower);
  const crossing = (await graph(page)).sheets[0]!.wires.find(w => w.from.kind === 'junction' && w.from.junctionId === upper)!;
  expect((await graph(page)).sheets[0]!.junctions).toHaveLength(2);
  await revealObjects(page);
  await page.getByRole('button', { name: 'Wire 1', exact: true }).click();
  await page.getByLabel('Split X', { exact: true }).fill('400');
  await page.getByLabel('Split Y', { exact: true }).fill(String(y)); await page.getByRole('combobox', { name: 'Optional branch from terminal', exact: true }).selectOption(`${a.id}/a2`);
  const beforeSplit = await graph(page); await page.getByRole('button', { name: 'Split / join explicitly', exact: true }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.junctions.length).toBe(3); expect((await graph(page)).revision).toBe(beforeSplit.revision + 1); expect((await graph(page)).sheets[0]!.wires).toHaveLength(4);
  expect((await graph(page)).sheets[0]!.wires.find(w => w.id === crossing.id)).toEqual(crossing);
  const old = (await graph(page)).sheets[0]!.junctions.find(j => j.position.x === 400 && j.position.y === y)!.id;
  await page.getByLabel('Junction Y', { exact: true }).fill('300'); await page.getByRole('button', { name: 'Replace junction at position', exact: true }).click();
  const moved = await graph(page); expect(moved.sheets[0]!.junctions.some(j => j.id === old)).toBe(false); expect(moved.sheets[0]!.wires.flatMap(w => [w.from, w.to]).filter(e => e.kind === 'junction' && e.junctionId === old)).toHaveLength(0);
  await page.getByRole('button', { name: /^Undo \(/ }).click(); expect((await graph(page)).sheets[0]!.junctions.some(j => j.id === old)).toBe(true);
  await page.getByRole('button', { name: 'K1 · Relay coil', exact: true }).click(); await page.getByRole('button', { name: 'Duplicate independent', exact: true }).click();
  await expect.poll(async () => (await graph(page)).devices.length).toBe(3);
  const copied = await graph(page); expect(copied.devices).toHaveLength(3); expect(copied.sheets[0]!.instances.find(i => i.id !== a.id && i.id !== b.id)!.deviceId).not.toBe(a.deviceId);
  const contact = await place(page, 'Relay NO contact', 500, 500); await bind(page, a.deviceId!); await page.getByRole('button', { name: 'Duplicate independent', exact: true }).click();
  await expect.poll(async () => (await graph(page)).sheets[0]!.instances.filter(i => i.definition.id === 'core.relay.contact.no').length).toBe(2);
  const copiedContact = await graph(page); expect(copiedContact.sheets[0]!.instances.find(i => i.id !== contact.id && i.definition.id === 'core.relay.contact.no')!.deviceId).toBeNull();
  await page.getByRole('button', { name: 'Text tool', exact: true }).click(); await page.getByLabel('Annotation text', { exact: true }).fill('<img src="https://invalid.example/art" onerror="alert(1)">'); await advanced(page); await page.getByRole('button', { name: 'Place at coordinates', exact: true }).click();
  await expect(page.locator('svg image, svg img, svg script')).toHaveCount(0);
  await advanced(page); await page.getByRole('button', { name: 'Move right 10', exact: true }).click(); await expect(page.getByRole('status')).toContainText('annotations cannot move');
  expect(browser.errors).toEqual([]); expect(browser.external).toEqual([]);
});

test('drag projects symbol, ports and incident wire together; Escape discards preview without design/history edits', async ({ page }) => {
  await open(page); const source = await place(page, 'DC source', 300, 300), lamp = await place(page, 'Lamp', 600, 300);
  await connect(page, `${source.id}/plus`, `${lamp.id}/p1`);
  const before = await graph(page), wire = before.sheets[0]!.wires[0]!;
  await page.getByRole('button', { name: 'Select / Cancel (Escape)', exact: true }).click();
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas' }); await canvas.scrollIntoViewIfNeeded();
  const body = page.locator(`[data-instance="${source.id}"] rect`).first(), box = (await body.boundingBox())!;
  const port = page.locator(`[data-port="${source.id}/plus"]`), oldX = Number(await port.getAttribute('cx'));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 50, box.y + box.height / 2 + 20);
  await expect.poll(async () => Number(await port.getAttribute('cx'))).toBeGreaterThan(oldX);
  const x = await port.getAttribute('cx'), y = await port.getAttribute('cy');
  await expect(page.locator(`[data-wire="${wire.id}"] polyline`)).toHaveAttribute('points', new RegExp(`^${x},${y} `));
  expect(await graph(page)).toEqual(before);
  await canvas.focus(); await page.keyboard.press('Escape'); await page.mouse.up();
  await expect(port).toHaveAttribute('cx', String(oldX)); expect(await graph(page)).toEqual(before);
  const again = (await body.boundingBox())!;
  await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2); await page.mouse.down(); await page.mouse.move(again.x + again.width / 2 + 50, again.y + again.height / 2 + 20);
  await expect.poll(async () => Number(await port.getAttribute('cx'))).toBeGreaterThan(oldX); await page.mouse.up();
  await expect.poll(async () => (await graph(page)).revision).toBe(before.revision + 1);
});

type SymbolPointerSample = {
  type: string; id: number; pointerType: string; button: number; buttons: number; trusted: boolean;
  target: string | null; canvas: boolean; x: number | null; y: number | null;
};
declare global {
  interface Window {
    symbolMoveRecoveryWrites: number;
    connectEndpointRecoveryWrites: number;
    symbolDragRecoveryWrites: number;
    symbolDragPointers: SymbolPointerSample[];
    symbolUndoRecoveryWrites: number;
    symbolUndoCanvas: SVGSVGElement;
    symbolUndoPointers: (SymbolPointerSample & { outer: boolean })[];
    symbolUndoKeys: { trusted: boolean; ctrlKey: boolean; repeat: boolean; outer: boolean }[];
  }
}

test('secondary mouse selects a wired symbol without capturing or projecting a drag', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.symbolDragRecoveryWrites = 0;
    window.symbolDragPointers = [];
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.symbolDragRecoveryWrites++;
    };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
      document.addEventListener(type, raw => {
        if (!(raw instanceof PointerEvent)) return;
        const canvas = document.querySelector<SVGSVGElement>('svg[data-canvas]');
        const target = raw.target instanceof Element ? raw.target : null;
        const matrix = canvas?.getScreenCTM();
        const point = matrix ? new DOMPoint(raw.clientX, raw.clientY).matrixTransform(matrix.inverse()) : null;
        window.symbolDragPointers.push({
          type, id: raw.pointerId, pointerType: raw.pointerType, button: raw.button, buttons: raw.buttons, trusted: raw.isTrusted,
          target: target?.closest('[data-instance]')?.getAttribute('data-instance') ?? null,
          canvas: !!canvas && target?.closest('svg[data-canvas]') === canvas,
          x: point ? Math.round(point.x / 10) * 10 : null, y: point ? Math.round(point.y / 10) * 10 : null,
        });
      }, { capture: true, passive: true });
    }
  }, key);
  const recovery = () => page.evaluate(key => ({ bytes: localStorage.getItem(key), writes: window.symbolDragRecoveryWrites }), key);
  const fixture = wireRouteFixture();
  const source = fixture.sheets[0]!.instances.find(i => i.id === 'source')!;
  const lamp = fixture.sheets[0]!.instances.find(i => i.id === 'lamp')!;
  const wire = {
    id: 'feed', from: { kind: 'port', instanceId: 'source', portId: 'plus' },
    to: { kind: 'port', instanceId: 'lamp', portId: 'p1' }, waypoints: [],
  } satisfies Project['sheets'][number]['wires'][number];
  const sheet = {
    // Match canonical project JSON's instance ID order for the full equality checks.
    ...fixture.sheets[0]!, junctions: [], wires: [wire], instances: [
      { ...lamp, transform: { position: { x: 420, y: 200 }, rotation: 0, mirrorX: false } },
      { ...source, transform: { position: { x: 100, y: 230 }, rotation: 0, mirrorX: false } },
    ],
  } satisfies Project['sheets'][number];
  const before = {
    ...fixture, projectId: 'symbol_secondary_drag', title: 'Wired symbol drag', sheets: [sheet],
    devices: fixture.devices.filter(d => d.id === 'source_device' || d.id === 'lamp_device'),
  };
  await open(page);
  await Promise.all([
    page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
      const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel';
      if (expected) await dialog.accept('Discard');
      else await dialog.dismiss();
      expect(expected).toBe(true);
    }),
    page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
      name: 'wired-symbol-drag.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(before)),
    }),
  ]);
  await expect.poll(() => graph(page)).toEqual(before);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('New')).toBeEnabled();
  await expect(button('Select / Cancel (Escape)')).toHaveAttribute('aria-pressed', 'true');
  const canvas = page.locator('svg[data-canvas]');
  const symbol = canvas.locator('[data-instance="source"]');
  const transform = symbol.locator('..');
  const wireLine = canvas.locator('[data-wire="feed"] polyline');
  const inputs = (since: number) => page.evaluate(since => window.symbolDragPointers.slice(since), since);
  const stamp = () => page.evaluate(() => window.symbolDragPointers.length);
  const capture = (id: number) => canvas.evaluate((svg, id) => svg.hasPointerCapture(id), id);
  const screen = (x: number, y: number) => canvas.evaluate((svg: SVGSVGElement, p) => {
    const matrix = svg.getScreenCTM();
    if (!matrix) throw new Error('No drawing projection');
    const point = new DOMPoint(p.x, p.y).matrixTransform(matrix);
    const x = Math.round(point.x), y = Math.round(point.y);
    const target = document.elementFromPoint(x, y);
    return { x, y, canvas: target?.closest('svg[data-canvas]') === svg,
      body: target?.closest('[data-instance]')?.getAttribute('data-instance') ?? null };
  }, { x, y });
  const geometry = async (position: { x: number; y: number }, route: string) => {
    await expect(transform).toHaveAttribute('transform', `translate(${position.x} ${position.y}) rotate(0) scale(1 1)`);
    for (const [port, x, y] of [
      ['source/plus', position.x, position.y - 30], ['source/minus', position.x, position.y + 30], ['lamp/p1', 400, 200],
    ] as const) {
      const circle = canvas.locator(`circle[data-port="${port}"]`);
      await expect(circle).toHaveAttribute('cx', String(x));
      await expect(circle).toHaveAttribute('cy', String(y));
    }
    await expect(wireLine).toHaveAttribute('points', route);
  };
  const start = { x: 100, y: 230 }, moved = { x: 150, y: 270 };
  const straight = '100,200 400,200', preview = '150,240 400,200', elbow = '150,240 400,240 400,200';
  await symbol.scrollIntoViewIfNeeded();
  await expect(symbol).not.toHaveClass('selected');
  await geometry(start, straight);
  await expect(button('Undo (0)')).toBeDisabled();
  await expect(button('Redo (0)')).toBeDisabled();
  await page.clock.runFor(301);
  const json = page.getByTestId('project-json');
  const settled = await recovery();
  expect(settled.bytes).toBe(await json.textContent());
  expect(settled.writes).toBeGreaterThan(0);

  const heldDrag = async (mouseButton: 'right' | 'left') => {
    const startPoint = await screen(start.x, start.y);
    expect(startPoint).toMatchObject({ canvas: true, body: 'source' });
    await page.mouse.move(startPoint.x, startPoint.y);
    const since = await stamp();
    const secondary = mouseButton === 'right';
    const heldButtons = secondary ? 2 : 1;
    let pointerId: number | undefined;
    try {
      await page.mouse.down({ button: mouseButton });
      const down = (await inputs(since)).find(sample => sample.type === 'pointerdown');
      if (!down) throw new Error(`Missing trusted ${mouseButton} pointerdown over the drawn body`);
      pointerId = down.id;
      expect(down).toMatchObject({ pointerType: 'mouse', button: secondary ? 2 : 0, buttons: heldButtons,
        trusted: true, target: 'source', canvas: true, ...start });
      expect(await capture(down.id)).toBe(!secondary);
      await expect(symbol).toHaveClass('selected');
      const target = await screen(moved.x, moved.y);
      expect(target.canvas).toBe(true);
      await page.mouse.move(target.x, target.y);
      const held = (await inputs(since)).filter(sample => sample.id === down.id).slice(1);
      const moveIndex = held.findIndex(sample => sample.type === 'pointermove' && sample.x === moved.x && sample.y === moved.y);
      expect(moveIndex, `Missing ${mouseButton}-held pointermove to the distinct snapped position: ${JSON.stringify(held)}`).toBeGreaterThanOrEqual(0);
      expect(held[moveIndex]).toMatchObject({ pointerType: 'mouse', buttons: heldButtons, trusted: true, canvas: true });
      expect(held.some(sample => ['pointerup', 'pointercancel', 'lostpointercapture'].includes(sample.type))).toBe(false);
      expect(await capture(down.id)).toBe(!secondary);
      await geometry(secondary ? start : moved, secondary ? straight : preview);
      expect(await graph(page)).toEqual(before);
      await expect(button('Undo (0)')).toBeDisabled();
      await expect(button('Redo (0)')).toBeDisabled();
    } finally {
      await page.mouse.up({ button: mouseButton });
    }
    const ending = (await inputs(since)).find(sample => sample.id === pointerId && ['pointerup', 'pointercancel'].includes(sample.type));
    if (!secondary || ending?.type === 'pointerup') {
      expect(ending).toMatchObject({ type: 'pointerup', pointerType: 'mouse', button: secondary ? 2 : 0,
        buttons: 0, trusted: true, canvas: true, ...moved });
    }
    if (secondary) console.log(`Symbol secondary drag release: ${ending?.type ?? 'not observed'} after trusted down and held move`);
  };
  await heldDrag('right');
  await page.clock.runFor(301);
  await expect(symbol).toHaveClass('selected');
  await geometry(start, straight);
  expect(await graph(page)).toEqual(before);
  await expect(button('Undo (0)')).toBeDisabled();
  await expect(button('Redo (0)')).toBeDisabled();
  expect(await recovery()).toEqual(settled);

  await heldDrag('left');
  const expected = { ...before, revision: before.revision + 1, sheets: [{
    ...sheet,
    instances: sheet.instances.map(instance => instance.id === source.id
      ? { ...instance, transform: { ...instance.transform, position: moved } } : instance),
    wires: [{ ...wire, waypoints: [{ x: 400, y: 240 }] }],
  }] };
  await expect.poll(() => graph(page)).toEqual(expected);
  await geometry(moved, elbow);
  await expect(button('Undo (1)')).toBeEnabled();
  await expect(button('Redo (0)')).toBeDisabled();
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settled.writes + 1 });
  await button('Undo (1)').click();
  await expect.poll(() => graph(page)).toEqual({ ...before, revision: before.revision + 2 });
  await geometry(start, straight);
  await expect(button('Undo (0)')).toBeDisabled();
  await expect(button('Redo (1)')).toBeEnabled();
});

test('a captured symbol release after Undo removes its target is a no-op', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.symbolUndoRecoveryWrites = 0;
    window.symbolUndoPointers = [];
    window.symbolUndoKeys = [];
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.symbolUndoRecoveryWrites++;
    };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
      document.addEventListener(type, raw => {
        if (!(raw instanceof PointerEvent) || !window.symbolUndoCanvas) return;
        const svg = window.symbolUndoCanvas;
        const target = raw.target instanceof Element ? raw.target : null;
        const matrix = svg.getScreenCTM();
        const point = matrix ? new DOMPoint(raw.clientX, raw.clientY).matrixTransform(matrix.inverse()) : null;
        window.symbolUndoPointers.push({
          type, id: raw.pointerId, pointerType: raw.pointerType, button: raw.button, buttons: raw.buttons, trusted: raw.isTrusted,
          target: target?.closest('[data-instance]')?.getAttribute('data-instance') ?? null,
          canvas: target?.closest('svg[data-canvas]') === svg, outer: target === svg,
          x: point ? Math.round(point.x / 10) * 10 : null, y: point ? Math.round(point.y / 10) * 10 : null,
        });
      }, { capture: true, passive: true });
    }
    document.addEventListener('keydown', event => {
      if (event.key.toLowerCase() !== 'z') return;
      window.symbolUndoKeys.push({ trusted: event.isTrusted, ctrlKey: event.ctrlKey,
        repeat: event.repeat, outer: event.target === window.symbolUndoCanvas });
    }, { capture: true, passive: true });
  }, key);
  const recovery = () => page.evaluate(key => ({ bytes: localStorage.getItem(key), writes: window.symbolUndoRecoveryWrites }), key);
  const fixture = wireRouteFixture();
  const existing = fixture.sheets[0]!.instances.find(item => item.id === 'source')!;
  const survivor = { ...existing, transform: { position: { x: 240, y: 200 }, rotation: 0 as const, mirrorX: false } };
  const sheet = { ...fixture.sheets[0]!, instances: [survivor], junctions: [], wires: [] };
  const before = {
    ...fixture, projectId: 'symbol_drag_target_undo', title: 'Drag target and Undo', sheets: [sheet],
    devices: fixture.devices.filter(device => device.id === survivor.deviceId),
  };
  await open(page);
  await Promise.all([
    page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
      const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel';
      if (expected) await dialog.accept('Discard');
      else await dialog.dismiss();
      expect(expected).toBe(true);
    }),
    page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
      name: 'drag-target-undo.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(before)),
    }),
  ]);
  await expect.poll(() => graph(page)).toEqual(before);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const history = async (undo: number, redo: number) => {
    const undoButton = button(`Undo (${undo})`), redoButton = button(`Redo (${redo})`);
    if (undo) await expect(undoButton).toBeEnabled(); else await expect(undoButton).toBeDisabled();
    if (redo) await expect(redoButton).toBeEnabled(); else await expect(redoButton).toBeDisabled();
  };
  const json = page.getByTestId('project-json');
  await expect(button('New')).toBeEnabled();
  await history(0, 0);
  await page.clock.runFor(301);
  const initialRecovery = await recovery();
  expect(initialRecovery.bytes).toBe(await json.textContent());
  expect(initialRecovery.writes).toBeGreaterThan(0);

  const start = { x: 400, y: 250 }, moved = { x: 450, y: 290 };
  const added = await place(page, 'Lamp', start.x, start.y);
  const placed = await graph(page);
  expect(placed.revision).toBe(before.revision + 1);
  expect(placed.sheets).toEqual([{ ...sheet, instances: [survivor, added].sort((a, b) => a.id < b.id ? -1 : 1) }]);
  expect(placed.devices).toHaveLength(2);
  expect(placed.devices.find(device => device.id === added.deviceId)).toMatchObject({ kind: 'lamp' });
  expect(placed.devices.find(device => device.id === survivor.deviceId)).toEqual(before.devices[0]);
  await history(1, 0);
  await advanced(page);
  await button('Fit page').click();
  await page.getByText('Advanced workspace', { exact: true }).click();
  const selectTool = button('Select / Cancel (Escape)');
  await selectTool.click();
  await expect(selectTool).toHaveAttribute('aria-pressed', 'true');
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: initialRecovery.writes + 1 });

  const canvas = page.locator('svg[data-canvas]');
  const status = page.getByRole('region', { name: 'Drawing workspace', exact: true }).getByRole('status');
  const applied = 'Edit applied as one undo transaction.';
  const symbol = (id: string) => canvas.locator(`[data-instance="${id}"]`);
  await canvas.scrollIntoViewIfNeeded();
  await canvas.evaluate((svg: SVGSVGElement) => { window.symbolUndoCanvas = svg; });
  const screen = (point: { x: number; y: number }) => canvas.evaluate((svg: SVGSVGElement, p) => {
    const matrix = svg.getScreenCTM();
    if (!matrix) throw new Error('No drawing projection');
    const client = new DOMPoint(p.x, p.y).matrixTransform(matrix);
    const x = Math.round(client.x), y = Math.round(client.y);
    const target = document.elementFromPoint(x, y);
    return { x, y, onCanvas: target?.closest('svg[data-canvas]') === svg,
      body: target?.closest('[data-instance]')?.getAttribute('data-instance') ?? null };
  }, point);
  const samples = (since: number) => page.evaluate(since => window.symbolUndoPointers.slice(since), since);
  const capture = (id: number, captured: boolean) => canvas.evaluate((svg, id) => ({
    same: svg === window.symbolUndoCanvas, focused: document.activeElement === svg, captured: svg.hasPointerCapture(id),
  }), id).then(value => expect(value).toEqual({ same: true, focused: true, captured }));
  const transform = (id: string, point: { x: number; y: number }) =>
    expect(symbol(id).locator('..')).toHaveAttribute('transform', `translate(${point.x} ${point.y}) rotate(0) scale(1 1)`);
  const isEnd = (sample: SymbolPointerSample) => ['pointerup', 'pointercancel', 'lostpointercapture'].includes(sample.type);
  const primary = async (id: string, begin: typeof start, end: typeof moved, held: () => Promise<void>) => {
    const origin = await screen(begin);
    expect(origin).toMatchObject({ onCanvas: true, body: id });
    await page.mouse.move(origin.x, origin.y);
    const since = await page.evaluate(() => window.symbolUndoPointers.length);
    let pointerId: number | undefined;
    try {
      await page.mouse.down({ button: 'left' });
      const down = (await samples(since)).find(sample => sample.type === 'pointerdown');
      if (!down) throw new Error('Missing primary pointerdown on symbol body');
      pointerId = down.id;
      expect(down).toMatchObject({ pointerType: 'mouse', button: 0, buttons: 1, trusted: true,
        target: id, canvas: true, outer: false, ...begin });
      await capture(pointerId, true);
      const next = await screen(end);
      expect(next.onCanvas).toBe(true);
      await page.mouse.move(next.x, next.y);
      const motion = (await samples(since)).find(sample => sample.type === 'pointermove' && sample.id === pointerId);
      expect(motion).toMatchObject({ pointerType: 'mouse', buttons: 1, trusted: true, outer: true, ...end });
      await transform(id, end);
      await held();
      await capture(pointerId, true);
      expect((await samples(since)).filter(sample => sample.id === pointerId && isEnd(sample))).toEqual([]);
    } finally {
      await page.mouse.up({ button: 'left' });
    }
    const ending = (await samples(since)).find(sample => sample.id === pointerId && isEnd(sample));
    expect(ending, 'Expected a delivered displaced up on the capturing SVG before any cancellation or capture loss')
      .toMatchObject({ type: 'pointerup', pointerType: 'mouse', button: 0, buttons: 0, trusted: true, outer: true, ...end });
    if (pointerId === undefined) throw new Error('Missing captured pointer ID');
    await capture(pointerId, false);
    return pointerId;
  };

  const undone = { ...before, revision: before.revision + 2 };
  let settledUndo: Awaited<ReturnType<typeof recovery>> | undefined;
  const removedPointerId = await primary(added.id, start, moved, async () => {
    expect(await graph(page)).toEqual(placed);
    await history(1, 0);
    await page.keyboard.press('Control+z');
    expect(await page.evaluate(() => window.symbolUndoKeys)).toEqual([{ trusted: true, ctrlKey: true, repeat: false, outer: true }]);
    await expect.poll(() => graph(page)).toEqual(undone);
    await expect(symbol(added.id)).toHaveCount(0);
    await history(0, 1);
    await expect(status).toHaveText(applied);
    await page.clock.runFor(301);
    settledUndo = await recovery();
    expect(settledUndo).toEqual({ bytes: await json.textContent(), writes: initialRecovery.writes + 2 });
  });
  console.log('Symbol target Undo release: trusted same-ID displaced pointerup on the still-capturing SVG');
  await page.clock.runFor(301);
  await capture(removedPointerId, false);
  expect(pageErrors).toEqual([]);
  expect(await graph(page)).toEqual(undone);
  await expect(symbol(added.id)).toHaveCount(0);
  await expect(status).toHaveText(applied);
  await expect(selectTool).toHaveAttribute('aria-pressed', 'true');
  await history(0, 1);
  expect(await recovery()).toEqual(settledUndo);

  const survivorMoved = { x: 290, y: 240 };
  await primary(survivor.id, survivor.transform.position, survivorMoved, async () => {
    expect(await graph(page)).toEqual(undone);
    await history(0, 1);
  });
  await expect.poll(() => graph(page)).toEqual({ ...undone, revision: undone.revision + 1, sheets: [{
    ...sheet, instances: [{ ...survivor, transform: { ...survivor.transform, position: survivorMoved } }],
  }] });
  await transform(survivor.id, survivorMoved);
  await history(1, 0);
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: initialRecovery.writes + 3 });
  expect(pageErrors).toEqual([]);
});

test('Connect endpoints requires fresh choices after guarded Open even when endpoint IDs are reused', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.connectEndpointRecoveryWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.connectEndpointRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.connectEndpointRecoveryWrites,
  }), key);
  const sheet = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' as const },
    instances: [], wires: [], annotations: [],
    junctions: ['j_a', 'j_b', 'j_c'].map((id, i) => ({ id, position: { x: 100 + 200 * i, y: 100 } })),
  };
  const a: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'draft_a', title: 'Endpoint draft A', revision: 5, devices: [], sheets: [sheet],
  };
  const bSheet = { ...sheet, junctions: sheet.junctions.map((j, i) => ({ ...j, position: { ...j.position, y: i === 0 ? 220 : 260 } })) };
  const b: Project = { ...a, projectId: 'draft_b', title: 'Endpoint draft B', revision: 7, sheets: [bSheet] };

  await open(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const input = page.getByLabel('Open circuit file', { exact: true });
  const status = page.getByTestId('file-status');
  const upload = (bytes: string) => input.setInputFiles({
    name: 'endpoint-draft.circuit.json', mimeType: 'application/json', buffer: Buffer.from(bytes),
  });
  const guardedOpen = async (project: Project, choice: 'Discard' | 'Cancel') => {
    await Promise.all([
      page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
        const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel';
        if (expected) await dialog.accept(choice);
        else await dialog.dismiss();
        expect(expected).toBe(true);
      }),
      upload(JSON.stringify(project)),
    ]);
    await expect(button('New')).toBeEnabled();
  };
  const history = async (undos: number, redos: number) => {
    for (const [action, count] of [['Undo', undos], ['Redo', redos]] as const) {
      const control = button(`${action} (${count})`);
      if (count) await expect(control).toBeEnabled();
      else await expect(control).toBeDisabled();
    }
  };
  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const from = inspector.getByRole('combobox', { name: 'Wire from', exact: true });
  const to = inspector.getByRole('combobox', { name: 'Wire to', exact: true });
  const submit = inspector.getByRole('button', { name: 'Connect endpoints', exact: true });
  const keys = async (control: typeof from, ...strokes: string[]) => {
    await control.focus();
    await expect(control).toBeFocused();
    for (const stroke of strokes) await page.keyboard.press(stroke);
  };
  const expectChoices = async (fromValue: string, toValue: string) => {
    await expect(from).toHaveValue(fromValue);
    await expect(to).toHaveValue(toValue);
  };
  const expectSameEndpointOrder = async () => {
    for (const control of [from, to]) {
      expect(await control.evaluate((select: HTMLSelectElement) => Array.from(select.options, o => o.value).filter(Boolean)))
        .toEqual(['j_a', 'j_b', 'j_c']);
    }
  };

  await reveal(page, 'Explicit wiring');
  await expect(submit).toBeDisabled();
  await guardedOpen(a, 'Discard');
  await expect.poll(() => graph(page)).toEqual(a);
  await reveal(page, 'Explicit wiring');
  await expectSameEndpointOrder();
  await keys(from, 'End', 'ArrowUp');
  await keys(to, 'End');
  await expectChoices('j_b', 'j_c');

  const junction = page.locator('svg[data-canvas] title').filter({ hasText: /^Explicit junction j_a$/ }).locator('..');
  await junction.locator('circle').click();
  await expect(junction).toHaveClass('selected');
  await expectChoices('j_b', 'j_c');
  await reveal(page, 'Page dimensions');
  await page.getByLabel('Page width', { exact: true }).fill('940');
  await keys(button('Apply page'), 'Enter');
  await expect.poll(() => graph(page)).toEqual({ ...a, revision: a.revision + 1, sheets: [{ ...sheet, page: { ...sheet.page, width: 940 } }] });
  await history(1, 0);
  await expectChoices('j_b', 'j_c');
  await button('Undo (1)').click();
  const aAfterUndo = { ...a, revision: b.revision };
  await expect.poll(() => graph(page)).toEqual(aAfterUndo);
  await history(0, 1);
  await expectChoices('j_b', 'j_c');

  await guardedOpen(b, 'Cancel');
  await expect(status).toHaveText('Switch canceled; drawing and history preserved.');
  await history(0, 1);
  expect(await graph(page)).toEqual(aAfterUndo);
  await expectChoices('j_b', 'j_c');
  await upload('{');
  await expect(status).toContainText('File action canceled or failed:');
  await expect(button('New')).toBeEnabled();
  await history(0, 1);
  expect(await graph(page)).toEqual(aAfterUndo);
  await expectChoices('j_b', 'j_c');

  await guardedOpen(b, 'Discard');
  await expect(status).toContainText('Design opened — unconfirmed.');
  await expect.poll(() => graph(page)).toEqual(b);
  await reveal(page, 'Explicit wiring');
  await history(0, 0);
  await expectSameEndpointOrder();
  await expectChoices('', '');
  for (const control of [from, to]) {
    await expect(control.locator('option')).toHaveCount(4);
    await expect(control.locator('option').first()).toHaveText('Choose an endpoint');
    await expect(control.locator('option').first()).toBeEnabled();
  }
  // File transactions can write recovery themselves. Start the submit comparisons after B settles.
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await page.getByTestId('project-json').textContent());
  expect(settled.writes).toBeGreaterThan(0);

  const expectBlocked = async (fromValue: string, toValue: string, missing: typeof from) => {
    await expectChoices(fromValue, toValue);
    await expect(submit).toBeEnabled();
    await keys(submit, 'Enter');
    await expect(missing).toBeFocused();
    expect(await from.evaluate((select: HTMLSelectElement) => select.validity.valueMissing)).toBe(fromValue === '');
    expect(await to.evaluate((select: HTMLSelectElement) => select.validity.valueMissing)).toBe(toValue === '');
    await page.clock.runFor(301);
    await history(0, 0);
    expect(await graph(page)).toEqual(b);
    expect(await recovery()).toEqual(settled);
  };
  await expectBlocked('', '', from);
  await keys(to, 'End');
  await expectBlocked('', 'j_c', from);
  await keys(to, 'Home');
  await keys(from, 'Home', 'ArrowDown');
  await expectBlocked('j_a', '', to);

  await keys(to, 'End');
  await expectChoices('j_a', 'j_c');
  await keys(submit, 'Enter');
  await history(1, 0);
  const connected = await graph(page);
  const [wire] = connected.sheets[0]!.wires;
  expect(wire?.id).toBeTruthy();
  expect(connected).toEqual({ ...b, revision: b.revision + 1, sheets: [{ ...bSheet, wires: [{
    id: wire!.id, from: { kind: 'junction', junctionId: 'j_a' }, to: { kind: 'junction', junctionId: 'j_c' },
    waypoints: [{ x: 500, y: 220 }],
  }] }] });
  await expect(page.locator(`svg[data-canvas] [data-wire="${wire!.id}"] polyline`)).toHaveAttribute('points', '100,220 500,220 500,260');
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await page.getByTestId('project-json').textContent(), writes: settled.writes + 1 });
  await button('Undo (1)').click();
  await history(0, 1);
  expect(await graph(page)).toEqual({ ...b, revision: b.revision + 2 });
  await reveal(page, 'Explicit wiring');
  await expectChoices('j_a', 'j_c');
});

declare global { interface Window { annotationReplacementWrites: number } }

test('guarded document replacement resets only the unplaced annotation text', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.annotationReplacementWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.annotationReplacementWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.annotationReplacementWrites,
  }), key);

  const aNote = { id: 'existing_note', position: { x: 200, y: 180 }, text: 'Applied note in A' };
  const bNote = { id: aNote.id, position: { x: 500, y: 220 }, text: 'Applied note in B' };
  const aDraft = 'Unplaced draft from A';
  const bDraft = 'New deliberate note for B';
  const sheet = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' as const },
    instances: [], wires: [], junctions: [], annotations: [aNote],
  };
  const a: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'annotation_a', title: 'Annotation draft A', revision: 5, devices: [], sheets: [sheet],
  };
  const bSheet = { ...sheet, annotations: [bNote] };
  const b: Project = { ...a, projectId: 'annotation_b', title: 'Annotation draft B', revision: 7, sheets: [bSheet] };

  await open(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const textTool = button('Text tool');
  const selectTool = button('Select / Cancel (Escape)');
  const draft = page.getByLabel('Annotation text', { exact: true });
  const status = page.getByTestId('file-status');
  const json = page.getByTestId('project-json');
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas', exact: true });
  const noteText = (text: string) => canvas.getByText(text, { exact: true });
  const upload = (bytes: string) => page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
    name: 'annotation-draft.circuit.json', mimeType: 'application/json', buffer: Buffer.from(bytes),
  });
  const filesIdle = async () => {
    await expect(button('New')).toBeEnabled();
    await expect(page.locator('.authoring')).not.toHaveAttribute('inert', '');
  };
  const guardedOpen = async (project: Project, choice: 'Discard' | 'Cancel') => {
    await Promise.all([
      page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
        const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel'
          && dialog.message().includes('Unsaved or unconfirmed work');
        if (expected) await dialog.accept(choice);
        else await dialog.dismiss();
        expect(expected).toBe(true);
      }),
      upload(JSON.stringify(project)),
    ]);
    await filesIdle();
  };
  const history = async (undos: number, redos: number) => {
    for (const [action, count] of [['Undo', undos], ['Redo', redos]] as const) {
      const control = button(`${action} (${count})`);
      if (count) await expect(control).toBeEnabled();
      else await expect(control).toBeDisabled();
    }
  };
  const expectTextDraft = async (text: string) => {
    await expect(textTool).toHaveAttribute('aria-pressed', 'true');
    await expect(draft).toHaveValue(text);
  };

  await guardedOpen(a, 'Discard');
  await expect(status).toContainText('Design opened — unconfirmed.');
  await expect.poll(() => graph(page)).toEqual(a);
  await expect(noteText(aNote.text)).toBeVisible();
  await history(0, 0);
  await textTool.click();
  await draft.fill(aDraft);
  await selectTool.click();
  await expect(draft).toHaveCount(0);
  await textTool.click();
  await expectTextDraft(aDraft);
  expect(await graph(page)).toEqual(a);
  await history(0, 0);

  await reveal(page, 'Page dimensions');
  await page.getByLabel('Page width', { exact: true }).fill('940');
  await button('Apply page').click();
  await expect.poll(() => graph(page)).toEqual({ ...a, revision: a.revision + 1, sheets: [{ ...sheet, page: { ...sheet.page, width: 940 } }] });
  await expectTextDraft(aDraft);
  await history(1, 0);
  await button('Undo (1)').click();
  const aBeforeReplacement = { ...a, revision: b.revision };
  await expect.poll(() => graph(page)).toEqual(aBeforeReplacement);
  await expectTextDraft(aDraft);
  await history(0, 1);

  await guardedOpen(b, 'Cancel');
  await expect(status).toHaveText('Switch canceled; drawing and history preserved.');
  expect(await graph(page)).toEqual(aBeforeReplacement);
  await expectTextDraft(aDraft);
  await history(0, 1);
  await upload('{');
  await expect(status).toContainText('File action canceled or failed: Error: MALFORMED_JSON');
  await filesIdle();
  expect(await graph(page)).toEqual(aBeforeReplacement);
  await expectTextDraft(aDraft);
  await history(0, 1);
  await expect(noteText(aNote.text)).toBeVisible();

  await guardedOpen(b, 'Discard');
  await expect(status).toContainText('Design opened — unconfirmed.');
  await expect.poll(() => graph(page)).toEqual(b);
  await history(0, 0);
  await expect(selectTool).toHaveAttribute('aria-pressed', 'true');
  await expect(draft).toHaveCount(0);
  await expect(noteText(aNote.text)).toHaveCount(0);
  await expect(noteText(bNote.text)).toBeVisible();
  // File installs/finalization can legitimately write recovery. Compare only after they settle.
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await json.textContent());
  expect(settled.writes).toBeGreaterThan(0);

  await textTool.click();
  await expectTextDraft('Note');
  await page.clock.runFor(301);
  await history(0, 0);
  expect(await graph(page)).toEqual(b);
  expect(await recovery()).toEqual(settled);

  const point = { x: 300, y: 280 };
  await draft.fill(bDraft);
  await advanced(page);
  await page.getByLabel('Cursor X', { exact: true }).fill(String(point.x));
  await page.getByLabel('Cursor Y', { exact: true }).fill(String(point.y));
  await button('Place at coordinates').click();
  await history(1, 0);
  const placed = await graph(page);
  const annotations = placed.sheets[0]!.annotations;
  const added = annotations.find(note => note.id !== bNote.id);
  expect(added?.id).toBeTruthy();
  expect(annotations).toHaveLength(2);
  expect(annotations).toContainEqual(bNote);
  expect(added).toEqual({ id: added!.id, text: bDraft, position: point });
  expect(placed).toEqual({ ...b, revision: b.revision + 1, sheets: [{ ...bSheet, annotations }] });
  await expect(canvas.locator('text[x="300"][y="280"]')).toHaveText(bDraft);
  await expect(noteText(bNote.text)).toBeVisible();
  await expectTextDraft(bDraft);
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settled.writes + 1 });

  await button('Undo (1)').click();
  await history(0, 1);
  await expect.poll(() => graph(page)).toEqual({ ...b, revision: b.revision + 2 });
  await expect(noteText(bDraft)).toHaveCount(0);
  await expect(noteText(bNote.text)).toBeVisible();
  await expectTextDraft(bDraft);
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settled.writes + 2 });
});

declare global { interface Window { noteCorrectionWrites: number } }

test('correcting one applied note preserves topology, selection and the separate Text placement draft', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.noteCorrectionWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.noteCorrectionWrites++;
    };
  }, key);
  const original = { id: 'note_primary', position: { x: 180, y: 120 }, text: '  Note in A\r\n📝  ' };
  const other = { id: 'note_secondary', position: { x: 300, y: 240 }, text: 'Other applied note' };
  const sheet: Project['sheets'][number] = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' },
    instances: [], junctions: [], annotations: [original, other],
    wires: [{ id: 'feed', from: { kind: 'dangling', position: { x: 100, y: 400 } }, to: { kind: 'dangling', position: { x: 500, y: 400 } }, waypoints: [] }],
  };
  const a: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'text_correction_a', title: 'Text correction A', revision: 5, devices: [], sheets: [sheet],
  };
  const bNote = { ...original, text: 'Applied note in B' };
  const bSheet = { ...sheet, annotations: [bNote, other] };
  const b: Project = { ...a, projectId: 'text_correction_b', title: 'Text correction B', revision: 7, sheets: [bSheet] };

  await open(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const json = page.getByTestId('project-json'), status = page.getByTestId('file-status');
  const inspector = page.getByRole('region', { name: 'Note text', exact: true });
  const correction = inspector.getByRole('textbox', { name: 'New note text', exact: true });
  const edit = inspector.getByRole('button', { name: 'Edit note text', exact: true });
  const apply = inspector.getByRole('button', { name: 'Apply text', exact: true });
  const cancel = inspector.getByRole('button', { name: 'Cancel', exact: true });
  const text = page.getByLabel('Annotation text', { exact: true });
  // The actual Object list orders this fixture as one wire, then the two notes.
  const choosePrimary = button('Text 2'), chooseOther = button('Text 3');
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas', exact: true });
  const renderedPrimary = canvas.locator('text[x="180"][y="120"]');
  const snapshot = (project: Project) => expect.poll(() => graph(page)).toEqual(project);
  const history = async (undos: number, redos: number) => {
    for (const [action, count] of [['Undo', undos], ['Redo', redos]] as const) {
      if (count) await expect(button(`${action} (${count})`)).toBeEnabled();
      else await expect(button(`${action} (${count})`)).toBeDisabled();
    }
  };
  const guardedOpen = async (project: Project, choice: 'Discard' | 'Cancel') => {
    await Promise.all([
      page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
        const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel' && dialog.message().includes('Unsaved or unconfirmed work');
        if (expected) await dialog.accept(choice);
        else await dialog.dismiss();
        expect(expected).toBe(true);
      }),
      page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
        name: 'text-correction.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
      }),
    ]);
    await expect(button('New')).toBeEnabled();
    await expect(page.locator('.authoring')).not.toHaveAttribute('inert', '');
  };
  const settled = async () => {
    await page.clock.runFor(301);
    const value = await page.evaluate(key => ({ bytes: localStorage.getItem(key), writes: window.noteCorrectionWrites }), key);
    expect(value.bytes).toBe(await json.textContent());
    return value;
  };

  await guardedOpen(a, 'Discard'); await snapshot(a);
  await revealObjects(page);
  const aKey = await settled();
  const placementA = 'Separate unplaced text for A';
  await button('Text tool').click(); await text.fill(placementA);
  await choosePrimary.click(); await expect(choosePrimary).toHaveAttribute('aria-pressed', 'true');
  await edit.click();
  // The textarea displays normalized line endings, but untouched Apply must not rewrite them.
  await expect(correction).toHaveValue(original.text.replace(/\r\n/g, '\n'));
  await apply.click(); await expect(correction).toHaveCount(0);
  await expect(page.getByText('Note text unchanged. No edit applied.', { exact: true })).toBeVisible();
  await edit.click(); await correction.fill('x'.repeat(4097)); await apply.click();
  await expect(page.getByText('Edit rejected; design and history preserved. See diagnostics.', { exact: true })).toBeVisible();
  await expect(correction).toHaveValue('x'.repeat(4097));
  await correction.fill('discard this correction'); await cancel.click(); await expect(correction).toHaveCount(0);
  await edit.click(); await correction.fill('must not retarget'); await chooseOther.click();
  await expect(correction).toHaveCount(0);
  // Return before opening or canceling any other draft: hiding a stale draft is not enough.
  await choosePrimary.click(); await expect(correction).toHaveCount(0);
  await edit.click(); await expect(correction).toHaveValue(original.text.replace(/\r\n/g, '\n')); await cancel.click();
  await chooseOther.click(); await edit.click(); await expect(correction).toHaveValue(other.text); await cancel.click();
  await choosePrimary.click();
  const otherCheckbox = page.getByRole('checkbox', { name: 'Select Text 3', exact: true });
  await otherCheckbox.check(); await expect(edit).toHaveCount(0);
  await otherCheckbox.uncheck(); await expect(edit).toBeVisible();
  await button('Text tool').click(); await expect(text).toHaveValue(placementA);
  await snapshot(a); await history(0, 0); expect(await settled()).toEqual(aKey);

  await edit.click(); await correction.fill('stale after Page edit');
  await reveal(page, 'Page dimensions');
  await page.getByLabel('Page width', { exact: true }).fill('950');
  await button('Apply page').click(); await history(1, 0); await expect(correction).toHaveCount(0);
  await button('Undo (1)').click(); await history(0, 1);
  const aAtSwitch = { ...a, revision: b.revision };
  await snapshot(aAtSwitch);
  await edit.click(); await correction.fill('stale after canceled file action');
  await guardedOpen(b, 'Cancel'); await expect(status).toHaveText('Switch canceled; drawing and history preserved.');
  await expect(correction).toHaveCount(0); await snapshot(aAtSwitch); await history(0, 1);
  await expect(text).toHaveValue(placementA);
  await edit.click(); await correction.fill('must not cross into B');
  await guardedOpen(b, 'Discard'); await snapshot(b); await history(0, 0);
  await expect(inspector).toHaveCount(0); await expect(text).toHaveCount(0);
  await expect(renderedPrimary).toHaveText(bNote.text);
  // Replacement and file finalization may legitimately write; start the oracle after they settle.
  const bKey = await settled();
  const placementB = 'Separate unplaced text for B';
  await button('Text tool').click(); await expect(text).toHaveValue('Note'); await text.fill(placementB);
  await choosePrimary.click(); await edit.click(); await expect(correction).toHaveValue(bNote.text);
  const literal = '  <tspan data-note-probe="literal">Text & 📝</tspan>  ';
  await correction.fill(literal); await apply.click(); await expect(correction).toHaveCount(0);
  const corrected = { ...b, revision: b.revision + 1, sheets: [{ ...bSheet, annotations: [{ ...bNote, text: literal }, other] }] };
  await snapshot(corrected); await history(1, 0);
  expect(await renderedPrimary.textContent()).toBe(literal);
  await expect(canvas.locator('[data-note-probe]')).toHaveCount(0);
  await expect(choosePrimary).toHaveAttribute('aria-pressed', 'true');
  await button('Text tool').click(); await expect(text).toHaveValue(placementB);
  expect(await settled()).toEqual({ bytes: await json.textContent(), writes: bKey.writes + 1 });
  await button('Undo (1)').click(); await history(0, 1);
  await snapshot({ ...b, revision: b.revision + 2 });
  await expect(renderedPrimary).toHaveText(bNote.text);
  await expect(choosePrimary).toHaveAttribute('aria-pressed', 'true');
  await expect(text).toHaveValue(placementB);
  expect(await settled()).toEqual({ bytes: await json.textContent(), writes: bKey.writes + 2 });
});

type CursorInputEvent = { type: string; trusted: boolean; target: boolean };
declare global {
  interface Window { cursorNoteWrites: number; cursorInputEvents: CursorInputEvent[] }
}

test('incomplete cursor refuses stored Text placements and resyncs on concrete movement', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  const text = 'Deliberate zero-axis note';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.addInitScript(key => {
    window.cursorNoteWrites = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.cursorNoteWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({ bytes: localStorage.getItem(key), writes: window.cursorNoteWrites }), key);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const canvas = page.locator('svg[data-canvas]');
  const textTool = button('Text tool'), draft = page.getByLabel('Annotation text', { exact: true });
  const coordinatePlace = button('Place at coordinates');
  const x = page.getByLabel('Cursor X', { exact: true }), y = page.getByLabel('Cursor Y', { exact: true });
  const hint = page.getByText('Enter both cursor coordinates, or move the canvas cursor.', { exact: true });
  const preview = (x: number, y: number) => canvas.locator(`g[pointer-events="none"] > circle[cx="${x}"][cy="${y}"][r="12"]`);
  const json = page.getByTestId('project-json');
  const activate = async (control: typeof canvas, key = 'Enter') => {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press(key);
  };

  await open(page);
  await advanced(page);
  await textTool.click();
  await draft.fill(text);
  await x.fill('120'); await y.fill('160');
  await expect(preview(120, 160)).toBeVisible();
  await page.clock.runFor(301);
  const before = await graph(page), sheet = before.sheets[0]!, baseline = await recovery();
  expect(sheet.annotations).toEqual([]);
  const unchanged = async () => {
    await page.clock.runFor(301);
    await expect(button('Undo (0)')).toBeDisabled();
    await expect(button('Redo (0)')).toBeDisabled();
    expect(await graph(page)).toEqual(before);
    expect(await recovery()).toEqual(baseline);
    await expect(textTool).toHaveAttribute('aria-pressed', 'true');
    await expect(draft).toHaveValue(text);
  };
  const blankX = async () => {
    await expect(x).toHaveValue('');
    await expect(y).toHaveValue('160');
    await expect(preview(120, 160)).toBeVisible();
    await expect(hint).toBeVisible();
  };

  await x.fill('');
  await expect(coordinatePlace).toBeEnabled();
  await activate(coordinatePlace); await unchanged(); await blankX();
  await canvas.evaluate(node => {
    window.cursorInputEvents = [];
    node.addEventListener('keydown', event => {
      if (event instanceof KeyboardEvent && ['Enter', 'ArrowRight'].includes(event.key)) window.cursorInputEvents.push({
        type: event.key, trusted: event.isTrusted && !event.repeat,
        target: event.target === node && document.activeElement === node,
      });
    });
    node.addEventListener('pointermove', event => {
      if (event instanceof PointerEvent) window.cursorInputEvents.push({
        type: event.type, trusted: event.isTrusted, target: event.target instanceof SVGRectElement && event.target.parentNode === node,
      });
    });
  });
  const events = () => page.evaluate(() => window.cursorInputEvents);
  const receipt = (type: string) => ({ type, trusted: true, target: true });
  await activate(canvas);
  expect(await events()).toEqual([receipt('Enter')]);
  await unchanged(); await blankX();
  await activate(canvas, 'ArrowRight');
  expect(await events()).toEqual([receipt('Enter'), receipt('ArrowRight')]);
  await expect(x).toHaveValue('130'); await expect(y).toHaveValue('160');
  await expect(preview(130, 160)).toBeVisible();
  await expect(hint).toHaveCount(0);

  const screen = (x: number, y: number) => canvas.evaluate((svg, point) => {
    if (!(svg instanceof SVGSVGElement)) throw new Error('Expected the outer SVG');
    const matrix = svg.getScreenCTM();
    if (!matrix) throw new Error('Expected a real drawable projection');
    const at = new DOMPoint(point.x, point.y).matrixTransform(matrix);
    const target = document.elementFromPoint(at.x, at.y);
    return { x: at.x, y: at.y, background: target instanceof SVGRectElement && target.parentNode === svg };
  }, { x, y });
  await x.fill('130.5');
  await expect(x).toHaveValue('130.5');
  await expect(preview(130.5, 160)).toBeVisible();
  await y.fill('');
  await expect(y).toHaveValue('');
  await expect(preview(130.5, 160)).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  const concrete = await screen(340, 220);
  expect(concrete.background).toBe(true);
  await page.evaluate(() => { window.cursorInputEvents = []; });
  await page.mouse.move(concrete.x, concrete.y);
  expect(await events()).toEqual([receipt('pointermove')]);
  await expect(x).toHaveValue('340'); await expect(y).toHaveValue('220');
  await expect(preview(340, 220)).toBeVisible();
  await expect(hint).toHaveCount(0);
  await unchanged();
  await x.fill('0');
  await expect(preview(0, 220)).toBeVisible();
  await activate(coordinatePlace);
  await expect(button('Undo (1)')).toBeEnabled();
  await expect(button('Redo (0)')).toBeDisabled();
  const after = await graph(page), notes = after.sheets[0]!.annotations;
  expect(notes).toHaveLength(1);
  expect(notes[0]!.id).not.toBe('');
  expect(after).toEqual({ ...before, revision: before.revision + 1, sheets: [{
    ...sheet, annotations: [{ id: notes[0]!.id, text, position: { x: 0, y: 220 } }],
  }] });
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: baseline.writes + 1 });
  await activate(button('Undo (1)'));
  await expect(button('Undo (0)')).toBeDisabled();
  await expect(button('Redo (1)')).toBeEnabled();
  expect(await graph(page)).toEqual({ ...before, revision: before.revision + 2 });
  await expect(draft).toHaveValue(text);
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: baseline.writes + 2 });
});

test('exact symbol movement requires both coordinates but accepts explicit zero and undoes exactly', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.symbolMoveRecoveryWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.symbolMoveRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.symbolMoveRecoveryWrites,
  }), key);
  const lamp = {
    id: 'lamp', definition: { id: 'core.lamp', version: 1 }, variant: 'default', deviceId: 'indicator', parameters: {},
    transform: { position: { x: 120, y: 140 }, rotation: 90, mirrorX: true },
    label: 'Indicator', markings: { showDeviceName: true, showLabel: true, showTerminals: true, terminalLabels: { p1: 'IN' } },
  } satisfies Project['sheets'][number]['instances'][number];
  const wire = {
    id: 'lead', from: { kind: 'port', instanceId: lamp.id, portId: 'p1' },
    to: { kind: 'dangling', position: { x: 300, y: 160 } }, waypoints: [],
  } satisfies Project['sheets'][number]['wires'][number];
  const sheet = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' },
    instances: [lamp], junctions: [], wires: [wire], annotations: [],
  } satisfies Project['sheets'][number];
  const before: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'symbol_coordinates', title: 'Indicator position', revision: 7,
    devices: [{ id: 'indicator', name: 'H1', kind: 'lamp', parameters: { color: 'amber' }, initial: {} }], sheets: [sheet],
  };
  await open(page);
  await Promise.all([
    page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
      const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel';
      if (expected) await dialog.accept('Discard');
      else await dialog.dismiss();
      expect(expected).toBe(true);
    }),
    page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
      name: 'symbol-coordinates.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(before)),
    }),
  ]);
  await expect.poll(() => graph(page)).toEqual(before);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('New')).toBeEnabled();
  await revealObjects(page);
  const activate = async (control: ReturnType<typeof button>) => {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('Enter');
  };
  const object = button('H1 · Lamp');
  const selected = page.locator(`svg[data-canvas] [data-instance="${lamp.id}"]`);
  const expectSelected = async () => {
    await expect(object).toHaveAttribute('aria-pressed', 'true');
    await expect(selected).toHaveClass('selected');
  };
  await activate(object);
  await expectSelected();
  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  await activate(inspector.getByText('Exact symbol position', { exact: true }));
  const x = inspector.getByRole('spinbutton', { name: 'Symbol X', exact: true });
  const y = inspector.getByRole('spinbutton', { name: 'Symbol Y', exact: true });
  const submit = inspector.getByRole('button', { name: 'Move to position', exact: true });
  await expect(x).toHaveValue('120');
  await expect(y).toHaveValue('140');
  await expect(submit).toBeEnabled();
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await page.getByTestId('project-json').textContent());
  expect(settled.writes).toBeGreaterThan(0);

  for (const [xValue, yValue, missing] of [['', '140', x], ['120', '', y]] as const) {
    await x.fill(xValue);
    await y.fill(yValue);
    await activate(submit);
    await expect(missing).toBeFocused();
    expect(await x.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(xValue === '');
    expect(await y.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(yValue === '');
    await page.clock.runFor(301);
    await expectSelected();
    await expect(button('Undo (0)')).toBeDisabled();
    await expect(button('Redo (0)')).toBeDisabled();
    expect(await graph(page)).toEqual(before);
    expect(await recovery()).toEqual(settled);
  }

  await x.fill('0');
  await y.fill('0');
  await activate(submit);
  await expect(button('Undo (1)')).toBeEnabled();
  await expect(button('Redo (0)')).toBeDisabled();
  await expectSelected();
  expect(await graph(page)).toEqual({ ...before, revision: before.revision + 1, sheets: [{
    ...sheet, instances: [{ ...lamp, transform: { ...lamp.transform, position: { x: 0, y: 0 } } }],
    wires: [{ ...wire, waypoints: [{ x: 300, y: 20 }] }],
  }] });
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({
    bytes: await page.getByTestId('project-json').textContent(), writes: settled.writes + 1,
  });

  await button('Undo (1)').click();
  await expect(button('Undo (0)')).toBeDisabled();
  await expect(button('Redo (1)')).toBeEnabled();
  expect(await graph(page)).toEqual({ ...before, revision: before.revision + 2 });
});
