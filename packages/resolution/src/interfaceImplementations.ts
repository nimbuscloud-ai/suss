/**
 * The types that implement each interface, as facts: stated once a run by
 * `stateImplementations`, and read back for each call made through an
 * interface. Nothing here asks a question, so the callee walk can read
 * these facts without loading the rules.
 */

import type { Database } from "@suss/datalog";

/**
 * How many functions a call is followed into when the source doesn't say
 * which one runs, through an interface or a parameter. An app with a few
 * types behind each interface stays under it. In a plugin system with a
 * hundred drivers, following each one from every route would say that
 * every route does what any driver does.
 */
export const MOST_FOLLOWED = 10;

/** The types that implement one interface in the run. */
export interface Implementations {
  /** Production types that implement it. */
  readonly production: readonly string[];
  /**
   * Production types that cover some of its methods and embed a base
   * whose methods are not known, which may supply the rest.
   */
  readonly possible: readonly string[];
  /** Types in test code or a mock that implement it. */
  readonly inTests: readonly string[];
  /** Library types that cover it, such as `net/http.Client`, so a value typed with it may be one of them. */
  readonly inLibrary: readonly string[];
  /** True when the interface embeds one whose methods are not known. */
  readonly methodsUnknown: boolean;
  /**
   * True when a value may be of a type that isn't among these, since each
   * production type gives a reason to think so. It has a field typed with
   * the interface, so something else goes in there, or it takes or gives
   * back something that couldn't be compared with the interface's.
   */
  readonly unsure: boolean;
}

/** Why a call through an interface was followed, or why not. */
export type InterfaceCallOutcome =
  | {
      readonly kind: "followed";
      readonly iface: string;
      readonly implementation: string;
      /** Set when the value may be one of these library types instead, so the follow is in doubt. */
      readonly libraryTypes?: readonly string[];
      /** Set when the value may be of a type not in the run, as `Implementations.unsure` says. */
      readonly unsure?: true;
    }
  /** Its one implementation gets the method from a library type it embeds, so the call runs library code. */
  | {
      readonly kind: "fromLibrary";
      readonly iface: string;
      readonly implementation: string;
    }
  /** More than one production type implements it, or may. */
  | { readonly kind: "several"; readonly iface: string; readonly count: number }
  /** No production type surely implements it, and one may through a base whose methods are not known. */
  | { readonly kind: "unsure"; readonly iface: string }
  /** No type in the run implements it, so whatever the value is comes from a library. */
  | { readonly kind: "noneInRun"; readonly iface: string }
  /** Only test code and mocks implement it. */
  | {
      readonly kind: "onlyInTests";
      readonly iface: string;
      readonly count: number;
    }
  /** It embeds an interface whose methods are not known, so which types implement it is unknown. */
  | { readonly kind: "methodsUnknown"; readonly iface: string };

type ImplementedHow = "production" | "possible" | "tests";

/** How a type counts toward an interface's implementations, as `implementedBy` states it. */
const HOW: Record<
  keyof Omit<Implementations, "methodsUnknown" | "inLibrary" | "unsure">,
  ImplementedHow
> = {
  production: "production",
  possible: "possible",
  inTests: "tests",
};

/** States which types implement one interface, and what is not known about them. */
export function stateInterfaceImplementations(
  db: Database,
  iface: string,
  implementations: Implementations,
): void {
  db.add("implementationsStated", [iface]);
  for (const [field, how] of Object.entries(HOW)) {
    const types = implementations[field as keyof typeof HOW];
    for (const type of types) {
      db.add("implementedBy", [iface, type, how]);
    }
  }

  for (const type of implementations.inLibrary) {
    db.add("libraryImplements", [iface, type]);
  }

  if (implementations.methodsUnknown) {
    db.add("interfaceEmbedsUnread", [iface]);
  }

  if (implementations.unsure) {
    db.add("implementationsUnsure", [iface]);
  }
}

/**
 * The outcome of a read already asked about with `wanted`, for each
 * interface it reads off whose implementations were stated. Empty for
 * any other read.
 */
export function answeredInterfaceOutcomes(
  db: Database,
  read: string,
): InterfaceCallOutcome[] {
  const ifaces = [
    ...new Set(
      db
        .lookup("wantedInterfaceRead", 0, read)
        .map((row) => String(row[1]))
        .filter((iface) => db.has("implementationsStated", [iface])),
    ),
  ].sort();
  const members = new Set(
    db.lookup("wantedInterfaceMember", 0, read).map((row) => String(row[1])),
  );
  return ifaces.map((one) =>
    outcomeOf(one, statedImplementations(db, one), members),
  );
}

/** The types the value a method is called on may be, when there are several. */
export interface OneOfTypes {
  /** How many types in the run it may be. One, when it may also be of a type outside the run. */
  readonly types: number;
  /**
   * How many of them the call is followed into. `all` when those are the
   * only functions it can run, and `none` when it isn't followed.
   */
  readonly followed: "all" | "some" | "none";
}

/** The types that calling `name` on a value typed with each interface may pick from. Null when they don't come to several. */
export function oneOfTypes(
  db: Database,
  reads: readonly (readonly [iface: string, name: string])[],
): OneOfTypes | null {
  const types = new Set(
    reads
      .flatMap(([iface]) => db.lookup("implementedBy", 0, iface))
      .filter((row) => row[2] !== "tests")
      .map((row) => String(row[1])),
  );
  const outsideFits = reads.some(
    ([iface]) =>
      db.lookup("libraryImplements", 0, iface).length > 0 ||
      db.has("implementationsUnsure", [iface]),
  );
  if (types.size === 0 || (types.size === 1 && !outsideFits)) {
    return null;
  }

  const all = reads.every(([iface, name]) =>
    db.has("followsEveryImplementation", [iface, name]),
  );
  const some = reads.some(([iface, name]) => isFollowed(db, iface, name));
  const partly = some ? "some" : "none";
  return { types: types.size, followed: all ? "all" : partly };
}

function isFollowed(db: Database, iface: string, name: string): boolean {
  return ["soleImplementation", "followedImplementation"].some((relation) =>
    db.lookup(relation, 0, iface).some((row) => row[1] === name),
  );
}

/** What was stated about one interface. */
function statedImplementations(db: Database, iface: string): Implementations {
  const rows = db.lookup("implementedBy", 0, iface);
  const typesStated = (how: ImplementedHow): string[] =>
    rows
      .filter((row) => row[2] === how)
      .map((row) => String(row[1]))
      .sort();
  return {
    production: typesStated("production"),
    possible: typesStated("possible"),
    inTests: typesStated("tests"),
    inLibrary: db
      .lookup("libraryImplements", 0, iface)
      .map((row) => String(row[1]))
      .sort(),
    methodsUnknown: db.has("interfaceEmbedsUnread", [iface]),
    unsure: db.has("implementationsUnsure", [iface]),
  };
}

/** The one production type that implements the interface, or null when there is another or may be. */
export function soleProduction({
  methodsUnknown,
  production,
  possible,
}: Implementations): string | null {
  const [sole] = production;
  const isSole =
    !methodsUnknown && production.length === 1 && possible.length === 0;
  return isSole && sole !== undefined ? sole : null;
}

function followedInto(
  iface: string,
  implementation: string,
  { inLibrary, unsure }: Implementations,
): InterfaceCallOutcome {
  return {
    kind: "followed",
    iface,
    implementation,
    ...(inLibrary.length === 0 ? {} : { libraryTypes: inLibrary }),
    ...(unsure ? { unsure } : {}),
  };
}

/** The outcome of a read off `iface`, given the implementations the read finds a member on. */
function outcomeOf(
  iface: string,
  found: Implementations,
  withMember: ReadonlySet<string>,
): InterfaceCallOutcome {
  if (found.methodsUnknown) {
    return { kind: "methodsUnknown", iface };
  }

  const sole = soleProduction(found);
  if (sole !== null) {
    return withMember.has(sole)
      ? followedInto(iface, sole, found)
      : { kind: "fromLibrary", iface, implementation: sole };
  }

  const count = found.production.length + found.possible.length;
  if (count > 1) {
    return { kind: "several", iface, count };
  }

  if (count === 1) {
    return { kind: "unsure", iface };
  }
  return found.inTests.length > 0
    ? { kind: "onlyInTests", iface, count: found.inTests.length }
    : { kind: "noneInRun", iface };
}
