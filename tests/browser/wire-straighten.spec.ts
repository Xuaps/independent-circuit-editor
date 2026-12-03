import { expect, test } from '@playwright/test';
import type { Project } from '../../src/core/domain/types';
import { expectedDetour, horizontalDetour, horizontalRouteWire, routeWire, wireRouteFixture } from '../fixtures/wire-route';
import { graph, open, revealObjects } from './helpers/authoring';

test('Remove detour straightens a reopened horizontal wire in one Undo', async ({ page }) => {
  const straight = { ...wireRouteFixture(), formatVersion: 5, modelSet: { id: 'core.dc', version: 5 } } satisfies Project;
  const detoured = expectedDetour(straight, horizontalRouteWire, horizontalDetour);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  const wireDrawing = page.getByRole('img', { name: 'Circuit drawing canvas', exact: true })
    .locator(`[data-wire="${horizontalRouteWire}"] polyline`);
  const detourPoints = '180,200 180,230 460,230 460,200';

  await open(page);
  await Promise.all([
    page.waitForEvent('dialog', { timeout: 5_000 }).then(dialog => dialog.accept('Discard')),
    page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
      name: 'wire-straighten.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(detoured)),
    }),
  ]);
  await expect.poll(() => graph(page), { message: 'File input opened the v5 project with its stored detour' }).toEqual(detoured);
  await expect(button('New')).toBeEnabled();
  await revealObjects(page);
  await button('Wire 1').click();
  await expect(button('Wire 1')).toHaveAttribute('aria-pressed', 'true');
  await expect(inspector.getByRole('heading', { name: 'Explicit wiring', exact: true })).toBeVisible();
  await expect(inspector.getByRole('heading', { name: 'Wire 1', exact: true })).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Split / join explicitly', exact: true })).toBeEnabled();
  expect(routeWire(await graph(page), horizontalRouteWire).waypoints).toEqual(horizontalDetour);
  await expect(wireDrawing).toHaveAttribute('points', detourPoints);
  await expect(button('Undo (0)')).toBeDisabled();
  await expect(button('Redo (0)')).toBeDisabled();

  const removeDetour = inspector.getByRole('button', { name: 'Remove detour', exact: true }).and(inspector.locator('button'));
  await expect(removeDetour, 'The selected stored detour offers a native Remove detour button').toBeVisible();
  await removeDetour.focus();
  await expect(removeDetour).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(wireDrawing).toHaveAttribute('points', '180,200 460,200');
  await expect.poll(() => graph(page)).toEqual({ ...straight, revision: detoured.revision + 1 });
  await expect(button('Redo (0)')).toBeDisabled();
  await button('Undo (1)').click();
  await expect(button('Undo (0)')).toBeDisabled();
  await expect(button('Redo (1)')).toBeEnabled();
  await expect(wireDrawing).toHaveAttribute('points', detourPoints);
  await expect.poll(() => graph(page)).toEqual({ ...detoured, revision: detoured.revision + 2 });
});

type BrowserPage = import('@playwright/test').Page;
const buttonNamed = (page: BrowserPage, name: string) => page.getByRole('button', { name, exact: true });
const wiringInspector = (page: BrowserPage) => page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
const removeAction = (page: BrowserPage) => wiringInspector(page).getByRole('button', { name: 'Remove detour', exact: true });
const v5Straight = (): Project => ({ ...wireRouteFixture(), formatVersion: 5, modelSet: { id: 'core.dc', version: 5 } });

async function openDetouredV5(page: BrowserPage) {
  const detoured = expectedDetour(v5Straight(), horizontalRouteWire, horizontalDetour);
  await open(page);
  await Promise.all([
    page.waitForEvent('dialog', { timeout: 5_000 }).then(dialog => dialog.accept('Discard')),
    uploadStraightenFile(page, JSON.stringify(detoured)),
  ]);
  await expect.poll(() => graph(page)).toEqual(detoured);
  await expect(buttonNamed(page, 'New')).toBeEnabled();
  await revealObjects(page);
  return detoured;
}

function uploadStraightenFile(page: BrowserPage, text: string) {
  return page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
    name: 'wire-straighten.circuit.json', mimeType: 'application/json', buffer: Buffer.from(text, 'utf8'),
  });
}

test('held Enter removes once; fresh Enter opens Edit route and keyboard Undo returns preview focus to Remove detour', async ({ page }) => {
  const detoured = await openDetouredV5(page);
  const wire = buttonNamed(page, 'Wire 1'), remove = removeAction(page);
  const inspector = wiringInspector(page), edit = inspector.getByRole('button', { name: 'Edit route', exact: true });
  const preview = inspector.getByText('Route preview — not saved', { exact: true });
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas', exact: true });
  const previewShape = canvas.locator('polyline[stroke-dasharray="6 4"]');
  const dragHandle = canvas.locator('g[cursor="ns-resize"]').filter({
    has: page.locator('title').filter({ hasText: /^Drag the span to move the route preview$/ }),
  });
  await wire.click();
  await remove.evaluate(control => {
    control.addEventListener('keydown', event => {
      if (event instanceof KeyboardEvent && event.key === 'Enter') {
        control.setAttribute('data-enter-keydown', `${event.isTrusted}:${event.repeat}`);
      }
    });
  });
  await remove.focus();
  await expect(remove).toBeFocused();
  await page.keyboard.down('Enter');
  try {
    await expect(edit).toBeFocused();
    await expect(edit).toHaveAttribute('data-enter-keydown', 'true:false');
    await page.keyboard.down('Enter');
    await expect(edit).toHaveAttribute('data-enter-keydown', 'true:true');
    await expect(edit).toBeFocused();
    await expect(edit).toHaveAttribute('aria-expanded', 'false');
    await expect(preview).toHaveCount(0);
    await expect.poll(() => graph(page)).toEqual({ ...v5Straight(), revision: detoured.revision + 1 });
    await expect(buttonNamed(page, 'Undo (1)')).toBeEnabled();
    await expect(buttonNamed(page, 'Redo (0)')).toBeDisabled();
  } finally {
    await page.keyboard.up('Enter');
  }
  await page.keyboard.press('Enter');
  await expect(edit).toHaveAttribute('data-enter-keydown', 'true:false');
  await expect(edit).toHaveAttribute('aria-expanded', 'true');
  await expect(preview).toBeVisible();
  await expect(buttonNamed(page, 'Move preview up')).toBeFocused();
  await page.keyboard.press('Enter');
  const apply = buttonNamed(page, 'Apply route');
  await expect(apply).toBeEnabled();
  await expect(previewShape).toBeVisible();
  await expect(previewShape).toHaveAttribute('points', '180,200 180,190 460,190 460,200');
  await expect(dragHandle).toBeVisible();
  await expect(dragHandle).toHaveAttribute('transform', 'translate(320 190) rotate(0)');
  await apply.focus();
  await expect(apply).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => graph(page)).toEqual({ ...detoured, revision: detoured.revision + 2 });
  await expect(buttonNamed(page, 'Undo (0)')).toBeDisabled();
  await expect(buttonNamed(page, 'Redo (1)')).toBeEnabled();
  await expect(preview).toHaveCount(0);
  await expect(previewShape).toHaveCount(0);
  await expect(dragHandle).toHaveCount(0);
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await expect(remove).toBeFocused();
});

test('Remove detour requires a sole eligible wire, preserves disclosure and Space focus, and coalesces duplicate clicks without stealing focus', async ({ page }) => {
  const detoured = await openDetouredV5(page);
  const wire = buttonNamed(page, 'Wire 1'), remove = removeAction(page);
  const inspector = wiringInspector(page), edit = inspector.getByRole('button', { name: 'Edit route', exact: true });
  await wire.click();
  await expect(remove).toBeEnabled();
  await page.getByRole('checkbox', { name: 'Select Wire 3', exact: true }).check();
  await expect(page.getByText(/Multiple selection:/)).toBeVisible();
  await expect(remove).toHaveCount(0);
  expect(await graph(page)).toEqual(detoured);
  await expect(buttonNamed(page, 'Undo (0)')).toBeDisabled();

  await buttonNamed(page, 'Wire 5').click();
  await expect(remove).toHaveCount(0);
  await expect(edit).toHaveCount(0);
  await expect(inspector).toContainText('This route already has a waypoint. Edit route is only available for wires with no waypoints.');
  await wire.click();
  expect(await remove.getAttribute('aria-expanded')).toBeNull();
  await remove.focus();
  await expect(remove).toBeFocused();
  await page.keyboard.press('Space');
  const drawing = page.getByRole('region', { name: 'Drawing workspace', exact: true });
  await expect(drawing.getByRole('status')).toHaveText('Detour removed. Endpoints unchanged. Undo restores the detour.');
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await expect(inspector.getByRole('heading', { name: 'Explicit wiring', exact: true })).toBeVisible();
  await expect(inspector.getByRole('heading', { name: 'Wire 1', exact: true })).toBeVisible();
  await expect(inspector.getByText('Route preview — not saved', { exact: true })).toHaveCount(0);
  await expect(edit).toHaveAttribute('aria-expanded', 'false');
  await expect(edit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(edit).toHaveAttribute('aria-expanded', 'true');
  await expect(buttonNamed(page, 'Move preview up')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(edit).toHaveAttribute('aria-expanded', 'false');
  await expect(edit).toBeFocused();

  await buttonNamed(page, 'Undo (1)').click();
  await expect(remove).toBeEnabled();
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await remove.focus();
  await expect(remove).toBeFocused();
  // Queue both clicks and move focus in one JS turn, before either receipt can arrive.
  await remove.evaluate(control => {
    if (!(control instanceof HTMLButtonElement)) throw new Error('Expected native Remove detour button');
    const fit = Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Fit circuit');
    if (!fit) throw new Error('Missing Drawing focus target');
    control.click();
    control.click();
    fit.focus();
  });
  await expect.poll(() => graph(page)).toEqual({ ...v5Straight(), revision: detoured.revision + 3 });
  await expect(edit).toBeVisible();
  await expect(buttonNamed(page, 'Fit circuit')).toBeFocused();
  await expect(buttonNamed(page, 'Undo (1)')).toBeEnabled();
  await expect(buttonNamed(page, 'Redo (0)')).toBeDisabled();
  await expect(drawing.getByRole('status')).toHaveText('Detour removed. Endpoints unchanged. Undo restores the detour.');
});

declare global {
  interface Window {
    wireStraightenSavedText?: string;
    finishWireStraightenSave?: () => void;
  }
}

async function saveStraightenFile(page: BrowserPage, expected: Project, whileLocked?: () => Promise<void>) {
  await buttonNamed(page, 'Save').click();
  await expect.poll(() => page.evaluate(() => typeof window.finishWireStraightenSave)).toBe('function');
  try { await whileLocked?.(); }
  finally { await page.evaluate(() => window.finishWireStraightenSave!()); }
  await expect(page.getByTestId('file-status')).toContainText('Last successful native save: wire-straighten.circuit.json');
  await expect(buttonNamed(page, 'Save')).toBeEnabled();
  const text = await page.evaluate(() => window.wireStraightenSavedText ?? '');
  expect(JSON.parse(text)).toEqual(expected);
  return text;
}

async function runStraightenCircuit(page: BrowserPage, whileRunning: () => Promise<void>) {
  const [worker] = await Promise.all([
    page.waitForEvent('worker', { timeout: 5_000 }),
    buttonNamed(page, 'Run').click(),
  ]);
  expect(worker.url()).toContain('worker');
  const simulation = page.getByRole('region', { name: 'Simulation', exact: true });
  await expect(simulation.getByRole('heading', { name: 'Simulation — Running', exact: true })).toBeVisible();
  await simulation.getByText('Live values and electrical details', { exact: true }).click();
  const channel = (name: string) => simulation.locator(`[data-observable="${name}"]`);
  const lit = channel('lamp/lit'), spare = channel('spare/lit');
  const rows = simulation.getByRole('heading', { name: 'Electrical inspection', exact: true })
    .locator('xpath=following-sibling::ul[1]').getByRole('button');
  await expect(lit).toContainText('lit: false');
  await expect(spare).toContainText('lit: false');
  await expect(rows.filter({ hasText: / · wires a_feed$/ })).toHaveText('positive · terminals ["port","source","plus"], ["port","switch","p1"] · wires a_feed');
  await expect(rows.filter({ hasText: / · wires b_crossing$/ })).toHaveText('floating · terminals ["dangling","b_crossing","to"], ["junction","cross_end"] · wires b_crossing');
  const restingNets = await rows.allTextContents();
  await whileRunning();
  const request = simulation.getByRole('button', { name: 'Hold Request (NO)', exact: true });
  await request.focus();
  await page.keyboard.down(' ');
  await expect(lit).toContainText('lit: true');
  await expect(spare).toContainText('lit: false');
  const heldNets = await rows.allTextContents();
  await page.keyboard.up(' ');
  await expect(lit).toContainText('lit: false');
  await expect(rows).toHaveText(restingNets);
  await buttonNamed(page, 'Stop simulation').click();
  return { restingNets, heldNets };
}

test('file and Run locks hide Remove detour; exact saved v5 bytes reopen with unchanged real-worker connectivity', async ({ page }) => {
  // Use the same native-picker adapter seam as wire-route coverage; Run uses an unmodified worker.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: async () => ({
      name: 'wire-straighten.circuit.json',
      createWritable: async () => {
        let text = '';
        return {
          write: async (bytes: string) => { text = bytes; },
          close: async () => {
            await new Promise<void>(resolve => { window.finishWireStraightenSave = resolve; });
            delete window.finishWireStraightenSave;
            window.wireStraightenSavedText = text;
          },
        };
      },
    }) });
  });
  const detoured = await openDetouredV5(page), wire = buttonNamed(page, 'Wire 1'), remove = removeAction(page);
  await expect(page.getByText('Expanded v5 · includes Timed NC contact', { exact: true })).toBeVisible();
  await wire.click();
  await expect(remove).toBeEnabled();
  await saveStraightenFile(page, detoured, async () => {
    await expect(buttonNamed(page, 'New')).toBeDisabled();
    await expect(page.locator('button').filter({ hasText: /^Remove detour$/ })).toHaveCount(0);
    expect(await graph(page)).toEqual(detoured);
  });
  await expect(remove).toBeEnabled();
  const before = await runStraightenCircuit(page, async () => {
    await expect(wire).toHaveAttribute('aria-pressed', 'true');
    await expect(remove).toHaveCount(0);
    expect(await graph(page)).toEqual(detoured);
  });
  await expect(remove).toBeEnabled();
  await expect(buttonNamed(page, 'Undo (0)')).toBeDisabled();
  await remove.click();
  const straightened = { ...v5Straight(), revision: detoured.revision + 1 };
  await expect.poll(() => graph(page)).toEqual(straightened);
  await expect(buttonNamed(page, 'Undo (1)')).toBeEnabled();
  const saved = await saveStraightenFile(page, straightened);
  await uploadStraightenFile(page, saved);
  await expect.poll(() => graph(page)).toEqual(straightened);
  await expect(buttonNamed(page, 'Undo (0)')).toBeDisabled();
  await expect(buttonNamed(page, 'Redo (0)')).toBeDisabled();
  await revealObjects(page);
  await expect(wire).toHaveAttribute('aria-pressed', 'false');
  expect(await page.getByTestId('project-json').textContent()).toBe(saved);
  const after = await runStraightenCircuit(page, async () => { expect(await graph(page)).toEqual(straightened); });
  expect(after).toEqual(before);
  expect(await graph(page)).toEqual(straightened);
});

test('timed lesson locks Remove detour; Cancel preserves the selected detour and Discard clears it', async ({ page }) => {
  const detoured = await openDetouredV5(page);
  const wire = buttonNamed(page, 'Wire 1');
  const remove = wiringInspector(page).locator('button').filter({ hasText: /^Remove detour$/ });
  const newProject = buttonNamed(page, 'New');
  const load = buttonNamed(page, 'Load timed changeover lesson');
  const moreFiles = page.getByText('More files', { exact: true });
  const fileStatus = page.getByTestId('file-status');
  const selection = page.getByRole('region', { name: 'Drawing workspace', exact: true }).locator('.drawing-status span');

  await wire.click();
  await remove.click();
  await buttonNamed(page, 'Undo (1)').click();
  const restored = { ...detoured, revision: detoured.revision + 2 };
  await expect.poll(() => graph(page)).toEqual(restored);
  await expect(buttonNamed(page, 'Undo (0)')).toBeDisabled();
  await expect(buttonNamed(page, 'Redo (1)')).toBeEnabled();
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await expect(selection).toHaveText(/ · Selected 1$/);
  await expect(remove).toBeEnabled();

  await moreFiles.click();
  const lessonRequest = new URL('/timed-changeover.circuit.json', page.url()).href;
  let releaseLessonRequest!: () => void;
  const lessonRequestReleased = new Promise<void>(resolve => { releaseLessonRequest = resolve; });
  await page.route(lessonRequest, async route => {
    await lessonRequestReleased;
    await route.continue();
  }, { times: 1 });
  try {
    await Promise.all([
      page.waitForRequest(lessonRequest, { timeout: 5_000 }),
      load.click({ timeout: 5_000 }),
    ]);
    await expect(newProject).toBeDisabled();
    await expect(remove).toHaveCount(0);
    expect(await graph(page)).toEqual(restored);
    await expect(buttonNamed(page, 'Undo (0)')).toBeDisabled();
    await expect(buttonNamed(page, 'Redo (1)')).toBeDisabled();
    await expect(wire).toHaveAttribute('aria-pressed', 'true');
    await expect(selection).toHaveText(/ · Selected 1$/);

    const prompt = page.waitForEvent('dialog', { timeout: 5_000 });
    releaseLessonRequest();
    const dialog = await prompt;
    const details = [dialog.type(), dialog.defaultValue(), dialog.message()];
    const expected = ['prompt', 'Cancel', 'Unsaved or unconfirmed work. Type Save, Discard, or Cancel. Only APPLIED form changes are saved.'];
    if (details.some((value, i) => value !== expected[i])) await dialog.dismiss();
    expect(details).toEqual(expected);
    await dialog.accept('Cancel');
  } finally {
    releaseLessonRequest();
  }
  await expect(fileStatus).toContainText('Switch canceled; drawing and history preserved.');
  await expect(newProject).toBeEnabled();
  expect(await graph(page)).toEqual(restored);
  await expect(buttonNamed(page, 'Undo (0)')).toBeDisabled();
  await expect(buttonNamed(page, 'Redo (1)')).toBeEnabled();
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await expect(selection).toHaveText(/ · Selected 1$/);
  await expect(remove).toBeVisible();
  await expect(remove).toBeEnabled();

  await moreFiles.click();
  await Promise.all([
    page.waitForEvent('dialog', { timeout: 5_000 }).then(dialog => dialog.accept('Discard')),
    load.click({ timeout: 5_000 }),
  ]);
  await expect(fileStatus).toContainText('Design opened — unconfirmed. No overwrite handle associated.');
  await expect(newProject).toBeEnabled();
  expect(await graph(page)).toMatchObject({ title: 'Timed changeover', projectId: 'project_timed_changeover', revision: 1,
    formatVersion: 5, modelSet: { id: 'core.dc', version: 5 } });
  await expect(buttonNamed(page, 'Undo (0)')).toBeDisabled();
  await expect(buttonNamed(page, 'Redo (0)')).toBeDisabled();
  await expect(selection).toHaveText(/ · Selected 0$/);
  await expect(remove).toHaveCount(0);
});
