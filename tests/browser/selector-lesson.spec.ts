import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Project } from '../../src/core/domain/types';
import { build, graph, open, place, reveal, revealObjects } from './helpers/authoring';

const lessonPath = 'examples/selector/ab-selector.circuit.json';
const recoveryKey = 'independent-circuit:recovery:v1';

test('the linked v3 lesson protects a draft, binds without rewiring and commits A → B → A', async ({ page }) => {
  const lesson: Project = JSON.parse(await readFile(lessonPath, 'utf8'));
  expect(lesson).toMatchObject({ formatVersion: 3, modelSet: { id: 'core.dc', version: 3 }, revision: 0 });
  expect(lesson.sheets[0]!.instances.filter(i => i.deviceId === null)).toMatchObject([
    { id: 'linked_contact', definition: { id: 'core.selector.ab.contact' } },
  ]);
  expect(lesson.sheets[0]!.wires).toHaveLength(8);

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const undo = (count: number) => button(`Undo (${count})`);
  const redo = (count: number) => button(`Redo (${count})`);
  const draftBytes = () => page.evaluate(key => localStorage.getItem(key), recoveryKey);
  async function openLesson(answer: 'Cancel' | 'Discard') {
    await Promise.all([
      page.waitForEvent('dialog', { timeout: 5000 }).then(async dialog => {
        expect(dialog.type()).toBe('prompt');
        expect(dialog.defaultValue()).toBe('Cancel');
        await dialog.accept(answer);
      }),
      page.getByLabel('Open circuit file', { exact: true }).setInputFiles(lessonPath),
    ]);
    await expect(button('New')).toBeEnabled();
  }

  await open(page);
  await place(page, 'Lamp', 350, 240);
  const first = await graph(page);
  await place(page, 'Lamp', 600, 240);
  const second = await graph(page);
  await undo(2).click();
  const draft = { ...first, revision: second.revision + 1 };
  await expect.poll(() => graph(page)).toEqual(draft);
  await expect.poll(async () => {
    const bytes = await draftBytes();
    return bytes === null ? null : JSON.parse(bytes);
  }).toEqual(draft);
  const beforeCancel = await draftBytes();
  expect(beforeCancel).not.toBeNull();

  await openLesson('Cancel');
  expect(await graph(page)).toEqual(draft);
  expect(await draftBytes()).toBe(beforeCancel);
  await expect(undo(1)).toBeEnabled();
  await expect(redo(1)).toBeEnabled();
  await redo(1).click();
  await expect.poll(() => graph(page)).toEqual({ ...second, revision: draft.revision + 1 });
  await undo(2).click();
  await expect.poll(() => graph(page)).toEqual({ ...draft, revision: draft.revision + 2 });

  await openLesson('Discard');
  await expect.poll(() => graph(page)).toEqual(lesson);
  await expect(page.getByText('Expanded v3 · includes A/B selector', { exact: true })).toBeVisible();
  await expect(undo(0)).toBeDisabled();
  await expect(redo(0)).toBeDisabled();
  await revealObjects(page);
  await build(page).getByRole('button', { name: 'Unassigned · Linked selector contact (2 terminals)', exact: true }).click();
  const binding = page.getByRole('combobox', { name: 'Bound device', exact: true });
  await expect(binding).toHaveValue('');
  await binding.selectOption({ label: 'LessonSelector · selectorAB' });
  await button('Apply binding').click();
  const bound: Project = {
    ...lesson, revision: lesson.revision + 1,
    sheets: lesson.sheets.map(sheet => ({
      ...sheet, instances: sheet.instances.map(i => i.id === 'linked_contact' ? { ...i, deviceId: 'selector' } : i),
    })),
  };
  await expect.poll(() => graph(page)).toEqual(bound);
  await expect(undo(1)).toBeEnabled();

  const simulation = page.getByRole('region', { name: 'Simulation', exact: true });
  const selector = simulation.getByRole('group', { name: 'LessonSelector', exact: true });
  async function committed(position: 'A' | 'B') {
    await expect(selector.getByText(`Committed position: ${position}`, { exact: true })).toBeVisible();
    for (const [lamp, lit] of [['lamp_a_symbol', position === 'A'], ['lamp_b_symbol', position === 'B']] as const) {
      const observable = simulation.locator(`[data-observable="${lamp}/lit"]`);
      await expect(observable).toBeVisible();
      await expect(observable).toContainText(`lit: ${lit}`);
    }
    expect(await graph(page)).toEqual(bound);
  }

  await Promise.all([page.waitForEvent('worker', { timeout: 5000 }), button('Run').click()]);
  await expect(simulation.getByRole('heading', { name: 'Simulation — Running', exact: true })).toBeVisible();
  await reveal(page, 'Live values and electrical details');
  await committed('A');
  await selector.getByRole('button', { name: 'Select B for LessonSelector', exact: true }).click();
  await committed('B');
  await selector.getByRole('button', { name: 'Select A for LessonSelector', exact: true }).click();
  await committed('A');
  await button('Stop simulation').click();
  await expect(button('Run')).toBeEnabled();
  expect(await graph(page)).toEqual(bound);
  await expect(undo(1)).toBeEnabled();
});
