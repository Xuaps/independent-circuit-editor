import { expect, test } from '@playwright/test';
import { graph, open, place, reveal } from './helpers/authoring';

const label = 'Lamp return terminal P1';

test('Fit circuit and Open contain the rendered left lamp terminal label', async ({ page }) => {
  await open(page);
  const blank = await graph(page);
  const lamp = await place(page, 'Lamp', 300, 200);
  const placed = await graph(page);
  expect(placed.sheets[0]!.instances).toEqual([lamp]);
  expect(lamp).toMatchObject({ definition: { id: 'core.lamp' }, transform: { position: { x: 300, y: 200 }, rotation: 0, mirrorX: false } });

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Select / Cancel (Escape)').click();
  await reveal(page, 'Markings and terminal labels');
  await page.getByLabel('Terminal p1 marking', { exact: true }).fill(label);
  await button('Apply presentation').click();
  await expect.poll(async () => (await graph(page)).revision).toBe(placed.revision + 1);
  const before = await graph(page);
  expect(before.sheets[0]!.instances[0]!.markings).toMatchObject({ showTerminals: true, terminalLabels: { p1: label } });

  const canvas = page.getByRole('img', { name: 'Circuit drawing canvas', exact: true });
  const p1 = canvas.locator(`circle[data-port="${lamp.id}/p1"] + text`);
  await expect(p1).toBeVisible();
  await expect(p1).toHaveAttribute('text-anchor', 'end');
  await expect(p1).toHaveJSProperty('textContent', label);

  const history = page.getByRole('navigation', { name: 'History', exact: true });
  const undo = (count: number) => history.getByRole('button', { name: `Undo (${count})`, exact: true });
  const redo = (count: number) => history.getByRole('button', { name: `Redo (${count})`, exact: true });
  await expect(undo(2)).toBeEnabled();
  await expect(redo(0)).toBeDisabled();

  const unzoomed = await canvas.getAttribute('viewBox');
  await button('Zoom in').click();
  await expect.poll(() => canvas.getAttribute('viewBox')).not.toBe(unzoomed);
  const zoomed = await canvas.getAttribute('viewBox');
  await button('Fit circuit').click();
  await expect.poll(() => canvas.getAttribute('viewBox')).not.toBe(zoomed);

  const { bounds, view } = await p1.evaluate(text => {
    if (!(text instanceof SVGTextElement) || !text.ownerSVGElement) throw new Error('Missing canvas terminal text');
    // Terminal text and the canvas viewBox use the same drawing units (no transformed ancestor).
    const { x, y, width, height } = text.getBBox();
    const { x: vx, y: vy, width: vw, height: vh } = text.ownerSVGElement.viewBox.baseVal;
    return { bounds: { x, y, width, height }, view: { x: vx, y: vy, width: vw, height: vh } };
  });
  expect(await graph(page)).toEqual(before); // Includes the exact revision.
  await expect(undo(2)).toBeEnabled();
  await expect(redo(0)).toBeDisabled();

  // Check that the actual transactions, not just the visible counts, survived Fit.
  await undo(2).click();
  await expect.poll(() => graph(page)).toEqual({ ...placed, revision: before.revision + 1 });
  await undo(1).click();
  await expect.poll(() => graph(page)).toEqual({ ...blank, revision: before.revision + 2 });
  await redo(2).click();
  await expect.poll(() => graph(page)).toEqual({ ...placed, revision: before.revision + 3 });
  await redo(1).click();
  await expect.poll(() => graph(page)).toEqual({ ...before, revision: before.revision + 4 });

  expect(bounds.width).toBeGreaterThan(0);
  expect(bounds.height).toBeGreaterThan(0);
  expect(bounds.y).toBeGreaterThanOrEqual(view.y);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(view.y + view.height);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(view.x + view.width);
  // The protected baseline started at x=242 because it extended both terminal estimates rightward.
  expect(bounds.x, 'the rendered label reaches beyond the old fitted left edge').toBeLessThan(242);
  expect(bounds.x, 'left edge of the rendered p1 label must be inside the fitted viewBox').toBeGreaterThanOrEqual(view.x);

  // The same bounds also initialize the view when a circuit is opened.
  const fitted = `${view.x} ${view.y} ${view.width} ${view.height}`;
  await button('Zoom out').click();
  await expect(canvas).not.toHaveAttribute('viewBox', fitted);
  const reopened = { ...before, title: 'Lamp fit from file' };
  await Promise.all([
    page.waitForEvent('dialog', { timeout: 5000 }).then(dialog => dialog.accept('Discard')),
    page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
      name: 'fit-terminal-markings.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(reopened)),
    }),
  ]);
  await expect.poll(() => graph(page)).toEqual(reopened);
  await expect(canvas).toHaveAttribute('viewBox', fitted);
  await expect(undo(0)).toBeDisabled();
  await expect(redo(0)).toBeDisabled();
});
