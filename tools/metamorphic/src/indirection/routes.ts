/**
 * What suss says about the route of a program, and how that differs from
 * what it says about the direct program.
 *
 * A rewrite changes variables, files and line numbers, so none of those
 * are compared. What has to stay is the route, each status with the
 * conditions it is sent under, and the middleware around it.
 */

import { readWrapperMetadata } from "@suss/behavioral-ir";

import { guarded } from "./conditions.js";
import { changeBetween, missing, wrong } from "./difference.js";
import { missingFrom } from "./lists.js";
import { EVERYTHING } from "./seed.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";
import type { Guarded } from "./conditions.js";
import type { Difference } from "./difference.js";
import type { ProgramSeed } from "./seed.js";

interface DescribedRoute {
  /** One entry per response: its status and its conditions. */
  readonly responses: ReadonlyArray<{
    readonly status: string;
    readonly conditions: Guarded;
  }>;
  /** Each middleware and error handler, by when it runs. */
  readonly around: readonly string[];
}

export const UNREAD = "unread";

function statusOf({ output }: Transition): string | null {
  if (output.type !== "response") {
    return null;
  }

  return output.statusCode?.type === "literal"
    ? String(output.statusCode.value)
    : UNREAD;
}

function describedRoute(summary: BehavioralSummary): DescribedRoute {
  const applied = readWrapperMetadata(summary)?.applied ?? [];
  return {
    responses: summary.transitions.flatMap((transition) => {
      const status = statusOf(transition);
      return status === null
        ? []
        : [{ status, conditions: guarded(transition.conditions) }];
    }),
    around: applied
      .map((one) =>
        one.onThrow === true ? "an error handler" : "a middleware",
      )
      .sort(),
  };
}

/** The route a summary serves. A loader and an action don't have one of their own. */
function routeOf(summary: BehavioralSummary): string | null {
  const semantics = summary.identity.boundaryBinding?.semantics;
  if (summary.kind === "loader" || summary.kind === "action") {
    return summary.kind;
  }

  return summary.kind === "handler" && semantics?.name === "rest"
    ? `${semantics.method ?? UNREAD} ${semantics.path ?? UNREAD}`
    : null;
}

function routesIn(
  summaries: readonly BehavioralSummary[],
): Map<string, DescribedRoute> {
  return new Map(
    summaries.flatMap((summary) => {
      const route = routeOf(summary);
      return route === null ? [] : [[route, describedRoute(summary)] as const];
    }),
  );
}

function statusesOf({ responses }: DescribedRoute): string[] {
  return [...new Set(responses.map((one) => one.status))];
}

/** The conditions a route sends each of its statuses under. */
function conditionsOf(
  { responses }: DescribedRoute,
  status: string,
): Guarded[] {
  return responses
    .filter((one) => one.status === status)
    .map((one) => one.conditions);
}

function differenceIn(
  direct: DescribedRoute,
  rewritten: DescribedRoute,
): Difference | null {
  const gained = missingFrom(statusesOf(rewritten), statusesOf(direct)).filter(
    (status) => status !== UNREAD,
  );
  if (gained.length > 0) {
    return wrong(`also ${gained.join(", ")}`);
  }

  const lost = missingFrom(statusesOf(direct), statusesOf(rewritten));
  if (lost.length > 0) {
    return missing(`no ${lost.join(", ")}`);
  }

  // One more middleware isn't wrong. It's the function a rewrite puts
  // around the handler, and a status it sent would be in `gained`.
  const [around] = missingFrom(direct.around, rewritten.around);
  return around === undefined
    ? differenceInConditions(direct, rewritten)
    : missing(`no ${around.replace(/^an? /, "")}`);
}

function differenceInConditions(
  direct: DescribedRoute,
  rewritten: DescribedRoute,
): Difference | null {
  const differences = statusesOf(direct).flatMap((status) => {
    const change = changeBetween(
      conditionsOf(direct, status),
      conditionsOf(rewritten, status),
    );
    if (change === "says another") {
      return [wrong(`another condition for ${status}`)];
    }

    return change === "says less"
      ? [missing(`the condition of ${status}`)]
      : [];
  });
  return worstOf(differences);
}

function worstOf(differences: readonly Difference[]): Difference | null {
  return differences.find((one) => one.isWrong) ?? differences[0] ?? null;
}

function compareRoutes(
  direct: readonly BehavioralSummary[],
  rewritten: readonly BehavioralSummary[],
): Difference | null {
  const before = routesIn(direct);
  const after = routesIn(rewritten);
  const added = missingFrom([...after.keys()], [...before.keys()]).map((name) =>
    wrong(`another route, ${name}`),
  );
  const differences = [...before].flatMap(([name, route]) => {
    const same = after.get(name);
    return same === undefined
      ? [missing("no route")]
      : (differenceIn(route, same) ?? []);
  });
  return worstOf([...added, ...differences]);
}

/** The part of the direct program's answer that a middleware and what it's given show up in. */
const SHOWN_BY = { middleware: "401", next: "401" };

/**
 * How a program with one route is compared. `expected` is what the app
 * does when it runs: the statuses it sends, and its error handler.
 */
export function comparedAsRoute(
  ...expected: readonly string[]
): Pick<ProgramSeed, "compare" | "missingDirectly" | "shownBy"> {
  return {
    compare: compareRoutes,
    shownBy: SHOWN_BY,
    missingDirectly: (direct) => {
      const [route] = [...routesIn(direct).values()];
      return route === undefined
        ? [EVERYTHING]
        : missingFrom(expected, [...statusesOf(route), ...route.around]);
    },
  };
}
