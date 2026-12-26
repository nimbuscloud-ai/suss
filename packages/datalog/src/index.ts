/**
 * @suss/datalog, a small semi-naïve Datalog evaluator with stratified
 * negation, and the rules engine behind suss's derived program facts:
 * reachable closures, wrapper resolution, throw propagation, origin
 * chains. Rules are plain data (`Rule`) rather than code, so the same
 * rules can later run on a faster engine, or be read on their own.
 *
 * It is pure TypeScript with no dependencies, because the npm-shipped
 * CLI cannot require a native binary. Negation is stratified, so a
 * negation cycle throws at evaluation time rather than quietly giving a
 * wrong answer. Joins are nested-loop with hash indexing on bound
 * positions, which suits the thousands of tuples extraction produces.
 */

import { FactIndex, type FactKey } from "./factIndex.js";
import {
  boundHeadSlots,
  type CompiledFilter,
  type ConstantColumns,
  followingStep,
  groundFilter,
  headTuple,
  type JoinPlan,
  type LiteralStep,
  type SharedLiteral,
  type StepPlan,
  unboundFilter,
  unify,
} from "./joinPlan.js";
import { type GoneThrough, type LateRows, stateLookedFor } from "./lateRows.js";
import { isDemandRewritten, type LookedFor } from "./onDemand.js";
import {
  chargeEngine,
  chargeEvaluation,
  chargeEvaluationRows,
  chargeRelationSizes,
  chargeRound,
  chargeRule,
  isProfiling,
} from "./profile.js";
import {
  addToBucket,
  addToCombined,
  bucketIn,
  columnIndex,
  type Found,
  fileUnder,
  findCombinedSlots,
  isLone,
  type Relation,
  relationNameId,
  removeTuples,
  sizeOf,
  storedTuplesOf,
  tuplesIn,
} from "./relation.js";
import {
  addToDelta,
  createDelta,
  type Delta,
  planStratum,
  rulesReadingDelta,
  type Stratum,
  setDeltaRows,
} from "./stratum.js";

import type { LeadNotes } from "./leads.js";

export { atMost, differs, less } from "./comparison.js";
export {
  type ConfidenceLevel,
  confidence,
  confidenceWith,
} from "./confidence.js";
export {
  derivedUnasked,
  type Lead,
  LeadNotes,
  type LeadPlan,
  planLeads,
} from "./leads.js";
export { type LiveRules, liveRules } from "./liveRules.js";
export {
  columnsJoinedTo,
  type FactColumn,
  type LookupOptions,
  notingLookups,
} from "./lookups.js";
export {
  type Demand,
  deriveOnDemand,
  isLookup,
  LOOKED_UP,
  type OnDemandRules,
} from "./onDemand.js";
export {
  type AbandonedQuestion,
  chargeAbandoned,
  chargeGroupClosed,
  chargeGroupQuestion,
  chargeQuestion,
  type EvaluationProfile,
  formatProfile,
  type GroupTally,
  profileEvaluation,
  profileEvaluationAsync,
  type QuestionOutcome,
  type QuestionTally,
  type RuleCost,
} from "./profile.js";
export { tupleKey, tupleKeyParts } from "./tupleKey.js";
export {
  type Proof,
  type ProofDerived,
  type ProofOptions,
  proofOf,
  Witness,
  type WitnessTag,
  witnesses,
} from "./witness.js";

export type { LateRows } from "./lateRows.js";

/** Tuple values. Callers intern richer identities (AST nodes, summaries) to atoms. */
export type Atom = string | number;

export type Tuple = readonly Atom[];

/** A term in a rule literal: a variable to bind or a constant to match. */
export type Term =
  | { type: "variable"; name: string }
  | { type: "constant"; value: Atom };

/** Shorthand constructors, so rules stay readable without a parser. */
export const variable = (name: string): Term => ({ type: "variable", name });
export const constant = (value: Atom): Term => ({ type: "constant", value });

export interface Literal {
  relation: string;
  terms: Term[];
  /**
   * Negation-as-failure. A negated literal matches when no fact in the
   * (fully evaluated, lower-stratum) relation unifies with it. Every
   * variable in a negated literal must be bound by a positive literal
   * earlier in the body.
   */
  negated: boolean;
  /** Set by `notStated`, and true only on a negated literal. */
  stated?: true;
}

export const lit = (relation: string, ...terms: Term[]): Literal => ({
  relation,
  terms,
  negated: false,
});

export const notLit = (relation: string, ...terms: Term[]): Literal => ({
  relation,
  terms,
  negated: true,
});

/**
 * Negation of a fact the caller states and no rule derives. The caller
 * promises to state it no later than the other facts the rule joins, so
 * nothing concluded without it is ever taken back. A rule set with only
 * this kind of negation still resumes, and can be derived on demand.
 */
export const notStated = (relation: string, ...terms: Term[]): Literal => ({
  relation,
  terms,
  negated: true,
  stated: true,
});

export interface Rule {
  head: { relation: string; terms: Term[] };
  body: Literal[];
  /** The name a proof shows for this rule. `ruleLabel` renders a default without it. */
  name?: string;
}

export const rule = (
  relation: string,
  terms: Term[],
  body: Literal[],
  name?: string,
): Rule =>
  name === undefined
    ? { head: { relation, terms }, body }
    : { head: { relation, terms }, body, name };

const literalName = (literal: Literal): string =>
  literal.negated ? `!${literal.relation}` : literal.relation;

/**
 * The label a proof prints for a rule: the name the caller gave it, or
 * the head and body relations, as in `path :- path, !blocked`. Two
 * rules over the same relations get the same default label, which is
 * why a witness keeps the `Rule` object itself and renders it only
 * when asked.
 */
export const ruleLabel = (r: Rule): string =>
  r.name ?? `${r.head.relation} :- ${r.body.map(literalName).join(", ")}`;

// ---------------------------------------------------------------------------
// Tuple store
// ---------------------------------------------------------------------------

/** What `add` did: a new fact, a better tag on an existing one, or nothing. */
export type AddOutcome = "added" | "improved" | "unchanged";

/**
 * A retract takes its tuples out of the indexes one by one when they are
 * fewer than one in this many of the relation's tuples, and drops the
 * indexes for a rebuild otherwise.
 */
const FEW_REMOVED = 16;

/** A set of facts per relation, with O(1) membership. */
export class Database {
  private readonly store = new Map<string, Relation>();

  /** @internal Every relation created on this database, indexed by its dense `id`. */
  readonly relations: Relation[] = [];

  /** @internal Every relation created on this database, indexed by its process-wide `nameId`. */
  readonly byNameId: (Relation | undefined)[] = [];

  /** @internal Every rule set state tracking this database, for incremental dirty marks. */
  readonly ruleStates: RuleSetState[] = [];

  /** @internal RuleSetState indexed by RuleSetShape.id for O(1) lookup. */
  statesByShapeId: (RuleSetState | undefined)[] = [];

  /** @internal RuleSetState indexed by rule-set JSON signature so identical Rule[] share state. */
  readonly statesBySignature = new Map<string, RuleSetState>();

  /** @internal Nesting depth of active evaluate() calls on this database. */
  derivingDepth = 0;

  /** Which rows led to which, for a caller that keeps the rows of many questions. */
  leadNotes: LeadNotes | null = null;

  /** @internal See `stateLate`. */
  late: LateRows | null = null;

  /** @internal Which of the rows that say what is looked for `late` was already asked about. */
  readonly goneThrough = new Map<LookedFor, GoneThrough>();

  /** @internal Per join plan, by its id, the relation behind each body literal. */
  joinRelations: (readonly (Relation | undefined)[] | undefined)[] = [];

  /** @internal Per join plan, by its id, the head relation once this rule has derived a fact. */
  headRelations: (Relation | undefined)[] = [];

  /** @internal Look up or create a relation object by name. */
  ensureRelation(name: string): Relation {
    const existing = this.store.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const nameId = relationNameId(name);
    const created: Relation = {
      id: this.relations.length,
      nameId,
      name,
      index: new FactIndex(),
      tuples: [],
      columns: [],
      combined: new Map(),
    };
    this.relations.push(created);
    this.byNameId[nameId] = created;
    this.store.set(name, created);
    return created;
  }

  /**
   * The key this relation gives a tuple, whether or not the fact is
   * present. Evaluation keys its ledger of derived facts by it. Nothing
   * outside this module accepts a key.
   */
  keyFor(relationName: string, tuple: Tuple): FactKey {
    return this.ensureRelation(relationName).index.key(tuple);
  }

  /**
   * Add a fact, or merge a tag into one already present. A new fact
   * stores `tag` when one is given. For a fact already present,
   * `merge` gets the stored tag (undefined when there is none) and the
   * incoming one; returning anything but the stored value stores the
   * result and reports "improved".
   */
  add(
    relationName: string,
    tuple: Tuple,
    tag?: unknown,
    merge?: (stored: unknown, incoming: unknown) => unknown,
  ): AddOutcome {
    const relation = this.ensureRelation(relationName);
    return this.addKey(relation, relation.index.key(tuple), tag, merge);
  }

  /** @internal Add the fact this key of the relation is for, without looking the tuple up again. */
  addKey(
    relation: Relation,
    key: FactKey,
    tag?: unknown,
    merge?: (stored: unknown, incoming: unknown) => unknown,
  ): AddOutcome {
    const index = relation.index;
    const tuple = key.tuple;
    if (index.has(key)) {
      let outcome: AddOutcome = "unchanged";
      if (merge !== undefined) {
        const stored = index.tagOf(key);
        const merged = merge(stored, tag);
        if (merged !== stored) {
          index.setTag(key, merged);
          outcome = "improved";
        }
      }
      // The caller now owns a fact it asserted, even one evaluation had
      // already derived, so retracting conclusions later must leave this
      // one alone. A rule deriving the same fact twice changes nothing.
      if (this.derivingDepth === 0) {
        claimFact(this, relation.name, key);
      }
      return outcome;
    }
    index.put(key, tag);
    const prevLen = relation.tuples.length;
    relation.tuples.push(tuple);
    const states = this.ruleStates;
    for (let i = 0; i < states.length; i++) {
      const st = states[i];
      if (st.validMarks && (st.marks[relation.id] ?? 0) === prevLen) {
        st.dirty.push(relation);
      }
    }
    for (let column = 0; column < relation.columns.length; column++) {
      const buckets = relation.columns[column];
      const value = tuple[column];
      if (buckets !== undefined && value !== undefined) {
        fileUnder(buckets, value, tuple);
      }
    }
    for (const combined of relation.combined.values()) {
      addToCombined(combined, tuple);
    }
    return "added";
  }

  /**
   * Leaves out rows of these relations until a rule or a `lookup` looks
   * for them. `facts`, `has` and `size` see the rows stated so far.
   */
  stateLate(rows: LateRows): void {
    this.late = rows;
    this.goneThrough.clear();
  }

  /** The tag stored for this fact, or undefined when there is none. */
  tagOf(relationName: string, tuple: Tuple): unknown {
    const relation = this.store.get(relationName);
    if (relation === undefined) {
      return undefined;
    }
    const key = relation.index.find(tuple);
    return key === undefined ? undefined : relation.index.tagOf(key);
  }

  has(relationName: string, tuple: Tuple): boolean {
    return this.store.get(relationName)?.index.find(tuple) !== undefined;
  }

  facts(relationName: string): readonly Tuple[] {
    return this.store.get(relationName)?.tuples ?? [];
  }

  /**
   * The facts with `value` at `column`. Once one of a literal's terms
   * is already bound, the join uses this instead of scanning the whole
   * relation.
   *
   * A column is indexed the first time somebody asks for it and stays
   * up to date after that, so a relation nobody joins on this way never
   * gets an index.
   */
  lookup(relationName: string, column: number, value: Atom): readonly Tuple[] {
    if (this.late?.relations.has(relationName)) {
      this.late.state(relationName, column, value);
    }
    const relation = this.store.get(relationName);
    return relation === undefined ? [] : bucketIn(relation, column, value);
  }

  /** @internal The join resolves a literal's relation once, then narrows on each fixed column. */
  relationOf(relationName: string): Relation | undefined {
    return this.store.get(relationName);
  }

  /**
   * Remove facts from a relation. Returns how many were actually there.
   *
   * When a rule set uses negation, a new fact can invalidate an old
   * conclusion, so evaluation calls this to remove what it derived last
   * time. Callers rarely need it.
   */
  retract(relationName: string, tuples: Iterable<Tuple>): number {
    const relation = this.store.get(relationName);
    if (relation === undefined) {
      return 0;
    }
    const index = relation.index;
    const going = new Set<FactKey>();
    const gone: Tuple[] = [];
    for (const tuple of tuples) {
      const key = index.find(tuple);
      if (key !== undefined && !going.has(key)) {
        going.add(key);
        gone.push(tuple);
      }
    }
    if (going.size === 0) {
      return 0;
    }
    for (const key of going) {
      index.remove(key);
    }
    // When nothing is left, reset the list instead of filtering every
    // tuple out of it.
    if (index.size === 0) {
      relation.tuples = [];
      index.clear();
      relation.columns.length = 0;
      relation.combined.clear();
      forgetFacts(this, relationName, going);
      return going.size;
    }
    for (const tuple of gone) {
      index.prune(tuple);
    }
    const stored =
      gone.length * FEW_REMOVED < relation.tuples.length
        ? storedTuplesOf(relation, gone)
        : null;
    if (stored !== null) {
      removeTuples(relation, stored);
    } else {
      relation.tuples = relation.tuples.filter(
        (tuple) => index.find(tuple) !== undefined,
      );
      // For a large share of the relation, dropping the indexes and
      // letting the next lookup rebuild them costs less than taking
      // each tuple out of its buckets.
      relation.columns.length = 0;
      relation.combined.clear();
    }
    forgetFacts(this, relationName, going);
    return going.size;
  }

  /**
   * Remove every fact in a relation, and return how many there were. The
   * database ends up as `retract` leaves it when handed every tuple, but
   * nothing looks a tuple up to remove it.
   */
  retractAll(relationName: string): number {
    const relation = this.store.get(relationName);
    if (relation === undefined || relation.tuples.length === 0) {
      return 0;
    }
    const removed = relation.tuples.length;
    relation.tuples = [];
    relation.index.clear();
    relation.columns.length = 0;
    relation.combined.clear();
    forgetRelation(this, relationName);
    return removed;
  }

  size(relationName: string): number {
    return this.store.get(relationName)?.tuples.length ?? 0;
  }

  relationNames(): string[] {
    return [...this.store.keys()];
  }
}

// ---------------------------------------------------------------------------
// Tag algebra
// ---------------------------------------------------------------------------

/**
 * A provenance semiring (Green, Karvounarakis, Tannen 2007): every
 * fact may have a tag, a rule firing combines its body facts' tags
 * into a tag for its conclusion, and a conclusion reached a second
 * time merges the new tag into the stored one. An algebra is an
 * optional argument to `evaluate`; rules never mention tags, and
 * without an algebra the evaluator never touches them.
 *
 * `merge` must return the stored tag itself when the new derivation
 * does not improve on it; any other result is stored and the fact
 * re-enters the delta. For recursive rule sets merge must be a
 * bounded meet, or evaluation will not terminate; the engine does
 * not check this. `undefined` is not a valid tag.
 */
export interface TagAlgebra<Tag> {
  /** What a fact nobody tagged contributes, i.e. every caller-asserted fact. */
  asserted: Tag;
  /** What a matched negated literal or comparison contributes: there is no fact to read. */
  absent: Tag;
  /** The head's tag from the body's, in rule-body order, once per derivation. */
  combine(bodyTags: readonly Tag[], derivation: Derivation): Tag;
  /**
   * Set when `combine` never reads `bodyTags`, and the evaluator then
   * skips looking each body fact's stored tag up. A witness is built
   * from the derivation alone, and on a large sweep the lookups were
   * three quarters of the tagged path's cost.
   */
  ignoresBodyTags?: boolean;
  /** The tag to store when a fact is derived again; see the merge contract above. */
  merge(stored: Tag, incoming: Tag): Tag;
}

/**
 * How one body literal was satisfied: the fact a positive literal
 * matched, the grounded tuple that was not in the database when a
 * negated literal checked, kept so a proof can point at the absence, or
 * the two values a comparison was true of.
 */
export type BodyMatch =
  | { kind: "fact"; relation: string; tuple: Tuple }
  | { kind: "absence"; relation: string; tuple: Tuple }
  | { kind: "comparison"; relation: string; tuple: Tuple };

/**
 * One rule firing, handed to `combine` beside the body tags: the rule
 * as the caller wrote it, and one `BodyMatch` per body literal in
 * rule-body order. An algebra that only folds tags ignores it.
 */
export interface Derivation {
  rule: Rule;
  body: readonly BodyMatch[];
}

// ---------------------------------------------------------------------------
// Stratification
// ---------------------------------------------------------------------------

/**
 * The rules that can derive any of `relations`: the ones with such a
 * head, and every rule behind a relation their bodies read, negated
 * literals included. Evaluating only these derives the same tuples for
 * `relations` as evaluating all of `rules`, and skips the relations
 * nothing asked about.
 */
export function rulesDeriving(
  rules: readonly Rule[],
  relations: readonly string[],
): Rule[] {
  const wanted = new Set(relations);
  const pending = [...relations];
  while (pending.length > 0) {
    const relation = pending.pop() as string;
    for (const r of rules) {
      if (r.head.relation !== relation) {
        continue;
      }
      for (const literal of r.body) {
        if (!wanted.has(literal.relation)) {
          wanted.add(literal.relation);
          pending.push(literal.relation);
        }
      }
    }
  }
  return rules.filter((r) => wanted.has(r.head.relation));
}

/**
 * Assign each derived relation a stratum such that positive
 * dependencies never decrease the stratum and negative dependencies
 * strictly increase it, iterating to a fixpoint. A stratum above the
 * relation count means there is a negation cycle, which cannot be
 * stratified, so this throws.
 */
export function stratify(rules: Rule[]): Rule[][] {
  const derived = new Set(rules.map((r) => r.head.relation));
  const stratum = new Map<string, number>();
  for (const name of derived) {
    stratum.set(name, 0);
  }

  const bound = derived.size + 1;
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of rules) {
      const head = r.head.relation;
      for (const body of r.body) {
        if (!derived.has(body.relation)) {
          continue; // base relation, always stratum 0
        }
        const required =
          (stratum.get(body.relation) ?? 0) + (body.negated ? 1 : 0);
        if ((stratum.get(head) ?? 0) < required) {
          if (required > bound) {
            throw new Error(
              `rules are not stratifiable: negation cycle through "${head}"`,
            );
          }
          stratum.set(head, required);
          changed = true;
        }
      }
    }
  }

  const maxStratum = Math.max(0, ...stratum.values());
  const strata: Rule[][] = Array.from({ length: maxStratum + 1 }, () => []);
  for (const r of rules) {
    strata[stratum.get(r.head.relation) ?? 0].push(r);
  }
  return strata.filter((s) => s.length > 0);
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/**
 * Which body literal the `deltaIndex`-th positive literal is, or -1
 * when the rule has fewer positive literals than that.
 */
function deltaLiteral(plan: JoinPlan, deltaIndex: number): number {
  return plan.positives[deltaIndex] ?? -1;
}

/**
 * The relation behind each body literal, looked up once per rule and
 * database. A rule runs only once each of its positive literals has
 * facts, and a database keeps every relation object it makes, so the
 * ones the join reads stay the same on every later run. A negated
 * literal's relation may not exist yet, and the join checks that one
 * through `has` instead.
 */
function relationsOf(
  db: Database,
  plan: JoinPlan,
): readonly (Relation | undefined)[] {
  let relations = db.joinRelations[plan.id];
  if (relations === undefined) {
    const byNameId = db.byNameId;
    relations = plan.bodyRelationIds.map((id) => byNameId[id]);
    db.joinRelations[plan.id] = relations;
  }
  return relations;
}

/**
 * How many rows the joins of one evaluation may read, and how many they
 * have read so far. The budget counts rows read rather than new tuples.
 * A question that runs away keeps finding conclusions it already has, so
 * the tuple count stays flat while the rows read keep growing.
 *
 * The caller builds one with `rowBudget` and reads `examined` after the
 * call to learn what the question cost, whether or not it settled. An
 * evaluation with no budget gets a limit of Infinity, so the hot loop
 * does the same increment and the same compare either way.
 */
export interface RowBudget {
  examined: number;
  limit: number;
}

/** A budget for one evaluation, ready to hand to `evaluate`. */
export const rowBudget = (limit: number): RowBudget => ({
  examined: 0,
  limit,
});

/**
 * Thrown out of the join when the budget runs out and caught by
 * `runRules`, which tidies up and throws `BudgetExhausted` instead. One
 * shared object, since it never reaches a caller and an Error built per
 * throw would carry a stack nobody reads.
 */
const OUT_OF_BUDGET = Symbol("datalog row budget exhausted");

/**
 * What `evaluate` throws when a row budget runs out.
 *
 * By the time this reaches a caller the database is back where it
 * started: every fact that evaluation derived has been retracted, and
 * the rule set will start over from the base facts next time rather
 * than from a delta that was never worked through. The caller's own
 * facts, the question it asked among them, are still there for it to
 * take back.
 */
export class BudgetExhausted extends Error {
  constructor(
    readonly ruleSet: string,
    readonly examined: number,
  ) {
    // A rule set's name lists every relation it derives, thousands of
    // characters for the resolution program, so the name stays a field
    // and the message gives only the row count.
    super(`gave up after reading ${examined} rows without settling`);
    this.name = "BudgetExhausted";
  }
}

/** Sink passed to the hoisted untagged join loop, reused across rule firings in a stratum. */
interface EmitContext {
  db: Database;
  delta: Delta;
  derived: Map<string, Map<FactKey, Tuple>> | null;
  addedHere: [string, Tuple][] | null;
  planId: number;
  headName: string;
  headRel: Relation | undefined;
  pending: FactKey[] | null;
}

/** The relation this rule derives into, looked up by name once per database. */
function headRelationOf(emit: EmitContext): Relation {
  let headRel = emit.headRel;
  if (headRel === undefined) {
    headRel = emit.db.ensureRelation(emit.headName);
    emit.db.headRelations[emit.planId] = headRel;
    emit.headRel = headRel;
  }
  return headRel;
}

function emitFact(emit: EmitContext, headRel: Relation, key: FactKey): void {
  if (emit.db.addKey(headRel, key) === "added") {
    const { tuple } = key;
    addToDelta(emit.delta, headRel.nameId, tuple);
    if (emit.derived !== null) {
      let ledger = emit.derived.get(headRel.name);
      if (ledger === undefined) {
        ledger = new Map();
        emit.derived.set(headRel.name, ledger);
      }
      ledger.set(key, tuple);
    }
    if (emit.addedHere !== null) {
      emit.addedHere.push([headRel.name, tuple]);
    }
  }
}

function evalWalk(
  emit: EmitContext,
  plan: JoinPlan,
  relations: readonly (Relation | undefined)[],
  values: (Atom | undefined)[],
  budget: RowBudget,
  reading: LiteralStep,
  source: readonly Tuple[],
  next: StepPlan,
): void {
  for (let i = 0; i < source.length; i++) {
    examineRow(budget);
    if (unify(reading, source[i] as Tuple, values)) {
      evalStep(emit, plan, relations, values, budget, next);
    }
  }
}

function examineRow(budget: RowBudget): void {
  budget.examined++;
  if (budget.examined > budget.limit) {
    throw OUT_OF_BUDGET;
  }
}

function evalStep(
  emit: EmitContext,
  plan: JoinPlan,
  relations: readonly (Relation | undefined)[],
  values: (Atom | undefined)[],
  budget: RowBudget,
  at: StepPlan,
): void {
  if (at.taken === plan.whole) {
    const headRel = headRelationOf(emit);
    const key = headRel.index.keyIn(boundHeadSlots(plan), values);
    const { leadNotes } = emit.db;
    if (leadNotes !== null) {
      leadNotes.note(plan, relations, values, headRel, key);
    }
    if (headRel.index.has(key)) {
      return;
    }

    if (emit.pending !== null) {
      emit.pending.push(key);
    } else {
      emitFact(emit, headRel, key);
    }
    return;
  }
  const filter = at.firstFilter;
  if (filter !== null) {
    if (filterPasses(emit.db, filter, values)) {
      evalStep(
        emit,
        plan,
        relations,
        values,
        budget,
        at.following[filter.index] ?? followingStep(plan, at, filter.index),
      );
    }
    return;
  }
  const onlyStep = at.onlyStep;
  if (onlyStep !== null && onlyStep.singleFixedColumn !== -1) {
    const only = at.onlyCandidate;
    const rel = relations[only] as Relation;
    const col = onlyStep.singleFixedColumn;
    const found = (rel.columns[col] ?? columnIndex(rel, col)).get(
      values[onlyStep.singleFixedSlot] as Atom,
    );
    if (found === undefined) {
      return;
    }
    const next = at.following[only] ?? followingStep(plan, at, only);
    if (!isLone(found)) {
      evalWalk(emit, plan, relations, values, budget, onlyStep, found, next);
      return;
    }
    examineRow(budget);
    if (unify(onlyStep, found, values)) {
      evalStep(emit, plan, relations, values, budget, next);
    }
    return;
  }
  const index = nextLiteral(emit.db, plan, at, relations, values);
  if (index === -1) {
    return;
  }
  const reading = at.literals[index] as LiteralStep;
  const next = at.following[index] ?? followingStep(plan, at, index);
  const found = nextFound;
  if (!isLone(found)) {
    evalWalk(emit, plan, relations, values, budget, reading, found, next);
    return;
  }

  examineRow(budget);
  if (unify(reading, found, values)) {
    evalStep(emit, plan, relations, values, budget, next);
  }
}

/** Whether a compiled filter literal lets the current slot values through without allocating a tuple. */
function filterPasses(
  db: Database,
  filter: CompiledFilter,
  values: readonly (Atom | undefined)[],
): boolean {
  if (filter.kind === "comparison") {
    const left = values[filter.leftSlot] as Atom;
    const right = values[filter.rightSlot] as Atom;
    return filter.operator === "<"
      ? left < right
      : filter.operator === "<="
        ? left <= right
        : left !== right;
  }
  const slots = filter.slots;
  const scratch = filter.scratch;
  for (let k = 0; k < slots.length; k++) {
    scratch[k] = values[slots[k] as number] as Atom;
  }
  return db.byNameId[filter.relationId]?.index.find(scratch) === undefined;
}

/**
 * Evaluate one rule with the `deltaIndex`-th positive literal drawn
 * from the delta set and every other positive literal from the full
 * database, emitting derived head tuples through `emit`.
 *
 * The delta is read first unless `smallerStart` finds a literal worth
 * reading before it. The rest of the body is walked in whatever
 * order the bindings so far make cheapest, chosen afresh under each
 * binding; DESIGN.md shows what a fixed order costs. A bitmask
 * records which literals a branch has taken, so a body is limited to
 * 31 literals.
 */
const EMPTY_TUPLES: readonly Tuple[] = [];

function evaluateRule(
  emit: EmitContext,
  deltas: Delta,
  plan: JoinPlan,
  deltaIndex: number,
  seedRows: readonly Tuple[],
  budget: RowBudget,
  selfBuf: FactKey[],
): void {
  const db = emit.db;
  const deltaAt = deltaLiteral(plan, deltaIndex);
  const values = plan.slots;
  const relations = relationsOf(db, plan);
  emit.planId = plan.id;
  emit.headName = plan.rule.head.relation;
  emit.headRel = db.headRelations[plan.id];
  const pending = plan.selfRecursive ? selfBuf : null;
  emit.pending = pending;

  if (deltaAt === -1) {
    evalStep(emit, plan, relations, values, budget, plan.start);
  } else {
    const rows = deltaRows(
      deltas,
      seedRows,
      plan.positiveConstants[deltaIndex] ?? null,
      budget,
    );
    const start = smallerStart(plan, relations, deltaAt, rows);
    if (start === null) {
      evalWalk(
        emit,
        plan,
        relations,
        values,
        budget,
        plan.start.literals[deltaAt] as LiteralStep,
        rows,
        followingStep(plan, plan.start, deltaAt),
      );
    } else {
      // The smaller literal is read whole, and each of its rows reads only
      // the new facts that agree with it on the variable the two share.
      const byValue = newFactsByColumn(rows, start.column, budget);
      const reading = plan.start.literals[start.index] as LiteralStep;
      const after = followingStep(plan, plan.start, start.index);
      const deltaReading = after.literals[deltaAt] as LiteralStep;
      const afterDelta = followingStep(plan, after, deltaAt);
      const startSource = start.source;
      for (let i = 0; i < startSource.length; i++) {
        examineRow(budget);
        if (!unify(reading, startSource[i] as Tuple, values)) {
          continue;
        }
        const matching = byValue.get(values[start.slot] as Atom);
        if (matching !== undefined) {
          evalWalk(
            emit,
            plan,
            relations,
            values,
            budget,
            deltaReading,
            matching,
            afterDelta,
          );
        }
      }
    }
  }
  if (pending !== null && pending.length > 0) {
    const headRel = headRelationOf(emit);
    for (let i = 0; i < pending.length; i++) {
      emitFact(emit, headRel, pending[i] as FactKey);
    }
    pending.length = 0;
  }
}

/**
 * A literal the join reads before a round's new facts because it has
 * fewer rows than they do, and the variable it shares with them.
 */
interface SmallerStart {
  /** The literal's position in the body. */
  index: number;
  /** Its rows, narrowed by any constants it writes. */
  source: readonly Tuple[];
  /** The slot of the variable both literals have. */
  slot: number;
  /** The column of that variable in the new facts' literal. */
  column: number;
}

/**
 * A round's new facts per column, keyed by the rows `deltaRows` handed
 * out, which stay the same array for the whole round.
 */
const newFactIndexes = new WeakMap<
  readonly Tuple[],
  Map<number, Map<Atom, Tuple[]>>
>();

/**
 * The positive literal to read before the round's new facts, or null to
 * read the new facts first as usual. It has to share a variable with
 * them, so each of its rows looks up the new facts under that variable
 * instead of reading them all. Indexing the new facts on a column reads
 * each of them once, and every rule in the round that starts the same
 * way shares that index. Until the index exists, a literal is worth
 * starting from only when it has fewer than half as many rows.
 */
function smallerStart(
  plan: JoinPlan,
  relations: readonly (Relation | undefined)[],
  deltaAt: number,
  rows: readonly Tuple[],
): SmallerStart | null {
  if (rows.length === 0) {
    return null;
  }
  const candidates = plan.sharedStarts[deltaAt];
  if (
    candidates.length === 0 ||
    (rows.length === 1 && !plan.hasFixedShared[deltaAt])
  ) {
    return null;
  }
  const indexed = rows.length > 1 ? newFactIndexes.get(rows) : undefined;
  let best: SmallerStart | null = null;
  let bestLen = 0;
  let bestFound: Found | undefined;
  for (let k = 0; k < candidates.length; k++) {
    const candidate = candidates[k] as SharedLiteral;
    if (rows.length === 1 && !candidate.hasFixed) {
      continue;
    }
    const rel = relations[candidate.index] as Relation;
    const found = candidate.hasFixed
      ? narrowestFixed(
          rel,
          plan.start.literals[candidate.index] as LiteralStep,
          plan.initialSlots,
        )
      : rel.tuples;
    const len = candidate.hasFixed ? fewestRows : rel.tuples.length;
    const worthIt = indexed?.has(candidate.column)
      ? len < rows.length
      : len * 2 < rows.length;
    if (worthIt && (best === null || len < bestLen)) {
      bestLen = len;
      bestFound = found;
      best = {
        index: candidate.index,
        source: EMPTY_TUPLES,
        slot: candidate.slot,
        column: candidate.column,
      };
    }
  }
  if (best !== null && bestLen > 0) {
    best.source = tuplesIn(bestFound);
  }
  return best;
}

/**
 * The round's new facts under each value in one column, built the first
 * time a rule starts from a smaller literal. The rule that builds it is
 * charged a read of every new fact, the way `deltaRows` charges its sort.
 */
function newFactsByColumn(
  rows: readonly Tuple[],
  column: number,
  budget: RowBudget,
): Map<Atom, Tuple[]> {
  let byColumn = newFactIndexes.get(rows);
  if (byColumn === undefined) {
    byColumn = new Map();
    newFactIndexes.set(rows, byColumn);
  }
  let byValue = byColumn.get(column);
  if (byValue === undefined) {
    byValue = new Map();
    for (const tuple of rows) {
      const value = tuple[column];
      if (value !== undefined) {
        addToBucket(byValue, value, tuple);
      }
    }
    budget.examined += rows.length;
    byColumn.set(column, byValue);
  }
  return byValue;
}

/** The rows `nextLiteral` chose for the positive literal it returned. */
let nextFound: Found = EMPTY_TUPLES;

/**
 * Which body literal a join reads next, once the literals the step has
 * taken have matched and filled `values`. A negated literal or a
 * comparison only filters, so it comes as soon as its variables are
 * bound. Otherwise the literal with the fewest rows under the bound values comes
 * next, and one that shares no bound variable is scanned whole only when
 * nothing else is left. For a positive literal, the join reads the rows
 * it finds in `nextFound`. Returns -1 when a literal has no rows under
 * the bound values, which ends the branch.
 */
function nextLiteral(
  db: Database,
  plan: JoinPlan,
  at: StepPlan,
  relations: readonly (Relation | undefined)[],
  values: readonly (Atom | undefined)[],
): number {
  const onlyStep = at.onlyStep;
  if (onlyStep !== null) {
    const only = at.onlyCandidate;
    const rel = relations[only] as Relation;
    const found = narrowestFixed(rel, onlyStep, values);
    if (found === undefined) {
      return -1;
    }
    const narrowed = narrowedFurther(rel, onlyStep, found, fewestRows, values);
    if (narrowed === undefined) {
      return -1;
    }
    nextFound = narrowed;
    return only;
  }
  const candidates = at.candidates;
  if (candidates.length > 1) {
    let pick = -1;
    let picked: Found | undefined;
    let fewest = 0;
    for (let c = 0; c < candidates.length; c++) {
      const index = candidates[c] as number;
      const reading = at.literals[index] as LiteralStep;
      const found = narrowestFixed(
        relations[index] as Relation,
        reading,
        values,
      );
      if (found === undefined) {
        return -1;
      }
      if (pick === -1 || fewestRows < fewest) {
        pick = index;
        picked = found;
        fewest = fewestRows;
      }
    }
    const narrowed = narrowedFurther(
      relations[pick] as Relation,
      at.literals[pick] as LiteralStep,
      picked as Found,
      fewest,
      values,
    );
    if (narrowed === undefined) {
      return -1;
    }
    nextFound = narrowed;
    return pick;
  }
  if (at.scanWhole !== -1) {
    const every =
      relations[at.scanWhole]?.tuples ??
      db.facts(plan.rule.body[at.scanWhole].relation);
    nextFound = every;
    return every.length === 0 ? -1 : at.scanWhole;
  }
  // Only literals that filter, with a variable nothing binds, are left.
  throw unboundFilter(plan, at);
}

/** How many facts `narrowestFixed` found, or 0 when one of the columns has none. */
let fewestRows = 0;

/**
 * The facts under the literal's fixed column that has the fewest, since
 * they give the join the fewest candidates to reject. Their count is
 * left in `fewestRows`. A column with no facts ends the search with
 * undefined, and an earlier column wins a tie. The literal must have a
 * fixed column.
 */
function narrowestFixed(
  relation: Relation,
  reading: LiteralStep,
  values: readonly (Atom | undefined)[],
): Found | undefined {
  const columns = reading.fixedColumns;
  const slots = reading.fixedSlots;
  const firstCol = columns[0] as number;
  let fewest = (
    relation.columns[firstCol] ?? columnIndex(relation, firstCol)
  ).get(values[slots[0] as number] as Atom);
  if (fewest === undefined) {
    fewestRows = 0;
    return undefined;
  }
  let bestRows = sizeOf(fewest);
  for (let k = 1; k < columns.length; k++) {
    const col = columns[k] as number;
    const val = values[slots[k] as number] as Atom;
    if (
      bestRows === 1 &&
      col < (fewest as Tuple).length &&
      (fewest as Tuple)[col] === val
    ) {
      continue;
    }
    const found = (relation.columns[col] ?? columnIndex(relation, col)).get(
      val,
    );
    if (found === undefined) {
      fewestRows = 0;
      return undefined;
    }
    const size = sizeOf(found);
    if (size < bestRows) {
      fewest = found;
      bestRows = size;
    }
  }
  fewestRows = bestRows;
  return fewest;
}

/**
 * Of the facts under the literal's narrowest fixed column, the ones that
 * also agree with its other fixed columns. They come in the same order,
 * so the join finds the same matches in the same order and reads no row
 * that would fail to unify on a fixed column.
 */
function narrowedFurther(
  relation: Relation,
  reading: LiteralStep,
  narrowest: Found,
  rows: number,
  values: readonly (Atom | undefined)[],
): Found | undefined {
  if (rows <= 1 || reading.combinedSlots.length < 2) {
    return narrowest;
  }
  return findCombinedSlots(
    relation,
    reading.combinedMask,
    reading.combinedSlots,
    values,
  );
}

/**
 * Whether a literal has nothing to read among a round's new facts. Once
 * one rule has sorted them by a constant's column, a rule whose constant
 * none of them have is skipped without being run. The rule that sorts
 * them is charged the reads.
 */
function hasNoNewRows(
  deltas: Delta,
  rows: readonly Tuple[],
  constants: ConstantColumns | null,
): boolean {
  if (rows.length === 0 || constants === null) {
    return rows.length === 0;
  }
  if (rows.length === 1) {
    const tuple = rows[0] as Tuple;
    const cols = constants.columns;
    const vals = constants.values;
    for (let k = 0; k < cols.length; k++) {
      if (tuple[cols[k] as number] !== vals[k]) {
        return true;
      }
    }
    return false;
  }
  const buckets = deltas.buckets[constants.bucketId];
  return buckets !== undefined && !buckets.has(constants.values[0]);
}

/**
 * The round's new facts that have the literal's constants in the
 * literal's columns. Several rules often read one relation, each with
 * its own constant such as a kind. Sorting the new facts by that column
 * once costs one read per fact, where each rule scanning them would
 * cost one read per fact per rule.
 */
function deltaRows(
  deltas: Delta,
  rows: readonly Tuple[],
  constants: ConstantColumns | null,
  budget: RowBudget,
): readonly Tuple[] {
  if (constants === null || rows.length <= 1) {
    return rows;
  }
  const column = constants.columns[0];
  let buckets = deltas.buckets[constants.bucketId];
  if (buckets === undefined) {
    buckets = new Map();
    for (const tuple of rows) {
      const value = tuple[column];
      if (value !== undefined) {
        addToBucket(buckets, value, tuple);
      }
    }
    budget.examined += rows.length;
    deltas.buckets[constants.bucketId] = buckets;
  }
  const bucket = buckets.get(constants.values[0]) ?? [];
  if (constants.columns.length === 1) {
    return bucket;
  }
  return bucket.filter((tuple) =>
    constants.columns.every(
      (at, i) => at === column || tuple[at] === constants.values[i],
    ),
  );
}

/** One derived head tuple and the tag its derivation combined to. */
interface TaggedDerivation<Tag> {
  tuple: Tuple;
  tag: Tag;
}

const EMPTY_TAGS: readonly never[] = [];

/**
 * `evaluateRule` with tag collection. It joins in the same order and
 * keeps each literal's match at that literal's body position, so a
 * derivation lists its body in the order the rule was written. It is a
 * separate walk so that evaluation without an algebra keeps its inner
 * loop free of per-tuple checks.
 */
function evaluateRuleTagged<Tag>(
  db: Database,
  deltas: Delta,
  plan: JoinPlan,
  deltaIndex: number,
  seedRows: readonly Tuple[],
  algebra: TagAlgebra<Tag>,
  budget: RowBudget,
): TaggedDerivation<Tag>[] {
  const results: TaggedDerivation<Tag>[] = [];
  const r = plan.rule;
  const body = r.body;
  const deltaAt = deltaLiteral(plan, deltaIndex);
  // `combine` is caller code and could start another evaluation of this
  // rule, so a tagged join works in a copy of the slots.
  const values = plan.initialSlots.slice();
  const relations = relationsOf(db, plan);
  const bodyTags: Tag[] = new Array(body.length);
  const bodyMatches: BodyMatch[] = new Array(body.length);
  const readsTags = algebra.ignoresBodyTags !== true;

  const walk = (
    index: number,
    source: readonly Tuple[],
    at: StepPlan,
  ): void => {
    const literal = body[index];
    const reading = at.literals[index] as LiteralStep;
    const next = followingStep(plan, at, index);
    for (const tuple of source) {
      // Counted for the profile, never given up on: a tagged
      // evaluation is refused a budget, since it could not take an
      // improved tag back.
      budget.examined++;
      if (unify(reading, tuple, values)) {
        if (readsTags) {
          const stored = db.tagOf(literal.relation, tuple);
          bodyTags[index] =
            stored === undefined ? algebra.asserted : (stored as Tag);
        }
        bodyMatches[index] = {
          kind: "fact",
          relation: literal.relation,
          tuple,
        };
        step(next);
      }
    }
  };

  const step = (at: StepPlan): void => {
    if (at.taken === plan.whole) {
      results.push({
        tuple: headTuple(plan, values),
        tag: algebra.combine(readsTags ? bodyTags.slice() : EMPTY_TAGS, {
          rule: r,
          body: bodyMatches.slice(),
        }),
      });
      return;
    }
    const filter = at.firstFilter;
    if (filter !== null) {
      if (filterPasses(db, filter, values)) {
        const index = filter.index;
        const literal = body[index] as Literal;
        const tuple = groundFilter(plan, index, values);
        if (readsTags) {
          bodyTags[index] = algebra.absent;
        }
        bodyMatches[index] = {
          kind: literal.negated ? "absence" : "comparison",
          relation: literal.relation,
          tuple,
        };
        step(followingStep(plan, at, index));
      }
      return;
    }
    const index = nextLiteral(db, plan, at, relations, values);
    if (index === -1) {
      return;
    }
    walk(index, tuplesIn(nextFound), at);
  };

  if (deltaAt === -1) {
    step(plan.start);
  } else {
    walk(
      deltaAt,
      deltaRows(
        deltas,
        seedRows,
        plan.positiveConstants[deltaIndex] ?? null,
        budget,
      ),
      plan.start,
    );
  }
  return results;
}

// ---------------------------------------------------------------------------
// Incremental re-evaluation
// ---------------------------------------------------------------------------

/**
 * What one rule set has worked out about a database, so a later call
 * with the same rules can pick up from there instead of starting over.
 * It lives in a side table so Database stays a plain fact store. Each
 * rule set has its own state, so two rule sets sharing a database never
 * retract each other's conclusions.
 */
interface RuleSetState {
  /**
   * Whether `marks` reflects a completed fixpoint with no facts removed
   * since. False before the first run or after any retraction, in which
   * case the next run starts from the base facts.
   */
  validMarks: boolean;
  /** How many facts each relation (by dense `Relation.id`) had at the last fixpoint. */
  marks: number[];
  /** Relations whose tuple count grew past `marks[rel.id]` since the last fixpoint. */
  dirty: Relation[];
  /**
   * Every fact this rule set derived, per relation, keyed so a caller
   * asserting the same fact can take it off the list. A tuple the
   * caller had already added never appears here, because `add` returned
   * "unchanged" for it and evaluation did not record it. Populated only
   * for rule sets that use negation.
   */
  derived: Map<string, Map<FactKey, Tuple>>;
}

function stateFor(db: Database, shape: RuleSetShape): RuleSetState {
  let state = db.statesByShapeId[shape.id];
  if (state !== undefined) {
    return state;
  }
  state = db.statesBySignature.get(shape.signature);
  if (state === undefined) {
    state = {
      validMarks: false,
      marks: [],
      dirty: [],
      derived: new Map(),
    };
    db.statesBySignature.set(shape.signature, state);
    db.ruleStates.push(state);
  }
  db.statesByShapeId[shape.id] = state;
  return state;
}

/** The caller now owns this fact, so no rule set may take it back. */
function claimFact(db: Database, relation: string, key: FactKey): void {
  const states = db.ruleStates;
  for (let i = 0; i < states.length; i++) {
    const derived = states[i].derived;
    if (derived.size > 0) {
      derived.get(relation)?.delete(key);
    }
  }
}

/**
 * Facts left the database, so no rule set can resume from its old
 * fixpoint. Each rule set keeps its ledger of what it derived, since a
 * later run with negation still has to be able to retract those facts.
 */
function forgetFacts(db: Database, relation: string, keys: Set<FactKey>): void {
  const states = db.ruleStates;
  for (let i = 0; i < states.length; i++) {
    const state = states[i];
    state.validMarks = false;
    state.dirty.length = 0;
    if (state.derived.size > 0) {
      const ledger = state.derived.get(relation);
      if (ledger !== undefined) {
        for (const key of keys) {
          ledger.delete(key);
        }
      }
    }
  }
}

/**
 * `forgetFacts` for a relation that lost every fact. A ledger lists only
 * facts still in the database, so emptying it forgets the same keys.
 */
function forgetRelation(db: Database, relation: string): void {
  const states = db.ruleStates;
  for (let i = 0; i < states.length; i++) {
    const state = states[i];
    state.validMarks = false;
    state.dirty.length = 0;
    if (state.derived.size > 0) {
      state.derived.get(relation)?.clear();
    }
  }
}

/** Whether some rule negates a relation whose rows can arrive later than the conclusions drawn without them. */
const usesNegation = (rules: Rule[]): boolean =>
  rules.some((r) => r.body.some((l) => l.negated && l.stated !== true));

/** `notStated` is safe only over a relation no rule derives. */
function refuseDerivedStated(rules: Rule[]): void {
  const derived = new Set(rules.map((r) => r.head.relation));
  for (const { body } of rules) {
    const wrong = body.find(
      (l) => l.stated === true && derived.has(l.relation),
    );
    if (wrong !== undefined) {
      throw new Error(
        `notStated("${wrong.relation}") needs a relation no rule derives, and a rule derives it`,
      );
    }
  }
}

/**
 * Whether the last fixpoint can be built on. Positive rules are
 * monotone: new facts can only bring new conclusions, and everything
 * derived before is still true, so a delta pass finishes the job.
 *
 * Negation is not monotone. A new fact can make a negated literal stop
 * matching, which takes an old conclusion away, and a pass that only
 * adds can never do that. So those runs start by clearing what they
 * derived.
 */
function canResume(shape: RuleSetShape, state: RuleSetState): boolean {
  return !shape.usesNegation && state.validMarks;
}

/** The facts added to each relation since this state's marks were taken. */
function factsSince(state: RuleSetState): Delta {
  const added = createDelta();
  const dirty = state.dirty;
  for (let i = 0; i < dirty.length; i++) {
    const rel = dirty[i];
    const mark = state.marks[rel.id] ?? 0;
    if (rel.tuples.length > mark) {
      setDeltaRows(added, rel.nameId, rel.tuples.slice(mark));
    }
  }
  return added;
}

function flushDirtyMarks(state: RuleSetState): void {
  const dirty = state.dirty;
  for (let i = 0; i < dirty.length; i++) {
    const rel = dirty[i];
    state.marks[rel.id] = rel.tuples.length;
  }
  dirty.length = 0;
}

function resetAllMarks(db: Database, state: RuleSetState): void {
  const relations = db.relations;
  for (let i = 0; i < relations.length; i++) {
    const rel = relations[i];
    state.marks[rel.id] = rel.tuples.length;
  }
  state.dirty.length = 0;
  state.validMarks = true;
}

/**
 * Evaluate `rules` over `db` to fixpoint, adding derived facts in
 * place. Rules are stratified first; within a stratum, semi-naïve
 * iteration joins each rule against the last round's delta, so work
 * is proportional to new facts rather than to all facts.
 *
 * With an `algebra`, every derivation also tags its conclusion (see
 * `TagAlgebra`). Supply the same algebra every time over one
 * database: a resumed run tags only what the new facts reach.
 *
 * With a `budget`, evaluation gives up once its joins have read that
 * many rows and throws `BudgetExhausted`. Either way, `budget.examined`
 * afterwards gives what the evaluation cost.
 */
export function evaluate<Tag = never>(
  db: Database,
  rules: Rule[],
  algebra?: TagAlgebra<Tag>,
  budget?: RowBudget,
): Database {
  if (algebra !== undefined && isDemandRewritten(rules)) {
    throw new Error(
      "cannot evaluate demand-rewritten rules with a tag algebra: tags would " +
        "follow the demand-transformed rules rather than the ones the caller wrote",
    );
  }
  // An improved tag is not something the abandoned evaluation can take
  // back, so the two together are refused rather than half handled.
  if (algebra !== undefined && budget !== undefined) {
    throw new Error("cannot evaluate with both a tag algebra and a row budget");
  }
  do {
    runToFixpoint(db, rules, algebra, budget);
  } while (db.late !== null && stateLookedFor(db, rules, db.late));
  return db;
}

function runToFixpoint<Tag>(
  db: Database,
  rules: Rule[],
  algebra: TagAlgebra<Tag> | undefined,
  budget: RowBudget | undefined,
): void {
  db.derivingDepth++;
  const profiling = isProfiling();
  const startedAt = profiling ? performance.now() : 0;
  try {
    runRules(db, rules, algebra, budget);
  } finally {
    db.derivingDepth--;
    if (profiling) {
      chargeEngine("evaluate", performance.now() - startedAt);
    }
  }
}

/**
 * Empty these relations and let `rules` resume from its last fixpoint.
 *
 * A caller promises two things: nothing outside `relations` was derived
 * from these rows, and no rule fills one of them from facts that stay,
 * which `derivedUnasked` can tell. What is left is then the fixpoint, and
 * the next run works through only the facts added after this. After
 * `retract` it starts again from the base facts.
 *
 * A demand-driven caller clears `deriveOnDemand`'s demand-driven
 * relations between questions, and the complete ones keep the answers
 * already read (DESIGN.md has an example). Any other rule set over the
 * same database starts over, since it may have derived from these.
 */
export function clearRelations(
  db: Database,
  rules: Rule[],
  relations: readonly string[],
): void {
  const profiling = isProfiling();
  const startedAt = profiling ? performance.now() : 0;
  const shape = shapeOf(rules);
  const state =
    db.statesByShapeId[shape.id] ?? db.statesBySignature.get(shape.signature);
  const wasValid = state?.validMarks === true;
  if (wasValid) {
    flushDirtyMarks(state);
  }
  const cleared: Relation[] = [];
  for (let i = 0; i < relations.length; i++) {
    const name = relations[i];
    const rel = db.relationOf(name);
    if (rel !== undefined && rel.tuples.length > 0) {
      db.retractAll(name);
      cleared.push(rel);
    }
  }
  if (state !== undefined && !shape.usesNegation) {
    if (wasValid) {
      for (let i = 0; i < cleared.length; i++) {
        state.marks[cleared[i].id] = 0;
      }
      state.dirty.length = 0;
      state.validMarks = true;
    } else {
      resetAllMarks(db, state);
    }
  }
  if (profiling) {
    chargeEngine("clear", performance.now() - startedAt);
  }
}

/**
 * What an evaluation that ran out of budget needs when the database
 * keeps earlier questions. It takes its own rows back, which leaves the
 * fixpoint from before it, but every retract sends the rules back to the
 * base facts. Take this before the question is added, and call the
 * result once the question is out again, so the rules resume from there.
 */
export function settledBefore(db: Database): () => void {
  const settled = db.ruleStates.filter(
    (one) => one.validMarks && one.dirty.length === 0,
  );
  return () => {
    for (const state of settled) {
      resetAllMarks(db, state);
    }
  };
}

/**
 * What a rule set is called and how it stratifies, worked out once. A
 * store evaluating after every wave of facts runs the same array
 * thousands of times, and re-deriving these each time charges every
 * question for the size of the rule set.
 */
interface RuleSetShape {
  id: number;
  signature: string;
  name: string;
  derivedRelations: string[];
  strata: Stratum[];
  usesNegation: boolean;
}

const shapes = new WeakMap<Rule[], RuleSetShape>();

let shapesCompiled = 0;

function shapeOf(rules: Rule[]): RuleSetShape {
  const known = shapes.get(rules);
  if (known !== undefined) {
    return known;
  }
  refuseDerivedStated(rules);
  // Listing the relations a rule set derives is enough to tell two of them
  // apart in a report, and it stays readable where the rule JSON does not.
  const derivedRelations = [...new Set(rules.map((r) => r.head.relation))];
  const shape: RuleSetShape = {
    id: shapesCompiled++,
    signature: JSON.stringify(rules),
    name: [...derivedRelations].sort().join(", "),
    derivedRelations,
    strata: stratify(rules).map(planStratum),
    usesNegation: usesNegation(rules),
  };
  shapes.set(rules, shape);
  return shape;
}

const EMPTY_SEED: Delta = createDelta();

/**
 * Whether a rule can produce anything at all right now. A join reads every
 * positive literal, so one of them being empty means there is nothing to
 * find, and a rule set has rules for code patterns a given project never uses.
 * A relation that fills up later gets the rule run in a later round.
 */
function couldProduce(db: Database, plan: JoinPlan): boolean {
  const positives = plan.positives;
  const cached = db.joinRelations[plan.id];
  if (cached !== undefined) {
    for (let k = 0; k < positives.length; k++) {
      const rel = cached[positives[k] as number] as Relation;
      if (rel.tuples.length === 0) {
        return false;
      }
    }
    return true;
  }
  const byNameId = db.byNameId;
  const posIds = plan.positiveRelationIds;
  for (let k = 0; k < posIds.length; k++) {
    const rel = byNameId[posIds[k] as number];
    if (rel === undefined || rel.tuples.length === 0) {
      return false;
    }
  }
  const bodyIds = plan.bodyRelationIds;
  const resolved: (Relation | undefined)[] = new Array(bodyIds.length);
  for (let k = 0; k < bodyIds.length; k++) {
    resolved[k] = byNameId[bodyIds[k] as number];
  }
  db.joinRelations[plan.id] = resolved;
  return true;
}

/**
 * `add`'s merge callback for one algebra. An untagged fact reads as
 * `asserted`, so a merge that lands back on `asserted` for a fact with
 * no stored tag returns the stored undefined: nothing is written, and
 * nothing re-enters the delta for a round that would change nothing.
 */
function storedMergeFor<Tag>(
  algebra: TagAlgebra<Tag>,
): (stored: unknown, incoming: unknown) => unknown {
  return (stored, incoming) => {
    const merged = algebra.merge(
      (stored === undefined ? algebra.asserted : stored) as Tag,
      incoming as Tag,
    );
    return stored === undefined && merged === algebra.asserted
      ? undefined
      : merged;
  };
}

function runRules<Tag>(
  db: Database,
  rules: Rule[],
  algebra?: TagAlgebra<Tag>,
  given?: RowBudget,
): Database {
  const shape = shapeOf(rules);
  const {
    name: ruleSetName,
    derivedRelations,
    strata,
    usesNegation: hasNegation,
  } = shape;
  const budget: RowBudget = given ?? {
    examined: 0,
    limit: Number.POSITIVE_INFINITY,
  };
  const startedAt = budget.examined;
  // Only a budgeted evaluation can be asked to take its conclusions
  // back, and remembering them costs memory every other run would pay.
  const addedHere: [string, Tuple][] | null = given === undefined ? null : [];
  chargeEvaluation(ruleSetName);
  const state = stateFor(db, shape);

  // A rule set with negation has one right answer for the facts in the
  // database right now, and an earlier run may have concluded things that
  // answer leaves out. Retract those and work it out from the base facts.
  if (hasNegation) {
    for (const [relation, ledger] of state.derived) {
      db.retract(relation, ledger.values());
    }
    state.derived.clear();
  }

  const derived = state.derived;
  const noteDerived =
    !hasNegation && addedHere === null
      ? undefined
      : (relation: string, tuple: Tuple): void => {
          if (hasNegation) {
            let ledger = derived.get(relation);
            if (ledger === undefined) {
              ledger = new Map();
              derived.set(relation, ledger);
            }
            ledger.set(db.keyFor(relation, tuple), tuple);
          }
          addedHere?.push([relation, tuple]);
        };
  const mergeStored =
    algebra === undefined ? undefined : storedMergeFor(algebra);
  // Taken before any stratum runs, so a later stratum's seed picks up
  // what the strata below it just derived.
  const resuming = canResume(shape, state);

  const runStratum = (stratum: Stratum): void => {
    let delta = createDelta();
    const selfBuf: FactKey[] = [];
    const emit: EmitContext = {
      db,
      delta,
      derived: hasNegation ? derived : null,
      addedHere,
      planId: 0,
      headName: "",
      headRel: undefined,
      pending: null,
    };

    // An improved tag re-enters the delta so downstream conclusions
    // recompute with it, but the fact itself is already owned, so only
    // "added" goes in the ledger.
    const recordTagged =
      mergeStored === undefined
        ? undefined
        : (relation: string, tuple: Tuple, tag: unknown): void => {
            const headRel = db.ensureRelation(relation);
            const outcome = db.addKey(
              headRel,
              headRel.index.key(tuple),
              tag,
              mergeStored,
            );
            if (outcome === "unchanged") {
              return;
            }
            addToDelta(delta, headRel.nameId, tuple);
            if (outcome === "added") {
              noteDerived?.(relation, tuple);
            }
          };

    const deriveInto = (
      plan: JoinPlan,
      seed: Delta,
      deltaIndex: number,
      seedRows: readonly Tuple[],
    ): void => {
      if (algebra !== undefined && recordTagged !== undefined) {
        const headName = plan.rule.head.relation;
        for (const found of evaluateRuleTagged(
          db,
          seed,
          plan,
          deltaIndex,
          seedRows,
          algebra,
          budget,
        )) {
          recordTagged(headName, found.tuple, found.tag);
        }
        return;
      }
      evaluateRule(emit, seed, plan, deltaIndex, seedRows, budget, selfBuf);
    };

    // One rule against one delta. Profiling charges the rule here, where
    // the time, the new tuples and the rows read are all in scope.
    const runOneRule = (
      plan: JoinPlan,
      seed: Delta,
      deltaIndex: number,
      seedRows: readonly Tuple[],
    ): void => {
      if (!isProfiling()) {
        deriveInto(plan, seed, deltaIndex, seedRows);
        return;
      }
      const r = plan.rule;
      const startedAt = performance.now();
      const before = db.size(r.head.relation);
      const readBefore = budget.examined;
      deriveInto(plan, seed, deltaIndex, seedRows);
      chargeRule(
        ruleSetName,
        r.head.relation,
        r.body.map(literalName),
        performance.now() - startedAt,
        db.size(r.head.relation) - before,
        budget.examined - readBefore,
      );
    };

    // A rule `rulesReadingDelta` leaves out has no positive literal with new
    // facts, so the loop below would never run it.
    const applyDelta = (seed: Delta, derivedOnly: boolean): void => {
      const plans = stratum.plans;
      const derivedPositives = stratum.derivedPositives;
      const matching = rulesReadingDelta(stratum, seed, derivedOnly);
      const seedRows = seed.rows;
      for (let m = 0; m < matching.length; m++) {
        const at = matching[m] as number;
        const plan = plans[at] as JoinPlan;
        if (!couldProduce(db, plan)) {
          continue;
        }
        const posIds = plan.positiveRelationIds;
        const constants = plan.positiveConstants;
        const derivedMask = derivedPositives[at] as number;
        for (let i = 0; i < posIds.length; i++) {
          // Within one evaluation the base facts do not change, so only
          // this stratum's own relations can have a new delta. A resumed
          // run's seed delta is the exception: those are new base facts.
          if (derivedOnly && (derivedMask & (1 << i)) === 0) {
            continue;
          }
          const rows = seedRows[posIds[i] as number];
          if (
            rows === undefined ||
            hasNoNewRows(seed, rows, constants[i] ?? null)
          ) {
            continue;
          }
          runOneRule(plan, seed, i, rows);
        }
      }
    };

    if (!resuming) {
      // Seed round: naive evaluation with every positive literal drawn
      // from the full database.
      const plans = stratum.plans;
      for (let at = 0; at < plans.length; at++) {
        const plan = plans[at] as JoinPlan;
        if (!couldProduce(db, plan)) {
          continue;
        }
        runOneRule(plan, EMPTY_SEED, -1, EMPTY_TUPLES);
      }
      chargeRound(ruleSetName);
    } else {
      applyDelta(factsSince(state), false);
      chargeRound(ruleSetName);
    }

    // Semi-naïve rounds.
    while (delta.ids.length > 0) {
      const lastDelta = delta;
      delta = createDelta();
      emit.delta = delta;
      applyDelta(lastDelta, true);
      chargeRound(ruleSetName);
    }
  };

  // What this call read, where the budget itself may have been carrying
  // rows from an earlier one.
  const readHere = (): number => budget.examined - startedAt;

  try {
    for (const stratum of strata) {
      runStratum(stratum);
    }
  } catch (error) {
    if (error !== OUT_OF_BUDGET) {
      throw error;
    }
    for (const [relation, tuples] of byRelation(addedHere ?? [])) {
      db.retract(relation, tuples);
    }
    // Retracting already sends every rule set back to the base facts,
    // but a run that gave up before deriving anything retracts nothing.
    state.validMarks = false;
    state.dirty.length = 0;
    chargeEvaluationRows(readHere());
    throw new BudgetExhausted(ruleSetName, readHere());
  }

  chargeEvaluationRows(readHere());
  if (!hasNegation) {
    if (resuming) {
      flushDirtyMarks(state);
    } else {
      resetAllMarks(db, state);
    }
  }
  if (isProfiling()) {
    chargeRelationSizes(
      db.relations.map((rel) => [rel.name, rel.tuples.length]),
      derivedRelations,
    );
  }
  return db;
}

/** Tuples gathered under the relation they were derived into. */
function byRelation(added: readonly [string, Tuple][]): Map<string, Tuple[]> {
  const buckets = new Map<string, Tuple[]>();
  for (const [relation, tuple] of added) {
    addTo(buckets, relation, tuple);
  }
  return buckets;
}

function addTo(
  buckets: Map<string, Tuple[]>,
  relation: string,
  tuple: Tuple,
): void {
  const bucket = buckets.get(relation);
  if (bucket === undefined) {
    buckets.set(relation, [tuple]);
  } else {
    bucket.push(tuple);
  }
}
