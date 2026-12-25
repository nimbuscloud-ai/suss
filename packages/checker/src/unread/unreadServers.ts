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

import {
  readServedBesideMetadata,
  sameProject,
  unreadWords,
} from "@suss/behavioral-ir";

import { servesCall } from "../unknown-route/servedBeside.js";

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
  javascriptLeftOut: "file",
  sourceOutsideProjects: "file",
  packPathMissing: null,
  tsconfigPartlyRead: null,
  fileSkipped: null,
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

/** The code the run left out that could have a handler beside `routes`, each worded to follow "suss didn't read". */
export function serversNotRead(
  routes: readonly BehavioralSummary[],
  unread: UnreadRecord,
): string[] {
  return unread
    .filter((part) => isBeside(part, routes))
    .flatMap((part) => serverIn(part) ?? []);
}

/** JavaScript left out of one package says nothing about another's routes. */
function isBeside(
  part: UnreadPart,
  routes: readonly BehavioralSummary[],
): boolean {
  return (
    part.kind !== "javascriptLeftOut" ||
    routes.some((route) =>
      sameProject(route.location.workspace, part.workspace),
    )
  );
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

/** A call that an app or a router goes into, where suss couldn't follow it. */
export interface RouterNotFollowed {
  /** Worded to follow "suss couldn't follow". */
  where: string;
  mayServe(method: string | null, path: string): boolean;
}

/**
 * Where the apps and routers behind `routes` went and suss couldn't
 * follow them, once for each function and path, the one called most often
 * first. Every route of a pack has the same list.
 */
export function routersNotFollowed(
  routes: readonly BehavioralSummary[],
): RouterNotFollowed[] {
  const entries = new Set(
    routes.flatMap((route) => readServedBesideMetadata(route)?.entries ?? []),
  );
  const byFunction = new Map<string, ServedBesideEntry[]>();
  for (const entry of entries) {
    if (entry.routerUnread === true) {
      const key = JSON.stringify([entry.written, entry.path]);
      byFunction.set(key, [...(byFunction.get(key) ?? []), entry]);
    }
  }
  return [...byFunction.values()]
    .sort((one, other) => other.length - one.length)
    .flatMap(([entry]) =>
      entry === undefined
        ? []
        : [
            {
              where: callAt(entry),
              mayServe: (method: string | null, path: string) =>
                servesCall(entry, method, path),
            },
          ],
    );
}

function callAt(entry: ServedBesideEntry): string {
  const call = (entry.written ?? "a call").split("\n")[0] ?? "";
  const under = entry.path?.replace(/\/\{[^/]*\*\}$/, "") ?? "";
  // A reader that only knows the file says line 1.
  const place = entry.line === 1 ? entry.file : `${entry.file}:${entry.line}`;
  return `\`${call}\` at ${place}, which may add routes${under === "" ? "" : ` under ${under}`}`;
}
