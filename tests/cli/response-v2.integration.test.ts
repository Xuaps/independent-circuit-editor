import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import commonV1 from '../../design/contracts/v1/common.schema.json';
import profileV1 from '../../design/contracts/v1/profile.schema.json';
import projectV1 from '../../design/contracts/v1/project.schema.json';
import responseV1 from '../../design/contracts/v1/response.schema.json';
import commonV2 from '../../design/contracts/v2/common.schema.json';
import profileV2 from '../../design/contracts/v2/profile.schema.json';
import projectV2 from '../../design/contracts/v2/project.schema.json';
import responseV2 from '../../design/contracts/v2/response.schema.json';

// Independent of the bundled CLI's response validation. All refs resolve locally.
const reader = new Ajv2020({ schemas: [commonV1, profileV1, projectV1, responseV1, commonV2, profileV2, projectV2, responseV2],
  strict: true, strictTypes: false, allowUnionTypes: true, validateFormats: false });
const v1 = reader.getSchema(responseV1.$id)!;
const v2 = reader.getSchema(responseV2.$id)!;
const entry = resolve('dist/cli/index.js');
const modelSet = { id: 'core.dc', version: 2 };
const optIn = ['--model-set', 'core.dc:2'];
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'circuit-v2-response-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function cli(args: string[], exit = 0, version: 1 | 2 = 2) {
  const child = spawnSync(process.execPath, [entry, ...args], { cwd: dir, encoding: 'utf8', timeout: 5_000 });
  expect(child.error).toBeUndefined();
  expect(child.signal).toBeNull();
  expect(child.status, child.stdout + child.stderr).toBe(exit);
  expect(child.stdout.trim().split('\n')).toHaveLength(1);
  const result: unknown = JSON.parse(child.stdout);
  const accepted = version === 2 ? v2 : v1, rejected = version === 2 ? v1 : v2;
  expect(accepted(result), JSON.stringify(accepted.errors)).toBe(true);
  expect(rejected(result)).toBe(false);
  expect(result).toMatchObject({ apiVersion: version, exitCode: exit, ok: exit === 0 });
  return result;
}
function put(file: string, input: unknown) { writeFileSync(join(dir, file), JSON.stringify(input)); }
function inventory() { return readdirSync(dir).sort().map(file => [file, readFileSync(join(dir, file))]); }
const create = () => cli(['new', '--output', 'blank', '--project-id', 'project', '--sheet-id', 'sheet', ...optIn]);
const batch = {
  format: 'circuit-operations', formatVersion: 2, target: { projectId: 'project', expectedRevision: 0, modelSet },
  operations: [
    { op: 'device.create', device: { id: 'supply', name: 'G1', kind: 'dcSupply', initial: {}, parameters: { nominalVoltageV: 24 } } },
    { op: 'instance.place', sheetId: 'sheet', instance: { id: 'symbol', definition: { id: 'core.dc.supply', version: 1 }, variant: 'default',
      deviceId: 'supply', parameters: {}, transform: { position: { x: 100, y: 100 }, rotation: 0, mirrorX: false }, label: '',
      markings: { showDeviceName: true, showLabel: true, showTerminals: true, terminalLabels: {} } } },
  ],
};

it('validates successful built CLI results for all v2 commands with the disjoint closed v2 response schema', () => {
  const created = create();
  expect(v2({ ...created as object, extra: true })).toBe(false);
  expect(v2({ ...created as object, result: { project: { projectId: 'project', revision: 0, modelSet: { id: 'core.dc', version: 1 } }, outputPath: 'blank' } })).toBe(false);
  cli(['library', 'list', ...optIn]);
  cli(['library', 'describe', 'core.switch.spst', ...optIn]);
  cli(['inspect', 'blank']);
  put('ops', batch);
  cli(['edit', 'apply', 'blank', '--operations', 'ops', '--output', 'with-source']);
  cli(['validate', 'with-source', '--scope', 'run']);
  put('scenario', { format: 'circuit-scenario', formatVersion: 2, target: { projectId: 'project', revision: 1, modelSet },
    untilMs: 1, limits: { maxEvents: 10, maxDeltaCycles: 128, maxTraceEntries: 10 }, inputs: [], probes: [],
    expect: { outcome: { stage: 'run', status: 'completed' }, observations: [] } });
  cli(['simulate', 'with-source', '--scenario', 'scenario']);
  cli(['verify', 'with-source', '--scenario', 'scenario']);
});

it('uses the negotiated v2 error schema and leaves no artifacts for invalid target, shape or publication', () => {
  create();
  const data = JSON.parse(readFileSync(join(dir, 'blank'), 'utf8'));
  put('extra-field', { ...data, runtime: { closed: true } });
  put('mixed-project', { ...data, formatVersion: 1 });
  put('mixed-target', { ...batch, target: { ...batch.target, modelSet: { id: 'core.dc', version: 1 } } });
  put('wrong-project', { ...batch, target: { ...batch.target, projectId: 'another_project' } });
  put('wrong-revision', { ...batch, target: { ...batch.target, expectedRevision: 1 } });
  const before = inventory();
  cli(['library', 'describe', 'unknown', ...optIn], 2);
  cli(['new', ...optIn], 2);
  cli(['new', '--output', 'blank', ...optIn], 7);
  cli(['new', '--output', 'unsupported', '--model-set', 'core.dc:99'], 2, 1);
  cli(['inspect', 'extra-field'], 3);
  cli(['inspect', 'mixed-project'], 3, 1);
  for (const [ops, code] of [['mixed-target', 2], ['wrong-project', 4], ['wrong-revision', 4]] as const) {
    cli(['edit', 'apply', 'blank', '--operations', ops, '--output', 'must-not-exist'], code);
    expect(inventory()).toEqual(before);
  }
});

const v1Project = resolve('examples/p0/selfhold.circuit.json');
const v1Scenario = resolve('examples/p0/start-stop.scenario.json');
const legacy = JSON.parse(readFileSync(v1Project, 'utf8'));
const expanded = { ...legacy, formatVersion: 2, modelSet };
const renamedRelay = {
  format: 'circuit-operations', formatVersion: 2,
  target: { projectId: 'project_selfhold', expectedRevision: 1, modelSet },
  operations: [{ op: 'device.rename', deviceId: 'device_relay', name: 'LegacyRelay' }],
};
const legacyScenario = JSON.parse(readFileSync(v1Scenario, 'utf8'));
const expandedScenario = { ...legacyScenario, formatVersion: 2, target: { ...legacyScenario.target, modelSet } };
const unsupportedShape = (command: string, kind: string, version = 1) => ({
  apiVersion: version, command, ok: false, exitCode: 2, result: null,
  diagnostics: [{ severity: 'error', code: 'INVALID_SHAPE', message: `Unsupported ${kind} structure or version`, objectIds: [] }],
});

it('v1 edit rejects a valid v2 batch of shared operations with the exact legacy failure and no publication', () => {
  put('legacy', legacy); put('expanded', expanded); put('rename', renamedRelay);
  const before = inventory();
  expect(cli(['edit', 'apply', 'legacy', '--operations', 'rename', '--output', 'must-not-exist'], 2, 1))
    .toEqual(unsupportedShape('edit.apply', 'operations'));
  expect(inventory()).toEqual(before);
  expect(cli(['edit', 'apply', 'expanded', '--operations', 'rename', '--output', 'result']))
    .toMatchObject({ result: { project: { modelSet, revision: 2 } } });
  expect(JSON.parse(readFileSync(join(dir, 'result'), 'utf8'))).toEqual({ ...expanded, revision: 2,
    devices: legacy.devices.map((device: { id: string }) => device.id === 'device_relay' ? { ...device, name: 'LegacyRelay' } : device) });
  expect(inventory().filter(([file]) => file !== 'result')).toEqual(before);
});

it.each(['simulate', 'verify'] as const)('v1 %s preserves the exact legacy diagnostic for a valid v2 scenario', command => {
  put('legacy', legacy); put('expanded', expanded); put('expanded-scenario', expandedScenario); put('legacy-scenario', legacyScenario);
  const before = inventory();
  expect(cli([command, 'legacy', '--scenario', 'expanded-scenario'], 2, 1)).toEqual(unsupportedShape(command, 'scenario'));
  expect(cli([command, 'expanded', '--scenario', 'legacy-scenario'], 2)).toEqual(unsupportedShape(command, 'scenario', 2));
  cli([command, 'expanded', '--scenario', 'expanded-scenario']);
  expect(inventory()).toEqual(before);
});

it('keeps duplicate-key and parser resource diagnostics ahead of secondary version checks', () => {
  put('legacy', legacy);
  writeFileSync(join(dir, 'duplicate'), '{"formatVersion":2,"formatVersion":2}');
  writeFileSync(join(dir, 'too-deep'), '{"formatVersion":2,"x":' + '['.repeat(65) + '0' + ']'.repeat(65) + '}');
  const before = inventory();
  for (const [file, exit, code, message] of [
    ['duplicate', 2, 'DUPLICATE_KEY', 'Duplicate decoded object key'],
    ['too-deep', 7, 'RESOURCE_LIMIT', 'Decoded depth/node ceiling exceeded'],
  ] as const) {
    expect(cli(['edit', 'apply', 'legacy', '--operations', file, '--output', 'no-output'], exit, 1))
      .toMatchObject({ result: null, diagnostics: [{ code, message, objectIds: [] }] });
    expect(cli(['verify', 'legacy', '--scenario', file], exit, 1))
      .toMatchObject({ result: null, diagnostics: [{ code, message, objectIds: [] }] });
  }
  expect(inventory()).toEqual(before);
});

function listedCatalog() {
  const list = cli(['library', 'list', ...optIn]) as { result: { profile: { definitions: { id: string }[] } } };
  const profile = list.result.profile;
  const withDefinitions = (definitions: typeof profile.definitions) => ({ ...profile, definitions });
  const response = (definitions: typeof profile.definitions) => ({ ...list, result: { profile: withDefinitions(definitions) } });
  return { profile, withDefinitions, response, profileShape: reader.getSchema(profileV2.$id)! };
}
it('v2 profile and library.list require each catalog ID exactly once, in any order', () => {
  const { profile, withDefinitions, response, profileShape } = listedCatalog();
  const reversed = [...profile.definitions].reverse();
  expect(profileShape(withDefinitions(reversed))).toBe(true);
  expect(v2(response(reversed))).toBe(true);
  const lamp = profile.definitions.find(d => d.id === 'core.lamp')!;
  for (const missing of ['core.switch.spst', 'core.relay.coil']) {
    const duplicateLamp = profile.definitions.map(d => d.id === missing ? lamp : d);
    expect.soft(profileShape(withDefinitions(duplicateLamp)), `profile missing ${missing}`).toBe(false);
    expect.soft(v2(response(duplicateLamp)), `library.list missing ${missing}`).toBe(false);
  }
});

it('v2 profile, library.list, and library.describe reject a momentary definition masquerading as SPST', () => {
  const { profile, withDefinitions, response, profileShape } = listedCatalog();
  const describe = cli(['library', 'describe', 'core.switch.spst', ...optIn]) as { result: { definition: { id: string } } };
  const fake = { ...profile.definitions.find(d => d.id === 'core.pushbutton.no')!, id: describe.result.definition.id };
  const definitions = profile.definitions.map(d => d.id === fake.id ? fake : d);
  expect.soft(profileShape(withDefinitions(definitions))).toBe(false);
  expect.soft(v2(response(definitions))).toBe(false);
  expect(v2({ ...describe, result: { ...describe.result, definition: fake } })).toBe(false);
});

it('v2 profile, library.list, and library.describe require distinct p1 and p2 SPST ports in either order', () => {
  const { profile, withDefinitions, response, profileShape } = listedCatalog();
  type Port = { id: string; anchor: { x: number; y: number } };
  const describe = cli(['library', 'describe', 'core.switch.spst', ...optIn]) as {
    result: { definition: { id: string; ports: [Port, Port] } };
  };
  const original = describe.result.definition;
  const [first, second] = original.ports;
  expect([first.id, second.id].sort()).toEqual(['p1', 'p2']);
  expect(first.anchor).not.toEqual(second.anchor);

  function expectPorts(ports: [Port, Port], order: string, accepted: boolean) {
    const definition = { ...original, ports };
    const definitions = profile.definitions.map(d => d.id === definition.id ? definition : d);
    expect.soft(profileShape(withDefinitions(definitions)), `profile: ${order}`).toBe(accepted);
    expect.soft(v2(response(definitions)), `library.list: ${order}`).toBe(accepted);
    expect.soft(v2({ ...describe, result: { ...describe.result, definition } }), `library.describe: ${order}`).toBe(accepted);
  }

  expectPorts([first, second], 'published order', true);
  expectPorts([second, first], 'reversed order', true);
  expectPorts([first, { ...second, id: first.id }], 'duplicate ID with different anchors', false);
});
