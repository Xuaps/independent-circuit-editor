import { expect, it } from 'vitest';
import { getDefinition } from '../../src/core/catalog';
import { createEngine } from '../../src/core/engine';
import type { Result } from '../../src/core/domain/types';
import { part, supplyPorts, terminal, twoTerminalPorts, wire } from '../fixtures/catalog-selector-lessons';
import { timedNo, tonCoil, tonIds, tonInput, tonLesson } from '../fixtures/catalog-ton-lesson';

function accepted<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.value;
}

it('createEngine settles simultaneous independent TON owners in one due event and work unit', () => {
  const coilPorts = getDefinition(tonCoil, 1, 4)!.ports, contactPorts = getDefinition(timedNo, 1, 4)!.ports;
  const lesson = tonLesson(coilPorts, contactPorts), sheet = lesson.sheets[0]!;
  const secondCoil = part('second_coil', 'second_timer', tonCoil, 740, 230);
  const secondContact = part('second_contact', 'second_timer', timedNo, 740, 450);
  const enable = sheet.instances.find(i => i.id === tonIds.enable)!;
  const supply = sheet.instances.find(i => i.definition.id === 'core.dc.supply')!;
  const project = { ...lesson, devices: [...lesson.devices, { id: 'second_timer', name: 'T2', kind: 'onDelayTimer', parameters: {}, initial: {} }],
    sheets: [{ ...sheet, instances: [...sheet.instances, secondCoil, secondContact], wires: [...sheet.wires,
      wire('second_feed', terminal(enable, 'p2', twoTerminalPorts), terminal(secondCoil, 'a1', coilPorts)),
      wire('second_return', terminal(secondCoil, 'a2', coilPorts), terminal(supply, 'minus', supplyPorts), 195),
    ] }],
  };
  const engine = accepted(createEngine(project, 'batched_timers', { maxEvents: 2 }));
  accepted(engine.drive(0));
  const view = engine.view();
  accepted(engine.request({ ...tonInput(100, 1, true), runId: view.runId, revision: view.revision }));
  expect(accepted(engine.drive(1099, 1))).toEqual({ reached: true, processed: 1 });
  const doneValues = () => engine.view().live.filter(o => o.observable === 'done').map(o => o.value);
  expect(doneValues()).toEqual(Array.from({ length: 2 }, () => ({ quality: 'known', value: false })));
  expect(accepted(engine.drive(1100, 1))).toEqual({ reached: true, processed: 1 });
  expect(engine.view()).toMatchObject({ processedEvents: 2, status: 'active', diagnostics: [] });
  expect(doneValues()).toEqual(Array.from({ length: 2 }, () => ({ quality: 'known', value: true })));
  expect(engine.view().history.map(frame => frame.atMs)).toEqual([0, 100, 1100]);
});
