/**
 * The methods each type in the run has: its own, and the ones it gets
 * from the types it embeds or extends. When two of those have a member of
 * one name, the type gets the one fewest steps away:
 *
 * ```go
 * type Mid struct{ Deep }        // Deep has a Run
 * type Both struct{ Mid; Near }  // Near has one too, and Both gets Near's
 * ```
 */

import { lit, rule, variable as v } from "@suss/datalog";

import { signatureOf, signatureTaking } from "./methodSignatures.js";
import { askResolution } from "./program.js";

import type { Database, OnDemandRules, Rule } from "@suss/datalog";
import type { MethodSignature } from "./methodSignatures.js";

/** What a caller asks through to learn the types a type's methods come from. */
export const METHOD_SET_QUESTION = "wantedMethodSet";

const t = v("t");
const a = v("a");
const b = v("b");
const x = v("x");

export const METHOD_SET_QUESTIONS: readonly Rule[] = [
  // Each type whose members the type asked about has, itself among them.
  rule(
    "wantedMethodSetType",
    [t, a],
    [lit(METHOD_SET_QUESTION, t), lit("hasAncestor", t, a)],
  ),
  // Each base along the way that comes to a type in the run. A base that
  // comes to none hides members the run never read.
  rule(
    "wantedMethodSetBase",
    [t, x, b],
    [
      lit(METHOD_SET_QUESTION, t),
      lit("hasAncestor", t, a),
      lit("extends", a, x),
      lit("comesTo", x, b),
      lit("objectValue", b),
    ],
  ),
];

/** One of the types whose members a type has. */
interface MemberSource {
  /** The type, or the base as written for one from a library. */
  readonly key: string;
  /** Whether it is an interface embedded as a field, as `Store` is in `type Server struct{ Store }`. */
  readonly inField: boolean;
}

export interface TypeMethods {
  readonly key: string;
  /** Its methods by name, each with the signatures it is declared with. */
  readonly methods: ReadonlyMap<string, readonly MethodSignature[]>;
  /** The methods it declares itself, which hide any it would promote. */
  readonly own: ReadonlySet<string>;
  readonly ancestors: ReadonlySet<string>;
  /** False when a base along the way comes to no type in the run and is no library type whose methods are stated. */
  readonly complete: boolean;
  /**
   * The type itself, then the types it embeds or extends, then theirs,
   * each at the fewest steps away. An interface's methods include those
   * of the ones it embeds, so they are on one level with it.
   */
  readonly levels: readonly (readonly MemberSource[])[];
  /** What it has under each name, from the nearest level with one. A field counts, since it hides a method further away. */
  readonly nearest: ReadonlyMap<string, NearestMembers>;
}

interface NearestMembers {
  /** Which of the type's levels they are declared on. */
  readonly level: number;
  /** The members in the run. Empty for a method that only a library type has. */
  readonly members: readonly string[];
}

/** The objects each written base comes to. */
type ObjectsByBase = ReadonlyMap<string, readonly string[]>;

/** The methods each type has. A type with no base has only its own, and is not asked about. */
export function methodSets(
  db: Database,
  types: readonly string[],
  program: OnDemandRules,
): TypeMethods[] {
  const withBases = types.filter(
    (type) =>
      db.lookup("extends", 0, type).length > 0 ||
      db.lookup("extendsNamed", 0, type).length > 0,
  );
  askResolution(db, withBases, METHOD_SET_QUESTION, program);

  return types.map((key) => {
    const asked = db.lookup("wantedMethodSetType", 0, key);
    const ancestors = new Set([key, ...asked.map((row) => String(row[1]))]);
    const resolved = objectsByBase(db, key);
    const levels = levelsOf(db, key, resolved);
    const nearest = nearestMembers(db, levels);
    return {
      key,
      methods: methodsOf(db, levels, nearest),
      own: new Set(signaturesOn(db, key).map(([name]) => name)),
      ancestors,
      complete: [...ancestors].every((one) => basesResolved(db, one, resolved)),
      levels,
      nearest,
    };
  });
}

/** The library types a value in the run may be, with the methods the adapter states for each. */
export function libraryValueTypes(db: Database): TypeMethods[] {
  return db.facts("libraryValueType").map(([type]) => {
    const key = String(type);
    const levels = [[{ key, inField: false }]];
    const nearest = nearestMembers(db, levels);
    return {
      key,
      methods: methodsOf(db, levels, nearest),
      own: new Set(nearest.keys()),
      ancestors: new Set<string>(),
      complete: true,
      levels,
      nearest,
    };
  });
}

/** The functions with a body that `name` may be on a type, from the nearest types with a member of that name. */
export function functionsNamed(
  db: Database,
  type: TypeMethods,
  name: string,
): string[] {
  const members = type.nearest.get(name)?.members ?? [];
  return members.filter(
    (member) => db.has("func", [member]) && !db.has("noBody", [member]),
  );
}

/**
 * The methods a type gets from an interface it embeds, each with that
 * interface. In `type Server struct{ Store }`, `s.Put()` runs the `Put`
 * of the value in the field `Store`.
 */
export function promotedFromInterfaces(
  type: TypeMethods,
  byKey: ReadonlyMap<string, TypeMethods>,
): (readonly [name: string, iface: string])[] {
  return type.levels.flatMap((level, at) =>
    level
      .filter((one) => one.inField)
      .flatMap(({ key }) =>
        [...(byKey.get(key)?.nearest.keys() ?? [])]
          .filter((name) => type.nearest.get(name)?.level === at)
          .map((name) => [name, key] as const),
      ),
  );
}

/**
 * The members further away than another one of the same name, for a type
 * with two bases at some step. With one base at each step, a type along
 * the way extends the one whose member it hides, and the rules find that.
 */
export function hiddenMembers(
  db: Database,
  type: TypeMethods,
): (readonly [name: string, member: string])[] {
  if (type.levels.every((level) => level.length < 2)) {
    return [];
  }
  return type.levels.flatMap((level, at) =>
    level
      .flatMap(({ key }) => db.lookup("holdsProperty", 0, key))
      .map((row) => [String(row[1]), String(row[2])] as const)
      .filter(([name]) => type.nearest.get(name)?.level !== at),
  );
}

function objectsByBase(db: Database, type: string): ObjectsByBase {
  const byBase = new Map<string, string[]>();
  for (const [, base, object] of db.lookup("wantedMethodSetBase", 0, type)) {
    const known = byBase.get(String(base)) ?? [];
    byBase.set(String(base), [...known, String(object)]);
  }
  return byBase;
}

function levelsOf(
  db: Database,
  type: string,
  resolved: ObjectsByBase,
): MemberSource[][] {
  const seen = new Set([type]);
  const levels: MemberSource[][] = [];
  let level: MemberSource[] = [{ key: type, inField: false }];
  while (level.length > 0) {
    const further: MemberSource[] = [];
    // The loop also visits the bases it adds to this level.
    for (const { key } of level) {
      const bases = basesOf(db, key, resolved).filter(
        (base) => !seen.has(base.key),
      );
      for (const base of bases) {
        seen.add(base.key);
      }
      const addTo = db.has("interfaceType", [key]) ? level : further;
      addTo.push(...bases);
    }
    levels.push(level);
    level = further;
  }
  return levels;
}

/** The types written as bases of a type. */
function basesOf(
  db: Database,
  type: string,
  resolved: ObjectsByBase,
): MemberSource[] {
  return db.lookup("extends", 0, type).flatMap((row) => {
    const base = String(row[1]);
    const inField = db.has("embeds", [type, base]);
    const objects = resolved.get(base) ?? [base];
    return objects.map((key) => ({
      key,
      inField: inField && db.has("interfaceType", [key]),
    }));
  });
}

/**
 * Whether every base written on a type comes to a type in the run, or is
 * a library type whose methods the adapter states.
 */
function basesResolved(
  db: Database,
  type: string,
  resolved: ObjectsByBase,
): boolean {
  const bases = db.lookup("extends", 0, type).map((row) => String(row[1]));
  const written = new Set(
    db.lookup("extendsNamed", 0, type).map((row) => String(row[1])),
  );
  return (
    written.size <= bases.length &&
    bases.every(
      (base) =>
        resolved.has(base) || db.lookup("libraryType", 0, base).length > 0,
    )
  );
}

function nearestMembers(
  db: Database,
  levels: TypeMethods["levels"],
): Map<string, NearestMembers> {
  const nearest = new Map<string, { level: number; members: string[] }>();
  const at = (name: string, level: number): string[] | null => {
    const known = nearest.get(name) ?? { level, members: [] };
    nearest.set(name, known);
    return known.level === level ? known.members : null;
  };
  for (const [level, sources] of levels.entries()) {
    for (const { key } of sources) {
      for (const [, name, member] of db.lookup("holdsProperty", 0, key)) {
        at(String(name), level)?.push(String(member));
      }

      for (const [, name] of db.lookup("libraryMethod", 0, key)) {
        at(String(name), level);
      }
    }
  }
  return nearest;
}

function methodsOf(
  db: Database,
  levels: TypeMethods["levels"],
  nearest: ReadonlyMap<string, NearestMembers>,
): Map<string, MethodSignature[]> {
  const methods = new Map<string, MethodSignature[]>();
  for (const [at, level] of levels.entries()) {
    for (const [name, signature] of level.flatMap(({ key }) =>
      signaturesOn(db, key),
    )) {
      if (nearest.get(name)?.level === at) {
        methods.set(name, [...(methods.get(name) ?? []), signature]);
      }
    }
  }
  return methods;
}

/** The methods declared on one type, or stated for a library type, each with its signature. */
function signaturesOn(
  db: Database,
  type: string,
): (readonly [name: string, signature: MethodSignature])[] {
  const declared = db
    .lookup("holdsProperty", 0, type)
    .flatMap(([, name, member]) => {
      const signature = signatureOf(db, String(member));
      return signature === null ? [] : [[String(name), signature] as const];
    });
  const stated = db
    .lookup("libraryMethod", 0, type)
    .map(
      ([, name, count]) =>
        [String(name), signatureTaking(String(count))] as const,
    );
  return [...declared, ...stated];
}
