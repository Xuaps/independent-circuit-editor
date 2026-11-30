import { definitionsFor, getDefinition, maintainedSwitchId, selectorContactId, selectorControllerId, timedContactId, timedNcContactId, timerCoilId, type Definition, type DefinitionId } from '../catalog';
import { freeze, type ObservableValue, type ProfileVersion } from '../domain/types';
export type ActionName = 'press' | 'release' | 'setOn' | 'setOff' | 'selectA' | 'selectB';
/** Trusted models consume one solved element input; never solve or publish themselves. */
export type Model = Readonly<{
  definition: Definition;
  initialize: () => boolean;
  transition: (state: boolean, powered: boolean) => boolean;
  closure?: (state: boolean) => boolean;
  action?: (state: boolean, action: ActionName) => boolean;
  instanceValues: (state: boolean, powered: boolean) => Readonly<Record<string, boolean>>;
  deviceObservable?: 'enabled' | 'pressed' | 'energized' | 'lit' | 'selectedB' | 'done';
}>;
function register(id: DefinitionId, behavior: Omit<Model, 'definition'>, profile: ProfileVersion = 1): Model {
  return freeze({ definition: getDefinition(id, 1, profile)!, ...behavior });
}
const held = (s: boolean) => s, powered = (_s: boolean, p: boolean) => p;
const no = (s: boolean) => s, nc = (s: boolean) => !s;
const contact = (id: DefinitionId, inverse: boolean, button: boolean): Model => register(id, {
  initialize: () => false, transition: held, closure: inverse ? nc : no,
  ...(button ? { action: (_state: boolean, action: ActionName) => action === 'press' } : {}),
  instanceValues: s => ({ closed: (inverse ? nc : no)(s) }), deviceObservable: button ? 'pressed' : 'energized'
});
const entries: readonly Model[] = [
  register('core.dc.supply', { initialize: () => true, transition: held, instanceValues: () => ({}), deviceObservable: 'enabled' }),
  contact('core.pushbutton.no', false, true), contact('core.pushbutton.nc', true, true),
  register('core.relay.coil', { initialize: () => false, transition: powered, instanceValues: (_s, p) => ({ powered: p }), deviceObservable: 'energized' }),
  contact('core.relay.contact.no', false, false), contact('core.relay.contact.nc', true, false),
  register('core.lamp', { initialize: () => false, transition: powered, instanceValues: (_s, p) => ({ lit: p }), deviceObservable: 'lit' })
];
const maintainedSwitch = register(maintainedSwitchId, {
  initialize: () => false, transition: held, closure: no,
  action: (_state, action) => action === 'setOn', instanceValues: closed => ({ closed }),
}, 2);
const selectorController = register(selectorControllerId, {
  initialize: () => false, transition: held, closure: no,
  action: (_state, action) => action === 'selectB', instanceValues: selectedB => ({ closed: selectedB }),
  deviceObservable: 'selectedB',
}, 3);
const selectorContact = register(selectorContactId, {
  initialize: () => false, transition: held, closure: nc, instanceValues: selectedB => ({ closed: !selectedB }),
}, 3);
const timerCoil = register(timerCoilId, {
  initialize: () => false, transition: (done, powered) => done && powered,
  instanceValues: (_done, powered) => ({ powered }), deviceObservable: 'done',
}, 4);
const timedContact = register(timedContactId, {
  initialize: () => false, transition: held, closure: no, instanceValues: closed => ({ closed }),
}, 4);
const timedNcContact = register(timedNcContactId, {
  initialize: () => false, transition: held, closure: nc, instanceValues: done => ({ closed: nc(done) }),
}, 5);
const registry = new Map([...entries, maintainedSwitch, selectorController, selectorContact, timerCoil, timedContact, timedNcContact].map(m => [m.definition.id, m]));
export const models: readonly Model[] = freeze(entries);
export function getModel(id: string, version = 1, profile: ProfileVersion = 1): Model | undefined {
  const definition = getDefinition(id, version, profile);
  return definition ? registry.get(definition.id) : undefined;
}
export const known = (value: boolean): ObservableValue => ({ quality: 'known', value });
// Coverage is enforced against each catalog, not a second externally loadable library.
for (const profile of [1, 2, 3, 4, 5] as const) {
  if (definitionsFor(profile).some(d => !getModel(d.id, d.version, profile))) throw new Error('Trusted model coverage invariant');
}
