/**
 * Which code a run didn't read serves HTTP requests.
 *
 * A check says a route is missing because suss didn't find a handler for
 * it. The handler could be in code the run left out, and then nothing is
 * wrong. Only code that serves requests counts, since a script or a page
 * left out can't have the handler, and would otherwise hide a route that
 * is missing.
 */

import { sameProject, unreadWords } from "@suss/behavioral-ir";

import type {
  BehavioralSummary,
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

/** What suss didn't read that could serve a route beside `routes`, worded to follow "suss didn't read". */
export function unreadServersBeside(
  routes: readonly BehavioralSummary[],
  unread: UnreadRecord,
): string[] {
  return unread.flatMap((part) => {
    const said = serverIn(part);
    // JavaScript left out of one package says nothing about another's routes.
    const beside =
      part.kind !== "javascriptLeftOut" ||
      routes.some((route) =>
        sameProject(route.location.workspace, part.workspace),
      );
    return said === null || !beside ? [] : [said];
  });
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
