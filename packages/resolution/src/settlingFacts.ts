/**
 * Which keys the rules could settle at all. Asking about a key adds a
 * `wanted` fact that every later question has to derive over, so a caller
 * with many keys leaves out the ones that can't come to anything.
 *
 * The facts that decide it are read off the rules themselves. A list kept
 * beside them would miss the next step somebody adds, and every key that
 * only takes that step would go unasked.
 */

import { RESOLUTION_RULES } from "./index.js";

import type { Database, Rule } from "@suss/datalog";

/** A fact the source states, and the column of it a key is in. */
export interface SettlingFact {
  readonly relation: string;
  readonly column: number;
}

/** What a caller reads once it has asked: the function or object, and the object behind a call. */
const ANSWERS = ["comesTo", "objectOf"];

/**
 * Every parameter has these. Whichever function makes the call decides what
 * a parameter is, so being one doesn't say that the rules can settle it.
 */
const PARAMETER_FACTS = new Set(["paramNamed", "paramOf"]);

/**
 * The facts one of which a key needs before the shared rules, or the ones a
 * language adds to them, can settle it on a function or an object.
 */
export function settlingFacts(
  languageRules: readonly Rule[] = [],
): SettlingFact[] {
  const rulesFor = rulesByHead([...RESOLUTION_RULES, ...languageRules]);
  const found = new Map<string, SettlingFact>();
  const read = new Set<string>();
  const pending = ANSWERS.map((relation) => ({ relation, column: 0 }));
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (read.has(placeOf(at))) {
      continue;
    }

    read.add(placeOf(at));
    for (const one of rulesFor.get(at.relation) ?? []) {
      const places = placesInBody(one, at.column);
      const stated = places.filter((place) => !rulesFor.has(place.relation));
      const own = stated.find((place) => !PARAMETER_FACTS.has(place.relation));
      if (own !== undefined) {
        found.set(placeOf(own), own);
      } else if (stated.length === 0) {
        pending.push(...places.slice(0, 1));
      }
    }
  }
  return [...found.values()];
}

/** Whether the rules can settle this key on anything, given what the source states about it. */
export function couldBeSettled(
  db: Database,
  key: string,
  facts: readonly SettlingFact[],
): boolean {
  return facts.some(
    ({ relation, column }) => db.lookup(relation, column, key).length > 0,
  );
}

function rulesByHead(rules: readonly Rule[]): Map<string, Rule[]> {
  const found = new Map<string, Rule[]>();
  for (const one of rules) {
    const already = found.get(one.head.relation);
    if (already === undefined) {
      found.set(one.head.relation, [one]);
    } else {
      already.push(one);
    }
  }
  return found;
}

/** Everywhere a rule's body has the value it concludes something about in this column. */
function placesInBody(one: Rule, column: number): SettlingFact[] {
  const asked = one.head.terms[column];
  return one.body.flatMap((literal) =>
    literal.terms.flatMap((term, at) =>
      asked?.type === "variable" &&
      term.type === "variable" &&
      term.name === asked.name
        ? [{ relation: literal.relation, column: at }]
        : [],
    ),
  );
}

function placeOf({ relation, column }: SettlingFact): string {
  return `${relation}/${column}`;
}
