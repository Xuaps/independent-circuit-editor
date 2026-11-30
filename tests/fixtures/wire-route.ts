import type { Endpoint, Instance, Point, Project, Wire } from '../../src/core/domain/types';

const port = (instanceId: string, portId: string): Endpoint => ({ kind: 'port', instanceId, portId });
const dangling = (x: number, y: number): Endpoint => ({ kind: 'dangling', position: { x, y } });
function symbol(id: string, definition: string, x: number, y: number, rotation: Instance['transform']['rotation'] = 0): Instance {
  return {
    id, definition: { id: definition, version: 1 }, deviceId: `${id}_device`, variant: 'default', parameters: {}, label: '',
    transform: { position: { x, y }, rotation, mirrorX: false },
    markings: { showDeviceName: true, showLabel: true, showTerminals: true, terminalLabels: {} },
  };
}

export const horizontalRouteWire = 'a_feed';
export const verticalRouteWire = 'b_crossing';
export const storedWaypointWire = 'e_already_routed';
export const horizontalDetour = [{ x: 180, y: 230 }, { x: 460, y: 230 }] as const;
export const verticalDetour = [{ x: 280, y: 270 }, { x: 280, y: 150 }] as const;

// Own v1 switch/lamp series circuit. The feed detour crosses a separate wire,
// an isolated junction and a spare lamp's terminal without naming any of them.
export function wireRouteFixture(): Project {
  return {
    format: 'circuit-project', formatVersion: 1, modelSet: { id: 'core.dc', version: 1 },
    projectId: 'project_route', title: 'Wire route exercise', revision: 7,
    devices: [
      { id: 'lamp_device', kind: 'lamp', name: 'Pilot', initial: {}, parameters: { color: 'amber' } },
      { id: 'source_device', kind: 'dcSupply', name: 'Supply', initial: {}, parameters: { nominalVoltageV: 24 } },
      { id: 'spare_device', kind: 'lamp', name: 'Spare', initial: {}, parameters: { color: 'blue' } },
      { id: 'switch_device', kind: 'pushButton', name: 'Request', initial: {}, parameters: {} },
    ],
    sheets: [{
      id: 'sheet_route', name: 'Sheet 1', page: { width: 900, height: 500, unit: 'du' }, annotations: [],
      instances: [
        symbol('lamp', 'core.lamp', 690, 200),
        symbol('source', 'core.dc.supply', 180, 170, 180),
        symbol('spare', 'core.lamp', 410, 250, 90),
        symbol('switch', 'core.pushbutton.no', 480, 200),
      ],
      junctions: [{ id: 'cross_end', position: { x: 300, y: 270 } }, { id: 'isolated', position: { x: 365, y: 230 } }],
      wires: [
        { id: horizontalRouteWire, from: port('source', 'plus'), to: port('switch', 'p1'), waypoints: [] },
        { id: verticalRouteWire, from: { kind: 'junction', junctionId: 'cross_end' }, to: dangling(300, 150), waypoints: [] },
        { id: 'c_switched', from: port('switch', 'p2'), to: port('lamp', 'p1'), waypoints: [] },
        { id: 'd_return', from: port('lamp', 'p2'), to: port('source', 'minus'), waypoints: [{ x: 780, y: 200 }, { x: 780, y: 300 }, { x: 120, y: 300 }, { x: 120, y: 140 }] },
        { id: storedWaypointWire, from: dangling(100, 390), to: dangling(220, 390), waypoints: [{ x: 150, y: 390 }] },
      ],
    }],
  };
}

export function routeWire(project: Project, id: string): Wire {
  const wire = project.sheets[0]!.wires.find(item => item.id === id);
  if (!wire) throw new Error(`Missing wire-route fixture wire: ${id}`);
  return wire;
}

export function replaceFixtureWire(project: Project, wire: Wire, revision = project.revision): Project {
  const sheet = project.sheets[0]!;
  return { ...project, revision, sheets: [{ ...sheet, wires: sheet.wires.map(item => item.id === wire.id ? wire : item) }] };
}

export function expectedDetour(project: Project, id: string, waypoints: readonly Point[]): Project {
  return replaceFixtureWire(project, { ...routeWire(project, id), waypoints }, project.revision + 1);
}
