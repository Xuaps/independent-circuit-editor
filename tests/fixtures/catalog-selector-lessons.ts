import type { Instance, Point, Project, Wire } from '../../src/core/domain/types';

export const blankV2: Project = {
  format: 'circuit-project', formatVersion: 2, modelSet: { id: 'core.dc', version: 2 },
  projectId: 'project_spst_witness', revision: 0, title: 'Switched lamp witness', devices: [],
  sheets: [{ id: 'sheet_lesson', name: 'Sheet 1', page: { width: 1000, height: 800, unit: 'du' },
    instances: [], junctions: [], wires: [], annotations: [] }],
};

export const selectorProfile = { formatVersion: 3, modelSet: { id: 'core.dc', version: 3 } } as const;
export const controllerDefinition = 'core.selector.ab.controller';
export const observerDefinition = 'core.selector.ab.contact';

export function part(id: string, deviceId: string | null, definition: string, x: number, y = 200): Instance {
  return { id, deviceId, definition: { id: definition, version: 1 }, variant: 'default', parameters: {}, label: '',
    transform: { position: { x, y }, rotation: 0, mirrorX: false },
    markings: { showDeviceName: true, showLabel: true, showTerminals: true, terminalLabels: {} } };
}

type Port = { id: string; anchor: Point };
export type Terminals = readonly Port[];
export const supplyPorts: Terminals = [{ id: 'plus', anchor: { x: 0, y: -30 } }, { id: 'minus', anchor: { x: 0, y: 30 } }];
export const twoTerminalPorts: Terminals = [{ id: 'p1', anchor: { x: -20, y: 0 } }, { id: 'p2', anchor: { x: 20, y: 0 } }];
export function terminal(instance: Instance, portId: string, ports: Terminals) {
  const { x, y } = instance.transform.position;
  const port = ports.find(port => port.id === portId);
  if (!port) throw new Error(`Fixture cannot find ${instance.definition.id}/${portId}`);
  return { endpoint: { kind: 'port' as const, instanceId: instance.id, portId }, point: { x: x + port.anchor.x, y: y + port.anchor.y } };
}
export function wire(id: string, from: ReturnType<typeof terminal>, to: ReturnType<typeof terminal>, returnY?: number): Wire {
  const a = from.point, b = to.point;
  const waypoints = returnY !== undefined ? [{ x: a.x, y: returnY }, { x: b.x, y: returnY }]
    : a.y === b.y || a.x === b.x ? [] : [{ x: b.x, y: a.y }];
  return { id, from: from.endpoint, to: to.endpoint, waypoints };
}

export const gesture = (instanceId: string, action: string) => ({ instanceId, action, payload: {} });
export const at = (atMs: number, sequence: number, ...actions: ReturnType<typeof gesture>[]) => ({ atMs, sequence, actions });
export const known = (id: string, observable: string, value: boolean) => ({
  target: { kind: 'instance', id }, observable, value: { quality: 'known', value },
});
export function lessonScenario(project: { formatVersion: number; modelSet: { id: string; version: number }; projectId: string; revision: number },
  inputs: ReturnType<typeof at>[], frames: { atMs: number; observations: ReturnType<typeof known>[] }[]) {
  return { format: 'circuit-scenario', formatVersion: project.formatVersion,
    target: { projectId: project.projectId, revision: project.revision, modelSet: project.modelSet },
    untilMs: 40, limits: { maxEvents: 1000, maxDeltaCycles: 128, maxTraceEntries: 1000 }, probes: [], inputs,
    expect: { outcome: { stage: 'run', status: 'completed' }, observations: frames.flatMap(({ atMs, observations }) =>
      observations.map(({ value, ...observation }) => ({ atMs, ...observation, expected: value }))) },
  };
}

export type SelectorParts = { controller: string; observer: string; lampA: string; lampB: string };
export function selectorObservations(parts: SelectorParts, selectedB: boolean, lampBReturn = true) {
  return [known(parts.controller, 'closed', selectedB), known(parts.observer, 'closed', !selectedB),
    known(parts.lampA, 'lit', !selectedB), known(parts.lampB, 'lit', selectedB && lampBReturn)];
}
export function selectorScenario(project: Parameters<typeof lessonScenario>[0], parts: SelectorParts, lampBReturn = true) {
  const inputs = [at(10, 1, gesture(parts.controller, 'selectB')), at(20, 2, gesture(parts.controller, 'selectB')),
    at(30, 3, gesture(parts.controller, 'selectA')), at(40, 4, gesture(parts.controller, 'selectA'))];
  return lessonScenario(project, inputs, [false, true, true, false, false].map((selectedB, n) => ({
    atMs: n * 10, observations: selectorObservations(parts, selectedB, lampBReturn),
  })));
}

export function spstWitness() {
  const lamp = part('lamp', 'device_lamp', 'core.lamp', 500);
  const source = part('source', 'device_source', 'core.dc.supply', 100);
  const spst = part('spst', 'device_spst', 'core.switch.spst', 300);
  const sheet = blankV2.sheets[0]!;
  const design = { ...blankV2, revision: 1, devices: [
    { id: 'device_lamp', name: 'H1', kind: 'lamp', parameters: { color: 'amber' }, initial: {} },
    { id: 'device_source', name: 'G1', kind: 'dcSupply', parameters: { nominalVoltageV: 24 }, initial: {} },
    { id: 'device_spst', name: 'S1', kind: 'maintainedSwitch', parameters: {}, initial: {} },
  ], sheets: [{ ...sheet, instances: [lamp, source, spst], wires: [
    wire('wire_positive', terminal(source, 'plus', supplyPorts), terminal(spst, 'p1', twoTerminalPorts)),
    wire('wire_return', terminal(lamp, 'p2', twoTerminalPorts), terminal(source, 'minus', supplyPorts), 310),
    wire('wire_switched', terminal(spst, 'p2', twoTerminalPorts), terminal(lamp, 'p1', twoTerminalPorts)),
  ] }] };
  const batch = { format: 'circuit-operations', formatVersion: 2,
    target: { projectId: blankV2.projectId, expectedRevision: blankV2.revision, modelSet: blankV2.modelSet },
    operations: [...design.devices.map(device => ({ op: 'device.create', device })),
      ...design.sheets[0]!.instances.map(instance => ({ op: 'instance.place', sheetId: sheet.id, instance })),
      ...design.sheets[0]!.wires.map(wire => ({ op: 'wire.add', sheetId: sheet.id, wire }))],
  };
  const inputs = [at(10, 1, gesture(spst.id, 'setOn')), at(20, 2, gesture(spst.id, 'setOn')),
    at(30, 3, gesture(spst.id, 'setOff')), at(40, 4, gesture(spst.id, 'setOff'))];
  const scenario = lessonScenario(design, inputs, [false, true, true, false, false].map((state, n) => ({
    atMs: n * 10, observations: [known(spst.id, 'closed', state), known(lamp.id, 'lit', state)],
  })));
  return { design, batch, scenario };
}
