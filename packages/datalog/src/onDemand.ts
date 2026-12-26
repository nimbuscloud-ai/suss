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

import { onlyFilters } from "./comparison.js";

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
  /** The relation the rewritten rules put the rows that were asked for in. */
  fills: string;
}

/** Where to read which rows of a relation stated late the rules look for. */
export interface LookedFor {
  /** The base relation the caller states late. */
  relation: string;
  /** The relation whose rows say what is looked for. */
  from: string;
  /**
   * For each column of `relation`, the column of `from` with the value
   * looked for, or null when that column can be anything.
   */
  columns: readonly (number | null)[];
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

/** The values that rules looked for in the facts. See `notingLookups`. */
export const LOOKED_UP = "lookedUp";

/** Whether the rules `notingLookups` adds fill this relation. */
export const isLookup = (relation: string): boolean =>
  relation === LOOKED_UP || relation.startsWith(`${LOOKED_UP}:`);

/** A rewritten program with these rules added, whose rows go with a question's. */
export function withRules(
  program: OnDemandRules,
  added: readonly Rule[],
): OnDemandRules {
  const rules = [...program.rules, ...added];
  demandRewrites.add(rules);
  const late = lateReads.get(program.rules);
  if (late !== undefined) {
    lateReads.set(rules, late);
  }

  const heads = added.map(({ head }) => head.relation);
  return {
    ...program,
    rules,
    demandDriven: [...new Set([...program.demandDriven, ...heads])],
  };
}

interface LateReads {
  statedLate: ReadonlySet<string>;
  lookedFor: ReadonlyMap<string, LookedFor>;
}

const NOTHING_LATE: LateReads = { statedLate: new Set(), lookedFor: new Map() };

const lateReads = new WeakMap<Rule[], LateReads>();

/** The relations each rule array was last checked for; see `lookedForBy`. */
const readyFor = new WeakMap<Rule[], ReadonlySet<string>>();

/**
 * Rewrite `rules` so the relations listed in `complete` still come out
 * whole and everything else is derived only where those relations reach.
 *
 * Demand enters as ordinary facts, as `asked` does in `answer(x, z) <-
 * asked(x), comesTo(x, z)`. Relations no complete relation reaches are
 * dropped. Negation is rejected, since `not p(x)` can be true of a
 * smaller relation where it was false of the whole one. `notStated` is
 * allowed, since no rule derives its relation.
 *
 * `statedLate` lists the base relations whose rows the caller states once
 * a rule looks for them, through `Database.stateLate`. A rule that would
 * read every row of one is refused, and so is `notStated` on one, whose
 * rows may not be there yet.
 */
export function deriveOnDemand(
  rules: Rule[],
  complete: readonly string[],
  statedLate: readonly string[] = [],
): OnDemandRules {
  const negated = rules.find((r) =>
    r.body.some(
      (l) =>
        l.negated && (l.stated !== true || statedLate.includes(l.relation)),
    ),
  );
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
  const late = new Set(statedLate);
  const derived = statedLate.find(derives);
  if (derived !== undefined) {
    throw new Error(`a rule derives "${derived}", so no caller can state it`);
  }
  const labels = labelColumns(rules, derives);
  const walks = walkEnds(rules, derives, labels);

  const inOrder = orderedOnce(labels);
  let inFull: ReadonlySet<string> = new Set(complete);
  let asked = askedWays(rulesByHead, inOrder, inFull, walks);
  let found = askedInFull(asked, inFull);
  while (found.size > inFull.size) {
    inFull = found;
    asked = askedWays(rulesByHead, inOrder, inFull, walks);
    found = askedInFull(asked, inFull);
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
  const lookedFor = new Map<string, LookedFor>();
  const already = new Set<string>();
  const emit = (r: Rule): void => {
    const key = JSON.stringify(r);
    if (!already.has(key)) {
      already.add(key);
      rewritten.push(r);
    }
  };

  for (const adorned of asked.values()) {
    if (anyBound(adorned.adornment)) {
      const fills = nameOf(adorned.relation, adorned.adornment);
      const demand = demandOn(adorned.relation, adorned.adornment);
      demandDriven.add(fills);
      demandDriven.add(demand);
      demands.push({
        relation: adorned.relation,
        bound: adorned.adornment,
        demand,
        fills,
      });
    }
    for (const written of rulesByHead.get(adorned.relation) ?? []) {
      const r = inOrder(written, adorned.adornment);
      const guard = anyBound(adorned.adornment)
        ? [
            positiveLiteral(
              demandOn(adorned.relation, adorned.adornment),
              boundTerms(r.head.terms, adorned.adornment),
            ),
          ]
        : [];
      const adornments = bodyAdornments(
        r,
        adorned.adornment,
        derives,
        inFull,
        walks,
      );
      const body: Literal[] = [];
      r.body.forEach((literal, at) => {
        const adornment = adornments[at];
        const premises = [...guard, ...body];
        if (late.has(literal.relation)) {
          const { looked, rule } = lookFor(literal, premises, r.head.relation);
          lookedFor.set(JSON.stringify(looked), looked);
          if (rule !== null) {
            demandDriven.add(rule.head.relation);
            emit(rule);
          }
        }

        if (adornment !== null && anyBound(adornment)) {
          const demand = positiveLiteral(
            demandOn(literal.relation, adornment),
            boundTerms(literal.terms, adornment),
          );
          if (!sameLiteral(premises, demand)) {
            emit({ head: demand, body: premises });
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
      emit({
        head: {
          relation: nameOf(adorned.relation, adorned.adornment),
          terms: r.head.terms,
        },
        body: [...guard, ...body],
      });
    }
  }

  demandRewrites.add(rewritten);
  lateReads.set(rewritten, { statedLate: late, lookedFor });
  return { rules: rewritten, demandDriven: [...demandDriven], demands };
}

/**
 * Where to read which rows of the relations stated late these rules look
 * for. Throws for rules that read one of `relations` without being built
 * for it, since they would miss what an unstated row leads to.
 */
export function lookedForBy(
  rules: Rule[],
  relations: ReadonlySet<string>,
): Iterable<LookedFor> {
  const built = lateReads.get(rules) ?? NOTHING_LATE;
  if (readyFor.get(rules) !== relations) {
    const missed = rules
      .flatMap((r) => r.body)
      .find(
        ({ relation }) =>
          relations.has(relation) && !built.statedLate.has(relation),
      );
    if (missed !== undefined) {
      throw new Error(
        `these rules read "${missed.relation}", whose rows are stated late, so deriveOnDemand needs it in statedLate`,
      );
    }
    readyFor.set(rules, relations);
  }
  return built.lookedFor.values();
}

/**
 * Where to read which rows of a relation stated late a rule looks for, and
 * the rule that writes them down. One premise has the values already, so its
 * own rows are read and nothing is derived.
 */
function lookFor(
  literal: Literal,
  premises: readonly Literal[],
  head: string,
): { looked: LookedFor; rule: Rule | null } {
  const bound = new Set(
    premises.flatMap(({ terms }) =>
      terms.flatMap((term) => (term.type === "variable" ? [term.name] : [])),
    ),
  );
  const known = literal.terms.filter(
    (term) => term.type === "variable" && bound.has(term.name),
  );
  if (known.length === 0) {
    throw new Error(
      `"${literal.relation}" cannot be stated late: a rule for "${head}" looks for every row of it`,
    );
  }
  const written: Literal =
    premises.length === 1
      ? (premises[0] as Literal)
      : positiveLiteral(
          `wanted:${literal.relation}:${adornmentKey(literal.terms.map((term) => known.includes(term)))}`,
          known,
        );
  return {
    looked: {
      relation: literal.relation,
      from: written.relation,
      columns: literal.terms.map((term) =>
        known.includes(term) ? columnOf(term, written) : null,
      ),
    },
    rule: premises.length === 1 ? null : { head: written, body: [...premises] },
  };
}

/** The first column of a literal that this variable is written in. */
const columnOf = (term: Term, literal: Literal): number =>
  literal.terms.findIndex(
    (one) =>
      one.type === "variable" &&
      term.type === "variable" &&
      one.name === term.name,
  );

/**
 * Every way the program asks for each relation, starting from the ones in
 * `inFull`. A question about part of one of those reads the rows that are
 * there already, so it isn't asked again under the columns it fixes.
 */
function askedWays(
  rulesByHead: ReadonlyMap<string, readonly Rule[]>,
  inOrder: InOrder,
  inFull: ReadonlySet<string>,
  walks: WalkEnds,
): Map<string, AdornedRelation> {
  const asked = new Map<string, AdornedRelation>();
  const pending: AdornedRelation[] = [];
  const want = (adorned: AdornedRelation): void => {
    const key = keyOf(adorned);
    if (!asked.has(key)) {
      asked.set(key, adorned);
      pending.push(adorned);
    }
  };

  for (const relation of inFull) {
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
      const r = inOrder(written, adorned.adornment);
      const adornments = bodyAdornments(
        r,
        adorned.adornment,
        (relation) => rulesByHead.has(relation),
        inFull,
        walks,
      );
      r.body.forEach((literal, at) => {
        const adornment = adornments[at];
        if (adornment !== null) {
          want({ relation: literal.relation, adornment });
        }
      });
    }
  }
  return asked;
}

/** The relations in `inFull`, and each one that some rule asks for with none of its columns fixed. */
function askedInFull(
  asked: ReadonlyMap<string, AdornedRelation>,
  inFull: ReadonlySet<string>,
): ReadonlySet<string> {
  const found = new Set(inFull);
  for (const { relation, adornment } of asked.values()) {
    if (!anyBound(adornment)) {
      found.add(relation);
    }
  }
  return found;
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

/** A rule as `boundFirst` orders it for one way to ask for its head. */
type InOrder = (r: Rule, headAdornment: Adornment) => Rule;

/** Orders each rule once, since the rewrite goes through the program several times. */
function orderedOnce(labels: LabelColumns): InOrder {
  const ordered = new Map<Rule, Map<string, Rule>>();
  return (r, headAdornment) => {
    const ways = ordered.get(r) ?? new Map<string, Rule>();
    const key = adornmentKey(headAdornment);
    const known = ways.get(key) ?? boundFirst(r, headAdornment, labels);
    ordered.set(r, ways.set(key, known));
    return known;
  };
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

  const isReady = (literal: Literal): boolean =>
    literal.terms.every(
      (term) => term.type === "constant" || bound.has(term.name),
    );

  const remaining = r.body.filter((literal) => !onlyFilters(literal));
  const checks = r.body.filter(onlyFilters);
  const body: Literal[] = [];
  // A check goes in as soon as its variables are bound, so a row it turns
  // away asks for nothing further along the body.
  const takeReadyChecks = (): void => {
    for (let at = checks.length - 1; at >= 0; at--) {
      if (isReady(checks[at])) {
        body.push(...checks.splice(at, 1));
      }
    }
  };
  while (remaining.length > 0) {
    takeReadyChecks();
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
  return { head: r.head, body: [...body, ...checks] };
}

/** Whether the term is a variable that is one of these terms too. */
const isAmong = (term: Term, terms: readonly Term[]): boolean =>
  term.type === "variable" &&
  terms.some((one) => one.type === "variable" && one.name === term.name);

/**
 * The relations that follow a value from their first column, each with the
 * columns that say where it arrives. A rule that checks one end of such a
 * walk asks for every end, because the rules behind it do so anyway:
 *
 * - `leadsTo(x, z) <- leadsTo(x, y), edge(y, z)` reads everything `x`
 *   leads to before it compares anything with `z`. So `leadsTo` is a walk,
 *   and `edge` is its step, which it reads from every `y` on the way.
 * - `comesTo(x, z) <- leadsTo(x, z), func(z)` passes its check on to a
 *   walk from the same `x`, so it's one too.
 *
 * A rule counts only if a check of its head would read that literal first.
 */
function walkEnds(
  rules: readonly Rule[],
  derives: (relation: string) => boolean,
  labels: LabelColumns,
): WalkEnds {
  const ends = new Map<string, Set<number>>();
  /** Adds the columns where the literal has one of these terms, and says whether any is new. */
  const endsAt = (
    { relation, terms }: Pick<Literal, "relation" | "terms">,
    arrived: readonly Term[],
  ): boolean => {
    const known = ends.get(relation) ?? new Set<number>();
    const before = known.size;
    terms.forEach((term, column) => {
      if (column > 0 && isAmong(term, arrived)) {
        known.add(column);
      }
    });
    if (known.size > before) {
      ends.set(relation, known);
    }
    return known.size > before;
  };

  const withBody = rules.filter((r) => r.body.length > 0);
  const checks = withBody.flatMap((r) => {
    const everyColumn = r.head.terms.map(() => true);
    const [first, ...rest] = boundFirst(r, everyColumn, labels).body;
    return derives(first.relation) && isAmong(first.terms[0], [r.head.terms[0]])
      ? [{ head: r.head, first, rest }]
      : [];
  });

  for (const { head, first, rest } of checks) {
    if (first.relation !== head.relation) {
      continue;
    }
    // A column with a constant here says how a value was followed.
    const arrived = head.terms.filter(
      (term, column) =>
        first.terms[column].type === "variable" && !isAmong(term, first.terms),
    );
    endsAt(head, arrived);
    const [step, ...others] = rest;
    const isStep =
      step !== undefined &&
      others.length === 0 &&
      derives(step.relation) &&
      isAmong(step.terms[0], first.terms.slice(1));
    if (isStep) {
      endsAt(step, arrived);
    }
  }

  let grew = true;
  while (grew) {
    grew = false;
    for (const { head, first } of checks) {
      const reached = ends.get(first.relation);
      const arrived = first.terms.filter((_, column) => reached?.has(column));
      if (endsAt(head, arrived)) {
        grew = true;
      }
    }
  }
  return ends;
}

/** Where a walk arrives, by relation. */
type WalkEnds = ReadonlyMap<string, ReadonlySet<number>>;

/** A walk from a value the rule knows, asked for every end it has. */
const askedFromStart = (
  adornment: Adornment,
  ends: ReadonlySet<number> | undefined,
): Adornment =>
  adornment[0] && ends !== undefined
    ? adornment.map((bound, column) => bound && !ends.has(column))
    : adornment;

/**
 * How each body literal is bound when the join reaches it, in body order,
 * or null where the literal refers to a relation no rule derives. Base
 * relations need no demand: their facts are all there already. Neither do
 * the ones in `inFull`, so none of their columns counts as bound.
 */
function bodyAdornments(
  r: Rule,
  headAdornment: Adornment,
  derives: (relation: string) => boolean,
  inFull: ReadonlySet<string>,
  walks: WalkEnds,
): (Adornment | null)[] {
  const bound = new Set<string>();
  r.head.terms.forEach((term, column) => {
    if (headAdornment[column] && term.type === "variable") {
      bound.add(term.name);
    }
  });
  return r.body.map((literal) => {
    const wanted = !inFull.has(literal.relation);
    const adornment = derives(literal.relation)
      ? askedFromStart(
          literal.terms.map(
            (term) =>
              wanted && (term.type === "constant" || bound.has(term.name)),
          ),
          walks.get(literal.relation),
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
