/**
 * A call through a value typed with an interface, `s.repo.Find(id)` where
 * `repo` is a Go `Repo` interface or a Rust `Box<dyn Repo>`, runs the
 * method of whichever type the value is. When exactly one type in the
 * run implements the interface outside test code, the rules here take the
 * read on to that type's method. With more than one they take it to none,
 * and the outcome says how many there are. Only the question about what a
 * run reaches follows several, as calls that may run.
 *
 * Which types implement an interface is a count, which a rule cannot
 * make, so `stateImplementations` works it out once per run and states
 * what it found as facts. DESIGN.md, under "A call through an interface",
 * says which types count.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import {
  answeredInterfaceOutcomes,
  MOST_FOLLOWED,
  soleProduction,
  stateInterfaceImplementations,
} from "./interfaceImplementations.js";
import { matchedInterfaces } from "./interfaceMatching.js";
import { interfacesInFields } from "./interfaceWrappers.js";
import {
  functionsNamed,
  hiddenMembers,
  libraryValueTypes,
  methodSets,
  promotedFromInterfaces,
} from "./methodSets.js";
import { askResolution, resolutionProgram } from "./program.js";

import type { Database, OnDemandRules, Rule, Term } from "@suss/datalog";
import type {
  Implementations,
  InterfaceCallOutcome,
} from "./interfaceImplementations.js";
import type { Matched } from "./interfaceMatching.js";
import type { TypeMethods } from "./methodSets.js";

const x = v("x");
const o = v("o");
const n = v("n");
const c = v("c");
const t = v("t");
const h = v("h");
const iface = v("iface");
const held = v("held");

/** The member under the name read on the one type that implements the interface. */
const THROUGH_IMPLEMENTATION = [
  lit("soleImplementation", iface, n, t),
  lit("contains", t, n, held),
];

/**
 * A read off an interface with one implementation steps to that type's
 * member as well as the interface's own, which comes to nothing. The
 * module's value step comes in from the caller, since the rules are built
 * while that module is still loading.
 */
export function interfaceDispatchRules(valueStep: Term): Rule[] {
  return [
    rule(
      "stepsTo",
      [x, held, valueStep],
      [
        lit("readsProperty", x, o, n),
        lit("objectOf", o, iface),
        ...THROUGH_IMPLEMENTATION,
      ],
      "property read through an interface's one implementation",
    ),
    // `s.Put` is short for `s.Store.Put` when `s` gets `Put` from the
    // interface `Store` it embeds.
    rule(
      "readsFrom",
      [x, iface, n],
      [lit("readsFrom", x, o, n), lit("promotesFrom", o, n, iface)],
    ),
    // So a method of the implementation that hides one it would promote
    // is the one the read finds, as it is for a read off the type itself.
    rule(
      "readsFrom",
      [x, t, n],
      [
        lit("readsProperty", x, o, n),
        lit("objectOf", o, iface),
        lit("soleImplementation", iface, n, t),
      ],
    ),
    // The value is never a bare interface, so the implementation's own
    // method hides the interface's, such as a Rust trait's default body.
    rule(
      "readsOverridden",
      [x, iface, h],
      [
        lit("readsFrom", x, iface, n),
        lit("soleImplementation", iface, n, t),
        lit("contains", t, n, v("m")),
        lit("overrides", v("m"), n, h),
      ],
    ),
    rule(
      "readsOverridden",
      [x, o, h],
      [lit("readsFrom", x, o, n), lit("hiddenMember", o, n, h)],
    ),
    // A value the code builds, `b := Both{}`, is an object of its own with
    // every member of its type.
    rule(
      "readsOverridden",
      [x, o, h],
      [
        lit("readsFrom", x, o, n),
        lit("allocates", o, t),
        lit("hiddenMember", t, n, h),
      ],
    ),
    rule(
      "reachesUnder",
      [x, c, held, c, valueStep],
      [
        lit("context", c),
        lit("readsProperty", x, o, n),
        lit("objectOfUnder", o, c, iface),
        ...THROUGH_IMPLEMENTATION,
      ],
      "property read off an object through an interface's one implementation",
    ),
    rule(
      "reachesUnder",
      [x, c, held, v("c2"), v("kind")],
      [
        lit("reachesUnder", x, c, v("y"), v("c2"), v("kind")),
        lit("readsProperty", v("y"), o, n),
        lit("objectOfUnder", o, v("c2"), iface),
        ...THROUGH_IMPLEMENTATION,
      ],
      "reached property read through an interface's one implementation",
    ),
  ];
}

export const INTERFACE_DISPATCH_QUESTIONS: readonly Rule[] = [
  // The interfaces a read reads its name off.
  rule(
    "wantedInterfaceRead",
    [x, iface],
    [
      lit("wanted", x),
      lit("readsFrom", x, iface, n),
      lit("interfaceType", iface),
    ],
  ),
  // The member a read finds on the interface's one implementation. There
  // is none when the implementation gets the method from a library type.
  rule(
    "wantedInterfaceMember",
    [x, t, held],
    [
      lit("wanted", x),
      lit("readsProperty", x, o, n),
      lit("objectOf", o, iface),
      ...THROUGH_IMPLEMENTATION,
    ],
  ),
];

/**
 * Works out which types implement each interface in the run, and states
 * them as `implementedBy`. For an interface that one production type
 * implements, and no other may, each method gets `soleImplementation`.
 * For one with several, each gets `followedImplementation` and
 * `followsEveryImplementation`, which only the reach question reads. Call
 * it once, after every fact is stated and before the first question that
 * may read through an interface.
 */
export function stateImplementations(
  db: Database,
  program: OnDemandRules = resolutionProgram(),
): Map<string, Implementations> {
  const interfaces = new Set(
    db.facts("interfaceType").map((row) => String(row[0])),
  );
  // A language with neither would otherwise ask about every class that
  // extends another.
  if (interfaces.size === 0 && db.facts("embeds").length === 0) {
    return new Map();
  }
  const types = new Set<string>();
  for (const [method] of db.facts("paramCount")) {
    for (const row of db.lookup("holdsProperty", 2, method)) {
      types.add(String(row[0]));
    }
  }
  for (const [type] of db.facts("extends")) {
    types.add(String(type));
  }
  const candidates = [...types].filter((type) => !interfaces.has(type));
  const sets = methodSets(db, [...interfaces, ...candidates], program);
  const byKey = new Map(sets.map((one) => [one.key, one]));
  const concrete = sets.filter((one) => !interfaces.has(one.key));
  const matched = matchedInterfaces(
    db,
    sets.filter((one) => interfaces.has(one.key)),
    concrete,
    libraryValueTypes(db),
  );
  const wraps = wrappedInterfaces(db, matched, byKey, program);

  const found = new Map<string, Implementations>();
  for (const one of matched) {
    const methods = methodsPerType(db, one, byKey, wraps);
    const implementations = settledImplementations(one, methods, wraps);
    found.set(one.required.key, implementations);
    stateInterfaceImplementations(db, one.required.key, implementations);
    stateFollowed(db, one.required.key, implementations, methods);
  }

  for (const type of concrete) {
    stateEmbedded(db, type, byKey, found);
  }
  return found;
}

/** Whether a type, or one it embeds, has a field typed with an interface or with one that embeds it. */
type Wraps = (type: string, iface: string) => boolean;

function wrappedInterfaces(
  db: Database,
  matched: readonly Matched[],
  byKey: ReadonlyMap<string, TypeMethods>,
  program: OnDemandRules,
): Wraps {
  const ancestorsOf = (type: string): string[] => [
    ...(byKey.get(type)?.ancestors ?? []),
  ];
  const implementing = matched.flatMap(({ found }) =>
    found.production.flatMap(ancestorsOf),
  );
  const inFields = interfacesInFields(db, implementing, program);
  return (type, iface) =>
    ancestorsOf(type)
      .flatMap((one) => [...(inFields.get(one) ?? [])])
      .some((one) => ancestorsOf(one).includes(iface));
}

/** What one method of an interface is on each production type matched with it. */
interface MethodPerType {
  readonly name: string;
  /** The functions with a body it is on each type. */
  readonly functions: ReadonlyMap<string, readonly string[]>;
  /**
   * The types that embed the interface and don't have the method any
   * other way, as `type Server struct{ Store }`. A call on one runs the
   * method of the value it embeds, which is of another of these types.
   */
  readonly passedOnBy: ReadonlySet<string>;
}

function methodsPerType(
  db: Database,
  { required, found }: Matched,
  byKey: ReadonlyMap<string, TypeMethods>,
  wraps: Wraps,
): MethodPerType[] {
  const functionsOn = (type: string, name: string): string[] => {
    const methods = byKey.get(type);
    return methods === undefined ? [] : functionsNamed(db, methods, name);
  };
  const embedding = found.production.filter(
    (type) =>
      byKey.get(type)?.ancestors.has(required.key) === true &&
      wraps(type, required.key),
  );
  return [...required.nearest.keys()].map((name) => {
    const functions = new Map(
      found.production.map((type) => [type, functionsOn(type, name)]),
    );
    const passedOnBy = new Set(
      embedding.filter((type) => functions.get(type)?.length === 0),
    );
    return { name, functions, passedOnBy };
  });
}

/** The implementations, without the types that only pass each call on to a value they embed. */
function settledImplementations(
  { required, found, compared }: Matched,
  methods: readonly MethodPerType[],
  wraps: Wraps,
): Implementations {
  const passesAllOn = (type: string): boolean =>
    methods.length > 0 &&
    methods.every((method) => method.passedOnBy.has(type));
  const production = found.production.filter((type) => !passesAllOn(type));
  const isSure = (type: string): boolean =>
    compared.has(type) && !wraps(type, required.key);
  return {
    ...found,
    production,
    unsure: production.length > 0 && !production.some(isSure),
  };
}

/**
 * States which types each method of an interface is followed into. For
 * several types that is `followedImplementation`, when they have few
 * enough functions for the method between them, and
 * `followsEveryImplementation` says those are all it can run.
 */
function stateFollowed(
  db: Database,
  iface: string,
  found: Implementations,
  methods: readonly MethodPerType[],
): void {
  const sole = soleProduction(found);
  if (sole !== null) {
    for (const { name } of methods) {
      db.add("soleImplementation", [iface, name, sole]);
    }
    return;
  }

  const { production, possible, inLibrary, methodsUnknown, unsure } = found;
  if (methodsUnknown) {
    return;
  }

  const everyType = possible.length + inLibrary.length === 0 && !unsure;
  for (const { name, functions, passedOnBy } of methods) {
    if (new Set([...functions.values()].flat()).size > MOST_FOLLOWED) {
      continue;
    }

    for (const type of production) {
      db.add("followedImplementation", [iface, name, type]);
    }
    const isRead = (type: string): boolean =>
      (functions.get(type) ?? []).length > 0 || passedOnBy.has(type);
    if (everyType && production.length > 0 && production.every(isRead)) {
      db.add("followsEveryImplementation", [iface, name]);
    }
  }
}

/**
 * States what a type's bases decide about its members: `promotesFrom` for
 * a method it gets from an interface it embeds, followed into that
 * interface's one implementation when it has one, and `hiddenMember` for
 * a member another base has from fewer steps away.
 */
function stateEmbedded(
  db: Database,
  type: TypeMethods,
  byKey: ReadonlyMap<string, TypeMethods>,
  found: ReadonlyMap<string, Implementations>,
): void {
  for (const [name, from] of promotedFromInterfaces(type, byKey)) {
    db.add("promotesFrom", [type.key, name, from]);
    const implementations = found.get(from);
    const sole =
      implementations === undefined ? null : soleProduction(implementations);
    if (sole !== null) {
      db.add("soleImplementation", [type.key, name, sole]);
    }
  }

  for (const [name, member] of hiddenMembers(db, type)) {
    db.add("hiddenMember", [type.key, name, member]);
  }
}

/**
 * What each of these reads does when the object it reads off is an
 * interface in the run. A read off anything else is left out of the map.
 * One question for the batch, so the rules are evaluated once.
 */
export function interfaceReadOutcomes(
  db: Database,
  reads: readonly string[],
  program: OnDemandRules = resolutionProgram(),
): Map<string, InterfaceCallOutcome[]> {
  const outcomes = new Map<string, InterfaceCallOutcome[]>();
  askResolution(db, reads, "wanted", program);
  for (const read of new Set(reads)) {
    const found = answeredInterfaceOutcomes(db, read);
    if (found.length > 0) {
      outcomes.set(read, found);
    }
  }
  return outcomes;
}
