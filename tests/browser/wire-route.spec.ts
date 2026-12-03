import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Point, Project } from '../../src/core/domain/types';
import { expectedDetour, horizontalDetour, horizontalRouteWire, verticalDetour, verticalRouteWire, wireRouteFixture } from '../fixtures/wire-route';
import { graph, open, reveal, revealObjects } from './helpers/authoring';

declare global {
  interface Window {
    wireRouteSavedText?: string;
    finishWireRouteOpen?: () => void;
    wireRoutePointers?: { type: string; pointerId: number; pointerType: string; trusted: boolean; target: string }[];
  }
}

const recoveryKey = 'independent-circuit:recovery:v1';
const canvas = (page: Page) => page.getByRole('img', { name: 'Circuit drawing canvas', exact: true });
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector and wiring' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const editRoute = (page: Page) => inspector(page).getByRole('button', { name: 'Edit route', exact: true });
const applyRoute = (page: Page) => button(page, 'Apply route');
const unsavedPreview = (page: Page) => page.getByText('Route preview — not saved', { exact: true });
const readRecovery = (page: Page) => page.evaluate(key => localStorage.getItem(key), recoveryKey);

async function upload(page: Page, text: string, project: Project) {
  await page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
    name: 'wire-route.circuit.json', mimeType: 'application/json', buffer: Buffer.from(text),
  });
  await expect.poll(() => graph(page)).toEqual(project);
  await expect(button(page, 'New')).toBeEnabled();
}

async function loadFixture(page: Page) {
  const project = wireRouteFixture();
  await open(page);
  page.once('dialog', async dialog => { await dialog.accept('Discard'); });
  await upload(page, JSON.stringify(project), project);
  await revealObjects(page);
  await history(page, 0, 0);
  return project;
}

async function history(page: Page, undo: number, redo: number) {
  for (const [action, count] of [['Undo', undo], ['Redo', redo]] as const) {
    const control = button(page, `${action} (${count})`);
    if (count) await expect(control).toBeEnabled();
    else await expect(control).toBeDisabled();
  }
}

async function keyActivate(control: Locator, page: Page) {
  await control.focus();
  await expect(control).toBeFocused();
  await page.keyboard.press('Enter');
}

// Convert SVG design coordinates to actual CSS pointer coordinates, independently of the editor's inverse transform and snap.
async function clientPoint(page: Page, point: Point): Promise<Point> {
  return canvas(page).evaluate((element, { x, y }) => {
    if (!(element instanceof SVGSVGElement)) throw new Error('Missing SVG drawing');
    const ctm = element.getScreenCTM();
    if (!ctm) throw new Error('Drawing has no screen transform');
    return { x: ctm.a * x + ctm.c * y + ctm.e, y: ctm.b * x + ctm.d * y + ctm.f };
  }, point);
}

async function clickDrawing(page: Page, point: Point) {
  await canvas(page).scrollIntoViewIfNeeded();
  const { x, y } = await clientPoint(page, point);
  await page.mouse.click(x, y);
}

async function dragHorizontalSpan(page: Page) {
  await canvas(page).scrollIntoViewIfNeeded();
  const start = await clientPoint(page, { x: 320, y: 200 });
  const end = await clientPoint(page, { x: 360, y: 227 }); // Ignore parallel motion, snap +27 to +30.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.mouse.up();
}

async function beginRoute(page: Page, wireNumber: number) {
  await expect(editRoute(page), 'The selected straight wire offers Explicit wiring → Edit route').toBeVisible();
  await keyActivate(editRoute(page), page);
  await expect(page.getByText(`Wire ${wireNumber} · route preview`, { exact: true })).toBeVisible();
  await expect(unsavedPreview(page)).toBeVisible();
  await expect(applyRoute(page)).toBeDisabled();
}

async function expectNoRouteAction(page: Page, name: string) {
  const nonInert = button(page, name).and(page.locator(':not([inert], [inert] *)'));
  await expect.poll(async () => {
    for (const control of await nonInert.all()) {
      if (await control.isVisible() && await control.isEnabled()) return true;
    }
    return false;
  }, { message: `${name} is not actionable` }).toBe(false);
}

async function saveAsProject(page: Page, expected: Project): Promise<string> {
  const savedText = () => page.evaluate(() => window.wireRouteSavedText ?? '');
  await button(page, 'Save').click();
  await expect.poll(async () => JSON.parse(await savedText() || 'null')).toEqual(expected);
  await expect(page.getByTestId('file-status')).toContainText('Last successful native save: wire-route.circuit.json');
  await expect(button(page, 'Save')).toBeEnabled();
  return savedText();
}

const horizontalGhost = [{ x: 180, y: 200 }, ...horizontalDetour, { x: 460, y: 200 }];
const verticalRightGhost = [{ x: 300, y: 270 }, { x: 310, y: 270 }, { x: 310, y: 150 }, { x: 300, y: 150 }];

// Measure dashed stroke coverage of each expected leg in the drawing's user coordinates.
// Multiple SVG shapes and local/ancestor transforms may contribute to the same preview.
function dashedCoverage(page: Page, points: readonly Point[]) {
  return canvas(page).evaluate((svg, route) => {
    if (!(svg instanceof SVGSVGElement)) throw new Error('Missing SVG drawing');
    const drawing = svg.getScreenCTM()?.inverse();
    if (!drawing) throw new Error('Drawing has no screen transform');
    const pixel = document.createElement('canvas').getContext('2d')!;
    const tolerance = 0.75;
    const legs = route.slice(1).map((end, i) => {
      const start = route[i]!, along = start.x === end.x ? 'y' : 'x', across = along === 'x' ? 'y' : 'x';
      return { along, across, fixed: start[across], low: Math.min(start[along], end[along]), high: Math.max(start[along], end[along]), intervals: [] as [number, number][] } as const;
    });
    for (const shape of svg.querySelectorAll('*')) {
      if (!(shape instanceof SVGGeometryElement) || shape.closest('defs, symbol, clipPath, mask, marker, pattern')) continue;
      const style = getComputedStyle(shape);
      const dashes = style.strokeDasharray.split(/[,\s]+/).map(value => parseFloat(value));
      const pattern = dashes.length % 2 ? [...dashes, ...dashes] : dashes;
      if (!pattern.some((size, i) => i % 2 === 0 && size > 0) || !pattern.some((size, i) => i % 2 === 1 && size > 0)) continue;
      if (style.stroke === 'none' || !(parseFloat(style.strokeWidth) > 0) || !(parseFloat(style.strokeOpacity) > 0)) continue;
      let visible = true;
      for (let node: Element | null = shape; node; node = node.parentElement) {
        const computed = getComputedStyle(node);
        if (computed.display === 'none' || computed.visibility !== 'visible' || Number(computed.opacity) === 0) { visible = false; break; }
      }
      if (!visible) continue;
      // Ask the browser to resolve CSS color alpha without relying on a selected color or a screenshot.
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = 'transparent';
      pixel.fillStyle = style.stroke;
      pixel.fillRect(0, 0, 1, 1);
      if (!pixel.getImageData(0, 0, 1, 1).data[3]) continue;
      const screen = shape.getScreenCTM(), length = shape.getTotalLength();
      if (!screen || !length) continue;
      const matrix = drawing.multiply(screen);
      const scale = Math.hypot(matrix.a, matrix.b) + Math.hypot(matrix.c, matrix.d);
      const steps = Math.max(1, Math.min(4096, Math.ceil(length * scale / 2)));
      const resolved = Array.from({ length: steps + 1 }, (_, i) => shape.getPointAtLength(i * length / steps).matrixTransform(matrix));
      for (let i = 1; i < resolved.length; i++) {
        const a = resolved[i - 1]!, b = resolved[i]!;
        for (const leg of legs) {
          if (Math.abs(a[leg.across] - leg.fixed) > tolerance || Math.abs(b[leg.across] - leg.fixed) > tolerance) continue;
          const from = Math.max(leg.low, Math.min(a[leg.along], b[leg.along]));
          const to = Math.min(leg.high, Math.max(a[leg.along], b[leg.along]));
          if (to > from) leg.intervals.push([from, to]);
        }
      }
    }
    return legs.map(({ low, intervals }) => {
      let covered = 0, last = low;
      for (const [from, to] of intervals.sort((a, b) => a[0] - b[0])) {
        if (to > last) { covered += to - Math.max(from, last); last = to; }
      }
      return covered;
    });
  }, points);
}

async function expectPaintedGhost(page: Page, points: readonly Point[]) {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
  await expect.poll(async () => (await dashedCoverage(page, points)).every((length, i) => length >= lengths[i]! - 1.5),
    { message: 'Visible dashed stroke covers the detour span and both fixed-end leads' }).toBe(true);
}

async function expectNoPaintedGhost(page: Page, points: readonly Point[]) {
  await expect.poll(() => dashedCoverage(page, points), { message: 'No detour stroke remains on any preview leg' }).toEqual([0, 0, 0]);
}

test('horizontal pointer and keyboard detour the same span; preview is not saved and each Apply is one Undo', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: async () => ({
      name: 'wire-route.circuit.json',
      createWritable: async () => {
        let text = '';
        return { write: async (data: string) => { text = data; }, close: async () => { window.wireRouteSavedText = text; } };
      },
    }) });
  });
  const original = await loadFixture(page);
  const priorRecovery = await readRecovery(page);
  expect(JSON.parse(priorRecovery!)).toEqual(original);
  const selectHorizontal = async () => {
    await clickDrawing(page, { x: 320, y: 200 });
    await expect(button(page, 'Wire 1')).toHaveAttribute('aria-pressed', 'true');
  };
  await selectHorizontal();
  await expect(inspector(page).getByRole('heading', { name: 'Explicit wiring', exact: true })).toBeVisible();
  await expect(button(page, 'Split / join explicitly')).toBeEnabled();
  await expect(button(page, 'Join selected wire end')).toBeEnabled();
  await expect(button(page, 'Detach from end')).toBeEnabled();
  await beginRoute(page, 1);
  await expect(inspector(page)).toContainText(/From\b[\s\S]*(?:source\/plus|Supply\b)/i);
  await expect(inspector(page)).toContainText(/(?:\bTo\b|→)[\s\S]*(?:switch\/p1|Request\b)/i);
  await dragHorizontalSpan(page);
  await expect(applyRoute(page)).toBeEnabled();
  await expectPaintedGhost(page, horizontalGhost);
  await page.clock.runFor(301); // Advance past the recovery debounce while the draft is still open.
  await expect(unsavedPreview(page)).toBeVisible();
  expect(await graph(page)).toEqual(original);
  expect(await readRecovery(page)).toBe(priorRecovery);
  await history(page, 0, 0);
  await keyActivate(inspector(page).getByRole('button', { name: 'Cancel', exact: true }), page);
  await expect(unsavedPreview(page)).toBeHidden();
  await expectNoPaintedGhost(page, horizontalGhost);
  expect(await graph(page)).toEqual(original);
  expect(await readRecovery(page)).toBe(priorRecovery);
  await history(page, 0, 0);

  await selectHorizontal();
  await beginRoute(page, 1);
  await dragHorizontalSpan(page);
  await expect(applyRoute(page)).toBeEnabled();
  await saveAsProject(page, original);
  await canvas(page).press('Escape'); // A file action may already have discarded the draft.
  await selectHorizontal();
  await beginRoute(page, 1);
  await dragHorizontalSpan(page);
  await expectPaintedGhost(page, horizontalGhost);
  expect(await graph(page)).toEqual(original);
  await history(page, 0, 0);
  await keyActivate(applyRoute(page), page);
  const applied = expectedDetour(original, horizontalRouteWire, horizontalDetour);
  await expect.poll(() => graph(page)).toEqual(applied);
  expect((await graph(page)).revision).toBe(original.revision + 1);
  await expect(page.getByText('Wire route updated. Connections unchanged.', { exact: true })).toBeVisible();
  await expect(unsavedPreview(page)).toBeHidden();
  await history(page, 1, 0);

  await button(page, 'Undo (1)').click();
  await history(page, 0, 1);
  const undone = await graph(page);
  expect(undone.revision).toBe(applied.revision + 1);
  expect({ ...undone, revision: original.revision }).toEqual(original);

  await keyActivate(button(page, 'Wire 1'), page);
  await beginRoute(page, 1);
  for (let step = 0; step < 3; step++) await keyActivate(button(page, 'Move preview down'), page);
  await expectPaintedGhost(page, horizontalGhost);
  expect(await graph(page)).toEqual(undone);
  await history(page, 0, 1);
  await keyActivate(applyRoute(page), page);
  const keyed = { ...applied, revision: undone.revision + 1 };
  await expect.poll(() => graph(page)).toEqual(keyed);
  expect((await graph(page)).revision).toBe(undone.revision + 1);
  await history(page, 1, 0);

  await button(page, 'Undo (1)').click();
  await history(page, 0, 1);
  const undoneAgain = await graph(page);
  expect(undoneAgain.revision).toBe(keyed.revision + 1);
  expect({ ...undoneAgain, revision: original.revision }).toEqual(original);
  await button(page, 'Redo (1)').click();
  await history(page, 1, 0);
  const redone = await graph(page);
  expect(redone.revision).toBe(undoneAgain.revision + 1);
  expect({ ...redone, revision: applied.revision }).toEqual(applied);
  // Reopen the exact adapter-saved bytes, not a reserialization of the expected graph.
  const saved = await saveAsProject(page, redone);
  await upload(page, saved, redone);
  await history(page, 0, 0);
  expect(await graph(page)).toEqual(redone);
});

test('phone Inspector: keyboard routes a junction/dangling vertical wire; Escape and selection loss preserve redo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  const original = await loadFixture(page);
  const vertical = button(page, 'Wire 2');
  const left = button(page, 'Move preview left');
  const right = button(page, 'Move preview right');
  await keyActivate(vertical, page);
  await expect(vertical).toHaveAttribute('aria-pressed', 'true');
  await beginRoute(page, 2);
  await keyActivate(left, page);
  await expect(applyRoute(page)).toBeEnabled();
  await keyActivate(right, page);
  await expect(applyRoute(page)).toBeDisabled();
  await keyActivate(left, page);
  await keyActivate(left, page);
  expect(await graph(page)).toEqual(original);
  await keyActivate(applyRoute(page), page);
  const applied = expectedDetour(original, verticalRouteWire, verticalDetour);
  await expect.poll(() => graph(page)).toEqual(applied);
  expect((await graph(page)).revision).toBe(original.revision + 1);
  await history(page, 1, 0);
  await keyActivate(button(page, 'Undo (1)'), page);
  await history(page, 0, 1);
  const undone = await graph(page);
  expect(undone.revision).toBe(applied.revision + 1);
  expect({ ...undone, revision: original.revision }).toEqual(original);
  await page.clock.runFor(301);
  await expect.poll(async () => JSON.parse((await readRecovery(page)) ?? 'null')).toEqual(undone);
  const recovery = await readRecovery(page);
  await keyActivate(vertical, page);
  await beginRoute(page, 2);
  await keyActivate(right, page);
  await expectPaintedGhost(page, verticalRightGhost);
  await page.clock.runFor(301);
  await expect(unsavedPreview(page)).toBeVisible();
  expect(await readRecovery(page)).toBe(recovery);
  await page.keyboard.press('Escape');
  await expect(unsavedPreview(page)).toBeHidden();
  await expectNoPaintedGhost(page, verticalRightGhost);
  expect(await graph(page)).toEqual(undone);
  expect(await readRecovery(page)).toBe(recovery);
  await history(page, 0, 1);

  await keyActivate(vertical, page);
  await beginRoute(page, 2);
  await keyActivate(left, page);
  await page.getByRole('checkbox', { name: 'Select Wire 3', exact: true }).check();
  await expect(page.getByText(/Multiple selection:/)).toBeVisible();
  await expectNoRouteAction(page, 'Apply route');
  await expectNoRouteAction(page, 'Edit route');
  await keyActivate(button(page, 'Wire 5'), page); // Visually straight but with a stored waypoint.
  await expectNoRouteAction(page, 'Apply route');
  await expectNoRouteAction(page, 'Edit route');
  await keyActivate(vertical, page);
  await expect(unsavedPreview(page)).toBeHidden(); // A new selection cannot resurrect the old draft.
  await beginRoute(page, 2);
  await keyActivate(left, page);
  await page.getByRole('checkbox', { name: 'Select Wire 2', exact: true }).uncheck();
  await expect(page.getByText(/Selected 0$/)).toBeVisible();
  await expectNoRouteAction(page, 'Apply route');
  expect(await graph(page)).toEqual(undone);
  await history(page, 0, 1);
  await keyActivate(button(page, 'Redo (1)'), page);
  await history(page, 1, 0);
  const redone = await graph(page);
  expect(redone.revision).toBe(undone.revision + 1);
  expect({ ...redone, revision: applied.revision }).toEqual(applied);
});

test('an unrelated page edit invalidates the draft even when the same straight wire stays selected', async ({ page }) => {
  const original = await loadFixture(page);
  const wire = button(page, 'Wire 1');
  await keyActivate(wire, page);
  await beginRoute(page, 1);
  await keyActivate(button(page, 'Move preview down'), page);
  await expect(applyRoute(page)).toBeEnabled();
  await reveal(page, 'Page dimensions');
  const sheet = original.sheets[0]!;
  const width = sheet.page.width + 40;
  await inspector(page).getByLabel('Page width', { exact: true }).fill(String(width));
  await inspector(page).getByLabel('Page height', { exact: true }).fill(String(sheet.page.height));
  await button(page, 'Apply page').click();
  const edited = { ...original, revision: original.revision + 1, sheets: [{ ...sheet, page: { ...sheet.page, width } }] };
  await expect.poll(() => graph(page)).toEqual(edited);
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await expectNoRouteAction(page, 'Apply route');
  await history(page, 1, 0);
  expect(await graph(page)).toEqual(edited);
  await expect(button(page, 'Apply page'), 'Do not steal focus from the control that caused invalidation').toBeFocused();
});

test('Run and an in-flight same-ID/revision Open cannot apply or resurrect the selected draft', async ({ page }) => {
  const replacement = { ...wireRouteFixture(), title: 'Reopened wire route exercise' };
  await page.addInitScript(file => {
    Object.defineProperty(window, 'showOpenFilePicker', { value: async () => {
      await new Promise<void>(resolve => { window.finishWireRouteOpen = resolve; });
      delete window.finishWireRouteOpen;
      return [{ name: 'same-revision.circuit.json', getFile: async () => new File([file], 'same-revision.circuit.json') }];
    } });
  }, JSON.stringify(replacement));
  const original = await loadFixture(page);
  await keyActivate(button(page, 'Wire 1'), page);
  await beginRoute(page, 1);
  await keyActivate(button(page, 'Move preview down'), page);
  await expect(applyRoute(page)).toBeEnabled();
  const workerStarted = page.waitForEvent('worker');
  await button(page, 'Run').click();
  expect((await workerStarted).url()).toContain('worker');
  await expect(page.getByRole('heading', { name: 'Simulation — Running', exact: true })).toBeVisible();
  await expectNoRouteAction(page, 'Apply route');
  await expectNoRouteAction(page, 'Edit route');
  expect(await graph(page)).toEqual(original);
  await button(page, 'Stop simulation').click();
  await history(page, 0, 0);
  await expect(unsavedPreview(page)).toBeHidden();

  await keyActivate(button(page, 'Wire 1'), page);
  await beginRoute(page, 1);
  await keyActivate(button(page, 'Move preview up'), page);
  await expect(applyRoute(page)).toBeEnabled();
  await button(page, 'Open').click();
  await expect.poll(() => page.evaluate(() => typeof window.finishWireRouteOpen)).toBe('function');
  await expect(button(page, 'New')).toBeDisabled();
  await expectNoRouteAction(page, 'Apply route');
  await expectNoRouteAction(page, 'Edit route');
  expect(await graph(page)).toEqual(original);
  page.once('dialog', async dialog => { await dialog.accept('Discard'); });
  await page.evaluate(() => { window.finishWireRouteOpen!(); });
  await expect.poll(() => graph(page)).toEqual(replacement);
  await history(page, 0, 0);
  await keyActivate(button(page, 'Wire 1'), page);
  await expect(unsavedPreview(page)).toBeHidden();
  await beginRoute(page, 1); // Newly captured draft has zero offset, never the old offset.
  expect(await graph(page)).toEqual(replacement);
  await expect.poll(async () => JSON.parse((await readRecovery(page)) ?? 'null')).toEqual(replacement);
});

test('wire-route capture: releasing the route pointer cannot finish a second pointer’s stationary symbol drag', async ({ page }) => {
  const original = await loadFixture(page);
  await keyActivate(button(page, 'Wire 1'), page);
  await beginRoute(page, 1);
  await canvas(page).scrollIntoViewIfNeeded();
  const handle = await clientPoint(page, { x: 320, y: 200 });
  const pilot = await clientPoint(page, { x: 690, y: 200 });
  // Two trusted device streams allow A to lift while B remains down, without synthetic capture.
  const cdp = await page.context().newCDPSession(page);
  await page.mouse.move(handle.x, handle.y);
  await page.evaluate(() => {
    const records: NonNullable<Window['wireRoutePointers']> = [];
    window.wireRoutePointers = records;
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) document.addEventListener(type, event => {
      if (!(event instanceof PointerEvent) || !(event.target instanceof Element)) return;
      const target = event.target.closest('[data-instance]')?.getAttribute('data-instance') ??
        (event.target.closest('g')?.querySelector('title')?.textContent === 'Drag the span to move the route preview' ? 'route-handle' : 'other');
      records.push({ type, pointerId: event.pointerId, pointerType: event.pointerType, trusted: event.isTrusted, target });
    }, true);
  });
  const records = () => page.evaluate(() => window.wireRoutePointers!);
  const captured = (id: number) => canvas(page).evaluate((svg, pointerId) => svg.hasPointerCapture(pointerId), id);
  await page.mouse.down();
  const a = (await records()).find(event => event.type === 'pointerdown')!;
  expect(a).toMatchObject({ pointerType: 'mouse', trusted: true, target: 'route-handle' });
  expect(await captured(a.pointerId)).toBe(true);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...pilot, id: 11 }] });
  const b = (await records()).find(event => event.type === 'pointerdown' && event.pointerId !== a.pointerId)!;
  expect(b).toMatchObject({ pointerType: 'touch', trusted: true, target: 'lamp' });
  await expect(unsavedPreview(page)).toBeHidden();
  await expect(page.locator('[data-instance="lamp"]')).toHaveClass('selected');
  expect(await captured(a.pointerId)).toBe(false);
  expect(await captured(b.pointerId)).toBe(true);
  expect(await graph(page)).toEqual(original);
  await history(page, 0, 0);

  await page.mouse.up();
  expect((await records()).filter(event => event.type === 'pointerup').map(event => event.pointerId)).toEqual([a.pointerId]);
  expect.soft(await graph(page), 'Releasing A must not apply a transform using A’s coordinates').toEqual(original);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  const sequence = (await records()).filter(event => event.pointerId === a.pointerId || event.pointerId === b.pointerId);
  expect(sequence.map(event => [event.type, event.pointerId, event.trusted])).toEqual([
    ['pointerdown', a.pointerId, true], ['pointerdown', b.pointerId, true], ['pointerup', a.pointerId, true], ['pointerup', b.pointerId, true],
  ]);
  expect(await graph(page), 'Both devices lifted without moving; exact document and revision must be unchanged').toEqual(original);
  await history(page, 0, 0);
});

async function ghostFitsCanvas(page: Page, points: readonly Point[]) {
  return canvas(page).evaluate((element, vertices) => {
    if (!(element instanceof SVGSVGElement)) throw new Error('Missing drawing');
    const matrix = element.getScreenCTM(); if (!matrix) throw new Error('Missing drawing transform');
    const rect = element.getBoundingClientRect();
    return vertices.every(vertex => {
      const { x, y } = new DOMPoint(vertex.x, vertex.y).matrixTransform(matrix);
      return x > rect.left + 2 && x < rect.right - 2 && y > rect.top + 2 && y < rect.bottom - 2;
    });
  }, points);
}

test('wire-route Fit circuit reveals the clipped valid preview without editing the document', async ({ page }) => {
  const original = await loadFixture(page);
  await keyActivate(button(page, 'Wire 1'), page);
  await beginRoute(page, 1);
  const down = button(page, 'Move preview down');
  await down.focus();
  for (let step = 0; step < 40; step++) await page.keyboard.press('Enter');
  const ghost = [{ x: 180, y: 200 }, { x: 180, y: 600 }, { x: 460, y: 600 }, { x: 460, y: 200 }];
  await expect(applyRoute(page)).toBeEnabled();
  await expectPaintedGhost(page, ghost);
  expect(await ghostFitsCanvas(page, ghost.slice(1, 3))).toBe(false);
  const clipped = inspector(page).getByText('Part of the preview is outside the drawing view. Use Fit circuit to see it.', { exact: true });
  await expect.soft(clipped).toBeVisible({ timeout: 1000 });
  expect(await graph(page)).toEqual(original);
  await history(page, 0, 0);
  await button(page, 'Fit circuit').click();
  await expect.poll(() => ghostFitsCanvas(page, ghost), { message: 'The entire dashed detour is within the rendered SVG after Fit circuit' }).toBe(true);
  await expectPaintedGhost(page, ghost);
  await expect(clipped).toBeHidden();
  expect(await graph(page)).toEqual(original);
  await history(page, 0, 0);
  await button(page, 'Cancel').click();
  await expect(unsavedPreview(page)).toBeHidden();
  await expectNoPaintedGhost(page, ghost);
  expect(await graph(page)).toEqual(original);
  await history(page, 0, 0);
});

test('wire-route focus returns to Edit route when keyboard Undo invalidates a focused preview control', async ({ page }) => {
  const original = await loadFixture(page);
  const { page: dimensions } = original.sheets[0]!;
  await reveal(page, 'Page dimensions');
  await inspector(page).getByLabel('Page width', { exact: true }).fill(String(dimensions.width + 10));
  await inspector(page).getByLabel('Page height', { exact: true }).fill(String(dimensions.height));
  await button(page, 'Apply page').click();
  await history(page, 1, 0);
  const wire = button(page, 'Wire 1');
  await keyActivate(wire, page);
  await beginRoute(page, 1);
  const down = button(page, 'Move preview down');
  await keyActivate(down, page);
  await expect(down).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await history(page, 0, 1);
  expect(await graph(page)).toEqual({ ...original, revision: original.revision + 2 });
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await expect(unsavedPreview(page)).toBeHidden();
  await expect(editRoute(page)).toBeFocused();
});

test('wire-route copy explains fixed endpoints, dangling eligibility and stored waypoints', async ({ page }) => {
  const original = await loadFixture(page);
  await keyActivate(button(page, 'Wire 2'), page);
  await beginRoute(page, 2);
  await expect.soft(inspector(page)).toContainText('Moves the route only. Both endpoints stay where they are. Crossings don’t connect.');
  await expect(inspector(page)).toContainText('dangling:300,150');
  await keyActivate(button(page, 'Wire 5'), page);
  await expectNoRouteAction(page, 'Edit route');
  await expect(inspector(page)).toContainText('This route already has a waypoint. Edit route is only available for wires with no waypoints.');
  expect(await graph(page)).toEqual(original);
  await history(page, 0, 0);
});
