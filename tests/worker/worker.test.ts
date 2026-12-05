import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context, Publication, Request } from '../../src/hosts/browser/simulation/protocol';
import { feedback, selfhold } from '../fixtures/scenarios/build';
const context: Context = { epoch: 1, document: 2, projectId: 'project', revision: 0, runId: 'test' };
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });
async function harness(project = selfhold()) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const frames: Publication[] = [];
  const scope = { postMessage: (message: Publication) => frames.push(structuredClone(message)), onmessage: null as null | ((event: MessageEvent<Request>) => void) };
  vi.stubGlobal('self', scope); await import('../../src/hosts/browser/simulation/worker');
  let sequence = 0;
  const send = (command: Request['command'], override: Partial<Request> = {}) => scope.onmessage!({ data: { context, sequence: ++sequence, command, ...override } } as MessageEvent<Request>);
  send({ kind: 'start', project });
  return { frames, send, last: () => frames.at(-1)! };
}
describe('actual worker entry with injected host clock (shared engine, no fake physics)', () => {
  it('anchors integer 1x time; paused duration creates no debt; Step is exact +1 and Resume consumes pending', async () => {
    const h = await harness(); expect(h.last().mode).toBe('Running');
    vi.advanceTimersByTime(500); expect(h.last().runtime?.timeMs).toBe(500);
    h.send({ kind: 'pause' }); vi.advanceTimersByTime(1000); expect(h.last().runtime?.timeMs).toBe(500);
    h.send({ kind: 'input', instanceId: 'instance2', action: 'press' }); expect(h.last().runtime?.pending).toHaveLength(1);
    expect(h.last().runtime?.live.find(o => o.target.id === 'device2')?.value).toEqual({ quality: 'known', value: false });
    h.send({ kind: 'step' }); expect(h.last().runtime?.timeMs).toBe(501); expect(h.last().runtime?.pending).toHaveLength(0);
    h.send({ kind: 'resume' }); vi.advanceTimersByTime(100); expect(h.last().runtime?.timeMs).toBe(601);
    expect(h.last().runtime?.live.find(o => o.target.id === 'device3')?.value).toEqual({ quality: 'known', value: true });
  });
  it.each(['valid input', 'rejected input', 'rejected lifecycle'] as const)('preserves continuous 1x time with inter-tick %s every 10ms', async kind => {
    const h = await harness();
    for (let n = 0; n < 100; n++) {
      // Real worker interval remains 25ms; commands deliberately fall between ticks.
      vi.advanceTimersByTime(10);
      if (kind === 'rejected lifecycle') h.send({ kind: n % 2 ? 'resume' : 'step' });
      else h.send({ kind: 'input', instanceId: kind === 'valid input' ? 'instance2' : 'missing', action: n % 2 ? 'release' : 'press' });
      expect(h.last().mode).toBe('Running');
      expect(h.last().error === null).toBe(kind === 'valid input');
    }
    expect(performance.now()).toBe(1000);
    expect(h.last().runtime?.timeMs).toBe(1000);
    expect(h.last().runtime?.processedEvents).toBe(kind === 'valid input' ? 100 : 0);
    h.send({ kind: 'pause' }); vi.advanceTimersByTime(1000);
    expect(h.last().runtime?.timeMs).toBe(1000);
    h.send({ kind: 'step' }); expect(h.last().runtime?.timeMs).toBe(1001);
    h.send({ kind: 'resume' }); vi.advanceTimersByTime(1000);
    expect(h.last().runtime?.timeMs).toBe(2001);
  });
  it('rejects duplicate/out-of-order/wrong-context requests; release+pause is atomic and paused releases remain pending', async () => {
    const h = await harness(); h.send({ kind: 'input', instanceId: 'instance2', action: 'press' }); const events = h.last().runtime!.processedEvents;
    h.send({ kind: 'input', instanceId: 'instance2', action: 'press' }, { sequence: 2 }); expect(h.last().runtime!.processedEvents).toBe(events);
    h.send({ kind: 'release' }, { sequence: 3 }); expect(h.last().mode).toBe('Paused');
    expect(h.last().runtime?.live.find(o => o.target.id === 'device2')?.value).toEqual({ quality: 'known', value: false });
    h.send({ kind: 'input', instanceId: 'instance2', action: 'press' }, { sequence: 4, context: { ...context, revision: 9 } }); expect(h.last().runtime?.pending).toHaveLength(0);
    h.send({ kind: 'input', instanceId: 'instance2', action: 'press' }, { sequence: 4 }); h.send({ kind: 'release' }, { sequence: 5 }); expect(h.last().runtime?.pending).toHaveLength(2);
    h.send({ kind: 'step' }, { sequence: 6 }); expect(h.last().runtime?.pending).toHaveLength(0); expect(h.last().runtime?.live.find(o => o.target.id === 'device2')?.value).toEqual({ quality: 'known', value: false });
  });
  it('keeps startup/preflight failures explicit on heartbeat rather than misreporting a silent worker', async () => {
    const h = await harness();
    // A separate worker starts with a structurally valid source-less draft.
    vi.clearAllTimers(); vi.resetModules();
    const frames: Publication[] = [], scope = { postMessage: (f: Publication) => frames.push(f), onmessage: null as null | ((event: MessageEvent<Request>) => void) };
    vi.stubGlobal('self', scope); await import('../../src/hosts/browser/simulation/worker');
    const p = selfhold(); const noSource = { ...p, sheets: [{ ...p.sheets[0]!, instances: p.sheets[0]!.instances.filter(i => i.id !== 'instance0'), wires: [] }] };
    scope.onmessage!({ data: { context, sequence: 1, command: { kind: 'start', project: noSource } } } as unknown as MessageEvent<Request>);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ sequence: 1, publication: 1, mode: 'Faulted', runtime: null, startupRejection: 'readiness' });
    expect(frames[0]?.error).toContain('SOURCE_COUNT');
    vi.advanceTimersByTime(500);
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.at(-1)?.mode).toBe('Faulted'); expect(frames.at(-1)?.runtime).toBeNull();
    expect(frames.at(-1)?.error).toBe(frames[0]?.error);
    expect(frames.slice(1).every(frame => !Object.hasOwn(frame, 'startupRejection'))).toBe(true);
    expect(h.frames).not.toHaveLength(0);
    expect(h.frames.every(frame => !Object.hasOwn(frame, 'startupRejection'))).toBe(true);
  });
  it('does not attach readiness metadata to a real initial engine fault', async () => {
    const h = await harness(feedback());
    expect(h.last()).toMatchObject({ sequence: 1, publication: 1, mode: 'Faulted',
      runtime: { status: 'faulted', lastCommittedTimeMs: null } });
    expect(h.last().runtime?.diagnostics.map(d => d.code)).toContain('NONCONVERGENT');
    expect(Object.hasOwn(h.last(), 'startupRejection')).toBe(false);
  });
  it('publishes at most 64 retained tail frames, not full core history on every clock tick', async () => {
    const h = await harness();
    for (let n = 0; n < 90; n++) { vi.advanceTimersByTime(125); h.send({ kind: 'input', instanceId: 'instance2', action: n % 2 ? 'release' : 'press' }); }
    expect(h.last().runtime?.history).toHaveLength(64); expect(h.last().runtime!.history[0]!.atMs).toBeGreaterThan(0);
    expect(h.frames.every(f => !f.runtime || f.runtime.history.length <= 64)).toBe(true);
  });
  it('does not clone accumulated runtime history on a non-publishing clock tick', async () => {
    const h = await harness();
    vi.advanceTimersByTime(125);
    h.send({ kind: 'input', instanceId: 'instance2', action: 'press' });
    const pressed = (runtime: NonNullable<Publication['runtime']>) =>
      runtime.live.find(o => o.target.kind === 'device' && o.target.id === 'device2' && o.observable === 'pressed')?.value;
    const press = h.last().runtime!;
    expect(h.last().mode).toBe('Running');
    expect(press.timeMs).toBe(125);
    expect(press.processedEvents).toBe(1);
    expect(pressed(press)).toEqual({ quality: 'known', value: true });
    const historyLength = press.history.length;
    expect(historyLength).toBeGreaterThan(0);
    const posts = h.frames.length;
    const hasRuntimeHistory = (value: unknown) =>
      value !== null && typeof value === 'object' &&
      'runId' in value && value.runId === press.runId &&
      'history' in value && Array.isArray(value.history);

    const clone = vi.spyOn(globalThis, 'structuredClone');
    let runtimeHistoryClones: number;
    try {
      vi.advanceTimersByTime(25);
      runtimeHistoryClones = clone.mock.calls.filter(([value]) =>
        hasRuntimeHistory(value) ||
        (value !== null && typeof value === 'object' && 'runtime' in value && hasRuntimeHistory(value.runtime))
      ).length;
    } finally {
      clone.mockRestore();
    }
    expect(h.frames).toHaveLength(posts);
    expect(h.last().runtime?.timeMs).toBe(125);
    expect(runtimeHistoryClones).toBe(0);

    // Input commits at the current core time, before any later tick can catch it up.
    h.send({ kind: 'input', instanceId: 'instance2', action: 'release' });
    expect(h.frames).toHaveLength(posts + 1);
    const release = h.last().runtime!;
    expect(release.timeMs).toBe(150);
    expect(release.history).toHaveLength(historyLength + 1);
    expect(release.history.at(-1)?.atMs).toBe(150);
    expect(release.processedEvents).toBe(press.processedEvents + 1);
    expect(pressed(release)).toEqual({ quality: 'known', value: false });

    vi.advanceTimersByTime(100);
    expect(h.frames).toHaveLength(posts + 2);
    expect(h.last().runtime?.timeMs).toBe(250);
    expect(h.last().runtime?.history).toEqual(release.history);
    expect(h.last().runtime?.processedEvents).toBe(release.processedEvents);
  });
});
