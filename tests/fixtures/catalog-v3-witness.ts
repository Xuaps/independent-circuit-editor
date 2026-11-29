import { blankV2, controllerDefinition, observerDefinition, part, selectorProfile, selectorScenario, supplyPorts, terminal, twoTerminalPorts, wire } from './catalog-selector-lessons';

export function selectorV3Witness() {
  const blank = { ...blankV2, ...selectorProfile, projectId: 'project_selector_frozen', title: 'Independent A/B witness' };
  const parts = { controller: 'selector_a', observer: 'selector_b', lampA: 'lamp_a', lampB: 'lamp_b' };
  const supply = part('supply', 'device_supply', 'core.dc.supply', 120, 300);
  const selector = part(parts.controller, 'device_selector', controllerDefinition, 350, 440);
  const second = part(parts.observer, 'device_selector', observerDefinition, 350, 180);
  const a = part(parts.lampA, 'device_a', 'core.lamp', 570, 180);
  const b = part(parts.lampB, 'device_b', 'core.lamp', 570, 440);
  const plus = terminal(supply, 'plus', supplyPorts), minus = terminal(supply, 'minus', supplyPorts);
  const sheet = { ...blank.sheets[0]!, instances: [a, b, selector, second, supply], wires: [
    wire('wire_a_feed', plus, terminal(second, 'p1', twoTerminalPorts)),
    wire('wire_a_lamp', terminal(second, 'p2', twoTerminalPorts), terminal(a, 'p1', twoTerminalPorts)),
    wire('wire_a_return', terminal(a, 'p2', twoTerminalPorts), minus, 220),
    wire('wire_b_feed', plus, terminal(selector, 'p1', twoTerminalPorts)),
    wire('wire_b_lamp', terminal(selector, 'p2', twoTerminalPorts), terminal(b, 'p1', twoTerminalPorts)),
    wire('wire_b_return', terminal(b, 'p2', twoTerminalPorts), minus, 520),
  ] };
  const design = { ...blank, revision: 1, sheets: [sheet], devices: [
    { id: a.deviceId!, name: 'LampA', kind: 'lamp', parameters: { color: 'amber' }, initial: {} },
    { id: b.deviceId!, name: 'LampB', kind: 'lamp', parameters: { color: 'green' }, initial: {} },
    { id: selector.deviceId!, name: 'AorB', kind: 'selectorAB', parameters: {}, initial: {} },
    { id: supply.deviceId!, name: 'G1', kind: 'dcSupply', parameters: { nominalVoltageV: 24 }, initial: {} },
  ] };
  const batch = { format: 'circuit-operations', formatVersion: 3,
    target: { projectId: blank.projectId, expectedRevision: blank.revision, modelSet: blank.modelSet },
    operations: [...design.devices.map(device => ({ op: 'device.create', device })),
      ...sheet.instances.map(instance => ({ op: 'instance.place', sheetId: sheet.id, instance })),
      ...sheet.wires.map(wire => ({ op: 'wire.add', sheetId: sheet.id, wire }))],
  };
  return { blank, design, batch, scenario: selectorScenario(design, parts), parts };
}
