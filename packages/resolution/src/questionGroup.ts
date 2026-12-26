/**
 * Questions that share their work. A database keeps the rows the rules
 * derive for one question, so the next question that needs one of them
 * finds it there. The rows can't all stay, since a large project would
 * run out of memory. So the group closes once it has `GROUP_ROWS` of
 * them, and the next question starts a new one. Answers stay either way.
 *
 * A question may find what it needs already derived. What it depends on
 * is therefore found by following the notes from its own row, and the
 * group keeps those notes along with the rows. It only makes them for a
 * ledger, or for a caller that asked with `keepNotes`.
 */

import {
  clearRelations,
  type Database,
  evaluate,
  type Lead,
  LeadNotes,
  type LeadPlan,
  notingLookups,
  type OnDemandRules,
  planLeads,
  type RowBudget,
  type Tuple,
} from "@suss/datalog";

import { ASKING_RELATIONS, NAME_COLUMNS, queryFacts } from "./program.js";

import type { DependencyLedger } from "./dependencyLedger.js";

/**
 * How many rows a group may have before it closes, which is about 0.1 GB.
 * The largest question measured on a public project needs 322,000, so a
 * group has room for any one of them and for the small ones around it.
 * A question that needs more still gets its whole answer, since a group
 * only closes between two questions.
 */
export const GROUP_ROWS = 500_000;

type Relation = NonNullable<ReturnType<Database["relationOf"]>>;

/** What is the same for every group of one program. */
interface GroupPlan {
  readonly leads: LeadPlan;
  /** The relations whose rows go when the group closes. */
  readonly cleared: ReadonlySet<string>;
}

const plans = new WeakMap<OnDemandRules, GroupPlan>();

function planOf(program: OnDemandRules): GroupPlan {
  let plan = plans.get(program);
  if (plan === undefined) {
    plan = {
      leads: planLeads(program, new Set(ASKING_RELATIONS)),
      cleared: new Set(queryFacts(program)),
    };
    plans.set(program, plan);
  }
  return plan;
}

/** One question, as the row that asks it and the text it is remembered by. */
export interface Question {
  readonly key: string;
  readonly row: Tuple;
}

const withNotes = new WeakSet<Database>();

/**
 * Have every group of this database make notes, for a caller that
 * follows them without a ledger. Say so before the first question.
 */
export function keepNotes(db: Database): void {
  withNotes.add(db);
}

export class QuestionGroup {
  /** The program, which also writes down what it looked for when a ledger wants to know. */
  private readonly running: OnDemandRules;
  /** Null when nobody follows them. */
  private readonly notes: LeadNotes | null;
  private readonly cleared: ReadonlySet<string>;
  /** The relations among `cleared` that exist by now. */
  private readonly counted: Relation[] = [];
  private lookedAt = 0;
  private rowCount = 0;
  private derivedSinceCount = true;

  constructor(
    readonly db: Database,
    readonly program: OnDemandRules,
    readonly ledger: DependencyLedger | undefined,
  ) {
    this.running =
      ledger === undefined
        ? program
        : notingLookups(program, {
            asking: new Set(ASKING_RELATIONS),
            leftOut: NAME_COLUMNS,
          });
    const { leads, cleared } = planOf(this.running);
    this.cleared = cleared;
    this.notes =
      ledger !== undefined || withNotes.has(db) ? new LeadNotes(leads) : null;
    db.leadNotes = this.notes;
  }

  /**
   * Derive what these questions lead to beside the rows the group already
   * has, and tell the ledger, which charges the work that is running.
   */
  ask(
    asking: string,
    questions: readonly Question[],
    budget?: RowBudget,
  ): void {
    const rows = questions.map(({ row }) => row);
    for (const row of rows) {
      this.db.add(asking, row);
    }
    this.derive(budget);
    if (this.ledger !== undefined) {
      this.ledger.asked(this, asking, questions, this.leadsOf(asking, rows));
    }
  }

  /** Derive what the questions in the database lead to. */
  derive(budget?: RowBudget): void {
    this.derivedSinceCount = true;
    evaluate(this.db, this.running.rules, undefined, budget);
  }

  /** How many rows go when the group closes. */
  rows(): number {
    if (!this.derivedSinceCount) {
      return this.rowCount;
    }
    this.derivedSinceCount = false;
    const { relations } = this.db;
    for (; this.lookedAt < relations.length; this.lookedAt++) {
      const relation = relations[this.lookedAt] as Relation;
      if (this.cleared.has(relation.name)) {
        this.counted.push(relation);
      }
    }
    this.rowCount = 0;
    for (const relation of this.counted) {
      this.rowCount += relation.tuples.length;
    }
    return this.rowCount;
  }

  /** The note on each question's own row, which leads to every row it needed. */
  leadsOf(asking: string, questions: readonly Tuple[]): Lead[] {
    const relation = this.db.ensureRelation(asking);
    const notes = this.notesToFollow();
    return questions.map((question) => notes.leadOf(relation, question));
  }

  private notesToFollow(): LeadNotes {
    if (this.notes === null) {
      throw new Error(
        "This group made no notes. Call keepNotes before the first question.",
      );
    }

    return this.notes;
  }

  /** Visit every row these questions led to, each once. Returns false when there are more than `most`. */
  walk(
    leads: Iterable<Lead>,
    visit: (lead: Lead) => void,
    most?: number,
  ): boolean {
    return this.notesToFollow().walk(leads, visit, most);
  }

  /** A row the walk visits, and the rows filled in for it when it is a demand. */
  rowsBehind(lead: Lead): readonly Tuple[] {
    return this.notesToFollow().rowsBehind(this.db, lead);
  }

  close(): void {
    this.ledger?.settleGroup();
    clearRelations(this.db, this.running.rules, [...this.cleared]);
    this.notes?.forget();
    this.db.leadNotes = null;
  }
}

const openGroups = new WeakMap<Database, QuestionGroup>();

/**
 * The group a question joins. Two programs over one database derive the
 * same rows twice, and a ledger has to hear about every question of a
 * group, so a change of either closes the group that is open.
 */
export function openGroup(
  db: Database,
  program: OnDemandRules,
  ledger?: DependencyLedger,
): QuestionGroup {
  const open = openGroups.get(db);
  if (open?.program === program && open.ledger === ledger) {
    return open;
  }
  closeGroup(db);
  const group = new QuestionGroup(db, program, ledger);
  openGroups.set(db, group);
  return group;
}

/** Drop the rows of the questions asked so far, once their answers have been read. */
export function closeGroup(db: Database): void {
  openGroups.get(db)?.close();
  openGroups.delete(db);
}

/** Close the group if it has more rows than it may keep, and say whether it did. */
export function closeIfFull(db: Database, limit: number = GROUP_ROWS): boolean {
  const open = openGroups.get(db);
  if (open === undefined || open.rows() < limit) {
    return false;
  }
  closeGroup(db);
  return true;
}
