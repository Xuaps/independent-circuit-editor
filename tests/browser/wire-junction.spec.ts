import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { Point, Project } from '../../src/core/domain/types';
import { expectedDetour, horizontalDetour, horizontalRouteWire, routeWire, wireRouteFixture } from '../fixtures/wire-route';
import { advanced, graph, node, open, reveal, revealObjects } from './helpers/authoring';

type WireSecondaryPress = { target: string | null; pointerType: string; button: number; buttons: number; trusted: boolean };
declare global {
  interface Window {
    wireSplitRecoveryWrites: number;
    wireStartRecoveryWrites: number;
    wireSecondaryRecoveryWrites: number;
    wireSecondaryPresses: WireSecondaryPress[];
  }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const canvas = (page: Page) => page.locator('svg[data-canvas]');
const original = () => expectedDetour(wireRouteFixture(), horizontalRouteWire, horizontalDetour);
async function openFile(page: Page, buffer: Buffer) {
  await Promise.all([
    page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
      const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel';
      if (expected) await dialog.accept('Discard');
      else await dialog.dismiss();
      expect(expected).toBe(true);
    }),
    page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
      name: 'wire-junction.circuit.json', mimeType: 'application/json', buffer,
    }),
  ]);
}
async function openCircuit(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = original();
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();
  return before;
}
async function screenPoint(page: Page, point: Point) {
  return canvas(page).evaluate((element, p) => {
    const matrix = (element as SVGSVGElement).getScreenCTM()!;
    const screen = new DOMPoint(p.x, p.y).matrixTransform(matrix);
    const x = Math.round(screen.x), y = Math.round(screen.y);
    const drawing = new DOMPoint(x, y).matrixTransform(matrix.inverse());
    const target = document.elementFromPoint(x, y);
    return { x, y, projectedX: Math.round(drawing.x), inside: target?.closest('svg[data-canvas]') === element,
      port: target?.closest('[data-port]')?.getAttribute('data-port') ?? null,
      wire: target instanceof SVGPolylineElement ? target.closest('[data-wire]')?.getAttribute('data-wire') : null };
  }, point);
}
async function doubleAt(page: Page, point: Point) {
  const { x, y } = await screenPoint(page, point);
  await page.mouse.dblclick(x, y);
}
async function expectUnchanged(page: Page, design: Project) {
  await expect(button(page, 'Undo (0)')).toBeDisabled();
  expect(await graph(page)).toEqual(design);
}

test('mouse double-click splits a zoomed detour once; saved halves conduct without joining the crossing', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
  const before = await openCircuit(page);
  await button(page, 'Zoom in').click();
  const at = { x: 253, y: 230 }, screen = await screenPoint(page, at);
  expect(screen.wire).toBe(horizontalRouteWire);
  expect(screen.projectedX % 10).not.toBe(0);
  await page.mouse.click(screen.x, screen.y);
  await expect(canvas(page).locator(`[data-wire="${horizontalRouteWire}"]`)).toHaveClass('selected');
  await expectUnchanged(page, before);

  await page.mouse.dblclick(screen.x, screen.y);
  await expect(button(page, 'Undo (1)')).toBeEnabled();
  await expect(canvas(page)).toBeFocused();
  await expect(page.getByRole('region', { name: 'Drawing workspace' }).getByRole('status')).toHaveText('Edit applied as one undo transaction.');

  const after = await graph(page), sheet = before.sheets[0]!, wire = routeWire(before, horizontalRouteWire);
  const added = after.sheets[0]!.junctions.filter(node => !sheet.junctions.some(old => old.id === node.id));
  const tail = after.sheets[0]!.wires.filter(w => !sheet.wires.some(old => old.id === w.id));
  expect(added).toHaveLength(1);
  expect(tail).toHaveLength(1);
  const node = { kind: 'junction', junctionId: added[0]!.id } as const;
  const point = { x: screen.projectedX, y: at.y };
  expect(after).toEqual({ ...before, revision: before.revision + 1, sheets: [{ ...sheet,
    junctions: [...sheet.junctions, { id: node.junctionId, position: point }],
    wires: [{ ...wire, to: node, waypoints: [horizontalDetour[0]] }, ...sheet.wires.slice(1),
      { id: tail[0]!.id, from: node, to: wire.to, waypoints: [horizontalDetour[1]] }],
  }] });
  await expect(canvas(page).locator('g.selected > title')).toHaveText(`Explicit junction ${node.junctionId}`);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 5_000 }),
    button(page, 'Download copy').click(),
  ]);
  expect(await download.failure()).toBeNull();
  const bytes = await readFile(await download.path());
  expect(JSON.parse(bytes.toString('utf8'))).toEqual(after);

  // The new explicit node must not split either half again on a subsequent double-click.
  await doubleAt(page, point);
  expect(await graph(page)).toEqual(after);
  await button(page, 'Undo (1)').click();
  const restored = { ...before, revision: before.revision + 2 };
  await expectUnchanged(page, restored);
  await openFile(page, bytes);
  await expect.poll(() => graph(page)).toEqual(after);

  const [worker] = await Promise.all([
    page.waitForEvent('worker', { timeout: 5_000 }), button(page, 'Run').click(),
  ]);
  expect(worker.url()).toContain('worker');
  const sim = page.getByRole('region', { name: 'Simulation', exact: true });
  await expect(sim.getByRole('heading', { name: 'Simulation — Running' })).toBeVisible();
  await sim.getByText('Live values and electrical details', { exact: true }).click();
  const nets = sim.getByRole('heading', { name: 'Electrical inspection', exact: true }).locator('xpath=following-sibling::ul[1]').getByRole('button');
  const feed = nets.filter({ hasText: new RegExp(` · wires a_feed, ${tail[0]!.id}$`) });
  await expect(feed).toContainText('positive · terminals');
  await expect(nets.filter({ hasText: / · wires b_crossing$/ })).toContainText('floating · terminals');
  const lit = sim.locator('[data-observable="lamp/lit"]'), spare = sim.locator('[data-observable="spare/lit"]');
  await expect(lit).toHaveText(/lit: false$/);
  await sim.getByRole('button', { name: 'Hold Request (NO)', exact: true }).focus();
  await page.keyboard.down(' ');
  try {
    await expect(lit).toHaveText(/lit: true$/);
    await expect(spare).toHaveText(/lit: false$/);
  } finally { await page.keyboard.up(' '); }
  await expect(lit).toHaveText(/lit: false$/);
  await doubleAt(page, { x: 260, y: 230 });
  expect(await graph(page)).toEqual(after);
  await button(page, 'Stop simulation').click();
  await expectUnchanged(page, after);
});

test('ambiguous and ineligible double-clicks do not edit; numeric Split only remains keyboard accessible', async ({ page }) => {
  const before = await openCircuit(page);
  const tool = page.getByRole('region', { name: 'Drawing workspace', exact: true }).locator('.drawing-status > span');
  const empty = await screenPoint(page, { x: 250, y: 270 });
  expect(empty).toMatchObject({ inside: true, wire: null, port: null });
  await expect(tool).toHaveText(/^Tool: select ·/);
  await page.mouse.dblclick(empty.x, empty.y);
  await expectUnchanged(page, before);
  for (const point of [{ x: 300, y: 230 }, { x: 365, y: 230 }, { x: 180, y: 230 }]) {
    await doubleAt(page, point);
    await expectUnchanged(page, before);
  }

  // An endpoint can arm ordinary wiring, but must not split that wire or the next clear leg.
  const endpoint = await screenPoint(page, { x: 460, y: 200 });
  expect(endpoint.port).toBe('switch/p1');
  await page.mouse.dblclick(endpoint.x, endpoint.y);
  await expectUnchanged(page, before);
  await expect(tool).toHaveText(/^Tool: wire ·/);
  const pendingStart = canvas(page).locator('polyline[stroke-dasharray="5 3"]');
  await expect(pendingStart).toHaveCount(1);
  const clear = await screenPoint(page, { x: 253, y: 230 });
  expect(clear.wire).toBe(horizontalRouteWire);
  await page.mouse.dblclick(clear.x, clear.y);
  await expectUnchanged(page, before);
  await expect(tool).toHaveText(/^Tool: select ·/);
  await expect(pendingStart).toHaveCount(0);

  // Choosing W is distinct from having a terminal already selected as a start.
  await button(page, 'Wire (W)').click();
  await expect(tool).toHaveText(/^Tool: wire ·/);
  await expect(pendingStart).toHaveCount(0);
  await page.mouse.dblclick(clear.x, clear.y);
  await expectUnchanged(page, before);
  await expect(tool).toHaveText(/^Tool: select ·/);

  // Target a clear leg with a route preview open; no edit even though both clicks hit.
  const cross = await screenPoint(page, { x: 300, y: 180 });
  expect(cross.wire).toBe('b_crossing');
  await page.mouse.click(cross.x, cross.y);
  await button(page, 'Edit route').click();
  await expect(page.getByText('Route preview — not saved', { exact: true })).toBeVisible();
  await doubleAt(page, { x: 300, y: 180 });
  await expectUnchanged(page, before);
  await button(page, 'Cancel').click();

  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  await inspector.getByLabel('Split X', { exact: true }).fill('300');
  await inspector.getByLabel('Split Y', { exact: true }).fill('180');
  await expect(inspector.getByLabel('Optional branch from terminal')).toHaveValue('');
  await button(page, 'Split / join explicitly').focus();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Undo (1)')).toBeEnabled();
  const after = await graph(page);
  expect(after.sheets[0]!.junctions).toContainEqual({ id: expect.any(String), position: { x: 300, y: 180 } });
  expect(routeWire(after, horizontalRouteWire)).toEqual(routeWire(before, horizontalRouteWire));
});

test('explicit wire split requires both coordinates but accepts zero and undoes exactly', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.wireSplitRecoveryWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.wireSplitRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.wireSplitRecoveryWrites,
  }), key);
  const history = async (undo: number, redo: number) => {
    for (const [action, depth] of [['Undo', undo], ['Redo', redo]] as const) {
      const control = button(page, `${action} (${depth})`);
      if (depth) await expect(control).toBeEnabled();
      else await expect(control).toBeDisabled();
    }
  };

  const wire = {
    id: 'original', waypoints: [],
    from: { kind: 'dangling', position: { x: -80, y: 0 } },
    to: { kind: 'dangling', position: { x: 240, y: 0 } },
  } as const;
  const before: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'split_coordinates', title: 'Wire split coordinates', revision: 7, devices: [],
    sheets: [{
      id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' },
      instances: [], junctions: [], wires: [wire], annotations: [],
    }],
  };
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();
  await revealObjects(page);
  await button(page, 'Wire 1').click();
  await expect(button(page, 'Wire 1')).toHaveAttribute('aria-pressed', 'true');
  await history(0, 0);
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await page.getByTestId('project-json').textContent());
  expect(settled.writes).toBeGreaterThan(0);

  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const x = inspector.getByRole('spinbutton', { name: 'Split X', exact: true });
  const y = inspector.getByRole('spinbutton', { name: 'Split Y', exact: true });
  const submit = inspector.getByRole('button', { name: 'Split / join explicitly', exact: true });
  await expect(inspector.getByRole('combobox', { name: 'Optional branch from terminal', exact: true })).toHaveValue('');
  const submitByKeyboard = async () => {
    await submit.focus();
    await expect(submit).toBeFocused();
    await page.keyboard.press('Enter');
  };
  // The old coercion would put both attempted points strictly inside the same wire.
  for (const [xValue, yValue, missing] of [['', '0', x], ['80', '', y]] as const) {
    await x.fill(xValue);
    await y.fill(yValue);
    await submitByKeyboard();
    await expect(missing).toBeFocused();
    expect(await missing.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
    await page.clock.runFor(301);
    expect(await graph(page)).toEqual(before);
    await history(0, 0);
    expect(await recovery()).toEqual(settled);
  }

  await x.fill('0');
  await y.fill('0');
  await submitByKeyboard();
  await history(1, 0);
  const after = await graph(page), sheet = before.sheets[0]!, split = after.sheets[0]!;
  expect(split.junctions).toHaveLength(1);
  const node = { kind: 'junction', junctionId: split.junctions[0]!.id } as const;
  const tail = split.wires.find(half => half.id !== wire.id);
  expect(tail).toBeDefined();
  const halves = [{ ...wire, to: node }, { id: tail!.id, from: node, to: wire.to, waypoints: [] }];
  halves.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  expect(after).toEqual({ ...before, revision: before.revision + 1, sheets: [{
    ...sheet, junctions: [{ id: node.junctionId, position: { x: 0, y: 0 } }], wires: halves,
  }] });
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({
    bytes: await page.getByTestId('project-json').textContent(), writes: settled.writes + 1,
  });

  await button(page, 'Undo (1)').click();
  await history(0, 1);
  expect(await graph(page)).toEqual({ ...before, revision: before.revision + 2 });
});

test('incomplete cursor keeps a dangling start and does not seed a new Split draft', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.addInitScript(key => {
    window.wireSplitRecoveryWrites = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.wireSplitRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({ bytes: localStorage.getItem(key), writes: window.wireSplitRecoveryWrites }), key);
  const history = async (undo: number, redo: number) => {
    for (const [action, depth] of [['Undo', undo], ['Redo', redo]] as const) {
      const control = button(page, `${action} (${depth})`);
      if (depth) await expect(control).toBeEnabled();
      else await expect(control).toBeDisabled();
    }
  };
  const dangling = (x: number, y: number) => ({ kind: 'dangling' as const, position: { x, y } });
  // Both the coerced (0,160) and the frozen (120,160) are legal dangling ends
  // and strictly inside the first wire, so planner refusal cannot hide either error.
  const a = { id: 'a', from: dangling(-80, 160), to: dangling(520, 160), waypoints: [] };
  const b = { id: 'b', from: dangling(180, 360), to: dangling(520, 360), waypoints: [] };
  const sheet: Project['sheets'][number] = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' },
    instances: [], junctions: [{ id: 'branch', position: { x: 300, y: 260 } }], wires: [a, b], annotations: [],
  };
  const before: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'cursor_wire', title: 'Cursor wire fixture', revision: 7, devices: [], sheets: [sheet],
  };
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();
  await revealObjects(page); await advanced(page);
  await reveal(page, 'Explicit wiring'); await reveal(page, 'Terminal / junction actions');
  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const start = inspector.getByRole('button', { name: 'Junction 1 (300,260) · explicit node', exact: true });
  const finish = inspector.getByRole('button', { name: 'Finish dangling at cursor', exact: true });
  const cursorX = page.getByLabel('Cursor X', { exact: true }), cursorY = page.getByLabel('Cursor Y', { exact: true });
  const splitX = inspector.getByLabel('Split X', { exact: true }), splitY = inspector.getByLabel('Split Y', { exact: true });
  const branch = inspector.getByRole('combobox', { name: 'Optional branch from terminal', exact: true });
  const submit = inspector.getByRole('button', { name: 'Split / join explicitly', exact: true });
  const wireTool = page.getByRole('navigation', { name: 'Drawing tools', exact: true }).getByRole('button', { name: 'Wire (W)', exact: true });
  const json = page.getByTestId('project-json');
  const activate = async (control: typeof start) => {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('Enter');
  };
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await json.textContent());
  expect(settled.writes).toBeGreaterThan(0);

  await cursorX.fill('120'); await cursorY.fill('160');
  await activate(start);
  await expect(start).toHaveAttribute('aria-pressed', 'true');
  await cursorX.fill('');
  await expect(finish).toBeEnabled();
  await activate(finish);
  await page.clock.runFor(301);
  expect(await graph(page)).toEqual(before);
  expect(await recovery()).toEqual(settled);
  await history(0, 0);
  await expect(cursorX).toHaveValue('');
  await expect(start).toHaveAttribute('aria-pressed', 'true');
  await expect(wireTool).toHaveAttribute('aria-pressed', 'true');
  await expect(canvas(page).locator('g[pointer-events="none"] > polyline')).toHaveAttribute('points', '300,260 120,260 120,160');

  await cursorX.fill('0');
  await activate(finish);
  await history(1, 0);
  await expect(start).toHaveAttribute('aria-pressed', 'false');
  const after = await graph(page);
  const added = after.sheets[0]!.wires.filter(w => w.id !== a.id && w.id !== b.id);
  expect(added).toHaveLength(1);
  const wires = [...sheet.wires, { id: added[0]!.id, from: { kind: 'junction' as const, junctionId: 'branch' },
    to: dangling(0, 160), waypoints: [{ x: 0, y: 260 }] }].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  expect(after).toEqual({ ...before, revision: before.revision + 1, sheets: [{ ...sheet, wires }] });
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settled.writes + 1 });
  await activate(button(page, 'Undo (1)'));
  await history(0, 1);
  const undone = { ...before, revision: before.revision + 2 };
  expect(await graph(page)).toEqual(undone);
  await page.clock.runFor(301);
  const undoRecovery = await recovery();
  expect(undoRecovery).toEqual({ bytes: await json.textContent(), writes: settled.writes + 2 });

  // Selection consumes the Wire tool by design. Start a newly mounted Split only
  // now, after independently witnessing the still-armed refused Finish.
  await expect(splitX).toHaveCount(0);
  await cursorX.fill('120'); await cursorX.fill('');
  await activate(button(page, 'Wire 1'));
  await expect(splitX).toHaveValue(''); await expect(splitY).toHaveValue('');
  await activate(submit);
  await expect(splitX).toBeFocused();
  expect(await splitX.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  expect(await splitY.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await page.clock.runFor(301);
  expect(await graph(page)).toEqual(undone);
  expect(await recovery()).toEqual(undoRecovery);
  await history(0, 1);

  await splitX.fill('120'); await splitY.fill('160'); await branch.selectOption('branch');
  await cursorX.fill('170'); await cursorY.fill(''); await cursorY.fill('230');
  await expect(splitX).toHaveValue('120'); await expect(splitY).toHaveValue('160');
  await expect(branch).toHaveValue('branch');
  await activate(button(page, 'Wire 2'));
  await expect(splitX).toHaveValue(''); await expect(splitY).toHaveValue(''); await expect(branch).toHaveValue('');
  await page.clock.runFor(301);
  expect(await graph(page)).toEqual(undone);
  expect(await recovery()).toEqual(undoRecovery);
  await history(0, 1);
});

test('changing the selected wire clears only its unsubmitted split coordinates and branch', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.wireSplitRecoveryWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.wireSplitRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.wireSplitRecoveryWrites,
  }), key);
  const dangling = (x: number, y: number) => ({ kind: 'dangling' as const, position: { x, y } });
  // (300,200) is strictly inside both unjoined wires; (300,250) belongs only to B.
  const a = { id: 'a', from: dangling(100, 200), to: dangling(500, 200), waypoints: [] };
  const b = { id: 'b', from: dangling(300, 100), to: dangling(300, 400), waypoints: [] };
  const sheet = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' as const },
    instances: [], junctions: [{ id: 'branch', position: { x: 600, y: 200 } }], wires: [a, b], annotations: [],
  };
  const before: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'split_target', title: 'Wire split target', revision: 7, devices: [], sheets: [sheet],
  };
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();
  await revealObjects(page);
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await page.getByTestId('project-json').textContent());
  expect(settled.writes).toBeGreaterThan(0);

  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const x = inspector.getByRole('spinbutton', { name: 'Split X', exact: true });
  const y = inspector.getByRole('spinbutton', { name: 'Split Y', exact: true });
  const branch = inspector.getByRole('combobox', { name: 'Optional branch from terminal', exact: true });
  const submit = inspector.getByRole('button', { name: 'Split / join explicitly', exact: true });
  const activate = async (control: ReturnType<typeof button>) => {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('Enter');
  };
  const select = async (name: string) => {
    const control = button(page, name);
    await activate(control);
    await expect(control).toHaveAttribute('aria-pressed', 'true');
    await expect(control).toBeFocused();
    await expect(inspector.getByRole('heading', { name, exact: true })).toBeVisible();
  };
  const expectDraft = async (xValue: string, yValue: string, branchValue: string) => {
    await expect(x).toHaveValue(xValue);
    await expect(y).toHaveValue(yValue);
    await expect(branch).toHaveValue(branchValue);
  };

  await select('Wire 1');
  await expectDraft('100', '100', '');
  await x.fill('300');
  await y.fill('200');
  await branch.selectOption('branch');
  await select('Wire 1');
  await expectDraft('300', '200', 'branch');
  await select('Wire 2');
  await expectDraft('', '', '');
  await activate(submit);
  await expect(x).toBeFocused();
  expect(await x.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  expect(await y.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await page.clock.runFor(301);
  await expectUnchanged(page, before);
  await expect(button(page, 'Redo (0)')).toBeDisabled();
  expect(await recovery()).toEqual(settled);

  await select('Wire 1');
  await expectDraft('', '', '');
  await select('Wire 2');
  await expectDraft('', '', '');
  await x.fill('300');
  await y.fill('250');
  await activate(submit);
  await expect(button(page, 'Undo (1)')).toBeEnabled();
  await expect(button(page, 'Redo (0)')).toBeDisabled();
  const after = await graph(page);
  const result = after.sheets[0]!;
  const junction = result.junctions.find(item => item.id !== 'branch');
  const tail = result.wires.find(item => item.id !== a.id && item.id !== b.id);
  expect(junction).toBeDefined();
  expect(tail).toBeDefined();
  const node = { kind: 'junction', junctionId: junction!.id } as const;
  expect(after).toEqual({ ...before, revision: before.revision + 1, sheets: [{
    ...sheet,
    junctions: [...sheet.junctions, { id: node.junctionId, position: { x: 300, y: 250 } }],
    wires: [a, { ...b, to: node }, { id: tail!.id, from: node, to: b.to, waypoints: [] }],
  }] });
  await button(page, 'Undo (1)').click();
  await expectUnchanged(page, { ...before, revision: before.revision + 2 });
  await expect(button(page, 'Redo (1)')).toBeEnabled();
});

test('joining a selected wire requires fresh choices after switching wires', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.wireSplitRecoveryWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.wireSplitRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.wireSplitRecoveryWrites,
  }), key);
  const dangling = (x: number, y: number) => ({ kind: 'dangling' as const, position: { x, y } });
  const a = { id: 'a', from: dangling(100, 100), to: dangling(300, 100), waypoints: [] };
  const b = { id: 'b', from: dangling(100, 250), to: dangling(300, 250), waypoints: [] };
  const sheet = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' as const },
    instances: [], wires: [a, b], annotations: [],
    junctions: [{ id: 'target_a', position: { x: 480, y: 100 } }, { id: 'target_b', position: { x: 560, y: 250 } }],
  };
  const before: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'join_target', title: 'Wire join target', revision: 7, devices: [], sheets: [sheet],
  };
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();
  await revealObjects(page);
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await page.getByTestId('project-json').textContent());
  expect(settled.writes).toBeGreaterThan(0);

  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const side = inspector.getByRole('combobox', { name: 'Wire end', exact: true });
  const endpoint = inspector.getByRole('combobox', { name: 'Join endpoint', exact: true });
  const submit = inspector.getByRole('button', { name: 'Join selected wire end', exact: true });
  const activate = async (control: ReturnType<typeof button>) => {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('Enter');
  };
  const select = async (name: string) => {
    const control = button(page, name);
    await activate(control);
    await expect(control).toHaveAttribute('aria-pressed', 'true');
    await expect(control).toBeFocused();
    await expect(inspector.getByRole('heading', { name, exact: true })).toBeVisible();
  };
  const expectChoices = async (sideValue: string, endpointValue: string) => {
    await expect(side).toHaveValue(sideValue);
    await expect(endpoint).toHaveValue(endpointValue);
  };

  await select('Wire 1');
  await expectChoices('', '');
  await side.selectOption('to');
  await endpoint.selectOption('target_a');
  await select('Wire 1');
  await expectChoices('to', 'target_a');
  await select('Wire 2');
  await expectChoices('', '');
  await expect(submit).toBeEnabled();

  // An old draft could legally reroute B.to to target_a with a horizontal-first elbow.
  for (const [sideValue, endpointValue, missing] of [['', '', side], ['', 'target_b', side], ['to', '', endpoint]] as const) {
    await side.selectOption(sideValue);
    await endpoint.selectOption(endpointValue);
    await activate(submit);
    await expect(missing).toBeFocused();
    expect(await side.evaluate((input: HTMLSelectElement) => input.validity.valueMissing)).toBe(sideValue === '');
    expect(await endpoint.evaluate((input: HTMLSelectElement) => input.validity.valueMissing)).toBe(endpointValue === '');
    await page.clock.runFor(301);
    await expectUnchanged(page, before);
    await expect(button(page, 'Redo (0)')).toBeDisabled();
    expect(await recovery()).toEqual(settled);
  }

  await select('Wire 1');
  await expectChoices('', '');
  await select('Wire 2');
  await expectChoices('', '');
  await side.selectOption('to');
  await endpoint.selectOption('target_b');
  await activate(submit);
  await expect(button(page, 'Undo (1)')).toBeEnabled();
  await expect(button(page, 'Redo (0)')).toBeDisabled();
  expect(await graph(page)).toEqual({ ...before, revision: before.revision + 1, sheets: [{
    ...sheet, wires: [a, { ...b, to: { kind: 'junction', junctionId: 'target_b' } }],
  }] });
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({
    bytes: await page.getByTestId('project-json').textContent(), writes: settled.writes + 1,
  });

  await button(page, 'Undo (1)').click();
  await expectUnchanged(page, { ...before, revision: before.revision + 2 });
  await expect(button(page, 'Redo (1)')).toBeEnabled();
});

test('junction replacement requires both coordinates but accepts explicit zero and undoes exactly', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.wireSplitRecoveryWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.wireSplitRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.wireSplitRecoveryWrites,
  }), key);
  const dangling = (x: number, y: number) => ({ kind: 'dangling' as const, position: { x, y } });
  const original = { id: 'node', position: { x: 120, y: 140 } };
  const attached = { kind: 'junction', junctionId: original.id } as const;
  const incoming = { id: 'incoming', from: dangling(-80, 140), to: attached, waypoints: [] };
  const outgoing = { id: 'outgoing', from: attached, to: dangling(120, 260), waypoints: [] };
  const unrelated = { id: 'unrelated', from: dangling(300, 360), to: dangling(460, 360), waypoints: [] };
  const sheet = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' as const },
    instances: [], junctions: [original], wires: [incoming, outgoing, unrelated], annotations: [],
  };
  const before: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'junction_coordinates', title: 'Junction replacement coordinates', revision: 7, devices: [], sheets: [sheet],
  };
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();
  await revealObjects(page);

  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const junction = button(page, 'Junction 1');
  const activate = async (control: ReturnType<typeof button>) => {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('Enter');
  };
  const expectSelected = async (id: string) => {
    await expect(junction).toHaveAttribute('aria-pressed', 'true');
    await expect(inspector.getByText(id, { exact: true })).toBeVisible();
  };
  await activate(junction);
  await expectSelected(original.id);
  const x = inspector.getByRole('spinbutton', { name: 'Junction X', exact: true });
  const y = inspector.getByRole('spinbutton', { name: 'Junction Y', exact: true });
  const submit = inspector.getByRole('button', { name: 'Replace junction at position', exact: true });
  await expect(x).toHaveValue('120');
  await expect(y).toHaveValue('140');
  await expect(submit).toBeEnabled();
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await page.getByTestId('project-json').textContent());
  expect(settled.writes).toBeGreaterThan(0);

  // Turning either omitted axis into zero would produce a legal but unintended relocation.
  for (const [xValue, yValue, missing] of [['', '140', x], ['120', '', y]] as const) {
    await x.fill(xValue);
    await y.fill(yValue);
    await activate(submit);
    await expect(missing).toBeFocused();
    expect(await x.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(xValue === '');
    expect(await y.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(yValue === '');
    await page.clock.runFor(301);
    await expectSelected(original.id);
    await expectUnchanged(page, before);
    await expect(button(page, 'Redo (0)')).toBeDisabled();
    expect(await recovery()).toEqual(settled);
  }

  await x.fill('0');
  await y.fill('0');
  await activate(submit);
  await expect(button(page, 'Undo (1)')).toBeEnabled();
  await expect(button(page, 'Redo (0)')).toBeDisabled();
  const after = await graph(page);
  const [replacement] = after.sheets[0]!.junctions;
  expect(replacement).toBeDefined();
  expect(replacement!.id).not.toBe(original.id);
  await expectSelected(replacement!.id);
  const moved = { kind: 'junction', junctionId: replacement!.id } as const;
  expect(after).toEqual({ ...before, revision: before.revision + 1, sheets: [{
    ...sheet, junctions: [{ id: replacement!.id, position: { x: 0, y: 0 } }],
    wires: [
      { ...incoming, to: moved, waypoints: [{ x: 0, y: 140 }] },
      { ...outgoing, from: moved, waypoints: [{ x: 120, y: 0 }] },
      unrelated,
    ],
  }] });
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({
    bytes: await page.getByTestId('project-json').textContent(), writes: settled.writes + 1,
  });

  await button(page, 'Undo (1)').click();
  await expectUnchanged(page, { ...before, revision: before.revision + 2 });
  await expect(button(page, 'Redo (1)')).toBeEnabled();
});

test('direct junction selection reseeds only the replacement coordinates from the selected junction', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.wireSplitRecoveryWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.wireSplitRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.wireSplitRecoveryWrites,
  }), key);
  const dangling = (x: number, y: number) => ({ kind: 'dangling' as const, position: { x, y } });
  const a = { id: 'a', position: { x: 120, y: 140 } }, b = { id: 'b', position: { x: 420, y: 240 } };
  const end = (junctionId: string) => ({ kind: 'junction' as const, junctionId });
  const aIn = { id: 'a_in', from: dangling(-80, 140), to: end(a.id), waypoints: [] };
  const aOut = { id: 'a_out', from: end(a.id), to: dangling(120, 260), waypoints: [] };
  const bIn = { id: 'b_in', from: dangling(340, 240), to: end(b.id), waypoints: [] };
  const bOut = { id: 'b_out', from: end(b.id), to: dangling(420, 360), waypoints: [] };
  const unrelated = { id: 'unrelated', from: dangling(650, 400), to: dangling(760, 400), waypoints: [] };
  const sheet = {
    id: 'sheet', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' as const },
    instances: [], junctions: [a, b], wires: [aIn, aOut, bIn, bOut, unrelated], annotations: [],
  };
  const before: Project = {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'junction_target', title: 'Junction replacement target', revision: 7, devices: [], sheets: [sheet],
  };
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();
  await revealObjects(page);
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await page.getByTestId('project-json').textContent());
  expect(settled.writes).toBeGreaterThan(0);

  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const x = inspector.getByRole('spinbutton', { name: 'Junction X', exact: true });
  const y = inspector.getByRole('spinbutton', { name: 'Junction Y', exact: true });
  const submit = inspector.getByRole('button', { name: 'Replace junction at position', exact: true });
  const activate = async (control: ReturnType<typeof button>) => {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('Enter');
  };
  const select = async (number: number, id: string) => {
    const control = button(page, `Junction ${number}`);
    await activate(control);
    await expect(control).toBeFocused();
    await expect(control).toHaveAttribute('aria-pressed', 'true');
    await expect(inspector.getByText(id, { exact: true })).toBeVisible();
  };
  const expectValues = async (xValue: string, yValue: string) => {
    await expect(x).toHaveValue(xValue);
    await expect(y).toHaveValue(yValue);
  };

  await select(1, a.id);
  await expectValues('120', '140');
  const mountedX = await x.elementHandle(), mountedY = await y.elementHandle();
  try {
    if (!mountedX || !mountedY) throw new Error('Expected both mounted junction coordinate inputs');
    await x.fill('200');
    await y.fill('180');
    await select(1, a.id);
    await expectValues('200', '180');
    // Those valid dirty coordinates could otherwise be submitted with B's ID.
    await select(2, b.id);
    await expectValues('420', '240');
    expect(await x.evaluate((control, mounted) => control === mounted, mountedX)).toBe(true);
    expect(await y.evaluate((control, mounted) => control === mounted, mountedY)).toBe(true);
    await select(1, a.id);
    await expectValues('120', '140');
    await select(2, b.id);
    await expectValues('420', '240');
    await expect(submit).toBeEnabled();
    await page.clock.runFor(301);
    await expectUnchanged(page, before);
    await expect(button(page, 'Redo (0)')).toBeDisabled();
    expect(await recovery()).toEqual(settled);
  } finally {
    await mountedX?.dispose();
    await mountedY?.dispose();
  }

  await y.fill('280');
  await activate(submit);
  await expect(button(page, 'Undo (1)')).toBeEnabled();
  await expect(button(page, 'Redo (0)')).toBeDisabled();
  const after = await graph(page);
  const replacement = after.sheets[0]!.junctions.find(junction => junction.id !== a.id && junction.id !== b.id);
  expect(replacement).toBeDefined();
  await expect(inspector.getByText(replacement!.id, { exact: true })).toBeVisible();
  await expectValues('420', '280');
  const junctions = [a, { id: replacement!.id, position: { x: 420, y: 280 } }]
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  expect(after).toEqual({ ...before, revision: before.revision + 1, sheets: [{
    ...sheet, junctions, wires: [
      aIn, aOut, { ...bIn, to: end(replacement!.id), waypoints: [{ x: 420, y: 240 }] },
      { ...bOut, from: end(replacement!.id) }, unrelated,
    ],
  }] });
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({
    bytes: await page.getByTestId('project-json').textContent(), writes: settled.writes + 1,
  });

  await button(page, 'Undo (1)').click();
  await expectUnchanged(page, { ...before, revision: before.revision + 2 });
  await expect(button(page, 'Redo (1)')).toBeEnabled();
});

test('Undo drops a removed Wire start without rearming it on Redo', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.wireStartRecoveryWrites = 0;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.wireStartRecoveryWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({ bytes: localStorage.getItem(key), writes: window.wireStartRecoveryWrites }), key);
  const json = page.getByTestId('project-json');
  const base = wireRouteFixture();
  const sheet = {
    ...base.sheets[0]!, junctions: [], wires: [],
    instances: base.sheets[0]!.instances.filter(i => i.id === 'source' || i.id === 'lamp').map(i => ({
      ...i, transform: { ...i.transform, position: i.id === 'source' ? { x: 100, y: 230 } : { x: 420, y: 200 }, rotation: 0 as const },
    })),
  };
  const before = {
    ...base, projectId: 'wire_start_undo', title: 'Wire start through Undo', sheets: [sheet],
    devices: base.devices.filter(d => d.id === 'source_device' || d.id === 'lamp_device'),
  };
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();

  const drawing = page.getByRole('region', { name: 'Drawing workspace', exact: true });
  const status = drawing.getByRole('status');
  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const history = page.getByRole('navigation', { name: 'History', exact: true });
  const undo = (n: number) => history.getByRole('button', { name: `Undo (${n})`, exact: true });
  const redo = (n: number) => history.getByRole('button', { name: `Redo (${n})`, exact: true });
  const keys = async (control: ReturnType<typeof button>) => {
    await control.focus();
    await expect(control).toBeFocused();
    await page.keyboard.press('Enter');
  };
  const wireTool = drawing.getByRole('button', { name: 'Wire (W)', exact: true });
  const preview = canvas(page).locator('polyline[stroke-dasharray="5 3"]');
  const actions = inspector.getByText('Terminal / junction actions', { exact: true }).locator('..');
  const finish = actions.getByRole('button', { name: 'Finish dangling at cursor', exact: true });
  const sourceAction = actions.getByRole('button', { name: /^Supply .+ \(plus\) \[source\] · 0 wires$/ });
  const applied = 'Edit applied as one undo transaction.';
  const started = 'Wire start selected. Choose another explicit terminal/junction or a dangling point.';
  const noStart = async () => {
    await expect(wireTool).toHaveAttribute('aria-pressed', 'true');
    await expect(finish).toBeDisabled();
    await expect(actions.getByRole('button', { pressed: true })).toHaveCount(0);
    await expect(preview).toHaveCount(0);
  };

  const point = { x: 250, y: 300 };
  const junctionId = await node(page, point.x, point.y);
  const withJunction = { ...before, revision: before.revision + 1, sheets: [{ ...sheet, junctions: [{ id: junctionId, position: point }] }] };
  expect(await graph(page)).toEqual(withJunction);
  const junction = canvas(page).locator('title').filter({ hasText: new RegExp(`^Explicit junction ${junctionId}$`) }).locator('..');
  const junctionAction = actions.getByRole('button', { name: 'Junction 1 (250,300) · explicit node', exact: true });
  await reveal(page, 'Explicit wiring');
  await reveal(page, 'Terminal / junction actions');
  await reveal(page, 'Page dimensions');
  await advanced(page);
  await wireTool.click();
  await junction.locator('circle').click();
  await expect(status).toHaveText(started);
  const cursorX = inspector.getByRole('spinbutton', { name: 'Cursor X', exact: true });
  const cursorY = inspector.getByRole('spinbutton', { name: 'Cursor Y', exact: true });
  const x = await cursorX.inputValue(), y = await cursorY.inputValue();
  const sameCursor = async () => {
    await expect(cursorX).toHaveValue(x);
    await expect(cursorY).toHaveValue(y);
  };
  const expectJunctionStart = async () => {
    await expect(junction).toHaveClass('selected');
    await expect(wireTool).toHaveAttribute('aria-pressed', 'true');
    await expect(junctionAction).toHaveAttribute('aria-pressed', 'true');
    await expect(finish).toBeEnabled();
    await expect(preview).toHaveAttribute('points', `250,300 ${x},300 ${x},${y}`);
    await sameCursor();
  };
  await expectJunctionStart();

  await inspector.getByRole('spinbutton', { name: 'Page width', exact: true }).fill('940');
  await keys(inspector.getByRole('button', { name: 'Apply page', exact: true }));
  await expect.poll(() => graph(page)).toEqual({ ...withJunction, revision: before.revision + 2, sheets: [{
    ...withJunction.sheets[0]!, page: { ...sheet.page, width: 940 },
  }] });
  await expectJunctionStart();
  await keys(undo(2));
  await expect.poll(() => graph(page)).toEqual({ ...withJunction, revision: before.revision + 3 });
  await expect(undo(1)).toBeFocused();
  await expect(redo(1)).toBeEnabled();
  await expect(status).toHaveText(applied);
  await expectJunctionStart();

  await keys(undo(1));
  await expect.poll(() => graph(page)).toEqual({ ...before, revision: before.revision + 4 });
  await expect(junction).toHaveCount(0);
  await expect(status).toHaveText(applied);
  await noStart();
  await sameCursor();
  await keys(redo(2));
  await expect.poll(() => graph(page)).toEqual({ ...withJunction, revision: before.revision + 5 });
  await expect(junction).toHaveClass('selected');
  await expect(redo(1)).toBeFocused();
  await expect(junctionAction).toHaveAttribute('aria-pressed', 'false');
  await expect(status).toHaveText(applied);
  await noStart();
  await sameCursor();
  await keys(undo(1));
  const preWire = { ...before, revision: before.revision + 6 };
  await expect.poll(() => graph(page)).toEqual(preWire);
  await expect(junction).toHaveCount(0);
  await expect(status).toHaveText(applied);
  await noStart();
  await sameCursor();

  // Settle the history write before measuring the first terminal, which is only a draft.
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await json.textContent());
  expect(settled.writes).toBeGreaterThan(0);
  await canvas(page).locator('[data-port="source/plus"]').click();
  await expect(status).toHaveText(started);
  await expect(sourceAction).toHaveAttribute('aria-pressed', 'true');
  await expect(finish).toBeEnabled();
  await expect(preview).toHaveAttribute('points', /^100,200 /);
  await expect(wireTool).toHaveAttribute('aria-pressed', 'true');
  await page.clock.runFor(301);
  await expect(undo(0)).toBeDisabled();
  await expect(redo(2)).toBeEnabled();
  expect(await graph(page)).toEqual(preWire);
  expect(await recovery()).toEqual(settled);

  await canvas(page).locator('[data-port="lamp/p1"]').click();
  await expect(undo(1)).toBeEnabled();
  await expect(redo(0)).toBeDisabled();
  await expect(status).toHaveText(applied);
  await noStart();
  const after = await graph(page);
  const [wire] = after.sheets[0]!.wires;
  expect(wire?.id).toBeTruthy();
  expect(after).toEqual({ ...preWire, revision: preWire.revision + 1, sheets: [{ ...sheet, wires: [{
    id: wire!.id, from: { kind: 'port', instanceId: 'source', portId: 'plus' }, to: { kind: 'port', instanceId: 'lamp', portId: 'p1' }, waypoints: [],
  }] }] });
  await expect(canvas(page).locator(`[data-wire="${wire!.id}"] polyline`)).toHaveAttribute('points', '100,200 400,200');
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settled.writes + 1 });
  await keys(undo(1));
  await expect.poll(() => graph(page)).toEqual({ ...preWire, revision: preWire.revision + 2 });
  await expect(undo(0)).toBeDisabled();
  await expect(redo(1)).toBeEnabled();
  await expect(wireTool).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toHaveCount(0);
});

test('secondary mouse presses on drawn ports and junctions do not start or finish a wire', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    window.wireSecondaryRecoveryWrites = 0;
    window.wireSecondaryPresses = [];
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.wireSecondaryRecoveryWrites++;
    };
    document.addEventListener('pointerdown', event => {
      const target = event.target;
      if (event.button !== 2 || !(target instanceof SVGCircleElement) || !target.closest('svg[data-canvas]')) return;
      window.wireSecondaryPresses.push({
        target: target.getAttribute('data-port') ?? target.parentElement?.querySelector('title')?.textContent ?? null,
        pointerType: event.pointerType, button: event.button, buttons: event.buttons, trusted: event.isTrusted,
      });
    }, { capture: true, passive: true });
  }, key);
  const recovery = () => page.evaluate(key => ({ bytes: localStorage.getItem(key), writes: window.wireSecondaryRecoveryWrites }), key);
  const json = page.getByTestId('project-json');
  const base = wireRouteFixture();
  const sheet = {
    ...base.sheets[0]!, junctions: [{ id: 'alternate', position: { x: 250, y: 280 } }], wires: [],
    instances: base.sheets[0]!.instances.filter(i => i.id === 'source' || i.id === 'lamp').map(i => ({
      ...i, transform: { ...i.transform, position: i.id === 'source' ? { x: 100, y: 230 } : { x: 420, y: 200 }, rotation: 0 as const },
    })),
  };
  const before = {
    ...base, projectId: 'wire_secondary_endpoint', title: 'Wire endpoint activation', sheets: [sheet],
    devices: base.devices.filter(d => d.id === 'source_device' || d.id === 'lamp_device'),
  };
  await open(page);
  await openFile(page, Buffer.from(JSON.stringify(before)));
  await expect.poll(() => graph(page)).toEqual(before);
  await expect(button(page, 'New')).toBeEnabled();
  await reveal(page, 'Explicit wiring');
  await reveal(page, 'Terminal / junction actions');

  const drawing = page.getByRole('region', { name: 'Drawing workspace', exact: true });
  const status = drawing.getByRole('status');
  const selectTool = drawing.getByRole('button', { name: 'Select / Cancel (Escape)', exact: true });
  const wireTool = drawing.getByRole('button', { name: 'Wire (W)', exact: true });
  const preview = canvas(page).locator('polyline[stroke-dasharray="5 3"]');
  const actions = page.getByText('Terminal / junction actions', { exact: true }).locator('..');
  const finish = actions.getByRole('button', { name: 'Finish dangling at cursor', exact: true });
  const sourceAction = actions.getByRole('button', { name: /^Supply .+ \(plus\) \[source\] · 0 wires$/ });
  const junctionAction = actions.getByRole('button', { name: 'Junction 1 (250,280) · explicit node', exact: true });
  const lamp = canvas(page).locator('circle[data-port="lamp/p1"]');
  const junctionTitle = 'Explicit junction alternate';
  const junction = canvas(page).locator('title').filter({ hasText: /^Explicit junction alternate$/ }).locator('..').locator('circle');
  const started = 'Wire start selected. Choose another explicit terminal/junction or a dangling point.';
  const noStart = async () => {
    await expect(finish).toBeDisabled();
    await expect(preview).toHaveCount(0);
    await expect(actions.getByRole('button', { pressed: true })).toHaveCount(0);
  };
  const expectSourceStart = async () => {
    await expect(status).toHaveText(started);
    await expect(wireTool).toHaveAttribute('aria-pressed', 'true');
    await expect(sourceAction).toHaveAttribute('aria-pressed', 'true');
    await expect(finish).toBeEnabled();
    // Pointer movement may move the cursor leg; only the start must stay put.
    await expect(preview).toHaveAttribute('points', /^100,200 /);
  };
  await expectUnchanged(page, before);
  await expect(button(page, 'Redo (0)')).toBeDisabled();
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await json.textContent());
  expect(settled.writes).toBeGreaterThan(0);

  const observed: WireSecondaryPress[] = [];
  const rightPress = async (circle: typeof lamp, target: string, expectDraft: () => Promise<void>) => {
    await circle.scrollIntoViewIfNeeded();
    const box = await circle.boundingBox();
    if (!box) throw new Error(`Missing drawn endpoint ${target}`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down({ button: 'right' });
    try {
      observed.push({ target, pointerType: 'mouse', button: 2, buttons: 2, trusted: true });
      expect(await page.evaluate(() => window.wireSecondaryPresses)).toEqual(observed);
      await expectDraft();
    } finally {
      await page.mouse.up({ button: 'right' });
    }
    await page.clock.runFor(301);
    await expectDraft();
    await expect(canvas(page).locator('g.selected')).toHaveCount(0);
    await expectUnchanged(page, before);
    await expect(button(page, 'Redo (0)')).toBeDisabled();
    expect(await recovery()).toEqual(settled);
  };
  const idleDraft = (tool: typeof wireTool, cue: string) => async () => {
    await expect(tool).toHaveAttribute('aria-pressed', 'true');
    await expect(status).toHaveText(cue);
    await noStart();
  };

  await rightPress(lamp, 'lamp/p1', idleDraft(selectTool, await status.innerText()));
  await wireTool.click();
  await rightPress(junction, junctionTitle, idleDraft(wireTool, await status.innerText()));
  await canvas(page).locator('circle[data-port="source/plus"]').click();
  await expectSourceStart();
  await rightPress(lamp, 'lamp/p1', expectSourceStart);
  await rightPress(junction, junctionTitle, expectSourceStart);

  await lamp.click();
  await expect(button(page, 'Undo (1)')).toBeEnabled();
  await expect(button(page, 'Redo (0)')).toBeDisabled();
  await expect(wireTool).toHaveAttribute('aria-pressed', 'true');
  await noStart();
  const after = await graph(page);
  const [wire] = after.sheets[0]!.wires;
  expect(wire?.id).toBeTruthy();
  expect(after).toEqual({ ...before, revision: before.revision + 1, sheets: [{ ...sheet, wires: [{
    id: wire!.id, from: { kind: 'port', instanceId: 'source', portId: 'plus' }, to: { kind: 'port', instanceId: 'lamp', portId: 'p1' }, waypoints: [],
  }] }] });
  await expect(canvas(page).locator(`[data-wire="${wire!.id}"] polyline`)).toHaveAttribute('points', '100,200 400,200');
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settled.writes + 1 });
  await button(page, 'Undo (1)').click();
  const undone = { ...before, revision: before.revision + 2 };
  await expectUnchanged(page, undone);
  await expect(button(page, 'Redo (1)')).toBeEnabled();
  await expect(wireTool).toHaveAttribute('aria-pressed', 'true');

  await reveal(page, 'Explicit wiring');
  await reveal(page, 'Terminal / junction actions');
  await junctionAction.focus();
  await expect(junctionAction).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText(started);
  await expect(junctionAction).toHaveAttribute('aria-pressed', 'true');
  await expect(finish).toBeEnabled();
  await expectUnchanged(page, undone);
});
