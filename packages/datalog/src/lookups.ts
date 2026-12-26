/**
 * What a question looked for in the facts and didn't find.
 *
 * A cache keeps an answer until a fact about something the question
 * depended on changes, and `LeadNotes` lists that from the rows the
 * question derived. One value is in none of them. The rule
 * `answer(x, m) <- asked(x), reads(x, o), imports(o, m)` derives nothing
 * while nothing imports `o`, so an import of `o` in a later run would
 * seem to have nothing to do with the question. The rules made here
 * write `o` down. They cost rows, so only a database whose questions
 * somebody keeps track of runs them. DESIGN.md has an example.
 */

import { derivedUnasked, startFinder } from "./leads.js";
import { LOOKED_UP, withRules } from "./onDemand.js";

import type { Literal, Rule, Term } from "./index.js";
import type { OnDemandRules } from "./onDemand.js";

/** A relation, and the place of one of its columns. */
export type FactColumn = readonly [relation: string, column: number];

export interface LookupOptions {
  /** The relations a caller puts its questions in. */
  readonly asking: ReadonlySet<string>;
  /**
   * Columns with values the caller doesn't keep track of, such as the
   * name of a member. A value in any column the rules join to one of
   * these isn't written down either.
   */
  readonly leftOut?: readonly FactColumn[];
}

const built = new WeakMap<OnDemandRules, OnDemandRules>();

/**
 * The same program, which also writes down each value that a rule looks
 * for in the facts and that no other row of the question has. It is built
 * once per program, with the options of the first call.
 */
export function notingLookups(
  program: OnDemandRules,
  options: LookupOptions,
): OnDemandRules {
  const known = built.get(program);
  if (known !== undefined) {
    return known;
  }
  const noting = withRules(program, lookupRules(program, options));
  built.set(program, noting);
  return noting;
}

/** Whether the rules give a column the same values as one of these, through a variable or a chain of them. */
export function columnsJoinedTo(
  rules: readonly Rule[],
  columns: readonly FactColumn[],
): (relation: string, column: number) => boolean {
  const joins = new Map<string, string[][]>();
  for (const { head, body } of rules) {
    const byVariable = new Map<string, string[]>();
    for (const { relation, terms } of [head, ...body]) {
      terms.forEach((term, at) => {
        if (term.type === "variable") {
          const known = byVariable.get(term.name) ?? [];
          byVariable.set(term.name, [...known, columnId(relation, at)]);
        }
      });
    }
    for (const joined of byVariable.values()) {
      for (const id of joined) {
        joins.set(id, [...(joins.get(id) ?? []), joined]);
      }
    }
  }

  const reached = new Set<string>();
  const waiting = columns.map(([relation, at]) => columnId(relation, at));
  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    if (!reached.has(id)) {
      reached.add(id);
      waiting.push(...(joins.get(id) ?? []).flat());
    }
  }
  return (relation, column) => reached.has(columnId(relation, column));
}

const columnId = (relation: string, column: number): string =>
  `${relation}/${column}`;

/** A variable of a body, and the literal the body's rows are noted under. */
interface Value {
  readonly body: readonly Literal[];
  readonly start: Literal;
  readonly name: string;
}

function lookupRules(
  program: OnDemandRules,
  { asking, leftOut = [] }: LookupOptions,
): Rule[] {
  const isLeftOut = columnsJoinedTo(program.rules, leftOut);
  const startOf = startFinder(program, asking);
  const unasked = derivedUnasked(program.rules, asking);
  const valuesIn = (
    body: readonly Literal[],
    names: readonly string[],
  ): Value[] => {
    const start = body[startOf(body) ?? -1];
    return start === undefined
      ? []
      : names.map((name) => ({ body, start, name }));
  };

  const written = new Written();
  for (const { head, body } of program.rules) {
    if (!unasked.has(head.relation)) {
      written.add(valuesIn(body, variablesOf([head])));
    }
  }

  // Shortest first, so a value that a longer body would repeat is there.
  const isNoted = notedIn(program, asking, unasked);
  const lookups = program.rules
    .flatMap(({ body }) =>
      lookupsIn(body, isNoted, isLeftOut).flatMap(({ premises, names }) =>
        valuesIn(premises, names),
      ),
    )
    .sort((a, b) => a.body.length - b.body.length);
  const rules = new Map<string, Rule>();
  for (const lookup of lookups) {
    if (!written.has(lookup)) {
      written.add([lookup]);
      for (const one of rulesFor(lookup)) {
        rules.set(JSON.stringify(one), one);
      }
    }
  }
  return [...rules.values()];
}

/** The part of a body before a literal, and the values that literal looks up which only other facts gave. */
interface Lookup {
  readonly premises: readonly Literal[];
  readonly names: readonly string[];
}

function lookupsIn(
  body: readonly Literal[],
  isNoted: (literal: Literal) => boolean,
  isLeftOut: (relation: string, column: number) => boolean,
): Lookup[] {
  return body.flatMap((literal, at) => {
    if (isNoted(literal)) {
      return [];
    }
    const premises = body.slice(0, at);
    const found = new Set(variablesOf(premises));
    const known = new Set(variablesOf(premises.filter(isNoted)));
    const names = literal.terms.flatMap((term, column) =>
      term.type === "variable" &&
      found.has(term.name) &&
      !known.has(term.name) &&
      !isLeftOut(literal.relation, column)
        ? [term.name]
        : [],
    );
    return [{ premises, names }];
  });
}

/** Whether the notes from a question lead to the rows a literal matches. */
function notedIn(
  { rules, demandDriven }: OnDemandRules,
  asking: ReadonlySet<string>,
  unasked: ReadonlySet<string>,
): (literal: Literal) => boolean {
  const heads = new Set(rules.map(({ head }) => head.relation));
  const driven = new Set(demandDriven);
  return ({ negated, relation }) =>
    !negated &&
    (asking.has(relation) ||
      driven.has(relation) ||
      (heads.has(relation) && !unasked.has(relation)));
}

/**
 * The rules for one value. Many questions can start at rows that differ
 * in a column the rest of the body doesn't read, such as the name of a
 * member asked for on one class. The columns that are read then get a
 * row, so the facts about the class are read once.
 */
function rulesFor({ body, start, name }: Value): Rule[] {
  const rest = body.filter((literal) => literal !== start);
  const read = new Set(variablesOf(rest));
  const isRead = (term: Term): boolean =>
    term.type === "variable" && read.has(term.name);
  const columns = start.terms.map(isRead);
  const head: Rule["head"] = {
    relation: LOOKED_UP,
    terms: [{ type: "variable", name }],
  };
  const named = new Set(variablesOf([start]));
  if (
    named.size < start.terms.length ||
    !columns.includes(true) ||
    !columns.includes(false)
  ) {
    return [{ head, body: [...body] }];
  }
  const passed: Rule["head"] = {
    relation: `${LOOKED_UP}:${start.relation}:${columns.map((one) => (one ? "r" : "-")).join("")}`,
    terms: start.terms.filter(isRead),
  };
  return [
    { head: passed, body: [start] },
    { head, body: [{ ...passed, negated: false }, ...rest] },
  ];
}

/** The values some rule writes down whenever its body matches. */
class Written {
  private readonly byStart = new Map<string, Value[]>();

  add(values: readonly Value[]): void {
    for (const value of values) {
      const { relation } = value.start;
      const known = this.byStart.get(relation) ?? [];
      this.byStart.set(relation, [...known, value]);
    }
  }

  /** Whether a rule that starts at the same row, with no more literals than this body has, writes the value down. */
  has(value: Value): boolean {
    return (this.byStart.get(value.start.relation) ?? []).some((one) => {
      const renaming = matched(
        one.start,
        value.start,
        new Map([[one.name, { type: "variable", name: value.name }]]),
      );
      const rest = one.body.filter((literal) => literal !== one.start);
      return renaming !== null && areAllIn(rest, value.body, renaming);
    });
  }
}

/** What each variable of one body is called in another. */
type Renaming = ReadonlyMap<string, Term>;

/** Whether the body has every literal, under one renaming that agrees with this one. */
function areAllIn(
  literals: readonly Literal[],
  body: readonly Literal[],
  renaming: Renaming,
): boolean {
  const [first, ...rest] = literals;
  return (
    first === undefined ||
    body.some((other) => {
      const next = matched(first, other, renaming);
      return next !== null && areAllIn(rest, body, next);
    })
  );
}

/** The renaming that makes one literal the other, or null when none does. */
function matched(
  one: Literal,
  other: Literal,
  renaming: Renaming,
): Renaming | null {
  if (one.relation !== other.relation || one.negated !== other.negated) {
    return null;
  }
  const next = new Map(renaming);
  for (const [at, term] of one.terms.entries()) {
    const onto = other.terms[at] as Term;
    const known = term.type === "variable" ? next.get(term.name) : term;
    if (known !== undefined && !isSameTerm(known, onto)) {
      return null;
    }

    if (term.type === "variable") {
      next.set(term.name, onto);
    }
  }
  return next;
}

const isSameTerm = (one: Term, other: Term): boolean =>
  one.type === "variable"
    ? other.type === "variable" && one.name === other.name
    : other.type === "constant" && one.value === other.value;

const variablesOf = (literals: readonly Pick<Literal, "terms">[]): string[] =>
  literals.flatMap(({ terms }) =>
    terms.flatMap((term) => (term.type === "variable" ? [term.name] : [])),
  );
