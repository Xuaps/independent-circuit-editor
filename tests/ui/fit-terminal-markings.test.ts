import { expect, test } from 'vitest';
import { defaultDevice } from '../../src/core/catalog';
import { createProject, validateProject } from '../../src/core/domain/project';
import type { Transform } from '../../src/core/domain/types';
import { circuitViewport, type Viewport } from '../../src/ui/editor/viewport';

const longLabel = 'Lamp return terminal P1';
type Terminal = 'p1' | 'p2';

function fitLamp(port: Terminal, label: string, { mirrorX = false, rotation = 0, showTerminals = true }: {
  mirrorX?: boolean;
  rotation?: Transform['rotation'];
  showTerminals?: boolean;
} = {}) {
  const blank = createProject('fit_project', 'fit_sheet', 'Lamp fit', 5);
  if (!blank.ok) throw new Error('Invalid blank project');
  const device = defaultDevice('fit_device', 'H1', 'lamp');
  const fixture = validateProject({
    ...blank.value,
    devices: [device],
    sheets: [{
      ...blank.value.sheets[0]!,
      instances: [{
        id: 'fit_lamp', definition: { id: 'core.lamp', version: 1 }, variant: 'default',
        deviceId: device.id, parameters: {}, label: '',
        transform: { position: { x: 300, y: 200 }, rotation, mirrorX },
        markings: { showDeviceName: false, showLabel: false, showTerminals, terminalLabels: { [port]: label } },
      }],
    }],
  });
  if (!fixture.ok) throw new Error(`Invalid lamp project: ${JSON.stringify(fixture.diagnostics)}`);
  const before = JSON.stringify(fixture.value);
  const fitted = circuitViewport(fixture.value);
  expect(JSON.stringify(fixture.value)).toBe(before);
  return fitted;
}

const rightEdge = (viewport: Viewport) => viewport.x + viewport.width;

// The longer phrase makes the directional comparison meaningful despite the minimum fitted width.
test.each([false, true])('a longer visible left terminal marking extends the fitted left edge (mirrorX=%s)', mirrorX => {
  const port = mirrorX ? 'p2' : 'p1';
  const short = fitLamp(port, 'P', { mirrorX });
  const long = fitLamp(port, longLabel, { mirrorX });
  expect(long.x).toBeLessThan(short.x);
});

test.each([false, true])('a longer visible right terminal marking extends the fitted right edge (mirrorX=%s)', mirrorX => {
  const port = mirrorX ? 'p1' : 'p2';
  const short = fitLamp(port, 'P', { mirrorX });
  const long = fitLamp(port, longLabel, { mirrorX });
  expect(rightEdge(long)).toBeGreaterThan(rightEdge(short));
});

test('a quarter-turned terminal on the centerline is fitted on the non-left side', () => {
  const short = fitLamp('p1', 'P', { rotation: 90 });
  const long = fitLamp('p1', longLabel, { rotation: 90 });
  expect(rightEdge(long)).toBeGreaterThan(rightEdge(short));
  expect(long.x).toBe(short.x);
});

test('longer hidden terminal markings do not change the finite fitted viewport', () => {
  const short = fitLamp('p1', 'P', { showTerminals: false });
  const long = fitLamp('p1', longLabel, { showTerminals: false });
  expect(long).toEqual(short);
  expect(Object.values(long).every(Number.isFinite)).toBe(true);
});
