import { expect, it } from 'vitest';
import profileV5 from '../../design/contracts/v5/core.dc.profile.json';
import { inputContractVersion, validateShape, validateShapeBounded, type BoundedContractKind } from '../../src/contracts/validation';
import { part } from '../fixtures/catalog-selector-lessons';
import { timedNc, timedNcBlank, timedNcIds, timedNcScenario } from '../fixtures/catalog-timed-nc-v5';
import { tonCoil, tonProfile, tonScenario } from '../fixtures/catalog-ton-lesson';

const { formatVersion, modelSet, projectId, revision } = timedNcBlank;
const timer = { id: timedNcIds.timer, name: 'T1', kind: 'onDelayTimer', parameters: {}, initial: {} };
const instances = [part(timedNcIds.coil, timer.id, tonCoil, 300), part(timedNcIds.nc, timer.id, timedNc, 300, 440)];
const sheet = { ...timedNcBlank.sheets[0]!, instances };
const project = { ...timedNcBlank, devices: [timer], sheets: [sheet] };
const createTimer = { op: 'device.create', device: timer };
const placements = instances.map(instance => ({ op: 'instance.place', sheetId: sheet.id, instance }));
const batch = { format: 'circuit-operations', formatVersion,
  target: { projectId, expectedRevision: revision, modelSet }, operations: [createTimer, ...placements],
};
const closed = { target: { kind: 'instance', id: timedNcIds.nc }, observable: 'closed' };
const scenario = { ...timedNcScenario(project, 0, [], []), probes: [{ atMs: 0, ...closed }] };

function rejectV5Input(kind: BoundedContractKind, data: unknown, label: string) {
  expect(validateShape(kind, data, 5).valid, label).toBe(false);
  expect(validateShapeBounded(kind, data, 5).valid, label).toBe(false);
}

it.each([
  ['project', project, { ...project, projectId: 'invalid id' }],
  ['operations', batch, { ...batch, target: { projectId, revision, modelSet } }],
  ['scenario', scenario, { ...scenario, target: { projectId, expectedRevision: revision, modelSet } }],
] as const)('v5 %s requires the exact document or target identity', (kind, data, malformedIdentity) => {
  expect(inputContractVersion(kind, data)).toBe(5);
  expect(validateShape(kind, data, 5)).toMatchObject({ valid: true, errors: [] });
  expect(validateShapeBounded(kind, data, 5)).toEqual({ valid: true, errorCount: 0 });

  for (const [label, wrongModelSet] of [
    ['mixed v5 format and v4 model-set version', tonProfile.modelSet],
    ['wrong model-set id', { ...modelSet, id: 'other.dc' }],
    ['extra model-set field', { ...modelSet, extra: true }],
  ] as const) {
    const invalid = 'target' in data
      ? { ...data, target: { ...data.target, modelSet: wrongModelSet } }
      : { ...data, modelSet: wrongModelSet };
    expect(inputContractVersion(kind, invalid), label).toBeUndefined();
    rejectV5Input(kind, invalid, label);
  }
  rejectV5Input(kind, malformedIdentity, 'malformed project id or revision field');
});

it('v5 shape validators refuse a valid v4 scenario targeting the same project id and revision', () => {
  const legacy = tonScenario(project, 0, []);
  expect(inputContractVersion('scenario', legacy)).toBe(4);
  expect(validateShape('scenario', legacy, 4)).toMatchObject({ valid: true, errors: [] });
  expect(validateShapeBounded('scenario', legacy, 4)).toEqual({ valid: true, errorCount: 0 });
  rejectV5Input('scenario', legacy, 'v4 scenario supplied to v5 shape validators');
});

it('v5 project and device.create cannot persist live timer state', () => {
  for (const field of ['initial', 'parameters'] as const) {
    const device = { ...timer, [field]: { done: false } };
    rejectV5Input('project', { ...project, devices: [device] }, field);
    rejectV5Input('operations', { ...batch, operations: [{ ...createTimer, device }, ...placements] }, field);
  }
});

const success = (command: string, result: unknown) => ({ apiVersion: 5, command, ok: true, exitCode: 0, diagnostics: [], result });

it('v5 profile, library.list and library.describe pin Timed NC ports, actions and observables', () => {
  const nc = profileV5.definitions.find(definition => definition.id === timedNc)!;
  const list = (profile: unknown) => success('library.list', { profile });
  const describe = (definition: unknown) => success('library.describe', { modelSet, definition });
  expect(validateShape('profile', profileV5, 5)).toMatchObject({ valid: true, errors: [] });
  expect(validateShape('response', list(profileV5), 5)).toMatchObject({ valid: true, errors: [] });
  expect(validateShape('response', describe(nc), 5)).toMatchObject({ valid: true, errors: [] });

  const [first, second] = nc.ports;
  for (const [label, definition] of [
    ['duplicate port id', { ...nc, ports: [first!, { ...second!, id: first!.id }] }],
    ['unexpected action', { ...nc, actions: ['setOn'] }],
    ['non-Boolean closed descriptor', { ...nc, observables: { closed: 'string' } }],
  ] as const) {
    const profile = { ...profileV5, definitions: profileV5.definitions.map(entry => entry.id === timedNc ? definition : entry) };
    expect(validateShape('profile', profile, 5).valid, label).toBe(false);
    expect(validateShape('response', list(profile), 5).valid, label).toBe(false);
    expect(validateShape('response', describe(definition), 5).valid, label).toBe(false);
  }
});

it('v5 simulate response enforces its command selector, project identity and known value shape', () => {
  const trace = (value: unknown) => ({ complete: true, entries: [{ atMs: 0, observations: [{ ...closed, value }] }] });
  const result = { project: scenario.target, validationOutcome: 'accepted', runOutcome: 'completed', untilMs: 0, finalTimeMs: 0,
    trace: trace({ quality: 'known', value: true }),
  };
  const simulate = success('simulate', result);
  expect(validateShape('response', simulate, 5)).toMatchObject({ valid: true, errors: [] });
  expect(validateShape('response', { ...simulate, command: 'verify' }, 5).valid, 'wrong command for result').toBe(false);
  const legacyTarget = { ...scenario.target, modelSet: tonProfile.modelSet };
  expect(validateShape('response', success('simulate', { ...result, project: legacyTarget }), 5).valid, 'v4 result identity').toBe(false);
  // The trace schema enforces the generic value union, not the catalog's Boolean semantics for closed.
  const nonScalar = trace({ quality: 'known', value: { closed: true } });
  expect(validateShape('response', success('simulate', { ...result, trace: nonScalar }), 5).valid, 'non-scalar known value').toBe(false);
});
