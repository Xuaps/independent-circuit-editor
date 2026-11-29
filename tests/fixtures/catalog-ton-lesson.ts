import { part, supplyPorts, terminal, twoTerminalPorts, wire, type Terminals } from './catalog-selector-lessons';

export const tonCoil = 'core.timer.ton.coil';
export const timedNo = 'core.timer.ton.contact.no';
export const tonProfile = { formatVersion: 4, modelSet: { id: 'core.dc', version: 4 } } as const;
export const timerDevice = 'device_timer';
export const lampReturn = 'wire_lamp_return';
export const tonIds = { enable: 'enable', coil: 'timer_coil', contact: 'timed_contact', lamp: 'lamp', timer: timerDevice };
export type TonIds = { [K in keyof typeof tonIds]: string };
export type TonState = [powered: boolean, done: boolean, closed: boolean, lit: boolean];

export const tonBlank = {
  format: 'circuit-project', ...tonProfile, projectId: 'project_fixed_ton', revision: 0, title: '', devices: [],
  sheets: [{ id: 'sheet_ton', name: 'Sheet 1', page: { width: 1000, height: 800, unit: 'du' },
    instances: [], wires: [], junctions: [], annotations: [] }],
};

// Topology is test-authored. Use published anchors for routing so these timing tests do not pin glyph geometry.
export function tonLesson(coilPorts: Terminals, contactPorts: Terminals, variant: 'switched' | 'poweredAtStart' | 'dueShort' = 'switched') {
  const i = tonIds;
  const source = part('source', 'device_supply', 'core.dc.supply', 100, 290);
  const enable = part(i.enable, 'device_enable', 'core.switch.spst', 300, 170);
  const coil = part(i.coil, i.timer, tonCoil, 520, 170);
  const contact = part(i.contact, i.timer, timedNo, 300, 420);
  const lamp = part(i.lamp, 'device_lamp', 'core.lamp', 520, 420);
  const plus = terminal(source, 'plus', supplyPorts), minus = terminal(source, 'minus', supplyPorts);
  const coilIn = terminal(coil, 'a1', coilPorts), coilOut = terminal(coil, 'a2', coilPorts);
  const contactIn = terminal(contact, 'p1', contactPorts), contactOut = terminal(contact, 'p2', contactPorts);
  const wires = [
    wire('wire_coil_return', coilOut, minus, 115),
    ...(variant === 'poweredAtStart' ? [wire('wire_direct_coil', plus, coilIn)] : [
      wire('wire_enable_supply', plus, terminal(enable, 'p1', twoTerminalPorts)),
      wire('wire_enable_coil', terminal(enable, 'p2', twoTerminalPorts), coilIn),
    ]),
    wire('wire_contact_supply', plus, contactIn),
    ...(variant === 'dueShort' ? [wire('wire_contact_short', contactOut, minus, 540)] : [
      wire('wire_contact_lamp', contactOut, terminal(lamp, 'p1', twoTerminalPorts)),
      wire(lampReturn, terminal(lamp, 'p2', twoTerminalPorts), minus, 540),
    ]),
  ].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { ...tonBlank, revision: 1, devices: [
    { id: enable.deviceId!, name: 'S1', kind: 'maintainedSwitch', parameters: {}, initial: {} },
    { id: lamp.deviceId!, name: 'H1', kind: 'lamp', parameters: { color: 'amber' }, initial: {} },
    { id: source.deviceId!, name: 'G1', kind: 'dcSupply', parameters: { nominalVoltageV: 24 }, initial: {} },
    { id: coil.deviceId!, name: 'T1', kind: 'onDelayTimer', parameters: {}, initial: {} },
  ], sheets: [{ ...tonBlank.sheets[0]!, instances: [enable, lamp, source, contact, coil], wires }] };
}

export function tonInput(atMs: number, sequence: number, on: boolean, instanceId = tonIds.enable) {
  return { atMs, sequence, actions: [{ instanceId, action: on ? 'setOn' : 'setOff', payload: {} }] };
}
export function tonChannels(i: TonIds = tonIds) {
  return [
    { target: { kind: 'instance', id: i.coil }, observable: 'powered' },
    { target: { kind: 'device', id: i.timer }, observable: 'done' },
    { target: { kind: 'instance', id: i.contact }, observable: 'closed' },
    { target: { kind: 'instance', id: i.lamp }, observable: 'lit' },
  ] as const;
}
export const tonOff = [false, false, false, false] satisfies TonState;
export const tonArmed = [true, false, false, false] satisfies TonState;
export const tonDone = [true, true, true, true] satisfies TonState;

export function tonScenario(project: { projectId: string; revision: number }, untilMs: number,
  inputs: ReturnType<typeof tonInput>[], samples: [atMs: number, states: TonState][] = [], ids: TonIds = tonIds) {
  return { format: 'circuit-scenario', formatVersion: 4,
    target: { projectId: project.projectId, revision: project.revision, modelSet: tonProfile.modelSet },
    untilMs, inputs, probes: [], limits: { maxEvents: 10000, maxDeltaCycles: 128, maxTraceEntries: 10000 },
    expect: { outcome: { stage: 'run', status: 'completed' }, observations: samples.flatMap(([atMs, states]) =>
      tonChannels(ids).map((channel, index) => ({ atMs, ...channel, expected: { quality: 'known', value: states[index] } }))) },
  };
}
