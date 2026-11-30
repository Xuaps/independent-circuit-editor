import { expect, it } from 'vitest';
import { applyOperations } from '../../src/core/commands';
import { compileProject, terminalKey } from '../../src/core/compiler';
import { COORDINATE_LIMIT, wirePoints } from '../../src/core/domain/geometry';
import { validateProject } from '../../src/core/domain/project';
import type { Operations, Project, Result, Scenario } from '../../src/core/domain/types';
import * as planners from '../../src/core/editor/planners';
import { runScenario } from '../../src/core/scenario';
import type { WorkerPort } from '../../src/hosts/browser/simulation/protocol';
import * as application from '../../src/ui/editor/application';
import { createLocalClient, type EditReceipt, type EditorClient } from '../../src/ui/editor/application';
import {
  expectedDetour, horizontalDetour, horizontalRouteWire, replaceFixtureWire, routeWire,
  storedWaypointWire, verticalDetour, verticalRouteWire, wireRouteFixture,
} from '../fixtures/wire-route';

function checked<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.diagnostics.map(item => item.code).join(', '));
  return result.value;
}

type WireRoutePlanner = (project: Project, wireId: string, offset: number) => Result<Operations>;
function requireRoutePlanner(): WireRoutePlanner {
  const planner: unknown = Reflect.get(planners, 'planWireRoute');
  expect(typeof planner, 'The shared planWireRoute(project, wireId, offset) planner is available').toBe('function');
  return planner as WireRoutePlanner;
}

type RouteBasis = Readonly<{ design: Project; routeToken?: symbol }>;
type RouteIntent = Readonly<{ kind: 'wire-route'; wireId: string; offset: number }> & RouteBasis;
function routeIntent(client: EditorClient): RouteIntent {
  // Exercise the same route dispatch on the pre-token implementation for the RED witness.
  const capability: unknown = Reflect.get(application, 'wireRouteBasis');
  const capture: unknown = typeof capability === 'symbol' ? Reflect.get(client, capability) : undefined;
  const basis = typeof capture === 'function' ? Reflect.apply(capture, client, []) as RouteBasis : { design: client.getSnapshot().design };
  return { kind: 'wire-route', wireId: horizontalRouteWire, offset: 30, ...basis };
}
function submitRoute(client: EditorClient, intent: RouteIntent): Promise<EditReceipt> {
  return Reflect.apply(client.dispatch, client, [intent]);
}

function circuitMeaning(project: Project) {
  const compiled = checked(compileProject(project));
  const { revision: _revision, terminal: _terminal, node: _node, net: _net, wireNet: _wireNet, ...topology } = compiled;
  const feed = compiled.wireNet(horizontalRouteWire)!;
  expect(feed.nodeIds).toEqual([terminalKey('source', 'plus'), terminalKey('switch', 'p1')]);
  expect(feed.wireIds).toEqual([horizontalRouteWire]);
  expect(compiled.wireNet(verticalRouteWire)?.id).not.toBe(feed.id);
  expect(compiled.net(JSON.stringify(['junction', 'isolated']))?.nodeIds).toEqual([JSON.stringify(['junction', 'isolated'])]);
  expect(compiled.net(terminalKey('spare', 'p1'))?.nodeIds).toEqual([terminalKey('spare', 'p1')]);

  const scenario: Scenario = {
    format: 'circuit-scenario', formatVersion: project.formatVersion,
    target: { projectId: project.projectId, revision: project.revision, modelSet: project.modelSet },
    untilMs: 20, limits: { maxEvents: 100, maxDeltaCycles: 128, maxTraceEntries: 100 }, probes: [],
    inputs: [
      { atMs: 10, sequence: 1, actions: [{ instanceId: 'switch', action: 'press', payload: {} }] },
      { atMs: 20, sequence: 2, actions: [{ instanceId: 'switch', action: 'release', payload: {} }] },
    ],
  };
  const { project: { revision: _targetRevision, ...target }, ...report } = checked(runScenario(project, scenario, 'wire_route'));
  expect(report.runOutcome).toBe('completed');
  expect(report.trace.complete).toBe(true);
  expect(report.trace.entries.map(frame => frame.atMs)).toEqual([0, 10, 20]);
  expect(report.trace.entries.map(frame => frame.observations.find(observation =>
    observation.target.kind === 'instance' && observation.target.id === 'lamp' && observation.observable === 'lit',
  )?.value)).toEqual([false, true, false].map(value => ({ quality: 'known', value })));
  return { topology, report: { ...report, project: target } };
}

it('v1 route fixture has distinct crossing nets and a working ordered switch/lamp trace', () => {
  const original = checked(validateProject(wireRouteFixture()));
  const sheet = original.sheets[0]!;
  expect(wirePoints(sheet, routeWire(original, horizontalRouteWire))).toEqual([{ x: 180, y: 200 }, { x: 460, y: 200 }]);
  expect(wirePoints(sheet, routeWire(original, verticalRouteWire))).toEqual([{ x: 300, y: 270 }, { x: 300, y: 150 }]);
  circuitMeaning(original);
});

it('planWireRoute detours v1 port endpoints with one wire.replace and preserves compiled meaning through crossings', () => {
  const original = checked(validateProject(wireRouteFixture()));
  const plan = requireRoutePlanner();
  const wire = routeWire(original, horizontalRouteWire);
  const batch = checked(plan(original, wire.id, 30));
  expect(batch.target).toMatchObject({ projectId: original.projectId, expectedRevision: original.revision });
  expect(batch.operations).toEqual([{ op: 'wire.replace', wireId: wire.id, from: wire.from, to: wire.to, waypoints: horizontalDetour }]);
  const applied = checked(applyOperations(original, batch)).project;
  expect(applied).toEqual(expectedDetour(original, wire.id, horizontalDetour));
  expect(circuitMeaning(applied)).toEqual(circuitMeaning(original));
  expect(original).toEqual(wireRouteFixture());
});

it('planWireRoute transposes a reversed vertical junction-to-dangling wire without changing either descriptor', () => {
  const plan = requireRoutePlanner();
  const original = checked(validateProject(wireRouteFixture()));
  const wire = routeWire(original, verticalRouteWire);
  const batch = checked(plan(original, wire.id, -20));
  expect(batch.operations).toEqual([{
    op: 'wire.replace', wireId: wire.id,
    from: { kind: 'junction', junctionId: 'cross_end' }, to: { kind: 'dangling', position: { x: 300, y: 150 } },
    waypoints: verticalDetour,
  }]);
  expect(checked(applyOperations(original, batch)).project).toEqual(expectedDetour(original, wire.id, verticalDetour));
});

it('planWireRoute rejects stored waypoints, invalid anchors and unsafe, collapsed or out-of-cap offsets', () => {
  const plan = requireRoutePlanner();
  const original = checked(validateProject(wireRouteFixture()));
  for (const id of ['missing', storedWaypointWire, 'd_return']) expect(plan(original, id, 20).ok, id).toBe(false);
  for (const offset of [0, -0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, COORDINATE_LIMIT, -COORDINATE_LIMIT - 201]) {
    expect(plan(original, horizontalRouteWire, offset).ok, `offset ${offset}`).toBe(false);
  }
  const wire = routeWire(original, verticalRouteWire);
  const dangling = (x: number, y: number) => ({ kind: 'dangling' as const, position: { x, y } });
  for (const [label, to] of [
    ['collapsed anchors', dangling(300, 270)], ['diagonal', dangling(301, 150)],
    ['noninteger anchor', dangling(300, 150.5)], ['out-of-cap anchor', dangling(300, COORDINATE_LIMIT + 1)],
    ['unsafe anchor', dangling(300, Number.MAX_SAFE_INTEGER + 1)],
    ['unresolved junction', { kind: 'junction', junctionId: 'missing' }],
    ['unresolved port', { kind: 'port', instanceId: 'source', portId: 'missing' }],
  ] as const) {
    expect(plan(replaceFixtureWire(original, { ...wire, to }), wire.id, 20).ok, label).toBe(false);
  }
  expect(original).toEqual(wireRouteFixture());
});

it('serialized wire-route rejects a same-ID/revision reload and an edit queued ahead, then accepts only a fresh draft', async () => {
  requireRoutePlanner();
  const client = createLocalClient(wireRouteFixture(), () => 'route_note');
  const discarded = routeIntent(client);
  expect(Object.isFrozen(discarded.design)).toBe(true);
  await client.fileTransaction(async port => port.replace(structuredClone(discarded.design)));
  const replacement = client.getSnapshot();
  expect(replacement.design).toEqual(discarded.design);
  expect(replacement.design).not.toBe(discarded.design);
  expect((await submitRoute(client, discarded)).ok).toBe(false);
  expect(client.getSnapshot()).toEqual(replacement);

  const stale = routeIntent(client);
  const edit = client.dispatch({ kind: 'annotation', position: { x: 500, y: 380 }, text: 'Queued ahead of route' });
  const routed = submitRoute(client, stale); // Call before awaiting edit: freshness is checked at execution.
  expect((await edit).ok).toBe(true);
  const edited = client.getSnapshot();
  expect((await routed).ok).toBe(false);
  expect(client.getSnapshot()).toEqual(edited);
  expect(edited.design.revision).toBe(stale.design.revision + 1);
  expect(edited.design.sheets[0]!.wires).toEqual(stale.design.sheets[0]!.wires);
  expect(edited.history.undoCount).toBe(1);

  expect((await submitRoute(client, routeIntent(client))).ok).toBe(true);
  const applied = client.getSnapshot();
  expect(applied.design.revision).toBe(edited.design.revision + 1);
  expect(applied.design).toEqual(expectedDetour(edited.design, horizontalRouteWire, horizontalDetour));
  expect(applied.history).toMatchObject({ undoCount: 2, redoCount: 0 });
  expect((await client.dispatch({ kind: 'undo' })).ok).toBe(true);
  const undone = client.getSnapshot();
  expect(undone.design.revision).toBe(applied.design.revision + 1);
  expect({ ...undone.design, revision: edited.design.revision }).toEqual(edited.design);
  expect(undone.history).toMatchObject({ undoCount: 1, redoCount: 1 });
  expect((await client.dispatch({ kind: 'redo' })).ok).toBe(true);
  const redone = client.getSnapshot();
  expect(redone.design.revision).toBe(undone.design.revision + 1);
  expect({ ...redone.design, revision: applied.design.revision }).toEqual(applied.design);
  expect(redone.history).toMatchObject({ undoCount: 2, redoCount: 0 });
});

it('wire-route rejects file-busy and Run without changing design, undo or redo', async () => {
  requireRoutePlanner();
  // Use only the existing transport port; actual circuit meaning is checked above.
  const worker: WorkerPort = { onmessage: null, onerror: null, postMessage() {}, terminate() {} };
  const client = createLocalClient(wireRouteFixture(), () => 'route_note', () => worker);
  expect((await client.dispatch({ kind: 'annotation', position: { x: 500, y: 380 }, text: 'Redo witness' })).ok).toBe(true);
  expect((await client.dispatch({ kind: 'undo' })).ok).toBe(true);
  const before = client.getSnapshot();
  expect(before.history).toMatchObject({ undoCount: 0, redoCount: 1 });
  const draft = routeIntent(client);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const file = client.fileTransaction(async () => { await waiting; });
  try {
    expect((await submitRoute(client, draft)).ok).toBe(false);
    expect(client.getSnapshot()).toEqual(before);
  } finally { release(); await file; }

  try {
    await client.run();
    expect(client.getSnapshot().mode).toBe('Running');
    expect((await submitRoute(client, draft)).ok).toBe(false);
    expect(client.getSnapshot()).toMatchObject({ design: before.design, history: before.history, dirty: before.dirty });
  } finally { client.stop(); }
  expect(client.getSnapshot().mode).toBe('Editing');
  expect(client.getSnapshot()).toMatchObject({ design: before.design, history: before.history, dirty: before.dirty });
});

it.each(['Run then Stop', 'file action without replacement'] as const)('wire-route rejects a captured draft after %s without refreshing design', async boundary => {
  const worker: WorkerPort = { onmessage: null, onerror: null, postMessage() {}, terminate() {} };
  const client = createLocalClient(wireRouteFixture(), () => 'route_note', () => worker);
  const draft = routeIntent(client), before = client.getSnapshot();
  if (boundary === 'Run then Stop') {
    try {
      await client.run();
      expect(client.getSnapshot().mode).toBe('Running');
      expect(client.getSnapshot().design).toBe(before.design);
    } finally { client.stop(); }
  } else {
    await client.fileTransaction(async port => { expect(port.design()).toEqual(before.design); });
  }
  expect(client.getSnapshot()).toEqual(before);
  expect(client.getSnapshot().design).toBe(before.design);
  const rejected = await submitRoute(client, draft);
  expect.soft(rejected).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_ROUTE' }] });
  expect(client.getSnapshot()).toEqual(before);
  expect(client.getSnapshot().design).toBe(before.design);
  expect((await submitRoute(client, routeIntent(client))).ok).toBe(true);
  expect(client.getSnapshot().design).toEqual(expectedDetour(before.design, horizontalRouteWire, horizontalDetour));
  expect(client.getSnapshot().history).toMatchObject({ undoCount: 1, redoCount: 0 });
});

it.each(['Run', 'file action'] as const)('queued route is fenced by %s admission; an already queued ordinary edit still drains', async boundary => {
  const worker: WorkerPort = { onmessage: null, onerror: null, postMessage() {}, terminate() {} };
  const create = () => createLocalClient(wireRouteFixture(), () => 'route_note', () => worker);
  const admit = (client: EditorClient) => boundary === 'Run' ? client.run() : client.fileTransaction(async () => {});
  const client = create(), before = client.getSnapshot();
  const route = submitRoute(client, routeIntent(client));
  const fence = admit(client);
  try { expect((await route).ok).toBe(false); } finally { await fence; if (boundary === 'Run') client.stop(); }
  expect(client.getSnapshot()).toEqual(before);
  expect(client.getSnapshot().design).toBe(before.design);

  const ordinary = create();
  const edit = ordinary.dispatch({ kind: 'annotation', position: { x: 500, y: 380 }, text: 'Accepted before lock' });
  const ordinaryFence = admit(ordinary);
  try { expect((await edit).ok).toBe(true); } finally { await ordinaryFence; if (boundary === 'Run') ordinary.stop(); }
  expect(ordinary.getSnapshot().design.revision).toBe(before.design.revision + 1);
  expect(ordinary.getSnapshot().design.sheets[0]!.annotations).toEqual([{ id: 'route_note', position: { x: 500, y: 380 }, text: 'Accepted before lock' }]);
  expect(ordinary.getSnapshot().history).toMatchObject({ undoCount: 1, redoCount: 0 });
});
