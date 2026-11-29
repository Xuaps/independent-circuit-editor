import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import commonV1 from '../../design/contracts/v1/common.schema.json';
import operationsV1 from '../../design/contracts/v1/operations.schema.json';
import profileV1 from '../../design/contracts/v1/profile.schema.json';
import projectV1 from '../../design/contracts/v1/project.schema.json';
import responseV1 from '../../design/contracts/v1/response.schema.json';
import scenarioV1 from '../../design/contracts/v1/scenario.schema.json';
import { createSession } from '../../src/core/session';

// A strict old consumer stays pinned to frozen schemas even when the current loader can read both versions.
const v1Reader = new Ajv2020({ schemas: [commonV1, profileV1, projectV1, operationsV1, scenarioV1, responseV1],
  strictTypes: false, allowUnionTypes: true, validateFormats: false });
const frozenV1 = (schema: { $id: string }, data: unknown) => v1Reader.getSchema(schema.$id)!(data);
const entry = resolve('dist/cli/index.js');
const v1 = { formatVersion: 1, modelSet: { id: 'core.dc', version: 1 } };
const v2 = { formatVersion: 2, modelSet: { id: 'core.dc', version: 2 } };
const optIn = ['--model-set', 'core.dc:2'];
const ownExample = (name: string) => readFileSync(resolve('examples/p0', name));
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'circuit-catalog-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function read(name: string) { return readFileSync(join(dir, name)); }
function put(name: string, value: unknown) {
  writeFileSync(join(dir, name), Buffer.isBuffer(value) ? value : JSON.stringify(value));
}
function cli(args: string[], ok = true) {
  const child = spawnSync(process.execPath, [entry, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
  });
  const diagnostic = `${args.join(' ')}\n${child.stdout}${child.stderr}`;
  expect(child.error, diagnostic).toBeUndefined();
  expect(child.signal, diagnostic).toBeNull();
  expect(child.status, diagnostic).not.toBeNull();
  expect(child.status === 0, diagnostic).toBe(ok);
  expect(child.stdout.trim().split('\n'), diagnostic).toHaveLength(1);
  const envelope = JSON.parse(child.stdout);
  expect(envelope, diagnostic).toMatchObject({ ok, exitCode: child.status });
  if (!ok) {
    expect([1, 2], diagnostic).toContain(envelope.apiVersion);
    expect(envelope.diagnostics, diagnostic).toContainEqual(expect.objectContaining({ severity: 'error' }));
  }
  return envelope;
}
function inventory() {
  return readdirSync(dir).sort().map(name => ({ name, bytes: read(name) }));
}
function rejectWithoutWriting(args: string[], command: string) {
  const before = inventory();
  expect(cli(args, false)).toMatchObject({ command });
  expect(inventory()).toEqual(before);
}

it('built CLI new defaults to v1 and emits an inspectable v2 project only on explicit opt-in', () => {
  expect(cli(['new', '--output', 'v1.circuit.json'])).toMatchObject({ apiVersion: 1, command: 'new' });
  expect(JSON.parse(read('v1.circuit.json').toString())).toMatchObject(v1);

  const created = cli(['new', '--output', 'v2.circuit.json', ...optIn]);
  const project = JSON.parse(read('v2.circuit.json').toString());
  expect(project).toMatchObject({ format: 'circuit-project', ...v2, revision: 0, devices: [] });
  expect(created).toMatchObject({ apiVersion: 2, command: 'new', result: { project: { modelSet: v2.modelSet } } });
  expect(cli(['inspect', 'v2.circuit.json'])).toMatchObject({ apiVersion: 2, command: 'inspect', result: { project } });
});

it('built CLI library opt-in adds only the maintained switch and leaves the default seven model identities', () => {
  const original = cli(['library', 'list']);
  expect(original).toMatchObject({ apiVersion: 1, result: { profile: { modelSet: v1.modelSet } } });
  const originalDefinitions: { id: string; version: number }[] = original.result.profile.definitions;
  expect(originalDefinitions).toHaveLength(7);

  const expanded = cli(['library', 'list', ...optIn]);
  expect(expanded).toMatchObject({ apiVersion: 2, result: { profile: { modelSet: v2.modelSet } } });
  const definitions: { id: string; version: number; actions: string[] }[] = expanded.result.profile.definitions;
  expect(definitions).toHaveLength(8);
  expect(definitions.map(({ id, version }) => ({ id, version }))).toEqual(expect.arrayContaining(
    originalDefinitions.map(({ id, version }) => ({ id, version })),
  ));
  const maintained = definitions.find(definition => definition.id === 'core.switch.spst');
  expect(maintained).toBeDefined();
  expect([...maintained!.actions].sort()).toEqual(['setOff', 'setOn']);
  expect(cli(['library', 'describe', 'core.switch.spst', ...optIn])).toMatchObject({
    apiVersion: 2, result: { modelSet: v2.modelSet, definition: maintained },
  });
});

function blankProject(profile: typeof v1 | typeof v2) {
  return {
    format: 'circuit-project', ...profile, projectId: 'project_selfhold', revision: 0, title: 'Catalog profile test',
    devices: [], sheets: [{ id: 'sheet_control', name: 'Sheet 1', page: { width: 1000, height: 700, unit: 'du' },
      instances: [], wires: [], junctions: [], annotations: [] }],
  };
}
const apply = (project: string, operations: string, output: string) => ['edit', 'apply', project, '--operations', operations, '--output', output];

it('inspect accepts both exact profiles and rejects mixed project discriminators without guessing or writing', () => {
  const original = blankProject(v1), expanded = blankProject(v2);
  put('v1.circuit.json', original);
  put('v2.circuit.json', expanded);
  put('format-2-profile-1.circuit.json', { ...expanded, modelSet: v1.modelSet });
  put('format-1-profile-2.circuit.json', { ...expanded, formatVersion: 1 });
  expect(frozenV1(projectV1, original)).toBe(true);
  expect(frozenV1(projectV1, expanded)).toBe(false);
  expect(cli(['inspect', 'v1.circuit.json']).result.project).toEqual(original);
  for (const input of ['format-2-profile-1.circuit.json', 'format-1-profile-2.circuit.json']) {
    rejectWithoutWriting(['inspect', input], 'inspect');
  }
  expect(cli(['inspect', 'v2.circuit.json'])).toMatchObject({ apiVersion: 2, result: { project: expanded } });
});

it('edit apply rejects a valid v1 operation batch against v2 despite matching project ID and revision', () => {
  const original = blankProject(v1), expanded = blankProject(v2);
  put('v1.circuit.json', original);
  put('v2.circuit.json', expanded);
  put('build.operations.json', ownExample('build-selfhold.operations.json'));
  expect(cli(apply('v1.circuit.json', 'build.operations.json', 'v1-wired.circuit.json')).result.project).toMatchObject({ revision: 1 });
  expect(cli(['inspect', 'v2.circuit.json']).result.project).toEqual(expanded);
  rejectWithoutWriting(apply('v2.circuit.json', 'build.operations.json', 'must-not-exist.circuit.json'), 'edit.apply');
});

const switchInstance = 'symbol_switch', lampInstance = 'symbol_lamp', returnWire = 'wire_lamp_return';
type Point = { x: number; y: number };
type Port = { id: string; anchor: Point };
function switchedLamp() {
  const discovery = cli(['library', 'describe', 'core.switch.spst', ...optIn]);
  expect(discovery).toMatchObject({ apiVersion: 2, result: { modelSet: v2.modelSet, definition: { id: 'core.switch.spst' } } });
  const spst: { id: string; version: number; deviceKind: string; ports: Port[] } = discovery.result.definition;
  expect(spst.ports).toHaveLength(2);
  const blank = blankProject(v2), sheet = blank.sheets[0]!;
  const device = (id: string, name: string, kind: string, parameters: object) => ({ id, name, kind, parameters, initial: {} });
  const devices = [device('device_lamp', 'H1', 'lamp', { color: 'amber' }),
    device('device_source', 'G1', 'dcSupply', { nominalVoltageV: 24 }), device('device_switch', 'S1', spst.deviceKind, {})];
  const symbol = (id: string, deviceId: string, definition: { id: string; version: number }, x: number) => ({
    id, deviceId, definition, variant: 'default', parameters: {}, label: '',
    transform: { position: { x, y: 200 }, rotation: 0, mirrorX: false },
    markings: { showDeviceName: true, showLabel: true, showTerminals: true, terminalLabels: {} },
  });
  const lamp = symbol(lampInstance, 'device_lamp', { id: 'core.lamp', version: 1 }, 500);
  const source = symbol('symbol_source', 'device_source', { id: 'core.dc.supply', version: 1 }, 100);
  const maintained = symbol(switchInstance, 'device_switch', { id: spst.id, version: spst.version }, 300);
  const instances = [lamp, source, maintained];
  const terminal = (instance: typeof source, portId: string, anchor: Point) => ({
    endpoint: { kind: 'port', instanceId: instance.id, portId },
    point: { x: instance.transform.position.x + anchor.x, y: instance.transform.position.y + anchor.y },
  });
  const wire = (id: string, from: ReturnType<typeof terminal>, to: ReturnType<typeof terminal>, returnPath = false) => {
    const y = Math.max(from.point.y, to.point.y) + 80;
    const waypoints = returnPath ? [{ x: from.point.x, y }, { x: to.point.x, y }]
      : from.point.y === to.point.y ? [] : [{ x: to.point.x, y: from.point.y }];
    return { id, from: from.endpoint, to: to.endpoint, waypoints };
  };
  const [first, second] = spst.ports;
  const wires = [
    wire(returnWire, terminal(lamp, 'p2', { x: 20, y: 0 }), terminal(source, 'minus', { x: 0, y: 30 }), true),
    wire('wire_positive', terminal(source, 'plus', { x: 0, y: -30 }), terminal(maintained, first!.id, first!.anchor)),
    wire('wire_switched', terminal(maintained, second!.id, second!.anchor), terminal(lamp, 'p1', { x: -20, y: 0 })),
  ];
  const batch = {
    format: 'circuit-operations', formatVersion: 2,
    target: { projectId: blank.projectId, expectedRevision: blank.revision, modelSet: blank.modelSet },
    operations: [
      ...devices.map(device => ({ op: 'device.create', device })),
      ...instances.map(instance => ({ op: 'instance.place', sheetId: sheet.id, instance })),
      ...wires.map(wire => ({ op: 'wire.add', sheetId: sheet.id, wire })),
    ],
  };
  const wired = { ...blank, revision: 1, devices, sheets: [{ ...sheet, instances, wires }] };
  return { blank, batch, wired };
}

it('edit apply accepts v2 operations, saves the exact bound switch design and rejects the same batch on v1', () => {
  const { blank, batch, wired } = switchedLamp();
  put('v1.circuit.json', blankProject(v1));
  put('v2.circuit.json', blank);
  put('switch.operations.json', batch);
  expect(frozenV1(operationsV1, JSON.parse(ownExample('build-selfhold.operations.json').toString()))).toBe(true);
  expect(frozenV1(operationsV1, batch)).toBe(false);
  const sourceBytes = inventory();
  const response = cli(apply('v2.circuit.json', 'switch.operations.json', 'wired.circuit.json'));
  expect(response).toMatchObject({ apiVersion: 2, command: 'edit.apply', result: {
    project: { projectId: wired.projectId, revision: wired.revision, modelSet: wired.modelSet },
    beforeRevision: blank.revision, dryRun: false, operationCount: batch.operations.length,
    outputPath: join(dir, 'wired.circuit.json'),
  } });
  expect(frozenV1(responseV1, response)).toBe(false);
  const saved = JSON.parse(read('wired.circuit.json').toString());
  expect(saved).toEqual(wired);
  expect(cli(['inspect', 'wired.circuit.json'])).toMatchObject({ apiVersion: 2, result: { project: wired } });
  expect(inventory().filter(file => file.name !== 'wired.circuit.json')).toEqual(sourceBytes);
  rejectWithoutWriting(apply('v1.circuit.json', 'switch.operations.json', 'must-not-exist.circuit.json'), 'edit.apply');
});

function startSession(project: unknown) {
  const session = createSession(project);
  expect(session.ok, JSON.stringify(session)).toBe(true);
  if (!session.ok) throw new Error('Expected the session to accept the v2 test design');
  expect(session.value.run('switched_lamp')).toMatchObject({ ok: true, value: { mode: 'Running' } });
  return session.value;
}
type Session = ReturnType<typeof startSession>;
const action = (instanceId: string, name: string) => ({ instanceId, action: name, payload: {} });
function input(session: Session, actions: ReturnType<typeof action>[]) {
  const { runId, revision, timeMs } = session.view().runtime!;
  return session.input({ runId, revision, atMs: timeMs, sequence: 1, actions });
}
function committed(session: Session, closed: boolean, lit: boolean) {
  const { live, status } = session.view().runtime!;
  expect(status).toBe('active');
  for (const [id, observable, value] of [[switchInstance, 'closed', closed], [lampInstance, 'lit', lit]] as const) {
    expect(live).toContainEqual({ target: { kind: 'instance', id }, observable, value: { quality: 'known', value } });
  }
}

it('a closed switch does not light the lamp when only its return wire is removed', () => {
  const { wired } = switchedLamp();
  const sheet = wired.sheets[0]!;
  expect(sheet.wires.filter(wire => wire.id === returnWire)).toHaveLength(1);
  const openReturn = { ...wired, sheets: [{ ...sheet, wires: sheet.wires.filter(wire => wire.id !== returnWire) }] };
  for (const [project, lit] of [[wired, true], [openReturn, false]] as const) {
    const session = startSession(project);
    committed(session, false, false);
    expect(input(session, [action(switchInstance, 'setOn')])).toMatchObject({ ok: true });
    committed(session, true, lit);
    expect(session.design()).toEqual(project);
  }
});

it('paused v2 session rejects wrong-target, momentary, and mixed switch input atomically', () => {
  const session = startSession(switchedLamp().wired);
  expect(session.pause()).toMatchObject({ ok: true, value: { mode: 'Paused' } });
  committed(session, false, false);
  const before = session.view();
  expect(before.runtime!.pending).toEqual([]);
  const valid = action(switchInstance, 'setOn');
  for (const invalid of [[action(lampInstance, 'setOn')], [action(lampInstance, 'setOff')],
    [action(switchInstance, 'press')], [action(switchInstance, 'release')], [valid, action(lampInstance, 'setOff')]]) {
    expect(input(session, invalid), JSON.stringify(invalid)).toMatchObject({ ok: false });
    expect(session.view()).toEqual(before);
  }
  // Reuse the same sequence: a rejected transaction must not reserve it or queue its valid prefix.
  expect(input(session, [valid])).toMatchObject({ ok: true });
  expect(session.view().runtime!.pending).toHaveLength(1);
  committed(session, false, false);
  expect(session.step()).toMatchObject({ ok: true });
  expect(session.view().runtime!.pending).toEqual([]);
  committed(session, true, true);
});

it('verify accepts matched profiles and rejects unknown, mixed and cross-version scenarios without writing', () => {
  for (const profile of [v1, v2]) {
    const project = blankProject(profile);
    put(`v${profile.formatVersion}.circuit.json`, project);
    put(`v${profile.formatVersion}.scenario.json`, {
      format: 'circuit-scenario', formatVersion: profile.formatVersion,
      target: { projectId: project.projectId, revision: project.revision, modelSet: profile.modelSet },
      untilMs: 10, limits: { maxEvents: 100, maxDeltaCycles: 128, maxTraceEntries: 100 }, inputs: [], probes: [],
      expect: { outcome: { stage: 'validation', status: 'rejected', code: 'SOURCE_COUNT' }, observations: [] },
    });
  }
  const s1 = JSON.parse(read('v1.scenario.json').toString()), s2 = JSON.parse(read('v2.scenario.json').toString());
  put('format-1-profile-2.scenario.json', { ...s2, formatVersion: 1 });
  put('format-2-profile-1.scenario.json', { ...s1, formatVersion: 2 });
  put('format-99-profile-2.scenario.json', { ...s2, formatVersion: 99 });
  const verify = (version: number, scenario: string) => ['verify', `v${version}.circuit.json`, '--scenario', `${scenario}.scenario.json`];
  expect(frozenV1(scenarioV1, s1)).toBe(true);
  expect(frozenV1(scenarioV1, s2)).toBe(false);
  const accepted = { command: 'verify', result: { verificationOutcome: 'passed',
    observed: { validationOutcome: 'rejected', runOutcome: 'notStarted' } } };
  const v1Response = cli(verify(1, 'v1'));
  expect(v1Response).toMatchObject({ ...accepted, apiVersion: 1 });
  expect(frozenV1(responseV1, v1Response)).toBe(true);
  rejectWithoutWriting(verify(1, 'v2'), 'verify');
  rejectWithoutWriting(verify(1, 'format-2-profile-1'), 'verify');
  const v2Response = cli(verify(2, 'v2'));
  expect(v2Response).toMatchObject({ ...accepted, apiVersion: 2 });
  expect(frozenV1(responseV1, v2Response)).toBe(false);
  for (const input of ['v1', 'format-1-profile-2', 'format-99-profile-2']) {
    rejectWithoutWriting(verify(2, input), 'verify');
  }
});
