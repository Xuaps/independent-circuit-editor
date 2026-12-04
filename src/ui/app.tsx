import { circuitViewport } from './editor/viewport';
import { useActuation } from './simulation/actuation';
import { projectGlyph } from './simulation/presentation';
import { SimulationPanel, SimulationControls } from './simulation/panel';
import { terminalKey } from '../core/compiler';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { definitionsFor, getDefinition, isTimedContact, maintainedSwitchId, selectorContactId, selectorControllerId, timedContactId, timedNcContactId, timerCoilId, type DefinitionId } from '../core/catalog';
import { endpointPosition } from '../core/domain/geometry';
import type { Endpoint, Instance, Operation, Point, Transform } from '../core/domain/types';
import { createLocalClient, type EditorClient, type Intent } from './editor/application';
import { Glyph } from './editor/glyph';
import { FilePanel } from './files/panel';
import { DesignScene, presentationText } from './export/design';
import { useCallback, useLayoutEffect, useMemo } from 'react';
import { detouredWireRoute, planWireRoute, straightWireRoute } from '../core/editor/planners';
import { wireRouteBasis } from './editor/application';
import { wireJunctionHit } from './editor/wire-junction';
import './styles/editor.css';

const titles: Record<string, string> = { 'core.dc.supply': 'DC source', 'core.pushbutton.no': 'NO pushbutton', 'core.pushbutton.nc': 'NC pushbutton (Stop)', 'core.relay.coil': 'Relay coil', 'core.relay.contact.no': 'Relay NO contact', 'core.relay.contact.nc': 'Relay NC contact', 'core.lamp': 'Lamp', [maintainedSwitchId]: 'Maintained ON/OFF switch (SPST)', [selectorControllerId]: 'A/B selector (controller)', [selectorContactId]: 'Linked selector contact (2 terminals)', [timerCoilId]: 'On-delay timer coil (fixed 1 virtual second)', [timedContactId]: 'Timed NO contact (link to timer)', [timedNcContactId]: 'Timed NC contact (link to timer)' };
const partFamilies = {
  power: 'Power & lamps', switches: 'Switches & buttons', relays: 'Relays', selectors: 'A/B selection', timers: 'Timers',
} as const;
type FamilyId = keyof typeof partFamilies;
const familyForPart: Record<DefinitionId, FamilyId> = {
  'core.dc.supply': 'power', 'core.lamp': 'power',
  'core.pushbutton.no': 'switches', 'core.pushbutton.nc': 'switches', [maintainedSwitchId]: 'switches',
  'core.relay.coil': 'relays', 'core.relay.contact.no': 'relays', 'core.relay.contact.nc': 'relays',
  [selectorControllerId]: 'selectors', [selectorContactId]: 'selectors',
  [timerCoilId]: 'timers', [timedContactId]: 'timers', [timedNcContactId]: 'timers',
};
const profileNames = { 1: 'Core v1 · 7 parts', 2: 'Expanded v2 · includes maintained switch', 3: 'Expanded v3 · includes A/B selector', 4: 'Expanded v4 · includes fixed on-delay timer', 5: 'Expanded v5 · includes Timed NC contact' } as const;
const snap = (n: number) => Math.max(-999900, Math.min(999900, Math.round(n / 10) * 10));
type QuarterTurn = -90 | 90;
const rotateQuarterTurn = (rotation: Transform['rotation'], delta: QuarterTurn) => ((rotation + delta + 360) % 360) as Transform['rotation'];
const keyOf = (e: Endpoint) => e.kind === 'port' ? `${e.instanceId}/${e.portId}` : e.kind === 'junction' ? e.junctionId : `dangling:${e.position.x},${e.position.y}`;
function number(data: FormData, key: string) { return Number(data.get(key)); }
function form(event: FormEvent<HTMLFormElement>) { event.preventDefault(); return new FormData(event.currentTarget); }

type WireRouteDraft = Omit<Extract<Intent, { kind: 'wire-route' }>, 'kind'>;
const wireRouteGrid = 10;
type JunctionPress = {
  intent: Extract<Intent, { kind: 'split-wire-gesture' }>;
  transform: readonly number[];
  pointerId: number;
  screen: Point;
};
function sameJunctionLeg(a: JunctionPress, b: JunctionPress) {
  return a.pointerId === b.pointerId && a.intent.design === b.intent.design && a.intent.routeToken === b.intent.routeToken &&
    a.intent.hit.wireId === b.intent.hit.wireId && a.intent.hit.segment === b.intent.hit.segment &&
    a.transform.every((value, i) => value === b.transform[i]);
}

export function App({ client: supplied }: { client?: EditorClient }) {
  const [client] = useState(() => supplied ?? createLocalClient());
  const [fileBusy, setFileBusy] = useState(false);
  const [pageDimensionsReplacementEpoch, setPageDimensionsReplacementEpoch] = useState(0);
  const view = useSyncExternalStore(client.subscribe, client.getSnapshot), project = view.design, sheet = project.sheets[0]!;
  const pageWidthInput = useRef<HTMLInputElement>(null), pageHeightInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    // Reseed the uncontrolled form without replacing the input that may still own focus.
    if (pageWidthInput.current) pageWidthInput.current.value = String(sheet.page.width);
    if (pageHeightInput.current) pageHeightInput.current.value = String(sheet.page.height);
  }, [pageDimensionsReplacementEpoch, sheet.id, sheet.page.width, sheet.page.height]);
  const actuation = useActuation(client, view);
  const [selection, setSelection] = useState<string[]>([]), [tool, setTool] = useState('select'), [search, setSearch] = useState('');
  const [familyId, setFamilyId] = useState<FamilyId>('power');
  const searchInput = useRef<HTMLInputElement>(null), drawingRegion = useRef<HTMLElement>(null);
  const profile = project.modelSet.version, placement = getDefinition(tool, 1, profile);
  const parts = definitionsFor(profile);
  const families = (Object.keys(partFamilies) as FamilyId[]).map(id => ({ id, label: partFamilies[id], definitions: parts.filter(d => familyForPart[d.id] === id) }))
    .filter(family => family.definitions.length > 0);
  const openFamily = families.find(family => family.id === familyId) ?? families[0];
  const query = search.trim().toLowerCase();
  const collapseSearchBoundaries = (text: string) => text.replace(/[-/\s]+/g, ' ').trim();
  const labelQuery = collapseSearchBoundaries(query);
  const matchesPart = (id: string) => `${titles[id]} ${id}`.toLowerCase().includes(query)
    || (labelQuery !== '' && collapseSearchBoundaries((titles[id] ?? '').toLowerCase()).includes(labelQuery));
  const matches = query ? parts.filter(d => matchesPart(d.id)) : [];
  const missingSwitch = profile === 1 && query && matchesPart(maintainedSwitchId);
  const missingSelector = profile < 3 && query && (matchesPart(selectorControllerId) || matchesPart(selectorContactId));
  const missingTimer = profile < 4 && query && (matchesPart(timerCoilId) || matchesPart(timedContactId));
  const missingTimedNc = profile < 5 && query && matchesPart(timedNcContactId);
  const [position, setPosition] = useState<Point>({ x: 100, y: 100 }), [wireStart, setWireStart] = useState<Endpoint | null>(null);
  const [notice, setNotice] = useState('Blank project. Choose a palette item, then place on canvas or use Place at coordinates.'), [issues, setIssues] = useState<readonly import('../core/domain/types').Diagnostic[]>([]);
  const [inspect, setInspect] = useState(false), [annotation, setAnnotation] = useState('Note');
  const [placementRotation, setPlacementRotation] = useState<Transform['rotation']>(0), [placementMirror, setPlacementMirror] = useState(false);
  const [viewport, setViewport] = useState({ x: 0, y: 0, width: 1000, height: 800 });
  const [dragPreview, setDragPreview] = useState<Point | null>(null);
  const drag = useRef<{ id: string; pointerId: number; start: Point; original: Point } | null>(null), svg = useRef<SVGSVGElement>(null);
  useEffect(() => { if (view.mode !== 'Editing') { drag.current = null; setDragPreview(null); setTool('select'); setWireStart(null); } }, [view.mode]);
  const current = sheet.instances.find(i => i.id === selection[0]), selectedWire = sheet.wires.find(w => w.id === selection[0]), junction = sheet.junctions.find(j => j.id === selection[0]);
  const selectedAnnotation = sheet.annotations.find(a => a.id === selection[0]);
  const [routeDraft, setRouteDraft] = useState<WireRouteDraft | null>(null);
  const [staleRoute, setStaleRoute] = useState<Pick<WireRouteDraft, 'design' | 'wireId'> | null>(null);
  const routeDrag = useRef<{ pointerId: number; start: number; offset: number } | null>(null);
  const routeEdit = useRef<HTMLButtonElement>(null), routeMove = useRef<HTMLButtonElement>(null), wireHeading = useRef<HTMLHeadingElement>(null);
  const routeControls = useRef<HTMLElement>(null);
  const pendingDetourRemovals = useRef(new Set<Extract<Intent, { kind: 'wire-straighten' }>>());
  const junctionGesture = useRef<{ down?: JunctionPress; up?: JunctionPress; first?: JunctionPress; second?: JunctionPress }>({});
  const clearJunctionGesture = useCallback(() => { junctionGesture.current = {}; }, []);
  useLayoutEffect(clearJunctionGesture, [clearJunctionGesture, tool, wireStart, project, viewport, routeDraft, fileBusy, view.mode]);
  const singleWireForRoute = client[wireRouteBasis] && view.mode === 'Editing' && !fileBusy && selection.length === 1 ? selectedWire : undefined;
  const routeCandidate = singleWireForRoute ? straightWireRoute(project, singleWireForRoute.id) : undefined;
  const detourCandidate = singleWireForRoute ? detouredWireRoute(project, singleWireForRoute.id) : undefined;
  const routeControlCandidate = routeCandidate ?? detourCandidate;
  // Keep same-wire controls mounted until layout cleanup can check focus, even if Undo restores a detour.
  const routePanel = routeControlCandidate && routeDraft?.wireId === routeControlCandidate.wire.id ? routeDraft : null;
  const activeRoute = routeCandidate && tool === 'select' && routePanel?.design === project ? routePanel : null;
  const routePlan = useMemo(() => routePanel?.offset ? planWireRoute(routePanel.design, routePanel.wireId, routePanel.offset) : null, [routePanel]);
  const routeOp = routePlan?.ok ? routePlan.value.operations[0] : undefined;
  const routeWaypoints = routeOp?.op === 'wire.replace' ? routeOp.waypoints : undefined;
  const routePoints = activeRoute && routeCandidate && routeWaypoints ? [routeCandidate.from, ...routeWaypoints, routeCandidate.to] : undefined;
  const routeOutsideView = routePoints?.some(p => p.x < viewport.x || p.x > viewport.x + viewport.width || p.y < viewport.y || p.y > viewport.y + viewport.height);
  const releaseRouteDrag = useCallback(() => {
    const pointer = routeDrag.current?.pointerId;
    routeDrag.current = null;
    if (pointer !== undefined && svg.current?.hasPointerCapture(pointer)) svg.current.releasePointerCapture(pointer);
  }, []);
  const discardRoute = useCallback(() => { releaseRouteDrag(); setRouteDraft(null); }, [releaseRouteDrag]);
  const lockFiles = useCallback((busy: boolean) => { if (busy) discardRoute(); setFileBusy(busy); }, [discardRoute]);
  const draftRouteToken = routeDraft?.routeToken;
  useEffect(() => {
    if (!draftRouteToken) return;
    const check = () => { if (client[wireRouteBasis]?.()?.routeToken !== draftRouteToken) discardRoute(); };
    check();
    return client.subscribe(check);
  }, [client, discardRoute, draftRouteToken]);
  useLayoutEffect(() => {
    if (routeDraft && !activeRoute) {
      if (routePanel) {
        const controls = routeControls.current;
        if (controls?.contains(controls.ownerDocument.activeElement)) routeEdit.current?.focus({ preventScroll: true });
        if (routeDraft.design !== project) setStaleRoute({ design: project, wireId: routeDraft.wireId });
      }
      discardRoute();
    }
  }, [activeRoute, discardRoute, project, routeDraft, routePanel]);
  const preflight = client.preflight();
  const faultedWithoutRuntime = view.mode === 'Faulted' && !view.runtime;
  const missingDcSource = faultedWithoutRuntime && preflight.some(d => d.code === 'SOURCE_COUNT')
    && !sheet.instances.some(i => i.definition.id === 'core.dc.supply');
  const unboundIds = faultedWithoutRuntime
    ? new Set(preflight.filter(d => d.code === 'UNBOUND_INSTANCE').flatMap(d => d.objectIds)) : null;
  const unassignedContacts = (definitions: readonly string[]) => unboundIds?.size ? sheet.instances.filter(i =>
    unboundIds.has(i.id) && i.deviceId === null && definitions.includes(i.definition.id),
  ).map(i => ({
    id: i.id,
    label: `${titles[i.definition.id]}${i.label ? ` · ${i.label}` : ''} (${i.transform.position.x}, ${i.transform.position.y})`,
  })) : [];
  const unassignedRelayContacts = unassignedContacts(['core.relay.contact.no', 'core.relay.contact.nc']);
  const unassignedSelectorContacts = unassignedContacts([selectorContactId]);
  const unassignedTimers = unassignedContacts([timerCoilId, timedContactId, timedNcContactId]);
  const timerOwnerIssues = faultedWithoutRuntime ? preflight.flatMap(d => {
    if (d.code !== 'MISSING_CONTROLLER' && d.code !== 'DUPLICATE_CONTROLLER') return [];
    const device = project.devices.find(o => o.id === d.objectIds[0] && o.kind === 'onDelayTimer');
    return device ? [{ name: device.name, missing: d.code === 'MISSING_CONTROLLER' }] : [];
  }) : [];
  const endpoints: { value: string; label: string; endpoint: Endpoint }[] = [
    ...sheet.instances.flatMap(i => getDefinition(i.definition.id, i.definition.version, project.modelSet.version)!.ports.map(p => ({ value: `${i.id}/${p.id}`, label: `${project.devices.find(d => d.id === i.deviceId)?.name ?? 'Unassigned'} ${titles[i.definition.id]} ${p.defaultMarking} (${p.id}) [${i.id.slice(-6)}]`, endpoint: { kind: 'port' as const, instanceId: i.id, portId: p.id } }))),
    ...sheet.junctions.map((j, n) => ({ value: j.id, label: `Junction ${n + 1} (${j.position.x},${j.position.y})`, endpoint: { kind: 'junction' as const, junctionId: j.id } }))
  ];
  async function send(intent: Intent) {
    const result = await client.dispatch(intent); setIssues(result.diagnostics);
    if (result.ok) { if (result.selection) setSelection([...result.selection]); setNotice('Edit applied as one undo transaction.'); }
    else setNotice('Edit rejected; design and history preserved. See diagnostics.');
    return result.ok;
  }
  function cancel() { clearJunctionGesture(); discardRoute(); const pointer = drag.current?.pointerId; drag.current = null; if (pointer !== undefined && svg.current?.hasPointerCapture(pointer)) svg.current.releasePointerCapture(pointer); setTool('select'); setWireStart(null); setPlacementRotation(0); setPlacementMirror(false); drag.current = null; setDragPreview(null); setNotice('Gesture cancelled. No design change.'); }
  function select(id: string, multi = false) { setTool('select'); setWireStart(null); setSelection(old => multi ? old.includes(id) ? old.filter(x => x !== id) : [...old, id] : [id]); }
  function drawingPoint(event: { clientX: number; clientY: number }): Point | undefined {
    const matrix = svg.current?.getScreenCTM();
    return matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : undefined;
  }
  function world(event: { clientX: number; clientY: number }): Point {
    const p = drawingPoint(event); return p ? { x: snap(p.x), y: snap(p.y) } : position;
  }
  function beginRoute() {
    if (!routeCandidate) return;
    if (activeRoute) { routeMove.current?.focus(); return; }
    const basis = client[wireRouteBasis]?.();
    if (!basis || basis.design !== project) return;
    setTool('select'); setWireStart(null); setStaleRoute(null);
    setRouteDraft({ ...basis, wireId: routeCandidate.wire.id, offset: 0 });
  }
  async function removeDetour() {
    if (!detourCandidate || client.getSnapshot().mode !== 'Editing') return;
    const basis = client[wireRouteBasis]?.();
    if (!basis || basis.design !== project) return;
    const wireId = detourCandidate.wire.id;
    const pending = pendingDetourRemovals.current;
    for (const request of pending) {
      if (request.wireId === wireId && request.design === basis.design && request.routeToken === basis.routeToken) return;
    }
    const request = { kind: 'wire-straighten' as const, wireId, ...basis };
    pending.add(request);
    try {
      const result = await client.dispatch(request);
      setIssues(result.diagnostics);
      setNotice(result.ok ? 'Detour removed. Endpoints unchanged. Undo restores the detour.' : 'No detour was removed. Design and history preserved.');
    } finally {
      pending.delete(request);
    }
  }
  function cancelRoute() {
    discardRoute(); routeEdit.current?.focus(); setNotice('Route preview discarded. No route change was applied.');
  }
  async function applyRoute() {
    if (!activeRoute || !routeWaypoints) return;
    discardRoute(); wireHeading.current?.focus();
    const result = await client.dispatch({ kind: 'wire-route', ...activeRoute });
    setIssues(result.diagnostics);
    setNotice(result.ok ? 'Wire route updated. Connections unchanged.' : 'No route change was applied. Start a new preview if the wire is still eligible.');
  }
  function moveRouteBy(delta: number) {
    if (!activeRoute) return;
    setRouteDraft(draft => draft && { ...draft, offset: draft.offset + delta });
  }
  function startRouteDrag(event: ReactPointerEvent<SVGGElement>) {
    if (!activeRoute || !routeCandidate || event.button !== 0 || routeDrag.current) return;
    const point = drawingPoint(event); if (!point) return;
    event.preventDefault(); event.stopPropagation();
    routeDrag.current = { pointerId: event.pointerId, start: point[routeCandidate.axis], offset: routeWaypoints ? activeRoute.offset : 0 };
    svg.current?.focus({ preventScroll: true }); svg.current?.setPointerCapture(event.pointerId);
  }
  function previewRouteDrag(event: ReactPointerEvent<SVGSVGElement>) {
    const capture = routeDrag.current;
    if (!capture || capture.pointerId !== event.pointerId) return false;
    const point = drawingPoint(event);
    if (activeRoute && routeCandidate && point) {
      const offset = capture.offset + Math.round((point[routeCandidate.axis] - capture.start) / wireRouteGrid) * wireRouteGrid;
      setRouteDraft(draft => draft && draft.offset !== offset ? { ...draft, offset } : draft);
    }
    return true;
  }
  async function place(point: Point) {
    let intent: Intent;
    if (placement) intent = { kind: 'place', definition: tool, position: point, rotation: placementRotation, mirrorX: placementMirror };
    else if (tool === 'junction') intent = { kind: 'junction', position: point };
    else if (tool === 'text') intent = { kind: 'annotation', position: point, text: annotation };
    else if (tool === 'wire' && wireStart) intent = { kind: 'wire', from: wireStart, to: { kind: 'dangling', position: point } };
    else return;
    if (await send(intent)) { setWireStart(null); }
  }
  function terminal(endpoint: Endpoint) {
    if (view.mode !== 'Editing') return;
    if (!wireStart) { setWireStart(endpoint); setTool('wire'); setNotice('Wire start selected. Choose another explicit terminal/junction or a dangling point.'); }
    else { void send({ kind: 'wire', from: wireStart, to: endpoint }).then(ok => { if (ok) { setWireStart(null); setTool('wire'); } }); }
  }
  function transformSelection({ rotationDelta, mirror = false, positionDelta }: { rotationDelta?: QuarterTurn; mirror?: boolean; positionDelta?: Point }) {
    if (!selection.length || selection.some(id => !sheet.instances.some(i => i.id === id))) { setNotice('Normal transforms support symbol-only selections. Use explicit Replace junction for junction relocation; annotations cannot move.'); return; }
    const transforms: Record<string, Transform> = Object.create(null) as Record<string, Transform>;
    for (const i of sheet.instances.filter(i => selection.includes(i.id))) transforms[i.id] = {
      position: positionDelta ? { x: i.transform.position.x + positionDelta.x, y: i.transform.position.y + positionDelta.y } : i.transform.position,
      rotation: rotationDelta === undefined ? i.transform.rotation : rotateQuarterTurn(i.transform.rotation, rotationDelta),
      mirrorX: mirror ? !i.transform.mirrorX : i.transform.mirrorX,
    };
    void send({ kind: 'transform', transforms });
  }
  function mirrorX() {
    if (placement) setPlacementMirror(m => !m);
    else transformSelection({ mirror: true });
  }
  function remove() {
    if (!selection.length) return;
    if (window.confirm('Remove selected objects? Incident wire ends will become explicitly dangling. Devices are removed only when selected in the device list.')) void send({ kind: 'delete', ids: selection, policy: 'detach' });
  }
  function junctionPress(event: ReactMouseEvent<SVGSVGElement>, pointerId: number): JunctionPress | undefined {
    if (!event.isTrusted || event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
        tool !== 'select' || wireStart || routeDraft || routeDrag.current || drag.current ||
        pendingDetourRemovals.current.size || fileBusy || view.mode !== 'Editing') return;
    if (!(event.target instanceof SVGPolylineElement)) return;
    const targetWire = event.target.closest('[data-wire]')?.getAttribute('data-wire');
    const basis = client[wireRouteBasis]?.(), matrix = svg.current?.getScreenCTM();
    if (!targetWire || !basis || basis.design !== project || !matrix) return;
    const screen = { x: event.clientX, y: event.clientY };
    const hit = wireJunctionHit(project, new DOMPoint(screen.x, screen.y).matrixTransform(matrix.inverse()));
    if (!hit || hit.wireId !== targetWire) return;
    return { intent: { kind: 'split-wire-gesture', ...basis, hit }, pointerId, screen,
      transform: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f] };
  }
  function junctionDown(event: ReactPointerEvent<SVGSVGElement>) {
    // Capture before the wire's ordinary select() resets an armed tool or wire start.
    const { first } = junctionGesture.current;
    clearJunctionGesture();
    if (!event.isPrimary || event.pointerType !== 'mouse' || event.buttons !== 1) return;
    const down = junctionPress(event, event.pointerId);
    if (!down) return;
    junctionGesture.current = { down, ...(first && sameJunctionLeg(first, down) ? { first } : {}) };
  }
  function junctionMoved(event: ReactPointerEvent<SVGSVGElement>) {
    const { down } = junctionGesture.current;
    if (down && (event.pointerId !== down.pointerId ||
        Math.hypot(event.clientX - down.screen.x, event.clientY - down.screen.y) > 3)) clearJunctionGesture();
  }
  function junctionUp(event: ReactPointerEvent<SVGSVGElement>) {
    junctionMoved(event);
    const { down, first } = junctionGesture.current;
    clearJunctionGesture();
    if (!down || !event.isPrimary || event.pointerType !== 'mouse') return;
    const up = junctionPress(event, event.pointerId);
    if (up && sameJunctionLeg(down, up)) junctionGesture.current = { up, ...(first ? { first } : {}) };
  }
  function junctionClick(event: ReactMouseEvent<SVGSVGElement>) {
    const { up, first } = junctionGesture.current;
    clearJunctionGesture();
    if (!up) return;
    const click = junctionPress(event, up.pointerId);
    if (!click || !sameJunctionLeg(up, click)) return;
    if (event.detail === 1) junctionGesture.current = { first: click };
    else if (event.detail === 2 && first && sameJunctionLeg(first, click)) junctionGesture.current = { second: click };
  }
  function junctionDoubleClick(event: ReactMouseEvent<SVGSVGElement>) {
    const { second } = junctionGesture.current;
    clearJunctionGesture(); // One native sequence can dispatch at most one edit.
    if (!second || event.detail !== 2) return;
    const final = junctionPress(event, second.pointerId);
    if (!final || !sameJunctionLeg(second, final)) return;
    svg.current?.focus({ preventScroll: true });
    void send(final.intent);
  }
  function pointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (view.mode !== 'Editing' || event.button !== 0) return;
    const point = world(event); setPosition(point);
    if (tool !== 'select') { void place(point); return; }
    setSelection([]);
  }
  function startDrag(event: ReactPointerEvent<SVGGElement>, instance: Instance) {
    if (view.mode !== 'Editing' || tool !== 'select') return;
    event.preventDefault(); event.stopPropagation(); select(instance.id, event.shiftKey);
    if (event.button === 0) svg.current?.focus({ preventScroll: true });
    if (event.shiftKey) return;
    drag.current = { id: instance.id, pointerId: event.pointerId, start: world(event), original: instance.transform.position };
    svg.current?.setPointerCapture(event.pointerId);
  }
  function pointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    if (previewRouteDrag(event)) return;
    const point = world(event); setPosition(point);
    const d = drag.current;
    if (d?.pointerId === event.pointerId) setDragPreview({ x: d.original.x + point.x - d.start.x, y: d.original.y + point.y - d.start.y });
  }
  function pointerUp(event: ReactPointerEvent<SVGSVGElement>) {
    if (previewRouteDrag(event)) { releaseRouteDrag(); return; }
    const d = drag.current;
    if (d?.pointerId !== event.pointerId) return;
    drag.current = null; setDragPreview(null);
    const point = world(event), i = sheet.instances.find(i => i.id === d.id)!;
    const next = { x: d.original.x + point.x - d.start.x, y: d.original.y + point.y - d.start.y };
    if (next.x !== d.original.x || next.y !== d.original.y) void send({ kind: 'transform', transforms: { [i.id]: { ...i.transform, position: next } } });
  }
  function fitCircuit() {
    const fitted = circuitViewport(project);
    if (!routePoints) { setViewport(fitted); return; }
    const margin = 24;
    const x = Math.min(fitted.x, ...routePoints.map(p => p.x - margin));
    const y = Math.min(fitted.y, ...routePoints.map(p => p.y - margin));
    const right = Math.max(fitted.x + fitted.width, ...routePoints.map(p => p.x + margin));
    const bottom = Math.max(fitted.y + fitted.height, ...routePoints.map(p => p.y + margin));
    setViewport({ x, y, width: right - x, height: bottom - y });
  }
  function endpointSelect(value: string) { return endpoints.find(e => e.value === value)?.endpoint; }
  const connected = (id: string, port: string) => sheet.wires.filter(w => [w.from, w.to].some(e => e.kind === 'port' && e.instanceId === id && e.portId === port)).length;

  const projected = drag.current && dragPreview ? { ...project, sheets: project.sheets.map(s => ({ ...s, instances: s.instances.map(i => i.id === drag.current?.id ? { ...i, transform: { ...i.transform, position: dragPreview } } : i) })) } : project;
  const routeHandle = activeRoute && routeCandidate ? {
    x: (routeCandidate.from.x + routeCandidate.to.x) / 2 + (routeCandidate.axis === 'x' && routeWaypoints ? activeRoute.offset : 0),
    y: (routeCandidate.from.y + routeCandidate.to.y) / 2 + (routeCandidate.axis === 'y' && routeWaypoints ? activeRoute.offset : 0),
    horizontal: routeCandidate.axis === 'y',
  } : null;
  const partButtons = (definitions: typeof parts) => <div className="palette">{definitions.map(d => <button key={d.id} aria-pressed={tool === d.id} onClick={() => {
    if (fileBusy || view.mode !== 'Editing') return;
    setTool(d.id); setWireStart(null); setPlacementRotation(0); setPlacementMirror(false);
    setNotice(`Place ${titles[d.id]}. Pointer or coordinates; Escape cancels.`);
    // The region is not the canvas keyboard target: a repeating Enter must not place a part.
    drawingRegion.current?.focus();
  }}><svg viewBox="-36 -36 72 72" aria-hidden="true"><Glyph instance={{ definition: d }} profile={profile}/></svg><span>{titles[d.id]}</span></button>)}</div>;

  return <main className="app-shell" onKeyDown={event => {
    clearJunctionGesture();
    if (fileBusy || view.mode !== 'Editing') return;
    if (event.key === 'Escape' && activeRoute) { event.preventDefault(); cancelRoute(); return; }
    const target = event.target as HTMLElement;
    if (target.closest('input,textarea,select,[contenteditable="true"]')) return;
    if (event.key === 'Escape') { event.preventDefault(); cancel(); }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); void send({ kind: event.shiftKey ? 'redo' : 'undo' }); }
    else if (target.closest('[data-canvas]')) {
      if (event.key.toLowerCase() === 'r') {
        event.preventDefault();
        if (placement) setPlacementRotation(r => rotateQuarterTurn(r, 90));
        else transformSelection({ rotationDelta: 90 });
      }
      else if (event.key === 'Delete') { event.preventDefault(); remove(); }
      else if (event.key.toLowerCase() === 'v') cancel();
      else if (event.key.toLowerCase() === 'w') { setTool('wire'); setNotice('Choose a terminal using the terminal list or canvas.'); }
      else if (event.key === 'Enter' && tool !== 'select') { event.preventDefault(); void place(position); }
      else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); setPosition(p => ({ x: snap(p.x + (event.key === 'ArrowRight' ? 10 : event.key === 'ArrowLeft' ? -10 : 0)), y: snap(p.y + (event.key === 'ArrowDown' ? 10 : event.key === 'ArrowUp' ? -10 : 0)) })); }
    }
  }}>
    <header className="project-bar">
      <div className="project-identity"><h1>Independent Circuit Editor</h1><strong>{project.title}</strong><p>{profileNames[profile]}</p>{profile < 5 && <p className="muted">Older profile · supported in this release; no conversion.</p>}<p data-testid="design-status">{view.dirty ? 'Unsaved changes' : 'Content baseline unchanged'} · revision {project.revision}</p></div>
      <nav className="section-links" aria-label="Editor sections"><a href="#build">Build</a><a href="#drawing">Drawing</a><a href="#inspector">Inspector</a></nav>
      <FilePanel client={client} lock={lockFiles} replaced={() => { cancel(); setSelection([]); setIssues([]); setViewport(circuitViewport(client.getSnapshot().design)); setPageDimensionsReplacementEpoch(epoch => epoch + 1); }}/>
      <SimulationControls client={client} view={view} busy={fileBusy} actuation={actuation}/>
    </header>
    <div className="workspace authoring" inert={fileBusy}>
      <aside id="build" className="palette-panel" aria-label="Palette and objects" tabIndex={-1}><fieldset disabled={view.mode !== 'Editing'}>
        <h2>Build</h2>
        <div className="palette-search">
          <label>Find a part<input ref={searchInput} value={search} onChange={e => setSearch(e.target.value)}/></label>
          <button type="button" disabled={!search} onClick={() => { setSearch(''); searchInput.current?.focus(); }}>Clear search</button>
        </div>
        <section className="build-tools" aria-labelledby="build-tools-heading">
          <h3 id="build-tools-heading">Drawing tools</h3>
          <button aria-pressed={tool === 'junction'} onClick={() => setTool('junction')}>Junction tool</button><button aria-pressed={tool === 'text'} onClick={() => setTool('text')}>Text tool</button>
          {tool === 'text' && <label>Annotation text<input value={annotation} onChange={e => setAnnotation(e.target.value)} /></label>}
        </section>
        <div className="object-browser">
          <h3>Objects ({sheet.instances.length} symbols)</h3>
          <details><summary>Object list</summary>
            <p className="muted">Checkboxes add to selection. Symbol and device removal are separate.</p>
            <ul className="objects">{[...sheet.instances, ...sheet.junctions, ...sheet.wires, ...sheet.annotations].map((object, n) => {
              const i = sheet.instances.find(i => i.id === object.id), label = i ? `${project.devices.find(d => d.id === i.deviceId)?.name ?? 'Unassigned'} · ${titles[i.definition.id]}` : sheet.junctions.includes(object as never) ? `Junction ${sheet.junctions.findIndex(j => j.id === object.id) + 1}` : sheet.wires.includes(object as never) ? `Wire ${sheet.wires.findIndex(w => w.id === object.id) + 1}` : `Text ${n + 1}`;
              return <li key={object.id}><input type="checkbox" aria-label={`Select ${label}`} checked={selection.includes(object.id)} onChange={() => select(object.id, true)} /><button aria-pressed={selection.includes(object.id)} onClick={() => select(object.id)}>{label}</button></li>;
            })}</ul>
          </details>
          <details><summary>Shared devices</summary><ul className="objects">{project.devices.map(d => <li key={d.id}><button onClick={() => setSelection(sheet.instances.filter(i => i.deviceId === d.id).map(i => i.id))}>Linked symbols for {d.name}</button><button onClick={() => setSelection([d.id])}>Device {d.name}</button></li>)}</ul></details>
        </div>
        <section className="part-browser" aria-labelledby="parts-heading">
          <h3 id="parts-heading">Parts to place</h3>
          <p className="muted">Choose a part, then place repeatedly.</p>
          <p className="part-search-status muted" aria-live="polite" aria-atomic="true">{query && !matches.length ? 'No matching parts in this profile.' : ''}</p>
          {(missingSwitch || missingSelector || missingTimer || missingTimedNc) && <p className="muted">
            {missingSwitch && 'The maintained switch is available in v2, v3, v4 and v5. '}
            {missingSelector && 'A/B selector parts are available in v3, v4 and v5. '}
            {missingTimer && 'The on-delay timer coil and Timed NO contact are available in v4 and v5. '}
            {missingTimedNc && 'The Timed NC contact is available only in v5. '}
            Choose New for a separate Expanded v5 design. This replaces this tab’s design without converting it.
            Save or verify a downloaded copy of your current design first. Download is not confirmation.
            For unsaved or unconfirmed work, New asks you to Save, Discard, or Cancel.
          </p>}
          {query ? partButtons(matches) : families.map(family => {
            const open = family === openFamily, panelId = `part-family-${family.id}`;
            return <div key={family.id} className="part-family">
              <h4><button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setFamilyId(family.id)}>{family.label}</button></h4>
              <div id={panelId} hidden={!open}>{partButtons(family.definitions)}</div>
            </div>;
          })}
        </section>
      </fieldset></aside>
      <section ref={drawingRegion} id="drawing" className="drawing" aria-label="Drawing workspace" tabIndex={-1}>
        <nav className="canvas-tools" aria-label="Drawing tools">
          <a className="back-to-build" href="#build">Back to Build</a>
          <button aria-pressed={tool === 'select'} onClick={cancel}>Select / Cancel (Escape)</button>
          <button aria-pressed={tool === 'wire'} disabled={view.mode !== 'Editing'} onClick={() => { setTool('wire'); setWireStart(null); setNotice('Wire tool: choose two explicit terminals. Escape cancels.'); }}>Wire (W)</button>
          {view.mode === 'Editing' && placement && <>
            <button disabled={fileBusy} onClick={() => setPlacementRotation(r => rotateQuarterTurn(r, -90))}>Rotate preview left</button>
            <button disabled={fileBusy} onClick={() => setPlacementRotation(r => rotateQuarterTurn(r, 90))}>Rotate preview right</button>
          </>}
          <span className="tool-divider"/>
          <button onClick={() => setViewport(v => ({ ...v, width: Math.max(100, v.width / 1.25), height: Math.max(80, v.height / 1.25) }))}>Zoom in</button>
          <button onClick={() => setViewport(v => ({ ...v, width: Math.min(2000000, v.width * 1.25), height: Math.min(1600000, v.height * 1.25) }))}>Zoom out</button>
          <button onClick={fitCircuit}>Fit circuit</button>
          <span className="tool-hint">{view.mode === 'Editing' ? 'Explicit terminals only' : sheet.instances.some(i => i.definition.id === selectorControllerId) ? 'A/B selectors: see Simulation' : sheet.instances.some(i => i.definition.id === maintainedSwitchId) ? 'Maintained switches: see Simulation' : 'Hold drawn Start / Stop'}</span>
        </nav>
        <svg ref={svg} data-canvas="true" role="img" aria-label="Circuit drawing canvas" tabIndex={0} viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`} onDragStart={event => event.preventDefault()}
          onPointerDownCapture={junctionDown} onPointerMoveCapture={junctionMoved} onPointerUpCapture={junctionUp}
          onClickCapture={junctionClick} onDoubleClickCapture={junctionDoubleClick} onPointerLeave={clearJunctionGesture}
          onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={event => {
          clearJunctionGesture();
          if (routeDrag.current?.pointerId === event.pointerId) cancelRoute();
          else if (drag.current ? drag.current.pointerId === event.pointerId : !activeRoute) cancel();
        }} onLostPointerCapture={event => {
          clearJunctionGesture();
          if (routeDrag.current?.pointerId === event.pointerId) cancelRoute();
          else if (drag.current?.pointerId === event.pointerId) cancel();
        }}>
          <defs><pattern id="grid" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r=".7" fill="#b8c3cb" /></pattern></defs>
          <rect x={viewport.x} y={viewport.y} width={viewport.width} height={viewport.height} fill="url(#grid)"/>
          <rect className="page-outline" width={sheet.page.width} height={sheet.page.height} fill="none" stroke="#7c8790" strokeDasharray="6 5" pointerEvents="none"/>
          <DesignScene project={projected} interaction={{
            wire: (w, drawing) => <g data-wire={w.id} data-potential={view.runtime?.electrical?.nets.find(n => n.wireIds.includes(w.id))?.potential} className={selection.includes(w.id) ? 'selected' : ''} onPointerDown={e => { e.stopPropagation(); select(w.id, e.shiftKey); }}>{drawing}</g>,
            symbol: (i, drawing) => {
              const b = getDefinition(i.definition.id, i.definition.version, project.modelSet.version)!.designer.bounds;
              const operational = (view.mode === 'Running' || view.mode === 'Paused') && getDefinition(i.definition.id, i.definition.version, project.modelSet.version)!.actions.includes('press');
              const state = view.mode !== 'Editing' ? projectGlyph(i, view.runtime) : undefined;
              return <g data-state={view.runtime?.live.filter(o => o.target.kind === 'instance' && o.target.id === i.id).map(o => `${o.observable}:${o.value.quality === 'known' ? o.value.value : o.value.quality}`).join(' ')} data-instance={i.id} role={operational ? 'button' : undefined} aria-label={operational ? `Operate ${project.devices.find(d => d.id === i.deviceId)?.name ?? i.id}` : undefined} tabIndex={operational ? 0 : undefined} className={selection.includes(i.id) ? 'selected' : ''} {...(operational ? actuation.bind<SVGGElement>(i.id, 'canvas') : { onPointerDown: (e: ReactPointerEvent<SVGGElement>) => { if (view.mode !== 'Editing') { e.stopPropagation(); select(i.id); } else startDrag(e, i); } })}><rect x={b.min.x} y={b.min.y} width={b.max.x - b.min.x} height={b.max.y - b.min.y} fill="transparent" stroke={selection.includes(i.id) ? 'currentColor' : 'none'} strokeDasharray="4 2"/>{state ? <Glyph instance={i} profile={profile} state={state}/> : drawing}</g>;
            },
            port: (i, port, drawing) => <g data-potential={view.runtime?.electrical?.nets.find(n => n.nodeIds.includes(terminalKey(i.id, port)))?.potential} onPointerDown={e => { e.stopPropagation(); terminal({ kind: 'port', instanceId: i.id, portId: port }); }}>{drawing}<title>{`${presentationText(project.devices.find(d => d.id === i.deviceId)?.name ?? 'Unassigned')} ${port}: ${connected(i.id, port)} wires`}</title></g>,
            junction: (j, drawing) => <g className={selection.includes(j.id) ? 'selected' : ''} onPointerDown={e => { e.stopPropagation(); if (tool === 'wire') terminal({ kind: 'junction', junctionId: j.id }); else select(j.id, e.shiftKey); }}>{drawing}<title>{`Explicit junction ${j.id}`}</title></g>,
            annotation: (a, drawing) => <g onPointerDown={e => { e.stopPropagation(); select(a.id); }}>{drawing}</g>
          }}/>
          {routeHandle && routeCandidate && <g aria-hidden="true">
            {routePoints && <polyline points={routePoints.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#005ca5" strokeWidth="2.5" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" pointerEvents="none"/>}
            <g transform={`translate(${routeHandle.x} ${routeHandle.y}) rotate(${routeHandle.horizontal ? 0 : 90})`} cursor={routeHandle.horizontal ? 'ns-resize' : 'ew-resize'} onPointerDown={startRouteDrag}>
              <title>Drag the span to move the route preview</title>
              <rect x="-12" y="-5" width="24" height="10" rx="3" fill="white" stroke="#005ca5" strokeWidth="1.5"/>
              <path d="M -5 -2 v 4 M 0 -2 v 4 M 5 -2 v 4" stroke="#005ca5" pointerEvents="none"/>
            </g>
          </g>}
          {tool !== 'select' && <g pointerEvents="none" opacity=".65">{placement && <g transform={`translate(${position.x} ${position.y}) rotate(${placementRotation}) scale(${placementMirror ? -1 : 1} 1)`}><Glyph instance={{ definition: placement }} profile={profile}/></g>}<circle cx={position.x} cy={position.y} r="12" fill="none" stroke="#005ca5"/><path d={`M ${position.x - 18} ${position.y} H ${position.x + 18} M ${position.x} ${position.y - 18} V ${position.y + 18}`} stroke="#005ca5"/>{wireStart && (() => { const a = endpointPosition(sheet, wireStart, profile); return a && <polyline points={`${a.x},${a.y} ${position.x},${a.y} ${position.x},${position.y}`} fill="none" stroke="#005ca5" strokeDasharray="5 3"/>; })()}</g>}
        </svg>

        {!sheet.instances.length && !sheet.annotations.length && !sheet.wires.length && !sheet.junctions.length && <div className="blank-canvas"><strong>Your circuit starts here</strong><p><span>Choose a part in Build.</span><br/>Place repeatedly; Escape returns to Select.</p>{view.mode === 'Editing' && <p>Or explore a working circuit: More files → Load example.</p>}<span>Own-format · ideal 24 V DC</span></div>}
        <div className="drawing-status"><p role="status">{notice}</p><span>Tool: {titles[tool] ?? tool}{placement && ` · ${placementRotation}°${placementMirror ? ' mirrored' : ''}`} · Selected {selection.length}</span></div>
      </section>
      <aside id="inspector" className="inspector-panel" aria-label="Inspector and wiring" tabIndex={-1}>
        <SimulationPanel client={client} view={view} select={setSelection} actuation={actuation} missingDcSource={missingDcSource} unassignedRelayContacts={unassignedRelayContacts} unassignedSelectorContacts={unassignedSelectorContacts} unassignedTimers={unassignedTimers} timerOwnerIssues={timerOwnerIssues}/>
        <fieldset disabled={view.mode !== 'Editing'} className="selection-inspector"><h2>Selection inspector</h2>
        {!selection.length && <div className="selection-hint"><h3>Select a symbol</h3><p>Choose a symbol on the drawing or in Objects to edit its label, binding and presentation.</p><p className="muted">Wire from terminal to terminal. Crossings never join automatically.</p></div>}
        {selection.length > 1 && <p>Multiple selection: transforms support symbols only. Copy supports symbols, wires and junctions. Annotations cannot move/copy.</p>}
        {current && <InstanceInspector key={`${current.id}:${project.revision}`} instance={current} project={project} send={send} select={setSelection}/>}
        {junction && <form onSubmit={e => { const d = form(e); void send({ kind: 'relocate', id: junction.id, position: { x: number(d, 'x'), y: number(d, 'y') } }); }}><p>Junction ID: <code>{junction.id}</code>. Explicit relocation replaces its ID and remaps all incident wire ends. Undo restores the original.</p><label>Junction X<input name="x" type="number" defaultValue={junction.position.x}/></label><label>Junction Y<input name="y" type="number" defaultValue={junction.position.y}/></label><button>Replace junction at position</button></form>}
        {selectedAnnotation && <p>Text: {selectedAnnotation.text}. Annotation movement/update is unavailable; delete and add explicitly if needed.</p>}
        {project.devices.filter(d => selection.includes(d.id)).map(d => <p key={d.id}>Selected shared device {d.name} ({d.id}); deleting it unbinds all symbols rather than removing them.</p>)}
        <details className="wiring-details" open={!!selectedWire}><summary>Explicit wiring</summary><h2>Explicit wiring</h2><p>Terminals stay accessible when markings are hidden. Connected counts refer to stored wire ends.</p>
        <form onSubmit={e => { const d = form(e), from = endpointSelect(String(d.get('from'))), to = endpointSelect(String(d.get('to'))); if (from && to) void send({ kind: 'wire', from, to }); }}>
          <label>Wire from<select name="from">{endpoints.map(e => <option key={e.value} value={e.value}>{e.label}</option>)}</select></label><label>Wire to<select name="to">{endpoints.map(e => <option key={e.value} value={e.value}>{e.label}</option>)}</select></label><button disabled={!endpoints.length}>Connect endpoints</button>
        </form>
        <details><summary>Terminal / junction actions</summary>{endpoints.map(e => <button key={e.value} className="terminal" aria-pressed={!!wireStart && keyOf(wireStart) === e.value} onClick={() => terminal(e.endpoint)}>{e.label}{e.endpoint.kind === 'port' ? ` · ${connected(e.endpoint.instanceId, e.endpoint.portId)} wires` : ' · explicit node'}</button>)}<button disabled={!wireStart} onClick={() => void place(position)}>Finish dangling at cursor</button></details>
        {selectedWire && <section><h3 ref={wireHeading} tabIndex={-1}>Wire {sheet.wires.findIndex(w => w.id === selectedWire.id) + 1}</h3><code>{selectedWire.id}</code><p>From {keyOf(selectedWire.from)} → To {keyOf(selectedWire.to)}</p>
          {/* Rename the same native control for a same-wire route change instead of restoring focus. */}
          {routeControlCandidate && <button key={selectedWire.id} type="button" ref={routeEdit}
            aria-expanded={routeCandidate ? !!activeRoute : undefined}
            onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}
            onClick={detourCandidate ? () => void removeDetour() : beginRoute}>
            {detourCandidate ? 'Remove detour' : 'Edit route'}
          </button>}
          {singleWireForRoute && !routeControlCandidate && <p>{singleWireForRoute.waypoints.length ? 'This route already has a waypoint. Edit route is only available for wires with no waypoints.' : 'Edit route needs a straight span between two distinct, resolved ends: ports, junctions, or dangling ends with coordinates.'}</p>}
          {routeCandidate && !activeRoute && staleRoute?.design === project && staleRoute.wireId === selectedWire.id && <p role="status">Route preview discarded because the design changed. Edit route to start a new preview.</p>}
          {routePanel && routeControlCandidate && <section ref={routeControls} aria-labelledby="wire-route-title">
            <h4 id="wire-route-title">Wire {sheet.wires.findIndex(w => w.id === selectedWire.id) + 1} · route preview</h4>
            <p>Moves the route only. Both endpoints stay where they are. Crossings don’t connect.</p>
            <p>Route preview — not saved</p>
            <button ref={routeMove} autoFocus onClick={() => moveRouteBy(-wireRouteGrid)}>Move preview {routeControlCandidate.axis === 'y' ? 'up' : 'left'}</button>
            <button onClick={() => moveRouteBy(wireRouteGrid)}>Move preview {routeControlCandidate.axis === 'y' ? 'down' : 'right'}</button>
            <p id="wire-route-offset" role="status">{routeWaypoints ? `Offset: ${routePanel.offset} drawing units (${routeControlCandidate.axis.toUpperCase()})` : routePanel.offset ? 'This offset cannot be applied. Move the preview back or cancel.' : 'No offset yet.'}
              {routeOutsideView && <><br/><span>Part of the preview is outside the drawing view. Use Fit circuit to see it.</span></>}
            </p>
            <button onClick={() => void applyRoute()} disabled={!routeWaypoints} aria-describedby="wire-route-offset">Apply route</button>
            <button onClick={cancelRoute}>Cancel</button>
          </section>}
          <form onSubmit={e => { const d = form(e), from = endpointSelect(String(d.get('branch'))); void send({ kind: 'split', wireId: selectedWire.id, point: { x: number(d, 'x'), y: number(d, 'y') }, ...(from ? { from } : {}) }); }}><label>Split X<input name="x" type="number" defaultValue={position.x}/></label><label>Split Y<input name="y" type="number" defaultValue={position.y}/></label><label>Optional branch from terminal<select name="branch"><option value="">Split only</option>{endpoints.map(e => <option key={e.value} value={e.value}>{e.label}</option>)}</select></label><button>Split / join explicitly</button></form>
          <form onSubmit={e => { const d = form(e), endpoint = endpointSelect(String(d.get('endpoint'))); if (endpoint) void send({ kind: 'join', wireId: selectedWire.id, side: d.get('side') as 'from' | 'to', endpoint }); }}><label>Wire end<select name="side"><option>from</option><option>to</option></select></label><label>Join endpoint<select name="endpoint">{endpoints.map(e => <option key={e.value} value={e.value}>{e.label}</option>)}</select></label><button>Join selected wire end</button></form>
          <button onClick={() => void send({ kind: 'detach', wireId: selectedWire.id, side: 'from' })}>Detach from end</button><button onClick={() => void send({ kind: 'detach', wireId: selectedWire.id, side: 'to' })}>Detach to end</button>
        </section>}
        </details><details><summary>Page dimensions</summary><form onSubmit={e => { const d = form(e); void send({ kind: 'apply', operations: [{ op: 'page.replace', sheetId: sheet.id, page: { width: number(d, 'width'), height: number(d, 'height'), unit: 'du' } }] }); }}><label>Page width<input ref={pageWidthInput} name="width" type="number" defaultValue={sheet.page.width}/></label><label>Page height<input ref={pageHeightInput} name="height" type="number" defaultValue={sheet.page.height}/></label><button>Apply page</button></form></details>

        {selection.length > 0 && <fieldset className="selection-actions" disabled={view.mode !== 'Editing'}>
          <button onClick={() => transformSelection({ rotationDelta: -90 })}>Rotate left 90°</button>
          <button onClick={() => transformSelection({ rotationDelta: 90 })}>Rotate right 90°</button>
          <button onClick={mirrorX}>Mirror X</button><button disabled={!selection.length} onClick={() => void send({ kind: 'copy', ids: selection })}>Duplicate independent</button><button disabled={!selection.length} onClick={remove}>Delete selection</button>
        </fieldset>}
        </fieldset>
        <details className="advanced-workspace"><summary>Advanced workspace</summary>
          <h3>Exact placement</h3>
        <fieldset className="coordinates" disabled={view.mode !== 'Editing'}><label>Cursor X<input type="number" step="10" value={position.x} onChange={e => setPosition(p => ({ ...p, x: Number(e.target.value) }))} /></label><label>Cursor Y<input type="number" step="10" value={position.y} onChange={e => setPosition(p => ({ ...p, y: Number(e.target.value) }))} /></label><button disabled={tool === 'select' || tool === 'wire' && !wireStart} onClick={() => void place(position)}>Place at coordinates</button></fieldset>

          <div className="pan-controls" aria-label="Pan controls">{(['left', 'right', 'up', 'down'] as const).map(dir => <button key={dir} onClick={() => setViewport(v => ({ ...v, x: v.x + (dir === 'left' ? -100 : dir === 'right' ? 100 : 0), y: v.y + (dir === 'up' ? -100 : dir === 'down' ? 100 : 0) }))}>Pan {dir}</button>)}</div>
          <button onClick={() => setViewport({ x: -40, y: -40, width: sheet.page.width + 80, height: sheet.page.height + 80 })}>Fit page</button>
          <fieldset disabled={view.mode !== 'Editing'}><button onClick={() => transformSelection({ positionDelta: { x: 10, y: 0 } })}>Move right 10</button></fieldset>
          <details><summary>History and project data</summary><p>History trimmed: {view.history.trimmed}</p><button onClick={() => setInspect(!inspect)}>Inspect project JSON</button>{inspect && <pre data-testid="project-json">{client.inspect()}</pre>}</details>
          <details><summary>Keyboard and scope</summary><p>Canvas V/W, arrows/Enter and Escape; Ctrl/Cmd+Z / Shift+Z. Canvas R rotates the placement preview clockwise while placing a part; otherwise it rotates selected symbols clockwise. Run: hold drawn pushbuttons with pointer, Space or Enter. Ports never actuate. Only applied forms are saved. Editing strokes are not potentials; Run uses the dedicated worker. Independent IEC-style glyphs, not standards certification.</p></details>
        </details>
        <details className="diagnostics" open={issues.length > 0}><summary>Diagnostics / preflight ({issues.length + preflight.length})</summary>{issues.map((d, n) => <p role="alert" key={n}><button onClick={() => setSelection([...d.objectIds])}>{d.code}: {d.message} {d.objectIds.join(', ')}</button></p>)}<p>No electrical solve in preflight.</p>{preflight.map((d, n) => <p key={n}><button onClick={() => setSelection([...d.objectIds])}>{d.code}: {d.message} {d.objectIds.join(', ')}</button></p>)}</details>
      </aside>
    </div>
    <footer className="history-bar"><nav aria-label="History"><button disabled={fileBusy || view.mode !== 'Editing' || !view.history.undoCount} onClick={() => void send({ kind: 'undo' })}>Undo ({view.history.undoCount})</button><button disabled={fileBusy || view.mode !== 'Editing' || !view.history.redoCount} onClick={() => void send({ kind: 'redo' })}>Redo ({view.history.redoCount})</button></nav><span>{view.mode === 'Editing' ? 'DESIGN · applied changes only' : 'LIVE · acknowledged worker state'} · Potential is not current</span>
      <span>Educational simulation · ideal 24 V DC · Not for real electrical installations.</span>
      <span>
        <a href="https://github.com/Xuaps/independent-circuit-editor/issues" target="_blank" rel="noopener noreferrer" aria-describedby="issue-report-note">Report an issue on GitHub</a>{' '}
        <span id="issue-report-note">Posts are public. A GitHub account is needed to post or comment. Your drawing isn’t attached.</span>
      </span>
    </footer>
  </main>;
}

function InstanceInspector({ instance: i, project, send, select }: { instance: Instance; project: import('../core/domain/types').Project; send: (intent: Intent) => Promise<boolean>; select: (ids: string[]) => void }) {
  const def = getDefinition(i.definition.id, i.definition.version, project.modelSet.version)!, device = project.devices.find(d => d.id === i.deviceId);
  return <><h3 className="selected-name">{device?.name ?? 'Unassigned'}{i.label ? ` · ${i.label}` : ''}</h3><p className="muted">{titles[i.definition.id]} · selected symbol</p><details><summary>Technical identity</summary><p>Instance ID: <code>{i.id}</code></p><p>Device ID: <code>{i.deviceId ?? 'Unassigned (blocks Run)'}</code></p></details>
    <form onSubmit={e => { const d = form(e); void send({ kind: 'apply', operations: [{ op: 'instance.bind', instanceId: i.id, deviceId: String(d.get('device')) || null }] }); }}><label>Bound device<select name="device" defaultValue={i.deviceId ?? ''}><option value="">Unassigned</option>{project.devices.filter(d => d.kind === def.deviceKind).map(d => <option value={d.id} key={d.id}>{d.name} · {d.kind}</option>)}</select></label><button>Apply binding</button></form>
    {def.id === selectorContactId && <p className="muted">Binding shares the controller’s selector position, not its wiring. Choose the intended selector under Bound device, then Apply binding.</p>}
    {isTimedContact(def.id) && <p className="muted">Binding shares timer state, not wiring. Choose the intended timer under Bound device, then Apply binding.</p>}
    {device && def.role === 'observer' && project.sheets[0]!.instances.filter(x => x.deviceId === device.id && x.definition.id === 'core.relay.coil').map(x => <button key={x.id} onClick={() => select([x.id])}>Show {device.name} coil</button>)}
    {device && <><details><summary>Device settings and linked symbols</summary><form onSubmit={e => { const d = form(e); void send({ kind: 'apply', operations: [{ op: 'device.rename', deviceId: device.id, name: String(d.get('name')) }] }); }}><label>Device name<input name="name" defaultValue={device.name}/></label><p className="muted">Name: a letter followed by up to 31 letters, digits, _ or -. Use the symbol label for free text.</p><button>Rename device</button></form>
      <button onClick={() => select(project.sheets[0]!.instances.filter(x => x.deviceId === device.id).map(x => x.id))}>{device.kind === 'selectorAB' ? 'Select linked selector symbols' : device.kind === 'onDelayTimer' ? 'Select linked timer symbols' : 'Select linked coil / contacts'}</button>
      {project.sheets[0]!.instances.filter(x => x.deviceId === device.id).map(x => <button key={x.id} onClick={() => select([x.id])}>Navigate {titles[x.definition.id]} ({x.id})</button>)}
      {device.kind === 'dcSupply' && <p>Fixed nominal voltage: 24 V</p>}
      {device.kind === 'lamp' && <form onSubmit={e => { const d = form(e); void send({ kind: 'apply', operations: [{ op: 'device.parameters.replace', deviceId: device.id, parameters: { color: String(d.get('color')) } }] }); }}><label>Lamp color<select name="color" defaultValue={device.parameters.color}>{def.parameters[0]!.values.map(c => <option key={c}>{c}</option>)}</select></label><button>Apply parameters</button></form>}
    </details></>}
    <form onSubmit={e => { const d = form(e); const labels = Object.fromEntries(def.ports.map(p => [p.id, String(d.get(`port-${p.id}`))])); const ops: Operation[] = [{ op: 'instance.presentation.replace', instanceId: i.id, label: String(d.get('label')), markings: { showDeviceName: d.has('showDeviceName'), showLabel: d.has('showLabel'), showTerminals: d.has('showTerminals'), terminalLabels: labels } }]; void send({ kind: 'apply', operations: ops }); }}>
      <label>Symbol label<input name="label" defaultValue={i.label}/></label><details><summary>Markings and terminal labels</summary>{(['showDeviceName', 'showLabel', 'showTerminals'] as const).map(k => <label key={k}><input name={k} type="checkbox" defaultChecked={i.markings[k]}/>{k}</label>)}
      {def.ports.map(p => <label key={p.id}>Terminal {p.id} marking<input name={`port-${p.id}`} defaultValue={i.markings.terminalLabels[p.id] ?? p.defaultMarking}/></label>)}</details><button>Apply presentation</button>
    </form>
    <details><summary>Exact symbol position</summary><form onSubmit={e => { const d = form(e); void send({ kind: 'transform', transforms: { [i.id]: { ...i.transform, position: { x: number(d, 'x'), y: number(d, 'y') } } } }); }}><label>Symbol X<input name="x" type="number" defaultValue={i.transform.position.x}/></label><label>Symbol Y<input name="y" type="number" defaultValue={i.transform.position.y}/></label><button>Move to position</button></form></details>
  </>;
}
