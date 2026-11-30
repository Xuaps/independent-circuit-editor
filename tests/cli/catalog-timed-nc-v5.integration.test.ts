import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import profileV4 from '../../design/contracts/v4/core.dc.profile.json';
import type { Frame } from '../../src/core/engine';
import { part } from '../fixtures/catalog-selector-lessons';
import { timedNo, tonCoil } from '../fixtures/catalog-ton-lesson';
import {
  ncLampReturn, timedNc, timedNcArmed, timedNcBlank, timedNcChannels, timedNcDone, timedNcIds, timedNcInput,
  timedNcKnown, timedNcLesson, timedNcProfile, timedNcRest, timedNcScenario, type TimedNcSample,
} from '../fixtures/catalog-timed-nc-v5';

const entry = resolve('dist/cli/index.js');
const v5 = ['--model-set', 'core.dc:5'];
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'circuit-timed-nc-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const put = (file: string, data: unknown) => writeFileSync(join(dir, file), JSON.stringify(data));
const read = (file: string) => readFileSync(join(dir, file));
const inventory = () => readdirSync(dir).sort().map(file => [file, read(file)]);
const apply = (project: string, ops: string, output: string) => ['edit', 'apply', project, '--operations', ops, '--output', output];

function cli<T = unknown>(args: string[], version: number, exit = 0) {
  const child = spawnSync(process.execPath, [entry, ...args], { cwd: dir, encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' });
  const context = `${args.join(' ')}\n${child.stdout}${child.stderr}`;
  expect(child.error, context).toBeUndefined();
  expect(child.signal, context).toBeNull();
  expect(child.status, context).toBe(exit);
  expect(child.stdout.trim().split('\n'), context).toHaveLength(1);
  const envelope = JSON.parse(child.stdout) as { result: T; diagnostics: { code: string }[] };
  expect(envelope, context).toMatchObject({ apiVersion: version, ok: exit === 0, exitCode: exit });
  return envelope;
}

type Definition = typeof profileV4.definitions[number];
type Library = { profile: { formatVersion: number; modelSet: unknown; deviceObservables: unknown; definitions: Definition[] } };
const listV5 = () => cli<Library>(['library', 'list', ...v5], 5).result.profile;
const batch = (project: { projectId: string; revision: number; formatVersion: number; modelSet: unknown }, operations: unknown[]) => ({
  format: 'circuit-operations', formatVersion: project.formatVersion,
  target: { projectId: project.projectId, expectedRevision: project.revision,
    ...(project.formatVersion === 1 ? {} : { modelSet: project.modelSet }) }, operations,
});

function createLesson() {
  cli(['new', '--output', 'blank', '--project-id', timedNcBlank.projectId, '--sheet-id', timedNcBlank.sheets[0]!.id, ...v5], 5);
  expect(JSON.parse(read('blank').toString())).toEqual(timedNcBlank);
  const definitions = listV5().definitions;
  const ports = (id: string) => definitions.find(d => d.id === id)!.ports;
  const design = timedNcLesson(ports(tonCoil), ports(timedNo), ports(timedNc));
  const sheet = design.sheets[0]!;
  const observers = [timedNcIds.nc, timedNcIds.no];
  put('build', batch(timedNcBlank, [
    ...design.devices.map(device => ({ op: 'device.create', device })),
    ...sheet.instances.map(instance => ({ op: 'instance.place', sheetId: sheet.id,
      instance: observers.includes(instance.id) ? { ...instance, deviceId: null } : instance })),
    ...observers.map(instanceId => ({ op: 'instance.bind', instanceId, deviceId: timedNcIds.timer })),
    ...sheet.wires.map(wire => ({ op: 'wire.add', sheetId: sheet.id, wire })),
  ]));
  cli(apply('blank', 'build', 'wired'), 5);
  expect(JSON.parse(read('wired').toString())).toEqual(design);
  return design;
}

function verifyTrace(file: string, scenario: ReturnType<typeof timedNcScenario>, frames: TimedNcSample[]) {
  put('scenario', scenario);
  const before = inventory();
  const { result } = cli<{ trace: { complete: boolean; entries: Frame[] } }>(['simulate', file, '--scenario', 'scenario'], 5);
  expect(result.trace.complete).toBe(true);
  expect(result.trace.entries.map(frame => frame.atMs)).toEqual(frames.map(([atMs]) => atMs));
  for (const [index, [atMs, state]] of frames.entries()) {
    const actual = timedNcChannels().map(({ target, observable }) => {
      const matches = result.trace.entries[index]!.observations.filter(row =>
        row.target.kind === target.kind && row.target.id === target.id && row.observable === observable);
      expect(matches, `${target.kind} ${target.id}/${observable} at ${atMs} ms`).toHaveLength(1);
      return matches[0]!.value;
    });
    expect(actual, `acknowledged Boolean channels at ${atMs} ms`).toEqual(timedNcKnown(state));
  }
  expect(cli(['verify', file, '--scenario', 'scenario'], 5).result).toMatchObject({ verificationOutcome: 'passed',
    observed: { project: scenario.target, runOutcome: 'completed', finalTimeMs: scenario.untilMs, trace: result.trace } });
  expect(inventory()).toEqual(before);
}

it('built CLI keeps v1 default and v4 frozen; explicit core.dc:5 publishes only Timed NC', () => {
  cli(['new', '--output', 'default'], 1);
  expect(JSON.parse(read('default').toString())).toMatchObject({ formatVersion: 1, modelSet: { id: 'core.dc', version: 1 } });
  expect(cli<Library>(['library', 'list'], 1).result.profile.definitions).toHaveLength(7);
  const v4 = cli<Library>(['library', 'list', '--model-set', 'core.dc:4'], 4).result.profile;
  expect(v4).toEqual(profileV4);
  expect(v4.definitions.some(d => d.id === timedNc)).toBe(false);

  const v5Profile = listV5();
  expect(v5Profile).toMatchObject(timedNcProfile);
  expect(v5Profile.definitions.filter(d => d.id !== timedNc)).toEqual(v4.definitions);
  expect(v5Profile.deviceObservables).toEqual(v4.deviceObservables);
  const contacts = v5Profile.definitions.filter(d => d.id === timedNc);
  expect(contacts).toHaveLength(1);
  const nc = contacts[0]!;
  expect(nc).toMatchObject({ id: timedNc, version: 1, role: 'observer', deviceKind: 'onDelayTimer', domain: 'electrical.dc' });
  expect(nc.actions).toEqual([]);
  expect(nc.observables).toEqual({ closed: 'boolean' });
  expect(nc.ports.map(p => [p.id, p.role]).sort()).toEqual([['p1', 'switched'], ['p2', 'switched']]);
  expect(cli(['library', 'describe', timedNc, ...v5], 5).result).toEqual({ modelSet: timedNcProfile.modelSet, definition: nc });
});

it('reverses the two timed branches at 1100, not 1099, then restores rest immediately on power loss', () => {
  const design = createLesson();
  const frames: TimedNcSample[] = [[0, timedNcRest], [100, timedNcArmed], [1100, timedNcDone], [1200, timedNcRest]];
  const samples: TimedNcSample[] = [...frames.slice(0, 2), [1099, timedNcArmed], ...frames.slice(2)];
  const scenario = timedNcScenario(design, 1300, [timedNcInput(100, 1, true), timedNcInput(1200, 2, false)], samples);
  verifyTrace('wired', scenario, frames);
});

it.each([400, 1100])('loss at %i prevents reversal at the old deadline and re-arming waits a full delay', loss => {
  const design = createLesson();
  const inputs = [timedNcInput(100, 1, true), timedNcInput(loss, 2, false), timedNcInput(1200, 3, true)];
  const frames: TimedNcSample[] = [[0, timedNcRest], [100, timedNcArmed], [loss, timedNcRest], [1200, timedNcArmed], [2200, timedNcDone]];
  const samples: TimedNcSample[] = [...frames, [2199, timedNcArmed]];
  if (loss < 1100) samples.push([1100, timedNcRest]);
  verifyTrace('wired', timedNcScenario(design, 2250, inputs, samples.sort(([a], [b]) => a - b)), frames);
});

it('a known closed Timed NC contact does not light a lamp without its separate return', () => {
  const design = createLesson();
  put('open-return', batch(design, [{ op: 'wire.remove', wireId: ncLampReturn }]));
  cli(apply('wired', 'open-return', 'missing-return'), 5);
  const frames: TimedNcSample[] = [[0, [false, false, true, false, false, false]]];
  verifyTrace('missing-return', timedNcScenario({ ...design, revision: design.revision + 1 }, 0, [], frames), frames);
});

it('accepts an unassigned Timed NC draft but rejects Run and a wrong-kind binding without writes', () => {
  const design = createLesson();
  const binding = (deviceId: string | null) => batch(design, [{ op: 'instance.bind', instanceId: timedNcIds.nc, deviceId }]);
  put('unbind', binding(null));
  cli(apply('wired', 'unbind', 'draft'), 5);
  const sheet = design.sheets[0]!;
  expect(JSON.parse(read('draft').toString())).toEqual({ ...design, revision: design.revision + 1,
    sheets: [{ ...sheet, instances: sheet.instances.map(i => i.id === timedNcIds.nc ? { ...i, deviceId: null } : i) }] });
  put('wrong-bind', binding('device_enable'));
  const before = inventory();
  cli(['validate', 'draft', '--scope', 'document'], 5);
  expect(cli(['validate', 'draft', '--scope', 'run'], 5, 4).diagnostics)
    .toContainEqual(expect.objectContaining({ code: 'UNBOUND_INSTANCE', objectIds: [timedNcIds.nc] }));
  expect(cli(apply('wired', 'wrong-bind', 'must-not-exist'), 5, 4).diagnostics)
    .toContainEqual(expect.objectContaining({ code: 'INCOMPATIBLE_DEVICE', operationIndex: 0 }));
  expect(inventory()).toEqual(before);
});

it.each([1, 2, 3, 4])('v%i rejects Timed NC in a design or transient placement without rewriting anything', version => {
  const legacy = { ...timedNcBlank, formatVersion: version, modelSet: { id: 'core.dc', version } };
  const sheet = legacy.sheets[0]!;
  const instance = part(timedNcIds.nc, null, timedNc, 300);
  const operations = [
    { op: 'annotation.add', sheetId: sheet.id, annotation: { id: 'valid_prefix', position: { x: 50, y: 50 }, text: 'Valid prefix' } },
    { op: 'instance.place', sheetId: sheet.id, instance },
    { op: 'instance.remove', instanceId: instance.id },
  ];
  put('legacy', legacy);
  put('retained', { ...legacy, sheets: [{ ...sheet, instances: [instance] }] });
  put('transient', batch(legacy, operations));
  put('future-batch', batch({ ...legacy, ...timedNcProfile }, operations));
  const before = inventory();
  expect(cli(['inspect', 'legacy'], version).result).toEqual({ project: legacy });
  const strict = version >= 3;
  const expected = { code: strict ? 'INVALID_SHAPE' : 'UNKNOWN_DEFINITION' };
  expect(cli(['inspect', 'retained'], version, strict ? 3 : 4).diagnostics).toContainEqual(expect.objectContaining(expected));
  expect(cli(apply('legacy', 'transient', 'must-not-exist'), version, strict ? 2 : 4).diagnostics)
    .toContainEqual(expect.objectContaining(strict ? expected : { ...expected, operationIndex: 1 }));
  expect(cli(apply('legacy', 'future-batch', 'must-not-exist'), version, 2).diagnostics)
    .toContainEqual(expect.objectContaining({ code: 'INVALID_SHAPE' }));
  expect(inventory()).toEqual(before);
});
