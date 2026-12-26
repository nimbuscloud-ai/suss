/**
 * Which code a run didn't read serves HTTP requests.
 *
 * A check says a route is missing because suss didn't find a handler for
 * it. The handler could be in code the run left out, or be added by a
 * function suss couldn't follow the app into, and then nothing is wrong.
 * Only code that serves requests counts, since a script or a page left
 * out can't have the handler, and would otherwise hide a route that is
 * missing.
 */

import { readServedBesideMetadata, unreadWords } from "@suss/behavioral-ir";

import type {
  BehavioralSummary,
  ServedBesideEntry,
  UnreadKind,
  UnreadPart,
  UnreadRecord,
} from "@suss/behavioral-ir";

/** How a part shows that its code serves requests: the packs it was left out of say so, or one of its files does. */
type ShownBy = "sides" | "file" | null;

const SHOWN_BY: Readonly<Record<UnreadKind, ShownBy>> = {
  readFailed: "sides",
  packNeedsConfig: "sides",
  projectNotRead: "sides",
  sourceNotRead: "sides",
  loadedFilesLeftOut: "sides",
  javascriptLeftOut: "file",
  sourceOutsideProjects: "file",
  packPathMissing: null,
  tsconfigPartlyRead: null,
  fileSkipped: null,
  testFilesNotRead: null,
  functionThrew: null,
  exportsUnread: null,
  packThrew: null,
  helperUnmatched: null,
  registrationUnread: null,
  handlerNotFound: null,
  submoduleNotCheckedOut: null,
  projectNoPackRead: null,
  folderLeftOut: null,
  formatNotRead: null,
  libraryWithoutPack: null,
  manifestReadInPart: null,
  contractUnread: null,
  servedBeside: null,
  routeUnread: null,
  packStatesNothing: null,
  entryNotRead: null,
};

/**
 * The code the run left out that could have a route of `project`, each
 * worded to follow "suss didn't read". A null `project` means the route
 * could be in any. Another package that wasn't read says nothing about a
 * service that was read in full, so its missing routes stay findings.
 */
export function serversNotRead(
  project: string | null,
  unread: UnreadRecord,
): string[] {
  return unread
    .filter(
      (part) =>
        project === null ||
        part.kind === "sourceOutsideProjects" ||
        projectOf(part) === project,
    )
    .flatMap((part) => serverIn(part) ?? []);
}

/** The project code is in, "" when nothing gave it a name, as with every Python and Ruby read. */
export function projectOf(place: { workspace?: string | undefined }): string {
  return place.workspace ?? "";
}

function serverIn(part: UnreadPart): string | null {
  const shownBy = SHOWN_BY[part.kind];
  if (shownBy === "file" && "serves" in part && part.serves !== undefined) {
    return `${part.serves.file}, which the ${part.serves.pack} pack would read`;
  }

  const servesHttp = part.sides.some(
    (side) => side.semantics === "rest" && side.role === "provider",
  );
  return shownBy === "sides" && servesHttp ? unreadWords(part).object : null;
}

/** A call that adds routes to an app or a router, or may, where suss couldn't follow it. */
export interface RouterNotFollowed {
  /** Worded to follow "suss couldn't follow". */
  where: string;
  entry: ServedBesideEntry;
}

/**
 * Where the apps and routers behind `routes` got routes that suss
 * couldn't follow, once for each function and path, the one called most
 * often first. That is code the app went into, a package that serves
 * routes, or a proxy. Every route of a pack has the same list.
 */
export function routersNotFollowed(
  routes: readonly BehavioralSummary[],
): RouterNotFollowed[] {
  const entries = new Set(
    routes.flatMap((route) => readServedBesideMetadata(route)?.entries ?? []),
  );
  const byFunction = new Map<string, ServedBesideEntry[]>();
  for (const entry of entries) {
    if (addsRoutes(entry)) {
      const key = JSON.stringify([entry.written, entry.path]);
      byFunction.set(key, [...(byFunction.get(key) ?? []), entry]);
    }
  }
  return [...byFunction.values()]
    .sort((one, other) => other.length - one.length)
    .flatMap(([entry]) =>
      entry === undefined ? [] : [{ where: callAt(entry), entry }],
    );
}

function addsRoutes({ by, mayNotServe, routerUnread }: ServedBesideEntry) {
  return (
    routerUnread === true ||
    (mayNotServe === undefined && (by === "package" || by === "proxy"))
  );
}

function callAt(entry: ServedBesideEntry): string {
  const call = (entry.written ?? "a call").split("\n")[0] ?? "";
  const under = entry.path?.replace(/\/\{[^/]*\*\}$/, "") ?? "";
  // A reader that only knows the file says line 1.
  const place = entry.line === 1 ? entry.file : `${entry.file}:${entry.line}`;
  return `\`${call}\` at ${place}, which may add routes${under === "" ? "" : ` under ${under}`}`;
}
