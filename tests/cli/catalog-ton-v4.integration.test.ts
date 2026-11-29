import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Frame } from '../../src/core/engine';
import { blankV2, part } from '../fixtures/catalog-selector-lessons';
import { selectorV3Witness } from '../fixtures/catalog-v3-witness';
import { timedNo, tonArmed, tonBlank, tonChannels, tonCoil, tonDone, tonIds, tonInput, tonLesson, tonOff, tonProfile, tonScenario } from '../fixtures/catalog-ton-lesson';

const entry = resolve('dist/cli/index.js');
const v4 = ['--model-set', 'core.dc:4'];
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'circuit-fixed-ton-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const put = (file: string, data: unknown) => writeFileSync(join(dir, file), JSON.stringify(data));
const read = (file: string) => readFileSync(join(dir, file));
const inventory = () => readdirSync(dir).sort().map(file => [file, read(file)]);
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const apply = (project: string, ops: string, output: string) => ['edit', 'apply', project, '--operations', ops, '--output', output];

function cli<T = unknown>(args: string[], apiVersion: number, exitCode = 0) {
  const child = spawnSync(process.execPath, [entry, ...args], { cwd: dir, encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' });
  const context = `${args.join(' ')}\n${child.stdout}${child.stderr}`;
  expect(child.error, context).toBeUndefined();
  expect(child.signal, context).toBeNull();
  expect(child.status, context).toBe(exitCode);
  expect(child.stdout.trim().split('\n'), context).toHaveLength(1);
  const envelope = JSON.parse(child.stdout) as { result: T; diagnostics: { code: string }[] };
  expect(envelope, context).toMatchObject({ apiVersion, exitCode, ok: exitCode === 0 });
  return { ...envelope, stdout: child.stdout };
}
const batch = (project: { projectId: string; revision: number }, operations: unknown[]) => ({ format: 'circuit-operations', formatVersion: 4,
  target: { projectId: project.projectId, expectedRevision: project.revision, modelSet: tonProfile.modelSet }, operations,
});

type Description = { modelSet: unknown; definition: { ports: { id: string; role: string; anchor: { x: number; y: number } }[] } };
function ports(id: string, role: 'controller' | 'observer', expectedPorts: string[], portRole: 'load' | 'switched', observable: string) {
  const { result } = cli<Description>(['library', 'describe', id, ...v4], 4);
  expect(result).toMatchObject({ modelSet: tonProfile.modelSet, definition: {
    id, version: 1, role, deviceKind: 'onDelayTimer', actions: [], observables: { [observable]: 'boolean' },
  } });
  expect(result.definition.ports.map(p => [p.id, p.role]).sort()).toEqual(expectedPorts.map(port => [port, portRole]));
  return result.definition.ports;
}

function createLesson() {
  cli(['new', '--output', 'blank', '--project-id', tonBlank.projectId, '--sheet-id', tonBlank.sheets[0]!.id, ...v4], 4);
  expect(JSON.parse(read('blank').toString())).toEqual(tonBlank);
  const design = tonLesson(ports(tonCoil, 'controller', ['a1', 'a2'], 'load', 'powered'),
    ports(timedNo, 'observer', ['p1', 'p2'], 'switched', 'closed'));
  const sheet = design.sheets[0]!;
  put('build', batch(tonBlank, [...design.devices.map(device => ({ op: 'device.create', device })),
    ...sheet.instances.map(instance => ({ op: 'instance.place', sheetId: sheet.id, instance })),
    ...sheet.wires.map(wire => ({ op: 'wire.add', sheetId: sheet.id, wire }))]));
  cli(apply('blank', 'build', 'wired'), 4);
  expect(JSON.parse(read('wired').toString())).toEqual(design);
  expect(cli(['inspect', 'wired'], 4).result).toEqual({ project: design });
  return design;
}

it('built CLI keeps v1 default and v2/v3 opt-ins; v4 library adds only TON and its timed NO', () => {
  type Library = { profile: { modelSet: unknown; definitions: { id: string; version: number }[] } };
  cli(['new', '--output', 'default'], 1);
  expect(JSON.parse(read('default').toString())).toMatchObject({ formatVersion: 1, modelSet: { id: 'core.dc', version: 1 } });
  const args = [[], ['--model-set', 'core.dc:2'], ['--model-set', 'core.dc:3'], v4];
  const profiles = args.map((selection, index) => cli<Library>(['library', 'list', ...selection], index + 1).result.profile);
  expect(profiles.map(p => p.modelSet)).toEqual(args.map((_, index) => ({ id: 'core.dc', version: index + 1 })));
  expect(profiles.map(p => p.definitions.length)).toEqual([7, 8, 10, 12]);
  expect(profiles[3]!.definitions.filter(d => d.id !== tonCoil && d.id !== timedNo)).toEqual(profiles[2]!.definitions);
  expect(profiles[3]).toHaveProperty('deviceObservables.onDelayTimer.done', 'boolean');
});

it('built CLI applies the exact v4 batch and verifies 1099/1100 without an external input at expiry', () => {
  const project = createLesson();
  const scenario = tonScenario(project, 1300, [tonInput(100, 1, true)], [[0, tonOff], [100, tonArmed], [1099, tonArmed], [1100, tonDone]]);
  put('scenario', scenario);
  const before = inventory();
  const trace = cli<{ trace: { complete: boolean; entries: Frame[] } }>(['simulate', 'wired', '--scenario', 'scenario'], 4).result.trace;
  expect(trace.complete).toBe(true);
  expect(trace.entries.map(row => row.atMs)).toEqual([0, 100, 1100]);
  for (const [frame, states] of [tonOff, tonArmed, tonDone].entries()) {
    expect(trace.entries[frame]!.observations).toEqual(expect.arrayContaining(tonChannels().map((channel, n) => ({
      ...channel, value: { quality: 'known', value: states[n] },
    }))));
  }
  expect(cli(['verify', 'wired', '--scenario', 'scenario'], 4).result).toMatchObject({ verificationOutcome: 'passed',
    observed: { project: scenario.target, runOutcome: 'completed', finalTimeMs: 1300, trace } });
  expect(inventory()).toEqual(before);
});

it('matching v4 project negotiates v4 responses but enforces exact secondary ops/scenario identity without mutation', () => {
  const design = createLesson();
  const rename = batch(design, [{ op: 'device.rename', deviceId: tonIds.timer, name: 'Delay' }]);
  const scenario = tonScenario(design, 0, []);
  for (const [ops, exit, code] of [
    [{ ...rename, formatVersion: 3, target: { ...rename.target, modelSet: { id: 'core.dc', version: 3 } } }, 2, 'INVALID_SHAPE'],
    [{ ...rename, target: { projectId: design.projectId, expectedRevision: design.revision } }, 2, 'INVALID_SHAPE'],
    [{ ...rename, target: { ...rename.target, projectId: 'wrong_project' } }, 4, 'PROJECT_MISMATCH'],
    [{ ...rename, target: { ...rename.target, expectedRevision: 0 } }, 4, 'REVISION_CONFLICT'],
  ] as const) {
    put('bad-ops', ops);
    const before = inventory();
    expect(cli(apply('wired', 'bad-ops', 'must-not-exist'), 4, exit).diagnostics).toEqual([expect.objectContaining({ code })]);
    expect(inventory()).toEqual(before);
  }
  for (const [input, code] of [
    [{ ...scenario, formatVersion: 3, target: { ...scenario.target, modelSet: { id: 'core.dc', version: 3 } } }, 'INVALID_SHAPE'],
    [{ ...scenario, target: { ...scenario.target, revision: 0 } }, 'SCENARIO_TARGET'],
    [{ ...scenario, target: { ...scenario.target, projectId: 'wrong_project' } }, 'SCENARIO_TARGET'],
  ] as const) {
    put('bad-scenario', input);
    const before = inventory();
    expect(cli(['verify', 'wired', '--scenario', 'bad-scenario'], 4, 2).diagnostics).toEqual([expect.objectContaining({ code })]);
    expect(inventory()).toEqual(before);
  }
  expect(cli(['inspect', 'wired'], 4).result).toEqual({ project: design });
  put('mixed-project', { ...design, modelSet: { id: 'core.dc', version: 3 } });
  const before = inventory();
  expect(cli(['inspect', 'mixed-project'], 1, 3).diagnostics).toEqual([expect.objectContaining({ code: 'INVALID_SHAPE' })]);
  expect(inventory()).toEqual(before);
});

it('TON drafts save Unassigned; Run rejects incomplete ownership, foreign binding and external timer actions', () => {
  const design = createLesson();
  const id = tonIds.contact, sheet = design.sheets[0]!;
  put('unbind', batch(design, [{ op: 'instance.bind', instanceId: id, deviceId: null }]));
  cli(apply('wired', 'unbind', 'draft'), 4);
  expect(JSON.parse(read('draft').toString())).toEqual({ ...design, revision: design.revision + 1,
    sheets: [{ ...sheet, instances: sheet.instances.map(i => i.id === id ? { ...i, deviceId: null } : i) }] });
  cli(['validate', 'draft', '--scope', 'document'], 4);
  const preflight = (file: string, code: string) => expect(cli(['validate', file, '--scope', 'run'], 4, 4).diagnostics)
    .toEqual(expect.arrayContaining([expect.objectContaining({ code })]));
  preflight('draft', 'UNBOUND_INSTANCE');
  put('bad-bind', batch(design, [{ op: 'instance.bind', instanceId: id, deviceId: 'device_enable' }]));
  const before = inventory();
  expect(cli(apply('wired', 'bad-bind', 'must-not-exist'), 4, 4).diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'INCOMPATIBLE_DEVICE' })]));
  expect(inventory()).toEqual(before);

  put('missing-owner', { ...design, sheets: [{ ...sheet, instances: sheet.instances.filter(i => i.id !== tonIds.coil),
    wires: sheet.wires.filter(w => ![w.from, w.to].some(e => e.kind === 'port' && e.instanceId === tonIds.coil)) }] });
  preflight('missing-owner', 'MISSING_CONTROLLER');
  put('duplicate-owner', { ...design, sheets: [{ ...sheet, instances: [...sheet.instances, part('duplicate_coil', tonIds.timer, tonCoil, 800, 200)] }] });
  preflight('duplicate-owner', 'DUPLICATE_CONTROLLER');
  for (const wrongTarget of [tonIds.coil, tonIds.contact, tonIds.timer]) {
    put('invalid-input', tonScenario(design, 100, [tonInput(100, 1, true, wrongTarget)]));
    expect(cli(['simulate', 'wired', '--scenario', 'invalid-input'], 4, 2).diagnostics).toEqual([expect.objectContaining({ code: 'INVALID_ACTION' })]);
  }
});

it('pins independent protected v3 canonical design bytes and full ordered A/B trace', () => {
  const { blank, batch: build, design, scenario } = selectorV3Witness();
  put('blank', blank); put('build', build); put('scenario', scenario);
  const before = inventory();
  cli(apply('blank', 'build', 'wired'), 3);
  const bytes = read('wired');
  expect(JSON.parse(bytes.toString())).toEqual(design);
  // Independently captured from the built protected CLI at 0b174289, not computed from current serializers.
  expect(bytes.length).toBe(3289);
  expect(sha256(bytes)).toBe('e423655e6c35cc19d973a7507f36801d5a90d87c783528b35bb4b5554a07c1c3');
  const { result } = cli<{ trace: { complete: boolean; entries: Frame[] } }>(['simulate', 'wired', '--scenario', 'scenario'], 3);
  expect(result.trace.entries.map(f => f.atMs)).toEqual([0, 10, 20, 30, 40]);
  expect(sha256(JSON.stringify(result.trace))).toBe('c0cb9171a2efb0026dc94c2f8a0e330c09027d1e32ae54ca3fe66b8d6662ccda');
  expect(cli(['verify', 'wired', '--scenario', 'scenario'], 3).result).toMatchObject({ verificationOutcome: 'passed' });
  expect(inventory().filter(([name]) => name !== 'wired')).toEqual(before);
  expect(read('wired')).toEqual(bytes);
});

it.each([1, 2, 3])('v%i rejects a retained future TON placement with the protected response bytes and no output', version => {
  const modelSet = { id: 'core.dc', version };
  const legacy = { ...blankV2, modelSet, formatVersion: version };
  put('legacy', legacy);
  const sheetId = legacy.sheets[0]!.id;
  const prefix = { op: 'annotation.add', sheetId, annotation: { id: 'valid_prefix', position: { x: 50, y: 50 }, text: 'Valid prefix' } };
  const unsupportedShape = `{"apiVersion":${version},"command":"edit.apply","ok":false,"exitCode":2,"diagnostics":[{"severity":"error","code":"INVALID_SHAPE","message":"Unsupported operations structure or version","objectIds":[]}],"result":null}\n`;
  for (const definition of [tonCoil, timedNo]) {
    const operations = [prefix, { op: 'instance.place', sheetId, instance: part('legacy_timer', null, definition, 300) }];
    put('unsupported', { format: 'circuit-operations', formatVersion: version,
      target: { projectId: legacy.projectId, expectedRevision: legacy.revision, ...(version === 1 ? {} : { modelSet }) }, operations,
    });
    put('v4-batch', batch(legacy, operations));
    const before = inventory();
    const { stdout } = cli(apply('legacy', 'unsupported', 'must-not-exist'), version, version === 3 ? 2 : 4);
    expect(stdout).toBe(version === 3 ? unsupportedShape
      : `{"apiVersion":${version},"command":"edit.apply","ok":false,"exitCode":4,"diagnostics":[{"severity":"error","code":"UNKNOWN_DEFINITION","message":"UNKNOWN_DEFINITION","objectIds":["legacy_timer"],"operationIndex":1}],"result":null}\n`);
    expect(cli(apply('legacy', 'v4-batch', 'must-not-exist'), version, 2).stdout).toBe(unsupportedShape);
    expect(inventory()).toEqual(before);
  }
});
