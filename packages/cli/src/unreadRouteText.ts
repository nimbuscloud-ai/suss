/**
 * How a report writes the calls that weren't compared because a route
 * suss couldn't read may take them: each route on a line with what suss
 * knows of it, and its calls below. Routes that may take the same calls
 * share one list of them.
 */

import type { UnreadRoute, UnreadRouteGroup } from "@suss/checker";

/** How many routes, and how many calls, one group prints before it counts the rest. */
const LISTED = 5;

/** The heading over the groups, with how many calls they have between them. */
export function unreadRoutesHeading(
  groups: readonly UnreadRouteGroup[],
): string {
  const calls = new Set(
    groups.flatMap((group) =>
      group.calls.map(({ consumer, call }) => `${consumer}\0${call}`),
    ),
  ).size;
  return calls === 1
    ? "1 REST call was not compared, because a route suss couldn't read may take it:"
    : `${calls} REST calls were not compared, because a route suss couldn't read may take them:`;
}

/** One group as lines that go two spaces under its heading, the calls two further in. */
export function unreadRouteGroupText(
  { routes, calls }: UnreadRouteGroup,
  all: boolean,
): string {
  return [
    ...listed(routes.map(routeText), "route", all),
    ...listed(
      calls.map(({ consumer, call }) => `  ${call}, from ${consumer}`),
      "call",
      all,
      "  ",
    ),
  ].join("\n  ");
}

function routeText({ serves, name, file, line, reason }: UnreadRoute): string {
  const where = name === undefined ? "" : ` (${name} at ${file}:${line})`;
  return `${serves}${where}: ${reason}`;
}

function listed(
  entries: readonly string[],
  what: string,
  all: boolean,
  indent = "",
): string[] {
  const rest = entries.length - LISTED;
  if (all || rest <= 0) {
    return [...entries];
  }

  const more = `${rest} more ${what}${rest === 1 ? "" : "s"}`;
  return [...entries.slice(0, LISTED), `${indent}... and ${more}`];
}
