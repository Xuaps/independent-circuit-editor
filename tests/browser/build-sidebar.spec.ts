import { expect, test, type Locator, type Page } from '@playwright/test';
import { browseParts, build, graph, open, partBrowser, partTile, place, reveal, revealObjects } from './helpers/authoring';

const families = [
  ['Power & lamps', ['DC source', 'Lamp']],
  ['Switches & buttons', ['NO pushbutton', 'NC pushbutton (Stop)', 'Maintained ON/OFF switch (SPST)']],
  ['Relays', ['Relay coil', 'Relay NO contact', 'Relay NC contact']],
  ['A/B selection', ['A/B selector (controller)', 'Linked selector contact (2 terminals)']],
  ['Timers', ['On-delay timer coil (fixed 1 virtual second)', 'Timed NO contact (link to timer)', 'Timed NC contact (link to timer)']],
] as const;
const drawing = (page: Page) => page.getByRole('region', { name: 'Drawing workspace', exact: true });
const search = (page: Page) => build(page).getByLabel('Find a part', { exact: true });
const tiles = (page: Page) => partBrowser(page).locator('.palette').getByRole('button');
async function expectTileLabels(page: Page, names: readonly string[]) {
  const buttons = tiles(page);
  await expect(buttons).toHaveCount(names.length);
  // Decorative glyphs can contain SVG text; the visible title is the sibling span.
  await expect(buttons.locator(':scope > span')).toHaveText([...names]);
}
const toolState = (page: Page) => drawing(page).locator('.drawing-status > span');
const history = (page: Page, name: string) => page.getByRole('navigation', { name: 'History', exact: true }).getByRole('button', { name, exact: true });

async function expectVisibleKeyboardFocus(target: Locator) {
  await expect(target).toBeFocused();
  // Check the configured focus indicator and obstruction at the control's edges,
  // not just focus ownership or intersection with the viewport.
  await expect.poll(() => target.evaluate(el => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    const { outlineStyle, outlineWidth, outlineOffset, outlineColor } = getComputedStyle(el);
    const { clientWidth, clientHeight } = document.documentElement;
    const width = parseFloat(outlineWidth), outset = Math.max(0, width + parseFloat(outlineOffset));
    const x = (left + right) / 2, y = (top + bottom) / 2;
    const points = [[x, top + 2], [x, bottom - 2], [left + 2, y], [right - 2, y]] as const;
    return {
      indicator: el.matches(':focus-visible') && outlineStyle === 'solid' && width > 0
        && outlineColor !== 'transparent' && outlineColor !== 'rgba(0, 0, 0, 0)',
      fits: left - outset >= 0 && top - outset >= 0 && right + outset <= clientWidth && bottom + outset <= clientHeight,
      unobscured: points.every(([px, py]) => el.contains(document.elementFromPoint(px, py))),
    };
  })).toEqual({ indicator: true, fits: true, unobscured: true });
}

test('keyboard pickup focuses Drawing, not canvas; held Enter is not a placement', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const before = await graph(page);
  const lamp = partTile(page, 'Lamp');
  const canvas = drawing(page).getByRole('img', { name: 'Circuit drawing canvas' });
  const [sidebar, workspace, inspector, surface] = await Promise.all([
    build(page).boundingBox(), drawing(page).boundingBox(),
    page.getByRole('complementary', { name: 'Inspector and wiring', exact: true }).boundingBox(), canvas.boundingBox(),
  ]);
  if (!sidebar || !workspace || !inspector || !surface) throw new Error('Expected all three desktop panes and the canvas');
  expect(surface.width).toBe(955); // 1440px minus the existing 205px and 280px columns.
  expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(workspace.x);
  expect(workspace.x + workspace.width).toBeLessThanOrEqual(inspector.x);
  await expect(lamp).toBeInViewport();
  await expect(drawing(page).getByRole('link', { name: 'Back to Build' })).toBeHidden();
  await lamp.focus();
  await page.keyboard.down('Enter');
  try {
    await expect(drawing(page)).toBeFocused();
    await expect(canvas).not.toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await expect(drawing(page).getByRole('status')).toContainText('Place Lamp.');
    await expect(lamp).toHaveAttribute('aria-pressed', 'true');
    await expect(drawing(page).getByRole('button', { name: 'Rotate preview right' })).toBeVisible();
    await expect(history(page, 'Undo (0)')).toBeDisabled();
    expect(await graph(page)).toEqual(before);
  } finally { await page.keyboard.up('Enter'); }

  // Move naturally through the Drawing toolbar from the focused region.
  for (let n = 0; n < 8 && !await canvas.evaluate(node => node === document.activeElement); n++) await page.keyboard.press('Tab');
  await expect(canvas).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(history(page, 'Undo (1)')).toBeEnabled();
  const first = (await graph(page)).sheets[0]!.instances[0]!;
  expect(first).toMatchObject({ definition: { id: 'core.lamp' }, transform: { position: { x: 100, y: 100 } } });
  for (let n = 0; n < 6; n++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(history(page, 'Undo (2)')).toBeEnabled();
  const second = (await graph(page)).sheets[0]!.instances.find(item => item.id !== first.id)!;
  expect(second).toMatchObject({ definition: first.definition, transform: { position: { x: 160, y: 100 } } });
  await expect(toolState(page)).toHaveText(/Tool: Lamp.*Selected 1/);
  await expect(canvas.locator(`[data-instance="${second.id}"]`)).toHaveClass('selected');
  await page.keyboard.press('Escape');
  await expect(toolState(page)).toHaveText(/Tool: select/);
  expect((await graph(page)).sheets[0]!.instances).toHaveLength(2);
  await history(page, 'Undo (2)').click();
  expect((await graph(page)).sheets[0]!.instances).toEqual([first]);
});

declare global { interface Window { canvasPlacementWrites: number } }

test('held Enter on the canvas places one part; a fresh press places another', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.addInitScript(key => {
    window.canvasPlacementWrites = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.canvasPlacementWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.canvasPlacementWrites,
  }), key);
  await open(page);
  const before = await graph(page);
  const sheet = before.sheets[0]!;
  expect(before.modelSet).toEqual({ id: 'core.dc', version: 5 });
  expect(sheet.instances).toEqual([]);
  expect(before.devices).toEqual([]);
  await expect(history(page, 'Undo (0)')).toBeDisabled();

  const supply = partTile(page, 'DC source');
  const canvas = drawing(page).getByRole('img', { name: 'Circuit drawing canvas', exact: true });
  await supply.focus();
  await page.keyboard.press('Enter');
  await expect(drawing(page)).toBeFocused();
  await expect(supply).toHaveAttribute('aria-pressed', 'true');
  await expect(canvas).not.toBeFocused();
  for (let n = 0; n < 8 && !await canvas.evaluate(node => node === document.activeElement); n++) await page.keyboard.press('Tab');
  await expect(canvas).toBeFocused();
  await canvas.evaluate(node => {
    node.addEventListener('keydown', event => {
      if (event instanceof KeyboardEvent && event.key === 'Enter' && event.target === node) {
        node.setAttribute('data-placement-enter', `${event.isTrusted}:${event.repeat}`);
      }
    });
  });
  await page.clock.runFor(301);
  const baseline = await recovery();
  expect(await graph(page)).toEqual(before);

  const placed = async (count: number) => {
    await expect(history(page, `Undo (${count})`)).toBeEnabled();
    await expect(history(page, 'Redo (0)')).toBeDisabled();
    await expect(canvas).toBeFocused();
    await expect(supply).toHaveAttribute('aria-pressed', 'true');
    const current = await graph(page);
    const instances = current.sheets[0]!.instances;
    const devices = current.devices;
    expect(instances).toHaveLength(count);
    expect(devices).toHaveLength(count);
    expect(new Set(instances.map(instance => instance.id)).size).toBe(count);
    expect(new Set(instances.map(instance => instance.deviceId)).size).toBe(count);
    for (const instance of instances) {
      expect(instance).toMatchObject({
        definition: { id: 'core.dc.supply', version: 1 },
        transform: { position: { x: 100, y: 100 }, rotation: 0, mirrorX: false },
      });
      expect(devices.find(device => device.id === instance.deviceId)?.kind).toBe('dcSupply');
    }
    expect(current).toEqual({ ...before, revision: before.revision + count, devices, sheets: [{ ...sheet, instances }] });
    await page.clock.runFor(301);
    const stored = await recovery();
    expect(stored).toEqual({
      bytes: await page.getByTestId('project-json').textContent(), writes: baseline.writes + count,
    });
    return { current, stored };
  };

  let first: Awaited<ReturnType<typeof placed>>;
  await page.keyboard.down('Enter');
  try {
    await expect(canvas).toHaveAttribute('data-placement-enter', 'true:false');
    first = await placed(1);
    await page.keyboard.down('Enter');
    await expect(canvas).toHaveAttribute('data-placement-enter', 'true:true');
    await expect(canvas).toBeFocused();
    await page.clock.runFor(301);
    expect(await graph(page)).toEqual(first.current);
    await expect(history(page, 'Undo (1)')).toBeEnabled();
    await expect(history(page, 'Redo (0)')).toBeDisabled();
    expect(await recovery()).toEqual(first.stored);
  } finally { await page.keyboard.up('Enter'); }

  await page.keyboard.press('Enter');
  await expect(canvas).toHaveAttribute('data-placement-enter', 'true:false');
  const { current } = await placed(2);
  expect(current.sheets[0]!.instances).toContainEqual(first.current.sheets[0]!.instances[0]);
  expect(current.devices).toContainEqual(first.current.devices[0]);
});

type TextCanvasEnter = { trusted: boolean; repeat: boolean; outer: boolean; focused: boolean };
declare global {
  interface Window { textCanvasTarget: Element; textCanvasEnters: TextCanvasEnter[] }
}

test('held Enter on the canvas writes one note; a fresh press adds a distinct note at the same point', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  const text = 'Canvas Enter note';
  const position = { x: 100, y: 100 };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await page.addInitScript(key => {
    window.canvasPlacementWrites = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) window.canvasPlacementWrites++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key), writes: window.canvasPlacementWrites,
  }), key);
  await open(page);
  const before = await graph(page);
  const sheet = before.sheets[0]!;
  expect(sheet.annotations).toEqual([]);
  await expect(history(page, 'Undo (0)')).toBeDisabled();
  await expect(history(page, 'Redo (0)')).toBeDisabled();

  const textTool = build(page).getByRole('button', { name: 'Text tool', exact: true });
  const draft = build(page).getByLabel('Annotation text', { exact: true });
  const canvas = drawing(page).getByRole('img', { name: 'Circuit drawing canvas', exact: true });
  const notice = drawing(page).locator('.drawing-status').getByRole('status');
  const renderedNotes = canvas.locator('text[x="100"][y="100"]').filter({ hasText: /^Canvas Enter note$/ });
  await textTool.click();
  await draft.fill(text);
  await expect(draft).toBeFocused();
  await expect(textTool).toHaveAttribute('aria-pressed', 'true');
  await expect(toolState(page)).toHaveText('Tool: text · Selected 0');
  await expect(canvas.locator('g[pointer-events="none"] > circle[cx="100"][cy="100"][r="12"]')).toBeVisible();
  await expect(canvas).not.toBeFocused();
  for (let n = 0; n < 24 && !await canvas.evaluate(node => node === document.activeElement); n++) await page.keyboard.press('Tab');
  await expect(canvas).toBeFocused();
  await canvas.evaluate(node => {
    window.textCanvasTarget = node;
    window.textCanvasEnters = [];
    node.addEventListener('keydown', event => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Enter') return;
      window.textCanvasEnters.push({ trusted: event.isTrusted, repeat: event.repeat,
        outer: event.target === node, focused: document.activeElement === node });
    });
  });
  const receipt = (repeat: boolean) => ({ trusted: true, repeat, outer: true, focused: true });
  const enters = () => page.evaluate(() => window.textCanvasEnters);
  await page.clock.runFor(301);
  const baseline = await recovery();
  expect(await graph(page)).toEqual(before);

  async function expectTextState(count: number) {
    await expect(history(page, `Undo (${count})`)).toBeEnabled();
    await expect(history(page, 'Redo (0)')).toBeDisabled();
    await expect(notice).toHaveText('Edit applied as one undo transaction.');
    await expect(toolState(page)).toHaveText('Tool: text · Selected 1');
    await expect(textTool).toHaveAttribute('aria-pressed', 'true');
    await expect(draft).toHaveValue(text);
    expect(await canvas.evaluate(node => node === window.textCanvasTarget && node === document.activeElement)).toBe(true);
    await expect(renderedNotes).toHaveCount(count);
  }
  async function placed(count: number) {
    await expectTextState(count);
    const project = await graph(page);
    const annotations = project.sheets[0]!.annotations;
    expect(annotations).toHaveLength(count);
    expect(new Set(annotations.map(note => note.id)).size).toBe(count);
    for (const note of annotations) {
      expect(note.id).not.toBe('');
      expect(note).toEqual({ id: note.id, position, text });
    }
    expect(project).toEqual({ ...before, revision: before.revision + count, sheets: [{ ...sheet, annotations }] });
    await page.clock.runFor(301);
    const stored = await recovery();
    expect(stored).toEqual({ bytes: await page.getByTestId('project-json').textContent(), writes: baseline.writes + count });
    return { project, stored };
  }

  let first: Awaited<ReturnType<typeof placed>>;
  try {
    await page.keyboard.down('Enter');
    expect(await enters()).toEqual([receipt(false)]);
    first = await placed(1);
    await page.keyboard.down('Enter');
    expect(await enters()).toEqual([receipt(false), receipt(true)]);
    console.log('Text canvas Enter: trusted repeat on the same focused SVG while Enter is held');
    await page.clock.runFor(301);
    expect(await graph(page)).toEqual(first.project);
    expect(await recovery()).toEqual(first.stored);
    await expectTextState(1);
  } finally { await page.keyboard.up('Enter'); }

  await page.keyboard.press('Enter');
  expect(await enters()).toEqual([receipt(false), receipt(true), receipt(false)]);
  const { project } = await placed(2);
  expect(project.sheets[0]!.annotations).toContainEqual(first.project.sheets[0]!.annotations[0]);
});

test('exclusive families cover v5; global search and Clear preserve history, selection and the armed tool', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page);
  const canvas = drawing(page).getByRole('img', { name: 'Circuit drawing canvas' });
  const width = () => canvas.evaluate(el => el.getBoundingClientRect().width);
  expect(await width()).toBe(604); // 1024px minus the existing 170px and 250px columns.
  const input = search(page);
  await expect(input).toBeVisible();
  await expect(partBrowser(page).getByRole('button', { expanded: true })).toHaveText('Power & lamps');
  const lamp = await place(page, 'Lamp', 330, 350);
  const selected = canvas.locator('.selected[data-instance]');
  await expect(selected).toHaveAttribute('data-instance', lamp.id);
  const before = await graph(page);
  const state = await toolState(page).innerText();
  for (const [family, names] of families) {
    await browseParts(page, family);
    await expect(partBrowser(page).getByRole('button', { expanded: true })).toHaveText(family);
    await expectTileLabels(page, names);
  }
  const timers = partBrowser(page).getByRole('button', { name: 'Timers', exact: true });
  const longTile = partTile(page, families[4][1][0]);
  await timers.focus();
  await page.keyboard.press('Tab');
  await expect(longTile).toBeFocused();
  await expect(longTile).toBeInViewport({ ratio: 1 });
  expect(await longTile.evaluate(tile => {
    const pane = tile.closest('aside')!, label = tile.querySelector('span')!;
    const box = tile.getBoundingClientRect(), paneBox = pane.getBoundingClientRect();
    const clip = { left: paneBox.left + pane.clientLeft, top: paneBox.top + pane.clientTop,
      right: paneBox.left + pane.clientLeft + pane.clientWidth, bottom: paneBox.top + pane.clientTop + pane.clientHeight };
    const style = getComputedStyle(tile);
    const outline = parseFloat(style.outlineWidth), outset = Math.max(0, outline + parseFloat(style.outlineOffset));
    const range = document.createRange();
    range.selectNodeContents(label);
    const lines = [...range.getClientRects()];
    return {
      labelInsideTile: lines.length > 0 && lines.every(line => line.left >= box.left && line.right <= box.right
        && line.top >= box.top && line.bottom <= box.bottom),
      focusInsidePane: tile.matches(':focus-visible') && style.outlineStyle !== 'none' && outline > 0
        && box.left - outset >= Math.max(0, clip.left) && box.right + outset <= Math.min(innerWidth, clip.right)
        && box.top - outset >= Math.max(0, clip.top) && box.bottom + outset <= Math.min(innerHeight, clip.bottom),
    };
  })).toEqual({ labelInsideTile: true, focusInsidePane: true });
  await browseParts(page, 'Relays');
  for (const [query, label] of [
    ['on   delay', families[4][1][0]], ['a b selector', families[3][1][0]], ['on off', families[1][1][2]],
    ['timed NC contact', families[4][1][2]], ['core.timer.ton.contact.nc', families[4][1][2]],
  ] as const) {
    await input.fill(query);
    await expectTileLabels(page, [label]);
    await expect(input).toBeFocused();
  }
  await input.press('Enter');
  await expect(input).toBeFocused();
  await input.fill('not a part');
  await expect(partBrowser(page).getByText('No matching parts in this profile.')).toBeVisible();
  await expect(tiles(page)).toHaveCount(0);
  await build(page).getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('');
  await expect(partBrowser(page).getByRole('button', { expanded: true })).toHaveText('Relays');
  await expectTileLabels(page, families[2][1]);
  expect(await graph(page)).toEqual(before);
  await expect(toolState(page)).toHaveText(state);
  await expect(selected).toHaveAttribute('data-instance', lamp.id);
  await expect(history(page, 'Undo (1)')).toBeEnabled();
  await expect(history(page, 'Redo (0)')).toBeDisabled();
  expect(await width()).toBe(604);
});

test('390px pickup and Back to Build move focus; objects, devices and tools stay reachable during search', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const objectCount = build(page).getByRole('heading', { level: 3, name: /^Objects \(\d+ symbols\)$/ });
  const listSummary = build(page).locator('summary').filter({ hasText: /^Object list$/ });
  const list = listSummary.locator('..');
  await expect(build(page).locator('.object-browser details[open]')).toHaveCount(0);
  await expect(objectCount).toHaveCount(1);
  await expect(objectCount).toBeVisible();
  await expect(objectCount).toHaveText('Objects (0 symbols)');
  await expect(listSummary).toBeVisible();
  await revealObjects(page);
  await expect(list).toHaveAttribute('open', '');
  await listSummary.click();
  await expect(list).not.toHaveAttribute('open');
  await partTile(page, 'Lamp').click();
  await expect(drawing(page)).toBeFocused();
  await expect(drawing(page)).toBeInViewport();
  await expect(history(page, 'Undo (0)')).toBeDisabled();
  const back = drawing(page).getByRole('link', { name: 'Back to Build' });
  await expect(back).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(build(page)).toBeFocused();
  await expect(build(page)).toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(search(page)).toBeFocused();

  const lamp = await place(page, 'Lamp', 400, 400);
  await expect(list).not.toHaveAttribute('open');
  await expect(objectCount).toHaveCount(1);
  await expect(objectCount).toBeVisible();
  await expect(objectCount).toHaveText('Objects (1 symbols)');
  const before = await graph(page);
  const name = before.devices.find(device => device.id === lamp.deviceId)!.name;
  const status = drawing(page).locator('.drawing-status');
  const selected = build(page).getByRole('checkbox', { name: `Select ${name} · Lamp`, exact: true });
  await revealObjects(page);
  await expect(list).toHaveAttribute('open', '');
  await expect(selected).toBeChecked();
  const input = search(page), result = partTile(page, 'DC source');
  await input.fill('dc source');
  await expect(result).toHaveAttribute('aria-pressed', 'false');
  // Use native sequential focus through the open, populated list; the exact stop count is not a contract.
  for (let n = 0; n < 20 && !await result.evaluate(el => el === document.activeElement); n++) await page.keyboard.press('Tab');
  await expectVisibleKeyboardFocus(result);
  await page.keyboard.press('Enter');
  await expect(result).toHaveAttribute('aria-pressed', 'true');
  await expect(drawing(page)).toBeFocused();
  await expect(drawing(page)).toBeInViewport();
  await page.keyboard.press('Tab');
  await expectVisibleKeyboardFocus(back);
  await page.keyboard.press('Enter');
  await expect(build(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expectVisibleKeyboardFocus(input);
  await expect(input).toHaveValue('dc source');
  await expect(list).toHaveAttribute('open', '');
  await expect(selected).toBeVisible();
  await expect(selected).toBeChecked();
  await expect(history(page, 'Undo (1)')).toBeEnabled();
  await expect(history(page, 'Redo (0)')).toBeDisabled();
  expect(await graph(page)).toEqual(before);

  await input.fill('not a part');
  await selected.uncheck();
  await expect(status).toContainText('Selected 0');
  await reveal(page, 'Shared devices');
  await build(page).getByRole('button', { name: `Linked symbols for ${name}`, exact: true }).click();
  await expect(drawing(page).locator(`[data-instance="${lamp.id}"]`)).toHaveClass('selected');
  await build(page).getByRole('button', { name: `Device ${name}`, exact: true }).click();
  await expect(page.getByText(`Selected shared device ${name}`, { exact: false })).toBeVisible();
  await expect(build(page).getByRole('button', { name: 'Junction tool' })).toBeEnabled();
  await build(page).getByRole('button', { name: 'Text tool' }).click();
  await expect(build(page).getByLabel('Annotation text', { exact: true })).toBeVisible();
  await expect(partBrowser(page).getByText('No matching parts in this profile.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(await graph(page)).toEqual(before);
});

test('running and a pending file action preserve the existing Build locks', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showOpenFilePicker', { value: () => new Promise((_resolve, reject) => {
      document.documentElement.dataset.sidebarPicker = 'pending';
      document.addEventListener('cancel-test-picker', () => {
        delete document.documentElement.dataset.sidebarPicker;
        reject(new DOMException('cancelled', 'AbortError'));
      }, { once: true });
    }) });
  });
  await open(page);
  await place(page, 'DC source', 300, 300);
  const before = await graph(page);
  const run = page.getByRole('button', { name: 'Run', exact: true });
  await run.click();
  await expect(page.getByRole('heading', { name: 'Simulation — Running' })).toBeVisible();
  await expect(search(page)).toBeDisabled();
  await expect(partTile(page, 'Lamp')).toBeDisabled();
  await expect(build(page).getByRole('button', { name: 'Junction tool' })).toBeDisabled();
  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  await expect(search(page)).toBeEnabled();
  await expect(partTile(page, 'Lamp')).toBeEnabled();

  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-sidebar-picker', 'pending');
  await expect(page.locator('.authoring')).toHaveAttribute('inert', '');
  expect(await page.evaluate(() => {
    const build = document.querySelector('#build')!;
    build.querySelector('input')!.focus();
    return build.contains(document.activeElement);
  })).toBe(false);
  await page.evaluate(() => document.dispatchEvent(new Event('cancel-test-picker')));
  await expect(search(page)).toBeEnabled();
  await expect(drawing(page)).not.toBeFocused();
  expect(await graph(page)).toEqual(before);
});
