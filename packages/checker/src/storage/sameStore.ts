/**
 * Whether a declared container and an access are in one store: the same
 * engine, scope, access path and service. The container's own name is
 * compared by whoever asks.
 */

import type { BehavioralSummary, StorageSemantics } from "@suss/behavioral-ir";

/** A declared container or an access, with what says which store it is in. */
interface InStore {
  summary: BehavioralSummary;
  semantics: StorageSemantics;
}

/** Whether an access goes to the store a container is declared in, whatever the container is called. */
export function inSameStore(declared: InStore, access: InStore): boolean {
  return (
    enginesAgree(declared.semantics, access.semantics) &&
    access.semantics.scope === declared.semantics.scope &&
    access.semantics.accessPath === declared.semantics.accessPath &&
    sameService(declared.summary, access.summary)
  );
}

/**
 * Whether a declared store and an access are about the same engine. A
 * store whose deploy configuration picks its engine from a variable
 * says which instance it is and not which engine, so it meets an access
 * on any of them. An access always records its own engine, since a
 * connection pool is for one product.
 */
function enginesAgree(
  declared: StorageSemantics,
  access: StorageSemantics,
): boolean {
  return declared.storageSystem === null || enginesMatch(declared, access);
}

/** Whether both sides give the same engine. */
export function enginesMatch(
  declared: StorageSemantics,
  access: StorageSemantics,
): boolean {
  return declared.storageSystem === access.storageSystem;
}

/**
 * Whether a schema and an access belong to one service. Two services
 * both keep a users table under the scope "default", so the key alone
 * puts them together and each gets checked against the other's schema
 * at error severity (#121). A summary that states no workspace is a
 * single-project run, where every summary belongs to the one service.
 */
export function sameService(
  provider: BehavioralSummary,
  access: BehavioralSummary,
): boolean {
  const providerService = provider.location.workspace;
  const accessService = access.location.workspace;
  if (providerService === undefined || accessService === undefined) {
    return true;
  }
  return providerService === accessService;
}
