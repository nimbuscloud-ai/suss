/**
 * Whether something a framework pack read beside its routes, such as a
 * rewrite, a proxy or a static file, can serve one call.
 *
 * A pack writes what each one serves as a route path when it can, and
 * as a regular expression over the request path when the framework's
 * own syntax goes further than a route path does, as a Next.js matcher
 * with a negative lookahead does. A call's path can have holes in it,
 * and a regular expression is tried with each hole filled in by every
 * word the expression spells, so a hole that could be that word is not
 * missed.
 */

import { unreadClause } from "@suss/behavioral-ir";
import { methodsAgree, routePathsMeet } from "@suss/ir-core";

import type {
  ServedBesideEntry,
  ServedBesideMetadata,
} from "@suss/behavioral-ir";

/** Past this many fillings the call is taken to be served, rather than guessed at. */
const FILLINGS_CAP = 256;

/** What fills a hole that matches none of the words the expression spells. */
const ANY_WORD = "suss-any";

const HOLE = /^\{[^{}]*\}$/;

/** What the entries beside one pack's routes do with a call. */
export interface BesideCall {
  /** The entries that serve it, so its route isn't missing. */
  readonly serves: readonly ServedBesideEntry[];
  /** Why something else may serve it, one reason for each entry. They only count when `serves` is empty. */
  readonly doubts: readonly string[];
}

/**
 * What the entries do with a call that has this method and path. A null
 * method is one suss couldn't read, which may be any.
 *
 * Three kinds of entry leave a doubt and don't serve the call. A rule
 * with `mayNotServe` covers the path and depends on something suss can't
 * tell. One with `unreadPath` may be for another path. A `wrapper` is a
 * function the config goes through that suss couldn't read, and those
 * usually add a build step and no route.
 */
export function besideCall(
  { pack, entries }: ServedBesideMetadata,
  method: string | null,
  path: string,
): BesideCall {
  const covering = entries.filter(
    (entry) => entry.by === "wrapper" || coversCall(entry, method, path),
  );
  const serves: ServedBesideEntry[] = [];
  const doubts: string[] = [];
  for (const entry of covering) {
    const doubt = doubtAbout(entry, pack);
    if (doubt === null) {
      serves.push(entry);
    } else {
      doubts.push(doubt);
    }
  }
  return { serves, doubts };
}

function doubtAbout(entry: ServedBesideEntry, pack: string): string | null {
  const { by, file, line, written, mayNotServe, unreadPath } = entry;
  if (by === "wrapper") {
    return unreadClause({
      kind: "servedBeside",
      directory: ".",
      sides: [],
      pack,
      by,
      file,
      line,
      ...(written === undefined ? {} : { written }),
    });
  }
  const whys = [unreadPath?.why ?? [], mayNotServe ?? []].flat();
  if (whys.length === 0) {
    return null;
  }
  const code = written === undefined ? "" : ` \`${written}\``;
  return `the ${by}${code} at ${file}:${line} may serve this call: ${whys.join(", and ")}`;
}

/** Whether the entry's methods and requests include this call. */
export function coversCall(
  entry: ServedBesideEntry,
  method: string | null,
  path: string,
): boolean {
  if (
    method !== null &&
    entry.methods !== undefined &&
    !entry.methods.some((served) => methodsAgree(served, method))
  ) {
    return false;
  }
  if (entry.path !== undefined) {
    return routePathsMeet(entry.path, path);
  }
  if (entry.pattern !== undefined) {
    return patternMatchesCall(entry.pattern, path);
  }
  return true;
}

function patternMatchesCall(pattern: string, path: string): boolean {
  let expression: RegExp;
  try {
    expression = new RegExp(pattern);
  } catch {
    return true;
  }
  const fillings = callFillings(path, wordsIn(pattern));
  if (fillings === null) {
    return true;
  }
  return fillings.some((filled) => expression.test(filled));
}

/** The words a regular expression spells out, which a hole in a call could be. */
function wordsIn(pattern: string): string[] {
  const words = pattern.match(/[A-Za-z0-9_~-]+/g) ?? [];
  return [...new Set(words)].filter((word) => word.length > 1);
}

/** The call's path with every hole filled in each way, or null past the cap. */
function callFillings(path: string, words: readonly string[]): string[] | null {
  let filled = [""];
  for (const segment of path.split("/").slice(1)) {
    const options = HOLE.test(segment) ? [ANY_WORD, ...words] : [segment];
    if (filled.length * options.length > FILLINGS_CAP) {
      return null;
    }
    filled = filled.flatMap((head) =>
      options.map((option) => `${head}/${option}`),
    );
  }
  return filled.map((one) => (one === "" ? "/" : one));
}
