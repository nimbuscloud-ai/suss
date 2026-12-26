/**
 * Matches each interface in the run with the types that implement it, by
 * the bases the types are declared with and by the names and signatures
 * of their methods.
 */

import { signaturesFit, surelyFit } from "./methodSignatures.js";

import type { Database } from "@suss/datalog";
import type { Implementations } from "./interfaceImplementations.js";
import type { TypeMethods } from "./methodSets.js";

/** What the names and signatures of the run's methods say about one interface. */
export interface Matched {
  readonly required: TypeMethods;
  readonly found: Omit<Implementations, "unsure">;
  /** The types that extend the interface, and those with every type of every method compared. */
  readonly compared: ReadonlySet<string>;
}

/** The types that may implement an interface, by each method name they have and by each type they extend. */
interface CandidateIndex {
  readonly byMethod: ReadonlyMap<string, readonly TypeMethods[]>;
  readonly byAncestor: ReadonlyMap<string, readonly string[]>;
}

/**
 * The types that implement each interface. An interface with no methods,
 * which every type implements, is left out.
 */
export function matchedInterfaces(
  db: Database,
  interfaces: readonly TypeMethods[],
  candidates: readonly TypeMethods[],
  library: readonly TypeMethods[],
): Matched[] {
  const index = indexCandidates(candidates);
  const libraryIndex = indexCandidates(library);
  return interfaces
    .map((required) => implementationsOf(db, required, index, libraryIndex))
    .filter((one) => one !== null);
}

function indexCandidates(candidates: readonly TypeMethods[]): CandidateIndex {
  const byMethod = new Map<string, TypeMethods[]>();
  const byAncestor = new Map<string, string[]>();
  const push = <T>(map: Map<string, T[]>, key: string, item: T) => {
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  };
  for (const candidate of candidates) {
    for (const name of candidate.methods.keys()) {
      push(byMethod, name, candidate);
    }

    for (const ancestor of candidate.ancestors) {
      push(byAncestor, ancestor, candidate.key);
    }
  }
  return { byMethod, byAncestor };
}

/**
 * The types that implement one interface: each that extends it, as a
 * Rust impl block writes, and each whose methods cover the interface's
 * by name and signature. An interface whose methods state no parameter
 * count is matched only the first way, and one with neither kind of
 * method is left out.
 */
function implementationsOf(
  db: Database,
  required: TypeMethods,
  index: CandidateIndex,
  library: CandidateIndex,
): Matched | null {
  const explicit = index.byAncestor.get(required.key) ?? [];
  if (
    required.methods.size === 0 &&
    explicit.length === 0 &&
    required.complete
  ) {
    return null;
  }

  const covering = new Set(explicit);
  const compared = new Set(explicit);
  const possible = new Set<string>();
  for (const candidate of sharingAName(required, index)) {
    const covered = coveredBy(required, candidate, signaturesFit);
    if (covered === required.methods.size) {
      covering.add(candidate.key);
      if (coveredBy(required, candidate, surelyFit) === covered) {
        compared.add(candidate.key);
      }
      continue;
    }

    if (
      covered > 0 &&
      !candidate.complete &&
      !hidesAMethodOf(required, candidate)
    ) {
      possible.add(candidate.key);
    }
  }

  const inTests = (type: string): boolean => db.has("typeInTests", [type]);
  const sorted = (types: Iterable<string>): string[] => [...types].sort();
  const found = {
    production: sorted([...covering].filter((type) => !inTests(type))),
    possible: sorted([...possible].filter((type) => !inTests(type))),
    inTests: sorted([...covering].filter(inTests)),
    inLibrary: required.complete
      ? sorted(
          [...sharingAName(required, library)]
            .filter(
              (one) =>
                coveredBy(required, one, signaturesFit) ===
                required.methods.size,
            )
            .map((one) => one.key),
        )
      : [],
    methodsUnknown: !required.complete && !isExtendedOnly(required),
  };
  return { required, found, compared };
}

/**
 * Whether a type implements the interface only by extending it, since its
 * methods state no parameter count to match. Such a Rust trait has its
 * implementations however little is known about its supertraits, as in
 * `trait Store: Send + Sync`.
 */
function isExtendedOnly(required: TypeMethods): boolean {
  return required.methods.size === 0 && required.nearest.size > 0;
}

/** The types in an index with a method of a name the interface lists. */
function sharingAName(
  required: TypeMethods,
  index: CandidateIndex,
): Set<TypeMethods> {
  return new Set(
    [...required.methods.keys()].flatMap(
      (name) => index.byMethod.get(name) ?? [],
    ),
  );
}

/** How many of the interface's methods a type has, by name and signature. */
function coveredBy(
  required: TypeMethods,
  candidate: TypeMethods,
  fits: typeof signaturesFit,
): number {
  return [...required.methods.keys()].filter((name) =>
    hasFitting(required, candidate, name, fits),
  ).length;
}

function hasFitting(
  required: TypeMethods,
  candidate: TypeMethods,
  name: string,
  fits: typeof signaturesFit,
): boolean {
  const has = candidate.methods.get(name) ?? [];
  return (required.methods.get(name) ?? []).some((wanted) =>
    has.some((one) => fits(wanted, one)),
  );
}

/**
 * Whether a type declares a method the interface lists with a signature
 * that doesn't fit. It hides any its bases have, so no base can supply it.
 */
function hidesAMethodOf(
  required: TypeMethods,
  candidate: TypeMethods,
): boolean {
  return [...required.methods.keys()].some(
    (name) =>
      candidate.own.has(name) &&
      !hasFitting(required, candidate, name, signaturesFit),
  );
}
