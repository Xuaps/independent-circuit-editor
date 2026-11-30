import { part, supplyPorts, terminal, twoTerminalPorts, wire, type Terminals } from './catalog-selector-lessons';
import { timedNo, tonCoil, tonInput } from './catalog-ton-lesson';

export const timedNc = 'core.timer.ton.contact.nc';
export const timedNcProfile = { formatVersion: 5, modelSet: { id: 'core.dc', version: 5 } } as const;
export const timedNcIds = {
  enable: 'enable', coil: 'timer_coil', timer: 'device_timer',
  nc: 'contact_nc', no: 'contact_no', ncLamp: 'lamp_nc', noLamp: 'lamp_no',
};
export type TimedNcIds = typeof timedNcIds;
export const ncLampReturn = 'wire_nc_return';

export const timedNcBlank = {
  format: 'circuit-project', ...timedNcProfile, projectId: 'project_timed_nc', revision: 0, title: '', devices: [],
  sheets: [{ id: 'sheet_timed_nc', name: 'Sheet 1', page: { width: 1000, height: 800, unit: 'du' },
    instances: [], wires: [], junctions: [], annotations: [] }],
};

// Authored for this test: the binding shares timer state, while each load has its own feed and return.
export function timedNcLesson(coilPorts: Terminals, noPorts: Terminals, ncPorts: Terminals) {
  const i = timedNcIds;
  const source = part('source', 'device_supply', 'core.dc.supply', 100, 310);
  const enable = part(i.enable, 'device_enable', 'core.switch.spst', 300, 140);
  const coil = part(i.coil, i.timer, tonCoil, 580, 140);
  const nc = part(i.nc, i.timer, timedNc, 300, 400);
  const no = part(i.no, i.timer, timedNo, 300, 600);
  const ncLamp = part(i.ncLamp, 'device_lamp_nc', 'core.lamp', 580, 400);
  const noLamp = part(i.noLamp, 'device_lamp_no', 'core.lamp', 580, 600);
  const plus = terminal(source, 'plus', supplyPorts), minus = terminal(source, 'minus', supplyPorts);
  const wires = [
    wire('wire_coil_return', terminal(coil, 'a2', coilPorts), minus, 90),
    wire('wire_enable_coil', terminal(enable, 'p2', twoTerminalPorts), terminal(coil, 'a1', coilPorts)),
    wire('wire_enable_feed', plus, terminal(enable, 'p1', twoTerminalPorts)),
    wire('wire_nc_feed', plus, terminal(nc, 'p1', ncPorts)),
    wire('wire_nc_load', terminal(nc, 'p2', ncPorts), terminal(ncLamp, 'p1', twoTerminalPorts)),
    wire(ncLampReturn, terminal(ncLamp, 'p2', twoTerminalPorts), minus, 470),
    wire('wire_no_feed', plus, terminal(no, 'p1', noPorts)),
    wire('wire_no_load', terminal(no, 'p2', noPorts), terminal(noLamp, 'p1', twoTerminalPorts)),
    wire('wire_no_return', terminal(noLamp, 'p2', twoTerminalPorts), minus, 670),
  ];
  return { ...timedNcBlank, revision: 1, devices: [
    { id: enable.deviceId!, name: 'S1', kind: 'maintainedSwitch', parameters: {}, initial: {} },
    { id: ncLamp.deviceId!, name: 'H1', kind: 'lamp', parameters: { color: 'amber' }, initial: {} },
    { id: noLamp.deviceId!, name: 'H2', kind: 'lamp', parameters: { color: 'green' }, initial: {} },
    { id: source.deviceId!, name: 'G1', kind: 'dcSupply', parameters: { nominalVoltageV: 24 }, initial: {} },
    { id: i.timer, name: 'T1', kind: 'onDelayTimer', parameters: {}, initial: {} },
  ], sheets: [{ ...timedNcBlank.sheets[0]!, instances: [nc, no, enable, ncLamp, noLamp, source, coil], wires }] };
}

export type TimedNcState = [powered: boolean, done: boolean, ncClosed: boolean, noClosed: boolean, ncLit: boolean, noLit: boolean];
export const timedNcRest: TimedNcState = [false, false, true, false, true, false];
export const timedNcArmed: TimedNcState = [true, false, true, false, true, false];
export const timedNcDone: TimedNcState = [true, true, false, true, false, true];

export function timedNcChannels(i: TimedNcIds = timedNcIds) {
  return [
    { target: { kind: 'instance', id: i.coil }, observable: 'powered' },
    { target: { kind: 'device', id: i.timer }, observable: 'done' },
    { target: { kind: 'instance', id: i.nc }, observable: 'closed' },
    { target: { kind: 'instance', id: i.no }, observable: 'closed' },
    { target: { kind: 'instance', id: i.ncLamp }, observable: 'lit' },
    { target: { kind: 'instance', id: i.noLamp }, observable: 'lit' },
  ] as const;
}

export const timedNcKnown = (state: TimedNcState) => state.map(value => ({ quality: 'known', value }));
export const timedNcInput = (atMs: number, sequence: number, on: boolean) => tonInput(atMs, sequence, on, timedNcIds.enable);
export type TimedNcSample = [atMs: number, state: TimedNcState];
export function timedNcScenario(project: { projectId: string; revision: number }, untilMs: number,
  inputs: ReturnType<typeof timedNcInput>[], samples: TimedNcSample[]) {
  return { format: 'circuit-scenario', formatVersion: timedNcProfile.formatVersion,
    target: { projectId: project.projectId, revision: project.revision, modelSet: timedNcProfile.modelSet },
    untilMs, inputs, probes: [], limits: { maxEvents: 10000, maxDeltaCycles: 128, maxTraceEntries: 10000 },
    expect: { outcome: { stage: 'run', status: 'completed' }, observations: samples.flatMap(([atMs, state]) =>
      timedNcChannels().map((channel, index) => ({ atMs, ...channel, expected: { quality: 'known', value: state[index] } }))) },
  };
}
