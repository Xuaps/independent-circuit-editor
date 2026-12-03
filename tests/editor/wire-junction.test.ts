import { expect, it } from 'vitest';
import { compileProject } from '../../src/core/compiler';
import type { WorkerPort } from '../../src/hosts/browser/simulation/protocol';
import { createLocalClient, wireRouteBasis } from '../../src/ui/editor/application';
import { wireJunctionHit } from '../../src/ui/editor/wire-junction';
import { expectedDetour, horizontalDetour, horizontalRouteWire, replaceFixtureWire, routeWire, verticalRouteWire, wireRouteFixture } from '../fixtures/wire-route';

const detoured = () => expectedDetour(wireRouteFixture(), horizontalRouteWire, horizontalDetour);
const point = { x: 253, y: 230 };

function request(client: ReturnType<typeof createLocalClient>) {
  const basis = client[wireRouteBasis]!()!;
  return { kind: 'split-wire-gesture' as const, ...basis, hit: wireJunctionHit(basis.design, point)! };
}

it('targets only one strict saved leg, without grid snapping or choosing by wire order', () => {
  const before = detoured(), wire = routeWire(before, horizontalRouteWire);
  const reversed = replaceFixtureWire(before, { ...wire, from: wire.to, to: wire.from, waypoints: [...wire.waypoints].reverse() });
  for (const design of [before, reversed]) {
    expect(wireJunctionHit(design, { x: 253.3, y: 230.9 })).toEqual({ wireId: wire.id, segment: 1, point });
  }
  expect(wireJunctionHit(before, { x: 180.4, y: 218.7 })).toEqual({ wireId: wire.id, segment: 0, point: { x: 180, y: 219 } });
  expect(wireJunctionHit(before, { x: 298.49, y: 230 })).toEqual({ wireId: wire.id, segment: 1, point: { x: 298, y: 230 } });
  for (const at of [{ x: 250, y: 232 }, { x: 300, y: 230 },
    { x: 180, y: 230 }, { x: 365, y: 230 }, { x: 410, y: 230 }, { x: 460, y: 200 }]) {
    expect(wireJunctionHit(before, at), JSON.stringify(at)).toBeUndefined();
  }
  const crossing = routeWire(before, verticalRouteWire);
  const overlapping = replaceFixtureWire(before, { ...crossing,
    from: { kind: 'dangling', position: { x: 210, y: 230 } },
    to: { kind: 'dangling', position: { x: 280, y: 230 } },
  });
  const doubledBack = replaceFixtureWire(before, { ...wire, waypoints: [
    { x: 180, y: 230 }, { x: 460, y: 230 }, { x: 210, y: 230 }, { x: 460, y: 230 },
  ] });
  expect(wireJunctionHit(overlapping, point)).toBeUndefined();
  expect(wireJunctionHit(doubledBack, point)).toBeUndefined();
  const parallel = replaceFixtureWire(before, { ...crossing,
    from: { kind: 'dangling', position: { x: 210, y: 231 } },
    to: { kind: 'dangling', position: { x: 280, y: 231 } },
  });
  const raw = { x: 253, y: 229 }; // Raw hits only y=230; projection onto y=230 is within both strokes.
  expect(wireJunctionHit(before, raw)?.point).toEqual(point);
  expect(wireJunctionHit(parallel, raw)).toBeUndefined();
});

it('applies one split, keeps both halves on the original net, and fences a duplicate before Undo', async () => {
  const before = detoured(), client = createLocalClient(before, (() => {
    const next = ['new_junction', 'new_tail'];
    return () => next.shift()!;
  })());
  const intent = request(client);
  const duplicate = { ...intent, hit: { ...intent.hit, segment: 0 } };
  expect(await client.dispatch(duplicate)).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_SPLIT' }] });
  const [first, stale] = await Promise.all([client.dispatch(intent), client.dispatch(intent)]);
  expect(first).toEqual({ ok: true, diagnostics: [], selection: ['new_junction'] });
  expect(stale).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_SPLIT' }] });
  const { design, history } = client.getSnapshot(), sheet = before.sheets[0]!, wire = routeWire(before, horizontalRouteWire);
  const node = { kind: 'junction', junctionId: 'new_junction' } as const;
  expect(design).toEqual({ ...before, revision: before.revision + 1, sheets: [{ ...sheet,
    junctions: [...sheet.junctions, { id: 'new_junction', position: point }],
    wires: [{ ...wire, to: node, waypoints: [horizontalDetour[0]] }, ...sheet.wires.slice(1),
      { id: 'new_tail', from: node, to: wire.to, waypoints: [horizontalDetour[1]] }],
  }] });
  expect(history).toMatchObject({ undoCount: 1, redoCount: 0 });
  const compiled = compileProject(design);
  expect(compiled.ok).toBe(true);
  if (!compiled.ok) throw new Error('Expected compiled split circuit');
  const net = compiled.value.wireNet(wire.id);
  expect(net).toBeDefined();
  expect(compiled.value.wireNet('new_tail')).toBe(net);
  expect(compiled.value.wireNet(verticalRouteWire)).not.toBe(net);
  expect((await client.dispatch({ kind: 'undo' })).ok).toBe(true);
  expect(client.getSnapshot()).toMatchObject({ design: { ...before, revision: before.revision + 2 }, history: { undoCount: 0, redoCount: 1 } });
});

it.each(['Run', 'file action'] as const)('fences a queued split at %s and keeps its capture stale after unlock', async boundary => {
  const worker: WorkerPort = { onmessage: null, onerror: null, postMessage() {}, terminate() {} };
  const client = createLocalClient(detoured(), undefined, () => worker);
  const old = request(client), before = client.getSnapshot(), split = client.dispatch(old);
  const fence = boundary === 'Run' ? client.run() : client.fileTransaction(async port => {
    expect(port.design()).toEqual(before.design);
  });
  const code = boundary === 'Run' ? 'EDIT_LOCKED' : 'FILE_BUSY';
  try {
    expect(await client.dispatch(old)).toMatchObject({ ok: false, diagnostics: [{ code }] });
    expect(await split).toMatchObject({ ok: false, diagnostics: [{ code }] });
  } finally { await fence; if (boundary === 'Run') client.stop(); }
  expect(await client.dispatch(old)).toMatchObject({ ok: false, diagnostics: [{ code: 'STALE_WIRE_SPLIT' }] });
  expect(client.getSnapshot()).toEqual(before);
  expect(client.getSnapshot().design).toBe(before.design);
});
