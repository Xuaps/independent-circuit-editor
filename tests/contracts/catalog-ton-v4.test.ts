import { expect, it } from 'vitest';
import profileV3 from '../../design/contracts/v3/core.dc.profile.json';
import profileV4 from '../../design/contracts/v4/core.dc.profile.json';
import { inputContractVersion, validateShape, validateShapeBounded, type BoundedContractKind } from '../../src/contracts/validation';
import { applyOperations } from '../../src/core/commands';
import { createProject } from '../../src/core/domain/project';
import { part } from '../fixtures/catalog-selector-lessons';
import { timedNo, tonBlank, tonCoil, tonScenario } from '../fixtures/catalog-ton-lesson';

const { modelSet } = tonBlank;
const timer = { id: 'timer', name: 'T1', kind: 'onDelayTimer', parameters: {}, initial: {} };
const coil = part('coil', timer.id, tonCoil, 300, 220);
const contact = part('contact', null, timedNo, 300, 440);
const sheet = { ...tonBlank.sheets[0]!, instances: [coil, contact] };
const project = { ...tonBlank, devices: [timer], sheets: [sheet] };
const batch = { format: 'circuit-operations', formatVersion: 4,
  target: { projectId: tonBlank.projectId, expectedRevision: 0, modelSet },
  operations: [{ op: 'device.create', device: timer },
    ...sheet.instances.map(instance => ({ op: 'instance.place', sheetId: sheet.id, instance }))],
};
const scenario = tonScenario(project, 1000, []);

it.each([['project', project], ['operations', batch], ['scenario', scenario]] as const)(
  'v4 %s has a strict discriminator and is not accepted by the frozen v3 validators', (kind, data) => {
    expect(inputContractVersion(kind, data)).toBe(4);
    expect(validateShape(kind, data, 4).errors).toEqual([]);
    expect(validateShapeBounded(kind, data, 4)).toEqual({ valid: true, errorCount: 0 });
    for (const old of [1, 2, 3] as const) {
      expect(validateShape(kind, data, old).valid).toBe(false);
      expect(validateShapeBounded(kind, data, old).valid).toBe(false);
    }
    for (const identity of [{ ...modelSet, version: 3 }, { ...modelSet, extra: true }, undefined]) {
      const invalid = 'target' in data ? { ...data, target: { ...data.target, modelSet: identity } } : { ...data, modelSet: identity };
      expect(inputContractVersion(kind, invalid)).toBeUndefined();
      expect(validateShapeBounded(kind, invalid, 4).valid).toBe(false);
    }
  },
);

it('v4 project, edit batch and scenario schemas disallow timer settings, live fields and timer-specific actions', () => {
  const invalid: [BoundedContractKind, unknown][] = [
    ...[{ ...timer, parameters: { presetMs: 1000 } }, { ...timer, initial: { done: false } }].flatMap(device => [
      ['project', { ...project, devices: [device] }],
      ['operations', { ...batch, operations: [{ op: 'device.create', device }] }],
    ] as [BoundedContractKind, unknown][]),
    ['project', { ...project, sheets: [{ ...sheet, instances: [{ ...coil, powered: false }] }] }],
    ['project', { ...project, sheets: [{ ...sheet, instances: [{ ...contact, definition: { id: 'core.timer.ton.contact.nc', version: 1 } }] }] }],
    ['operations', { ...batch, target: { ...batch.target, revision: 0 } }],
    ['scenario', { ...scenario, inputs: [{ atMs: 0, sequence: 1, actions: [{ instanceId: coil.id, action: 'startTimer', payload: {} }] }] }],
  ];
  for (const [kind, data] of invalid) {
    expect(validateShape(kind, data, 4).valid).toBe(false);
    expect(validateShapeBounded(kind, data, 4).valid).toBe(false);
  }
});

it('v4 bounded operations reject oversized arrays without examining items and keep first-error cost bounded', () => {
  let inspected = 0;
  const oversized = new Proxy(Array(10001).fill(null), { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/.test(key)) inspected++;
    return Reflect.get(target, key, receiver);
  } });
  expect(validateShapeBounded('operations', { ...batch, operations: oversized }, 4)).toEqual({ valid: false, errorCount: 1 });
  expect(inspected).toBe(0);
  const first = validateShapeBounded('operations', { ...batch, operations: [null] }, 4);
  expect(first.valid).toBe(false);
  expect(first.errorCount).toBeLessThan(128);
  expect(validateShapeBounded('operations', { ...batch, operations: Array(10000).fill(null) }, 4)).toEqual(first);
  expect(() => validateShapeBounded('profile' as BoundedContractKind, profileV4, 4)).toThrow('Unsupported bounded contract');
});

it.each(['profile', 'library.list', 'library.describe'] as const)('%s pins the exact timed pair and rejects inherited impostors', surface => {
  const published = profileV4.definitions;
  const newCoil = published.find(d => d.id === tonCoil)!, newContact = published.find(d => d.id === timedNo)!;
  const lamp = published.find(d => d.id === 'core.lamp')!, button = published.find(d => d.id === 'core.pushbutton.no')!;
  expect(published.filter(d => d.id !== tonCoil && d.id !== timedNo)).toEqual(profileV3.definitions);
  expect(profileV4.deviceObservables).toEqual({ ...profileV3.deviceObservables, onDelayTimer: { done: 'boolean' } });
  const valid = (definition: Readonly<{ id: string }>, definitions: readonly unknown[] = published.map(d => d.id === definition.id ? definition : d)) => {
    const profile = { ...profileV4, definitions };
    if (surface === 'profile') return validateShape('profile', profile, 4).valid;
    const result = surface === 'library.list' ? { profile } : { modelSet, definition };
    return validateShape('response', { apiVersion: 4, command: surface, ok: true, exitCode: 0, diagnostics: [], result }, 4).valid;
  };
  for (const definition of published) expect(valid(definition), definition.id).toBe(true);
  for (const definition of profileV3.definitions) {
    const { id, observables } = definition;
    const renamed = Object.hasOwn(observables, 'closed') ? { lit: 'boolean' } : { closed: 'boolean' };
    const mutations: [string, object][] = [['wrong observable map', renamed], ['extra observable', { ...observables, done: 'boolean' }]];
    if (Object.keys(observables).length) mutations.push(['missing observable', {}]);
    for (const [label, wrong] of mutations) {
      const impostor = { ...definition, observables: wrong };
      expect.soft(valid(impostor), `${id}: ${label}`).toBe(false);
    }
  }
  for (const wrong of [{ ...button, id: lamp.id }, { ...newContact, actions: ['setOn'] },
    { ...newCoil, role: 'observer' }, { ...newContact, deviceKind: 'relay' }, { ...newCoil, ports: newContact.ports },
    ...[newCoil, newContact, lamp].map(definition => ({ ...definition, ports: [definition.ports[0]!, { ...definition.ports[1]!, id: definition.ports[0]!.id }] })),
  ]) expect(valid(wrong), wrong.id).toBe(false);
  if (surface !== 'library.describe') expect(valid(newCoil, published.map(d => d.id === timedNo ? newCoil : d))).toBe(false);
});

it('v4 response envelopes select command-specific results and exact nested identity', () => {
  const identity = scenario.target;
  const run = { project: identity, validationOutcome: 'accepted', runOutcome: 'completed', untilMs: 1000, finalTimeMs: 1000,
    trace: { complete: true, entries: [{ atMs: 1000, observations: [{ target: { kind: 'device', id: timer.id }, observable: 'done',
      value: { quality: 'known', value: true } }] }] },
  };
  const results = { 'library.list': { profile: profileV4 },
    'library.describe': { modelSet, definition: profileV4.definitions.at(-1)! },
    new: { project: identity, outputPath: 'timer.circuit.json' }, inspect: { project },
    validate: { project: identity, scope: 'document', valid: true },
    'edit.apply': { project: identity, beforeRevision: 0, dryRun: true, operationCount: 1,
      changes: [{ operationIndex: 0, op: 'instance.place', targetId: coil.id }] }, simulate: run,
    verify: { observed: run, expectedOutcome: { stage: 'run', status: 'completed' }, verificationOutcome: 'passed',
      checks: [{ id: 'outcome', passed: true, message: 'Completed' }] },
  };
  for (const [command, result] of Object.entries(results)) {
    const success = { apiVersion: 4, command, ok: true, exitCode: 0, diagnostics: [], result };
    const failure = { ...success, ok: false, exitCode: 2, result: null,
      diagnostics: [{ code: 'INVALID_SHAPE', severity: 'error', objectIds: [], message: 'Invalid input' }] };
    for (const envelope of [success, failure]) {
      expect(validateShape('response', envelope, 4).errors).toEqual([]);
      expect(validateShape('response', envelope, 3).valid).toBe(false);
    }
    expect(validateShape('response', { ...success, result: { ...result, deadlineMs: 1000 } }, 4).valid).toBe(false);
    expect(validateShape('response', { ...failure, diagnostics: [] }, 4).valid).toBe(false);
  }
  const mismatched = { ...run, project: { ...identity, modelSet: { ...modelSet, version: 3 } } };
  expect(validateShape('response', { apiVersion: 4, command: 'simulate', ok: true, exitCode: 0, diagnostics: [], result: mismatched }, 4).valid).toBe(false);
});

it.each([1, 2, 3] as const)('v%i does not accept a transient TON placement and preserves earlier legacy failure precedence', version => {
  const draft = createProject('compatibility', sheet.id, '', version);
  if (!draft.ok) throw new Error('Invalid compatibility fixture');
  const target = { projectId: draft.value.projectId, expectedRevision: 0, ...(version === 1 ? {} : { modelSet: draft.value.modelSet }) };
  const place = { op: 'instance.place', sheetId: sheet.id, instance: contact };
  const remove = { op: 'instance.remove', instanceId: contact.id };
  const apply = (operations: unknown[]) => applyOperations(draft.value, { ...batch, formatVersion: version, target, operations });
  expect(apply([place, remove])).toMatchObject({ ok: false,
    diagnostics: [version === 3 ? { code: 'INVALID_SHAPE' } : { code: 'UNKNOWN_DEFINITION', operationIndex: 0 }] });
  expect(apply([place, { ...remove, instanceId: 'absent' }])).toMatchObject({ ok: false,
    diagnostics: [version === 3 ? { code: 'INVALID_SHAPE' } : { code: 'MISSING_TARGET', operationIndex: 1 }] });
});
