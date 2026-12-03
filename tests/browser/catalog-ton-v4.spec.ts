import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Frame } from '../../src/core/engine';
import { blankV2, controllerDefinition } from '../fixtures/catalog-selector-lessons';
import { selectorV3Witness } from '../fixtures/catalog-v3-witness';
import {
  timedNo, tonArmed, tonBlank, tonChannels, tonCoil, tonDone, tonInput, tonOff, tonScenario, type TonIds, type TonState,
} from '../fixtures/catalog-ton-lesson';
import { timedNcProfile } from '../fixtures/catalog-timed-nc-v5';
import { browseParts, revealObjects, bind, connect, graph, open, place, reveal, runtimeMenu } from './helpers/authoring';

const coilName = 'On-delay timer coil (fixed 1 virtual second)';
const contactName = 'Timed NO contact (link to timer)';
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const palette = (page: Page) => page.getByRole('complementary', { name: 'Palette and objects' });
const tile = (page: Page, name: string) => palette(page).getByRole('button', { name, exact: true });
const profile = (page: Page) => page.locator('header.project-bar .project-identity');
const upload = (page: Page, bytes: Buffer) => page.getByLabel('Open circuit file', { exact: true })
  .setInputFiles({ name: 'lesson.circuit.json', mimeType: 'application/json', buffer: bytes });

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
async function download(page: Page) {
  const pending = page.waitForEvent('download', { timeout: 5_000 });
  await button(page, 'Download copy').click();
  const path = (await (await pending).path())!;
  return { path, bytes: await readFile(path) };
}

test.beforeEach(async ({ page }) => {
  // Use the real Blob download path rather than relying on a native OS file picker.
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
});

for (const version of [1, 2, 3]) {
  test(`v${version} timer search is passive; Cancel preserves the draft, Discard opens separate blank v5`, async ({ page }) => {
    const bytes = version === 1 ? await readFile('examples/p0/selfhold.circuit.json')
      : Buffer.from(JSON.stringify(version === 2 ? blankV2 : selectorV3Witness().design));
    await open(page);
    await replace(page, 'Discard', () => upload(page, bytes));
    expect(await graph(page)).toEqual(JSON.parse(bytes.toString()));
    await expect(profile(page)).toContainText(new RegExp(`\\bv${version}\\b`, 'i'));
    await place(page, 'Lamp', 800, 570);
    const draft = await graph(page);
    const search = page.getByLabel('Find a part', { exact: true });
    for (const query of ['on-delay timer', 'timed NO contact']) {
      await search.fill(query);
      await expect(tile(page, coilName)).toHaveCount(0);
      await expect(tile(page, contactName)).toHaveCount(0);
      const guidance = palette(page).getByText(/expanded v5/i).filter({ visible: true });
      await expect(guidance, 'known timer search explains the separate New path').toBeVisible();
      await expect(guidance).toHaveText(/\bNew\b.*\bthis tab\b.*without converting.*save or verify a downloaded copy.*download.*not.*confirmation/i);
      await expect(guidance.getByRole('button')).toHaveCount(0);
    }
    await search.fill('');
    expect(JSON.parse((await download(page)).bytes.toString())).toEqual(draft);
    await expect(page.getByTestId('file-status')).toContainText('NOT confirmed saved');
    await replace(page, 'Cancel', () => button(page, 'New').click());
    expect(await graph(page)).toEqual(draft);
    await replace(page, 'Discard', () => button(page, 'New').click());
    const fresh = await graph(page);
    expect(fresh).toMatchObject({ ...timedNcProfile, revision: 0, devices: [] });
    expect(fresh.projectId).not.toBe(draft.projectId);
    expect(fresh.sheets[0]).toMatchObject({ instances: [], wires: [], junctions: [], annotations: [] });
    await expect(profile(page)).toContainText(/\bv5\b/i);
    for (const [query, expected] of [['on-delay timer', coilName], ['timed NO contact', contactName]] as const) {
      await search.fill(query);
      await expect(tile(page, expected)).toBeEnabled();
    }
  });
}

test.describe('catalog find natural-spacing', () => {
  test.use({ serviceWorkers: 'block' });

  const parts = [
    { query: 'on delay', title: coilName, id: tonCoil, availability: 'The on-delay timer coil and Timed NO contact are available in v4 and v5.' },
    { query: 'a b selector', title: 'A/B selector (controller)', id: controllerDefinition, availability: 'A/B selector parts are available in v3, v4 and v5.' },
    { query: 'on off', title: 'Maintained ON/OFF switch (SPST)', id: 'core.switch.spst', availability: 'The maintained switch is available in v2, v3, v4 and v5.' },
  ] as const;

  async function openSearch(page: Page) {
    const search = page.getByLabel('Find a part', { exact: true });
    const tiles = palette(page).locator('.palette').getByRole('button');
    const guidance = palette(page).getByText('Choose New for a separate Expanded v5 design.');
    const catalog = await tiles.allTextContents();
    const snapshot = async () => ({
      design: await graph(page),
      status: await page.getByTestId('design-status').innerText(),
      selectPressed: await button(page, 'Select / Cancel (Escape)').getAttribute('aria-pressed'),
      draft: await page.evaluate(() => localStorage.getItem('independent-circuit:recovery:v1')),
    });
    const before = await snapshot();
    const origin = new URL(page.url()).origin;
    await page.route(url => url.origin !== origin, route => route.abort());
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));

    return { search, tiles, guidance, async clearAndCheck() {
      expect(await snapshot()).toEqual(before);
      await search.fill('');
      await expect(tiles).toHaveText(catalog);
      await expect(guidance).toHaveCount(0);
      expect(await snapshot()).toEqual(before);
      expect(requests, 'search makes no requests').toEqual([]);
    } };
  }

  test('v4 filters to the matching available tile', async ({ page }) => {
    await open(page);
    await replace(page, 'Discard', () => upload(page, Buffer.from(JSON.stringify(tonBlank))));
    expect(await graph(page)).toEqual(tonBlank);
    const { search, tiles, clearAndCheck } = await openSearch(page);
    const expectOnlyPart = async (query: string, title: string) => {
      await search.fill(query);
      await expect(tile(page, title), `search "${query}" shows "${title}"`).toBeVisible();
      await expect(tiles).toHaveCount(1);
    };
    for (const { title, id } of parts) {
      await expectOnlyPart(title, title);
      await expectOnlyPart(id, title);
    }
    for (const { query, title } of parts) await expectOnlyPart(query, title);
    await expectOnlyPart('on   delay', coilName);
    await clearAndCheck();
  });

  test('v1 shows the existing availability guidance without offering unavailable tiles', async ({ page }) => {
    const bytes = await readFile('examples/p0/selfhold.circuit.json');
    await open(page);
    await replace(page, 'Discard', () => upload(page, bytes));
    expect(await graph(page)).toEqual(JSON.parse(bytes.toString()));
    const { search, tiles, guidance, clearAndCheck } = await openSearch(page);
    const expectUnavailable = async (query: string, availability: string) => {
      await search.fill(query);
      await expect(guidance, `search "${query}" shows availability guidance`).toBeVisible();
      await expect(guidance).toContainText(`${availability} Choose New for a separate Expanded v5 design. This replaces this tab’s design without converting it.`);
      await expect(guidance.getByRole('button')).toHaveCount(0);
      await expect(tiles).toHaveCount(0);
    };
    for (const { title, id, availability } of parts) {
      await expectUnavailable(title, availability);
      await expectUnavailable(id, availability);
    }
    for (const { query, availability } of parts) await expectUnavailable(query, availability);
    await search.fill('Lamp');
    await expect(tile(page, 'Lamp')).toBeVisible();
    await expect(guidance).toHaveCount(0);
    await clearAndCheck();
  });
});

test('v4 browser worker commits bound TON power, automatic expiry and release independently; downloads design only', async ({ page }) => {
  await open(page);
  await replace(page, 'Discard', () => upload(page, Buffer.from(JSON.stringify(tonBlank))));
  expect(await graph(page), 'explicitly opening v4 preserves the fixed on-delay profile').toEqual(tonBlank);
  await expect(profile(page)).toContainText(/\bv4\b.*fixed on-delay/i);
  const source = await place(page, 'DC source', 100, 280);
  await browseParts(page, 'Switches & buttons');
  const switchName = await palette(page).getByRole('button', { name: /maintained.*switch|switch.*SPST/i }).innerText();
  const enable = await place(page, switchName.trim(), 310, 160);
  const coil = await place(page, coilName, 540, 160);
  const contact = await place(page, contactName, 310, 400);
  const lamp = await place(page, 'Lamp', 540, 400);
  expect(coil).toMatchObject({ definition: { id: tonCoil, version: 1 }, deviceId: expect.any(String) });
  expect(contact).toMatchObject({ definition: { id: timedNo, version: 1 }, deviceId: null });
  const ids: TonIds = { enable: enable.id, coil: coil.id, contact: contact.id, lamp: lamp.id, timer: coil.deviceId! };
  for (const [from, to] of [
    [`${source.id}/plus`, `${enable.id}/p1`], [`${enable.id}/p2`, `${coil.id}/a1`], [`${coil.id}/a2`, `${source.id}/minus`],
    [`${source.id}/plus`, `${contact.id}/p1`], [`${contact.id}/p2`, `${lamp.id}/p1`], [`${lamp.id}/p2`, `${source.id}/minus`],
  ] as const) await connect(page, from, to);
  const unassigned = await graph(page);
  expect(unassigned.sheets[0]!.wires).toHaveLength(6);
  expect(unassigned.devices.filter(({ kind }: { kind: string }) => kind === 'onDelayTimer')).toEqual([expect.objectContaining({ id: ids.timer })]);
  await revealObjects(page);
  await tile(page, `Unassigned · ${contactName}`).click();
  const binding = page.getByRole('combobox', { name: 'Bound device', exact: true });
  await expect(binding.locator('option:checked')).toHaveText('Unassigned');
  await expect(page.getByText(/(?:shares|shared|same).*timer state.*(?:not|does not).*wir/i)).toBeVisible();
  await expect(binding.locator(`option[value="${enable.deviceId}"]`)).toHaveCount(0);
  await expect(binding.locator(`option[value="${ids.timer}"]`)).toHaveCount(1);

  const simulation = page.getByRole('region', { name: 'Simulation', exact: true });
  const mode = (name: string) => simulation.getByRole('heading', { name: `Simulation — ${name}`, exact: true });
  const run = button(page, 'Run'), stop = button(page, 'Stop simulation'), step = button(page, 'Step +1 ms');
  await run.click();
  await expect(mode('Faulted')).toBeVisible();
  await expect(simulation.getByRole('alert')).toContainText('UNBOUND_INSTANCE');
  const repair = simulation.getByRole('region', { name: 'Design readiness', exact: true });
  await expect(repair).toContainText(/Stop simulation.*Bound device.*Apply binding/i);
  expect(await graph(page)).toEqual(unassigned);
  await stop.click();
  await bind(page, ids.timer);
  const design = await graph(page);
  expect(design).toEqual({ ...unassigned, revision: unassigned.revision + 1, sheets: unassigned.sheets.map(sheet => ({
    ...sheet, instances: sheet.instances.map(i => i.id === contact.id ? { ...i, deviceId: ids.timer } : i),
  })) });

  const worker = page.waitForEvent('worker', { timeout: 5_000 });
  await run.click();
  expect((await worker).url()).toContain('worker');
  await expect(mode('Running')).toBeVisible();
  const maintained = simulation.getByRole('region', { name: 'Maintained switch controls', exact: true });
  const setOn = maintained.getByRole('button', { name: /\bON\b/ });
  const setOff = maintained.getByRole('button', { name: /\bOFF\b/ });
  const clock = simulation.getByTestId('runtime-clock');
  const time = async () => Number((await clock.textContent())!.match(/\d+/)![0]);
  const channel = (id: string, field: string) => simulation.locator(`[data-observable="${id}/${field}"]`);
  const trace = async (): Promise<Frame[]> => JSON.parse((await simulation.getByTestId('runtime-trace').textContent())!);
  const pending = simulation.getByTestId('pending-intents');
  const projectStates = (observations: Frame['observations']) => tonChannels(ids).map(({ target, observable }) =>
    observations.find(row => row.target.kind === target.kind && row.target.id === target.id && row.observable === observable)?.value);
  const known = (state: TonState) => state.map(value => ({ quality: 'known', value }));
  async function committed(values: TonState) {
    const [powered, done, closed] = values;
    await expect(simulation.getByText(powered ? /(?<!not )\bpowered$/i : /\bnot powered$/i).filter({ visible: true })).toBeVisible();
    await expect(simulation.getByText(new RegExp(`delay complete\\s*:?\\s*${done ? 'yes' : 'no'}\\b`, 'i')).filter({ visible: true })).toBeVisible();
    await expect(simulation.getByText(new RegExp(`^(?:.*contact[^:]*:\\s*)?${closed ? 'closed' : 'open'}$`, 'i')).filter({ visible: true })).toBeVisible();
    for (const [n, { target, observable }] of tonChannels(ids).entries()) await expect(channel(target.id, observable)).toContainText(`${observable}: ${values[n]}`);
  }
  await reveal(page, 'Live values and electrical details');
  await committed(tonOff);
  await button(page, 'Pause').click();
  await expect(mode('Paused')).toBeVisible();
  const pausedAt = await time();
  await setOn.press('Enter');
  await expect(pending).toContainText(`${enable.id}: setOn`);
  await expect(clock).toHaveText(`Virtual time: ${pausedAt} ms`);
  await expect(maintained).toContainText('Committed: OFF (open)');
  await committed(tonOff);
  await step.click();
  await expect(clock).toHaveText(`Virtual time: ${pausedAt + 1} ms`);
  await expect(maintained).toContainText('Committed: ON (closed)');
  await committed(tonArmed);
  const armedAt = (await trace()).at(-1)!.atMs;
  await button(page, 'Resume').click();
  await expect(mode('Running')).toBeVisible();
  await committed(tonDone); // Wait for worker acknowledgement, not a stopwatch.
  const due = (await trace()).at(-1)!;
  expect(due.atMs - armedAt).toBe(1000);
  expect(projectStates(due.observations)).toEqual(known(tonDone));

  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(mode('Paused')).toBeVisible();
  const blurredAt = await time();
  await step.click();
  await expect(clock).toHaveText(`Virtual time: ${blurredAt + 1} ms`);
  await committed(tonDone);
  const saved = await download(page);
  expect(JSON.parse(saved.bytes.toString())).toEqual(design);
  await setOff.click();
  await expect(pending).toContainText(`${enable.id}: setOff`);
  await expect(maintained).toContainText('Committed: ON (closed)');
  await committed(tonDone);
  await step.click();
  await expect(pending).toContainText('Pending intent (0)');
  await expect(maintained).toContainText('Committed: OFF (open)');
  await committed(tonOff);
  const workerTrace = await trace(), offAt = workerTrace.at(-1)!.atMs;
  expect(offAt).toBeGreaterThan(due.atMs);
  const scenario = tonScenario(design, offAt, [tonInput(armedAt, 1, true, enable.id), tonInput(offAt, 2, false, enable.id)],
    [[due.atMs - 1, tonArmed], [due.atMs, tonDone], [offAt, tonOff]], ids);
  const verified = spawnSync(process.execPath, [resolve('dist/cli/index.js'), 'verify', saved.path, '--scenario', '-'], {
    encoding: 'utf8', input: JSON.stringify(scenario), timeout: 5_000, killSignal: 'SIGKILL',
  });
  expect(verified.error).toBeUndefined();
  expect(verified.signal).toBeNull();
  expect(verified.status, verified.stdout + verified.stderr).toBe(0);
  const response = JSON.parse(verified.stdout);
  expect(response).toMatchObject({ apiVersion: 4, ok: true, result: { verificationOutcome: 'passed', observed: { trace: { complete: true } } } });
  expect(response.result.observed.trace.entries).toEqual(workerTrace);
  expect(await readFile(saved.path)).toEqual(saved.bytes);

  await stop.click();
  await expect(mode('Editing')).toBeVisible();
  for (const { target, observable } of tonChannels(ids)) await expect(channel(target.id, observable)).toContainText('unknown (STOPPED)');
  await runtimeMenu(page);
  await button(page, 'Reset runtime').click();
  await expect(simulation.getByTestId('runtime-trace')).toHaveCount(0);
  await replace(page, 'Discard', () => upload(page, saved.bytes));
  expect(await graph(page)).toEqual(design);
  expect((await download(page)).bytes).toEqual(saved.bytes);
  await run.click();
  await expect(mode('Running')).toBeVisible();
  await reveal(page, 'Live values and electrical details');
  await committed(tonOff);
});
