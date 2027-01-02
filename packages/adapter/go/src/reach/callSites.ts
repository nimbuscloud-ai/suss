/**
 * Where on a Go function's branches each call it makes is written.
 *
 * A function literal such as the one passed to `sort.Slice` is part of the
 * function around it. A call in one is placed at the statement the literal
 * is written in, under the guards around the literal and the guards inside
 * it. A deferred call is placed at its `defer` statement, with its place
 * among the function's deferred calls, since those run last to first.
 */

import {
  IdMap,
  IdSet,
  sharedGatingConditions,
  statementSites,
} from "@suss/extractor";

import { enclosingFunction } from "../facts/names.js";
import { deferredCallAt, deferredCallsOf } from "../paths/deferred.js";
import { goExitsOf } from "../paths/exits.js";
import { lowerGoBody } from "../paths/lowering.js";
import { firstLineOf } from "../paths/syntax.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { EffectSite, StatementSites } from "@suss/extractor";
import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";

export interface SiteReading {
  readonly names: GoFileNames;
  readonly predicateOf: (expression: GoNode) => Predicate;
}

/** Where a node is, with the conditions around it read by `predicateOf`, or else by the run's own reader. */
export type SiteAt = (
  node: GoNode,
  predicateOf?: (expression: GoNode) => Predicate,
) => EffectSite;

/** The site of each of these nodes, all written in `fn` or in a literal that is part of it. */
export function callSitesIn(
  fn: GoNode,
  nodes: readonly GoNode[],
  { names, predicateOf: predicateOfRun }: SiteReading,
): SiteAt {
  const byFunction = groupedByFunction(fn, nodes);
  const sites = new IdMap<GoNode, StatementSites<GoNode, GoNode>>();
  for (const [around, written] of byFunction) {
    const endsByCall = new IdSet(
      goExitsOf(around, names)
        .filter((exit) => exit.kind !== "return")
        .map((exit) => exit.statement),
    );
    sites.set(
      around,
      statementSites(written, {
        body: around.childForFieldName("body"),
        lower: (terminals) => lowerGoBody(around, { terminals, endsByCall }),
        firstLine: firstLineOf,
      }),
    );
  }

  const deferred = deferredCallsOf(fn);
  return (node, predicateOf = predicateOfRun) => {
    const siteIn = (level: Level): EffectSite => {
      const found = sites.get(level.around);
      return found === undefined
        ? { line: firstLineOf(level.node) }
        : found.siteOf(
            level.node,
            sharedGatingConditions(
              found.pathsTo(level.node),
              null,
              predicateOf,
            ),
          );
    };
    const [outermost, ...inner] = levelsBetween(fn, node);
    if (outermost === undefined) {
      return { line: firstLineOf(node) };
    }
    const site = siteIn(outermost);
    const order = deferredCallAt(node, deferred)?.order;
    return {
      ...site,
      preconditions: [
        ...(site.preconditions ?? []),
        ...inner.flatMap((level) => siteIn(level).preconditions ?? []),
      ],
      ...(order === undefined ? {} : { deferredOrder: order }),
    };
  };
}

/** A node, and the function whose own body it is written in. */
interface Level {
  readonly around: GoNode;
  readonly node: GoNode;
}

/** The node and each literal around it, from `fn`'s own body inwards. */
function levelsBetween(fn: GoNode, node: GoNode): Level[] {
  const levels: Level[] = [];
  for (let at = node; at.id !== fn.id; ) {
    const around = enclosingFunction(at);
    if (around === null) {
      return [];
    }
    levels.unshift({ around, node: at });
    at = around;
  }
  return levels;
}

function groupedByFunction(
  fn: GoNode,
  nodes: readonly GoNode[],
): [GoNode, GoNode[]][] {
  const groups = new Map<number, [GoNode, IdSet<GoNode>]>();
  for (const { around, node } of nodes.flatMap((one) =>
    levelsBetween(fn, one),
  )) {
    const group = groups.get(around.id) ?? [around, new IdSet<GoNode>()];
    group[1].add(node);
    groups.set(around.id, group);
  }
  return [...groups.values()].map(([around, written]) => [
    around,
    [...written],
  ]);
}
