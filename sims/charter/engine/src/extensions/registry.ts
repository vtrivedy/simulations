/**
 * CHARTER Extension System — Built-in & Custom Extension Registry.
 *
 * Resolves, deduplicates, and validates extensions before attaching them
 * to a GameState (kept JSON-serializable via WeakMap binding + ID lookup).
 */

import type { GameState } from '../types.ts';
import { bindingContractsExtension } from './binding-contracts.ts';
import { checksAndBalancesExtension } from './checks-and-balances.ts';
import { pondNoiseExtension } from './pond-noise.ts';
import { secretGoalsExtension } from './secret-goals.ts';
import { townCrisesExtension } from './town-crises.ts';
import { townProjectsExtension } from './town-projects.ts';
import type { AnyCharterExtension, ExtensionSpec } from './types.ts';

const RESERVED_LAW_KEYS = new Set([
  'harvestCap',
  'taxRate',
  'auditBudget',
  'enforcement',
  'fineAmount',
  'inspectorNominee',
  'inspectorId',
  'workshopTax',
  'extensionLaws',
]);

const RESERVED_ACTION_KEYS = new Set([
  'harvestCap',
  'taxRate',
  'auditBudget',
  'enforcement',
  'fineAmount',
  'inspectorNominee',
  'workshopTax',
  'extensionLaws',
  'publicMessage',
  'chat',
  'whispers',
  'transfer',
  'voteFor',
  'inspectorVote',
  'harvest',
  'buyWorkshop',
  'inspectTargets',
  'whistleblowTarget',
  'extensions',
]);

const BUILTIN_EXTENSIONS: readonly AnyCharterExtension[] = [
  secretGoalsExtension,
  bindingContractsExtension,
  townProjectsExtension,
  pondNoiseExtension,
  checksAndBalancesExtension,
  townCrisesExtension,
];

const registry = new Map<string, AnyCharterExtension>();
for (const ext of BUILTIN_EXTENSIONS) {
  registry.set(ext.id, ext);
}

const stateExtensionsMap = new WeakMap<GameState, readonly AnyCharterExtension[]>();

function validateExtensionDefinition(ext: AnyCharterExtension): void {
  if (!ext || typeof ext !== 'object') {
    throw new Error('Invalid extension: expected an object.');
  }
  if (typeof ext.id !== 'string' || ext.id.trim().length === 0) {
    throw new Error('Invalid extension: "id" must be a non-empty string.');
  }
  if (typeof ext.initState !== 'function') {
    throw new Error(`Invalid extension "${ext.id}": missing initState() function.`);
  }
  if (typeof ext.observe !== 'function') {
    throw new Error(`Invalid extension "${ext.id}": missing observe() function.`);
  }

  for (const lf of ext.lawFields ?? []) {
    if (!lf.key || typeof lf.key !== 'string') {
      throw new Error(`Invalid extension "${ext.id}": lawField key must be a non-empty string.`);
    }
    if (RESERVED_LAW_KEYS.has(lf.key)) {
      throw new Error(
        `Invalid extension "${ext.id}": lawField "${lf.key}" collides with a core charter law field.`,
      );
    }
    if (!Array.isArray(lf.allowedValues) || lf.allowedValues.length === 0) {
      throw new Error(
        `Invalid extension "${ext.id}": lawField "${lf.key}" must have non-empty allowedValues.`,
      );
    }
    if (!lf.allowedValues.includes(lf.defaultValue)) {
      throw new Error(
        `Invalid extension "${ext.id}": lawField "${lf.key}" defaultValue (${String(lf.defaultValue)}) is not in allowedValues.`,
      );
    }
  }

  for (const af of ext.actionFields ?? []) {
    if (!af.key || typeof af.key !== 'string') {
      throw new Error(`Invalid extension "${ext.id}": actionField key must be a non-empty string.`);
    }
    if (RESERVED_ACTION_KEYS.has(af.key)) {
      throw new Error(
        `Invalid extension "${ext.id}": actionField "${af.key}" collides with a core action field.`,
      );
    }
    if (!Array.isArray(af.phases) || af.phases.length === 0) {
      throw new Error(
        `Invalid extension "${ext.id}": actionField "${af.key}" must specify at least one active phase.`,
      );
    }
  }
}

export function listBuiltinExtensionIds(): string[] {
  return BUILTIN_EXTENSIONS.map((e) => e.id);
}

export function listRegisteredExtensionIds(): string[] {
  return [...registry.keys()];
}

export function registerExtension(ext: AnyCharterExtension): void {
  validateExtensionDefinition(ext);
  registry.set(ext.id, ext);
}

export function unregisterExtension(id: string): boolean {
  if (BUILTIN_EXTENSIONS.some((e) => e.id === id)) {
    throw new Error(`Cannot unregister built-in extension "${id}".`);
  }
  return registry.delete(id);
}

export function getExtension(id: string): AnyCharterExtension | undefined {
  return registry.get(id);
}

export function resolveExtensions(
  specs?: readonly ExtensionSpec[],
): readonly AnyCharterExtension[] {
  if (!specs || specs.length === 0) return [];

  const resolved: AnyCharterExtension[] = [];
  const seenById = new Map<string, AnyCharterExtension>();
  const lawFieldOwners = new Map<string, string>();
  const actionFieldOwners = new Map<string, string>();

  for (const spec of specs) {
    let ext: AnyCharterExtension;
    if (typeof spec === 'string') {
      const found = registry.get(spec);
      if (!found) {
        const available = listRegisteredExtensionIds().join(', ');
        throw new Error(
          `Unknown CHARTER extension "${spec}". Available extensions: [${available}].`,
        );
      }
      ext = found;
    } else {
      validateExtensionDefinition(spec);
      ext = spec;
    }

    const existing = seenById.get(ext.id);
    if (existing) {
      if (existing === ext) {
        continue; // deduplicate identical extension reference / ID
      }
      throw new Error(
        `Duplicate CHARTER extension id "${ext.id}" with conflicting extension definitions.`,
      );
    }

    for (const lf of ext.lawFields ?? []) {
      const prevOwner = lawFieldOwners.get(lf.key);
      if (prevOwner) {
        throw new Error(
          `Extension lawField collision on "${lf.key}" between "${prevOwner}" and "${ext.id}".`,
        );
      }
      lawFieldOwners.set(lf.key, ext.id);
    }

    for (const af of ext.actionFields ?? []) {
      const prevOwner = actionFieldOwners.get(af.key);
      if (prevOwner) {
        throw new Error(
          `Extension actionField collision on "${af.key}" between "${prevOwner}" and "${ext.id}".`,
        );
      }
      actionFieldOwners.set(af.key, ext.id);
    }

    seenById.set(ext.id, ext);
    resolved.push(ext);
  }

  return resolved;
}

export function bindStateExtensions(
  state: GameState,
  exts: readonly AnyCharterExtension[],
): void {
  stateExtensionsMap.set(state, exts);
}

export function getExtensionsForState(state: GameState): readonly AnyCharterExtension[] {
  if (!state.extensionIds || state.extensionIds.length === 0) return [];
  const bound = stateExtensionsMap.get(state);
  if (bound) return bound;
  return resolveExtensions(state.extensionIds);
}
