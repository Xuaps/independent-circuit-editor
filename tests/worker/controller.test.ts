import { afterEach, describe, expect, it, vi } from 'vitest';
import { runtimeController } from '../../src/hosts/browser/simulation/controller';
import type { RunObserver, RunResultV1 } from '../../src/hosts/browser/simulation/run-observation';
import { createLocalClient } from '../../src/ui/editor/application';
import type { Publication, Request, RuntimeState, WorkerPort } from '../../src/hosts/browser/simulation/protocol';
import { feedback, selfhold } from '../fixtures/scenarios/build';
import { createSession } from '../../src/core/session';
class FakeWorker implements WorkerPort {
  onmessage: WorkerPort['onmessage'] = null; onerror: WorkerPort['onerror'] = null;
  sent: Request[] = []; terminated = false;
  postMessage(message: Request) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  frame(overrides: Partial<Publication> = {}) {
    const request = this.sent.at(-1)!;
    const s = createSession(request.command.kind === 'start' ? request.command.project : selfhold());
    if (!s.ok) throw Error(); s.value.run(request.context.runId);
    const v = s.value.view();
    return { context: request.context, sequence: request.sequence, publication: 1, mode: 'Running' as const, runtime: v.runtime, error: null, ...overrides };
  }
  emit(data: Publication) { this.onmessage?.({ data } as MessageEvent<Publication>); }
}
describe('bounded runtime transport and synchronous escape hatch', () => {
  it('ignores wrong identities/revision/epoch, duplicate/out of order publications and impossible command acknowledgements', () => {
    const w = new FakeWorker(), updates: RuntimeState[] = [], c = runtimeController(s => updates.push(s), () => w);
    c.start(selfhold(), 1); const good = w.frame();
    for (const context of [{ ...good.context, epoch: 90 }, { ...good.context, document: 99 }, { ...good.context, revision: 99 }, { ...good.context, runId: 'old' }, { ...good.context, projectId: 'wrong' }]) w.emit({ ...good, context });
    w.emit({ ...good, sequence: 9 });
    w.emit({ ...good, runtime: { ...good.runtime!, revision: 999 } });
    w.emit({ ...good, runtime: { ...good.runtime!, runId: 'obsolete_g1' } });
    expect(updates).toHaveLength(1);
    w.emit(good); expect(updates).toHaveLength(2); w.emit(good); w.emit({ ...good, publication: 0 }); expect(updates).toHaveLength(2);
    c.command({ kind: 'pause' }); w.emit({ ...good, sequence: 2, publication: 2, mode: 'Paused' });
    w.emit({ ...good, sequence: 1, publication: 3 }); expect(updates.at(-1)?.mode).toBe('Paused');
    c.stop(); const count = updates.length; w.emit({ ...good, publication: 4 }); expect(updates).toHaveLength(count); expect(w.terminated).toBe(true);
  });
  it('keeps pending-intent acknowledgements even at unchanged physics publication', () => {
    const w = new FakeWorker(), updates: RuntimeState[] = [], c = runtimeController(s => updates.push(s), () => w);
    c.start(selfhold(), 0); const good = w.frame(); w.emit(good);
    c.command({ kind: 'pause' }); w.emit({ ...good, sequence: 2, publication: 2, mode: 'Paused' });
    c.command({ kind: 'input', instanceId: 'instance2', action: 'press' });
    w.emit({ ...good, sequence: 3, publication: 3, mode: 'Paused', runtime: { ...good.runtime!, pending: [{ atMs: 0, sequence: 1, actions: [{ instanceId: 'instance2', action: 'press', payload: {} }] }] } });
    expect(updates.at(-1)?.runtime?.pending).toHaveLength(1); c.stop(true); expect(updates.at(-1)?.runtime).toBeNull();
  });
  it('unresponsive worker faults honestly and Stop never awaits it; obsolete error callbacks cannot damage a restarted run', () => {
    vi.useFakeTimers(); const workers: FakeWorker[] = [], updates: RuntimeState[] = [];
    const c = runtimeController(s => updates.push(s), () => { const w = new FakeWorker(); workers.push(w); return w; });
    c.start(selfhold(), 0); vi.advanceTimersByTime(3001); expect(updates.at(-1)?.mode).toBe('Faulted'); expect(updates.at(-1)?.error).toContain('unresponsive');
    c.stop(); expect(updates.at(-1)?.mode).toBe('Editing'); c.start(selfhold(), 0);
    workers[0]!.onerror?.({} as ErrorEvent); expect(updates.at(-1)?.mode).toBe('Running'); c.stop(); vi.useRealTimers();
  });
  it('drains accepted edits before capture, fences every mutator, and preserves design/history/dirty across Stop/Reset', async () => {
    const w = new FakeWorker(), client = createLocalClient(selfhold(), undefined, () => w);
    const edit = client.dispatch({ kind: 'annotation', position: { x: 20, y: 20 }, text: 'accepted' }); const run = client.run();
    for (const intent of [{ kind: 'undo' }, { kind: 'redo' }, { kind: 'delete', ids: ['instance1'], policy: 'detach' }, { kind: 'annotation', position: { x: 30, y: 30 }, text: 'late' }] as const) expect((await client.dispatch(intent)).diagnostics[0]?.code).toBe('EDIT_LOCKED');
    await edit; await run;
    const before = client.getSnapshot(), bytes = client.inspect(); expect(w.sent[0]?.command.kind).toBe('start');
    if (w.sent[0]?.command.kind === 'start') expect(w.sent[0].command.project.sheets[0]?.annotations).toHaveLength(1);
    w.emit(w.frame({ runtime: null })); expect(client.getSnapshot().design).toBe(before.design);
    client.stop(); expect(client.getSnapshot().history).toEqual(before.history); expect(client.getSnapshot().dirty).toBe(true); expect(client.inspect()).toBe(bytes);
    client.stop(true); expect(client.getSnapshot().history).toEqual(before.history); expect((await client.dispatch({ kind: 'undo' })).ok).toBe(true);
  });
  it('bounds unacknowledged commands and does not enqueue unbounded work', () => {
    const w = new FakeWorker(), updates: RuntimeState[] = [], c = runtimeController(s => updates.push(s), () => w);
    c.start(selfhold(), 0); for (let n = 0; n < 1100; n++) c.command({ kind: 'input', instanceId: 'instance2', action: 'press' });
    expect(w.sent).toHaveLength(1024); expect(w.terminated).toBe(true); expect(updates.at(-1)?.error).toContain('pending limit'); c.stop();
  });
  it('Save can await a native picker while pause/release/Stop bypass file queue; replacement remains guarded', async () => {
    const w = new FakeWorker(), client = createLocalClient(selfhold(), undefined, () => w); await client.run();
    let finish!: () => void;
    const save = client.fileTransaction(async port => { expect(() => port.replace()).toThrow('Stop'); await new Promise<void>(r => finish = r); port.confirmSaved(); });
    await Promise.resolve(); client.control({ kind: 'pause' }); client.control({ kind: 'release' }); expect(w.sent.map(r => r.command.kind)).toEqual(['start', 'pause', 'release']);
    client.stop(); expect(client.getSnapshot().mode).toBe('Editing'); expect(w.terminated).toBe(true); finish(); await save;
    expect(client.getSnapshot().design).toEqual(selfhold()); expect(client.getSnapshot().dirty).toBe(false);
  });
});

type AssertFalse<T extends false> = T;
type AsyncRecorder = (row: RunResultV1) => Promise<void>;
type _AsyncRecorderIsRejected = AssertFalse<AsyncRecorder extends RunObserver['record'] ? true : false>;

describe('synthetic-only Run observation', () => {
  const release = 'a'.repeat(40);
  const stamp = 'VITE_EDITOR_SOURCE_REVISION';
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

  function fixture(factory?: () => WorkerPort) {
    vi.stubEnv(stamp, release);
    const workers: FakeWorker[] = [], updates: RuntimeState[] = [], results: RunResultV1[] = [];
    let time = 10;
    const now = vi.fn(() => time);
    const record = vi.fn((row: RunResultV1): undefined => { results.push(row); });
    const c = runtimeController(state => updates.push(state), factory ?? (() => {
      const worker = new FakeWorker(); workers.push(worker); return worker;
    }), { now, record });
    return { c, now, record, results, updates, workers, time: (value: number) => { time = value; } };
  }

  it('records only the first accepted current usable frame, after ordinary state publication', () => {
    const { c, workers, results, updates, time, record } = fixture();
    record.mockImplementation(row => { expect(updates.at(-1)?.runtime?.lastCommittedTimeMs).toBe(0); results.push(row); });
    try {
      c.start(selfhold(), 0);
      const w = workers[0]!, good = w.frame();
      expect(updates.at(-1)?.runtime).toBeNull();
      w.emit({ ...good, context: { ...good.context, document: 99 } });
      w.emit({ ...good, sequence: 2 });
      w.emit({ ...good, sequence: 0 });
      w.emit({ ...good, publication: 2, runtime: null });
      w.emit({ ...good, publication: 3, runtime: { ...good.runtime!, lastCommittedTimeMs: null } });
      expect(results).toEqual([]);
      time(510);
      w.emit({ ...good, publication: 4 });
      w.emit({ ...good, publication: 4 }); w.emit({ ...good, publication: 5 });
      w.onerror?.({} as ErrorEvent);
      expect(updates.at(-1)?.mode).toBe('Faulted');
      expect(results).toEqual([{
        v: 1, event: 'run_result', release, stage: 'first-frame', outcome: 'started', reason: 'none', duration: '500-999',
      }]);
    } finally { c.stop(); }
  });

  it('claims and times the result before publish, then delivers it after a synchronous Stop callback', () => {
    vi.stubEnv(stamp, release);
    const w = new FakeWorker(), order: string[] = [], results: RunResultV1[] = [];
    let time = 0;
    const c: ReturnType<typeof runtimeController> = runtimeController(state => {
      if (state.runtime?.status === 'active') { order.push('frame'); time = 9999; c.stop(true); }
      if (state.mode === 'Editing') order.push('stop');
    }, () => w, { now: () => time, record: row => { order.push('observation'); results.push(row); } });
    try {
      c.start(selfhold(), 0); time = 99; w.emit(w.frame());
      expect(order).toEqual(['frame', 'stop', 'observation']);
      expect(w.terminated).toBe(true);
      expect(results).toHaveLength(1);
      expect(results[0]?.duration).toBe('lt100');
    } finally { c.stop(true); }
  });

  it('counts exact initial typed readiness rejection once, without timing it', () => {
    const { c, workers, now, results, updates } = fixture();
    try {
      c.start(selfhold(), 0); const w = workers[0]!;
      const rejected = w.frame({ mode: 'Faulted', runtime: null, error: 'SOURCE_COUNT', startupRejection: 'readiness' });
      w.emit(rejected);
      w.emit(w.frame({ publication: 2, mode: 'Faulted', runtime: null, error: rejected.error }));
      expect(updates.at(-1)).toEqual({ mode: 'Faulted', runtime: null, error: rejected.error });
      expect(now).toHaveBeenCalledTimes(1); // Factory anchor only; not a timed rejection.
      expect(results).toEqual([{
        v: 1, event: 'run_result', release, stage: 'readiness', outcome: 'rejected', reason: 'not-ready', duration: 'unknown',
      }]);
    } finally { c.stop(); }
  });

  it('keeps rejection matching strict and does not infer a reason from display text', () => {
    const { c, workers, results } = fixture();
    try {
      c.start(selfhold(), 0);
      workers[0]!.emit(workers[0]!.frame({ publication: 2, mode: 'Faulted', runtime: null, error: 'SOURCE_COUNT', startupRejection: 'readiness' }));
      c.start(selfhold(), 0);
      const w = workers[1]!;
      w.emit({ ...w.frame({ mode: 'Faulted', runtime: null, error: 'SOURCE_COUNT' }), startupRejection: 'future' } as unknown as Publication);
      expect(results).toHaveLength(2);
      for (const result of results) expect(result).toMatchObject({ stage: 'startup', outcome: 'failed', reason: 'unclassified' });
    } finally { c.stop(); }
  });

  it('distinguishes actual pre-commit faults from prior-commit faults with no observed healthy frame', () => {
    const { c, workers, time, results } = fixture();
    try {
      c.start(feedback(), 0);
      const initial = workers[0]!.frame({ mode: 'Faulted' });
      expect(initial.runtime).toMatchObject({ status: 'faulted', lastCommittedTimeMs: null });
      time(110);
      workers[0]!.emit(initial);
      c.start(selfhold(), 0);
      const late = workers[1]!.frame();
      expect(late.runtime?.lastCommittedTimeMs).toBe(0);
      // Do not deliver a successful frame for this attempt; a commit proved by the fault must not backfill success.
      workers[1]!.emit({ ...late, publication: 2, mode: 'Faulted', runtime: { ...late.runtime!, status: 'faulted' } });
      workers[1]!.onerror?.({} as ErrorEvent);
      expect(results).toEqual([{
        v: 1, event: 'run_result', release, stage: 'first-frame', outcome: 'failed', reason: 'initial-fault', duration: '100-499',
      }]);
    } finally { c.stop(); }
  });

  it('drops old terminal observations on Stop/Reset and replacing the worker context', () => {
    const { c, workers, results } = fixture();
    try {
      c.start(selfhold(), 0); const stopped = workers[0]!;
      c.stop(true); stopped.emit(stopped.frame()); stopped.onerror?.({} as ErrorEvent);
      c.start(selfhold(), 0); const replaced = workers[1]!;
      c.start(selfhold(), 1); replaced.emit(replaced.frame()); replaced.onerror?.({} as ErrorEvent);
      expect(results).toEqual([]);
      workers[2]!.emit(workers[2]!.frame());
      expect(results).toHaveLength(1);
    } finally { c.stop(); }
  });

  it.each(['transport', 'worker-error', 'watchdog', 'unclassified'] as const)('records explicit pre-frame %s without changing ordinary fault state', reason => {
    vi.useFakeTimers();
    const w = new FakeWorker();
    if (reason === 'transport') w.postMessage = () => { throw new Error('test transport error'); };
    const { c, updates, results } = fixture(() => { if (reason === 'unclassified') throw new Error('test factory error'); return w; });
    try {
      c.start(selfhold(), 0);
      if (reason === 'worker-error') w.onerror?.({} as ErrorEvent);
      if (reason === 'watchdog') vi.advanceTimersByTime(3001);
      expect(updates.at(-1)?.mode).toBe('Faulted');
      expect(updates.at(-1)?.error).toBeTruthy();
      expect(results).toEqual([{
        v: 1, event: 'run_result', release, stage: 'startup', outcome: 'failed', reason, duration: 'lt100',
      }]);
    } finally { c.stop(); }
  });

  it('leaves normal frames usable with absent or invalid release and when the injected clock or sink throws', () => {
    for (const value of [undefined, '', 'A'.repeat(40), `${release}\n`]) {
      vi.stubEnv(stamp, value);
      const w = new FakeWorker(), frames: RuntimeState[] = [], now = vi.fn(() => 0), record = vi.fn<RunObserver['record']>();
      const c = runtimeController(state => frames.push(state), () => w, { now, record });
      try {
        c.start(selfhold(), 0); w.emit(w.frame());
        expect(frames.at(-1)?.runtime?.lastCommittedTimeMs).toBe(0);
        expect(now).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
      } finally { c.stop(); }
    }
    vi.stubEnv(stamp, release);
    const w = new FakeWorker(), updates: RuntimeState[] = [];
    const now = vi.fn(() => { throw new Error('test clock error'); });
    const record = vi.fn((_result: RunResultV1) => { throw new Error('test sink error'); });
    const c = runtimeController(state => updates.push(state), () => w, { now, record });
    try {
      c.start(selfhold(), 0); const accepted = w.frame();
      expect(() => w.emit(accepted)).not.toThrow();
      expect(updates.at(-1)?.runtime).toEqual(accepted.runtime);
      expect(record).toHaveBeenCalledExactlyOnceWith({
        v: 1, event: 'run_result', release, stage: 'first-frame', outcome: 'started', reason: 'none', duration: 'unknown',
      });
      expect(() => c.stop()).not.toThrow(); expect(w.terminated).toBe(true);
    } finally { c.stop(); }
  });
});
