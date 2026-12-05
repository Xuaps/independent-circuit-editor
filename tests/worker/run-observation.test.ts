import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '../../src/hosts/browser/simulation/protocol';
import { observeRun, type RunDuration, type RunObserver, type RunResultV1, type StartupFailure } from '../../src/hosts/browser/simulation/run-observation';

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const buckets = ['lt100', '100-499', '500-999', '1000-2999', 'gte3000', 'unknown'] as const;
const tests: readonly [number, number, RunDuration][] = [
  [0, 0, 'lt100'], [0, 99.999, 'lt100'], [0, 100, '100-499'], [0, 499.999, '100-499'],
  [0, 500, '500-999'], [0, 999.999, '500-999'], [0, 1000, '1000-2999'], [0, 2999.999, '1000-2999'],
  [0, 3000, 'gte3000'], [10, 9, 'unknown'], [0, NaN, 'unknown'], [Infinity, 0, 'unknown'],
  [-Number.MAX_VALUE, Number.MAX_VALUE, 'unknown'],
];

describe('Run result elapsed-time buckets', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each(tests)('buckets factory anchor %s to terminal receipt %s as %s', (from, to, expected) => {
    vi.stubEnv('VITE_EDITOR_SOURCE_REVISION', A);
    const context: Context = { epoch: 1, document: 1, projectId: 'private-test-project', revision: 1, runId: 'private-test-run' };
    const now = vi.fn(() => from).mockReturnValueOnce(from).mockReturnValueOnce(to);
    const record = vi.fn<RunObserver['record']>();
    const observation = observeRun({ now, record });
    expect(observation).toBeDefined();
    observation!.start(context);
    observation!.record(observation!.failed(context, 'watchdog'));
    expect(now).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledExactlyOnceWith({ v: 1, event: 'run_result', release: A, stage: 'startup', outcome: 'failed', reason: 'watchdog', duration: expected });
  });
});

// Deliberately test-only: strictly validate the closed row and keep counts, not raw events.
const keys = ['v', 'event', 'release', 'stage', 'outcome', 'reason', 'duration'];
const rejectedTuple = 'readiness/rejected/not-ready', startedTuple = 'first-frame/started/none';
const transportTuple = 'startup/failed/transport', unclassifiedTuple = 'startup/failed/unclassified';
const watchdogTuple = 'startup/failed/watchdog';
const tuples = [rejectedTuple, startedTuple, 'first-frame/failed/initial-fault',
  transportTuple, 'startup/failed/worker-error', watchdogTuple, unclassifiedTuple] as const;
type Tuple = (typeof tuples)[number];
const allowed = new Set<string>(tuples);
function isFixtureResult(value: unknown): value is RunResultV1 {
  if (!value || typeof value !== 'object' || Reflect.ownKeys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) return false;
  const row = value as Record<string, unknown>;
  return row.v === 1 && row.event === 'run_result' && (row.release === A || row.release === B) &&
    typeof row.stage === 'string' && typeof row.outcome === 'string' && typeof row.reason === 'string' &&
    ![row.stage, row.outcome, row.reason].some(part => part.includes('/')) &&
    allowed.has(`${row.stage}/${row.outcome}/${row.reason}`) && buckets.some(bucket => row.duration === bucket) &&
    (row.outcome !== 'rejected' || row.duration === 'unknown');
}
function fold() {
  const byRelease = new Map([[A, new Map<string, number>()], [B, new Map<string, number>()]]);
  function count(release: string, tuple: Tuple, duration?: RunDuration) {
    const get = (bucket: RunDuration) => byRelease.get(release)?.get(`${tuple}/${bucket}`) ?? 0;
    return duration === undefined ? buckets.reduce((sum, bucket) => sum + get(bucket), 0) : get(duration);
  }
  return {
    count,
    total(release: string, outcome?: RunResultV1['outcome']) {
      return tuples.reduce((sum, tuple) => sum + (outcome === undefined || tuple.split('/')[1] === outcome ? count(release, tuple) : 0), 0);
    },
    record(value: unknown) {
      if (!isFixtureResult(value)) return false;
      const target = byRelease.get(value.release)!;
      const key = `${value.stage}/${value.outcome}/${value.reason}/${value.duration}`;
      target.set(key, (target.get(key) ?? 0) + 1);
      return true;
    },
  };
}
function started(release: string, duration: RunDuration): RunResultV1 {
  return { v: 1, event: 'run_result', release, stage: 'first-frame', outcome: 'started', reason: 'none', duration };
}

function startupFailure(release: string, reason: StartupFailure, duration: RunDuration): RunResultV1 {
  return { v: 1, event: 'run_result', release, stage: 'startup', outcome: 'failed', reason, duration };
}
function addStartsAndRejections(tally: ReturnType<typeof fold>, release: string, fast: number) {
  for (let i = 0; i < 900; i++) expect(tally.record(started(release, i < fast ? '100-499' : i < 870 ? '1000-2999' : 'unknown'))).toBe(true);
  for (let i = 0; i < 50; i++) expect(tally.record({ v: 1, event: 'run_result', release, stage: 'readiness', outcome: 'rejected', reason: 'not-ready', duration: 'unknown' })).toBe(true);
}
function expectEqualTotals(tally: ReturnType<typeof fold>, release: string) {
  expect([tally.total(release, 'started'), tally.total(release), tally.total(release, 'rejected'), tally.total(release, 'failed')])
    .toEqual([900, 1000, 50, 50]);
}

it('separates slow timed starts and unknown starts despite equal start rates (synthetic only)', () => {
  const tally = fold();
  for (const [release, fast, slow] of [[A, 790, 80], [B, 650, 220]] as const) {
    addStartsAndRejections(tally, release, fast);
    for (let i = 0; i < 50; i++) expect(tally.record(startupFailure(release, 'watchdog', 'gte3000'))).toBe(true);
    expectEqualTotals(tally, release);
    const n = (band: RunDuration) => tally.count(release, startedTuple, band);
    expect(buckets.map(n)).toEqual([0, fast, 0, slow, 0, 30]);
    expect([n('1000-2999') + n('gte3000'), tally.count(release, startedTuple) - n('unknown')]).toEqual([slow, 870]);
    expect(tally.count(release, rejectedTuple, 'unknown')).toBe(50);
    expect(tally.count(release, watchdogTuple, 'gte3000')).toBe(50);
  }
});

it('separates an unclassified shift at a fixed failure total and unchanged failure-duration totals (synthetic only)', () => {
  const tally = fold();
  for (const [release, under100Unclassified, under500Unclassified] of [[A, 1, 0], [B, 4, 2]] as const) {
    addStartsAndRejections(tally, release, 790);
    for (let i = 0; i < 20; i++) expect(tally.record(startupFailure(release, i < under100Unclassified ? 'unclassified' : 'transport', 'lt100'))).toBe(true);
    for (let i = 0; i < 30; i++) expect(tally.record(startupFailure(release, i < under500Unclassified ? 'unclassified' : 'transport', '100-499'))).toBe(true);
    expectEqualTotals(tally, release);
  }
  expect([tally.count(A, unclassifiedTuple), tally.total(A, 'failed')]).toEqual([1, 50]);
  expect([tally.count(B, unclassifiedTuple), tally.total(B, 'failed')]).toEqual([6, 50]);
  const cells = (release: string) => ([transportTuple, unclassifiedTuple] as const).map(tuple =>
    (['lt100', '100-499'] as const).map(bucket => tally.count(release, tuple, bucket)));
  expect(cells(A)).toEqual([[19, 30], [1, 0]]);
  expect(cells(B)).toEqual([[16, 28], [4, 2]]);
});

it('does not count missing or unrecognized values as unclassified operational failures', () => {
  const tally = fold();
  const good = started(A, 'lt100');
  const { release: _omitted, ...noRelease } = good;
  for (const invalid of [null, noRelease, { ...good, release: '' }, { ...good, release: 'c'.repeat(40) }, { ...good, v: 2 },
    { ...good, event: 'future' }, { ...good, extra: true }, { ...good, reason: 'other' }, { ...good, reason: 'watchdog' },
    { ...good, duration: '120ms' }, { ...good, stage: 'readiness', outcome: 'rejected', reason: 'not-ready' }]) {
    expect(tally.record(invalid)).toBe(false);
  }
  expect([tally.total(A), tally.total(B)]).toEqual([0, 0]);
  expect(tally.record(startupFailure(A, 'unclassified', 'lt100'))).toBe(true);
  expect(tally.count(A, unclassifiedTuple, 'lt100')).toBe(1);
});
