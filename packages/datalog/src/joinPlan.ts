/**
 * A rule compiled for the join. Every variable and constant in the rule
 * gets a numbered slot, and the join keeps its bindings in one array of
 * those slots. For each set of body literals a branch has matched, a
 * step plan says which columns of every other literal are fixed and by
 * which slot, so the join looks that up instead of working it out again
 * at every step.
 *
 * Which slots have a value depends only on which literals have matched,
 * because a match binds every variable in its literal and nothing else
 * binds one. So a branch that backs out has nothing to undo. A slot
 * written further down counts as empty again, and the next match
 * overwrites it.
 */

import {
  type ComparisonOperator,
  comparisonOperator,
  isComparison,
  onlyFilters,
} from "./comparison.js";
import { relationNameId } from "./relation.js";

import type { Atom, Literal, Rule, Tuple } from "./index.js";

/** What reading one literal involves once the literals in a step's mask have matched. */
export interface LiteralStep {
  /** Set for a negated literal and for a comparison, which only rule a match out. */
  filters: boolean;
  arity: number;
  /** The columns a constant or a bound variable fixes, lowest first, and the slot with each value. */
  fixedColumns: readonly number[];
  fixedSlots: readonly number[];
  /** When `fixedColumns` has a single entry, that column and its slot, or -1. */
  singleFixedColumn: number;
  singleFixedSlot: number;
  /** The fixed columns below 31 as a bitmask, the key of the index over several columns. */
  combinedMask: number;
  combinedSlots: readonly number[];
  /** Columns a match has to agree with already, and the slot each is compared to. */
  checkColumns: readonly number[];
  checkSlots: readonly number[];
  /** Columns whose value a match writes into an empty slot. */
  writeColumns: readonly number[];
  writeSlots: readonly number[];
  /** Columns with a variable this same literal wrote further left. */
  repeatColumns: readonly number[];
  repeatSlots: readonly number[];
}

/** A ready filter literal compiled once on the step where its variables are all bound. */
export type CompiledFilter =
  | {
      readonly kind: "comparison";
      readonly index: number;
      readonly operator: ComparisonOperator;
      readonly leftSlot: number;
      readonly rightSlot: number;
    }
  | {
      readonly kind: "negated";
      readonly index: number;
      readonly relation: string;
      readonly relationId: number;
      readonly slots: readonly number[];
      readonly scratch: Atom[];
    };

/** What a branch reads next once the literals in `taken` have matched. */
export interface StepPlan {
  taken: number;
  /** Per slot, whether it has a value here. */
  bound: readonly boolean[];
  /** Per body position, how to read that literal from here, or undefined once it is taken. */
  literals: readonly (LiteralStep | undefined)[];
  /** The first ready filter literal at this step, evaluated before any positive candidate. */
  firstFilter: CompiledFilter | null;
  /** The positive literals with a fixed column that the join weighs next, in body order. */
  candidates: readonly number[];
  /** When `candidates` has a single entry, its body position and step, or -1 / null. */
  onlyCandidate: number;
  onlyStep: LiteralStep | null;
  /** The first untaken positive literal, read whole when no candidate is, or -1. */
  scanWhole: number;
  /** The step after taking each literal, filled in the first time a branch gets there. */
  following: (StepPlan | undefined)[];
}

/** Where a literal writes constants, worked out once per literal. */
export interface ConstantColumns {
  columns: readonly number[];
  values: readonly Atom[];
  /** Dense integer slot on a round's `Delta.buckets` for the first constant's column. */
  bucketId: number;
}

/** A positive literal sharing a variable with another body literal, precomputed for `smallerStart`. */
export interface SharedLiteral {
  index: number;
  column: number;
  slot: number;
  hasFixed: boolean;
}

export interface JoinPlan {
  rule: Rule;
  /** A number of its own, so a database can keep each plan's relations in an array. */
  id: number;
  /** Process-wide integer id for each body literal's relation, in body order. */
  bodyRelationIds: readonly number[];
  /** Process-wide integer id for each positive literal's relation, indexed like `positives`. */
  positiveRelationIds: readonly number[];
  /** The body positions of the literals that read rows, in written order. */
  positives: readonly number[];
  /** Constant columns for each positive literal, indexed by position in `positives`. */
  positiveConstants: readonly (ConstantColumns | null)[];
  /** For each body literal, the other positive literals sharing a variable with it. */
  sharedStarts: readonly (readonly SharedLiteral[])[];
  /** For each body literal, whether any entry in `sharedStarts[i]` has fixed columns at start. */
  hasFixedShared: readonly boolean[];
  /** The mask with every body literal taken. */
  whole: number;
  /** Every slot, with each constant already in place, copied for each tagged join. */
  initialSlots: readonly (Atom | undefined)[];
  /**
   * The slots an untagged join works in. Nothing it calls runs caller
   * code, so no other join of this rule can start while one is running,
   * and constant slots are never written, so it needs no fresh copy.
   */
  slots: (Atom | undefined)[];
  /** Per body literal, the slot of each of its terms. */
  termSlots: readonly (readonly number[])[];
  headSlots: readonly number[];
  /** The first head variable no positive literal binds, which a derivation reports. */
  unboundInHead: string | null;
  /** Whether the head relation also appears in the body, so derived tuples wait until the firing ends. */
  selfRecursive: boolean;
  start: StepPlan;
  steps: Map<number, StepPlan>;
}

const plans = new WeakMap<Rule, JoinPlan>();

let plansCompiled = 0;

const constantBucketIds = new Map<string, number>();

function constantBucketId(relation: string, column: number): number {
  const key = `${relation}\u0000${column}`;
  let id = constantBucketIds.get(key);
  if (id === undefined) {
    id = constantBucketIds.size;
    constantBucketIds.set(key, id);
  }
  return id;
}

/** The plan for a rule, compiled the first time a join runs it. */
export function joinPlanOf(rule: Rule): JoinPlan {
  const known = plans.get(rule);
  if (known !== undefined) {
    return known;
  }
  const plan = compile(rule);
  plans.set(rule, plan);
  return plan;
}

function compile(rule: Rule): JoinPlan {
  const variables = new Map<string, number>();
  const constants = new Map<Atom, number>();
  const initialSlots: (Atom | undefined)[] = [];
  const slotOf = (term: Literal["terms"][number]): number => {
    if (term.type === "variable") {
      let slot = variables.get(term.name);
      if (slot === undefined) {
        slot = initialSlots.length;
        variables.set(term.name, slot);
        initialSlots.push(undefined);
      }
      return slot;
    }
    let slot = constants.get(term.value);
    if (slot === undefined) {
      slot = initialSlots.length;
      constants.set(term.value, slot);
      initialSlots.push(term.value);
    }
    return slot;
  };
  const termSlots = rule.body.map((literal) => literal.terms.map(slotOf));
  const headSlots = rule.head.terms.map(slotOf);
  const boundByBody = new Set<string>();
  for (const literal of rule.body) {
    if (!onlyFilters(literal)) {
      for (const term of literal.terms) {
        if (term.type === "variable") {
          boundByBody.add(term.name);
        }
      }
    }
  }
  const unbound = rule.head.terms.find(
    (term) => term.type === "variable" && !boundByBody.has(term.name),
  );
  const bodyRelationIds = rule.body.map((literal) =>
    relationNameId(literal.relation),
  );
  const positives = rule.body
    .map((literal, index) => (onlyFilters(literal) ? -1 : index))
    .filter((index) => index !== -1);
  const positiveRelationIds = positives.map(
    (pos) => bodyRelationIds[pos] as number,
  );
  const positiveConstants = positives.map((pos): ConstantColumns | null => {
    const literal = rule.body[pos] as Literal;
    const cols: number[] = [];
    const vals: Atom[] = [];
    for (let col = 0; col < literal.terms.length; col++) {
      const term = literal.terms[col] as Literal["terms"][number];
      if (term.type === "constant") {
        cols.push(col);
        vals.push(term.value);
      }
    }
    return cols.length === 0
      ? null
      : {
          columns: cols,
          values: vals,
          bucketId: constantBucketId(literal.relation, cols[0] as number),
        };
  });
  const plan: JoinPlan = {
    rule,
    id: plansCompiled++,
    bodyRelationIds,
    positiveRelationIds,
    positives,
    positiveConstants,
    sharedStarts: [],
    hasFixedShared: [],
    whole: 2 ** rule.body.length - 1,
    initialSlots,
    slots: initialSlots.slice(),
    termSlots,
    headSlots,
    unboundInHead: unbound?.type === "variable" ? unbound.name : null,
    selfRecursive: rule.body.some((l) => l.relation === rule.head.relation),
    start: undefined as unknown as StepPlan,
    steps: new Map(),
  };
  plan.start = stepAt(plan, 0);
  const sharedStarts: SharedLiteral[][] = [];
  const hasFixedShared: boolean[] = [];
  for (let deltaAt = 0; deltaAt < rule.body.length; deltaAt++) {
    const from = rule.body[deltaAt] as Literal;
    const entries: SharedLiteral[] = [];
    let anyFixed = false;
    if (!onlyFilters(from)) {
      for (let index = 0; index < rule.body.length; index++) {
        const other = rule.body[index] as Literal;
        if (index === deltaAt || onlyFilters(other)) {
          continue;
        }
        const column = from.terms.findIndex(
          (term) =>
            term.type === "variable" &&
            other.terms.some(
              (t) => t.type === "variable" && t.name === term.name,
            ),
        );
        if (column === -1) {
          continue;
        }
        const hasFixed =
          (plan.start.literals[index] as LiteralStep).fixedColumns.length > 0;
        if (hasFixed) {
          anyFixed = true;
        }
        entries.push({
          index,
          column,
          slot: termSlots[deltaAt][column] as number,
          hasFixed,
        });
      }
    }
    sharedStarts.push(entries);
    hasFixedShared.push(anyFixed);
  }
  plan.sharedStarts = sharedStarts;
  plan.hasFixedShared = hasFixedShared;
  return plan;
}

/** The step after a branch at `at` takes the literal at `index`. */
export function followingStep(
  plan: JoinPlan,
  at: StepPlan,
  index: number,
): StepPlan {
  let next = at.following[index];
  if (next === undefined) {
    next = stepAt(plan, at.taken | (1 << index));
    at.following[index] = next;
  }
  return next;
}

function stepAt(plan: JoinPlan, taken: number): StepPlan {
  const known = plan.steps.get(taken);
  if (known !== undefined) {
    return known;
  }
  const body = plan.rule.body;
  const bound = plan.initialSlots.map((value) => value !== undefined);
  body.forEach((literal, index) => {
    if (!onlyFilters(literal) && taken & (1 << index)) {
      for (const slot of plan.termSlots[index]) {
        bound[slot] = true;
      }
    }
  });
  const literals = body.map((literal, index) =>
    taken & (1 << index)
      ? undefined
      : literalStep(literal, plan.termSlots[index], bound),
  );
  let firstFilter: CompiledFilter | null = null;
  const candidates: number[] = [];
  let scanWhole = -1;
  literals.forEach((step, index) => {
    if (step === undefined) {
      return;
    }
    if (step.filters) {
      if (firstFilter === null && step.fixedColumns.length === step.arity) {
        firstFilter = compileFilter(
          body[index] as Literal,
          index,
          plan.termSlots[index] as readonly number[],
        );
      }
      return;
    }
    if (scanWhole === -1) {
      scanWhole = index;
    }
    if (step.fixedColumns.length > 0) {
      candidates.push(index);
    }
  });
  const onlyCandidate =
    candidates.length === 1 ? (candidates[0] as number) : -1;
  const step: StepPlan = {
    taken,
    bound,
    literals,
    firstFilter,
    candidates,
    onlyCandidate,
    onlyStep:
      onlyCandidate === -1 ? null : (literals[onlyCandidate] as LiteralStep),
    scanWhole,
    following: new Array(body.length).fill(undefined),
  };
  plan.steps.set(taken, step);
  return step;
}

function compileFilter(
  literal: Literal,
  index: number,
  slots: readonly number[],
): CompiledFilter {
  const operator = literal.negated
    ? undefined
    : comparisonOperator(literal.relation);
  if (operator !== undefined) {
    return {
      kind: "comparison",
      index,
      operator,
      leftSlot: slots[0] as number,
      rightSlot: slots[1] as number,
    };
  }
  return {
    kind: "negated",
    index,
    relation: literal.relation,
    relationId: relationNameId(literal.relation),
    slots,
    scratch: new Array(slots.length),
  };
}

function literalStep(
  literal: Literal,
  slots: readonly number[],
  bound: readonly boolean[],
): LiteralStep {
  const step: LiteralStep = {
    filters: onlyFilters(literal),
    arity: slots.length,
    fixedColumns: [] as number[],
    fixedSlots: [] as number[],
    singleFixedColumn: -1,
    singleFixedSlot: -1,
    combinedMask: 0,
    combinedSlots: [] as number[],
    checkColumns: [] as number[],
    checkSlots: [] as number[],
    writeColumns: [] as number[],
    writeSlots: [] as number[],
    repeatColumns: [] as number[],
    repeatSlots: [] as number[],
  };
  const written = new Set<number>();
  slots.forEach((slot, column) => {
    if (!bound[slot]) {
      const [columns, into] = written.has(slot)
        ? [step.repeatColumns as number[], step.repeatSlots as number[]]
        : [step.writeColumns as number[], step.writeSlots as number[]];
      columns.push(column);
      into.push(slot);
      written.add(slot);
      return;
    }
    (step.fixedColumns as number[]).push(column);
    (step.fixedSlots as number[]).push(slot);
    (step.checkColumns as number[]).push(column);
    (step.checkSlots as number[]).push(slot);
    if (column < 31) {
      step.combinedMask |= 1 << column;
      (step.combinedSlots as number[]).push(slot);
    }
  });
  if (step.fixedColumns.length === 1) {
    step.singleFixedColumn = step.fixedColumns[0] as number;
    step.singleFixedSlot = step.fixedSlots[0] as number;
  }
  return step;
}

/**
 * Match a tuple against a literal, writing the values of the variables
 * it binds into their slots. A tuple that fails can leave some of those
 * slots written, and nothing reads them before the next match does.
 */
export function unify(
  step: LiteralStep,
  tuple: Tuple,
  values: (Atom | undefined)[],
): boolean {
  if (tuple.length !== step.arity) {
    return false;
  }
  const checks = step.checkColumns;
  const checkSlots = step.checkSlots;
  for (let k = 0; k < checks.length; k++) {
    if (values[checkSlots[k] as number] !== tuple[checks[k] as number]) {
      return false;
    }
  }
  const writes = step.writeColumns;
  const writeSlots = step.writeSlots;
  for (let k = 0; k < writes.length; k++) {
    values[writeSlots[k] as number] = tuple[writes[k] as number];
  }
  const repeats = step.repeatColumns;
  const repeatSlots = step.repeatSlots;
  for (let k = 0; k < repeats.length; k++) {
    if (values[repeatSlots[k] as number] !== tuple[repeats[k] as number]) {
      return false;
    }
  }
  return true;
}

/**
 * The tuple a body literal or the head gives under the current slots.
 * A derived fact stays in the database for the whole run, and `map`
 * sizes its array exactly, where an array grown by `push` keeps room
 * for about seventeen atoms.
 */
export function tupleIn(
  slots: readonly number[],
  values: readonly (Atom | undefined)[],
): Tuple {
  return slots.map((slot) => values[slot] as Atom);
}

/** The slot of each of the head's terms. A head with a variable the body doesn't bind is refused here. */
export function boundHeadSlots(plan: JoinPlan): readonly number[] {
  if (plan.unboundInHead !== null) {
    throw new Error(
      `unbound variable "${plan.unboundInHead}" in head of "${plan.rule.head.relation}"`,
    );
  }
  return plan.headSlots;
}

export function headTuple(
  plan: JoinPlan,
  values: readonly (Atom | undefined)[],
): Tuple {
  return tupleIn(boundHeadSlots(plan), values);
}

/** The tuple of a literal that only filters, once the step lists it as a candidate. */
export function groundFilter(
  plan: JoinPlan,
  index: number,
  values: readonly (Atom | undefined)[],
): Tuple {
  return tupleIn(plan.termSlots[index] as readonly number[], values);
}

/**
 * The error for a branch left with only literals that filter, each with a
 * variable no other literal binds. The message gives the first such
 * variable of the first literal left.
 */
export function unboundFilter(plan: JoinPlan, at: StepPlan): Error {
  const index = at.literals.findIndex((step) => step !== undefined);
  const literal = plan.rule.body[index] as Literal;
  const column = (plan.termSlots[index] as readonly number[]).findIndex(
    (slot) => !at.bound[slot],
  );
  const term = literal.terms[column] as { name: string };
  const kind = isComparison(literal) ? "comparison" : "negated literal";
  return new Error(
    `unbound variable "${term.name}" in ${kind} "${literal.relation}": ` +
      `${kind}s may only use variables bound by earlier positive literals`,
  );
}
