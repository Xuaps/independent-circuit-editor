import { test, expect, type Page } from '@playwright/test';
import type { Endpoint, Instance, Project } from '../../src/core/domain/types';
import { graph, inspectProject, moreFiles, observeBrowser, open, place } from './helpers/authoring';

const comparisonAssetPath = '/pushbutton-comparison.circuit.json';
const comparisonAction = (page: Page) => page.getByRole('button', { name: /pushbutton comparison/i });
const port = (instance: Instance, id: string) => `port:${instance.id}/${id}`;

async function chooseForAction(page: Page, choice: 'Cancel' | 'Discard', action: () => Promise<unknown>) {
  const handled = page.waitForEvent('dialog').then(async dialog => {
    expect(dialog.type()).toBe('prompt');
    expect(dialog.message()).toContain('Unsaved or unconfirmed work');
    expect(dialog.defaultValue()).toBe('Cancel');
    await dialog.accept(choice);
  });
  await Promise.all([handled, action()]);
}

function projectNets(project: Project) {
  const parent = new Map<string, string>();
  const key = (endpoint: Endpoint) => endpoint.kind === 'port'
    ? `port:${endpoint.instanceId}/${endpoint.portId}`
    : endpoint.kind === 'junction' ? `junction:${endpoint.junctionId}` : `dangling:${endpoint.position.x}/${endpoint.position.y}`;
  const root = (node: string): string => {
    const p = parent.get(node);
    if (!p) { parent.set(node, node); return node; }
    if (p === node) return node;
    const found = root(p); parent.set(node, found); return found;
  };
  const union = (a: string, b: string) => { const ra = root(a), rb = root(b); if (ra !== rb) parent.set(ra, rb); };
  for (const wire of project.sheets[0]!.wires) union(key(wire.from), key(wire.to));
  return { connected: (a: string, b: string) => root(a) === root(b), root };
}

function assertLessonShape(project: Project) {
  expect(project).toMatchObject({ format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 } });
  expect(project.projectId).not.toBe('project_selfhold');
  expect(project.title).toMatch(/pushbutton|normally open|normally closed/i);
  expect(project.sheets).toHaveLength(1);

  const sheet = project.sheets[0]!;
  const supplies = sheet.instances.filter(instance => instance.definition.id === 'core.dc.supply');
  const noButtons = sheet.instances.filter(instance => instance.definition.id === 'core.pushbutton.no');
  const ncButtons = sheet.instances.filter(instance => instance.definition.id === 'core.pushbutton.nc');
  const lamps = sheet.instances.filter(instance => instance.definition.id === 'core.lamp');
  expect(sheet.instances).toHaveLength(5);
  expect(supplies).toHaveLength(1); expect(noButtons).toHaveLength(1); expect(ncButtons).toHaveLength(1); expect(lamps).toHaveLength(2);
  expect(sheet.instances.some(instance => instance.definition.id.startsWith('core.relay.'))).toBe(false);
  expect(project.devices.filter(device => device.kind === 'dcSupply')).toHaveLength(1);
  expect(project.devices.filter(device => device.kind === 'pushButton')).toHaveLength(2);
  expect(project.devices.filter(device => device.kind === 'lamp')).toHaveLength(2);
  expect(project.devices.some(device => device.kind === 'relay')).toBe(false);
  expect(sheet.instances.every(instance => instance.definition.version === 1)).toBe(true);

  const [supply] = supplies, [noButton] = noButtons, [ncButton] = ncButtons;
  const nets = projectNets(project);
  const branch = (button: Instance) => {
    const matches = lamps.flatMap(lamp => ['p1', 'p2'].flatMap(buttonPort => ['p1', 'p2'].flatMap(lampPort =>
      nets.connected(port(button, buttonPort), port(lamp, lampPort)) ? [{ lamp, buttonPort, lampPort }] : [])));
    expect(matches, `${button.definition.id} must feed exactly one lamp branch`).toHaveLength(1);
    const match = matches[0]!;
    const buttonSupplyPort = match.buttonPort === 'p1' ? 'p2' : 'p1';
    const lampReturnPort = match.lampPort === 'p1' ? 'p2' : 'p1';
    expect(nets.connected(port(button, buttonSupplyPort), port(supply!, 'plus'))).toBe(true);
    expect(nets.connected(port(match.lamp, lampReturnPort), port(supply!, 'minus'))).toBe(true);
    return match.lamp;
  };
  const noLamp = branch(noButton!), ncLamp = branch(ncButton!);
  expect(noLamp.id).not.toBe(ncLamp.id);

  const deviceName = (instance: Instance) => project.devices.find(device => device.id === instance.deviceId)?.name ?? '';
  const branchCopy = (button: Instance, lamp: Instance) => [deviceName(button), button.label, deviceName(lamp), lamp.label].join(' ');
  expect(branchCopy(noButton!, noLamp)).toMatch(/\bNO\b|normally open/i);
  expect(branchCopy(ncButton!, ncLamp)).toMatch(/\bNC\b|normally closed/i);
  for (const instance of [noButton!, ncButton!, noLamp, ncLamp]) {
    expect(instance.label.trim()).not.toBe('');
    expect(instance.markings.showLabel).toBe(true);
  }
  const lessonCopy = [project.title, sheet.name, ...sheet.annotations.map(annotation => annotation.text),
    ...sheet.instances.map(instance => instance.label), ...project.devices.map(device => device.name)].join(' ');
  expect(lessonCopy).toMatch(/(?:\bNO\b|normally open)[\s\S]{0,100}\boff\b|\boff\b[\s\S]{0,100}(?:\bNO\b|normally open)/i);
  expect(lessonCopy).toMatch(/(?:\bNC\b|normally closed)[\s\S]{0,100}\bon\b|\bon\b[\s\S]{0,100}(?:\bNC\b|normally closed)/i);
  return { noButton: noButton!, ncButton: ncButton!, noLamp, ncLamp };
}

test('More files keeps the self-hold example and passively offers a separate pushbutton comparison lesson', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/selfhold.circuit.json' || path === comparisonAssetPath) requests.push(path);
  });
  await page.goto('/');
  await inspectProject(page);
  const blank = await graph(page);
  expect(blank).toMatchObject({ title: 'Untitled circuit', revision: 0, sheets: [{ instances: [], wires: [], junctions: [], annotations: [] }] });
  await expect(page.getByText('Or explore a working circuit: More files → Load example.', { exact: true })).toBeVisible();
  expect(requests).toEqual([]);

  await moreFiles(page);
  const selfHold = page.getByRole('button', { name: 'Load example', exact: true });
  await expect(selfHold).toHaveCount(1);
  await expect(comparisonAction(page)).toHaveCount(1);
  expect(requests).toEqual([]);

  await chooseForAction(page, 'Discard', () => selfHold.click());
  await expect(page.getByRole('heading', { name: 'Objects (7 symbols)', exact: true })).toBeVisible();
  expect((await graph(page)).title).toBe('Relay self-hold');
  expect(requests).toEqual(['/selfhold.circuit.json']);
});

test('guarded pushbutton lesson replacement has the bounded v1 graph and real independent hold behavior', async ({ page }) => {
  const observed = observeBrowser(page);
  await open(page);
  const blank = await graph(page);
  await place(page, 'Lamp', 620, 420);
  const dirty = await graph(page);
  const undoText = await page.getByRole('button', { name: /^Undo \(/ }).textContent();
  const redoText = await page.getByRole('button', { name: /^Redo \(/ }).textContent();
  await expect(page.locator('header')).toContainText('Unsaved changes');

  await moreFiles(page);
  await expect(comparisonAction(page)).toHaveCount(1);
  await chooseForAction(page, 'Cancel', () => comparisonAction(page).click());
  await expect(page.getByTestId('file-status')).toContainText('Switch canceled; drawing and history preserved.');
  expect(await graph(page)).toEqual(dirty);
  const undo = page.getByRole('button', { name: undoText!, exact: true });
  await expect(undo).toBeEnabled();
  await expect(page.getByRole('button', { name: redoText!, exact: true })).toBeDisabled();
  await undo.click(); await expect.poll(() => graph(page)).toEqual({ ...blank, revision: dirty.revision + 1 });
  const redo = page.getByRole('button', { name: 'Redo (1)', exact: true });
  await expect(redo).toBeEnabled(); await redo.click(); await expect.poll(() => graph(page)).toEqual({ ...dirty, revision: dirty.revision + 2 });

  await moreFiles(page);
  await chooseForAction(page, 'Discard', () => comparisonAction(page).click());
  await expect(page.getByRole('heading', { name: 'Objects (5 symbols)', exact: true })).toBeVisible();
  await expect(page.getByTestId('file-status')).toContainText('Design opened');
  const lesson = await graph(page);
  const { noButton, ncButton, noLamp, ncLamp } = assertLessonShape(lesson);
  for (const instance of [noButton, ncButton, noLamp, ncLamp]) {
    const exactLabel = new RegExp(`^${instance.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    const marking = page.locator('svg[data-canvas="true"] text[data-marking="label"]').filter({ hasText: exactLabel });
    await expect(marking).toHaveCount(1); await expect(marking).toBeVisible();
  }

  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Simulation — Running', exact: true })).toBeVisible();
  const noLit = page.locator(`[data-observable="${noLamp.id}/lit"]`);
  const ncLit = page.locator(`[data-observable="${ncLamp.id}/lit"]`);
  const noPressed = page.locator(`[data-observable="${noButton.deviceId}/pressed"]`);
  const ncPressed = page.locator(`[data-observable="${ncButton.deviceId}/pressed"]`);
  await expect(noLit).toContainText('false'); await expect(ncLit).toContainText('true');

  const noActuator = page.locator(`[data-actuator="${noButton.id}"]`);
  await noActuator.focus(); await page.keyboard.down(' ');
  await expect(noPressed).toContainText('true'); await expect(noLit).toContainText('true'); await expect(ncLit).toContainText('true');
  await page.keyboard.up(' ');
  await expect(noPressed).toContainText('false'); await expect(noLit).toContainText('false'); await expect(ncLit).toContainText('true');

  const ncActuator = page.locator(`[data-actuator="${ncButton.id}"]`);
  await ncActuator.focus(); await page.keyboard.down('Enter');
  await expect(ncPressed).toContainText('true'); await expect(noLit).toContainText('false'); await expect(ncLit).toContainText('false');
  await page.keyboard.up('Enter');
  await expect(ncPressed).toContainText('false'); await expect(noLit).toContainText('false'); await expect(ncLit).toContainText('true');

  await page.getByRole('button', { name: 'Stop simulation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Simulation — Editing', exact: true })).toBeVisible();
  expect(await graph(page)).toEqual(lesson);
  expect(observed.errors).toEqual([]); expect(observed.external).toEqual([]);
});
