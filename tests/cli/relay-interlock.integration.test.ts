import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { Diagnostic, Operations, Probe, Project, Scenario } from '../../src/core/domain/types';
import type { RunReport } from '../../src/core/scenario';

const entry = resolve('dist/cli/index.js');
const lessonPath = resolve('public/relay-interlock.circuit.json');
const gesture = (instanceId: string, action: 'setOn' | 'setOff') => ({ instanceId, action, payload: {} });
type Run = Omit<RunReport, 'diagnostics' | 'lastCommittedTimeMs'>;
type Channel = Pick<Probe, 'target' | 'observable'>;
const channel = (kind: Channel['target']['kind'], id: string, observable: string): Channel => ({ target: { kind, id }, observable });
const channels = [
  channel('instance', 'request_a', 'closed'), channel('instance', 'request_b', 'closed'),
  channel('device', 'device_ka', 'energized'), channel('device', 'device_kb', 'energized'),
  channel('instance', 'nc_kb_for_a', 'closed'), channel('instance', 'nc_ka_for_b', 'closed'),
  channel('instance', 'lamp_a', 'lit'), channel('instance', 'lamp_b', 'lit'),
];
const known = (value: boolean) => ({ quality: 'known', value } as const);
// Witnessed with a separate v2 design on the protected CLI. Columns follow channels above.
const states = [
  [0,  false, false, false, false, true,  true,  false, false],
  [10, true,  false, true,  false, true,  false, true,  false],
  [20, true,  true,  true,  false, true,  false, true,  false],
  [30, false, true,  false, true,  false, true,  false, true],
  [40, false, false, false, false, true,  true,  false, false],
] as const;

function observations(rows: readonly (typeof states)[number][]) {
  return rows.flatMap(([atMs, ...values]) => channels.map((probe, index) => ({ atMs, ...probe, expected: known(values[index]!) })));
}

function expectTrace(trace: Run['trace'], rows: readonly (typeof states)[number][]) {
  expect(trace.complete).toBe(true);
  expect(trace.entries.map(frame => frame.atMs)).toEqual(rows.map(([atMs]) => atMs));
  for (const frame of trace.entries) {
    for (const { target, observable, expected } of observations(rows).filter(probe => probe.atMs === frame.atMs)) {
      const matches = frame.observations.filter(o => o.target.kind === target.kind && o.target.id === target.id && o.observable === observable);
      expect(matches.map(o => o.value), `${target.kind}:${target.id}/${observable} at ${frame.atMs} ms`).toEqual([expected]);
    }
  }
}

it('the shipped relay interlock v2 lesson verifies sequential handoff, atomic nonconvergence and binding boundaries in the built CLI', () => {
  expect(existsSync(entry), 'Build the CLI before running its integration tests').toBe(true);
  expect(existsSync(lessonPath), 'Expected the shipped public/relay-interlock.circuit.json lesson').toBe(true);
  const bytes = readFileSync(lessonPath);
  const cwd = mkdtempSync(join(tmpdir(), 'relay-interlock-cli-'));
  function cli<T>(command: string, args: string[], exitCode = 0, input?: Scenario) {
    const child = spawnSync(process.execPath, [entry, ...args], {
      cwd, encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
      ...(input ? { input: JSON.stringify(input) } : {}),
    });
    const details = `${args.join(' ')}\n${child.stdout}\n${child.stderr}`;
    expect(child.error, details).toBeUndefined();
    expect(child.signal, details).toBeNull();
    expect(child.status, details).toBe(exitCode);
    expect(child.stdout.trim().split('\n')).toHaveLength(1);
    const out = JSON.parse(child.stdout) as { result: T; diagnostics: Diagnostic[] };
    expect(out, details).toMatchObject({ apiVersion: 2, command, ok: exitCode === 0, exitCode });
    return out;
  }
  try {
    const { result: { project } } = cli<{ project: Project }>('inspect', ['inspect', lessonPath]);
    const modelSet = { id: 'core.dc', version: 2 } as const;
    const projectId = 'project_ab_interlock';
    expect(project).toMatchObject({ projectId, formatVersion: 2, modelSet });
    for (const scope of ['document', 'run']) {
      expect(cli('validate', ['validate', lessonPath, '--scope', scope]).result).toMatchObject({ scope, valid: true });
    }
    const base = {
      format: 'circuit-scenario', formatVersion: 2, target: { projectId, revision: project.revision, modelSet },
      untilMs: 40, limits: { maxEvents: 100, maxDeltaCycles: 128, maxTraceEntries: 100 }, probes: [],
    } as const;
    const sequential: Scenario = {
      ...base,
      inputs: [gesture('request_a', 'setOn'), gesture('request_b', 'setOn'), gesture('request_a', 'setOff'), gesture('request_b', 'setOff')]
        .map((action, i) => ({ atMs: (i + 1) * 10, sequence: i + 1, actions: [action] })),
      expect: { outcome: { stage: 'run', status: 'completed' }, observations: observations(states) },
    };
    const simulate = (scenario: Scenario, exit = 0, path = lessonPath) => cli<Run>('simulate', ['simulate', path, '--scenario', '-'], exit, scenario);
    const verify = (scenario: Scenario, observed: Run) => expect(cli('verify', ['verify', lessonPath, '--scenario', '-'], 0, scenario).result)
      .toMatchObject({ verificationOutcome: 'passed', observed });
    const completed = simulate(sequential).result;
    expect(completed).toMatchObject({ validationOutcome: 'accepted', runOutcome: 'completed', finalTimeMs: 40 });
    expectTrace(completed.trace, states);
    verify(sequential, completed);

    const atomic: Scenario = {
      ...base, untilMs: 10,
      inputs: [{ atMs: 10, sequence: 1, actions: [gesture('request_a', 'setOn'), gesture('request_b', 'setOn')] }],
      expect: { outcome: { stage: 'run', status: 'faulted', code: 'NONCONVERGENT' }, observations: observations([states[0]]) },
    };
    const faulted = simulate(atomic, 5);
    expect(faulted.diagnostics).toEqual([expect.objectContaining({ code: 'NONCONVERGENT', severity: 'error', atMs: 10 })]);
    expect(faulted.result).toMatchObject({ validationOutcome: 'accepted', runOutcome: 'faulted', finalTimeMs: 10 });
    expectTrace(faulted.result.trace, [states[0]]); // No both-on state (or any point at fault time) was committed.
    verify(atomic, faulted.result);

    const contact = 'nc_ka_for_b';
    const applyBinding = (deviceId: string | null, output: string, exit = 0) => {
      const batch: Operations = {
        format: 'circuit-operations', formatVersion: 2, target: { projectId, expectedRevision: project.revision, modelSet },
        operations: [{ op: 'instance.bind', instanceId: contact, deviceId }],
      };
      const operations = `${output}.operations.json`;
      writeFileSync(join(cwd, operations), JSON.stringify(batch));
      return cli('edit.apply', ['edit', 'apply', lessonPath, '--operations', operations, '--output', output], exit);
    };
    const unbound = 'unbound.circuit.json';
    applyBinding(null, unbound);
    expect(cli('validate', ['validate', unbound, '--scope', 'document']).result).toMatchObject({ valid: true });
    const rejected = simulate({ ...base, untilMs: 0, target: { ...base.target, revision: project.revision + 1 }, inputs: [] }, 4, unbound);
    expect(rejected.diagnostics).toContainEqual(expect.objectContaining({ code: 'UNBOUND_INSTANCE', objectIds: [contact] }));
    expect(rejected.result).toMatchObject({ validationOutcome: 'rejected', runOutcome: 'notStarted', finalTimeMs: null, trace: { entries: [] } });

    const forbidden = 'incompatible.circuit.json';
    const wrong = applyBinding('device_request_a', forbidden, 4);
    expect(wrong.diagnostics).toContainEqual(expect.objectContaining({ code: 'INCOMPATIBLE_DEVICE', objectIds: [contact, 'device_request_a'], operationIndex: 0 }));
    expect(wrong.result).toBeNull();
    expect(readdirSync(cwd).sort()).toEqual([`${forbidden}.operations.json`, unbound, `${unbound}.operations.json`].sort());
    expect(readFileSync(lessonPath)).toEqual(bytes);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
