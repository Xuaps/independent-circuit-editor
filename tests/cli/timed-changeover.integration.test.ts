import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { Project } from '../../src/core/domain/types';
import type { RunReport } from '../../src/core/scenario';
import {
  timedNcArmed, timedNcChannels, timedNcDone, timedNcInput, timedNcKnown, timedNcRest, timedNcScenario, type TimedNcSample,
} from '../fixtures/catalog-timed-nc-v5';

const entry = resolve('dist/cli/index.js');
const assetName = 'timed-changeover.circuit.json';
const lesson = resolve('dist/ui', assetName);

it('verifies the shipped v5 timed changeover lesson in the built CLI', () => {
  const bytes = readFileSync(lesson);
  expect(bytes.equals(readFileSync(join('public', assetName))), 'built lesson bytes must match source').toBe(true);
  const project = JSON.parse(bytes.toString()) as Project;
  expect(project).toMatchObject({ title: 'Timed changeover', projectId: 'project_timed_changeover', formatVersion: 5,
    modelSet: { id: 'core.dc', version: 5 } });
  expect(project.sheets).toHaveLength(1);
  const sheet = project.sheets[0]!;
  expect(sheet.instances).toHaveLength(7);
  expect(project.devices.filter(device => device.kind === 'onDelayTimer').map(d => d.id)).toEqual(['device_timer']);
  for (const [id, definition] of [['timer_coil', 'coil'], ['contact_nc', 'contact.nc'], ['contact_no', 'contact.no']]) {
    expect(sheet.instances.find(instance => instance.id === id)).toMatchObject({ deviceId: 'device_timer',
      definition: { id: `core.timer.ton.${definition}`, version: 1 } });
  }
  for (const side of ['nc', 'no']) {
    const source = { kind: 'port', instanceId: `lamp_${side}`, portId: 'p2' };
    const target = { kind: 'junction', junctionId: `return_${side}` };
    expect(sheet.wires.filter(w => w.from.kind === 'port' && w.from.instanceId === `lamp_${side}` && w.from.portId === 'p2'))
      .toEqual([expect.objectContaining({ from: source, to: target })]);
  }

  // Deliberately sample both sides of each deadline. The first request is interrupted;
  // the sustained request waits a full delay of its own, then dropping power restores rest.
  const frames: TimedNcSample[] = [[0, timedNcRest], [100, timedNcArmed], [125, timedNcRest],
    [1300, timedNcArmed], [2300, timedNcDone], [2400, timedNcRest]];
  const samples: TimedNcSample[] = [...frames, [1100, timedNcRest], [2299, timedNcArmed]];
  samples.sort(([a], [b]) => a - b);
  const scenario = timedNcScenario(project, 2450, [timedNcInput(100, 1, true), timedNcInput(125, 2, false),
    timedNcInput(1300, 3, true), timedNcInput(2400, 4, false)], samples);

  const cwd = mkdtempSync(join(tmpdir(), 'timed-changeover-cli-'));
  try {
    const child = spawnSync(process.execPath, [entry, 'verify', lesson, '--scenario', '-'], {
      cwd, input: JSON.stringify(scenario), encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
    });
    const details = `${child.stdout}\n${child.stderr}`;
    expect(child.error, details).toBeUndefined();
    expect(child.signal, details).toBeNull();
    expect(child.status, details).toBe(0);
    expect(child.stdout.trim().split('\n')).toHaveLength(1);
    type Observation = Pick<RunReport, 'project' | 'runOutcome' | 'finalTimeMs' | 'trace'>;
    const result = JSON.parse(child.stdout) as { result: { verificationOutcome: string; observed: Observation } };
    expect(result, details).toMatchObject({ apiVersion: 5, command: 'verify', ok: true, exitCode: 0,
      result: { verificationOutcome: 'passed', observed: { project: scenario.target, runOutcome: 'completed', finalTimeMs: 2450 } } });
    const { trace } = result.result.observed;
    expect(trace.complete).toBe(true);
    expect(trace.entries.map(f => f.atMs)).toEqual(frames.map(([atMs]) => atMs));
    for (const [i, [atMs, state]] of frames.entries()) {
      const frame = trace.entries[i]!;
      expect(timedNcChannels().map(({ target, observable }) => frame.observations.find(row =>
        row.target.kind === target.kind && row.target.id === target.id && row.observable === observable)?.value),
      `committed values at ${atMs} virtual ms`).toEqual(timedNcKnown(state));
    }
    expect(readdirSync(cwd)).toEqual([]);
    expect(readFileSync(lesson)).toEqual(bytes);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
