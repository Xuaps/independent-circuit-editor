import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { DeviceKind, Endpoint, Project } from '../../src/core/domain/types';
import { graph, moreFiles, observeBrowser, open, place, reveal } from './helpers/authoring';

const assetPath = '/relay-interlock.circuit.json';
const title = 'Relay interlock — sequential requests (ideal DC)';
const loadAction = 'Load relay interlock lesson';
const port = (instanceId: string, portId: string): Endpoint => ({ kind: 'port', instanceId, portId });

async function chooseReplacement(page: Page, choice: 'Cancel' | 'Discard', action: () => Promise<unknown>) {
  const prompt = page.waitForEvent('dialog', { timeout: 5_000 }).then(async dialog => {
    const details = { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() };
    const message = 'Unsaved or unconfirmed work. Type Save, Discard, or Cancel. Only APPLIED form changes are saved.';
    if (details.type !== 'prompt' || details.message !== message || details.defaultValue !== 'Cancel') await dialog.dismiss();
    expect(details).toEqual({ type: 'prompt', message, defaultValue: 'Cancel' });
    await dialog.accept(choice);
  });
  await Promise.all([prompt, action()]);
}

async function expectLesson(page: Page, lesson: Project) {
  expect(lesson).toMatchObject({ title, format: 'circuit-project', formatVersion: 2, modelSet: { id: 'core.dc', version: 2 }, projectId: 'project_ab_interlock' });
  expect(lesson.sheets).toHaveLength(1);
  const sheet = lesson.sheets[0]!;
  expect(sheet.instances).toHaveLength(9);
  expect(lesson.devices).toHaveLength(7); // Cross-NC observers share the existing relay devices.
  expect(sheet.wires).toHaveLength(12);
  expect(sheet.junctions).toEqual([]);
  const drawing = page.locator('svg[data-canvas="true"]');
  const copy = [sheet.name, ...sheet.annotations.map(a => a.text)].join('\n');
  function part(id: string, definition: string, deviceId: string, kind: DeviceKind, label?: RegExp) {
    const instance = sheet.instances.find(i => i.id === id);
    expect(instance, id).toMatchObject({ definition: { id: definition, version: 1 }, deviceId });
    const device = lesson.devices.find(d => d.id === deviceId);
    expect(device, deviceId).toMatchObject({ kind });
    if (label) {
      const visibleLabel = [instance!.markings.showLabel && instance!.label, instance!.markings.showDeviceName && device!.name].filter(Boolean).join(' ');
      expect(visibleLabel, `${id} drawing label`).toMatch(label);
    }
    return device!;
  }
  const supply = part('source', 'core.dc.supply', 'device_supply', 'dcSupply');
  expect(supply.parameters).toEqual({ nominalVoltageV: 24 });
  for (const [branch, opposite] of [['a', 'b'], ['b', 'a']] as const) {
    const side = branch.toUpperCase(), other = opposite.toUpperCase();
    const request = `request_${branch}`, nc = `nc_k${opposite}_for_${branch}`, coil = `coil_k${branch}`, lamp = `lamp_${branch}`;
    const suffix = new RegExp(`(?:\\b${side}\\b|Request${side}|Relay${side}|Lamp${side}|\\bK${side}\\b)`, 'i');
    part(request, 'core.switch.spst', `device_request_${branch}`, 'maintainedSwitch', suffix);
    part(coil, 'core.relay.coil', `device_k${branch}`, 'relay', suffix);
    part(lamp, 'core.lamp', `device_lamp_${branch}`, 'lamp', suffix);
    const ncDevice = `(?:\\b${other}\\b|Relay${other}|\\bK${other}\\b)`, ncType = '(?:\\bNC\\b|normally closed)';
    part(nc, 'core.relay.contact.nc', `device_k${opposite}`, 'relay', new RegExp(`${ncType}.*${ncDevice}|${ncDevice}.*${ncType}`, 'i'));
    expect(copy).toMatch(new RegExp(`\\b${side}\\s+(?:row|branch)\\b|\\b(?:row|branch)\\s+${side}\\b`, 'i'));
    for (const [role, from, to] of [
      ['feed', port('source', 'plus'), port(request, 'p1')],
      ['gate', port(request, 'p2'), port(nc, 'p1')],
      ['coil_hot', port(nc, 'p2'), port(coil, 'a1')],
      ['lamp_hot', port(nc, 'p2'), port(lamp, 'p1')],
      ['coil_return', port(coil, 'a2'), port('source', 'minus')],
      ['lamp_return', port(lamp, 'p2'), port('source', 'minus')],
    ] as const) {
      const id = `wire_${branch}_${role}`;
      expect(sheet.wires.find(w => w.id === id), id).toMatchObject({ from, to });
    }
  }
  const teachingCopy = `${copy}\n${lesson.title}`;
  expect(copy).toMatch(/\bA\b.{0,12}\bon\b.{0,35}\bB\b.{0,12}\bon\b.{0,35}\bA\b.{0,12}\boff\b.{0,35}\bB\b.{0,12}\boff\b/i);
  expect(copy).toMatch(/(?:\brequest\s*B\b|\bB(?:['’]s)?\s+request\b).{0,60}(?:closed|\bon\b).{0,100}lamp.{0,40}(?:dark|\boff\b)/i);
  expect(teachingCopy).toMatch(/ideal DC/i);
  expect(copy).toMatch(/\b(?:shown sequence|sequence shown|sequence only|only.{0,20}sequence)\b/i);
  expect(copy).toMatch(/\b(?:not|no)\b.{0,25}\bsafety interlock\b/i);
  expect(copy).toMatch(/\b(?:not|no)\b.{0,70}\b(?:physical |real )?motor\b/i);
  for (const annotation of sheet.annotations) await expect(drawing.getByText(annotation.text, { exact: true })).toBeVisible();
}

const channels = ['request_a/closed', 'request_b/closed', 'device_ka/energized', 'device_kb/energized',
  'nc_kb_for_a/closed', 'nc_ka_for_b/closed', 'lamp_a/lit', 'lamp_b/lit'];

async function expectCommitted(page: Page, values: boolean[]) {
  await expect.poll(async () => {
    const committed = await page.locator('[data-observable]').evaluateAll(rows => Object.fromEntries(rows.map(row => [
      row.getAttribute('data-observable'), row.textContent?.match(/: (true|false)$/)?.[1],
    ])));
    return Object.fromEntries(channels.map(id => [id, committed[id]]));
  }).toEqual(Object.fromEntries(channels.map((id, i) => [id, String(values[i])])));
}

test('More files guards the separate relay interlock lesson and its v2 worker demonstrates sequential requests without saving runtime', async ({ page }) => {
  const observed = observeBrowser(page);
  const lessonRequests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (['/selfhold.circuit.json', '/pushbutton-comparison.circuit.json', assetPath].includes(path)) lessonRequests.push(path);
  });
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); });
  await open(page);
  expect(await graph(page)).toMatchObject({ title: 'Untitled circuit', revision: 0, formatVersion: 4, modelSet: { id: 'core.dc', version: 4 },
    sheets: [{ instances: [], wires: [], junctions: [], annotations: [] }] });
  await expect(page.getByText('Or explore a working circuit: More files → Load example.', { exact: true })).toBeVisible();
  await moreFiles(page);
  const files = page.getByText('More files', { exact: true }).locator('..');
  const selfHold = files.getByRole('button', { name: 'Load example', exact: true });
  const comparison = files.getByRole('button', { name: 'Load pushbutton comparison', exact: true });
  const interlock = files.getByRole('button', { name: loadAction, exact: true });
  await expect(selfHold).toBeEnabled();
  await expect(comparison).toBeEnabled();
  expect(lessonRequests).toEqual([]);
  await page.getByText('More files', { exact: true }).click();

  await place(page, 'Lamp', 620, 420);
  await place(page, 'Lamp', 700, 500);
  const forward = await graph(page);
  await page.getByRole('button', { name: 'Undo (2)', exact: true }).click();
  await expect.poll(async () => (await graph(page)).revision).toBe(forward.revision + 1);
  const dirty = await graph(page);
  const undo = page.getByRole('button', { name: 'Undo (1)', exact: true });
  const redo = page.getByRole('button', { name: 'Redo (1)', exact: true });
  await expect(page.getByTestId('design-status')).toContainText('Unsaved changes');
  await expect(undo).toBeEnabled();
  await expect(redo).toBeEnabled();
  const recovery = () => page.evaluate(() => localStorage.getItem('independent-circuit:recovery:v1'));
  const dirtyBytes = (await page.getByTestId('project-json').textContent())!;
  await expect.poll(recovery).toBe(dirtyBytes);
  await moreFiles(page);
  await expect(selfHold).toBeVisible();
  expect(await interlock.count(), 'More files should offer the separate relay interlock lesson before any prompt').toBe(1);
  await chooseReplacement(page, 'Cancel', () => interlock.click());
  await expect(page.getByTestId('file-status')).toContainText('Switch canceled; drawing and history preserved.');
  expect(await graph(page)).toEqual(dirty);
  expect(await recovery()).toBe(dirtyBytes);
  await expect(undo).toBeEnabled();
  await expect(redo).toBeEnabled();
  await redo.click();
  await expect.poll(() => graph(page)).toEqual({ ...forward, revision: dirty.revision + 1 });
  await page.getByRole('button', { name: 'Undo (2)', exact: true }).click();
  await expect.poll(() => graph(page)).toEqual({ ...dirty, revision: dirty.revision + 2 });

  await moreFiles(page);
  await chooseReplacement(page, 'Discard', () => interlock.click());
  await expect(page.getByTestId('file-status')).toContainText('Design opened — unconfirmed. No overwrite handle associated.');
  await expect(page.getByRole('heading', { name: 'Objects (9 symbols)', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo (0)', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Redo (0)', exact: true })).toBeDisabled();
  expect(lessonRequests).toContain(assetPath);
  const lesson = await graph(page);
  await expectLesson(page, lesson);
  const shipped: Project = JSON.parse(await readFile(new URL('../../public/relay-interlock.circuit.json', import.meta.url), 'utf8'));
  const byId = <T extends { id: string }>(items: readonly T[]) => [...items].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  expect(lesson).toEqual({ ...shipped, devices: byId(shipped.devices), sheets: byId(shipped.sheets).map(sheet => ({
    ...sheet, instances: byId(sheet.instances), junctions: byId(sheet.junctions), wires: byId(sheet.wires), annotations: byId(sheet.annotations),
  })) });
  const lessonBytes = (await page.getByTestId('project-json').textContent())!;
  await expect(page.locator('.file-feedback > summary')).toHaveText('Not confirmed saved');
  await expect.poll(recovery).toBe(lessonBytes);

  const worker = page.waitForEvent('worker', { timeout: 5_000 });
  const run = page.getByRole('button', { name: 'Run', exact: true });
  await run.click();
  expect((await worker).url()).toMatch(/\/worker(?:\.ts|-.*\.js)(?:\?|$)/);
  await expect(page.getByRole('heading', { name: 'Simulation — Running', exact: true })).toBeVisible();
  await expect(run).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Open circuit file', { exact: true })).toBeDisabled();
  await moreFiles(page);
  for (const action of [selfHold, comparison, interlock]) await expect(action).toBeDisabled();
  await reveal(page, 'Live values and electrical details');
  const setRequest = (side: 'a' | 'b', state: 'ON' | 'OFF') => {
    const name = lesson.devices.find(d => d.id === `device_request_${side}`)!.name;
    return page.getByRole('button', { name: `Set ${name} ${state}`, exact: true }).click();
  };
  const off = [false, false, false, false, true, true, false, false];
  await expectCommitted(page, off);
  await setRequest('a', 'ON');
  await expectCommitted(page, [true, false, true, false, true, false, true, false]);
  await setRequest('b', 'ON');
  await expectCommitted(page, [true, true, true, false, true, false, true, false]);
  await setRequest('a', 'OFF');
  await expectCommitted(page, [false, true, false, true, false, true, false, true]);

  const downloading = page.waitForEvent('download', { timeout: 5_000 });
  await page.getByRole('button', { name: 'Download copy', exact: true }).click();
  expect(JSON.parse(await readFile((await (await downloading).path())!, 'utf8'))).toEqual(lesson);
  await setRequest('b', 'OFF');
  await expectCommitted(page, off);
  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  await expect(run).toBeEnabled();
  expect(await graph(page)).toEqual(lesson);
  expect(observed.errors).toEqual([]);
  expect(observed.external).toEqual([]);
});
