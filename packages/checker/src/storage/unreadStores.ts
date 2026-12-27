/**
 * Reads and writes of a table, bucket or other store whose name suss
 * couldn't read, or read only in part.
 *
 * When several declared tables fit `archive_{table}`, none of them is
 * checked against such a query. It leaves a doubt all the same: a column
 * only this query lists may be in use. The doubt goes no further than
 * what suss did read, which is the store, the part of the name and the
 * columns the query lists.
 */

import {
  dispatchByType,
  parseBoundaryName,
  referenceOf,
  summaryIdentifier,
} from "@suss/behavioral-ir";
import { EVERY_FIELD, storageLabel, storageSystemLabel } from "@suss/ir-core";

import { effectLine } from "../reach/boundaryReach.js";
import { inSameStore } from "./sameStore.js";

import type { BoundaryName } from "@suss/behavioral-ir";
import type { Grounding } from "./grounding.js";
import type {
  DeclaredContainer,
  PossibleLink,
  ReachedName,
  StorageAccessRecord,
} from "./storagePairing.js";

/** A read or write the check couldn't compare, since suss didn't read which store it goes to. */
export interface UncheckedStore {
  consumer: string;
  name: string;
  /** The store as far as suss read it, such as `postgresql:archive_{table}`. */
  store: string;
  kind: "read" | "write";
  file: string;
  line: number;
  reason: string;
}

/** An access whose store suss couldn't read, and what it may be. */
export interface StoreInDoubt {
  access: StorageAccessRecord;
  /** Whether suss read part of the name, so only some names fit. */
  inPart: boolean;
  mayBe: DeclaredContainer[];
}

/** The accesses that may be of a declared container and weren't compared with it. */
export function storesInDoubt(
  containers: readonly DeclaredContainer[],
  accesses: readonly StorageAccessRecord[],
  /** The containers a name read in part could be, from the pass that claims accesses. */
  possible: readonly PossibleLink[],
  grounding: Grounding,
  reachedByAccess: ReadonlyMap<StorageAccessRecord, readonly ReachedName[]>,
): StoreInDoubt[] {
  const fits = new Map<StorageAccessRecord, Set<DeclaredContainer>>();
  for (const { access, container, compared } of possible) {
    if (!compared) {
      fits.set(access, (fits.get(access) ?? new Set()).add(container));
    }
  }
  // An access without a column, such as SQLAlchemy's `session.commit()`,
  // gives the check nothing to compare, whatever store it goes to.
  return accesses.filter(usesColumns).flatMap((access) => {
    const inPart = nameRead(access, grounding, reachedByAccess);
    const mayBe = inPart
      ? [...(fits.get(access) ?? [])]
      : containers.filter((container) => inSameStore(container, access));
    return mayBe.length === 0 ? [] : [{ access, inPart, mayBe }];
  });
}

function usesColumns({ effect }: StorageAccessRecord): boolean {
  const { fields, selector } = effect.interaction;
  return fields.length > 0 || (selector ?? []).length > 0;
}

/** Every access that may be of each container. */
export function accessesInDoubt(
  inDoubt: readonly StoreInDoubt[],
): Map<DeclaredContainer, StorageAccessRecord[]> {
  const byContainer = new Map<DeclaredContainer, StorageAccessRecord[]>();
  for (const { access, mayBe } of inDoubt) {
    for (const container of mayBe) {
      const known = byContainer.get(container) ?? [];
      known.push(access);
      byContainer.set(container, known);
    }
  }
  return byContainer;
}

/** One entry per query, however many paths of its unit make it. */
export function uncheckedStores(
  inDoubt: readonly StoreInDoubt[],
): UncheckedStore[] {
  const unchecked = new Map<string, UncheckedStore>();
  for (const doubt of inDoubt) {
    const entry = uncheckedStore(doubt);
    const { consumer, store, kind, line } = entry;
    unchecked.set(JSON.stringify([consumer, store, kind, line]), entry);
  }
  return [...unchecked.values()];
}

/**
 * Whether suss read at least part of the name everywhere it comes from.
 * One caller that passes something suss can't read leaves the access
 * open to any table, whatever the other callers pass.
 */
function nameRead(
  access: StorageAccessRecord,
  grounding: Grounding,
  reachedByAccess: ReadonlyMap<StorageAccessRecord, readonly ReachedName[]>,
): boolean {
  const { summary, semantics } = access;
  if (semantics.container === null) {
    return false;
  }

  return dispatchByType<BoundaryName, boolean>(
    {
      literal: () => true,
      pattern: () => true,
      reference: (name) => {
        const reference = referenceOf(name);
        return grounding.variableFor(summary, reference) === null
          ? grounding.passedFor(summary, reference).complete
          : (reachedByAccess.get(access) ?? []).length > 0;
      },
    },
    parseBoundaryName(semantics.container),
  );
}

/** What a query does with a column that would keep it from being unused. */
export type ColumnUse = "read" | "readOrWritten";

/**
 * Why a column that no compared query uses may be in use after all, or
 * null when none of these accesses lists it.
 */
export function columnInDoubt(
  accesses: readonly StorageAccessRecord[],
  field: string,
  use: ColumnUse,
): string | null {
  const reading = accesses.find((access) => readsColumn(access, field));
  if (reading !== undefined) {
    return `${accessAt(reading)} reads "${field}" from ${storeAsRead(reading)}`;
  }

  const writing =
    use === "readOrWritten"
      ? accesses.find((access) => writesColumn(access, field))
      : undefined;
  return writing === undefined
    ? null
    : `${accessAt(writing)} writes "${field}" to ${storeAsRead(writing)}`;
}

function readsColumn({ effect }: StorageAccessRecord, field: string): boolean {
  const { kind, fields, selector } = effect.interaction;
  return (
    (kind === "read" && includesColumn(fields, field)) ||
    (selector ?? []).includes(field)
  );
}

function writesColumn({ effect }: StorageAccessRecord, field: string): boolean {
  const { kind, fields } = effect.interaction;
  return kind !== "read" && includesColumn(fields, field);
}

function includesColumn(fields: readonly string[], field: string): boolean {
  return fields.includes(EVERY_FIELD) || fields.includes(field);
}

function accessAt(access: StorageAccessRecord): string {
  return `${summaryIdentifier(access.summary)} (line ${lineOf(access)})`;
}

function storeAsRead({ semantics }: StorageAccessRecord): string {
  const store =
    semantics.container === null
      ? `a ${storageSystemLabel(semantics)} table or store`
      : storageLabel(semantics);
  return `${store}, and suss couldn't tell which one that is`;
}

function lineOf({ effect, summary }: StorageAccessRecord): number {
  return effectLine(effect) ?? summary.location.range.start;
}

export function uncheckedStore({
  access,
  inPart,
  mayBe,
}: StoreInDoubt): UncheckedStore {
  const { summary, semantics, effect } = access;
  return {
    consumer: summaryIdentifier(summary),
    name: summary.identity.name,
    store: storageLabel(semantics),
    kind: effect.interaction.kind === "read" ? "read" : "write",
    file: summary.location.file,
    line: lineOf(access),
    reason: `suss ${inPart ? "read only part of" : "couldn't read"} the name, and it may be ${oneOf(mayBe)}`,
  };
}

const LISTED = 3;

/** The declared names something may be, or how many there are when that would be a long list. */
function oneOf(containers: readonly DeclaredContainer[]): string {
  const names = [...new Set(containers.map(({ names }) => names[0]))];
  return names.length > LISTED
    ? `any of ${names.length} declared here`
    : names.join(" or ");
}
