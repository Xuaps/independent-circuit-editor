import { expect, it } from 'vitest';
import { getDefinition } from '../../src/core/catalog';
import { validateProject } from '../../src/core/domain/project';
import type { ProfileVersion, Result } from '../../src/core/domain/types';
import { createEngine, RUNTIME_LIMITS, type Observation, type RuntimeView } from '../../src/core/engine';
import { createScenarioRun, runScenario, type RunReport } from '../../src/core/scenario';
import { createSession } from '../../src/core/session';
import { observe } from '../../src/core/verification';
import { spstWitness } from '../fixtures/catalog-selector-lessons';
import {
  lampReturn, timedNo, tonArmed, tonBlank, tonChannels, tonCoil, tonDone, tonIds, tonInput, tonLesson, tonOff,
  tonProfile, tonScenario, type TonState,
} from '../fixtures/catalog-ton-lesson';

function accepted<T>(result: Result<T>, reason = 'Expected a successful public operation'): T {
  expect(result.ok, `${reason}: ${JSON.stringify(result.diagnostics)}`).toBe(true);
  if (!result.ok) throw new Error(reason);
  return result.value;
}
function lesson(variant?: Parameters<typeof tonLesson>[2]) {
  accepted(validateProject(tonBlank), 'The existing loader must accept a separate core.dc:4 blank project');
  // The protected base's compile-time union stops at 3; the test intentionally exercises v4 at runtime.
  const profile = tonProfile.modelSet.version as ProfileVersion;
  const coil = getDefinition(tonCoil, 1, profile), contact = getDefinition(timedNo, 1, profile);
  expect(coil, 'v4 exposes the fixed on-delay coil').toBeDefined();
  expect(contact, 'v4 exposes the timed NO contact').toBeDefined();
  return tonLesson(coil!.ports, contact!.ports, variant);
}
function values(observations: readonly Observation[]) {
  return tonChannels().map(({ target, observable }) => {
    const matches = observations.filter(row => row.target.kind === target.kind && row.target.id === target.id && row.observable === observable);
    expect(matches, `${target.kind} ${target.id}/${observable}`).toHaveLength(1);
    return matches[0]!.value;
  });
}
const known = (state: TonState) => state.map(value => ({ quality: 'known', value }));
const live = (view: RuntimeView, state: TonState) => expect(values(view.live)).toEqual(known(state));
function sample(report: RunReport, atMs: number, state: TonState) {
  expect(tonChannels().map(channel => observe(report, { atMs, ...channel })), `observation at ${atMs} ms`).toEqual(known(state));
}
function frames(report: RunReport, expected: [number, TonState][]) {
  expect(report.trace.entries.map(frame => [frame.atMs, values(frame.observations)])).toEqual(expected.map(([ms, state]) => [ms, known(state)]));
}
function completed(report: RunReport, untilMs: number) {
  expect(report).toMatchObject({ validationOutcome: 'accepted', runOutcome: 'completed', finalTimeMs: untilMs,
    trace: { complete: true }, diagnostics: [] });
}
function input(view: RuntimeView, atMs: number, sequence: number, on: boolean, instanceId?: string) {
  return { runId: view.runId, revision: view.revision, ...tonInput(atMs, sequence, on, instanceId) };
}

it('createEngine.drive budgets the automatic due settle; reached cannot skip it', () => {
  const engine = accepted(createEngine(lesson(), 'ton_engine'));
  expect(engine.view()).toMatchObject({ timeMs: 0, lastCommittedTimeMs: null, pending: [], history: [] });
  expect(values(engine.view().live)).toEqual(tonChannels().map(() => ({ quality: 'unknown', code: 'NOT_INITIALIZED' })));
  expect(accepted(engine.drive(0, 1))).toMatchObject({ reached: true, processed: 1 });
  live(engine.view(), tonOff);
  accepted(engine.request(input(engine.view(), 100, 1, true)));
  const first = accepted(engine.drive(1100, 1));
  expect(first).toEqual({ reached: false, processed: 1 });
  expect(engine.view()).toMatchObject({ timeMs: 100, lastCommittedTimeMs: 100, pending: [] });
  live(engine.view(), tonArmed);
  expect(accepted(engine.drive(1099, 1)).reached).toBe(true);
  live(engine.view(), tonArmed);
  expect(accepted(engine.drive(1100, 1))).toEqual({ reached: true, processed: 1 });
  expect(engine.view()).toMatchObject({ timeMs: 1100, lastCommittedTimeMs: 1100, pending: [] });
  live(engine.view(), tonDone);
  expect(accepted(engine.drive(1400, 1))).toEqual({ reached: true, processed: 0 });
  expect(engine.view().history.map(f => f.atMs)).toEqual([0, 100, 1100]);
});

it('createScenarioRun sparse and work-budget chunked traces agree through the zero-input tail', () => {
  const project = lesson(), scenario = tonScenario(project, 1300, [tonInput(100, 1, true)]);
  const sparse = accepted(runScenario(project, scenario, 'ton_sparse'));
  completed(sparse, 1300);
  sample(sparse, 1099, tonArmed);
  sample(sparse, 1100, tonDone);
  frames(sparse, [[0, tonOff], [100, tonArmed], [1100, tonDone]]);
  for (const units of [1, 2, 64]) {
    const driver = accepted(createScenarioRun(project, scenario, `ton_chunk_${units}`));
    if (units === 1) {
      expect(accepted(driver.drive(1))).toEqual({ done: false, processed: 1 });
      expect(accepted(driver.drive(1))).toEqual({ done: false, processed: 1 });
      expect(driver.report()).toMatchObject({ runOutcome: 'running', lastCommittedTimeMs: 100, trace: { complete: false } });
      frames(driver.report(), [[0, tonOff], [100, tonArmed]]);
    }
    let dueCommitted = false;
    for (let i = 0; i < 8 && !driver.done(); i++) {
      const progress = accepted(driver.drive(units));
      expect(progress.processed).toBeLessThanOrEqual(units);
      expect(progress.done).toBe(driver.done());
      if (!dueCommitted && driver.report().lastCommittedTimeMs === 1100) {
        expect(progress.processed, 'committing the expiry in the input-free tail consumes work').toBeGreaterThan(0);
        dueCommitted = true;
      }
    }
    expect(dueCommitted).toBe(true);
    expect(driver.done(), `bounded driver with work budget ${units}`).toBe(true);
    expect(driver.report()).toEqual(sparse);
  }
});

it('createScenarioRun charges one unit for expiry before a later OFF and applies that OFF once', () => {
  const project = lesson(), scenario = tonScenario(project, 1300, [tonInput(100, 1, true), tonInput(1200, 2, false)]);
  const sparse = accepted(runScenario(project, scenario, 'ton_sparse_later_off'));
  completed(sparse, 1300);
  const throughExpiry: [number, TonState][] = [[0, tonOff], [100, tonArmed], [1100, tonDone]];
  frames(sparse, [...throughExpiry, [1200, tonOff]]);

  const driver = accepted(createScenarioRun(project, scenario, 'ton_chunk_later_off', { maxEvents: 3 }));
  expect(accepted(driver.drive(1))).toEqual({ done: false, processed: 1 });
  expect(accepted(driver.drive(1))).toEqual({ done: false, processed: 1 });
  frames(driver.report(), [[0, tonOff], [100, tonArmed]]);
  expect(accepted(driver.drive(1))).toEqual({ done: false, processed: 1 });
  expect(driver.done()).toBe(false);
  expect(driver.report()).toMatchObject({ runOutcome: 'running', lastCommittedTimeMs: 1100, trace: { complete: false } });
  frames(driver.report(), throughExpiry);

  expect(accepted(driver.drive(1)).processed).toBe(1);
  expect(driver.report().lastCommittedTimeMs).toBe(1200);
  // From here only a work-free clock advance can remain; the exact event cap leaves no room to replay OFF.
  expect(accepted(driver.drive(1))).toEqual({ done: true, processed: 0 });
  expect(driver.done()).toBe(true);
  expect(driver.report()).toEqual(sparse);
});

it.each([1099, 1100])('power loss at %i cancels the old expiry; re-enable requires a full interval', loss => {
  const project = lesson();
  const report = accepted(runScenario(project, tonScenario(project, 2350, [tonInput(100, 1, true), tonInput(loss, 2, false),
    tonInput(1200, 3, true), tonInput(2300, 4, false)]), 'ton_loss'));
  completed(report, 2350);
  frames(report, [[0, tonOff], [100, tonArmed], [loss, tonOff], [1200, tonArmed], [2200, tonDone], [2300, tonOff]]);
  sample(report, 1100, tonOff);
  sample(report, 2199, tonArmed);
  sample(report, 2200, tonDone);
  sample(report, 2300, tonOff);
});

it('idempotent ON before and at expiry keeps the original effective deadline', () => {
  const project = lesson();
  const report = accepted(runScenario(project, tonScenario(project, 3200, [tonInput(100, 1, true), tonInput(1099, 2, true),
    tonInput(1100, 3, true)]), 'ton_idempotent_on'));
  completed(report, 3200);
  frames(report, [[0, tonOff], [100, tonArmed], [1099, tonArmed], [1100, tonDone]]);
});

it('distinct accepted OFF then ON transactions at the old due time rearm from that time', () => {
  const project = lesson();
  const report = accepted(runScenario(project, tonScenario(project, 2150, [tonInput(100, 1, true), tonInput(1100, 2, false),
    tonInput(1100, 3, true)]), 'ton_same_time_rearm'));
  completed(report, 2150);
  frames(report, [[0, tonOff], [100, tonArmed], [1100, tonArmed], [2100, tonDone]]);
  sample(report, 2099, tonArmed);
  sample(report, 2100, tonDone);
});

it('a queued later loss beats expiry even after an earlier same-time transaction used the work budget', () => {
  const engine = accepted(createEngine(lesson(), 'ton_queued_tie'));
  accepted(engine.drive(0));
  accepted(engine.request(input(engine.view(), 100, 1, true)));
  accepted(engine.drive(100));
  accepted(engine.request(input(engine.view(), 1100, 2, true)));
  accepted(engine.request(input(engine.view(), 1100, 3, false)));
  expect(accepted(engine.drive(1100, 1))).toEqual({ reached: false, processed: 1 });
  live(engine.view(), tonArmed);
  expect(engine.view().pending).toEqual([tonInput(1100, 3, false)]);
  expect(accepted(engine.drive(1100, 1))).toEqual({ reached: true, processed: 1 });
  live(engine.view(), tonOff);
  expect(engine.view().history.map(frame => [frame.atMs, values(frame.observations)])).toEqual([
    [0, known(tonOff)], [100, known(tonArmed)], [1100, known(tonOff)],
  ]);
});

it('createScenarioRun streams >1024 same-time inputs; later loss prevents early expiry and SOURCE_SHORT', () => {
  // Closing this contact shorts the source. An early expiry faults even when intermediate frames are hidden.
  const project = lesson('dueShort'), holds = RUNTIME_LIMITS.pending + 1;
  const inputs = [tonInput(100, 1, true), ...Array.from({ length: holds }, (_, index) => tonInput(1100, index + 2, true)),
    tonInput(1100, holds + 2, false)];
  const scenario = tonScenario(project, 2300, inputs);
  scenario.limits.maxEvents = inputs.length + 1;
  // Even a one-slot external queue must suffice for the streaming scenario; no bulk enqueue at 1100.
  const driver = accepted(createScenarioRun(project, scenario, 'ton_streamed', { pending: 1 }));
  let work = 0;
  for (let calls = 0; calls < inputs.length + 6 && !driver.done(); calls++) {
    const progress = accepted(driver.drive(1));
    expect(progress.processed).toBeLessThanOrEqual(1);
    work += progress.processed;
    const report = driver.report();
    expect(report.diagnostics, 'premature expiry would short the source').toEqual([]);
    expect(['running', 'completed']).toContain(report.runOutcome);
    if (work < inputs.length + 1) {
      expect(progress.done).toBe(false);
      expect(report.trace.complete).toBe(false);
      expect(report.trace.entries.every(frame => frame.atMs < 1100)).toBe(true);
    }
    // Even after the timestamp becomes observable, only the final OFF frame may appear at 1100.
    for (const frame of report.trace.entries.filter(frame => frame.atMs === 1100)) expect(values(frame.observations)).toEqual(known(tonOff));
  }
  expect(work).toBeGreaterThanOrEqual(inputs.length + 1);
  expect(work).toBeLessThanOrEqual(inputs.length + 3);
  expect(driver.done()).toBe(true);
  const report = driver.report();
  completed(report, 2300);
  frames(report, [[0, tonOff], [100, tonArmed], [1100, tonOff]]);
  expect(accepted(runScenario(project, scenario, 'ton_streamed_wide'))).toEqual(report);
});

it('first solve powers a timer at zero without input and missing lamp return cannot light it', () => {
  const powered = lesson('poweredAtStart');
  const run = accepted(runScenario(powered, tonScenario(powered, 1200, []), 'ton_initial_power'));
  completed(run, 1200);
  frames(run, [[0, tonArmed], [1000, tonDone]]);
  sample(run, 999, tonArmed);
  sample(run, 1000, tonDone);
  const project = { ...powered, sheets: powered.sheets.map(sheet => ({ ...sheet, wires: sheet.wires.filter(w => w.id !== lampReturn) })) };
  const missing = accepted(runScenario(project, tonScenario(project, 1200, []), 'ton_missing_return'));
  completed(missing, 1200);
  frames(missing, [[0, tonArmed], [1000, [true, true, true, false]]]);
});

it('a no-timer v4 run introduces no idle frames and agrees with the unchanged v2 switch witness', () => {
  const { design, scenario } = spstWitness();
  const v2 = accepted(runScenario(design, { ...scenario, untilMs: 2000 }, 'ton_no_timer_v2'));
  const project = { ...design, ...tonProfile };
  const v4 = accepted(runScenario(project, { ...scenario, formatVersion: tonProfile.formatVersion, untilMs: 2000,
    target: { ...scenario.target, modelSet: tonProfile.modelSet } }, 'ton_no_timer_v4'));
  completed(v2, 2000); completed(v4, 2000);
  expect(v2.trace.entries.map(f => f.atMs)).toEqual([0, 10, 20, 30, 40]);
  expect(v4.trace).toEqual(v2.trace);
});

it('expiry exactly at the clock ceiling works; arming beyond it fails without committing', () => {
  const project = lesson(), max = RUNTIME_LIMITS.time;
  const legal = accepted(runScenario(project, tonScenario(project, max, [tonInput(max - 1000, 1, true)]), 'ton_horizon_ok'));
  completed(legal, max);
  frames(legal, [[0, tonOff], [max - 1000, tonArmed], [max, tonDone]]);

  const armTime = max - 999;
  const diagnostics = [expect.objectContaining({ code: 'TIME_RANGE', atMs: armTime })];
  const engine = accepted(createEngine(project, 'ton_horizon_engine'));
  expect(accepted(engine.drive(0, 1))).toEqual({ reached: true, processed: 1 });
  const before = engine.view();
  expect(before.lastCommittedTimeMs).toBe(0);
  live(before, tonOff);
  accepted(engine.request(input(before, armTime, 1, true)));
  expect(accepted(engine.drive(max, 1))).toEqual({ reached: false, processed: 1 });
  const limited = engine.view();
  expect(limited).toMatchObject({ status: 'resourceLimited', timeMs: armTime, lastCommittedTimeMs: 0, complete: false,
    diagnostics, traceBytes: before.traceBytes, pending: [], electrical: null });
  expect(limited.history).toEqual(before.history);
  expect(values(limited.live)).toEqual(tonChannels().map(() => ({ quality: 'unknown', code: 'TIME_RANGE' })));

  const driver = accepted(createScenarioRun(project, tonScenario(project, max, [tonInput(armTime, 1, true)]), 'ton_horizon_late'));
  expect(accepted(driver.drive(1))).toEqual({ done: false, processed: 1 });
  expect(accepted(driver.drive(1))).toEqual({ done: true, processed: 1 });
  expect(driver.report()).toMatchObject({ validationOutcome: 'accepted', runOutcome: 'resourceLimited', finalTimeMs: armTime,
    lastCommittedTimeMs: 0, trace: { complete: false }, diagnostics });
  frames(driver.report(), [[0, tonOff]]);
});

it('createEngine does not commit a due settle when arming exhausted maxEvents', () => {
  const engine = accepted(createEngine(lesson(), 'ton_due_event_limited', { maxEvents: 1 }));
  accepted(engine.drive(0));
  accepted(engine.request(input(engine.view(), 100, 1, true)));
  expect(accepted(engine.drive(1099, 1))).toEqual({ reached: true, processed: 1 });
  const armed = engine.view();
  expect(armed).toMatchObject({ processedEvents: 1, lastCommittedTimeMs: 100, status: 'active' });
  live(armed, tonArmed);
  expect(accepted(engine.drive(1100, 1)).reached).toBe(false);
  const limited = engine.view();
  expect(limited).toMatchObject({ timeMs: 1100, lastCommittedTimeMs: 100, complete: false, status: 'resourceLimited',
    history: armed.history, diagnostics: [expect.objectContaining({ code: 'EVENT_LIMIT', atMs: 1100 })] });
  expect(values(limited.live)).toEqual(tonChannels().map(() => ({ quality: 'unknown', code: 'EVENT_LIMIT' })));
});

it('createEngine counts a valid expiry as work and an event even after an input committed at that time', () => {
  const engine = accepted(createEngine(lesson(), 'ton_due_and_input', { maxEvents: 3 }));
  accepted(engine.drive(0));
  accepted(engine.request(input(engine.view(), 100, 1, true)));
  accepted(engine.drive(100));
  accepted(engine.request(input(engine.view(), 1100, 2, true)));
  expect(accepted(engine.drive(1100, 1))).toEqual({ reached: false, processed: 1 });
  expect(engine.view()).toMatchObject({ processedEvents: 2, lastCommittedTimeMs: 1100, pending: [] });
  live(engine.view(), tonArmed);
  expect(accepted(engine.drive(1100, 1))).toEqual({ reached: true, processed: 1 });
  expect(engine.view()).toMatchObject({ processedEvents: 3, lastCommittedTimeMs: 1100, pending: [] });
  live(engine.view(), tonDone);
});

it('never publishes a partial due settle at a trace limit', () => {
  const engine = accepted(createEngine(lesson(), 'ton_due_trace_limited', { maxTraceEntries: 2 }));
  accepted(engine.drive(0));
  accepted(engine.request(input(engine.view(), 100, 1, true)));
  accepted(engine.drive(100));
  const before = engine.view();
  expect(accepted(engine.drive(1100)).reached).toBe(false);
  expect(engine.view()).toMatchObject({ timeMs: 1100, lastCommittedTimeMs: 100, complete: false, status: 'resourceLimited',
    history: before.history, diagnostics: [expect.objectContaining({ code: 'TRACE_LIMIT', atMs: 1100 })] });
  expect(values(engine.view().live)).toEqual(tonChannels().map(() => ({ quality: 'unknown', code: 'TRACE_LIMIT' })));
});

it('createSession Pause freezes the clock; Step includes expiry, then queued OFF stays distinct from the acknowledged snapshot', () => {
  const project = lesson(), session = accepted(createSession(project));
  accepted(session.run('ton_online'));
  accepted(session.drive(100));
  accepted(session.input(input(session.view().runtime!, 100, 1, true)));
  accepted(session.drive(1099));
  const paused = accepted(session.pause());
  expect(paused.runtime).toMatchObject({ timeMs: 1099, lastCommittedTimeMs: 100, pending: [] });
  live(paused.runtime!, tonArmed);
  expect(session.drive(5000)).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code: 'MODE' })] });
  expect(session.view()).toEqual(paused);
  expect(accepted(session.step()).reached).toBe(true);
  const acknowledged = session.view().runtime!;
  expect(acknowledged.timeMs).toBe(1100);
  live(acknowledged, tonDone);
  accepted(session.input(input(acknowledged, 1100, 2, false)));
  const queued = session.view().runtime!;
  expect(queued.pending).toEqual([tonInput(1100, 2, false)]);
  expect(queued.history).toEqual(acknowledged.history);
  live(queued, tonDone);
  accepted(session.step());
  expect(session.view().runtime!.pending).toEqual([]);
  live(session.view().runtime!, tonOff);
  live(acknowledged, tonDone); // The already delivered snapshot cannot be retroactively changed by late online input.
  expect(session.design()).toEqual(project);
});

it.each(['stop', 'reset', 'fault'] as const)('%s followed by restart cannot carry a timer deadline across generations', lifecycle => {
  const project = lesson(lifecycle === 'fault' ? 'dueShort' : 'switched');
  const session = accepted(createSession(project));
  accepted(session.run('ton_restart'));
  accepted(session.drive(100));
  const old = input(session.view().runtime!, 100, 1, true);
  accepted(session.input(old));
  live(session.view().runtime!, tonArmed);
  if (lifecycle === 'fault') {
    accepted(session.drive(1100));
    const faulted = session.view();
    expect(faulted).toMatchObject({ mode: 'Faulted', runtime: { timeMs: 1100, lastCommittedTimeMs: 100, status: 'faulted', pending: [],
      diagnostics: [expect.objectContaining({ code: 'SOURCE_SHORT', atMs: 1100 })] } });
    expect(faulted.runtime!.history.map(f => f.atMs)).toEqual([0, 100]);
    for (const value of values(faulted.runtime!.live)) expect(value.quality).toBe('faulted');
    accepted(session.stop());
  } else {
    const before = session.view().runtime!;
    const ended = accepted(session[lifecycle]());
    if (lifecycle === 'reset') expect(ended.runtime).toBeNull();
    else {
      expect(ended.runtime).toMatchObject({ status: 'stopped', pending: [], history: before.history });
      expect(values(ended.runtime!.live)).toEqual(tonChannels().map(() => ({ quality: 'unknown', code: 'STOPPED' })));
    }
  }
  const restarted = accepted(session.run('ton_restart')).runtime!;
  expect(restarted.runId).not.toBe(old.runId);
  expect(session.input({ ...old, atMs: 0 })).toMatchObject({ ok: false, diagnostics: [expect.objectContaining({ code: 'STALE_RUN' })] });
  live(restarted, tonOff);
  expect(accepted(session.drive(1200)).reached).toBe(true);
  live(session.view().runtime!, tonOff);
  expect(session.view().runtime!.history.map(f => f.atMs)).toEqual([0]);
  expect(session.design()).toEqual(project);
});
