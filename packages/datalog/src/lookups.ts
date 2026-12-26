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

import { derivedUnasked } from "./leads.js";
import { LOOKED_UP, withRules } from "./onDemand.js";

import type { Literal, Rule } from "./index.js";
import type { OnDemandRules } from "./onDemand.js";

const built = new WeakMap<OnDemandRules, OnDemandRules>();

/**
 * The same program, which also writes down each value that a rule looks
 * for in the facts and that no other row of the question has. `asking`
 * lists the relations a caller puts its questions in.
 */
export function notingLookups(
  program: OnDemandRules,
  asking: ReadonlySet<string>,
): OnDemandRules {
  const known = built.get(program);
  if (known !== undefined) {
    return known;
  }
  const noting = withRules(program, lookupRules(program, asking));
  built.set(program, noting);
  return noting;
}

function lookupRules(
  program: OnDemandRules,
  asking: ReadonlySet<string>,
): Rule[] {
  const isNoted = notedIn(program, asking);
  const recorded = new Recorded();
  const demands = new Set(program.demands.map(({ demand }) => demand));
  for (const { head, body } of program.rules) {
    if (demands.has(head.relation) && body.some(isNoted)) {
      recorded.add(body, variablesOf([head]));
    }
  }

  // Shortest first, so a value that a longer body would repeat is there.
  const lookups = program.rules
    .flatMap(({ body }) => lookupsIn(body, isNoted))
    .sort((a, b) => a.premises.length - b.premises.length);
  const rules: Rule[] = [];
  for (const { premises, value } of lookups) {
    if (!recorded.has(premises, value)) {
      recorded.add(premises, [value]);
      rules.push({
        head: {
          relation: LOOKED_UP,
          terms: [{ type: "variable", name: value }],
        },
        body: premises,
      });
    }
  }
  return rules;
}

/** A variable that a literal looks up, and the part of the body before that literal. */
interface Lookup {
  premises: Literal[];
  value: string;
}

/** Each value one body looks up that only other facts gave it. */
function lookupsIn(
  body: readonly Literal[],
  isNoted: (literal: Literal) => boolean,
): Lookup[] {
  return body.flatMap((literal, at) => {
    const premises = body.slice(0, at);
    const noted = premises.filter(isNoted);
    if (isNoted(literal) || noted.length === 0) {
      return [];
    }
    const found = new Set(variablesOf(premises));
    const known = new Set(variablesOf(noted));
    return variablesOf([literal])
      .filter((value) => found.has(value) && !known.has(value))
      .map((value) => ({ premises, value }));
  });
}

/** Whether the notes from a question lead to the rows a literal matches. */
function notedIn(
  program: OnDemandRules,
  asking: ReadonlySet<string>,
): (literal: Literal) => boolean {
  const heads = new Set(program.rules.map(({ head }) => head.relation));
  const driven = new Set(program.demandDriven);
  const unasked = derivedUnasked(program.rules, asking);
  return ({ negated, relation }) =>
    !negated &&
    (asking.has(relation) ||
      driven.has(relation) ||
      (heads.has(relation) && !unasked.has(relation)));
}

/**
 * The variables of a body whose values some rule writes down whenever the
 * body matches. Two rules that start with the same literals share them,
 * whatever each of them calls its variables.
 */
class Recorded {
  private readonly byBody = new Map<string, Set<number>>();

  add(body: readonly Literal[], values: readonly string[]): void {
    const numbers = numbersIn(body);
    const text = textOf(body, numbers);
    const known = this.byBody.get(text) ?? new Set();
    this.byBody.set(text, known);
    for (const value of values) {
      known.add(numbers.get(value) as number);
    }
  }

  /** Whether the value is written down for this body, or for the literals it starts with. */
  has(body: readonly Literal[], value: string): boolean {
    const numbers = numbersIn(body);
    const number = numbers.get(value) as number;
    return body.some((_, at) =>
      this.byBody.get(textOf(body.slice(0, at + 1), numbers))?.has(number),
    );
  }
}

/** The variables of a body, numbered in the order they come up. */
function numbersIn(body: readonly Literal[]): Map<string, number> {
  return new Map([...new Set(variablesOf(body))].map((name, at) => [name, at]));
}

const textOf = (
  body: readonly Literal[],
  numbers: ReadonlyMap<string, number>,
): string =>
  JSON.stringify(
    body.map(({ relation, negated, terms }) => [
      relation,
      negated,
      terms.map((term) =>
        term.type === "variable" ? numbers.get(term.name) : [term.value],
      ),
    ]),
  );

const variablesOf = (literals: readonly Pick<Literal, "terms">[]): string[] =>
  literals.flatMap(({ terms }) =>
    terms.flatMap((term) => (term.type === "variable" ? [term.name] : [])),
  );
