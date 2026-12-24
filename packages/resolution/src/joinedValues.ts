/**
 * What a question joins facts on that is in none of the rows it derives.
 *
 *   called(r) <- wantedCalls(m), imports(c, m), call(r, c)
 *
 * A cached run learns which facts are behind an answer from the rows the
 * question derived. A file that imports `m` and doesn't call it yet
 * derives none, so no row has its `c`, and the first call through `c`
 * would leave the old answer in place. A run that keeps a cache
 * therefore evaluates one more rule for each key like that:
 *
 *   joinedOn(c) <- wantedCalls(m), imports(c, m)
 */

import { FACTS_FROM_PACKS, KEY_COLUMNS } from "./factColumns.js";

import type {
  Database,
  Literal,
  OnDemandRules,
  Rule,
  Term,
  Tuple,
} from "@suss/datalog";

/** The relation of the keys a question joined two facts on. No rule reads it. */
export const JOINED_ON = "joinedOn";

/** Facts a rule finds by a name with no key beside it, and the relation of the names it looked for. */
interface NameLookup {
  readonly names: string;
  readonly relation: string;
  readonly columns: readonly number[];
}

/** A program that also derives what its questions join on. */
export interface RecordingProgram {
  readonly program: OnDemandRules;
  /** The relations only the added rules derive. */
  readonly added: ReadonlySet<string>;
  readonly lookups: readonly NameLookup[];
}

const recordingPrograms = new WeakMap<OnDemandRules, RecordingProgram>();

/**
 * The program with a rule for each key or name that only joins facts read
 * from source. `asking` lists the relations a caller fills with its
 * question, whose keys the cache already has. A program that derives
 * everything, asked or not, comes back as it is.
 */
export function recordingJoins(
  program: OnDemandRules,
  asking: readonly string[],
): RecordingProgram {
  const known = recordingPrograms.get(program);
  if (known !== undefined) {
    return known;
  }
  const recording =
    program.demandDriven.length === 0
      ? { program, added: new Set<string>(), lookups: [] }
      : withRecordingRules(program, asking);
  recordingPrograms.set(program, recording);
  return recording;
}

function withRecordingRules(
  program: OnDemandRules,
  asking: readonly string[],
): RecordingProgram {
  const inRows = new Set([
    ...asking,
    ...program.rules.map(({ head }) => head.relation),
  ]);
  const rules = new Map<string, Rule>();
  const lookups = new Map<string, NameLookup>();
  for (const { body } of program.rules) {
    for (const { rule, lookup } of recordingRules(body, inRows)) {
      rules.set(JSON.stringify(rule), rule);
      if (lookup !== undefined) {
        lookups.set(lookup.names, lookup);
      }
    }
  }
  const added = new Set([JOINED_ON, ...lookups.keys()]);
  return {
    program: {
      ...program,
      // Last, so an index they share with another rule is built by that one.
      rules: [...program.rules, ...rules.values()],
      demandDriven: [...program.demandDriven, ...added],
    },
    added,
    lookups: [...lookups.values()],
  };
}

interface RecordingRule {
  readonly rule: Rule;
  readonly lookup?: NameLookup;
}

/** The rules that record what `body` finds its facts by, where no row would have it. */
function recordingRules(
  body: readonly Literal[],
  inRows: ReadonlySet<string>,
): RecordingRule[] {
  const added: RecordingRule[] = [];
  const bound = new Set<string>();
  const recorded = new Set<string>();
  body.forEach((literal, at) => {
    const own = variablesOf(literal);
    if (inRows.has(literal.relation)) {
      own.forEach((name) => recorded.add(name));
    } else if (at > 0 && !FACTS_FROM_PACKS.has(literal.relation)) {
      const before = body.slice(0, at);
      const keys = joinedKeys(literal, bound);
      const [key] = keys;
      if (key === undefined) {
        added.push(lookupRule(literal, bound, before));
      } else if (!keys.some((name) => recorded.has(name))) {
        const joined: Term = { type: "variable", name: key };
        added.push({ rule: numbered(JOINED_ON, [joined], before) });
        recorded.add(key);
      }
    }
    own.forEach((name) => bound.add(name));
  });
  return added;
}

/** The variables a literal takes a key from, out of those that already have a value. */
function joinedKeys(
  { relation, terms }: Literal,
  bound: ReadonlySet<string>,
): string[] {
  return (KEY_COLUMNS[relation] ?? []).flatMap((column) => {
    const term = terms[column];
    return term?.type === "variable" && bound.has(term.name) ? [term.name] : [];
  });
}

/** Records the names a literal finds its facts by, which are all its terms with a value. */
function lookupRule(
  { relation, terms }: Literal,
  bound: ReadonlySet<string>,
  before: readonly Literal[],
): RecordingRule {
  const columns = terms.flatMap((term, column) =>
    term.type === "constant" || bound.has(term.name) ? [column] : [],
  );
  const names = `foundByName ${relation} ${columns.join(",")}`;
  const fixed = columns.flatMap((column) => terms[column] ?? []);
  return {
    rule: numbered(names, fixed, before),
    lookup: { names, relation, columns },
  };
}

/** A rule whose variables are numbered, so two bodies that differ only in their names give one rule. */
function numbered(
  relation: string,
  terms: readonly Term[],
  body: readonly Literal[],
): Rule {
  const numbers = new Map<string, string>();
  const renamed = (term: Term): Term => {
    if (term.type === "constant") {
      return term;
    }
    const name = numbers.get(term.name) ?? `v${numbers.size}`;
    numbers.set(term.name, name);
    return { ...term, name };
  };
  const literals = body.map((literal) => ({
    ...literal,
    terms: literal.terms.map(renamed),
  }));
  return { head: { relation, terms: terms.map(renamed) }, body: literals };
}

function variablesOf(literal: Literal): string[] {
  return literal.terms.flatMap((term) =>
    term.type === "variable" ? [term.name] : [],
  );
}

/** An id a cache stores for a lookup by name starts with this. */
export const NAME_LOOKUP = "facts ";

/**
 * Every lookup by name the last evaluation made, under an id a later run
 * can repeat, with how many facts it found. A count is enough: a fact
 * that was there has a key in some row, so losing it or changing it
 * already shows, and only a new one doesn't.
 */
export function namesLookedUp(
  db: Database,
  lookups: readonly NameLookup[],
): Map<string, string> {
  const found = new Map<string, string>();
  for (const { names, relation, columns } of lookups) {
    for (const row of db.facts(names)) {
      const id = `${NAME_LOOKUP}${JSON.stringify([relation, columns, row])}`;
      found.set(id, countOf(db, relation, columns, row));
    }
  }
  return found;
}

/** The lookup stored under `id`, made again over this run's facts. */
export function lookUpNamesAgain(db: Database, id: string): string {
  const [relation, columns, row] = JSON.parse(id.slice(NAME_LOOKUP.length)) as [
    string,
    number[],
    Tuple,
  ];
  return countOf(db, relation, columns, row);
}

function countOf(
  db: Database,
  relation: string,
  columns: readonly number[],
  row: Tuple,
): string {
  const [first] = columns;
  const [value] = row;
  const near =
    first === undefined || value === undefined
      ? db.facts(relation)
      : db.lookup(relation, first, value);
  const matching = near.filter((fact) =>
    columns.every((column, at) => fact[column] === row[at]),
  );
  return String(matching.length);
}
