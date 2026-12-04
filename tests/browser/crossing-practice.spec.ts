import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Project } from '../../src/core/domain/types';
import { graph, open, place, reveal } from './helpers/authoring';

const lessonPath = 'examples/wiring/crossing-practice.circuit.json';

test('the linked crossing lesson changes only the chosen end, with committed lamps before, after and after Undo', async ({ page }) => {
  const lesson: Project = JSON.parse(await readFile(lessonPath, 'utf8'));
  expect(lesson).toMatchObject({ formatVersion: 1, modelSet: { id: 'core.dc', version: 1 }, revision: 0 });
  const sheet = lesson.sheets[0]!;
  expect(sheet.wires[0]).toEqual({
    id: 'practice_feed', from: { kind: 'port', instanceId: 'practice_symbol', portId: 'p2' },
    to: { kind: 'dangling', position: { x: 460, y: 290 } }, waypoints: [],
  });
  expect(sheet.junctions[1]).toEqual({ id: 'practice_feed_target', position: { x: 560, y: 290 } });

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const undo = (count: number) => button(`Undo (${count})`);
  const redo = (count: number) => button(`Redo (${count})`);
  const recovery = () => page.evaluate(() => localStorage.getItem('independent-circuit:recovery:v1'));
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

  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await place(page, 'Lamp', 350, 240);
  await expect(undo(1)).toBeEnabled();
  const draft = await graph(page);
  expect(draft.sheets[0]!.instances).toHaveLength(1);
  await expect.poll(async () => JSON.parse((await recovery()) ?? 'null')).toEqual(draft);
  const draftBytes = await recovery();
  await openLesson('Cancel');
  expect(await graph(page)).toEqual(draft);
  expect(await recovery()).toBe(draftBytes);
  await expect(undo(1)).toBeEnabled();
  await expect(redo(0)).toBeDisabled();

  await openLesson('Discard');
  await expect.poll(() => graph(page)).toEqual(lesson);
  await expect(undo(0)).toBeDisabled();
  await expect(redo(0)).toBeDisabled();

  const canvas = page.locator('svg[data-canvas]');
  const practice = canvas.locator('[data-wire="practice_feed"]');
  const reference = canvas.locator('[data-wire="reference_feed"]');
  const sim = page.getByRole('region', { name: 'Simulation', exact: true });
  async function runAndStop(expected: Project, joined: boolean) {
    // The lines still cross away from a junction, even once both belong to the same net via the target.
    await expect(practice.locator('polyline')).toHaveAttribute('points', `160,290 ${joined ? '560' : '460'},290`);
    await expect(reference.locator('polyline')).toHaveAttribute('points', '380,120 380,420 680,420');
    await expect(canvas.locator('circle[cx="380"][cy="290"]')).toHaveCount(0);

    const [worker] = await Promise.all([page.waitForEvent('worker', { timeout: 5000 }), button('Run').click()]);
    expect(worker.url()).toContain('worker');
    await expect(sim.getByRole('heading', { name: 'Simulation — Running', exact: true })).toBeVisible();
    await reveal(page, 'Live values and electrical details');
    await expect(sim.getByText(/^Outcome: active; core committed outcome\./)).toBeVisible();
    await expect(sim.locator('[data-observable="reference/lit"]')).toHaveText('Reference reference · lit: true');
    await expect(sim.locator('[data-observable="practice/lit"]')).toHaveText(`Practice practice · lit: ${joined}`);
    expect(await graph(page)).toEqual(expected);
    await button('Stop simulation').click();
    await expect(button('Run')).toBeEnabled();
    expect(await graph(page)).toEqual(expected);
  }

  await runAndStop(lesson, false);
  await canvas.scrollIntoViewIfNeeded();
  const click = await canvas.evaluate(element => {
    // Select the center of the straight run between Practice and the crossing, without targeting the crossing.
    const point = new DOMPoint(310, 290).matrixTransform((element as SVGSVGElement).getScreenCTM()!);
    const underPointer = document.elementFromPoint(point.x, point.y);
    return { x: point.x, y: point.y, wire: underPointer?.closest('[data-wire]')?.getAttribute('data-wire') };
  });
  expect(click.wire).toBe('practice_feed');
  await page.mouse.click(click.x, click.y);
  await expect(practice).toHaveClass('selected');
  const inspector = page.getByRole('complementary', { name: 'Inspector and wiring', exact: true });
  await expect(inspector.getByRole('heading', { name: 'Wire 1', exact: true })).toBeVisible();
  await expect(inspector.getByText('From practice_symbol/p2 → To dangling:460,290', { exact: true })).toBeVisible();
  await inspector.getByRole('combobox', { name: 'Wire end', exact: true }).selectOption('to');
  await inspector.getByRole('combobox', { name: 'Join endpoint', exact: true }).selectOption({ label: 'Junction 2 (560,290)' });
  await inspector.getByRole('button', { name: 'Join selected wire end', exact: true }).click();
  const joined: Project = { ...lesson, revision: lesson.revision + 1, sheets: [{ ...sheet,
    wires: [{ ...sheet.wires[0]!, to: { kind: 'junction', junctionId: 'practice_feed_target' } }, ...sheet.wires.slice(1)],
  }] };
  await expect.poll(() => graph(page)).toEqual(joined);
  await expect(undo(1)).toBeEnabled();
  await expect(redo(0)).toBeDisabled();
  await runAndStop(joined, true);

  await undo(1).click();
  const restored = { ...lesson, revision: lesson.revision + 2 };
  await expect.poll(() => graph(page)).toEqual(restored);
  await expect(undo(0)).toBeDisabled();
  await expect(redo(1)).toBeEnabled();
  await runAndStop(restored, false);
});
