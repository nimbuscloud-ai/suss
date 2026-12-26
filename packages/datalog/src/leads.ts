/**
 * Which rows led to which, for a database that keeps the rows of many
 * questions at once. A caller still has to say what one question
 * depended on. So a rule that passes demand on, or fills in an answer,
 * notes the row it started from beside the row it derived. Following
 * the notes from a question gives every row it needed, including the
 * ones an earlier question had already derived.
 *
 * Rows that a demand asked for aren't noted one by one, since a lookup
 * on the demand's columns finds them. DESIGN.md has an example.
 */

import { isLookup } from "./onDemand.js";
import { bucketIn, combinedBucketIn } from "./relation.js";

import type { FactKey } from "./factIndex.js";
import type { Atom, Database, Literal, Rule, Tuple } from "./index.js";
import type { JoinPlan } from "./joinPlan.js";
import type { OnDemandRules } from "./onDemand.js";
import type { Relation } from "./relation.js";

/** One row, and the rows it led to. */
export interface Lead {
  readonly relation: Relation;
  readonly key: FactKey;
  to: LedTo | undefined;
  /** The last walk that came here. */
  seenIn: number;
  /** Whatever the caller keeps for the rows behind this one. */
  own: unknown;
  /** How many rows there were behind this one when `own` was set. */
  ownRows: number;
}

/** Most rows lead to one other, so that one is kept without a list around it. */
type LedTo = Lead | readonly Lead[] | Set<Lead>;

/** A list of leads becomes a set past this many, where scanning it costs more. */
const FEW_LEADS = 8;

/** The rows a demand asks for: a relation, and the columns a demand row fixes. */
interface AskedFor {
  readonly relation: string;
  readonly columns: readonly number[];
}

/** What the rules of one program note, worked out once per program. */
export interface LeadPlan {
  /** The body literal each rule notes its rows under. A rule left out notes nothing. */
  readonly starts: ReadonlyMap<Rule, number>;
  /** By demand relation. */
  readonly askedFor: ReadonlyMap<string, AskedFor>;
  readonly demandDriven: ReadonlySet<string>;
}

/**
 * The relations that these rules can derive a row of while nobody asks,
 * from facts alone. `asking` lists the relations a caller puts its
 * questions in.
 */
export function derivedUnasked(
  rules: readonly Rule[],
  asking: ReadonlySet<string>,
): Set<string> {
  const heads = new Set(rules.map((one) => one.head.relation));
  const unasked = new Set<string>();
  const hasRows = (relation: string): boolean =>
    unasked.has(relation) || (!heads.has(relation) && !asking.has(relation));
  let grew = true;
  while (grew) {
    grew = false;
    for (const { head, body } of rules) {
      if (
        !unasked.has(head.relation) &&
        body.every(({ relation }) => hasRows(relation))
      ) {
        unasked.add(head.relation);
        grew = true;
      }
    }
  }
  return unasked;
}

/** The relations whose rows are what a demand asked for. */
function filledInBy({ demandDriven, demands }: OnDemandRules): Set<string> {
  const demandRelations = new Set(demands.map(({ demand }) => demand));
  return new Set(
    demandDriven.filter((one) => !demandRelations.has(one) && !isLookup(one)),
  );
}

/**
 * Finds the literal of a body that a rule notes its rows under, which is
 * a question, a demand or an answer. The question itself comes first,
 * wherever the body has it, because a row before it may be there for
 * another question. Next is a literal that is only there because somebody
 * asked, since no question may lead to a row that facts alone can fill.
 */
export function startFinder(
  program: OnDemandRules,
  asking: ReadonlySet<string>,
): (body: readonly Literal[]) => number | undefined {
  const heads = new Set(program.rules.map((one) => one.head.relation));
  const filledIn = filledInBy(program);
  const unasked = derivedUnasked(program.rules, asking);
  // A negated literal matches because its row isn't there to start from.
  const hasNotes = ({ negated, relation }: Literal): boolean =>
    !negated &&
    (asking.has(relation) || (heads.has(relation) && !filledIn.has(relation)));
  const isQuestion = ({ negated, relation }: Literal): boolean =>
    !negated && asking.has(relation);
  const isAsked = (literal: Literal): boolean =>
    hasNotes(literal) && !unasked.has(literal.relation);
  return (body) =>
    [isQuestion, isAsked, hasNotes]
      .map((mayStart) => body.findIndex(mayStart))
      .find((found) => found !== -1);
}

/** A rule that only fills in what a demand asked for notes nothing. */
export function planLeads(
  program: OnDemandRules,
  asking: ReadonlySet<string>,
): LeadPlan {
  const startOf = startFinder(program, asking);
  const filledIn = filledInBy(program);
  const starts = new Map<Rule, number>();
  for (const one of program.rules) {
    const at = filledIn.has(one.head.relation) ? undefined : startOf(one.body);
    if (at !== undefined) {
      starts.set(one, at);
    }
  }
  const askedFor = program.demands.map(
    ({ demand, fills, bound }): [string, AskedFor] => [
      demand,
      {
        relation: fills,
        columns: bound.flatMap((one, at) => (one ? [at] : [])),
      },
    ],
  );
  return {
    starts,
    askedFor: new Map(askedFor),
    demandDriven: new Set(program.demandDriven),
  };
}

const NOTES_NOTHING = -1;

/** The notes one database keeps for as long as it keeps its questions' rows. */
export class LeadNotes {
  /** By the id of the join plan, the literal its rule notes under, or `NOTES_NOTHING`. */
  private readonly startByPlan: (number | undefined)[] = [];
  /** By the id of the join plan, the row it noted under last, which is often the next one too. */
  private readonly lastStarts: (Lead | undefined)[] = [];
  /** The notes on rows that demand doesn't restrict, such as an answer. */
  private readonly onComplete: Lead[] = [];
  private walks = 0;

  constructor(private readonly plan: LeadPlan) {}

  /** What this row led to so far. */
  leadOf(relation: Relation, tuple: Tuple): Lead {
    return this.leadAt(relation, relation.index.key(tuple));
  }

  private leadAt(relation: Relation, key: FactKey): Lead {
    if (key.lead === undefined) {
      key.lead = {
        relation,
        key,
        to: undefined,
        seenIn: 0,
        own: undefined,
        ownRows: 0,
      };
      if (!this.plan.demandDriven.has(relation.name)) {
        this.onComplete.push(key.lead);
      }
    }
    return key.lead;
  }

  /**
   * The demand-driven rows were cleared, and these notes go with them. An
   * answer stays, and a note on it would keep every row it led to in memory.
   */
  forget(): void {
    for (const { key } of this.onComplete) {
      key.lead = undefined;
    }
  }

  /** @internal Note the row a rule derived under the row it started from. */
  note(
    plan: JoinPlan,
    relations: readonly (Relation | undefined)[],
    values: readonly (Atom | undefined)[],
    head: Relation,
    key: FactKey,
  ): void {
    const literal = this.startLiteralOf(plan);
    if (literal === NOTES_NOTHING) {
      return;
    }
    const slots = plan.termSlots[literal] as readonly number[];
    let start = this.lastStarts[plan.id];
    if (start === undefined || !isStart(start, slots, values)) {
      start = this.leadOf(
        relations[literal] as Relation,
        slots.map((slot) => values[slot] as Atom),
      );
      if (!start.key.present) {
        throw new Error(
          `A rule deriving ${head.name} started from a row that ${start.relation.name} doesn't have.`,
        );
      }
      this.lastStarts[plan.id] = start;
    }
    const to = this.leadAt(head, key);
    if (to !== start) {
      add(start, to);
    }
  }

  private startLiteralOf(plan: JoinPlan): number {
    let literal = this.startByPlan[plan.id];
    if (literal === undefined) {
      literal = this.plan.starts.get(plan.rule) ?? NOTES_NOTHING;
      this.startByPlan[plan.id] = literal;
    }
    return literal;
  }

  /**
   * Visit every row the given ones led to, themselves included, each
   * once. A row that went with a question that was given up is passed by.
   * Returns false when it stopped because there are more than `most`.
   */
  walk(
    from: Iterable<Lead>,
    visit: (lead: Lead) => void,
    most = Number.POSITIVE_INFINITY,
  ): boolean {
    this.walks += 1;
    const walk = this.walks;
    const pending: Lead[] = [];
    const reach = (lead: Lead): void => {
      if (lead.seenIn !== walk && lead.key.present) {
        lead.seenIn = walk;
        pending.push(lead);
      }
    };
    for (const lead of from) {
      reach(lead);
    }
    // The loop also gets to what is added on the way, nearest rows first.
    for (const lead of pending) {
      if (pending.length > most) {
        return false;
      }
      visit(lead);
      eachLedTo(lead.to, reach);
    }
    return true;
  }

  /** A noted row, and the rows that were filled in for it when it is a demand. */
  rowsBehind(db: Database, lead: Lead): readonly Tuple[] {
    const { tuple } = lead.key;
    const asked = this.plan.askedFor.get(lead.relation.name);
    const filled =
      asked === undefined ? undefined : db.relationOf(asked.relation);
    if (asked === undefined || filled === undefined) {
      return [tuple];
    }
    return [tuple, ...rowsUnder(filled, asked.columns, tuple)];
  }
}

const isList = (led: LedTo): led is readonly Lead[] => Array.isArray(led);

function eachLedTo(led: LedTo | undefined, visit: (to: Lead) => void): void {
  if (led === undefined) {
    return;
  }
  if (led instanceof Set || isList(led)) {
    led.forEach((to) => {
      visit(to);
    });
  } else {
    visit(led);
  }
}

function add(from: Lead, to: Lead): void {
  const led = from.to;
  if (led === undefined) {
    from.to = to;
    return;
  }
  if (led instanceof Set) {
    led.add(to);
    return;
  }
  if (!isList(led)) {
    if (led !== to) {
      from.to = [led, to];
    }
    return;
  }
  if (led.includes(to)) {
    return;
  }
  // `push` leaves room for 16 more, which most of these lists never use.
  from.to = led.length < FEW_LEADS ? led.concat([to]) : new Set([...led, to]);
}

function isStart(
  start: Lead,
  slots: readonly number[],
  values: readonly (Atom | undefined)[],
): boolean {
  const { present, tuple } = start.key;
  if (!present) {
    return false;
  }
  for (let at = 0; at < slots.length; at++) {
    if (tuple[at] !== values[slots[at] as number]) {
      return false;
    }
  }
  return true;
}

/** The rows with these values at these columns, by whichever index covers them. */
function rowsUnder(
  relation: Relation,
  columns: readonly number[],
  values: Tuple,
): readonly Tuple[] {
  if (columns.length === 1) {
    return bucketIn(relation, columns[0] as number, values[0] as Atom);
  }
  const mask = columns.reduce((all, at) => all | (1 << at), 0);
  return combinedBucketIn(relation, mask, values);
}
