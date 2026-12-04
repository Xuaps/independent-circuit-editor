import { getDefinition } from '../../core/catalog';
import { boundedPoint, orthogonalSegment, transformPoint, wirePoints } from '../../core/domain/geometry';
import type { Point, Project } from '../../core/domain/types';

export type WireJunctionHit = Readonly<{ wireId: string; segment: number; point: Point }>;

// DesignScene draws a 3-unit wire stroke. The caller also requires a real hit on its polyline.
const halfStroke = 1.5;

/** A unique interior leg in drawing coordinates; never resolve ambiguity by paint order. */
export function wireJunctionHit(project: Project, at: Point): WireJunctionHit | undefined {
  const sheet = project.sheets[0];
  if (!sheet || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return undefined;
  const profile = project.modelSet.version;
  const legs = sheet.wires.map(wire => ({ wire, points: wirePoints(sheet, wire, profile) ?? [] }));
  function legAt(p: Point) {
    let hit: WireJunctionHit | undefined;
    for (const { wire, points } of legs) {
      for (let segment = 0; segment + 1 < points.length; segment++) {
        const a = points[segment]!, b = points[segment + 1]!;
        if (!orthogonalSegment(a, b)) continue;
        const along = a.x === b.x ? 'y' : 'x', across = along === 'x' ? 'y' : 'x';
        const low = Math.min(a[along], b[along]), high = Math.max(a[along], b[along]);
        if (Math.abs(p[across] - a[across]) > halfStroke || p[along] < low - halfStroke || p[along] > high + halfStroke) continue;
        // Decline even a single near-end/bend hit, or multiple legs of the same wire.
        if (hit || p[along] <= low + halfStroke || p[along] >= high - halfStroke) return undefined;
        const rounded = Math.round(p[along]);
        if (rounded <= low || rounded >= high) return undefined;
        const point = along === 'x' ? { x: rounded, y: a.y } : { x: a.x, y: rounded };
        if (!boundedPoint(point)) return undefined;
        hit = { wireId: wire.id, segment, point };
      }
    }
    return hit;
  }
  const hit = legAt(at);
  if (!hit) return undefined;
  // Projection/rounding can put a click on top of a different leg or an explicit node.
  const projected = legAt(hit.point);
  if (!projected || projected.wireId !== hit.wireId || projected.segment !== hit.segment) return undefined;
  const near = (node: Point, radius: number) => [at, hit.point].some(p => Math.hypot(p.x - node.x, p.y - node.y) <= radius);
  if (sheet.junctions.some(node => near(node.position, 6)) || legs.some(({ wire }) =>
    [wire.from, wire.to].some(end => end.kind === 'dangling' && near(end.position, 6)))) return undefined;
  for (const instance of sheet.instances) {
    const definition = getDefinition(instance.definition.id, instance.definition.version, profile);
    if (definition?.ports.some(port => near(transformPoint(port.anchor, instance.transform), 7))) return undefined;
  }
  return hit;
}
