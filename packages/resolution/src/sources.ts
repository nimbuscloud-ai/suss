/**
 * Where a value came from, read from the rows `wantedSource` derives.
 *
 * The rules give the chain as steps. This rebuilds the walk from the
 * value outward and hands back each place it ended, with the properties
 * read off that place on the way to the value. Saying what an ending
 * means (an input, a literal, a call the walk could not follow) is the
 * adapter's job, since each language spells a parameter and a literal
 * its own way. DESIGN.md has the rules and the reasons.
 */

import { answerRows } from "./answerRows.js";
import { hasNoSource } from "./name-values/stated.js";
import { askResolution, resolutionProgram } from "./program.js";

import type { Database, OnDemandRules } from "@suss/datalog";

/** What the walk ended at. */
export type SourceEnd =
  /** A parameter of the function `of`. The walk never goes on to the callers. */
  | { is: "parameter"; of: string }
  /** A name imported from a module no file in the run defines. */
  | { is: "import"; module: string; name: string }
  /** A call whose result the walk could not follow. */
  | { is: "call" }
  /** An expression written out in the source, such as a literal. */
  | { is: "written" }
  /** Anything else with no step out of it. */
  | { is: "other" };

/** One place a value's walk ended. */
export interface SourceLeaf {
  /** The key of the chain member the walk ended at. */
  key: string;
  /** The properties read off it on the way to the value, outermost first. */
  path: string[];
  /**
   * The read nearest the value that takes an entry at a key the source
   * computes, or null when the way there reads none. The path leaves
   * that key out, so a caller that needs the whole path stops here.
   */
  computedAt: string | null;
  /** The language's own conversions on the way to the value, outermost first. */
  conversions: string[];
  end: SourceEnd;
}

/** One step out of a chain member, and what it read or converted on the way. */
interface Step {
  to: string;
  property: string | null;
  computed: boolean;
  conversion: string | null;
}

/**
 * How far the walk goes. `wantedSource` follows a call into what its
 * function returns. `wantedInputRead` follows a name to what it was
 * written as and a read to what it was read off, and stops at a call,
 * which is enough to say which input a guard tests.
 */
export type SourceQuestion = "wantedSource" | "wantedInputRead";

/** Ask where each value came from, and read where each walk ended. */
export function askSources(
  db: Database,
  keys: readonly string[],
  program: OnDemandRules = resolutionProgram(),
  question: SourceQuestion = "wantedSource",
  endsAt?: (member: string) => boolean,
): Map<string, SourceLeaf[]> {
  const found = new Map<string, SourceLeaf[]>();
  if (keys.length === 0) {
    return found;
  }
  askResolution(db, keys, question, program);
  for (const key of keys) {
    found.set(key, sourceLeavesOf(db, key, endsAt));
  }
  return found;
}

/**
 * Every place the walk from `key` ended, for a store that has already
 * asked `wantedSource` about it. A parameter always ends the walk, even
 * when a step leads on from it, since the step goes into the caller's
 * code or a declared type rather than to the value. So does a member
 * `endsAt` picks, for a caller that knows what that member is: a client
 * reading a response stops at the request, which Python also reads as
 * an entry of the client module.
 */
export function sourceLeavesOf(
  db: Database,
  key: string,
  endsAt: (member: string) => boolean = () => false,
): SourceLeaf[] {
  const steps = stepsFrom(db, key);
  const parameters = new Map<string, string>();
  for (const [, member = "", of = ""] of answerRows(
    db,
    "wantedSourceParam",
    key,
  )) {
    parameters.set(member, of);
  }

  const imports = answerRows(db, "wantedSourceImport", key);
  const leaves: SourceLeaf[] = [];
  const start: Place = { key, path: [], computedAt: null, conversions: [] };
  const known = new Map([[key, new Set([pathKeyOf(start)])]]);
  const queue: Reached[] = [{ place: start, from: null }];
  for (let at = 0; at < queue.length; at += 1) {
    const here = queue[at];
    const { place } = here;
    const of = parameters.get(place.key);
    if (of !== undefined) {
      leaves.push({ ...place, end: { is: "parameter", of } });
      continue;
    }
    const out = steps.get(place.key) ?? [];
    if (out.length === 0 || endsAt(place.key)) {
      const imported = imports.find(([, member]) => member === place.key);
      const end = endOf(db, key, place.key, imported);
      leaves.push({ ...place, key: keyInSource(here), end });
      continue;
    }
    for (const step of out) {
      const next = placeAfter(place, step);
      const paths = known.get(next.key) ?? new Set();
      known.set(next.key, paths);
      if (
        paths.has(pathKeyOf(next)) ||
        paths.size >= MOST_PATHS ||
        timesOnTheWay(next.key, here) > 1
      ) {
        continue;
      }
      paths.add(pathKeyOf(next));
      queue.push({ place: next, from: here });
    }
  }
  return leaves.sort(
    (a, b) =>
      a.key.localeCompare(b.key) ||
      a.path.join(".").localeCompare(b.path.join(".")),
  );
}

/** A chain member and the path from it to the value. */
type Place = Omit<SourceLeaf, "end">;

/** A place the walk got to, and the one it came from. */
interface Reached {
  readonly place: Place;
  readonly from: Reached | null;
}

/**
 * Every member the walk from `key` steps on, `key` included, for a
 * store that has already asked `wantedSource` about it: each name, each
 * call it goes through and each value it ends at. An object a property
 * was read off isn't one, since the value isn't that object.
 */
export function sourceMembersOf(db: Database, key: string): string[] {
  const members = new Set([key]);
  for (const [, from = "", to = ""] of answerRows(db, "wantedSourceHop", key)) {
    members.add(from);
    members.add(to);
  }
  return [...members];
}

/**
 * The key a reader can find in the source. A walk that ends at a write
 * nobody wrote a value for, as `total += 1` is, or where several writes
 * meet, ends at the read of that name.
 */
function keyInSource(reached: Reached): string {
  for (let at: Reached | null = reached; at !== null; at = at.from) {
    if (!hasNoSource(at.place.key)) {
      return at.place.key;
    }
  }
  return reached.place.key;
}

/**
 * How many paths to one member the walk tells apart. Every
 * `out = out.data || out` doubles them, so a run of those needs a limit.
 */
const MOST_PATHS = 8;

function placeAfter(place: Place, step: Step): Place {
  const { path, computedAt, conversions } = place;
  return {
    key: step.to,
    path: step.property === null ? path : [step.property, ...path],
    computedAt: computedAt ?? (step.computed ? place.key : null),
    conversions:
      step.conversion === null
        ? conversions
        : [...conversions, step.conversion],
  };
}

const pathKeyOf = ({ path, computedAt }: Place): string =>
  JSON.stringify([computedAt !== null, ...path]);

/**
 * How often the walk went through a member to get here. A loop such as
 * `page = page.next` makes a longer path every time round, and going round
 * once is enough to say that `page` can be more than one place.
 */
function timesOnTheWay(key: string, reached: Reached): number {
  let times = 0;
  for (let at: Reached | null = reached; at !== null; at = at.from) {
    times += Number(at.place.key === key);
  }
  return times;
}

/**
 * The chain's steps, by the member each leaves from. Past `MOST_PATHS`
 * their order decides which paths to a member are kept.
 */
function stepsFrom(db: Database, key: string): Map<string, Step[]> {
  const steps = new Map<string, Step[]>();
  const add = (from: string, step: Step): void => {
    const already = steps.get(from);
    if (already === undefined) {
      steps.set(from, [step]);
      return;
    }
    already.push(step);
  };
  const plain = { property: null, computed: false, conversion: null };
  const rows = (relation: string): string[][] => answerRows(db, relation, key);
  for (const [, from = "", to = ""] of rows("wantedSourceHop")) {
    add(from, { ...plain, to });
  }
  for (const [, from = "", to = "", property = ""] of rows(
    "wantedSourceRead",
  )) {
    add(from, { ...plain, to, property });
  }
  for (const [, from = "", to = ""] of rows("wantedSourceKeyed")) {
    add(from, { ...plain, to, computed: true });
  }
  for (const [, from = "", to = "", conversion = ""] of rows(
    "wantedSourceConverts",
  )) {
    add(from, { ...plain, to, conversion });
  }
  return steps;
}

/** What a member with no step out of it is. `imported` is its import, which says most. */
function endOf(
  db: Database,
  key: string,
  member: string,
  imported: readonly string[] | undefined,
): SourceEnd {
  if (imported !== undefined) {
    const [, , module = "", name = ""] = imported;
    return { is: "import", module, name };
  }
  if (hasRow(db, "wantedSourceCall", key, member)) {
    return { is: "call" };
  }
  if (hasRow(db, "wantedSourceWritten", key, member)) {
    return { is: "written" };
  }
  return { is: "other" };
}

function hasRow(
  db: Database,
  relation: string,
  key: string,
  member: string,
): boolean {
  return db.lookup(relation, 0, key).some((row) => String(row[1]) === member);
}
