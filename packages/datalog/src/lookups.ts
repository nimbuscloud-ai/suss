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
import { lookupOn, withRules } from "./onDemand.js";

import type { Literal, Rule, Term } from "./index.js";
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
  const rules = new Map<string, Rule>();
  for (const { body } of program.rules) {
    body.forEach((literal, at) => {
      const premises = body.slice(0, at);
      if (isNoted(literal) || !premises.some(isNoted)) {
        return;
      }
      const found = variablesOf(premises);
      const noted = variablesOf(premises.filter(isNoted));
      const values = variablesOf([literal]).filter((one) =>
        found.includes(one),
      );
      if (values.every((one) => noted.includes(one))) {
        return;
      }
      const one = lookupRule(literal, new Set(values), premises);
      rules.set(JSON.stringify(one), one);
    });
  }
  return [...rules.values()];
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

function lookupRule(
  { relation, terms }: Literal,
  values: ReadonlySet<string>,
  premises: Literal[],
): Rule {
  const isValue = (term: Term): boolean =>
    term.type === "variable" && values.has(term.name);
  return {
    head: {
      relation: lookupOn(relation, terms.map(isValue)),
      terms: terms.filter(isValue),
    },
    body: premises,
  };
}

const variablesOf = (literals: readonly Literal[]): string[] =>
  literals.flatMap(({ terms }) =>
    terms.flatMap((term) => (term.type === "variable" ? [term.name] : [])),
  );
