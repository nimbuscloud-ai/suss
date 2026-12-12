/**
 * Reads a list of exception classes the way Ruby and Rails spell one:
 * `rescue A, *ERRORS => e`, `suppress(A)` and `rescue_from(A, *ERRORS)`.
 * Every reader of such a list goes through here, so a spelling one of
 * them learns, such as a splatted constant or concatenated constant
 * arrays, reaches the others.
 */

import { children, field } from "./ast.js";
import { constantRefCandidates, nestingAt } from "./scope.js";
import { stringValueOf, writtenNodeOf } from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { RbNode } from "./parser.js";
import type { ConstantRef } from "./scope.js";

/** The classes a list refers to, and whether an argument in it couldn't be read. */
export interface ListedClasses {
  readonly refs: readonly ConstantRef[];
  /**
   * Whether one argument isn't a constant, or a splat of an array expression
   * the facts can read, so a handler declared with the list may catch anything.
   */
  readonly someUnread: boolean;
}

/** Options controlling which argument forms count as exception class names. */
export interface ListedClassesOptions {
  /** Also read a string with a class's name, as Rails `rescue_from` accepts. */
  readonly acceptStrings?: boolean;
}

/** No-argument calls on an array of classes that return the same set of classes. */
const IDENTITY_ARRAY_METHODS = new Set(["freeze", "dup", "uniq"]);

/** Binary operators that combine two arrays of classes into one. */
const ARRAY_COMBINERS = new Set(["+", "|"]);

/**
 * The constants these arguments refer to, named from `nesting`. A splat of
 * an array expression the facts can read gives its classes, named from where
 * each array literal is written.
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
 * `spreading` is the expressions whose splats are being read already. An
 * expression that reaches itself through a splat leaves that splat unread.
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
    if (node.type === "splat_argument") {
      const target = children(node)[0];
      const spread =
        target === undefined
          ? { refs: [], someUnread: true }
          : classesFromArrayExpr(target, facts, options, spreading);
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

/**
 * Resolves an expression being splatted (`ERRORS`, `[A, B].freeze`,
 * `(CLIENT_ERRORS + SERVER_ERRORS).freeze`, `A | B`, `[*BASE, Extra]`)
 * to its exception classes.
 */
function classesFromArrayExpr(
  raw: RbNode,
  facts: Database | undefined,
  options: ListedClassesOptions,
  spreading: ReadonlySet<RbNode>,
): ListedClasses {
  const expr = unwrapArrayWrappers(raw);
  if (spreading.has(expr)) {
    return { refs: [], someUnread: true };
  }
  const next = new Set([...spreading, expr]);

  if (expr.type === "array") {
    return classesSpreadIn(
      children(expr),
      nestingAt(expr),
      facts,
      options,
      next,
    );
  }

  if (expr.type === "binary") {
    const operator = field(expr, "operator")?.text ?? "";
    const left = field(expr, "left");
    const right = field(expr, "right");
    if (ARRAY_COMBINERS.has(operator) && left !== null && right !== null) {
      return combineLists([
        classesFromArrayExpr(left, facts, options, next),
        classesFromArrayExpr(right, facts, options, next),
      ]);
    }
    return { refs: [], someUnread: true };
  }

  const written = writtenNodeOf(expr, facts);
  if (written === null) {
    return { refs: [], someUnread: true };
  }
  return classesFromArrayExpr(written, facts, options, next);
}

/** Unwraps parentheses and `.freeze` / `.dup` / `.uniq` around an array expression. */
function unwrapArrayWrappers(node: RbNode): RbNode {
  let at = node;
  while (true) {
    if (at.type === "parenthesized_statements") {
      const inner = children(at);
      if (inner.length === 1 && inner[0] !== undefined) {
        at = inner[0];
        continue;
      }
      return at;
    }
    if (
      at.type === "call" &&
      field(at, "arguments") === null &&
      IDENTITY_ARRAY_METHODS.has(field(at, "method")?.text ?? "")
    ) {
      const receiver = field(at, "receiver");
      if (receiver !== null) {
        at = receiver;
        continue;
      }
    }
    return at;
  }
}

function combineLists(lists: readonly ListedClasses[]): ListedClasses {
  return {
    refs: lists.flatMap((one) => one.refs),
    someUnread: lists.some((one) => one.someUnread),
  };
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
