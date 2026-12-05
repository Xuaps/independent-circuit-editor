import { expect, test } from '@playwright/test';
import type { Project } from '../../src/core/domain/types';
import { graph, open, reveal } from './helpers/authoring';

test('Page dimensions Apply preserves the untouched loaded height, and Undo and Open reset the form', async ({ page }) => {
  const sheet = {
    id: 'page_dimensions_sheet', name: 'Dimension test sheet', page: { width: 900, height: 500, unit: 'du' },
    instances: [], junctions: [], wires: [], annotations: [],
  } as const;
  const source: Project = {
    format: 'circuit-project', formatVersion: 5, modelSet: { id: 'core.dc', version: 5 },
    projectId: 'page_dimensions_project', title: 'Page dimensions test', revision: 7, devices: [], sheets: [sheet],
  };

  await page.addInitScript(() => {
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: () => {
      document.documentElement.dataset.savePickerCalled = 'true';
      throw new DOMException('No native Save in this test', 'AbortError');
    } });
  });
  const downloads: string[] = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  await open(page);

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const undo = (count: number) => button(`Undo (${count})`);
  const redo = (count: number) => button(`Redo (${count})`);
  const fileStatus = page.getByTestId('file-status');
  const openedStatus = 'Design opened — unconfirmed. No overwrite handle associated. Only applied changes are saved.';
  async function openOverOwnBlank(bytes: string) {
    const guard = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
      const expected = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel' &&
        dialog.message() === 'Unsaved or unconfirmed work. Type Save, Discard, or Cancel. Only APPLIED form changes are saved.';
      if (!expected) await dialog.dismiss();
      expect(expected, 'exact replacement guard before discarding only the test-owned blank').toBe(true);
      await dialog.accept('Discard');
    });
    await Promise.all([guard, page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
      name: 'page-dimensions.circuit.json', mimeType: 'application/json', buffer: Buffer.from(bytes),
    })]);
    await expect(button('New')).toBeEnabled();
    await expect(fileStatus).toHaveText(openedStatus);
  }

  expect(await graph(page)).toMatchObject({
    title: 'Untitled circuit', revision: 0, devices: [],
    sheets: [{ page: { width: 1000, height: 800, unit: 'du' }, instances: [], junctions: [], wires: [], annotations: [] }],
  });
  await reveal(page, 'Page dimensions');
  const dimensions = page.getByText('Page dimensions', { exact: true }).locator('..');
  const width = dimensions.getByLabel('Page width', { exact: true });
  const height = dimensions.getByLabel('Page height', { exact: true });
  const apply = dimensions.getByRole('button', { name: 'Apply page', exact: true });
  async function expectDimensions(w: string, h: string) {
    await expect(dimensions).toHaveJSProperty('open', true);
    await expect(width).toHaveValue(w);
    await expect(height).toHaveValue(h);
  }
  await expectDimensions('1000', '800');

  await openOverOwnBlank(JSON.stringify(source));
  expect(await graph(page)).toEqual(source);
  await expect(page.getByTestId('design-status')).toHaveText(`Content baseline unchanged · revision ${source.revision}`);
  await expect(undo(0)).toBeDisabled();
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas' });
  const viewport = (await canvas.getAttribute('viewBox'))!;

  const loadedValues = [await width.inputValue(), await height.inputValue()];
  await width.fill('940');
  const beforeApply = await graph(page);
  await apply.press('Enter');
  const applied = { ...source, revision: source.revision + 1, sheets: [{ ...sheet, page: { ...sheet.page, width: 940 } }] };
  // Assert the committed graph first: the old form submits 940 × 800, not just a stale displayed height.
  await expect.poll(() => graph(page), { message: 'Width-only Apply keeps the loaded 500 du height' }).toEqual(applied);
  expect(loadedValues).toEqual(['900', '500']);
  expect(beforeApply).toEqual(source);
  await expect(undo(1)).toBeEnabled();
  await expect(redo(0)).toBeDisabled();
  await expect(apply).toBeFocused();
  await expectDimensions('940', '500');
  await expect(canvas).toHaveAttribute('viewBox', viewport);

  await undo(1).click();
  const restored = { ...source, revision: source.revision + 2 };
  await expect.poll(() => graph(page)).toEqual(restored);
  await expect(undo(0)).toBeDisabled();
  await expect(redo(1)).toBeEnabled();
  await expectDimensions('900', '500');
  await expect(canvas).toHaveAttribute('viewBox', viewport);
  await expect(fileStatus).toHaveText(openedStatus);

  // Reopen these exact committed bytes; the unapplied width belongs to the previous Open.
  await width.fill('970');
  await expect(width).toHaveValue('970');
  const currentDocument = (await page.getByTestId('project-json').textContent())!;
  expect(JSON.parse(currentDocument)).toEqual(restored);
  await openOverOwnBlank(currentDocument);
  expect(await graph(page)).toEqual(restored);
  await expect(undo(0)).toBeDisabled();
  await expect(redo(0)).toBeDisabled();
  await expectDimensions('900', '500');

  // Only the file-output paths are observed here; normal local recovery is not a Save.
  await expect(page.locator('html')).not.toHaveAttribute('data-save-picker-called', 'true');
  expect(downloads).toEqual([]);
});

test('Page dimensions refuse blank fields in place and keep width focus on valid implicit Enter', async ({ page }) => {
  const key = 'independent-circuit:recovery:v1';
  await page.clock.install();
  await page.addInitScript(key => {
    let writes = 0;
    Object.defineProperty(window, 'pageDimensionRecoveryWrites', { get: () => writes });
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      setItem.call(this, k, v);
      if (this === localStorage && k === key) writes++;
    };
  }, key);
  const recovery = () => page.evaluate(key => ({
    bytes: localStorage.getItem(key),
    writes: (window as Window & { pageDimensionRecoveryWrites?: number }).pageDimensionRecoveryWrites,
  }), key);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const undo = (count: number) => button(`Undo (${count})`);
  const redo = (count: number) => button(`Redo (${count})`);
  await open(page);
  const before = await graph(page);
  expect(before).toMatchObject({
    title: 'Untitled circuit', revision: 0, devices: [],
    sheets: [{ page: { width: 1000, height: 800, unit: 'du' }, instances: [], junctions: [], wires: [], annotations: [] }],
  });

  // Reopen the test's own blank drawing through Files to establish nonempty recovery bytes and empty history.
  const guard = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
    const matches = dialog.type() === 'prompt' && dialog.defaultValue() === 'Cancel' &&
      dialog.message() === 'Unsaved or unconfirmed work. Type Save, Discard, or Cancel. Only APPLIED form changes are saved.';
    if (!matches) await dialog.dismiss();
    expect(matches).toBe(true);
    await dialog.accept('Discard');
  });
  await Promise.all([guard, page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
    name: 'page-dimensions-blank.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(before)),
  })]);
  await expect(page.getByTestId('file-status')).toHaveText('Design opened — unconfirmed. No overwrite handle associated. Only applied changes are saved.');
  await expect(button('New')).toBeEnabled();
  const json = page.getByTestId('project-json');
  await page.clock.runFor(301);
  const settled = await recovery();
  expect(settled.bytes).toBe(await json.textContent());
  const settledWrites = settled.writes;
  if (settledWrites === undefined) throw new Error('Expected the page dimension recovery write observer');
  expect(settledWrites).toBeGreaterThan(0);
  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas' });
  const viewport = await canvas.getAttribute('viewBox');
  if (viewport === null) throw new Error('Expected the mounted drawing viewport');
  async function expectNoEdit() {
    await page.clock.runFor(301);
    expect(await graph(page)).toEqual(before);
    await expect(canvas).toHaveAttribute('viewBox', viewport!);
    await expect(undo(0)).toBeDisabled();
    await expect(redo(0)).toBeDisabled();
    expect(await recovery()).toEqual(settled);
  }
  await expectNoEdit();

  await reveal(page, 'Page dimensions');
  const dimensions = page.getByText('Page dimensions', { exact: true }).locator('..');
  const width = dimensions.getByLabel('Page width', { exact: true });
  const height = dimensions.getByLabel('Page height', { exact: true });
  const apply = dimensions.getByRole('button', { name: 'Apply page', exact: true });
  await height.fill('820');
  await width.fill('');
  await apply.click();
  expect(await width.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await expect(width).toBeFocused();
  await expect(width).toHaveValue('');
  await expect(height).toHaveValue('820');
  await expectNoEdit();

  await height.fill('');
  await width.fill('940');
  await expect(width).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await height.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await expect(height).toBeFocused();
  await expect(height).toHaveValue('');
  await expect(width).toHaveValue('940');
  await expectNoEdit();

  // Explicit zero still reaches the existing command validation, unlike a missing value.
  await height.fill('800');
  await width.fill('0');
  await apply.click();
  await expect(page.getByRole('button', { name: /^INVALID_SHAPE:/ })).toBeVisible();
  await expectNoEdit();

  await width.fill('940');
  await expect(width).toHaveValue('940');
  await expect(height).toHaveValue('800');
  const editedWidth = await width.elementHandle();
  if (!editedWidth) throw new Error('Expected the mounted Page width input before Enter');
  const sheet = before.sheets[0]!;
  const applied = { ...before, revision: before.revision + 1, sheets: [{ ...sheet, page: { ...sheet.page, width: 940 } }] };
  try {
    await expect(width).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => graph(page)).toEqual(applied);
    expect(await editedWidth.evaluate(input => input.isConnected && input.ownerDocument.activeElement === input),
      'The connected width input that submitted the form retains focus').toBe(true);
  } finally { await editedWidth.dispose(); }
  await expect(undo(1)).toBeEnabled();
  await expect(redo(0)).toBeDisabled();
  await expect(canvas).toHaveAttribute('viewBox', viewport);
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settledWrites + 1 });

  await undo(1).click();
  const restored = { ...before, revision: before.revision + 2 };
  await expect.poll(() => graph(page)).toEqual(restored);
  await expect(undo(0)).toBeDisabled();
  await expect(redo(1)).toBeEnabled();
  await expect(width).toHaveValue('1000');
  await expect(height).toHaveValue('800');
  await expect(canvas).toHaveAttribute('viewBox', viewport);
  await page.clock.runFor(301);
  expect(await recovery()).toEqual({ bytes: await json.textContent(), writes: settledWrites + 2 });
});
