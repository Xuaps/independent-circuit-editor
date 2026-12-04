import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Project } from '../../src/core/domain/types';

const languageKey = 'independent-circuit:language:v1';
const recoveryKey = 'independent-circuit:recovery:v1';
const spanishChoice = (page: Page) => page.getByRole('combobox', { name: 'Idioma del editor', exact: true });
const englishChoice = (page: Page) => page.getByRole('combobox', { name: 'Editor language', exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const objectCount = (page: Page, count: number) => page.getByRole('heading', { name: `Objetos (${count} ${count === 1 ? 'símbolo' : 'símbolos'})`, exact: true });
const graph = async (page: Page): Promise<Project> => JSON.parse((await page.getByTestId('project-json').textContent())!);
const recovery = (page: Page) => page.evaluate(key => localStorage.getItem(key), recoveryKey);

async function chooseSpanishGuard(page: Page, answer: string | null, action: () => Promise<unknown>) {
  const handled = page.waitForEvent('dialog', { timeout: 5000 }).then(async dialog => {
    const kind = dialog.type(), message = dialog.message(), defaultValue = dialog.defaultValue();
    if (kind === 'prompt' && answer !== null) await dialog.accept(answer);
    else await dialog.dismiss();
    expect(kind).toBe('prompt');
    expect(defaultValue).toBe('Cancelar');
    expect(message).toContain('Escribe Guardar, Descartar o Cancelar.');
  });
  await Promise.all([handled, action()]);
}

async function inspectSpanishProject(page: Page) {
  await page.getByText('Área de trabajo avanzada', { exact: true }).click();
  await page.getByText('Historial y datos del proyecto', { exact: true }).click();
  await button(page, 'Inspeccionar JSON del proyecto').click();
}

async function expectInView(control: Locator, width: number) {
  await expect(control).toBeVisible();
  const bounds = await control.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  const witness = await control.evaluate(el => {
    const box = el.getBoundingClientRect(), range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    return {
      center: el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
      // Native select chrome is separate; measure app-owned text in buttons and summaries.
      label: el instanceof HTMLSelectElement || (rects.length > 0 && rects.every(rect =>
        rect.left >= box.left - 1 && rect.right <= box.right + 1 &&
        rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1)),
    };
  });
  expect(witness).toEqual({ center: true, label: true });
}

function expectNoPageOverflow(page: Page) {
  return expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
}

async function openFileStatus(page: Page, expected: RegExp) {
  const summary = page.locator('.file-feedback > summary'), detail = page.getByTestId('file-status');
  await expect(summary).toBeVisible();
  await summary.press('Enter');
  await expect(summary).toBeFocused();
  await expect(detail).toBeVisible();
  await expect(detail).toContainText(expected);
  return summary;
}

async function checkFileStatus(page: Page, expected: RegExp) {
  const summary = await openFileStatus(page, expected);
  await summary.press('Enter');
  await expect(page.getByTestId('file-status')).toBeHidden();
}

test('keyboard language choice stays in place and Build searches Spanish, English and stable IDs', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const html = page.locator('html');
  const english = page.getByRole('combobox', { name: 'Editor language', exact: true });
  const spanish = page.getByRole('combobox', { name: 'Idioma del editor', exact: true });
  await expect(html).toHaveAttribute('lang', 'en');
  await expect(english).toHaveValue('en');
  await page.keyboard.press('Tab');
  await expect(english).toBeFocused();
  await page.keyboard.press('End');
  await expect(html).toHaveAttribute('lang', 'es');
  await expect(spanish).toBeFocused();
  await expect(spanish).toHaveValue('es');
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), languageKey)).toBe('es');
  await expect(spanish).toHaveCSS('outline-style', 'solid');
  const moreFiles = page.locator('.file-menu > summary');
  for (const control of [spanish, button(page, 'Nuevo'), button(page, 'Abrir'), button(page, 'Simular'), moreFiles, page.locator('.file-feedback > summary')]) {
    await expectInView(control, 390);
  }
  await expectNoPageOverflow(page);
  await moreFiles.press('Enter');
  await expectInView(button(page, 'Cargar ejemplo'), 390);
  await expectNoPageOverflow(page);
  await moreFiles.press('Enter');

  const search = page.getByRole('textbox', { name: 'Buscar un componente', exact: true });
  for (const query of ['  LAMPARA ', 'Lamp', 'core.lamp']) {
    await search.fill(query);
    await expect(page.getByRole('button', { name: 'Lámpara', exact: true })).toBeVisible();
  }
  await spanish.focus();
  await page.keyboard.press('Home');
  await expect(html).toHaveAttribute('lang', 'en');
  await expect(english).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Find a part', exact: true })).toHaveValue('core.lamp');
  await expect(page.getByRole('button', { name: 'Lamp', exact: true })).toBeVisible();
});

test('denied preference writes do not revert the tab or claim persistence', async ({ page }) => {
  await page.addInitScript(key => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('Denied', 'QuotaExceededError');
      write.call(this, name, value);
    };
  }, languageKey);
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Editor language', exact: true }).selectOption('es');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.getByText('El idioma cambió en esta pestaña, pero no se pudo guardar la preferencia.', { exact: true })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), languageKey)).toBeNull();
});

test('Spanish example, draft, Undo, live worker and exact downloaded-file reopen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    for (const key of ['showSaveFilePicker', 'showOpenFilePicker']) Object.defineProperty(window, key, { value: undefined, configurable: true });
  });
  await page.goto('/');
  await englishChoice(page).selectOption('es');
  await expect(page.getByRole('img', { name: 'Lienzo del circuito', exact: true })).toBeVisible();
  for (const control of [spanishChoice(page), button(page, 'Descargar copia'), button(page, 'Simular'), page.locator('.file-menu > summary'), page.locator('.file-feedback > summary')]) {
    await expectInView(control, 1440);
  }
  await expectNoPageOverflow(page);
  const canvas = page.locator('[data-canvas]');
  expect((await canvas.boundingBox())!.width).toBe(955);
  await page.getByText('Más archivos', { exact: true }).click();
  await chooseSpanishGuard(page, 'Descartar', () => button(page, 'Cargar ejemplo').click());
  await expect(objectCount(page, 7)).toBeVisible();
  await inspectSpanishProject(page);
  const lesson = JSON.parse(await readFile('public/selfhold.circuit.json', 'utf8'));
  expect(await graph(page)).toEqual(lesson);
  await page.getByRole('textbox', { name: 'Buscar un componente', exact: true }).fill('lampara');
  await button(page, 'Lámpara').click();
  await page.getByRole('spinbutton', { name: 'Cursor X', exact: true }).fill('600');
  await page.getByRole('spinbutton', { name: 'Cursor Y', exact: true }).fill('400');
  await button(page, 'Colocar en coordenadas').click();
  await expect(objectCount(page, 8)).toBeVisible();
  const placed = await graph(page);
  const sourceIds = new Set(lesson.sheets[0].instances.map((instance: { id: string }) => instance.id));
  expect(placed.sheets[0]!.instances.filter(instance => !sourceIds.has(instance.id))).toMatchObject([
    { definition: { id: 'core.lamp' }, transform: { position: { x: 600, y: 400 } } },
  ]);
  const list = page.getByText('Lista de objetos', { exact: true });
  await list.click();
  await button(page, 'S1 · Pulsador NA').click();
  await expect(page.locator('[data-instance="instance_start"]')).toHaveClass('selected');
  await list.click();
  await expect(button(page, 'Eliminar selección')).toBeEnabled();
  const dismissedDelete = page.waitForEvent('dialog', { timeout: 5000 }).then(async dialog => {
    const kind = dialog.type(), message = dialog.message();
    await dialog.dismiss();
    expect(kind).toBe('confirm');
    expect(message).toContain('¿Eliminar los objetos seleccionados?');
    expect(message).toContain('Los extremos de los cables conectados quedarán sueltos (sin conectar).');
  });
  await Promise.all([dismissedDelete, canvas.press('Delete')]);
  expect(await graph(page)).toEqual(placed);
  await expect(button(page, 'Deshacer (1)')).toBeEnabled();
  await expect(button(page, 'Rehacer (0)')).toBeDisabled();
  await expect.poll(() => recovery(page)).not.toBeNull();
  await expect.poll(async () => JSON.parse((await recovery(page))!)).toEqual(placed);
  const beforeSwitch = await recovery(page);
  const viewport = await canvas.getAttribute('viewBox');
  await page.getByText('Dimensiones de la página', { exact: true }).click();
  await page.getByRole('spinbutton', { name: 'Ancho de la página', exact: true }).fill('1234');
  await spanishChoice(page).selectOption('en');
  await expect(englishChoice(page)).toHaveValue('en');
  await expect(button(page, 'Undo (1)')).toBeEnabled();
  await expect(page.getByRole('spinbutton', { name: 'Page width', exact: true })).toHaveValue('1234');
  await expect(canvas).toHaveAttribute('viewBox', viewport!);
  expect(await graph(page)).toEqual(placed);
  expect(await recovery(page)).toBe(beforeSwitch);
  await englishChoice(page).selectOption('es');
  await expect(page.getByRole('spinbutton', { name: 'Ancho de la página', exact: true })).toHaveValue('1234');
  await button(page, 'Deshacer (1)').click();
  await expect(objectCount(page, 7)).toBeVisible();
  await expect(button(page, 'Rehacer (1)')).toBeEnabled();
  const restored = await graph(page);
  expect(restored).toEqual({ ...lesson, revision: restored.revision });

  await Promise.all([page.waitForEvent('worker', { predicate: worker => /\/simulation\/worker\.ts(?:\?|$)/.test(worker.url()), timeout: 5000 }), button(page, 'Simular').click()]);
  await expect(page.getByRole('heading', { name: 'Simulación — En marcha', exact: true })).toBeVisible();
  const relay = page.locator('[data-observable="device_relay/energized"]');
  const pressed = page.locator('[data-observable="device_start/pressed"]');
  await expect(relay).toContainText(/energized: false$/);
  const start = page.locator('[data-actuator="instance_start"]');
  await expect(start).toHaveAccessibleName(/^Mantener pulsado /);
  await start.focus();
  await page.keyboard.down(' ');
  try {
    await expect(pressed).toContainText(/pressed: true$/);
    await expect(relay).toContainText(/energized: true$/);
  } finally { await page.keyboard.up(' '); }
  await expect(pressed).toContainText(/pressed: false$/);
  await spanishChoice(page).selectOption('en');
  await expect(page.getByRole('heading', { name: 'Simulation — Running', exact: true })).toBeVisible();
  await expect(relay).toContainText(/energized: true$/);
  await englishChoice(page).selectOption('es');
  await button(page, 'Detener simulación').click();
  await expect(page.getByRole('heading', { name: 'Simulación — Edición', exact: true })).toBeVisible();
  expect(await graph(page)).toEqual(restored);
  await expect(button(page, 'Rehacer (1)')).toBeEnabled();

  const [copy] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), button(page, 'Descargar copia').click()]);
  expect(await copy.failure()).toBeNull();
  const bytes = await readFile(await copy.path());
  expect(JSON.parse(bytes.toString('utf8'))).toEqual(restored);
  await checkFileStatus(page, /guardado NO confirmado/);
  for (const choice of ['Cancelar', 'Discard', null]) {
    await chooseSpanishGuard(page, choice, () => button(page, 'Nuevo').click());
    await checkFileStatus(page, /Sustitución cancelada/);
    expect(await graph(page)).toEqual(restored);
  }
  const fallbackDownload = page.waitForEvent('download', { timeout: 5000 });
  await chooseSpanishGuard(page, 'Guardar', () => button(page, 'Nuevo').click());
  const fallback = await fallbackDownload;
  expect(await fallback.failure()).toBeNull();
  expect(await readFile(await fallback.path())).toEqual(bytes);
  await checkFileStatus(page, /guardado NO confirmado/);
  await expect(button(page, 'Rehacer (1)')).toBeEnabled();
  expect(await graph(page)).toEqual(restored);

  await chooseSpanishGuard(page, 'Descartar', () => button(page, 'Nuevo').click());
  await expect(objectCount(page, 0)).toBeVisible();
  const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
  await button(page, 'Abrir').click();
  const upload = await chooser;
  await chooseSpanishGuard(page, 'Descartar', () => upload.setFiles({ name: copy.suggestedFilename(), mimeType: 'application/json', buffer: bytes }));
  await expect(objectCount(page, 7)).toBeVisible();
  expect(await graph(page)).toEqual(restored);
  await checkFileStatus(page, /Diseño abierto sin confirmar el guardado/);
});

for (const failure of ['denied', 'close'] as const) test(`Spanish guarded Save ${failure} preserves draft and does not authorize New`, async ({ page }) => {
  await page.addInitScript(({ languageKey, failure }) => {
    localStorage.setItem(languageKey, 'es');
    Object.defineProperty(window, 'showSaveFilePicker', { value: async () => {
      if (failure === 'denied') throw new DOMException('Denied by fixture', 'NotAllowedError');
      return { name: 'example.circuit.json', createWritable: async () => ({ write: async () => {}, close: async () => { throw Error('Fixture close failure'); } }) };
    } });
  }, { languageKey, failure });
  await page.goto('/');
  await inspectSpanishProject(page);
  await button(page, 'Lámpara').click();
  await button(page, 'Colocar en coordenadas').click();
  await expect(objectCount(page, 1)).toBeVisible();
  const project = await graph(page);
  await expect.poll(async () => JSON.parse((await recovery(page)) ?? 'null')).toEqual(project);
  const draft = await recovery(page);
  await chooseSpanishGuard(page, 'Guardar', () => button(page, 'Nuevo').click());
  await expect(page.locator('.file-feedback > summary')).toHaveText('Cambios sin guardar · Revisa el estado del archivo');
  await openFileStatus(page, /La operación de archivo se canceló o falló:/);
  const status = page.getByTestId('file-status');
  await expect(status).toContainText(failure === 'denied' ? 'NotAllowedError' : 'Fixture close failure');
  expect(await graph(page)).toEqual(project);
  expect(await recovery(page)).toBe(draft);
  await expect(button(page, 'Deshacer (1)')).toBeEnabled();
  await spanishChoice(page).selectOption('en');
  await expect(page.locator('.file-feedback > summary')).toHaveText('Unsaved changes · Check file status');
  await expect(status).toBeVisible();
  await expect(status).toContainText('File action canceled or failed:');
});

test('Spanish corrupt recovery stays locked and preserves bytes on discard failure', async ({ page }) => {
  await page.addInitScript(({ languageKey, recoveryKey }) => {
    localStorage.setItem(languageKey, 'es');
    localStorage.setItem(recoveryKey, '{corrupt');
    localStorage.setItem('unrelated', 'keep');
    const remove = Storage.prototype.removeItem;
    let rejectFirst = true;
    Storage.prototype.removeItem = function (key) {
      if (key === recoveryKey && rejectFirst) { rejectFirst = false; throw new DOMException('Denied by fixture', 'SecurityError'); }
      remove.call(this, key);
    };
  }, { languageKey, recoveryKey });
  await page.goto('/');
  const modal = page.getByRole('dialog', { name: 'No se puede abrir la recuperación', exact: true });
  const heading = modal.getByRole('heading');
  await expect(heading).toBeFocused();
  await expect(modal.getByRole('button', { name: 'Restaurar recuperación', exact: true })).toBeDisabled();
  await expect(page.locator('.editor-language select')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(modal).toBeVisible();
  await button(page, 'Descartar recuperación').click();
  await expect(modal.getByRole('alert')).toContainText('Se conserva el registro');
  expect(await recovery(page)).toBe('{corrupt');
  await expect(page.locator('.authoring')).toHaveAttribute('inert', '');
  await button(page, 'Descartar recuperación').click();
  await expect(modal).toBeHidden();
  await expect(button(page, 'Nuevo')).toBeFocused();
  await expect(spanishChoice(page)).toBeEnabled();
  await expect(objectCount(page, 0)).toBeVisible();
  expect(await recovery(page)).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('unrelated'))).toBe('keep');
});
