import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { Point, Project } from '../../src/core/domain/types';
import { expectedDetour, horizontalDetour, horizontalRouteWire, routeWire, wireRouteFixture } from '../fixtures/wire-route';
import { graph, open } from './helpers/authoring';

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
