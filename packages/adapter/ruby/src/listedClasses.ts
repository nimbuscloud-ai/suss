/**
 * Reads a list of exception classes the way Ruby and Rails spell one:
 * `rescue A, *ERRORS => e`, `suppress(A)` and `rescue_from(A, *ERRORS)`.
 * Every reader of such a list goes through here, so a spelling one of
 * them learns, such as a splatted constant, reaches the others.
 */

import { children } from "./ast.js";
import { constantRefCandidates, nestingAt } from "./scope.js";
import { stringValueOf, writtenNodeOf } from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { RbNode } from "./parser.js";
import type { ConstantRef } from "./scope.js";

/** The classes a list refers to, and whether an argument in it couldn't be read. */
export interface ListedClasses {
  readonly refs: readonly ConstantRef[];
  /**
   * Whether one argument isn't a constant, or a splat of an array the
   * facts can read, so a handler declared with the list may catch anything.
   */
  readonly someUnread: boolean;
}

/** Options controlling which argument forms count as exception class names. */
export interface ListedClassesOptions {
  /** Also read a string with a class's name, as Rails `rescue_from` accepts. */
  readonly acceptStrings?: boolean;
}

/**
 * The constants these arguments refer to, named from `nesting`. A splat of
 * an array the facts can read gives the array's classes, named from where
 * the array is written.
 */
export function classesListedIn(
  nodes: readonly RbNode[],
  nesting: readonly string[],
  facts: Database | undefined,
  options: ListedClassesOptions = {},
): ListedClasses {
  return classesSpreadIn(nodes, nesting, facts, options, new Set());
}

/**
 * `spreading` is the arrays whose splats are being read already. An array
 * that reaches itself through a splat leaves that splat unread.
 */
function classesSpreadIn(
  nodes: readonly RbNode[],
  nesting: readonly string[],
  facts: Database | undefined,
  options: ListedClassesOptions,
  spreading: ReadonlySet<RbNode>,
): ListedClasses {
  const refs: ConstantRef[] = [];
  let someUnread = false;
  for (const node of nodes) {
    const array = spreadArray(node, facts);
    if (array !== null && !spreading.has(array)) {
      const spread = classesSpreadIn(
        children(array),
        nestingAt(array),
        facts,
        options,
        new Set([...spreading, array]),
      );
      refs.push(...spread.refs);
      someUnread ||= spread.someUnread;
      continue;
    }

    const ref = classRefOf(
      node,
      nesting,
      facts,
      options.acceptStrings === true,
    );
    if (ref === null) {
      someUnread = true;
      continue;
    }
    refs.push(ref);
  }
  return { refs, someUnread };
}

/** The array literal a `*ERRORS` argument spreads, or null for any other node. */
function spreadArray(node: RbNode, facts: Database | undefined): RbNode | null {
  const spread = node.type === "splat_argument" ? children(node)[0] : null;
  const written =
    spread === undefined || spread === null
      ? null
      : writtenNodeOf(spread, facts);
  return written?.type === "array" ? written : null;
}

function classRefOf(
  node: RbNode,
  nesting: readonly string[],
  facts: Database | undefined,
  acceptStrings: boolean,
): ConstantRef | null {
  const candidates = constantRefCandidates(node, nesting);
  if (candidates.length > 0) {
    return { text: node.text, candidates };
  }
  if (!acceptStrings) {
    return null;
  }
  const named = stringValueOf(node, facts);
  return named === null ? null : { text: node.text, candidates: [named] };
}
