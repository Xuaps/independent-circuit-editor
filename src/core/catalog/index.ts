import { limitedMetadata, metadataFor } from '../../contracts/metadata';
import { freeze, type Device, type DeviceKind, type Point, type ProfileVersion } from '../domain/types';
export const maintainedSwitchId = 'core.switch.spst';
export const selectorControllerId = 'core.selector.ab.controller';
export const selectorContactId = 'core.selector.ab.contact';
export const timerCoilId = 'core.timer.ton.coil';
export const timedContactId = 'core.timer.ton.contact.no';
export const timedNcContactId = 'core.timer.ton.contact.nc';
export function isTimedContact(id: string): boolean { return id === timedContactId || id === timedNcContactId; }
export type DefinitionId = typeof timerCoilId | typeof timedContactId | typeof timedNcContactId | typeof maintainedSwitchId | typeof selectorControllerId | typeof selectorContactId | 'core.dc.supply' | 'core.pushbutton.no' | 'core.pushbutton.nc' | 'core.relay.coil' | 'core.relay.contact.no' | 'core.relay.contact.nc' | 'core.lamp';
export type Port = Readonly<{ id: string; role: string; anchor: Point; defaultMarking: string }>;
export type ParameterContract = Readonly<{ owner: 'device'; key: 'nominalVoltageV' | 'color'; unit: 'V' | null; default: 24 | 'amber'; values: readonly (string | number)[]; effect: 'recompile' | 'presentation' }>;
export type Definition = Readonly<{ id: DefinitionId; version: 1; deviceKind: DeviceKind; role: 'controller' | 'observer'; domain: 'electrical.dc'; ports: readonly Port[]; actions: readonly string[]; observables: Readonly<Record<string, string>>; parameters: readonly ParameterContract[]; instanceParameters: readonly []; designer: Readonly<{ rendererKey: DefinitionId; variants: readonly ['default']; bounds: Readonly<{ min: Point; max: Point }> }>; behavior: Readonly<{ reference: DefinitionId; version: 1; capability: 'ideal-dc-24v'; implementation: 'implemented'; stateOwner: 'device' | 'observe-device' | 'instance' }> }>;
const voltage: ParameterContract = { owner: 'device', key: 'nominalVoltageV', unit: 'V', default: 24, values: [24], effect: 'recompile' };
const color: ParameterContract = { owner: 'device', key: 'color', unit: null, default: 'amber', values: ['amber', 'green', 'red', 'blue', 'white'], effect: 'presentation' };
/** Metadata supplies identity/ports/actions. Behavior references the covered trusted engine registry, never project code. */
function enrich(raw: (typeof limitedMetadata.definitions)[number]): Definition {
  return freeze({
    ...raw, id: raw.id as DefinitionId, version: 1, deviceKind: raw.deviceKind as DeviceKind,
    role: raw.role as 'controller' | 'observer', domain: 'electrical.dc',
    parameters: raw.deviceKind === 'dcSupply' ? [voltage] : raw.deviceKind === 'lamp' ? [color] : [], instanceParameters: [],
    designer: { rendererKey: raw.id as DefinitionId, variants: ['default'], bounds: { min: { x: -30, y: -30 }, max: { x: 30, y: 30 } } },
    behavior: { reference: raw.id as DefinitionId, version: 1, capability: 'ideal-dc-24v', implementation: 'implemented', stateOwner: raw.id === maintainedSwitchId ? 'instance' : raw.role === 'observer' ? 'observe-device' : 'device' }
  });
}
export const definitions: readonly Definition[] = freeze(limitedMetadata.definitions.map(enrich));
const expandedDefinitions: readonly Definition[] = freeze(metadataFor(2).definitions.map(raw =>
  definitions.find(d => d.id === raw.id) ?? enrich(raw)));
const selectorDefinitions: readonly Definition[] = freeze(metadataFor(3).definitions.map(raw =>
  expandedDefinitions.find(d => d.id === raw.id) ?? enrich(raw)));
const timerDefinitions: readonly Definition[] = freeze(metadataFor(4).definitions.map(raw =>
  selectorDefinitions.find(d => d.id === raw.id) ?? enrich(raw)));
const timedNcDefinitions: readonly Definition[] = freeze(metadataFor(5).definitions.map(raw =>
  timerDefinitions.find(d => d.id === raw.id) ?? enrich(raw)));
const byId = new Map(definitions.map(d => [d.id as string, d]));
const expandedById = new Map(expandedDefinitions.map(d => [d.id as string, d]));
const selectorById = new Map(selectorDefinitions.map(d => [d.id as string, d]));
const timerById = new Map(timerDefinitions.map(d => [d.id as string, d]));
const timedNcById = new Map(timedNcDefinitions.map(d => [d.id as string, d]));
export function definitionsFor(profile: ProfileVersion): readonly Definition[] {
  return profile === 5 ? timedNcDefinitions : profile === 4 ? timerDefinitions : profile === 3 ? selectorDefinitions : profile === 2 ? expandedDefinitions : profile === 1 ? definitions : [];
}
export function getDefinition(id: string, version = 1, profile: ProfileVersion = 1): Definition | undefined {
  if (version !== 1) return undefined;
  return profile === 5 ? timedNcById.get(id) : profile === 4 ? timerById.get(id) : profile === 3 ? selectorById.get(id) : profile === 2 ? expandedById.get(id) : profile === 1 ? byId.get(id) : undefined;
}
export const profileStatus = limitedMetadata.status;
/** Complete persisted defaults. Released/nonretentive initialization is a model contract, not extra saved state. */
export function defaultDevice(id: string, name: string, kind: DeviceKind): Device {
  switch (kind) {
    case 'dcSupply': return freeze({ id, name, kind, parameters: { nominalVoltageV: 24 }, initial: {} });
    case 'lamp': return freeze({ id, name, kind, parameters: { color: 'amber' }, initial: {} });
    case 'relay': case 'pushButton': case 'maintainedSwitch': case 'selectorAB': case 'onDelayTimer': return freeze({ id, name, kind, parameters: {}, initial: {} });
  }
}
export const initializationPolicy = freeze({ dcSupply: 'enabled', pushButton: 'released', relay: 'nonretentive-deenergized', lamp: 'derived' } as const);
