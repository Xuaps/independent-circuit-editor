import { expect, it } from 'vitest';
import { applyOperations } from '../../src/core/commands';
import { compileProject, terminalKey } from '../../src/core/compiler';
import { COORDINATE_LIMIT } from '../../src/core/domain/geometry';
import { validateProject } from '../../src/core/domain/project';
import type { Point, Project, Result, Wire } from '../../src/core/domain/types';
import { detouredWireRoute, planWireRoute, planWireStraighten } from '../../src/core/editor/planners';
import { evaluateElectrical } from '../../src/core/electrical';
import type { WorkerPort } from '../../src/hosts/browser/simulation/protocol';
import { createLocalClient, wireRouteBasis, type EditorClient, type Intent } from '../../src/ui/editor/application';
import { expectedDetour, horizontalDetour, horizontalRouteWire, replaceFixtureWire, routeWire, storedWaypointWire, verticalRouteWire, wireRouteFixture } from '../fixtures/wire-route';

function checked<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.diagnostics.map(item => item.code).join(', '));
  return result.value;
}
const straight = (): Project => ({ ...wireRouteFixture(), formatVersion: 5, modelSet: { id: 'core.dc', version: 5 } });
const detoured = () => expectedDetour(straight(), horizontalRouteWire, horizontalDetour);

function removalIntent(client: EditorClient): Extract<Intent, { kind: 'wire-straighten' }> {
  const basis = client[wireRouteBasis]?.();
  if (!basis) throw new Error('Expected an unlocked route capture');
  return { kind: 'wire-straighten', wireId: horizontalRouteWire, ...basis };
}

it.each([
  { wireId: horizontalRouteWire, offset: 30, waypoints: horizontalDetour },
  { wireId: verticalRouteWire, offset: -13, waypoints: [{ x: 287, y: 270 }, { x: 287, y: 150 }] },
  { wireId: verticalRouteWire, offset: -COORDINATE_LIMIT, waypoints: [{ x: -999700, y: 270 }, { x: -999700, y: 150 }] },
])('planWireStraighten inverts planWireRoute for $wireId at $offset, including imported geometry', ({ wireId, offset, waypoints }) => {
  const original = straight();
  const imported = checked(validateProject(expectedDetour(original, wireId, waypoints)));
  expect(checked(applyOperations(original, checked(planWireRoute(original, wireId, offset)))).project).toEqual(imported);
  const wire = routeWire(imported, wireId);
  expect(detouredWireRoute(imported, wireId)?.wire).toBe(wire);
  const batch = checked(planWireStraighten(imported, wireId));
  expect(batch.target).toMatchObject({ projectId: imported.projectId, expectedRevision: imported.revision });
  expect(batch.operations).toEqual([{ op: 'wire.replace', wireId, from: wire.from, to: wire.to, waypoints: [] }]);
  expect(checked(applyOperations(imported, batch)).project).toEqual({ ...original, revision: imported.revision + 1 });
  expect(routeWire(imported, wireId).waypoints).toEqual(waypoints);
});

it('planWireStraighten rejects zero offset, extra or unordered points, unsupported polylines and invalid anchors', () => {
  const original = straight(), wire = routeWire(original, verticalRouteWire);
  const dangling = (x: number, y: number) => ({ kind: 'dangling' as const, position: { x, y } });
  const jog: readonly Point[] = [{ x: 287, y: 270 }, { x: 287, y: 150 }];
  const unsupported: readonly { label: string; wire: Wire; valid: boolean }[] = [
    { label: 'diagonal anchors with three orthogonal legs', wire: { ...wire, to: dangling(340, 150), waypoints: jog }, valid: true },
    { label: 'two collinear interior points', wire: { ...wire, waypoints: [{ x: 300, y: 230 }, { x: 300, y: 190 }] }, valid: true },
    { label: 'one extra point along the offset span', wire: { ...wire, waypoints: [jog[0]!, { x: 287, y: 200 }, jog[1]!] }, valid: true },
    { label: 'offset above the limit with all coordinates bounded', wire: { ...wire, waypoints: [{ x: -999701, y: 270 }, { x: -999701, y: 150 }] }, valid: true },
    { label: 'zero offset', wire: { ...wire, waypoints: [{ x: 300, y: 270 }, { x: 300, y: 150 }] }, valid: false },
    { label: 'reversed stored points', wire: { ...wire, waypoints: [...jog].reverse() }, valid: false },
    { label: 'unequal offsets', wire: { ...wire, waypoints: [jog[0]!, { x: 286, y: 150 }] }, valid: false },
    { label: 'fractional offset', wire: { ...wire, waypoints: [{ x: 287.5, y: 270 }, { x: 287.5, y: 150 }] }, valid: false },
    { label: 'out-of-bounds offset span', wire: { ...wire, waypoints: [{ x: COORDINATE_LIMIT + 1, y: 270 }, { x: COORDINATE_LIMIT + 1, y: 150 }] }, valid: false },
    { label: 'coincident anchors', wire: { ...wire, to: dangling(300, 270), waypoints: jog }, valid: false },
    { label: 'out-of-bounds anchor', wire: { ...wire, to: dangling(300, COORDINATE_LIMIT + 1), waypoints: jog }, valid: false },
    { label: 'unresolved junction', wire: { ...wire, from: { kind: 'junction', junctionId: 'missing' }, waypoints: jog }, valid: false },
    { label: 'unresolved port', wire: { ...wire, from: { kind: 'port', instanceId: 'source', portId: 'missing' }, waypoints: jog }, valid: false },
  ];
  for (const { label, wire, valid } of unsupported) {
    const project = replaceFixtureWire(original, wire);
    if (valid) expect(validateProject(project).ok, label).toBe(true);
    expect(detouredWireRoute(project, wire.id), label).toBeUndefined();
    expect(planWireStraighten(project, wire.id).ok, label).toBe(false);
  }
  for (const wireId of ['missing', horizontalRouteWire, storedWaypointWire, 'd_return']) {
    expect(planWireStraighten(original, wireId).ok, wireId).toBe(false);
  }
});

it('wire-straighten removes only waypoints, rejects duplicate intents, and Undo restores the exact detour', async () => {
  const before = detoured(), client = createLocalClient(before);
  const invalid = await client.dispatch({ ...removalIntent(client), wireId: storedWaypointWire });
  expect(invalid).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_ROUTE' }] });
  expect(client.getSnapshot()).toMatchObject({ design: before, dirty: false, history: { undoCount: 0, redoCount: 0 } });
  const intent = removalIntent(client);
  const [first, duplicate] = await Promise.all([client.dispatch(intent), client.dispatch(intent)]);
  expect(first).toEqual({ ok: true, diagnostics: [] });
  expect(duplicate).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_ROUTE' }] });
  const after = client.getSnapshot();
  expect(after.design).toEqual({ ...straight(), revision: before.revision + 1 });
  expect(after.history).toMatchObject({ undoCount: 1, redoCount: 0 });
  const oldCircuit = checked(compileProject(before)), newCircuit = checked(compileProject(after.design));
  expect(newCircuit.nodes).toEqual(oldCircuit.nodes);
  expect(newCircuit.wires).toEqual(oldCircuit.wires);
  expect(newCircuit.nets).toEqual(oldCircuit.nets);
  expect(newCircuit.wireNet(horizontalRouteWire)).toMatchObject({
    nodeIds: [terminalKey('source', 'plus'), terminalKey('switch', 'p1')], wireIds: [horizontalRouteWire],
  });
  expect(newCircuit.wireNet(verticalRouteWire)?.id).not.toBe(newCircuit.wireNet(horizontalRouteWire)?.id);
  for (const closed of [false, true]) {
    const contacts = [{ instanceId: 'switch', closed: { quality: 'known', value: closed } }];
    const electrical = evaluateElectrical(oldCircuit, contacts);
    expect(electrical).toMatchObject({ ok: true, loads: [{ instanceId: 'lamp', powered: closed }, { instanceId: 'spare', powered: false }] });
    expect(evaluateElectrical(newCircuit, contacts)).toEqual(electrical);
  }
  expect((await client.dispatch({ kind: 'undo' })).ok).toBe(true);
  expect(client.getSnapshot()).toMatchObject({ history: { undoCount: 0, redoCount: 1 }, dirty: false });
  expect(client.getSnapshot().design).toEqual({ ...before, revision: after.design.revision + 1 });
});

it('wire-straighten rejects a same-ID/revision replacement and an intervening route edit, then accepts a fresh intent', async () => {
  const before = detoured(), client = createLocalClient(before);
  const old = removalIntent(client);
  await client.fileTransaction(async port => port.replace(structuredClone(before)));
  const reopened = client.getSnapshot(), fresh = removalIntent(client);
  expect(reopened.design).toEqual(old.design);
  expect(reopened.design).not.toBe(old.design);
  for (const intent of [old, { ...old, routeToken: fresh.routeToken }]) {
    expect(await client.dispatch(intent)).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_ROUTE' }] });
    expect(client.getSnapshot()).toBe(reopened);
  }

  const wire = routeWire(before, horizontalRouteWire);
  const waypoints = [{ x: 180, y: 231 }, { x: 460, y: 231 }];
  const change = client.dispatch({ kind: 'apply', operations: [{ op: 'wire.replace', wireId: wire.id, from: wire.from, to: wire.to, waypoints }] });
  const removal = client.dispatch(fresh); // Both requests use the same public revision when submitted.
  expect((await change).ok).toBe(true);
  expect(await removal).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_ROUTE' }] });
  expect(client.getSnapshot().design).toEqual(expectedDetour(before, wire.id, waypoints));
  expect(client.getSnapshot().history).toMatchObject({ undoCount: 1, redoCount: 0 });
  expect((await client.dispatch(removalIntent(client))).ok).toBe(true);
  expect(client.getSnapshot().design).toEqual({ ...straight(), revision: before.revision + 2 });
});

it.each(['Run', 'file action'] as const)('wire-straighten is fenced at %s admission and its old capture stays stale after unlock', async boundary => {
  // Exercise the real client queue and controller lock, not the physics (covered in the browser with a real worker).
  const worker: WorkerPort = { onmessage: null, onerror: null, postMessage() {}, terminate() {} };
  const client = createLocalClient(detoured(), undefined, () => worker);
  const intent = removalIntent(client), before = client.getSnapshot();
  const queued = client.dispatch(intent);
  const fence = boundary === 'Run' ? client.run() : client.fileTransaction(async port => { expect(port.design()).toEqual(before.design); });
  const code = boundary === 'Run' ? 'EDIT_LOCKED' : 'FILE_BUSY';
  try {
    expect(client[wireRouteBasis]?.()).toBeNull();
    const deniedAtAdmission = client.dispatch(intent);
    expect(await deniedAtAdmission).toMatchObject({ ok: false, diagnostics: [{ code }] });
    expect(await queued).toMatchObject({ ok: false, diagnostics: [{ code }] });
  } finally { await fence; if (boundary === 'Run') client.stop(); }
  expect(client.getSnapshot()).toEqual(before);
  expect(client.getSnapshot().design).toBe(before.design);
  expect(await client.dispatch(intent)).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_ROUTE' }] });
  expect(client.getSnapshot()).toEqual(before);
  expect((await client.dispatch(removalIntent(client))).ok).toBe(true);
  expect(client.getSnapshot().history).toMatchObject({ undoCount: 1, redoCount: 0 });
});
