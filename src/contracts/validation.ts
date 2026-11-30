import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import common from '../../design/contracts/v1/common.schema.json';
import project from '../../design/contracts/v1/project.schema.json';
import operations from '../../design/contracts/v1/operations.schema.json';
import scenario from '../../design/contracts/v1/scenario.schema.json';
import profile from '../../design/contracts/v1/profile.schema.json';
import response from '../../design/contracts/v1/response.schema.json';
import commonV2 from '../../design/contracts/v2/common.schema.json';
import projectV2 from '../../design/contracts/v2/project.schema.json';
import operationsV2 from '../../design/contracts/v2/operations.schema.json';
import scenarioV2 from '../../design/contracts/v2/scenario.schema.json';
import profileV2 from '../../design/contracts/v2/profile.schema.json';
import responseV2 from '../../design/contracts/v2/response.schema.json';
import commonV3 from '../../design/contracts/v3/common.schema.json';
import projectV3 from '../../design/contracts/v3/project.schema.json';
import operationsV3 from '../../design/contracts/v3/operations.schema.json';
import scenarioV3 from '../../design/contracts/v3/scenario.schema.json';
import profileV3 from '../../design/contracts/v3/profile.schema.json';
import responseV3 from '../../design/contracts/v3/response.schema.json';
import commonV4 from '../../design/contracts/v4/common.schema.json';
import projectV4 from '../../design/contracts/v4/project.schema.json';
import operationsV4 from '../../design/contracts/v4/operations.schema.json';
import scenarioV4 from '../../design/contracts/v4/scenario.schema.json';
import profileV4 from '../../design/contracts/v4/profile.schema.json';
import responseV4 from '../../design/contracts/v4/response.schema.json';
import commonV5 from '../../design/contracts/v5/common.schema.json';
import projectV5 from '../../design/contracts/v5/project.schema.json';
import operationsV5 from '../../design/contracts/v5/operations.schema.json';
import scenarioV5 from '../../design/contracts/v5/scenario.schema.json';
import profileV5 from '../../design/contracts/v5/profile.schema.json';
import responseV5 from '../../design/contracts/v5/response.schema.json';
import hostError from './host-error.schema.json';

// common is a definition container, not a constrained input document.
const schemas = { project, operations, scenario, profile, response, hostError };
const schemasV2 = { project: projectV2, operations: operationsV2, scenario: scenarioV2, profile: profileV2, response: responseV2 };
const schemasV3 = { project: projectV3, operations: operationsV3, scenario: scenarioV3, profile: profileV3, response: responseV3 };
const schemasV4 = { project: projectV4, operations: operationsV4, scenario: scenarioV4, profile: profileV4, response: responseV4 };
const schemasV5 = { project: projectV5, operations: operationsV5, scenario: scenarioV5, profile: profileV5, response: responseV5 };
export type ContractKind = keyof typeof schemas;
export type ContractVersion = 1 | 2 | 3 | 4 | 5;
// A shape-validation token, NOT a complete domain interface. T02 owns domain
// types and hostile-input decoding. Callers must not cast this into a model.
declare const validatedShape: unique symbol;
export type ValidatedShape<K extends ContractKind> = Readonly<Record<string, unknown>> & { readonly [validatedShape]: K };
export type ShapeResult<K extends ContractKind> =
  | { readonly valid: true; readonly data: ValidatedShape<K>; readonly errors: readonly [] }
  | { readonly valid: false; readonly errors: readonly ErrorObject[] };

const ajv = new Ajv2020({
  strict: true, strictTypes: false, allowUnionTypes: true, allErrors: true,
  validateFormats: false, coerceTypes: false, useDefaults: false, removeAdditional: false,
  // No loadSchema/compileAsync: unknown refs fail locally, never fetch.
});
function register<S extends Record<string, { $id: string }>>(registry: Ajv2020, contracts: S): Record<keyof S, ValidateFunction> {
  for (const schema of Object.values(contracts)) registry.addSchema(schema);
  return Object.fromEntries(Object.entries(contracts).map(([kind, schema]) => {
    const validator = registry.getSchema(schema.$id);
    if (!validator) throw new Error(`Unregistered contract: ${kind}`);
    return [kind, validator];
  })) as Record<keyof S, ValidateFunction>;
}
ajv.addSchema(common).addSchema(commonV2).addSchema(commonV3).addSchema(commonV4).addSchema(commonV5);
const validators = register(ajv, schemas);
const validatorsV2 = register(ajv, schemasV2);
const validatorsV3 = register(ajv, schemasV3);
const validatorsV4 = register(ajv, schemasV4);
const validatorsV5 = register(ajv, schemasV5);

export function validateCommonValue(kind: 'observableValue' | 'diagnostic', data: unknown): { valid: boolean; errors: readonly ErrorObject[] } {
  const validator = ajv.getSchema(`${common.$id}#/$defs/${kind}`);
  if (!validator) throw new Error(`Unregistered common definition: ${kind}`);
  const valid = validator(data) === true;
  return { valid, errors: structuredClone(validator.errors ?? []) };
}

/** Already-decoded bounded data only. No parsing, cloning or semantic validation. */
export function validateShape<K extends ContractKind>(kind: K, data: unknown, version: ContractVersion = 1): ShapeResult<K> {
  // Reject unsupported kinds at runtime too (JavaScript/unchecked callers).
  const available: Partial<Record<ContractKind, ValidateFunction>> = version === 1 ? validators : version === 2 ? validatorsV2 : version === 3 ? validatorsV3 : version === 4 ? validatorsV4 : version === 5 ? validatorsV5 : {};
  if (!Object.hasOwn(available, kind)) throw new TypeError(`Unsupported input contract: ${kind}`);
  const validator = available[kind]!;
  if (validator(data)) return { valid: true, data: data as ValidatedShape<K>, errors: [] };
  // Ajv replaces errors on each call; retain an independent diagnostic receipt.
  return { valid: false, errors: structuredClone(validator.errors ?? []) };
}

// Hostile *bounded JSON-data* input path, deliberately separate from the trusted
// detailed API above. Only these three roots are admitted: response has `contains`,
// whose unsuccessful per-item errors can accumulate even with allErrors:false.
// The reachable input schemas have only fixed-size oneOf/anyOf alternatives and
// no contains; fail-fast exits at the first invalid array item/property. Schema
// maxItems/maxProperties run before item/property validation. Never clone unused
// errors or return input-dependent paths/params to hostile callers.
export type BoundedContractKind = 'project' | 'operations' | 'scenario';
const boundedAjv = new Ajv2020({
  strict: true, strictTypes: false, allowUnionTypes: true, allErrors: false,
  messages: false, verbose: false, validateFormats: false,
  coerceTypes: false, useDefaults: false, removeAdditional: false,
});
boundedAjv.addSchema(common).addSchema(commonV2).addSchema(commonV3).addSchema(commonV4).addSchema(commonV5);
const boundedValidators = register(boundedAjv, { project, operations, scenario });
const boundedValidatorsV2 = register(boundedAjv, { project: projectV2, operations: operationsV2, scenario: scenarioV2 });
const boundedValidatorsV3 = register(boundedAjv, { project: projectV3, operations: operationsV3, scenario: scenarioV3 });
const boundedValidatorsV4 = register(boundedAjv, { project: projectV4, operations: operationsV4, scenario: scenarioV4 });
const boundedValidatorsV5 = register(boundedAjv, { project: projectV5, operations: operationsV5, scenario: scenarioV5 });
/** errorCount is a scalar audit receipt, not exhaustive diagnostics. No clone/cast. */
export function validateShapeBounded(kind: BoundedContractKind, data: unknown, version: ContractVersion = 1): { readonly valid: boolean; readonly errorCount: number } {
  const available = version === 1 ? boundedValidators : version === 2 ? boundedValidatorsV2 : version === 3 ? boundedValidatorsV3 : version === 4 ? boundedValidatorsV4 : version === 5 ? boundedValidatorsV5 : {} as Partial<typeof boundedValidators>;
  if (!Object.hasOwn(available, kind)) throw new TypeError(`Unsupported bounded contract: ${kind}`);
  const validator = available[kind]!;
  const valid = validator(data) === true;
  const errorCount = validator.errors?.length ?? 0;
  // Do not retain invalid input's paths/params across calls.
  validator.errors = null;
  return { valid, errorCount };
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key] : undefined;
}
/** Discriminate already-isolated, bounded input before schema validation. A mixed or unknown identity never selects a schema. */
export function inputContractVersion(kind: BoundedContractKind, value: unknown): ContractVersion | undefined {
  if (field(value, 'format') !== `circuit-${kind}`) return undefined;
  const version = field(value, 'formatVersion');
  if (version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== 5) return undefined;
  const holder = kind === 'project' ? value : field(value, 'target');
  const modelSet = field(holder, 'modelSet');
  if (kind === 'operations' && version === 1) return modelSet === undefined ? 1 : undefined;
  if (field(modelSet, 'id') !== 'core.dc' || field(modelSet, 'version') !== version) return undefined;
  if (version >= 3 && Object.keys(modelSet as object).length !== 2) return undefined;
  return version;
}
