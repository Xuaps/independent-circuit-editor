import { expect, it } from 'vitest';
import profileV2 from '../../design/contracts/v2/core.dc.profile.json';
import profileV3 from '../../design/contracts/v3/core.dc.profile.json';
import { inputContractVersion, validateShape, validateShapeBounded, type BoundedContractKind } from '../../src/contracts/validation';
import { definitionsFor } from '../../src/core/catalog';
import { applyOperations } from '../../src/core/commands';
import type { Project } from '../../src/core/domain/types';
import { controllerDefinition, observerDefinition, part } from '../fixtures/catalog-selector-lessons';

const modelSet = { id: 'core.dc', version: 3 };
const modelSetV2 = { id: 'core.dc', version: 2 } as const;
const identity = { projectId: 'selector_lesson', revision: 1, modelSet };
const device = { id: 'selector', name: 'Choice', kind: 'selectorAB', parameters: {}, initial: {} };
const controller = part('controller', device.id, controllerDefinition, 300);
const contact = part('contact', null, observerDefinition, 300, 400);
const sheet = { id: 'sheet', name: 'A/B', page: { width: 1000, height: 800, unit: 'du' as const },
  instances: [controller, contact], wires: [], junctions: [], annotations: [] };
const project = { format: 'circuit-project', formatVersion: 3, ...identity, title: 'A/B', devices: [device], sheets: [sheet] };
const batch = { format: 'circuit-operations', formatVersion: 3,
  target: { projectId: identity.projectId, expectedRevision: identity.revision, modelSet },
  operations: [{ op: 'device.create', device }, { op: 'instance.place', sheetId: sheet.id, instance: contact }],
};
const inputs = [{ atMs: 10, sequence: 1, actions: [{ instanceId: controller.id, action: 'selectB', payload: {} }] }];
const scenario = { format: 'circuit-scenario', formatVersion: 3, target: identity, untilMs: 20,
  limits: { maxEvents: 20, maxDeltaCycles: 128, maxTraceEntries: 20 }, inputs, probes: [],
};

function validInput(kind: BoundedContractKind, data: unknown) {
  expect(inputContractVersion(kind, data)).toBe(3);
  expect(validateShape(kind, data, 3).errors).toEqual([]);
  expect(validateShapeBounded(kind, data, 3)).toEqual({ valid: true, errorCount: 0 });
  for (const old of [1, 2] as const) {
    expect(validateShape(kind, data, old).valid).toBe(false);
    expect(validateShapeBounded(kind, data, old).valid).toBe(false);
  }
}
function invalidInput(kind: BoundedContractKind, ...examples: unknown[]) {
  for (const input of examples) {
    expect(validateShape(kind, input, 3).valid).toBe(false);
    expect(validateShapeBounded(kind, input, 3).valid).toBe(false);
  }
}

it('project: v3 permits an unassigned selector draft but no persisted selection, unknown definition, or mixed identity', () => {
  validInput('project', project);
  const mixed = { ...project, modelSet: { ...modelSet, version: 2 } };
  const extraIdentity = { ...project, modelSet: { ...modelSet, extra: true } };
  expect(inputContractVersion('project', mixed)).toBeUndefined();
  expect(inputContractVersion('project', extraIdentity)).toBeUndefined();
  expect(inputContractVersion('project', { ...project, formatVersion: 6, modelSet: { ...modelSet, version: 6 } })).toBeUndefined();
  invalidInput('project', mixed, extraIdentity,
    { ...project, devices: [{ ...device, initial: { selectedB: true } }] },
    { ...project, devices: [{ ...device, parameters: { selectedB: true } }] },
    { ...project, sheets: [{ ...sheet, instances: [{ ...contact, definition: { id: 'core.selector.unknown', version: 1 } }] }] });
});

it('operations: v3 requires the exact target and admits only known definitions and parameter-free selector creation', () => {
  validInput('operations', batch);
  const { modelSet: _modelSet, ...unversioned } = batch.target;
  invalidInput('operations', ...[unversioned, { ...batch.target, revision: 1 }, { ...batch.target, modelSet: modelSetV2 }]
    .map(target => ({ ...batch, target })),
    { ...batch, operations: [{ op: 'device.create', device: { ...device, initial: { selectedB: false } } }] },
    { ...batch, operations: [{ op: 'instance.place', sheetId: sheet.id, instance: { ...contact, definition: { id: 'core.selector.unknown', version: 1 } } }] });
  const v2Draft: Project = { ...project, format: 'circuit-project', formatVersion: 2, modelSet: modelSetV2, devices: [], sheets: [{ ...sheet, instances: [] }] };
  const { projectId, expectedRevision } = batch.target;
  const oldBatch = { ...batch, formatVersion: 2, target: { projectId, expectedRevision, modelSet: modelSetV2 }, operations: [
    batch.operations[1], { op: 'instance.remove', instanceId: contact.id },
  ] };
  expect(applyOperations(v2Draft, oldBatch)).toMatchObject({ ok: false,
    diagnostics: [{ code: 'UNKNOWN_DEFINITION', operationIndex: 0 }],
  });
});

it('scenario: v3 admits selector actions with empty payloads and an exact project/revision/profile target', () => {
  validInput('scenario', scenario);
  invalidInput('scenario', { ...scenario, target: { ...identity, modelSet: modelSetV2 } },
    { ...scenario, target: { projectId: identity.projectId, modelSet } }, { ...scenario, target: { ...identity, expectedRevision: 1 } });
  const input = inputs[0]!, action = input.actions[0]!;
  invalidInput('scenario', ...[{ ...action, action: 'toggle' }, { ...action, payload: { selectedB: true } }]
    .map(wrong => ({ ...scenario, inputs: [{ ...input, actions: [wrong] }] })));
});

it('profile: v3 keeps the eight old entries, requires each selector exactly once, and pins each terminal pair and action family', () => {
  expect(validateShape('profile', profileV3, 3).errors).toEqual([]);
  expect(validateShape('profile', profileV3, 1).valid).toBe(false);
  expect(validateShape('profile', profileV3, 2).valid).toBe(false);
  expect(validateShape('profile', profileV2, 3).valid).toBe(false);
  expect(profileV3.definitions.slice(0, 8)).toEqual(profileV2.definitions);
  expect(definitionsFor(3).slice(0, 8)).toEqual(definitionsFor(2));
  const base = profileV3.definitions.slice(0, 8);
  const controller = profileV3.definitions[8]!, contact = profileV3.definitions[9]!;
  for (const definitions of [[...base, controller, controller], [...base.slice(1), controller, contact, contact],
    [...base, controller, { ...contact, actions: ['selectA'] }], [...base, { ...controller, version: 2 }, contact],
    [...base, { ...controller, role: 'observer' }, contact], [...base, { ...controller, actions: ['setOn', 'setOff'] }, contact],
    [...base, controller, { ...contact, id: 'core.selector.unknown' }],
    ...[0, 1].map(n => [...base, { ...controller, ports: [controller.ports[n]!, controller.ports[n]!] }, contact]),
    ...[0, 1].map(n => [...base, controller, { ...contact, ports: [contact.ports[n]!, contact.ports[n]!] }]),
    [...base, controller, { ...contact, ports: [...contact.ports, { ...contact.ports[0]!, id: 'p3' }] }],
  ]) {
    expect(validateShape('profile', { ...profileV3, definitions }, 3).valid).toBe(false);
  }
  const { selectorAB: _selectorAB, ...oldObservables } = profileV3.deviceObservables;
  for (const deviceObservables of [oldObservables, { ...oldObservables, selectorAB: {} },
    { ...oldObservables, selectorAB: { selectedB: 'number' } }]) {
    expect(validateShape('profile', { ...profileV3, deviceObservables }, 3).valid).toBe(false);
  }
});

type LibraryDefinition = Omit<(typeof profileV3.definitions)[number] | (typeof profileV2.definitions)[number], 'actions'> & { actions: readonly string[] };

it.each(['profile', 'library.list', 'library.describe'] as const)('%s: v3 rejects inherited impostors and wrong or duplicate terminals', surface => {
  const protectedDefinitions = profileV2.definitions;
  const published = [...protectedDefinitions, ...profileV3.definitions.slice(8)];
  const lamp = protectedDefinitions.find(def => def.id === 'core.lamp')!;
  const button = protectedDefinitions.find(def => def.id === 'core.pushbutton.no')!;
  const [lampFirst, lampSecond] = lamp.ports;
  function accepts(definitions: LibraryDefinition[], definition: LibraryDefinition) {
    const profile = { ...profileV3, definitions };
    if (surface === 'profile') return validateShape('profile', profile, 3).valid;
    const result = surface === 'library.list' ? { profile } : { modelSet, definition };
    return validateShape('response', { apiVersion: 3, command: surface, ok: true, exitCode: 0, diagnostics: [], result }, 3).valid;
  }
  expect(published).toEqual(profileV3.definitions);
  for (const actual of published) expect(accepts(published, actual), actual.id).toBe(true);
  const reordered = [...published].reverse().map(def => ({ ...def, ports: [...def.ports].reverse() }));
  for (const actual of reordered) expect(accepts(reordered, actual), `reordered ${actual.id}`).toBe(true);
  const mutations: [string, LibraryDefinition][] = [
    ['NO pushbutton posing as lamp', { ...button, id: lamp.id }],
    ['lamp with wrong device kind', { ...lamp, deviceKind: 'relay' }],
    ['lamp with wrong role', { ...lamp, role: 'observer' }],
    ['lamp with pushbutton actions', { ...lamp, actions: ['press', 'release'] }],
    ['lamp with wrong port role', { ...lamp, ports: [lampFirst!, { ...lampSecond!, role: 'switched' }] }],
    ['lamp with wrong port anchor', { ...lamp, ports: [lampFirst!, { ...lampSecond!, anchor: { x: 23, y: 0 } }] }],
    ...protectedDefinitions.map((def): [string, LibraryDefinition] => {
      const [first, second] = def.ports;
      expect(first!.anchor).not.toEqual(second!.anchor); // The duplicate ID is not a duplicate array item.
      return [`${def.id} duplicate port ID`, { ...def, ports: [first!, { ...second!, id: first!.id }] }];
    }),
  ];
  for (const [name, wrong] of mutations) {
    const definitions = published.map(def => def.id === wrong.id ? wrong : def);
    expect.soft(accepts(definitions, wrong), name).toBe(false);
  }
});

const run = { project: identity, validationOutcome: 'accepted', runOutcome: 'completed', untilMs: 20, finalTimeMs: 20,
  trace: { complete: true, entries: [{ atMs: 0, observations: [{ target: { kind: 'device', id: device.id }, observable: 'selectedB',
    value: { quality: 'known', value: false } }] }] },
};
const results = {
  'library.list': { profile: profileV3 },
  'library.describe': { modelSet, definition: profileV3.definitions[8]! },
  new: { project: { ...identity, revision: 0 }, outputPath: 'blank.circuit.json' },
  inspect: { project },
  validate: { project: identity, scope: 'document', valid: true },
  'edit.apply': { project: { ...identity, revision: 2 }, beforeRevision: 1, dryRun: true, operationCount: 1,
    changes: [{ operationIndex: 0, op: 'instance.place', targetId: contact.id }] },
  simulate: run,
  verify: { observed: run, expectedOutcome: { stage: 'run', status: 'completed' }, verificationOutcome: 'passed',
    checks: [{ id: 'outcome', passed: true, message: 'Completed' }] },
};
it('response: independent v3 success and error envelopes keep command-specific shapes and versioned nested identities', () => {
  for (const [command, result] of Object.entries(results)) {
    const success = { apiVersion: 3, command, ok: true, exitCode: 0, diagnostics: [], result };
    const failure = { apiVersion: 3, command, ok: false, exitCode: 2,
      diagnostics: [{ severity: 'error', code: 'INVALID_SHAPE', message: 'Invalid input', objectIds: [] }], result: null };
    for (const envelope of [success, failure]) {
      expect(validateShape('response', envelope, 3).errors).toEqual([]);
      for (const old of [1, 2] as const) expect(validateShape('response', envelope, old).valid).toBe(false);
    }
    for (const envelope of [{ ...success, result: null }, { ...success, result: { ...result, extra: [] } },
      { ...failure, diagnostics: [] }, { ...failure, exitCode: 0 }, { ...failure, command: null }, { ...success, apiVersion: 2 }]) {
      expect(validateShape('response', envelope, 3).valid).toBe(false);
    }
  }
  const inspect = { apiVersion: 3, command: 'inspect', ok: true, exitCode: 0, diagnostics: [] };
  expect(validateShape('response', { ...inspect, result: { project: { ...project, modelSet: modelSetV2 } } }, 3).valid).toBe(false);
  expect(validateShape('response', { ...inspect, command: 'new', result: results.inspect }, 3).valid).toBe(false);
});

it('v3 bounded validation rejects an oversized operation list before reading a single operation', () => {
  let reads = 0;
  const operations = new Proxy(Array(10_001).fill(null), { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
    return Reflect.get(target, key, receiver);
  } });
  expect(validateShapeBounded('operations', { ...batch, operations }, 3)).toEqual({ valid: false, errorCount: 1 });
  expect(reads).toBe(0);
  const first = validateShapeBounded('operations', { ...batch, operations: [null] }, 3);
  expect(first.valid).toBe(false);
  expect(first.errorCount).toBeLessThan(128);
  expect(validateShapeBounded('operations', { ...batch, operations: Array(10_000).fill(null) }, 3)).toEqual(first);
});
