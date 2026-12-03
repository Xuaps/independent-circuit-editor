import { expect, test, type Page } from '@playwright/test';
import type { Frame } from '../../src/core/engine';
import { timedNo, tonBlank, tonCoil } from '../fixtures/catalog-ton-lesson';
import {
  timedNc, timedNcArmed, timedNcChannels, timedNcDone, timedNcKnown, timedNcProfile, timedNcRest, type TimedNcIds, type TimedNcState,
} from '../fixtures/catalog-timed-nc-v5';
import { browseParts, revealObjects, bind, connect, graph, open, place, reveal, runtimeMenu } from './helpers/authoring';

const coilName = 'On-delay timer coil (fixed 1 virtual second)';
const noName = 'Timed NO contact (link to timer)';
const ncName = 'Timed NC contact (link to timer)';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const palette = (page: Page) => page.getByRole('complementary', { name: 'Palette and objects' });
const tile = (page: Page, name: string) => palette(page).getByRole('button', { name, exact: true });
const profileLabel = (page: Page) => page.locator('header.project-bar .project-identity');

async function replace(page: Page, choice: 'Cancel' | 'Discard', action: () => Promise<void>) {
  const prompt = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
    const type = dialog.type(), message = dialog.message();
    await dialog.accept(choice);
    expect(type).toBe('prompt');
    expect(message).toContain('Unsaved or unconfirmed work');
  });
  await Promise.all([prompt, action()]);
  await expect(button(page, 'New')).toBeEnabled();
}

test('fresh browser uses v5 and offers Timed NC contact (link to timer)', async ({ page }) => {
  await open(page);
  expect(await graph(page), 'fresh browser project must use the separate v5 profile').toMatchObject(timedNcProfile);
  await expect(profileLabel(page)).toContainText(/\bv5\b/i);
  await browseParts(page, 'Timers');
  await expect(tile(page, ncName)).toBeEnabled();
});

test('v4 Timed NC search is passive and guarded New creates a separate blank v5', async ({ page }) => {
  await open(page);
  await replace(page, 'Discard', () => page.getByLabel('Open circuit file', { exact: true }).setInputFiles({
    name: 'timed-no-v4.circuit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(tonBlank)),
  }));
  expect(await graph(page)).toEqual(tonBlank);
  await expect(profileLabel(page)).toContainText(/\bv4\b/i);
  await browseParts(page, 'Timers');
  await expect(tile(page, coilName)).toBeEnabled();
  await expect(tile(page, noName)).toBeEnabled();
  await expect(tile(page, ncName)).toHaveCount(0);
  await place(page, 'Lamp', 600, 300);
  await button(page, 'Select / Cancel (Escape)').click();
  const before = await graph(page);
  const search = page.getByLabel('Find a part', { exact: true });
  await search.fill('timed nc contact');
  await expect(tile(page, ncName)).toHaveCount(0);
  await expect(palette(page).getByText('No matching parts in this profile.')).toBeVisible();
  await search.fill('core.timer.ton.contact.nc');
  await expect(tile(page, ncName)).toHaveCount(0);
  const guidance = palette(page).getByText(/\bv5\b.*\bNew\b|\bNew\b.*\bv5\b/i).filter({ visible: true });
  await expect(guidance).toBeVisible();
  await expect(guidance).toContainText(/without converting/i);
  await expect(guidance.getByRole('button')).toHaveCount(0);
  await expect(guidance.getByRole('link')).toHaveCount(0);
  expect(await graph(page)).toEqual(before);

  const create = () => button(page, 'New').click();
  await replace(page, 'Cancel', create);
  expect(await graph(page)).toEqual(before);
  await replace(page, 'Discard', create);
  const fresh = await graph(page);
  expect(fresh).toMatchObject({ ...timedNcProfile, revision: 0, devices: [] });
  expect(fresh.projectId).not.toBe(before.projectId);
  expect(fresh.sheets[0]).toMatchObject({ instances: [], wires: [], junctions: [], annotations: [] });
  await expect(tile(page, ncName)).toBeEnabled();
});

test('real worker acknowledges complementary Timed NC and NO across Pause, Step, expiry and reset', async ({ page }) => {
  await open(page);
  const source = await place(page, 'DC source', 100, 310);
  const enable = await place(page, 'Maintained ON/OFF switch (SPST)', 300, 140);
  const coil = await place(page, coilName, 580, 140);
  const nc = await place(page, ncName, 300, 400);
  const no = await place(page, noName, 300, 600);
  const ncLamp = await place(page, 'Lamp', 580, 400);
  const noLamp = await place(page, 'Lamp', 580, 600);
  expect(coil).toMatchObject({ definition: { id: tonCoil, version: 1 }, deviceId: expect.any(String) });
  expect(nc).toMatchObject({ definition: { id: timedNc, version: 1 }, deviceId: null });
  expect(no).toMatchObject({ definition: { id: timedNo, version: 1 }, deviceId: null });
  const ids: TimedNcIds = { enable: enable.id, coil: coil.id, timer: coil.deviceId!, nc: nc.id, no: no.id,
    ncLamp: ncLamp.id, noLamp: noLamp.id };
  await connect(page, `${source.id}/plus`, `${enable.id}/p1`);
  await connect(page, `${enable.id}/p2`, `${coil.id}/a1`);
  await connect(page, `${coil.id}/a2`, `${source.id}/minus`);
  for (const [contact, lamp] of [[nc, ncLamp], [no, noLamp]] as const) {
    await connect(page, `${source.id}/plus`, `${contact.id}/p1`);
    await connect(page, `${contact.id}/p2`, `${lamp.id}/p1`);
    await connect(page, `${lamp.id}/p2`, `${source.id}/minus`);
  }

  await revealObjects(page);
  await tile(page, `Unassigned · ${noName}`).click();
  await bind(page, ids.timer);
  await tile(page, `Unassigned · ${ncName}`).click();
  const binding = page.getByRole('combobox', { name: 'Bound device', exact: true });
  await expect(binding).toHaveValue('');
  await expect(binding.locator(`option[value="${enable.deviceId}"]`)).toHaveCount(0);
  await expect(page.getByText(/(?:shares|shared|same).*timer state.*(?:not|does not).*wir/i)).toBeVisible();
  const draft = await graph(page);
  expect(draft.sheets[0]!.wires).toHaveLength(9);
  expect(draft.devices.filter(d => d.kind === 'onDelayTimer')).toEqual([expect.objectContaining({ id: ids.timer })]);

  const simulation = page.getByRole('region', { name: 'Simulation', exact: true });
  const mode = (state: string) => simulation.getByRole('heading', { name: `Simulation — ${state}`, exact: true });
  const run = button(page, 'Run'), stop = button(page, 'Stop simulation'), step = button(page, 'Step +1 ms');
  const ncGlyph = `[data-instance="${ids.nc}"] .runtime-glyph`;
  const ncStatus = simulation.getByRole('status').filter({ hasText: /Timed NC contact:/i });
  await run.click();
  await expect(mode('Faulted')).toBeVisible();
  await expect(simulation.getByRole('alert')).toContainText('UNBOUND_INSTANCE');
  const readiness = simulation.getByRole('region', { name: 'Design readiness', exact: true });
  await expect(readiness).toContainText(/Stop simulation.*Bound device.*Apply binding/i);
  await expect(ncStatus).toContainText(/unavailable|unknown/i);
  await expect(page.locator(ncGlyph)).toHaveAttribute('data-closed', 'unavailable');
  expect(await graph(page)).toEqual(draft);
  await stop.click();
  await bind(page, ids.timer);
  const design = await graph(page);
  expect(design).toEqual({ ...draft, revision: draft.revision + 1, sheets: draft.sheets.map(sheet => ({
    ...sheet, instances: sheet.instances.map(i => i.id === ids.nc ? { ...i, deviceId: ids.timer } : i),
  })) });

  // Capture the first rendered runtime state at startup, without holding or replacing worker messages.
  const [worker, startup] = await Promise.all([
    page.waitForEvent('worker', { timeout: 5_000 }),
    run.evaluate((control, glyphSelector) => new Promise(resolve => {
      const observer = new MutationObserver(() => {
        const glyph = document.querySelector(glyphSelector);
        if (!glyph) return;
        observer.disconnect();
        resolve({ quality: glyph.getAttribute('data-quality'), closed: glyph.getAttribute('data-closed') });
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
      (control as HTMLButtonElement).click();
    }), ncGlyph),
  ]);
  expect(worker.url()).toContain('worker');
  expect(startup).toEqual({ quality: 'unknown', closed: 'unavailable' });
  await expect(mode('Running')).toBeVisible();
  await reveal(page, 'Live values and electrical details');
  const channel = (id: string, name: string) => simulation.locator(`[data-observable="${id}/${name}"]`);
  const trace = async (): Promise<Frame[]> => JSON.parse((await simulation.getByTestId('runtime-trace').textContent())!);
  const clock = simulation.getByTestId('runtime-clock');
  const maintained = simulation.getByRole('region', { name: 'Maintained switch controls', exact: true });
  const pending = simulation.getByTestId('pending-intents');
  async function committed(state: TimedNcState) {
    for (const [index, { target, observable }] of timedNcChannels(ids).entries()) {
      await expect(channel(target.id, observable)).toContainText(`${observable}: ${state[index]}`);
    }
    await expect(ncStatus).toContainText(state[2] ? /:\s*closed\b/i : /:\s*open\b/i);
    await expect(page.locator(ncGlyph)).toHaveAttribute('data-quality', 'known');
    await expect(page.locator(ncGlyph)).toHaveAttribute('data-closed', String(state[2]));
    await expect(page.locator(`[data-instance="${ids.ncLamp}"] .runtime-glyph`)).toHaveAttribute('data-on', String(state[4]));
    await expect(page.locator(`[data-instance="${ids.noLamp}"] .runtime-glyph`)).toHaveAttribute('data-on', String(state[5]));
  }
  function frameState(frame: Frame) {
    return timedNcChannels(ids).map(({ target, observable }) => frame.observations.find(row =>
      row.target.kind === target.kind && row.target.id === target.id && row.observable === observable)?.value);
  }
  await committed(timedNcRest);
  await button(page, 'Pause').click();
  await expect(mode('Paused')).toBeVisible();
  const pausedAt = Number((await clock.textContent())!.match(/\d+/)![0]);
  await maintained.getByRole('button', { name: /\bON\b/ }).press('Enter');
  await expect(pending).toContainText(`${ids.enable}: setOn`);
  await expect(clock).toHaveText(`Virtual time: ${pausedAt} ms`);
  await committed(timedNcRest);
  await step.click();
  await expect(clock).toHaveText(`Virtual time: ${pausedAt + 1} ms`);
  await committed(timedNcArmed);
  const armed = (await trace()).at(-1)!;
  expect(frameState(armed)).toEqual(timedNcKnown(timedNcArmed));
  await button(page, 'Resume').click();
  await expect(mode('Running')).toBeVisible();
  await committed(timedNcDone);
  const due = (await trace()).at(-1)!;
  expect(due.atMs - armed.atMs).toBe(1000);
  expect(frameState(due)).toEqual(timedNcKnown(timedNcDone));

  await runtimeMenu(page);
  await button(page, 'Reset runtime').click();
  await expect(run).toBeVisible();
  await expect(simulation.getByTestId('runtime-trace')).toHaveCount(0);
  expect(await graph(page)).toEqual(design);
  await run.click();
  await expect(mode('Running')).toBeVisible();
  await reveal(page, 'Live values and electrical details');
  await committed(timedNcRest);
});
