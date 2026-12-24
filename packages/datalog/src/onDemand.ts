/**
 * The magic sets rewrite, which derives only what somebody asked for.
 * Each derived relation gets a companion relation recording which of its
 * rows something is waiting on. That companion becomes the first literal
 * of each rule, and demand travels down each body the way the join binds
 * variables. The caller lists the relations that must come out complete;
 * every other derived relation is filled in only as far as those need.
 *
 * The rewritten program is positive, so it keeps the semi-naive resume
 * that a store evaluating after every wave of facts depends on. Demand
 * is an ordinary fact, so a new question is one more fact arriving, and
 * `clearRelations` can take the question back once its answer is read.
 * DESIGN.md has the worked examples and the costs.
 */

import type { Literal, Rule, Term } from "./index.js";

/**
 * Which of a literal's columns are already fixed by the time the join
 * reaches it: a constant, or a variable an earlier literal bound.
 */
type Adornment = readonly boolean[];

interface AdornedRelation {
  relation: string;
  adornment: Adornment;
}

const adornmentKey = (adornment: Adornment): string =>
  adornment.map((bound) => (bound ? "b" : "f")).join("");

const anyBound = (adornment: Adornment): boolean => adornment.some(Boolean);

const keyOf = ({ relation, adornment }: AdornedRelation): string =>
  `${relation}/${adornmentKey(adornment)}`;

const boundTerms = (terms: Term[], adornment: Adornment): Term[] =>
  terms.filter((_, column) => adornment[column]);

const positiveLiteral = (relation: string, terms: Term[]): Literal => ({
  relation,
  terms,
  negated: false,
});

const demandRewrites = new WeakSet<Rule[]>();

/**
 * Whether `deriveOnDemand` produced this rule array. The evaluator
 * refuses to tag such rules: tags would follow the rewritten rules
 * rather than the ones the caller wrote.
 */
export const isDemandRewritten = (rules: Rule[]): boolean =>
  demandRewrites.has(rules);

/** One demand relation the rewrite created, and what its rows say. */
export interface Demand {
  /** The relation whose rows are being waited on. */
  relation: string;
  /** Which columns of that relation a demand row fixes. */
  bound: readonly boolean[];
  /**
   * The demand relation's name. Each of its rows lists the bound
   * columns' values, in the relation's column order.
   */
  demand: string;
}

/** A rewritten rule set, and which of its relations demand restricts. */
export interface OnDemandRules {
  /** The rewritten rules, ready to evaluate. */
  rules: Rule[];
  /**
   * The relations derived only where a demand fact reaches them, the
   * demand relations included. Every one of these is empty until
   * somebody asks, and only the complete relations are derived from
   * them, so a caller between questions can clear the lot and keep the
   * answers.
   */
  demandDriven: string[];
  /**
   * The demand relations by what they ask for, so a caller can read
   * what the rules are waiting on and go and get it: a store that
   * loads facts lazily reads the demand on a module's exports and
   * extracts that module.
   */
  demands: Demand[];
}

/**
 * Rewrite `rules` so the relations listed in `complete` still come out
 * whole and everything else is derived only where those relations reach.
 *
 * Demand enters as ordinary facts. Give a complete relation a rule whose
 * first literal is a base relation the caller asserts, as in `answer(x,
 * z) <- asked(x), comesTo(x, z)`, and the rewrite turns each `asked`
 * fact into demand for one value's chain.
 *
 * Relations no complete relation reaches are dropped, so a caller reading
 * a relation it did not list gets nothing. Negation is rejected: a
 * demand-restricted relation is smaller than the one a negated literal
 * was written against, and a smaller relation makes `not p(x)` true where
 * it was false.
 */
export function deriveOnDemand(
  rules: Rule[],
  complete: readonly string[],
  // A demand rule waits for these when the rule it asks for reads one
  // later in its body. DESIGN.md says why their rows must not depend on
  // what the rules ask for.
  statedFirst: readonly string[] = [],
): OnDemandRules {
  const negated = rules.find((r) => r.body.some((l) => l.negated));
  if (negated !== undefined) {
    throw new Error(
      `cannot derive "${negated.head.relation}" on demand: its rule uses negation, ` +
        "and a relation derived only where somebody asked can make a negated literal match where it did not",
    );
  }

  const rulesByHead = new Map<string, Rule[]>();
  for (const r of rules) {
    const existing = rulesByHead.get(r.head.relation);
    if (existing === undefined) {
      rulesByHead.set(r.head.relation, [r]);
    } else {
      existing.push(r);
    }
  }

  const derives = (relation: string): boolean => rulesByHead.has(relation);
  const labels = labelColumns(rules, derives);

  const asked = new Map<string, AdornedRelation>();
  const pending: AdornedRelation[] = [];
  const want = (adorned: AdornedRelation): void => {
    const key = keyOf(adorned);
    if (!asked.has(key)) {
      asked.set(key, adorned);
      pending.push(adorned);
    }
  };

  for (const relation of complete) {
    const derivedBy = rulesByHead.get(relation);
    if (derivedBy === undefined) {
      throw new Error(
        `no rule derives "${relation}", so it cannot be asked for in full`,
      );
    }
    want({ relation, adornment: derivedBy[0].head.terms.map(() => false) });
  }

  while (pending.length > 0) {
    const adorned = pending.pop() as AdornedRelation;
    for (const written of rulesByHead.get(adorned.relation) ?? []) {
      const r = boundFirst(written, adorned.adornment, labels);
      const adornments = bodyAdornments(r, adorned.adornment, derives);
      r.body.forEach((literal, at) => {
        const adornment = adornments[at];
        if (adornment !== null) {
          want({ relation: literal.relation, adornment });
        }
      });
    }
  }

  const variantsOf = new Map<string, number>();
  for (const { relation } of asked.values()) {
    variantsOf.set(relation, (variantsOf.get(relation) ?? 0) + 1);
  }

  // A relation asked for only one way keeps its name, so a profile stays
  // readable and a caller can read a complete relation back under the name
  // it wrote. An unadorned variant is the whole relation, so it keeps it too.
  const nameOf = (relation: string, adornment: Adornment): string => {
    if (!anyBound(adornment) || variantsOf.get(relation) === 1) {
      return relation;
    }
    return `${relation}:${adornmentKey(adornment)}`;
  };

  const demandOn = (relation: string, adornment: Adornment): string =>
    `wanted:${nameOf(relation, adornment)}`;

  const rewritten: Rule[] = [];
  const demandDriven = new Set<string>();
  const demands: Demand[] = [];
  const already = new Map<string, Rule>();
  const waits = new Map<Rule, string[][]>();
  const emit = (r: Rule, waitsFor: string[]): void => {
    const key = JSON.stringify(r);
    const kept = already.get(key) ?? r;
    if (kept === r) {
      already.set(key, r);
      rewritten.push(r);
      waits.set(r, []);
    }
    waits.get(kept)?.push(waitsFor);
  };
  const stated = new Set(statedFirst.filter((relation) => !derives(relation)));
  const statedIn = (literals: readonly Literal[]): string[] => [
    ...new Set(
      literals
        .map((literal) => literal.relation)
        .filter((relation) => stated.has(relation)),
    ),
  ];

  for (const adorned of asked.values()) {
    if (anyBound(adorned.adornment)) {
      demandDriven.add(nameOf(adorned.relation, adorned.adornment));
      demandDriven.add(demandOn(adorned.relation, adorned.adornment));
      demands.push({
        relation: adorned.relation,
        bound: adorned.adornment,
        demand: demandOn(adorned.relation, adorned.adornment),
      });
    }
    for (const written of rulesByHead.get(adorned.relation) ?? []) {
      const r = boundFirst(written, adorned.adornment, labels);
      const guard = anyBound(adorned.adornment)
        ? [
            positiveLiteral(
              demandOn(adorned.relation, adorned.adornment),
              boundTerms(r.head.terms, adorned.adornment),
            ),
          ]
        : [];
      const adornments = bodyAdornments(r, adorned.adornment, derives);
      const body: Literal[] = [];
      r.body.forEach((literal, at) => {
        const adornment = adornments[at];
        if (adornment !== null && anyBound(adornment)) {
          const demand = positiveLiteral(
            demandOn(literal.relation, adornment),
            boundTerms(literal.terms, adornment),
          );
          const premises = [...guard, ...body];
          if (!sameLiteral(premises, demand)) {
            emit({ head: demand, body: premises }, statedIn(r.body.slice(at)));
          }
        }
        body.push(
          adornment === null
            ? literal
            : positiveLiteral(
                nameOf(literal.relation, adornment),
                literal.terms,
              ),
        );
      });
      emit(
        {
          head: {
            relation: nameOf(adorned.relation, adorned.adornment),
            terms: r.head.terms,
          },
          body: [...guard, ...body],
        },
        [],
      );
    }
  }

  const ready = rewritten.map((r) => withWaits(r, waits.get(r) ?? []));
  demandRewrites.add(ready);
  return { rules: ready, demandDriven: [...demandDriven], demands };
}

/**
 * The rule with what it waits for: one set per written rule it was made
 * for. When one of those has nothing to wait for, neither has the rule.
 */
function withWaits(r: Rule, sets: readonly string[][]): Rule {
  if (sets.some((one) => one.length === 0)) {
    return r;
  }
  const distinct = new Map(sets.map((one) => [[...one].sort().join(), one]));
  return { ...r, waitsFor: [...distinct.values()] };
}

/**
 * Whether the only premise is the conclusion itself. A rule saying that
 * a value is wanted because it is wanted derives nothing.
 */
const sameLiteral = (premises: Literal[], conclusion: Literal): boolean =>
  premises.length === 1 &&
  JSON.stringify(premises[0]) === JSON.stringify(conclusion);

/** The columns of each derived relation that the rules put constants in. */
type LabelColumns = ReadonlyMap<string, ReadonlySet<number>>;

/**
 * A column of a derived relation that some rule writes a constant into,
 * or matches against one, is a label column: a kind or a mode with a
 * handful of values, so fixing it narrows the relation little. Ordering
 * by bound columns leaves those out. Otherwise a derived literal with
 * only its labels fixed is demanded before the base literal that would
 * fix its key, and the demand asks for every row under that label. A
 * constant against a base relation filters on a value the caller
 * asserted, such as a property name, and still counts.
 */
function labelColumns(
  rules: Rule[],
  derives: (relation: string) => boolean,
): LabelColumns {
  const labels = new Map<string, Set<number>>();
  const note = ({
    relation,
    terms,
  }: Pick<Literal, "relation" | "terms">): void => {
    if (!derives(relation)) {
      return;
    }
    terms.forEach((term, column) => {
      if (term.type === "constant") {
        const columns = labels.get(relation) ?? new Set<number>();
        columns.add(column);
        labels.set(relation, columns);
      }
    });
  };
  for (const r of rules) {
    note(r.head);
    r.body.forEach(note);
  }
  return labels;
}

/**
 * The rule with its body in the order demand should travel: at each
 * step, the literal with the most columns a bound variable fixes, label
 * columns and constants aside, and written order between equals. DESIGN.md shows what
 * written order costs when the head binds a column the body's first
 * literal does not mention.
 */
function boundFirst(
  r: Rule,
  headAdornment: Adornment,
  labels: LabelColumns,
): Rule {
  const bound = new Set<string>();
  r.head.terms.forEach((term, column) => {
    if (headAdornment[column] && term.type === "variable") {
      bound.add(term.name);
    }
  });
  const boundColumns = (literal: Literal): number =>
    literal.terms.filter(
      (term, column) =>
        !labels.get(literal.relation)?.has(column) &&
        term.type === "variable" &&
        bound.has(term.name),
    ).length;

  const remaining = [...r.body];
  const body: Literal[] = [];
  while (remaining.length > 0) {
    let pick = 0;
    for (let at = 1; at < remaining.length; at++) {
      if (boundColumns(remaining[at]) > boundColumns(remaining[pick])) {
        pick = at;
      }
    }
    const [literal] = remaining.splice(pick, 1);
    body.push(literal);
    for (const term of literal.terms) {
      if (term.type === "variable") {
        bound.add(term.name);
      }
    }
  }
  return { head: r.head, body };
}

/**
 * How each body literal is bound when the join reaches it, in body order,
 * or null where the literal refers to a relation no rule derives. Base
 * relations need no demand: their facts are all there already.
 */
function bodyAdornments(
  r: Rule,
  headAdornment: Adornment,
  derives: (relation: string) => boolean,
): (Adornment | null)[] {
  const bound = new Set<string>();
  r.head.terms.forEach((term, column) => {
    if (headAdornment[column] && term.type === "variable") {
      bound.add(term.name);
    }
  });
  return r.body.map((literal) => {
    const adornment = derives(literal.relation)
      ? literal.terms.map(
          (term) => term.type === "constant" || bound.has(term.name),
        )
      : null;
    for (const term of literal.terms) {
      if (term.type === "variable") {
        bound.add(term.name);
      }
    }
    return adornment;
  });
}
