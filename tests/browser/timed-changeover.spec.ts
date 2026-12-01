import { expect, test, type Page } from '@playwright/test';
import type { Frame } from '../../src/core/engine';
import { timedNcArmed, timedNcChannels, timedNcDone, timedNcKnown, timedNcRest, type TimedNcState } from '../fixtures/catalog-timed-nc-v5';
import { graph, moreFiles, observeBrowser, open, place, reveal } from './helpers/authoring';

const lessonAction = 'Load timed changeover lesson';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function choose(page: Page, choice: 'Cancel' | 'Discard', action: () => Promise<void>) {
  const prompt = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
    const details = [dialog.type(), dialog.defaultValue(), dialog.message()];
    const expected = ['prompt', 'Cancel', 'Unsaved or unconfirmed work. Type Save, Discard, or Cancel. Only APPLIED form changes are saved.'];
    if (details.some((value, i) => value !== expected[i])) await dialog.dismiss();
    expect(details).toEqual(expected);
    await dialog.accept(choice);
  });
  await Promise.all([prompt, action()]);
}

const frameState = (frame: Frame) => timedNcChannels().map(({ target, observable }) => frame.observations.find(row =>
  row.target.kind === target.kind && row.target.id === target.id && row.observable === observable)?.value);

test('loads the guarded timed changeover lesson and its real worker commits delay, interruption and reset', async ({ page }) => {
  const observed = observeBrowser(page);
  await open(page);
  await place(page, 'Lamp', 620, 420);
  await place(page, 'Lamp', 700, 500);
  const forward = await graph(page);
  await button(page, 'Undo (2)').click();
  await expect.poll(() => graph(page)).toEqual(expect.objectContaining({ revision: forward.revision + 1 }));
  const draft = await graph(page);
  const draftBytes = await page.getByTestId('project-json').textContent();
  const recovery = () => page.evaluate(() => localStorage.getItem('independent-circuit:recovery:v1'));
  await expect.poll(recovery).toBe(draftBytes);

  await moreFiles(page);
  for (const existing of ['Load example', 'Load pushbutton comparison', 'Load relay interlock lesson']) {
    await expect(button(page, existing)).toBeEnabled();
  }
  const load = button(page, lessonAction);
  await expect(load, 'More files offers the separate timed lesson').toBeEnabled();
  await choose(page, 'Cancel', () => load.click());
  await expect(page.getByTestId('file-status')).toContainText('Switch canceled; drawing and history preserved.');
  expect(await graph(page)).toEqual(draft);
  expect(await recovery()).toBe(draftBytes);
  await button(page, 'Redo (1)').click();
  await expect.poll(() => graph(page)).toEqual({ ...forward, revision: draft.revision + 1 });
  await button(page, 'Undo (2)').click();
  await expect.poll(() => graph(page)).toEqual({ ...draft, revision: draft.revision + 2 });

  await moreFiles(page);
  await choose(page, 'Discard', () => load.click());
  await expect(page.getByTestId('file-status')).toContainText('Design opened — unconfirmed. No overwrite handle associated.');
  await expect(button(page, 'Undo (0)')).toBeDisabled();
  await expect(button(page, 'Redo (0)')).toBeDisabled();
  const lesson = await graph(page);
  expect(lesson).toMatchObject({ title: 'Timed changeover', projectId: 'project_timed_changeover', formatVersion: 5,
    modelSet: { id: 'core.dc', version: 5 } });
  const canvas = page.locator('svg[data-canvas="true"]');
  for (const text of ['Timer enable', 'On-delay timer', 'NC contact', 'NO contact', 'NC lamp', 'NO lamp',
    'Predict: Which lamp is lit before the delay ends?', 'Ideal DC simulation · Virtual time, not hardware timing.']) {
    await expect(canvas.getByText(text, { exact: true })).toBeVisible();
  }
  const [worker] = await Promise.all([page.waitForEvent('worker', { timeout: 5_000 }), button(page, 'Run').click()]);
  expect(worker.url()).toMatch(/\/worker(?:\.ts|-.*\.js)(?:\?|$)/);
  const simulation = page.getByRole('region', { name: 'Simulation', exact: true });
  const mode = (name: string) => simulation.getByRole('heading', { name: `Simulation — ${name}`, exact: true });
  const time = simulation.getByTestId('runtime-clock');
  const trace = async (): Promise<Frame[]> => JSON.parse((await simulation.getByTestId('runtime-trace').textContent())!);
  async function committed(state: TimedNcState) {
    for (const [i, { target, observable }] of timedNcChannels().entries()) {
      await expect(simulation.locator(`[data-observable="${target.id}/${observable}"]`)).toHaveText(new RegExp(`: ${state[i]}$`));
    }
    await expect(canvas.locator('[data-instance="lamp_nc"] .runtime-glyph')).toHaveAttribute('data-on', String(state[4]));
    await expect(canvas.locator('[data-instance="lamp_no"] .runtime-glyph')).toHaveAttribute('data-on', String(state[5]));
  }
  async function pause() {
    await button(page, 'Pause').click();
    await expect(mode('Paused')).toBeVisible();
    return Number((await time.textContent())!.match(/\d+/)![0]);
  }
  async function stepSwitch(on: boolean, at: number) {
    await button(page, `Set TimerEnable ${on ? 'ON' : 'OFF'}`).click();
    await expect(simulation.getByTestId('pending-intents')).toContainText(`enable: ${on ? 'setOn' : 'setOff'}`);
    await expect(time).toHaveText(`Virtual time: ${at} ms`);
    await committed(on ? timedNcRest : timedNcArmed);
    await button(page, 'Step +1 ms').click();
    await expect(time).toHaveText(`Virtual time: ${at + 1} ms`);
    await committed(on ? timedNcArmed : timedNcRest);
    const frame = (await trace()).at(-1)!;
    // The queued input settles at the paused timestamp; the idle clock then advances by 1 ms.
    expect(frame.atMs).toBe(at);
    return frame;
  }

  await expect(mode('Running')).toBeVisible();
  await reveal(page, 'Live values and electrical details');
  await committed(timedNcRest);
  const at = await pause();
  await moreFiles(page);
  await expect(load).toBeDisabled();
  await page.getByText('More files', { exact: true }).click();
  const interrupted = await stepSwitch(true, at);
  await stepSwitch(false, at + 1);
  await button(page, 'Resume').click();
  await expect(mode('Running')).toBeVisible();
  await expect.poll(async () => Number((await time.textContent())!.match(/\d+/)![0])).toBeGreaterThanOrEqual(interrupted.atMs + 1000);
  await committed(timedNcRest);
  const pulseStates = (await trace()).filter(f => f.atMs >= interrupted.atMs).map(frameState);
  const pulseExpected = [timedNcKnown(timedNcArmed), timedNcKnown(timedNcRest)];
  for (const state of pulseExpected) expect(pulseStates).toContainEqual(state);
  for (const state of pulseStates) expect(pulseExpected).toContainEqual(state);

  const armed = await stepSwitch(true, await pause());
  await button(page, 'Resume').click();
  await committed(timedNcDone);
  const sustainedFrames = (await trace()).filter(f => f.atMs >= armed.atMs);
  const firstDone = sustainedFrames.find(f => {
    const done = frameState(f)[1];
    return done?.quality === 'known' && done.value === true;
  });
  expect(firstDone?.atMs).toBe(armed.atMs + 1000);
  expect(frameState(firstDone!)).toEqual(timedNcKnown(timedNcDone));
  await button(page, 'Set TimerEnable OFF').click();
  await committed(timedNcRest);
  expect(frameState((await trace()).at(-1)!)).toEqual(timedNcKnown(timedNcRest));
  await button(page, 'Stop simulation').click();
  expect(await graph(page)).toEqual(lesson);
  expect(observed).toEqual({ errors: [], external: [] });
});
