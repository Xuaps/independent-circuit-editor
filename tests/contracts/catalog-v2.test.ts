import { expect, it } from 'vitest';
import { limitedMetadata, metadataFor } from '../../src/contracts/metadata';
import { validateShapeBounded } from '../../src/contracts/validation';
import { definitionsFor, getDefinition, maintainedSwitchId } from '../../src/core/catalog';
import { operationsFor } from '../../src/core/commands';
import { createProject } from '../../src/core/domain/project';
import type { Instance } from '../../src/core/domain/types';
import { createSession } from '../../src/core/session';

it('v2 adds exactly one definition without changing the seven published v1 model contracts', () => {
  const profile = metadataFor(2);
  expect(profile.definitions.slice(0, 7)).toEqual(limitedMetadata.definitions);
  expect(definitionsFor(2).slice(0, 7)).toEqual(definitionsFor(1));
  expect(definitionsFor(2)).toHaveLength(8);
  expect(getDefinition(maintainedSwitchId)).toBeUndefined();
  expect(getDefinition(maintainedSwitchId, 1, 2)).toMatchObject({
    actions: ['setOn', 'setOff'], observables: { closed: 'boolean' }, behavior: { stateOwner: 'instance' },
  });
  expect(profile.deviceObservables.maintainedSwitch).toEqual({});
});

it('a trusted v1 session rejects even a transient SPST insertion atomically without consulting the palette', () => {
  const created = createProject('p', 's');
  if (!created.ok) throw new Error('fixture');
  const session = createSession(created.value);
  if (!session.ok) throw new Error('fixture');
  const instance: Instance = { id: 'switch', definition: { id: maintainedSwitchId, version: 1 }, variant: 'default',
    deviceId: null, parameters: {}, transform: { position: { x: 100, y: 100 }, rotation: 0, mirrorX: false }, label: '',
    markings: { showDeviceName: true, showLabel: true, showTerminals: true, terminalLabels: {} } };
  const before = session.value.view();
  const ops = operationsFor(created.value, [
    { op: 'instance.place', sheetId: 's', instance },
    { op: 'instance.remove', instanceId: instance.id },
  ]);
  expect(session.value.apply(ops)).toMatchObject({ ok: false, diagnostics: [{ code: 'UNKNOWN_DEFINITION', operationIndex: 0 }] });
  expect(session.value.view()).toEqual(before);
});

it('v2 bounded validation rejects over-limit operations before inspecting any item', () => {
  let reads = 0;
  const operations = new Proxy(Array(10_001).fill(null), { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
    return Reflect.get(target, key, receiver);
  } });
  const batch = { format: 'circuit-operations', formatVersion: 2, target: { projectId: 'p', expectedRevision: 0, modelSet: { id: 'core.dc', version: 2 } } };
  expect(validateShapeBounded('operations', { ...batch, operations }, 2)).toEqual({ valid: false, errorCount: 1 });
  expect(reads).toBe(0);
  const badItem = Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`field${n}`, 0]));
  const firstBadItem = validateShapeBounded('operations', { ...batch, operations: [badItem] }, 2);
  expect(firstBadItem).toMatchObject({ valid: false });
  expect(firstBadItem.errorCount).toBeLessThan(128);
  expect(validateShapeBounded('operations', { ...batch, operations: Array(10_000).fill(badItem) }, 2)).toEqual(firstBadItem);
});
