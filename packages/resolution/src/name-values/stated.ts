/**
 * The facts that say what a name has where it is read, for a name
 * written more than once.
 *
 * The caller says which key a read has. A read one write reaches binds to that
 * write's value. A read several writes may reach binds to the join they
 * meet at, and the join has a `mayHold` for each thing it brings
 * together, a write's value or another join. The rules follow both the
 * way they follow any name.
 */

import { bySourceOrder, partsOfKey } from "../nodeKey.js";

import type { Database } from "@suss/datalog";
import type { NameWrite } from "../writes.js";
import type { NamePoints, Point } from "./points.js";

/** What an adapter says about one write. */
export interface WrittenPoint
  extends Pick<NameWrite, "placeholder" | "construction"> {
  /** Whether the source writes the value out, which `count += 1` doesn't. */
  readonly isStated: boolean;
  /** Whether the adapter has facts about a value nothing writes out, as it has for the element a loop takes. They are on `keyOfWrite`. */
  readonly hasFacts?: boolean;
}

/** The key for what a write gives, when no expression in the source is that value. */
export function keyOfWrite(write: Point): string {
  return `${write}=`;
}

/** A file with several bodies counts the joins of each one apart, as in `join2.7`. */
const WITHOUT_SOURCE = /(=|join[\d.]+)$/;

/** Whether a key is a join or a `keyOfWrite`, which have no expression in the source. */
export function hasNoSource(key: string): boolean {
  const { place, name } = partsOfKey(key);
  return name === null && place !== null && WITHOUT_SOURCE.test(place);
}

/**
 * The keys of the values a name may have at one read, given the read's
 * own key, with null for one the source doesn't write out. Empty for a
 * name whose reads all share one key.
 */
export function valuesAtRead(db: Database, read: string): (string | null)[] {
  if (db.lookup("readsName", 0, read).length === 0) {
    return [];
  }
  const found = new Set<string | null>();
  const seen = new Set<string>();
  const left = db.lookup("binds", 0, read).map((row) => String(row[1]));
  for (let key = left.pop(); key !== undefined; key = left.pop()) {
    if (!hasNoSource(key)) {
      found.add(key);
      continue;
    }

    if (db.has("writesUnstated", [key])) {
      found.add(null);
    }
    const next = db.lookup("mayHold", 0, key).map((row) => String(row[1]));
    left.push(...next.filter((one) => !seen.has(one)));
    seen.add(key);
  }
  return [...found];
}

/** What an adapter says about the writes of one body, by the key each write has in the walk. */
export interface WrittenPoints {
  describe(write: Point): WrittenPoint;
  /** The key of the value a write gives, with the value's own facts stated. Only asked about a write that is stated. */
  valueOf(write: Point): string;
}

/** What the writes behind a point agree on. */
interface Agreed {
  /** Whether one of them has a value the source doesn't write out. */
  readonly isUnstated: boolean;
  /** Whether two of them give different values, or one gives a value that is only a name for something. */
  readonly differs: boolean;
  /** The last write in the source that builds the value the others build as well. A placeholder doesn't count. */
  readonly built: { readonly write: Point; readonly text: string } | null;
  /** Whether more than one write builds that value, so a read may have any of several objects. */
  readonly isBuiltAgain: boolean;
}

const NOTHING: Agreed = {
  isUnstated: false,
  differs: false,
  built: null,
  isBuiltAgain: false,
};

/** States what each read of one body has. */
export class NameValues {
  /** By join. A point that isn't here is a write. */
  private readonly agreed: ReadonlyMap<Point, Agreed>;
  private readonly statedJoins = new Set<Point>();

  constructor(
    private readonly points: NamePoints,
    private readonly written: WrittenPoints,
  ) {
    this.agreed = agreedOnJoins(points, written);
  }

  /** Whether some path gets to this read, so `stateRead` can say what it has. */
  isKnown(read: string): boolean {
    return this.points.reads.has(read);
  }

  /**
   * States what the name has at `read`, under the key `site`. A read no
   * write comes before gets no fact.
   */
  stateRead(db: Database, read: string, site: string): void {
    const point = this.points.reads.get(read) ?? null;
    if (point === null) {
      return;
    }
    const only = this.onlyValueOf(point);
    if (only !== null) {
      db.add("binds", [site, only]);
      return;
    }

    if (this.agreed.has(point)) {
      db.add("binds", [site, point]);
      this.stateSeveral(db, point);
      return;
    }
    // In `count += 1` the name is read where it is written, so the
    // write needs a key of its own.
    const write = keyOfWrite(point);
    db.add("binds", [site, write]);
    db.add("writesUnstated", [write]);
  }

  /** States what the name has at every read, each under its own key. */
  stateReads(db: Database): void {
    for (const read of this.points.reads.keys()) {
      this.stateRead(db, read, read);
    }
  }

  /** The one value a point comes down to, or null for several and for one that isn't written out. */
  private onlyValueOf(point: Point): string | null {
    const agreed = this.agreed.get(point);
    if (agreed === undefined) {
      return this.written.describe(point).isStated
        ? this.written.valueOf(point)
        : null;
    }
    const { built, isBuiltAgain } = agreed;
    return built === null || isBuiltAgain || !buildsOneThing(agreed)
      ? null
      : this.written.valueOf(built.write);
  }

  /** Says of each construction a join brings together that a later one builds the same thing. */
  private stateBuiltAgain(db: Database, join: Point): void {
    const agreed = this.agreed.get(join);
    if (agreed?.isBuiltAgain !== true || !buildsOneThing(agreed)) {
      return;
    }
    const last = agreed.built?.write;
    for (const input of this.points.joins.get(join) ?? []) {
      const { built } =
        this.agreed.get(input) ?? agreedOnWrite(input, this.written);
      if (built !== null && last !== undefined && built.write !== last) {
        db.add("builtAgain", [
          this.written.valueOf(built.write),
          this.written.valueOf(last),
        ]);
      }
    }
  }

  private stateSeveral(db: Database, from: Point): void {
    const left = [from];
    for (let point = left.pop(); point !== undefined; point = left.pop()) {
      if (this.statedJoins.has(point)) {
        continue;
      }
      this.statedJoins.add(point);
      const isUnstated = this.agreed.get(point)?.isUnstated === true;
      db.add(isUnstated ? "writesUnstated" : "writesAllStated", [point]);
      this.stateBuiltAgain(db, point);
      for (const input of this.points.joins.get(point) ?? []) {
        const only = this.onlyValueOf(input);
        if (this.agreed.has(input)) {
          db.add("mayHold", [point, only ?? input]);
          if (only === null) {
            left.push(input);
          }
          continue;
        }
        if (only !== null) {
          db.add("mayHold", [point, only]);
          continue;
        }
        if (this.written.describe(input).hasFacts === true) {
          db.add("mayHold", [point, keyOfWrite(input)]);
        }
      }
    }
  }
}

/** Whether every write behind a join that isn't a placeholder builds the same thing. */
function buildsOneThing({ isUnstated, differs }: Agreed): boolean {
  return !isUnstated && !differs;
}

function agreedOnWrite(write: Point, written: WrittenPoints): Agreed {
  const { isStated, placeholder, construction } = written.describe(write);
  if (!isStated) {
    return { ...NOTHING, isUnstated: true };
  }
  if (placeholder) {
    return NOTHING;
  }
  return construction === null
    ? { ...NOTHING, differs: true }
    : { ...NOTHING, built: { write, text: construction } };
}

/** What the writes behind each join agree on. A join comes after the joins behind it. */
function agreedOnJoins(
  { joins }: NamePoints,
  written: WrittenPoints,
): Map<Point, Agreed> {
  const agreed = new Map<Point, Agreed>();
  for (const [join, inputs] of joins) {
    const behind = inputs.map(
      (input) => agreed.get(input) ?? agreedOnWrite(input, written),
    );
    agreed.set(join, behind.reduce(bothAgree, NOTHING));
  }
  return agreed;
}

function bothAgree(a: Agreed, b: Agreed): Agreed {
  return {
    isUnstated: a.isUnstated || b.isUnstated,
    differs:
      a.differs ||
      b.differs ||
      (a.built !== null && b.built !== null && a.built.text !== b.built.text),
    built: laterOf(a.built, b.built),
    isBuiltAgain:
      a.isBuiltAgain ||
      b.isBuiltAgain ||
      (a.built !== null && b.built !== null && a.built.write !== b.built.write),
  };
}

function laterOf(a: Agreed["built"], b: Agreed["built"]): Agreed["built"] {
  if (a === null || b === null) {
    return a ?? b;
  }
  return bySourceOrder(a.write, b.write) < 0 ? b : a;
}
