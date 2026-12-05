import type { Context, Publication } from './protocol';

export type RunDuration = 'lt100' | '100-499' | '500-999' | '1000-2999' | 'gte3000' | 'unknown';
export type StartupFailure = 'transport' | 'worker-error' | 'watchdog' | 'unclassified';
type RunOutcome =
  | Readonly<{ stage: 'readiness'; outcome: 'rejected'; reason: 'not-ready' }>
  | Readonly<{ stage: 'first-frame'; outcome: 'started'; reason: 'none' }>
  | Readonly<{ stage: 'first-frame'; outcome: 'failed'; reason: 'initial-fault' }>
  | Readonly<{ stage: 'startup'; outcome: 'failed'; reason: StartupFailure }>;
type RunEvent = Readonly<{ v: 1; event: 'run_result'; release: string }>;
export type RunResultV1 = RunEvent & (
  | (Extract<RunOutcome, { stage: 'readiness' }> & Readonly<{ duration: 'unknown' }>)
  | (Exclude<RunOutcome, { stage: 'readiness' }> & Readonly<{ duration: RunDuration }>)
);

/** Explicit synthetic seam: undefined (not void) excludes Promise-returning recorders. */
export type RunObserver = Readonly<{ now: () => number; record: (result: RunResultV1) => undefined }>;

function duration(from: number | undefined, to: number | undefined): RunDuration {
  if (from === undefined || to === undefined) return 'unknown';
  const elapsed = to - from;
  if (!Number.isFinite(elapsed) || elapsed < 0) return 'unknown';
  if (elapsed < 100) return 'lt100';
  if (elapsed < 500) return '100-499';
  if (elapsed < 1000) return '500-999';
  if (elapsed < 3000) return '1000-2999';
  return 'gte3000';
}

export function observeRun(observer: RunObserver | undefined) {
  if (!observer) return undefined;
  const release: unknown = import.meta.env.VITE_EDITOR_SOURCE_REVISION;
  if (typeof release !== 'string' || release.length !== 40 || /[^0-9a-f]/.test(release)) return undefined;
  const event: RunEvent = { v: 1, event: 'run_result', release };
  type Pending = { context: Context; from?: number };
  let pending: Pending | undefined;
  const now = () => {
    try { const t = observer.now(); return Number.isFinite(t) ? t : undefined; }
    catch { return undefined; }
  };
  function finish(context: Context | undefined, outcome: RunOutcome): RunResultV1 | undefined {
    if (!pending || pending.context !== context) return;
    const { from } = pending;
    pending = undefined;
    if (outcome.stage === 'readiness') return Object.freeze({ ...event, ...outcome, duration: 'unknown' });
    return Object.freeze({ ...event, ...outcome, duration: duration(from, now()) });
  }
  return {
    start(context: Context) {
      const attempt: Pending = { context };
      pending = attempt;
      const from = now();
      if (from !== undefined) attempt.from = from;
    },
    cancel() { pending = undefined; },
    failed(context: Context | undefined, reason: StartupFailure) {
      return finish(context, { stage: 'startup', outcome: 'failed', reason });
    },
    acceptedFrame(context: Context, data: Publication) {
      if (pending?.context !== context || data.sequence < 1) return;
      const runtime = data.runtime;
      const committed = runtime?.lastCommittedTimeMs;
      const hasCommit = typeof committed === 'number' && Number.isSafeInteger(committed) && committed >= 0;
      if ((data.mode === 'Running' || data.mode === 'Paused') && runtime?.status === 'active' && hasCommit)
        return finish(context, { stage: 'first-frame', outcome: 'started', reason: 'none' });
      if (data.mode !== 'Faulted') return;
      if (runtime) {
        // A fault after a commit is not a startup sample even if the healthy frame was never observed.
        if (hasCommit) { pending = undefined; return; }
        if (committed === null && (runtime.status === 'faulted' || runtime.status === 'resourceLimited'))
          return finish(context, { stage: 'first-frame', outcome: 'failed', reason: 'initial-fault' });
        return;
      }
      if (runtime !== null) return;
      if (data.sequence === 1 && data.publication === 1 && data.startupRejection === 'readiness')
        return finish(context, { stage: 'readiness', outcome: 'rejected', reason: 'not-ready' });
      return finish(context, { stage: 'startup', outcome: 'failed', reason: 'unclassified' });
    },
    record(result: RunResultV1 | undefined) {
      if (!result) return;
      try { observer.record(result); } catch { /* An observer cannot fail Run. */ }
    },
  };
}
