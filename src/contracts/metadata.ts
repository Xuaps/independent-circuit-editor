import metadata from '../../design/contracts/v1/core.dc.profile.json';
import expanded from '../../design/contracts/v2/core.dc.profile.json';
import selector from '../../design/contracts/v3/core.dc.profile.json';
import timer from '../../design/contracts/v4/core.dc.profile.json';
import timedNc from '../../design/contracts/v5/core.dc.profile.json';
import { validateShape, type ContractVersion } from './validation';
type DeepReadonly<T> = T extends object ? { readonly [P in keyof T]: DeepReadonly<T[P]> } : T;
export type LimitedMetadataProfile = DeepReadonly<typeof metadata>;
function freeze<T extends object>(value: T): T {
  for (const child of Object.values(value)) if (child !== null && typeof child === 'object') freeze(child);
  return Object.freeze(value);
}
function checkedProfile<T extends object>(value: T, version: ContractVersion): DeepReadonly<T> {
  const result = validateShape('profile', value, version);
  if (!result.valid) throw new Error(`Invalid built-in metadata: ${JSON.stringify(result.errors)}`);
  return freeze(structuredClone(value)) as DeepReadonly<T>;
}
/** Immutable design metadata; does not assert implemented behaviors or literal union types. */
export const limitedMetadata: LimitedMetadataProfile = checkedProfile(metadata, 1);
const expandedMetadata = checkedProfile(expanded, 2);
const selectorMetadata = checkedProfile(selector, 3);
const timerMetadata = checkedProfile(timer, 4);
const timedNcMetadata = checkedProfile(timedNc, 5);
export function metadataFor(version: 1): LimitedMetadataProfile;
export function metadataFor(version: 2): typeof expandedMetadata;
export function metadataFor(version: 3): typeof selectorMetadata;
export function metadataFor(version: 4): typeof timerMetadata;
export function metadataFor(version: 5): typeof timedNcMetadata;
export function metadataFor(version: ContractVersion): LimitedMetadataProfile | typeof expandedMetadata | typeof selectorMetadata | typeof timerMetadata | typeof timedNcMetadata;
export function metadataFor(version: ContractVersion) {
  switch (version) {
    case 1: return limitedMetadata;
    case 2: return expandedMetadata;
    case 3: return selectorMetadata;
    case 4: return timerMetadata;
    case 5: return timedNcMetadata;
  }
}

export function deviceObservablesFor(version: ContractVersion, kind: string): Readonly<Record<string, string>> | undefined {
  const observables: Readonly<Record<string, Readonly<Record<string, string>>>> = metadataFor(version).deviceObservables;
  return Object.hasOwn(observables, kind) ? observables[kind] : undefined;
}
