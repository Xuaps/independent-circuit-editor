import { runtimeController } from '../../hosts/browser/simulation/controller';
import type { Command, RuntimeState, WorkerFactory } from '../../hosts/browser/simulation/protocol';
import { createSession } from '../../core/session';
import { createProject, runReadiness } from '../../core/domain/project';
import { defaultDevice, getDefinition } from '../../core/catalog';
import { operationsFor } from '../../core/commands';
import { detouredWireRoute, planCopy, planDelete, planDetach, planJoin, planSplit, planTransforms, planWireRoute, planWireStraighten, straightWireRoute } from '../../core/editor/planners';
import { planRelocateJunctions } from '../../core/editor/relocation';
import { endpointPosition } from '../../core/domain/geometry';
import { serializeProject } from '../../core/persistence';
import { wireJunctionHit, type WireJunctionHit } from './wire-junction';
import { diagnostic, freeze, type Endpoint, type Instance, type Operation, type Point, type Project, type Result, type Transform } from '../../core/domain/types';

type WireRouteBasis = Readonly<{ design: Project; routeToken: symbol }>;
export const wireRouteBasis = Symbol('wireRouteBasis');
type AnnotationTextBasis = Readonly<{ design: Project; annotationId: string; isCurrent(): boolean }>;
export const annotationTextBasis = Symbol('annotationTextBasis');

export type Intent =
 | { kind: 'place'; definition: string; position: Point; rotation?: Transform['rotation']; mirrorX?: boolean }
 | { kind: 'apply'; operations: readonly Operation[] }
 | { kind: 'transform'; transforms: Readonly<Record<string, Transform>> }
 | { kind: 'copy'; ids: readonly string[] }
 | { kind: 'delete'; ids: readonly string[]; policy: 'detach' | 'remove-wires' }
 | { kind: 'wire'; from: Endpoint; to: Endpoint }
 | ({ kind: 'wire-route'; wireId: string; offset: number } & WireRouteBasis)
 | ({ kind: 'wire-straighten'; wireId: string } & WireRouteBasis)
 | { kind: 'split'; wireId: string; point: Point; from?: Endpoint }
 | ({ kind: 'split-wire-gesture'; hit: WireJunctionHit } & WireRouteBasis)
 | { kind: 'join'; wireId: string; side: 'from' | 'to'; endpoint: Endpoint }
 | { kind: 'detach'; wireId: string; side: 'from' | 'to' }
 | { kind: 'relocate'; id: string; position: Point }
 | { kind: 'junction'; position: Point }
 | { kind: 'annotation'; position: Point; text: string }
 | { kind: 'correct-annotation-text'; basis: AnnotationTextBasis; text: string }
 | { kind: 'undo' | 'redo' };
export type EditorView = ReturnType<Extract<ReturnType<typeof createSession>, { ok: true }>['value']['view']>;
export type EditReceipt = { ok: boolean; diagnostics: readonly import('../../core/domain/types').Diagnostic[]; selection?: readonly string[] };
/** Replaceable transport port. Cached snapshots + ordered async messages; session is never exposed. */
export interface FileTransaction {
  design(): Project;
  replace(project?: Project): void;
  confirmSaved(): void;
}
export interface EditorClient {
  run(): Promise<void>;
  control(command: Exclude<Command, { kind: 'start' }>): void;
  stop(reset?: boolean): void;
  runtimeError(): string | null;
  /** Locks authoring immediately, drains prior edits, then serializes the whole host transaction. */
  fileTransaction<T>(action: (port: FileTransaction) => Promise<T>): Promise<T>;
  getSnapshot(): EditorView;
  /** In-memory route capture; a Run or file action invalidates it without replacing the cached design. */
  [wireRouteBasis]?(): WireRouteBasis | null;
  /** Capture one applied annotation in the currently published Editing document. */
  [annotationTextBasis]?(annotationId: string): AnnotationTextBasis | null;
  subscribe(listener: () => void): () => void;
  dispatch(intent: Intent): Promise<EditReceipt>;
  inspect(): string;
  preflight(): ReturnType<typeof runReadiness>;
}
export const freshId = () => `u_${crypto.randomUUID()}`;
const createBrowserProject = (id: () => string) => createProject(id(), id(), 'Untitled circuit', 5);
export function createLocalClient(input?: Project, id: () => string = freshId, workerFactory?: WorkerFactory): EditorClient {
  const blank = input ? { ok: true as const, value: input } : createBrowserProject(id);
  if (!blank.ok) throw new Error('Invalid blank project');
  const created = createSession(blank.value); if (!created.ok) throw new Error('Invalid editor project');
  let session = created.value;
  const listeners = new Set<() => void>();
  let persistent = session.view(), cached = persistent, queue = Promise.resolve(), fileBusy = false, locked = false, document = 0, runTicket = 0;
  let editAdmission = Symbol();
  const annotationBases = new WeakSet<AnnotationTextBasis>();
  let runtime: RuntimeState = { mode: 'Editing', runtime: null, error: null };
  const publish = (refresh = true) => { if (refresh) persistent = session.view(); cached = freeze({ ...persistent, mode: runtime.mode, runtime: runtime.runtime }); for (const listener of listeners) listener(); };
  const controller = runtimeController(next => { runtime = next; locked = next.mode !== 'Editing'; publish(false); }, workerFactory);
  const fail = (code: string): Result<never> => ({ ok: false, category: 'invalid-document', diagnostics: [diagnostic(code)] });
  function name(project: Project, prefix: string, extra: string[] = []) {
    const used = new Set([...project.devices.map(d => d.name.toLowerCase()), ...extra.map(n => n.toLowerCase())]);
    let n = 1; while (used.has(`${prefix}${n}`.toLowerCase())) n++; return `${prefix}${n}`;
  }
  function sameRoutePoint(a: Point, b: Point): boolean { return a.x === b.x && a.y === b.y; }
  function sameRouteEndpoint(a: Endpoint, b: Endpoint): boolean {
    if (a.kind === 'port') return b.kind === 'port' && a.instanceId === b.instanceId && a.portId === b.portId;
    if (a.kind === 'junction') return b.kind === 'junction' && a.junctionId === b.junctionId;
    return b.kind === 'dangling' && sameRoutePoint(a.position, b.position);
  }
  function execute(intent: Intent): EditReceipt {
    const p = session.design(), s = p.sheets[0]!;
    const apply = (operations: readonly Operation[]) => session.apply(operationsFor(p, operations));
    const planned = (r: Result<import('../../core/domain/types').Operations>) => r.ok ? session.apply(r.value) : r;
    let result: { ok: boolean; diagnostics: readonly import('../../core/domain/types').Diagnostic[] };
    let selection: readonly string[] | undefined, publishEdit = true;
    switch (intent.kind) {
      case 'place': {
        const def = getDefinition(intent.definition, 1, p.modelSet.version); if (!def) { result = fail('UNKNOWN_DEFINITION'); break; }
        const instanceId = id(), deviceId = def.role === 'controller' ? id() : null;
        const instance: Instance = { id: instanceId, definition: { id: def.id, version: def.version }, variant: 'default', deviceId, parameters: {}, transform: { position: intent.position, rotation: intent.rotation ?? 0, mirrorX: intent.mirrorX ?? false }, label: '', markings: { showDeviceName: true, showLabel: true, showTerminals: true, terminalLabels: {} } };
        const prefix = { dcSupply: 'G', pushButton: 'S', maintainedSwitch: 'S', selectorAB: 'S', onDelayTimer: 'T', relay: 'K', lamp: 'H' }[def.deviceKind];
        result = apply([...(deviceId ? [{ op: 'device.create' as const, device: defaultDevice(deviceId, name(p, prefix), def.deviceKind) }] : []), { op: 'instance.place', sheetId: s.id, instance }]); selection = [instanceId]; break;
      }
      case 'apply': result = apply(intent.operations); break;
      case 'transform': result = planned(planTransforms(p, intent.transforms)); break;
      case 'undo': result = session.undo(); break;
      case 'redo': result = session.redo(); break;
      case 'delete': result = planned(planDelete(p, intent.ids, intent.policy)); selection = []; break;
      case 'copy': {
        const ids: Record<string, string> = Object.create(null) as Record<string, string>, names: Record<string, string> = Object.create(null) as Record<string, string>;
        for (const old of intent.ids) ids[old] = id();
        for (const i of s.instances.filter(i => intent.ids.includes(i.id))) if (i.deviceId && getDefinition(i.definition.id, i.definition.version, p.modelSet.version)?.role === 'controller' && !Object.hasOwn(ids, i.deviceId)) {
          ids[i.deviceId] = id(); names[i.deviceId] = name(p, p.devices.find(d => d.id === i.deviceId)!.name.replace(/\d+$/, '') || 'D', Object.values(names));
        }
        result = planned(planCopy(p, intent.ids, { ids, deviceNames: names, offset: { x: 80, y: 80 } })); selection = intent.ids.map(old => ids[old]!); break;
      }
      case 'junction': { const node = id(); result = apply([{ op: 'junction.create', sheetId: s.id, junction: { id: node, position: intent.position } }]); selection = [node]; break; }
      case 'annotation': { const node = id(); result = apply([{ op: 'annotation.add', sheetId: s.id, annotation: { id: node, position: intent.position, text: intent.text } }]); selection = [node]; break; }
      case 'correct-annotation-text': {
        if (locked || fileBusy) { result = fail(locked ? 'EDIT_LOCKED' : 'FILE_BUSY'); break; }
        const { basis } = intent;
        if (!annotationBases.has(basis) || !basis.isCurrent()) {
          result = fail('STALE_ANNOTATION_TEXT'); break;
        }
        const corrected = session.correctAnnotationText(s.id, basis.annotationId, intent.text);
        publishEdit = corrected.ok && corrected.value !== p;
        result = corrected; break;
      }
      case 'wire': {
        const a = endpointPosition(s, intent.from, p.modelSet.version), b = endpointPosition(s, intent.to, p.modelSet.version);
        if (!a || !b) { result = fail('MISSING_ENDPOINT'); break; }
        const wireId = id(); result = apply([{ op: 'wire.add', sheetId: s.id, wire: { id: wireId, from: intent.from, to: intent.to, waypoints: a.x === b.x || a.y === b.y ? [] : [{ x: b.x, y: a.y }] } }]); selection = [wireId]; break;
      }
      case 'wire-route':
      case 'wire-straighten': {
        if (locked || fileBusy) { result = fail(locked ? 'EDIT_LOCKED' : 'FILE_BUSY'); break; }
        const { design, routeToken, wireId } = intent;
        if (routeToken !== editAdmission || design !== cached.design || design.projectId !== p.projectId || design.revision !== p.revision ||
            design.formatVersion !== p.formatVersion || design.modelSet.id !== p.modelSet.id || design.modelSet.version !== p.modelSet.version) {
          result = fail('STALE_WIRE_ROUTE'); break;
        }
        const route = intent.kind === 'wire-route' ? straightWireRoute : detouredWireRoute;
        const captured = route(design, wireId), current = route(p, wireId);
        if (!captured || !current || !(['from', 'to'] as const).every(side =>
          sameRouteEndpoint(captured.wire[side], current.wire[side]) && sameRoutePoint(captured[side], current[side])) ||
          !captured.wire.waypoints.every((point, index) => {
            const other = current.wire.waypoints[index];
            return other !== undefined && sameRoutePoint(point, other);
          })) {
          result = fail('STALE_WIRE_ROUTE'); break;
        }
        result = planned(intent.kind === 'wire-route' ? planWireRoute(p, wireId, intent.offset) : planWireStraighten(p, wireId)); break;
      }
      case 'split-wire-gesture':
      case 'split': {
        if (intent.kind === 'split-wire-gesture') {
          if (locked || fileBusy) { result = fail(locked ? 'EDIT_LOCKED' : 'FILE_BUSY'); break; }
          if (intent.routeToken !== editAdmission || intent.design !== cached.design) { result = fail('STALE_WIRE_SPLIT'); break; }
          const live = wireJunctionHit(p, intent.hit.point);
          if (!live || live.wireId !== intent.hit.wireId || live.segment !== intent.hit.segment ||
              !sameRoutePoint(live.point, intent.hit.point)) { result = fail('STALE_WIRE_SPLIT'); break; }
        }
        const { wireId, point } = intent.kind === 'split-wire-gesture' ? intent.hit : intent;
        const junctionId = id(), tailId = id(), split = planSplit(p, wireId, point, junctionId, tailId);
        if (!split.ok) { result = split; break; }
        const ops = [...split.value.operations];
        if (intent.kind === 'split' && intent.from) {
          const a = endpointPosition(s, intent.from, p.modelSet.version), b = intent.point;
          if (!a) { result = fail('MISSING_ENDPOINT'); break; }
          ops.push({ op: 'wire.add', sheetId: s.id, wire: { id: id(), from: intent.from, to: { kind: 'junction', junctionId }, waypoints: a.x === b.x || a.y === b.y ? [] : [{ x: b.x, y: a.y }] } });
        }
        result = apply(ops); selection = [junctionId]; break;
      }
      case 'detach': result = planned(planDetach(p, intent.wireId, intent.side)); break;
      case 'join': result = planned(planJoin(p, intent.wireId, intent.side, intent.endpoint)); break;
      case 'relocate': {
        const replacement = id(), r = planRelocateJunctions(p, { [intent.id]: { id: replacement, position: intent.position } });
        result = r.ok ? session.apply(r.value.batch) : r;
        if (r.ok) selection = [r.value.junctionMapping[intent.id]!]; break;
      }
    }
    if (result.ok && publishEdit) publish();
    return { ok: result.ok, diagnostics: result.diagnostics, ...(result.ok && selection ? { selection } : {}) };
  }
  const client: EditorClient = {
    run: () => {
      if (locked || fileBusy) return Promise.reject(new Error('Stop/finish file action before Run'));
      locked = true; editAdmission = Symbol(); const ticket = ++runTicket;
      // Ordinary authoring already queued still drains; captured drafts are fenced at execution.
      const next = queue.then(() => { if (ticket !== runTicket) return; controller.start(session.design(), document); });
      queue = next.then(() => undefined, () => undefined); return next;
    },
    control: (command: Exclude<Command, { kind: 'start' }>) => controller.command(command),
    stop: (reset = false) => { ++runTicket; controller.stop(reset); },
    runtimeError: () => runtime.error,
    getSnapshot: () => cached, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    fileTransaction: <T,>(action: (port: FileTransaction) => Promise<T>): Promise<T> => {
      if (fileBusy) return Promise.reject(new Error('Another file transaction is busy'));
      fileBusy = true; editAdmission = Symbol();
      const next = queue.then(async () => {
        let active = true;
        const check = () => { if (!active) throw new Error('Expired file transaction'); };
        try { return await action(Object.freeze({ design: () => { check(); return session.design(); }, confirmSaved: () => { check(); session.markSaved(); publish(); }, replace: (project?: Project) => {
          check(); if (locked) throw new Error('Stop before replacing design');
          const candidate = project ? { ok: true as const, value: project } : createBrowserProject(id);
          if (!candidate.ok) throw new Error('Invalid blank project');
          const checked = createSession(candidate.value); if (!checked.ok) throw new Error('Invalid replacement project');
          session = checked.value; document++; ++runTicket; controller.stop(true); publish();
        } })); } finally { active = false; }
      }).finally(() => { fileBusy = false; });
      queue = next.then(() => undefined, () => undefined); return next;
    },
    dispatch: (intent: Intent) => {
      if (locked || fileBusy) return Promise.resolve({ ok: false, diagnostics: [diagnostic(locked ? 'EDIT_LOCKED' : 'FILE_BUSY')] });
      const next = queue.then(() => execute(intent)); queue = next.then(() => undefined, () => undefined); return next;
    },
    inspect: () => { const r = serializeProject(session.design()); return r.ok ? r.value : r.diagnostics.map(d => d.code).join('\n'); },
    preflight: () => runReadiness(session.design())
  };
  Object.defineProperties(client, {
    [wireRouteBasis]: { value: (): WireRouteBasis | null => locked || fileBusy ? null : { design: cached.design, routeToken: editAdmission } },
    [annotationTextBasis]: { value: (annotationId: string): AnnotationTextBasis | null => {
      if (locked || fileBusy || !cached.design.sheets[0]!.annotations.some(a => a.id === annotationId)) return null;
      const design = cached.design, admission = editAdmission;
      const basis = Object.freeze({ design, annotationId, isCurrent: () => !locked && !fileBusy && design === cached.design && admission === editAdmission });
      annotationBases.add(basis);
      return basis;
    } },
  });
  return Object.freeze(client);
}
