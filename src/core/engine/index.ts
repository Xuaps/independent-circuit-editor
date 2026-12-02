import { deviceObservablesFor } from '../../contracts/metadata';
import { timerCoilId } from '../catalog';
import { compileProject } from '../compiler';
import { validateProject } from '../domain/project';
import { diagnostic, snapshot, type Diagnostic, type Instance, type ObservableValue, type ProbeTarget, type Result, type Scenario } from '../domain/types';
import { evaluateElectrical, type ElectricalResult } from '../electrical';
import { isolateData } from '../persistence/json';
import { getModel, known, type ActionName } from './models';
export { models, getModel } from './models';
export const RUNTIME_LIMITS = Object.freeze({ time: 86400000, delta: 128, events: 100000, trace: 100000, interactiveTrace: 10000, traceBytes: 32 * 1024 * 1024, pending: 1024, observations: 10000 });
export type RuntimeLimits = Readonly<{ maxDeltaCycles: number; maxEvents: number; maxTraceEntries: number; traceBytes: number; pending: number }>;
export type Action = Readonly<{ instanceId: string; action: ActionName; payload: Readonly<Record<string, never>> }>;
export type Transaction = Scenario['inputs'][number];
export type Observation = Readonly<{ target: ProbeTarget; observable: string; value: ObservableValue }>;
export type Frame = Readonly<{ atMs: number; observations: readonly Observation[] }>;
export type Status = 'active' | 'faulted' | 'resourceLimited' | 'interrupted' | 'stopped';
export type RuntimeView = Readonly<{ runId: string; revision: number; status: Status; timeMs: number; lastCommittedTimeMs: number | null; publication: number; processedEvents: number; pending: readonly Transaction[]; live: readonly Observation[]; electrical: Extract<ElectricalResult, { ok: true }> | null; history: readonly Frame[]; traceBytes: number; complete: boolean; diagnostics: readonly Diagnostic[] }>;
const TON_DELAY_MS = 1000;
export const validTime = (t: number) => Number.isSafeInteger(t) && t >= 0 && t <= RUNTIME_LIMITS.time;
export function runtimeLimits(lower: Partial<RuntimeLimits> = {}): RuntimeLimits | undefined {
  const values = { maxDeltaCycles: 128, maxEvents: 100000, maxTraceEntries: 10000, traceBytes: RUNTIME_LIMITS.traceBytes, pending: 1024, ...lower };
  const caps: RuntimeLimits = { maxDeltaCycles: 128, maxEvents: 100000, maxTraceEntries: 100000, traceBytes: RUNTIME_LIMITS.traceBytes, pending: 1024 };
  for (const k of Object.keys(caps) as (keyof RuntimeLimits)[]) if (!Number.isSafeInteger(values[k]) || values[k] < 1 || values[k] > caps[k]) return undefined;
  return values;
}
function wireDiagnostics(ds: readonly Diagnostic[], atMs: number): readonly Diagnostic[] {
  return ds.map(d => ({ ...d, atMs, objectIds: d.objectIds.slice(0, 100), message: d.objectIds.length > 100 ? `${d.code}: showing 100 of ${d.objectIds.length} implicated objects (not a minimal witness)` : d.message }));
}
/** Creation validates/compiles but deliberately does not evaluate the released state.
 * First transaction at zero may open a rest-state short. Hosts must initialize before advancing. */
function createRuntime(input: unknown, runId: string, lower: Partial<RuntimeLimits> = {}) {
  const checked = validateProject(input); if (!checked.ok) return checked;
  const limits = runtimeLimits(lower);
  if (!limits || typeof runId !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(runId)) return { ok: false as const, category: 'invalid-document' as const, diagnostics: [diagnostic('INVALID_RUNTIME_OPTIONS')] };
  const compiled = compileProject(checked.value); if (!compiled.ok) return compiled;
  const p = checked.value, c = compiled.value;
  const instances = p.sheets.flatMap(s => s.instances).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const byInstance = new Map(instances.map(i => [i.id, i]));
  const modelFor = (i: Instance) => getModel(i.definition.id, i.definition.version, p.modelSet.version)!;
  const stateId = (i: Instance) => modelFor(i).definition.behavior.stateOwner === 'instance' ? i.id : i.deviceId!;
  const owners = instances.filter(i => modelFor(i).definition.role === 'controller');
  const ownerByDevice = new Map(owners.map(i => [i.deviceId!, i]));
  const buttons = owners.filter(i => modelFor(i).definition.deviceKind === 'pushButton');
  const timers = owners.filter(i => i.definition.id === timerCoilId);
  let states = new Map(owners.map(i => [stateId(i), modelFor(i).initialize()]));
  // Only effective deadlines exist. Off → On replaces the entry even at the same timestamp.
  let deadlines = new Map<string, number>();
  let status: Status = 'active', time = 0, committed: number | null = null, publication = 0, events = 0, sequence = 0;
  let pending: Transaction[] = [], frames: Frame[] = [], retainedBytes = 0, live: readonly Observation[] = [], diagnostics: readonly Diagnostic[] = [];
  let electrical: Extract<ElectricalResult, { ok: true }> | null = null;
  const unavailable = (quality: 'unknown' | 'unsupported' | 'faulted', code: string): Observation[] => channels().map(o => ({ ...o, value: { quality, code } }));
  function channels(state = states, solved?: Extract<ElectricalResult, { ok: true }>): Observation[] {
    const result: Observation[] = [], loads = new Map(solved?.loads.map(l => [l.instanceId, l.powered]) ?? []);
    for (const d of [...p.devices].sort((a,b) => a.id < b.id ? -1 : 1)) {
      const owner = ownerByDevice.get(d.id);
      const observable = Object.keys(deviceObservablesFor(p.modelSet.version, d.kind) ?? {})[0];
      if (!observable) continue;
      result.push({ target: { kind: 'device', id: d.id }, observable, value: owner ? known(state.get(d.id)!) : { quality: 'unknown', code: 'UNPLACED_DEVICE' } });
    }
    for (const i of instances) {
      const model = modelFor(i);
      for (const [observable, value] of Object.entries(model.instanceValues(state.get(stateId(i))!, loads.get(i.id) ?? false))) result.push({ target: { kind: 'instance', id: i.id }, observable, value: known(value) });
    }
    return result;
  }
  live = unavailable('unknown', 'NOT_INITIALIZED');
  function view(): RuntimeView { return snapshot({ runId, revision: p.revision, status, timeMs: time, lastCommittedTimeMs: committed, publication, processedEvents: events, pending, live, electrical, history: frames, traceBytes: retainedBytes, complete: (status === 'active' && committed !== null) || status === 'faulted', diagnostics }); }
  function terminal(next: Status, code: string, atMs: number, ds: readonly Diagnostic[] = [diagnostic(code)], quality: 'unknown' | 'unsupported' | 'faulted' = 'unknown') {
    status = next; time = atMs; pending = []; deadlines.clear(); electrical = null; diagnostics = wireDiagnostics(ds, atMs); live = unavailable(quality, code); publication++;
  }
  function validateActions(input: unknown, trustedRelease = false): Result<readonly Action[]> {
    const isolated = isolateData(input); if (!isolated.ok) return isolated;
    const a = isolated.value;
    const fail = (): Result<readonly Action[]> => ({ ok: false, category: 'invalid-document', diagnostics: [diagnostic('INVALID_ACTION')] });
    if (!Array.isArray(a) || !a.length || a.length > (trustedRelease ? buttons.length : 128)) return fail();
    const ids = new Set<string>();
    for (const row of a) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).sort().join(',') !== 'action,instanceId,payload' || typeof row.instanceId !== 'string' || ids.has(row.instanceId)) return fail();
      const i = byInstance.get(row.instanceId), m = i && modelFor(i);
      if (!m?.action || typeof row.action !== 'string' || !m.definition.actions.includes(row.action) || !row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload) || Object.keys(row.payload).length) return fail();
      ids.add(row.instanceId);
    }
    return { ok: true, value: snapshot(a) as readonly Action[], diagnostics: [] };
  }
  function request(input: unknown, trustedRelease = false): Result<Transaction> {
    const isolated = isolateData(input); if (!isolated.ok) return isolated;
    const data = isolated.value;
    const reject = (code: string): Result<Transaction> => ({ ok: false, category: 'invalid-document', diagnostics: [diagnostic(code)] });
    if (status !== 'active') return reject('RUN_TERMINATED');
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).sort().join(',') !== 'actions,atMs,revision,runId,sequence') return reject('INVALID_REQUEST');
    const r = data as Record<string, unknown>;
    if (r.runId !== runId || r.revision !== p.revision) return reject('STALE_RUN');
    if (typeof r.sequence !== 'number' || !Number.isSafeInteger(r.sequence) || r.sequence <= sequence) return reject('STALE_SEQUENCE');
    if (typeof r.atMs !== 'number' || !validTime(r.atMs) || r.atMs < time || r.atMs < (pending.at(-1)?.atMs ?? time) || (committed === null && r.atMs !== 0)) return reject('TIME_RANGE');
    const actions = validateActions(r.actions, trustedRelease); if (!actions.ok) return actions;
    if (pending.length >= limits!.pending) return { ok: false, category: 'resource-limit', diagnostics: [diagnostic('PENDING_LIMIT')] };
    const transaction = snapshot({ atMs: r.atMs, sequence: r.sequence, actions: actions.value });
    pending.push(transaction); sequence = r.sequence;
    return { ok: true, value: transaction, diagnostics: [] };
  }
  function settle(atMs: number, actions: readonly Transaction['actions'][number][], kind: 'initial' | 'input' | 'due'): boolean {
    if (kind !== 'initial' && events >= limits!.maxEvents) { terminal('resourceLimited', 'EVENT_LIMIT', atMs); return false; }
    if (kind !== 'initial') events++;
    let candidate = new Map(states);
    const candidateDeadlines = timers.length ? new Map(deadlines) : deadlines;
    if (kind === 'due') for (const [id, due] of candidateDeadlines) if (due === atMs) {
      candidate.set(id, true);
      candidateDeadlines.delete(id);
    }
    for (const a of actions) {
      const i = byInstance.get(a.instanceId)!;
      const id = stateId(i);
      candidate.set(id, modelFor(i).action!(candidate.get(id)!, a.action as ActionName));
    }
    const seen = new Set<string>();
    for (let delta = 0; delta < limits!.maxDeltaCycles; delta++) {
      // Complete meaningful P0 state: all owners, hence every closure. No counters in key.
      const key = JSON.stringify([...candidate]);
      if (seen.has(key)) { terminal('faulted', 'NONCONVERGENT', atMs, undefined, 'faulted'); return false; }
      seen.add(key);
      const closures = c.contacts.map(pair => {
        const i = byInstance.get(pair.instanceId)!;
        return { instanceId: i.id, closed: { quality: 'known' as const, value: modelFor(i).closure!(candidate.get(stateId(i))!) } };
      });
      const solved = evaluateElectrical(c, closures);
      if (!solved.ok) {
        const resource = solved.kind === 'resource-limit';
        terminal(resource ? 'resourceLimited' : 'faulted', solved.diagnostics[0]!.code, atMs, solved.diagnostics, resource ? 'unknown' : solved.kind === 'unsupported' ? 'unsupported' : 'faulted'); return false;
      }
      const powers = new Map(solved.loads.map(l => [l.instanceId, l.powered]));
      const next = new Map(candidate);
      for (const i of owners) next.set(stateId(i), modelFor(i).transition(candidate.get(stateId(i))!, powers.get(i.id) ?? false));
      if ([...next].every(([id, v]) => candidate.get(id) === v)) {
        for (const timer of timers) {
          const id = timer.deviceId!;
          if (!powers.get(timer.id) || next.get(id)) candidateDeadlines.delete(id);
          else if (!candidateDeadlines.has(id)) {
            const due = atMs + TON_DELAY_MS;
            if (!validTime(due)) { terminal('resourceLimited', 'TIME_RANGE', atMs); return false; }
            candidateDeadlines.set(id, due);
          }
        }
        const observations = channels(next, solved), frame = { atMs, observations };
        const size = new TextEncoder().encode(JSON.stringify(frame)).byteLength;
        const replace = frames.at(-1)?.atMs === atMs;
        const previousSize = replace ? new TextEncoder().encode(JSON.stringify(frames.at(-1)!)).byteLength : 0;
        if (observations.length > RUNTIME_LIMITS.observations || (!replace && frames.length >= limits!.maxTraceEntries) || retainedBytes - previousSize + size > limits!.traceBytes) { terminal('resourceLimited', 'TRACE_LIMIT', atMs); return false; }
        states = next; deadlines = candidateDeadlines; time = atMs; committed = atMs; live = observations; electrical = solved;
        if (replace) frames[frames.length - 1] = frame; else frames.push(frame);
        retainedBytes += size - previousSize; publication++; return true;
      }
      candidate = next;
      if (seen.has(JSON.stringify([...candidate]))) { terminal('faulted', 'NONCONVERGENT', atMs, undefined, 'faulted'); return false; }
    }
    terminal('resourceLimited', 'SETTLING_LIMIT', atMs); return false;
  }
  function initialize(): boolean {
    if (status !== 'active') return false;
    if (committed !== null) return true;
    // Pending zero-time inputs are evaluated instead of an unsolicited rest-state solve.
    if (pending.length) { const t = pending.shift()!; return settle(t.atMs, t.actions, 'input'); }
    return settle(0, [], 'initial');
  }
  function nextWork(untilMs: number, timestampComplete: boolean) {
    let dueTime = Infinity;
    for (const due of deadlines.values()) if (due < dueTime) dueTime = due;
    const input = pending[0];
    if (input && input.atMs <= untilMs && input.atMs <= dueTime) return { input };
    if (dueTime < untilMs || (timestampComplete && dueTime === untilMs)) return { dueTime };
    return undefined;
  }
  function advance(untilMs: number, units: number, timestampComplete: boolean) {
    let processed = 0;
    if (committed === null && units > 0) { initialize(); processed++; }
    let work = status === 'active' ? nextWork(untilMs, timestampComplete) : undefined;
    while (work && processed < units) {
      if (work.input) {
        pending.shift(); settle(work.input.atMs, work.input.actions, 'input');
      } else settle(work.dueTime, [], 'due');
      processed++;
      work = status === 'active' ? nextWork(untilMs, timestampComplete) : undefined;
    }
    const reached = status === 'active' && committed !== null && !work;
    if (reached) time = untilMs;
    return { reached, processed };
  }
  /** At most units atomic settlements; never jump over a queued input or effective due time. */
  function drive(untilMs: number, units = 1): Result<{ reached: boolean; processed: number }> {
    if (!validTime(untilMs) || untilMs < time || !Number.isSafeInteger(units) || units < 1 || units > 100000) return { ok: false, category: 'invalid-document', diagnostics: [diagnostic('TIME_RANGE')] };
    if (status !== 'active') return { ok: false, category: 'invalid-document', diagnostics: [diagnostic('RUN_TERMINATED')] };
    return { ok: true, value: advance(untilMs, units, true), diagnostics: [] };
  }
  function releaseAll(nextSequence: number): Result<Transaction | null> {
    if (!buttons.length) return { ok: true, value: null, diagnostics: [] };
    return request({ runId, revision: p.revision, sequence: nextSequence, atMs: time, actions: buttons.map(i => ({ instanceId: i.id, action: 'release', payload: {} })) }, true);
  }
  function clear(kind: 'stop' | 'reset' | 'cancel') {
    if (kind === 'cancel' && status !== 'active') return;
    pending = []; states = new Map(); deadlines.clear(); electrical = null;
    if (kind === 'reset') { frames = []; retainedBytes = 0; committed = null; time = 0; diagnostics = []; }
    status = kind === 'cancel' ? 'interrupted' : 'stopped';
    live = unavailable('unknown', kind === 'cancel' ? 'INTERRUPTED' : 'STOPPED'); publication++;
    if (kind === 'cancel') diagnostics = wireDiagnostics([diagnostic('INTERRUPTED')], time);
  }
  const engine = Object.freeze({ view, status: () => status, request: (r: unknown) => request(r), validateActions: (a: unknown) => validateActions(a), initialize, drive, releaseAll, clear, identity: snapshot({ projectId: p.projectId, revision: p.revision, modelSet: p.modelSet }), instance: (id: string): Instance | undefined => byInstance.get(id) });
  return { ok: true as const, value: { engine, advance, active: () => status === 'active',
    hasDueAt: (atMs: number) => nextWork(atMs, true)?.dueTime === atMs }, diagnostics: [] };
}
/** Internal scenario-driver seam: hold the target timestamp open while trusted inputs stream. */
export { createRuntime as createScenarioEngine };
export function createEngine(...args: Parameters<typeof createRuntime>) {
  const result = createRuntime(...args);
  return result.ok ? { ...result, value: result.value.engine } : result;
}
export type Engine = Extract<ReturnType<typeof createEngine>, { ok: true }>['value'];
