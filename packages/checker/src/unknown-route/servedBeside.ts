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

import { requestsLabel } from "./unreadRoutes.js";

import type {
  ServedBesideEntry,
  ServedBesideMetadata,
} from "@suss/behavioral-ir";
import type { UnreadRoute } from "./unreadRoutes.js";

/** Past this many fillings the call is taken to be served, rather than guessed at. */
const FILLINGS_CAP = 256;

/** What fills a hole that matches none of the words the expression spells. */
const ANY_WORD = "suss-any";

const HOLE = /^\{[^{}]*\}$/;

/** A hole that covers more than one segment, `{AREA+}`. */
const WIDE_HOLE = /[+*]\}$/;

/** What the entries beside one pack's routes do with a call. */
export interface BesideCall {
  /** The entries that serve it, so its route isn't missing. */
  readonly serves: readonly ServedBesideEntry[];
  /** The entries suss couldn't read that may serve it. They only count when `serves` is empty. */
  readonly unread: readonly UnreadRoute[];
  /** Why something else may serve it, one reason for each entry. They only count when `serves` and `unread` are empty. */
  readonly doubts: readonly string[];
}

/**
 * What the entries do with a call that has this method and path. A null
 * method is one suss couldn't read, which may be any.
 */
export function besideCall(
  { pack, entries }: ServedBesideMetadata,
  method: string | null,
  path: string,
): BesideCall {
  const covering = entries.filter(
    (entry) => entry.by === "wrapper" || coversCall(entry, method, path),
  );
  const thatDo = (part: keyof BesideCall) =>
    covering.filter((entry) => partOf(entry) === part);
  return {
    serves: thatDo("serves"),
    unread: thatDo("unread").map((entry) => unreadEntry(entry, pack)),
    doubts: thatDo("doubts").map((entry) => doubtAbout(entry, pack)),
  };
}

/**
 * Which part an entry that covers the call goes in. Three kinds leave a
 * doubt. A rule with `mayNotServe` depends on something suss can't tell,
 * a `wrapper` is a function the config goes through that suss couldn't
 * read, which usually adds a build step and no route, and a `package`
 * with `mayNotServe` is one that suss doesn't know.
 */
function partOf(entry: ServedBesideEntry): keyof BesideCall {
  if (entry.by === "wrapper" || packageUnknown(entry)) {
    return "doubts";
  }
  if (requestsUnread(entry)) {
    return "unread";
  }
  return entry.mayNotServe === undefined ? "serves" : "doubts";
}

/** Whether the entry comes from a package that may not serve anything, as far as suss knows. */
function packageUnknown(entry: ServedBesideEntry): boolean {
  return entry.by === "package" && entry.mayNotServe !== undefined;
}

/** What suss lists only when it couldn't follow it. A path on one says where its routes are, and nothing says which ones it has. */
const NOT_FOLLOWED: ReadonlySet<ServedBesideEntry["by"]> = new Set([
  "config",
  "mount",
  "package",
  "unread",
]);

/** Whether suss couldn't read which requests the entry serves, or read them only in part. */
function requestsUnread(entry: ServedBesideEntry): boolean {
  return (
    NOT_FOLLOWED.has(entry.by) ||
    entry.unreadPath !== undefined ||
    (entry.path === undefined && entry.pattern === undefined)
  );
}

function unreadEntry(entry: ServedBesideEntry, pack: string): UnreadRoute {
  const { by, methods, path, pattern, file, line, written, unreadPath } = entry;
  const known = path ?? (pattern === undefined ? undefined : written);
  const serves = requestsLabel(
    methods ?? ["*"],
    known === undefined ? undefined : [known],
  );
  return unreadPath === undefined
    ? { serves, file, line, reason: entryUnread(entry, pack) }
    : { serves, name: by, file, line, reason: unreadPath.why };
}

function doubtAbout(entry: ServedBesideEntry, pack: string): string {
  return entry.mayNotServe === undefined
    ? entryUnread(entry, pack)
    : `${entryLabel(entry)} may serve this call: ${entry.mayNotServe}`;
}

/** The entry with its file and line, such as `` the rewrite `/shop/:path*` at next.config.js:3 ``. */
export function entryLabel({
  by,
  file,
  line,
  written,
}: ServedBesideEntry): string {
  const what = by === "unread" ? "route suss couldn't read" : by;
  const code = written === undefined ? "" : ` \`${written}\``;
  return `the ${what}${code} at ${file}:${line}`;
}

/**
 * Why something beside a pack's routes may serve an operation that a
 * contract declares. A file server covers every path below its own, and
 * a contract seldom declares one of its files, so it only leaves a doubt.
 */
export function doubtsAboutOperation(
  { entries }: ServedBesideMetadata,
  method: string | null,
  path: string,
): string[] {
  return entries.flatMap((entry) => {
    const why = whyInDoubt(entry);
    return why !== undefined && coversCall(entry, method, path)
      ? [`${entryLabel(entry)} may serve this operation: ${why}`]
      : [];
  });
}

function whyInDoubt(entry: ServedBesideEntry): string | undefined {
  if (packageUnknown(entry)) {
    return entry.mayNotServe;
  }
  return entry.by === "static"
    ? "suss didn't look for a file with that path"
    : undefined;
}

/** What suss doesn't know about the entry, with where it is. */
function entryUnread(
  { by, file, line, written }: ServedBesideEntry,
  pack: string,
): string {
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
    const options = segmentFillings(segment, words);
    if (filled.length * options.length > FILLINGS_CAP) {
      return null;
    }
    filled = filled.flatMap((head) =>
      options.map((option) => `${head}/${option}`),
    );
  }
  return filled.map((one) => (one === "" ? "/" : one));
}

function segmentFillings(segment: string, words: readonly string[]): string[] {
  if (!HOLE.test(segment)) {
    return [segment];
  }
  const alone = [ANY_WORD, ...words];
  return WIDE_HOLE.test(segment)
    ? [...alone, ...alone.map((word) => `${word}/${ANY_WORD}`)]
    : alone;
}
