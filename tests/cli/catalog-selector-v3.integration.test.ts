import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { serializeProject } from '../../src/core/persistence';
import { createSession } from '../../src/core/session';
import {
  blankV2, controllerDefinition, gesture, known, observerDefinition, part, selectorObservations, selectorProfile,
  selectorScenario, spstWitness, supplyPorts, terminal, twoTerminalPorts, wire, type Terminals,
} from '../fixtures/catalog-selector-lessons';

const entry = resolve('dist/cli/index.js');
const optIn = ['--model-set', 'core.dc:3'];
const apply = (project: string, operations: string, output: string) => ['edit', 'apply', project, '--operations', operations, '--output', output];
const run = (command: 'simulate' | 'verify', project: string, scenario: string) => [command, project, '--scenario', scenario];
const applyRequest = (project: { projectId: string; revision: number }, operations: unknown[]) => ({
  format: 'circuit-operations', formatVersion: 3,
  target: { projectId: project.projectId, expectedRevision: project.revision, modelSet: selectorProfile.modelSet }, operations,
});
const errorDiagnostic = (code: string, message = code) => ({ severity: 'error', code, message, objectIds: [] });
const unsupportedShape = (kind: 'project' | 'operations' | 'scenario') =>
  errorDiagnostic('INVALID_SHAPE', `Unsupported ${kind} structure or version`);
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'circuit-selector-v3-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const put = (file: string, data: unknown) => writeFileSync(join(dir, file), JSON.stringify(data));
const read = (file: string) => readFileSync(join(dir, file));
const inventory = () => readdirSync(dir).sort().map(file => [file, read(file)]);

function cli(args: string[], version: number, exit = 0) {
  const child = spawnSync(process.execPath, [entry, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
  });
  const context = `${args.join(' ')}\n${child.stdout}${child.stderr}`;
  expect(child.error, context).toBeUndefined();
  expect(child.signal, context).toBeNull();
  expect(child.status, context).toBe(exit);
  expect(child.stdout.trim().split('\n'), context).toHaveLength(1);
  const envelope = JSON.parse(child.stdout);
  expect(envelope, context).toMatchObject({ apiVersion: version, ok: exit === 0, exitCode: exit });
  return { ...envelope, stdout: child.stdout };
}

function newV3() {
  const response = cli(['new', '--output', 'blank', '--project-id', 'project_selector', '--sheet-id', 'sheet_lesson', ...optIn], 3);
  const blank = { format: 'circuit-project', ...selectorProfile, projectId: 'project_selector', revision: 0, title: '', devices: [],
    sheets: [{ id: 'sheet_lesson', name: 'Sheet 1', page: { width: 1000, height: 800, unit: 'du' },
      instances: [], junctions: [], wires: [], annotations: [] }] };
  expect(response.result.project).toEqual({ projectId: blank.projectId, revision: 0, modelSet: blank.modelSet });
  expect(JSON.parse(read('blank').toString())).toEqual(blank);
  return blank;
}

function describeSelector(id: string, role: 'controller' | 'observer', actions: string[]): Terminals {
  const { result } = cli(['library', 'describe', id, ...optIn], 3);
  expect(result).toMatchObject({ modelSet: selectorProfile.modelSet, definition: {
    id, version: 1, role, deviceKind: 'selectorAB', observables: { closed: 'boolean' },
  } });
  expect([...result.definition.actions].sort()).toEqual(actions);
  expect(result.definition.ports.map(({ id, role }: { id: string; role: string }) => [id, role]).sort()).toEqual([
    ['p1', 'switched'], ['p2', 'switched'],
  ]);
  return result.definition.ports;
}

type Observation = ReturnType<typeof known>;
type ObservationChannel = Pick<Observation, 'target' | 'observable'>;
type Trace = { complete: boolean; entries: { atMs: number; observations: Observation[] }[] };
function ordered(trace: Trace, channels: ObservationChannel[]) {
  expect(trace.complete).toBe(true);
  return trace.entries.map(({ atMs, observations }) => [atMs, ...channels.map(channel => {
    const matching = observations.filter(o => o.target.kind === channel.target.kind && o.target.id === channel.target.id && o.observable === channel.observable);
    expect(matching, `${channel.target.id}/${channel.observable} at ${atMs} ms`).toHaveLength(1);
    return matching[0]!.value;
  })]);
}

it('keeps v1 default, v2 opt-in and v3 opt-in discovery separate, adding only the two A/B parts', () => {
  const libraries = [cli(['library', 'list'], 1), cli(['library', 'list', '--model-set', 'core.dc:2'], 2),
    cli(['library', 'list', ...optIn], 3)];
  const definitions = libraries.map((response, i) => {
    expect(response.result.profile.modelSet).toEqual({ id: 'core.dc', version: i + 1 });
    return response.result.profile.definitions as { id: string; version: number }[];
  });
  expect(definitions.map(parts => parts.length)).toEqual([7, 8, 10]);
  expect(definitions[1]).toEqual(expect.arrayContaining(definitions[0]!));
  expect(definitions[2]).toEqual(expect.arrayContaining(definitions[1]!));
  expect(definitions[2]!.filter(part => !definitions[1]!.some(old => old.id === part.id)).map(part => part.id).sort())
    .toEqual([observerDefinition, controllerDefinition]);
  expect(libraries[2]!.result.profile).toHaveProperty('deviceObservables.selectorAB.selectedB', 'boolean');
  describeSelector(controllerDefinition, 'controller', ['selectA', 'selectB']);
  describeSelector(observerDefinition, 'observer', []);
});

it('pins the protected v2 switched-lamp canonical bytes and ordered, known SPST observations', () => {
  const { batch, design, scenario } = spstWitness();
  put('blank', blankV2); put('build', batch); put('scenario', scenario);
  const before = inventory();
  cli(apply('blank', 'build', 'wired'), 2);
  const bytes = read('wired');
  expect(JSON.parse(bytes.toString())).toEqual(design);
  // Independently captured with the built protected CLI at 5274cacd; no new serializer generates this expectation.
  expect(bytes.length).toBe(2022);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe('c1c52fce5fe2d4e5f175e0f4fe9069f132b23d51eab3ed3a5e236eee74c6e18b');
  const channels = [known('spst', 'closed', false), known('lamp', 'lit', false)];
  const trace = cli(run('simulate', 'wired', 'scenario'), 2).result.trace;
  expect(ordered(trace, channels)).toEqual([false, true, true, false, false].map((value, i) => [i * 10,
    { quality: 'known', value }, { quality: 'known', value }]));
  expect(cli(run('verify', 'wired', 'scenario'), 2).result.verificationOutcome).toBe('passed');
  expect(inventory().filter(([file]) => file !== 'wired')).toEqual(before);
  expect(read('wired')).toEqual(bytes);
});

const ids = { controller: 'selector_controller', observer: 'selector_observer', lampA: 'lamp_a', lampB: 'lamp_b' };
const selector = 'device_selector';
const returnB = 'wire_b_return';
function selectorLesson() {
  const blank = newV3();
  const bPorts = describeSelector(controllerDefinition, 'controller', ['selectA', 'selectB']);
  const aPorts = describeSelector(observerDefinition, 'observer', []);
  const source = part('source', 'device_supply', 'core.dc.supply', 100, 300);
  const controller = part(ids.controller, selector, controllerDefinition, 320, 350);
  const observer = part(ids.observer, selector, observerDefinition, 320, 150);
  const lampA = part(ids.lampA, 'device_a', 'core.lamp', 550, 150);
  const lampB = part(ids.lampB, 'device_b', 'core.lamp', 550, 350);
  const wires = [
    wire('wire_a_positive', terminal(source, 'plus', supplyPorts), terminal(observer, 'p1', aPorts)),
    wire('wire_a_return', terminal(lampA, 'p2', twoTerminalPorts), terminal(source, 'minus', supplyPorts), 470),
    wire('wire_a_switched', terminal(observer, 'p2', aPorts), terminal(lampA, 'p1', twoTerminalPorts)),
    wire('wire_b_positive', terminal(source, 'plus', supplyPorts), terminal(controller, 'p1', bPorts)),
    wire(returnB, terminal(lampB, 'p2', twoTerminalPorts), terminal(source, 'minus', supplyPorts), 510),
    wire('wire_b_switched', terminal(controller, 'p2', bPorts), terminal(lampB, 'p1', twoTerminalPorts)),
  ];
  const sheet = { ...blank.sheets[0]!, instances: [lampA, lampB, controller, observer, source], wires };
  const design = { ...blank, revision: 1, devices: [
    { id: 'device_a', name: 'LampA', kind: 'lamp', parameters: { color: 'amber' }, initial: {} },
    { id: 'device_b', name: 'LampB', kind: 'lamp', parameters: { color: 'green' }, initial: {} },
    { id: selector, name: 'LampChoice', kind: 'selectorAB', parameters: {}, initial: {} },
    { id: 'device_supply', name: 'G1', kind: 'dcSupply', parameters: { nominalVoltageV: 24 }, initial: {} },
  ], sheets: [sheet] };
  put('build', applyRequest(blank, [...design.devices.map(device => ({ op: 'device.create', device })),
    ...sheet.instances.map(instance => ({ op: 'instance.place', sheetId: sheet.id, instance })),
    ...wires.map(wire => ({ op: 'wire.add', sheetId: sheet.id, wire }))]));
  cli(apply('blank', 'build', 'wired'), 3);
  expect(JSON.parse(read('wired').toString())).toEqual(design);
  expect(cli(['inspect', 'wired'], 3).result.project).toEqual(design);
  return design;
}

it('runs the exact v3 A-only → B-only → A-only design and cannot light B without its return', () => {
  const design = selectorLesson();
  const batch = applyRequest(design, [{ op: 'wire.remove', wireId: returnB }]);
  put('remove-return', batch);
  cli(apply('wired', 'remove-return', 'open-return'), 3);
  const noReturn = { ...design, revision: 2, sheets: design.sheets.map(sheet => ({ ...sheet,
    wires: sheet.wires.filter(wire => wire.id !== returnB),
  })) };
  expect(cli(['inspect', 'open-return'], 3).result.project).toEqual(noReturn);
  const selectorPosition = { target: { kind: 'device', id: selector }, observable: 'selectedB' };
  const channels = [selectorPosition, ...selectorObservations(ids, false)];
  for (const [file, project, hasReturn] of [['wired', design, true], ['open-return', noReturn, false]] as const) {
    put('selection', selectorScenario(project, ids, hasReturn));
    const before = inventory();
    const result = cli(run('simulate', file, 'selection'), 3).result;
    expect(result).toMatchObject({ validationOutcome: 'accepted', runOutcome: 'completed', finalTimeMs: 40 });
    expect(ordered(result.trace, channels)).toEqual([false, true, true, false, false].map((selectedB, i) => [
      i * 10, { quality: 'known', value: selectedB }, ...selectorObservations(ids, selectedB, hasReturn).map(o => o.value),
    ]));
    expect(cli(run('verify', file, 'selection'), 3).result.verificationOutcome).toBe('passed');
    expect(inventory()).toEqual(before);
  }
});

it('rejects unassigned, incompatible and missing/duplicate owner bindings at the correct boundary', () => {
  const design = selectorLesson();
  const sheet = design.sheets[0]!;
  const alternateOwner = { id: 'other_selector', name: 'AlternateOwner', kind: 'selectorAB', parameters: {}, initial: {} };
  const switchDevice = { ...alternateOwner, id: 'device_spst', name: 'SPST', kind: 'maintainedSwitch' };
  const duplicate = part('duplicate', selector, controllerDefinition, 720);
  for (const [deviceId, devices, extra, code, draft] of [
    [null, [], [], 'UNBOUND_INSTANCE', true],
    [switchDevice.id, [switchDevice], [part('spst', switchDevice.id, 'core.switch.spst', 720)], 'INCOMPATIBLE_DEVICE', false],
    ['missing_selector', [], [], 'MISSING_DEVICE', false],
    [alternateOwner.id, [alternateOwner], [], 'MISSING_CONTROLLER', true],
    [selector, [], [duplicate], 'DUPLICATE_CONTROLLER', true],
  ] as const) {
    put('binding', { ...design, devices: [...design.devices, ...devices], sheets: [{ ...sheet,
      instances: [...sheet.instances.map(i => i.id === ids.observer ? { ...i, deviceId } : i), ...extra] }] });
    const before = inventory();
    if (draft) cli(['validate', 'binding', '--scope', 'document'], 3);
    const response = cli(['validate', 'binding', '--scope', draft ? 'run' : 'document'], 3, 4);
    expect(response.diagnostics).toContainEqual(expect.objectContaining({ code }));
    expect(inventory()).toEqual(before);
  }
  put('wrong-binding', applyRequest(design, [{ op: 'device.create', device: switchDevice },
    { op: 'instance.bind', instanceId: ids.observer, deviceId: switchDevice.id }]));
  const before = inventory();
  expect(cli(apply('wired', 'wrong-binding', 'must-not-exist'), 3, 4).diagnostics)
    .toContainEqual(expect.objectContaining({ code: 'INCOMPATIBLE_DEVICE' }));
  expect(inventory()).toEqual(before);
});

it('paused selector rejects a valid prefix with wrong-target or wrong-action input atomically', () => {
  const design = selectorLesson();
  const created = createSession(design);
  expect(created.ok, JSON.stringify(created)).toBe(true);
  if (!created.ok) throw new Error('Expected a v3 session');
  const session = created.value;
  expect(session.run('selector_run')).toMatchObject({ ok: true });
  expect(session.pause()).toMatchObject({ ok: true });
  const before = session.view();
  const { runId, revision, timeMs: atMs } = before.runtime!;
  const selectB = gesture(ids.controller, 'selectB');
  const request = { runId, revision, atMs, sequence: 1, actions: [selectB] };
  function rejected(transaction: typeof request, code: 'INVALID_ACTION' | 'STALE_RUN') {
    expect(session.input(transaction), JSON.stringify(transaction)).toEqual({
      ok: false, category: 'invalid-document', diagnostics: [errorDiagnostic(code)],
    });
    expect(session.view()).toEqual(before);
  }
  expect(before.runtime!.pending).toEqual([]);
  const wrongTargets = [gesture(ids.observer, 'selectA'), gesture(ids.lampA, 'selectB')];
  for (const wrong of wrongTargets) rejected({ ...request, actions: [wrong] }, 'INVALID_ACTION');
  for (const action of ['press', 'release', 'setOn', 'setOff']) {
    rejected({ ...request, actions: [gesture(ids.controller, action)] }, 'INVALID_ACTION');
  }
  rejected({ ...request, runId: 'stale_run' }, 'STALE_RUN');
  rejected({ ...request, revision: revision + 1 }, 'STALE_RUN');
  for (const wrong of wrongTargets) rejected({ ...request, actions: [selectB, wrong] }, 'INVALID_ACTION');
  expect(session.input(request)).toMatchObject({ ok: true }); // The rejected requests did not consume sequence 1.
  expect(session.view().runtime!.pending).toHaveLength(1);
  expect(session.view().runtime!.live).toEqual(before.runtime!.live);
  expect(session.step()).toMatchObject({ ok: true });
  expect(session.view().runtime!.pending).toEqual([]);
  expect(session.view().runtime!.live).toEqual(expect.arrayContaining(selectorObservations(ids, true)));
  expect(session.design()).toEqual(design);
});

it('an explicitly linked observer follows a different valid owner by stable ID, not branch wiring or labels', () => {
  const design = selectorLesson();
  const other = 'other_selector', otherController = 'other_controller';
  const sheet = design.sheets[0]!;
  const alternate = { ...design, devices: [...design.devices.map(d => d.id === selector ? { ...d, name: 'RenamedOriginal' } : d),
    { id: other, name: 'LampChoice', kind: 'selectorAB', parameters: {}, initial: {} }], sheets: [{ ...sheet, instances: [
      ...sheet.instances.map(i => i.id === ids.observer ? { ...i, deviceId: other } : i),
      part(otherController, other, controllerDefinition, 720),
    ] }] };
  put('alternate', alternate);
  const scenario = selectorScenario(alternate, ids);
  put('selection', { ...scenario, inputs: [scenario.inputs[0]!, { ...scenario.inputs[1]!, actions: [gesture(otherController, 'selectB')] }],
    expect: { ...scenario.expect, observations: [] } });
  const trace = cli(run('simulate', 'alternate', 'selection'), 3).result.trace;
  expect(ordered(trace, selectorObservations(ids, false))).toEqual([
    [0, false, true, true, false],   // Both selectors initially A.
    [10, true, true, true, true],   // Wired B controller set to B; observer stays closed with its owner at A.
    [20, true, false, false, true], // Now only the separately selected, unwired owner opens the observer.
  ].map(([time, ...values]) => [time, ...values.map(value => ({ quality: 'known', value }))]));
});

function putSelectorIsolationInputs() {
  const legacy = JSON.parse(readFileSync('examples/p0/selfhold.circuit.json', 'utf8'));
  const legacyScenario = JSON.parse(readFileSync('examples/p0/start-stop.scenario.json', 'utf8'));
  const expanded = { ...legacy, ...selectorProfile };
  const sharedRename = applyRequest(expanded, [{ op: 'device.rename', deviceId: 'device_relay', name: 'RenamedRelay' }]);
  const sharedScenario = { ...legacyScenario, formatVersion: 3, target: { ...legacyScenario.target, modelSet: selectorProfile.modelSet } };
  put('v3', expanded); put('rename', sharedRename); put('scenario', sharedScenario);
  for (const version of [1, 2]) put(`v${version}`, { ...legacy, formatVersion: version, modelSet: { id: 'core.dc', version } });
  const expectedRenamed = { ...expanded, revision: expanded.revision + 1,
    devices: expanded.devices.map((d: { id: string }) => d.id === 'device_relay' ? { ...d, name: 'RenamedRelay' } : d) };
  return { expanded, sharedRename, sharedScenario, expectedRenamed };
}

function renamedSentinelBytes(expectedRenamed: unknown) {
  const encoded = serializeProject(expectedRenamed);
  if (!encoded.ok) throw new Error(`Invalid renamed sentinel: ${JSON.stringify(encoded.diagnostics)}`);
  return Buffer.from(encoded.value, 'utf8');
}

it('preserves exact old secondary-input failure bytes while the same inputs work in v3', () => {
  const { expanded, expectedRenamed } = putSelectorIsolationInputs();
  const unsupported = (version: number, command: string, kind: 'operations' | 'scenario') => JSON.stringify({
    apiVersion: version, command, ok: false, exitCode: 2, diagnostics: [unsupportedShape(kind)], result: null,
  }) + '\n';
  const originals = inventory();
  for (const version of [1, 2]) {
    expect(cli(apply(`v${version}`, 'rename', 'must-not-exist'), version, 2).stdout).toBe(unsupported(version, 'edit.apply', 'operations'));
    for (const command of ['simulate', 'verify'] as const) {
      expect(cli(run(command, `v${version}`, 'scenario'), version, 2).stdout).toBe(unsupported(version, command, 'scenario'));
    }
  }
  expect(inventory()).toEqual(originals);
  expect(cli(['inspect', 'v3'], 3).result.project).toEqual(expanded);
  cli(apply('v3', 'rename', 'renamed'), 3); // Prove the same shared batch and scenario were valid.
  const published = read('renamed');
  expect(JSON.parse(published.toString())).toEqual(expectedRenamed);
  expect(published).toEqual(renamedSentinelBytes(expectedRenamed));
  expect(cli(run('verify', 'v3', 'scenario'), 3).result.verificationOutcome).toBe('passed');
  expect(inventory().filter(([file]) => file !== 'renamed')).toEqual(originals);
  expect(read('renamed')).toEqual(published);
});

it('rejects incompatible old and wrong targets on v3 without changing files', () => {
  const { expanded, sharedRename, sharedScenario, expectedRenamed } = putSelectorIsolationInputs();
  // Rematerialize the same unrelated-output bytes in this case's own directory.
  // The preceding case checks these bytes against the genuine CLI output; this is not that output file.
  writeFileSync(join(dir, 'renamed'), renamedSentinelBytes(expectedRenamed));
  function rejected(args: string[], version: 1 | 3, exit: number, diagnostic: ReturnType<typeof errorDiagnostic>) {
    const { result, diagnostics } = cli(args, version, exit);
    expect({ result, diagnostics }, args.join(' ')).toEqual({ result: null, diagnostics: [diagnostic] });
  }
  const { modelSet: _modelSet, ...withoutModelSet } = sharedRename.target;
  for (const version of [1, 2]) {
    const modelSet = { id: 'core.dc', version };
    put('old-operations', { ...sharedRename, formatVersion: version,
      target: version === 1 ? withoutModelSet : { ...withoutModelSet, modelSet } });
    put('old-scenario', { ...sharedScenario, formatVersion: version, target: { ...sharedScenario.target, modelSet } });
    const before = inventory();
    rejected(apply('v3', 'old-operations', 'must-not-exist'), 3, 2, unsupportedShape('operations'));
    rejected(run('verify', 'v3', 'old-scenario'), 3, 2, unsupportedShape('scenario'));
    expect(inventory()).toEqual(before);
  }
  for (const [target, exit, diagnostic] of [
    [withoutModelSet, 2, unsupportedShape('operations')],
    [{ ...sharedRename.target, revision: expanded.revision }, 2, unsupportedShape('operations')],
    [{ ...sharedRename.target, modelSet: blankV2.modelSet }, 2, unsupportedShape('operations')],
    [{ ...sharedRename.target, projectId: 'wrong_project' }, 4, errorDiagnostic('PROJECT_MISMATCH')],
    [{ ...sharedRename.target, expectedRevision: 0 }, 4, errorDiagnostic('REVISION_CONFLICT')],
  ] as const) {
    put('wrong-operations', { ...sharedRename, target });
    const before = inventory();
    rejected(apply('v3', 'wrong-operations', 'must-not-exist'), 3, exit, diagnostic);
    expect(inventory()).toEqual(before);
  }
  for (const [target, diagnostic] of [
    [{ ...sharedScenario.target, projectId: 'wrong_project' }, errorDiagnostic('SCENARIO_TARGET')],
    [{ ...sharedScenario.target, revision: 0 }, errorDiagnostic('SCENARIO_TARGET')],
    [{ ...sharedScenario.target, modelSet: blankV2.modelSet }, unsupportedShape('scenario')],
  ] as const) {
    put('wrong-scenario', { ...sharedScenario, target });
    const before = inventory();
    rejected(run('verify', 'v3', 'wrong-scenario'), 3, 2, diagnostic);
    expect(inventory()).toEqual(before);
  }
  put('mixed-project', { ...expanded, modelSet: blankV2.modelSet });
  const before = inventory();
  rejected(['inspect', 'mixed-project'], 1, 3, unsupportedShape('project'));
  expect(inventory()).toEqual(before);
});

const legacySelector = part('new_selector', null, observerDefinition, 300);
const legacyPlace = { op: 'instance.place', sheetId: blankV2.sheets[0]!.id, instance: legacySelector };
const legacyCases = [
  { name: 'missing sheet', place: { ...legacyPlace, sheetId: 'missing_sheet' }, code: 'MISSING_SHEET', objectId: 'missing_sheet' },
  { name: 'reserved ID', place: { ...legacyPlace, instance: { ...legacySelector, id: blankV2.projectId } }, code: 'DUPLICATE_ID', objectId: blankV2.projectId },
  { name: 'retained part', place: legacyPlace, code: 'UNKNOWN_DEFINITION', objectId: legacySelector.id },
] as const;
const legacyVersions = [1, 2] as const;

function putLegacySelectorRequest(version: typeof legacyVersions[number], operations: unknown[]) {
  const modelSet = { id: 'core.dc', version };
  put('legacy', { ...blankV2, formatVersion: version, modelSet });
  const target = { projectId: blankV2.projectId, expectedRevision: blankV2.revision, ...(version === 2 ? { modelSet } : {}) };
  const prefix = { op: 'annotation.add', sheetId: legacyPlace.sheetId, annotation: { id: 'prefix_annotation', position: { x: 50, y: 50 }, text: 'Valid prefix' } };
  put('batch', { format: 'circuit-operations', formatVersion: version, target, operations: [prefix, ...operations] });
}

it.each(legacyVersions.flatMap(version => legacyCases.map(row => ({ version, ...row }))))(
  'v$version old-format selector placement preserves protected stdout for $name', ({ version, place, code, objectId }) => {
    putLegacySelectorRequest(version, [place]);
    const before = inventory();
    const { stdout } = cli(apply('legacy', 'batch', 'must-not-exist'), version, 4);
    expect(inventory()).toEqual(before);
    // Captured independently on protected 5274cacd with the matching old envelope and valid prefix.
    expect(stdout).toBe(`{"apiVersion":${version},"command":"edit.apply","ok":false,"exitCode":4,"diagnostics":[{"severity":"error","code":"${code}","message":"${code}","objectIds":["${objectId}"],"operationIndex":1}],"result":null}\n`);
  },
);

it.each(legacyVersions)('v%i old-format selector place/remove cannot publish an otherwise valid edit', version => {
  for (const definition of [observerDefinition, controllerDefinition]) {
    const instance = part(legacySelector.id, null, definition, 300);
    putLegacySelectorRequest(version, [{ ...legacyPlace, instance }, { op: 'instance.remove', instanceId: instance.id }]);
    const before = inventory();
    const { result, diagnostics } = cli(apply('legacy', 'batch', 'must-not-exist'), version, 4);
    expect(inventory()).toEqual(before);
    // This otherwise successful protected batch is the intentional compatibility exception.
    expect({ result, diagnostics }).toEqual({ result: null, diagnostics: [{
      ...errorDiagnostic('UNKNOWN_DEFINITION', 'A/B selector parts require a separate Expanded v3 design'), objectIds: [instance.id], operationIndex: 1,
    }] });
  }
});
