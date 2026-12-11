/**
 * The nodes the value lowering gives the engine. Most are tree-sitter
 * nodes. The rest are made up where one Go construct reads as several of
 * the engine's: `if x := f(); x > 0` is the statement `x := f()` and then
 * a branch, and `a, b := f()` takes the call's result once and gives
 * each name its position. Each made-up node is made once for its kind,
 * node and number, so the engine can key and compare it like a parsed one.
 */

import type { GoNode } from "../parser.js";

/** The kinds of made-up node, and what each one is. */
export type DerivedKind =
  /** An expression under a const spec that repeats it, where `iota` counts on. */
  | "iota"
  /** An `if`, a `switch` or a `for` after its initializer has run. */
  | "afterInit"
  /** A statement giving each value on the right of a multi-assignment a name of its own. */
  | "temps"
  /** A read of one of those names. */
  | "temp"
  /** A statement writing one name on the left of a multi-assignment. */
  | "assignAt"
  /** The result at one position of a call that several names take apart. */
  | "part"
  /** The same, read off the value a multi-assignment bound to a name of its own. */
  | "tempPart"
  /** A number literal, for a position or for the step of `++`. */
  | "number"
  /** An expression that can be any of several written values. */
  | "oneOf"
  /** An expression nothing can read. */
  | "unknown"
  /** The names a function sets before its first statement: a variadic parameter and named results. */
  | "prelude"
  /** The names a range clause declares, bound to values nothing reads. */
  | "rangeBind"
  /** A loop's condition, read at the top of each pass. */
  | "loopTest"
  /** An expression switch's value, bound once to a name of its own. */
  | "tag"
  /** One case of an expression switch as an `if`, whose `else` is the next case. */
  | "caseLink"
  /** Whether a case matches: any of its values, from the one at `options[0]` on. */
  | "caseTest"
  /** Whether a switch's value equals one value of a case. */
  | "caseEquals"
  /** A type switch's alias, bound again at the start of one clause. */
  | "caseAlias"
  /** The zero value of a declared type. */
  | "zero"
  /** The zero value of a struct field the code doesn't write, made at the field's name so a value nobody knows is named after it. */
  | "fieldZero"
  /**
   * An expression the facts say a value was written as, read away from
   * the path that wrote it, where a later write to one of its fields is
   * out of sight. A struct it builds leaves the fields it doesn't list
   * unknown.
   */
  | "writtenElsewhere"
  /** The named results a bare `return` gives back. */
  | "results"
  /** A `return` list with each value at `options` unknown, since Go reads it after a call that may change it. */
  | "afterCalls"
  /** A statement that hands a call a local's address, read the way it is written. */
  | "asWritten"
  /** A write of a value nobody knows to a local whose address a call was handed. */
  | "pointedAt";

export interface Derived {
  readonly derived: DerivedKind;
  /** The parsed node the made-up one is written at, or null for a number or an unknown. */
  readonly node: GoNode | null;
  readonly index: number;
  /** For `oneOf`, the values it can be. */
  readonly options: readonly GoNode[];
  readonly id: string;
}

export type GoValueNode = GoNode | Derived;

export function isDerived(node: GoValueNode): node is Derived {
  return "derived" in node;
}

/** Made-up nodes by the parsed node they are written at, so they go when the tree goes. */
const madeAt = new WeakMap<GoNode, Map<string, Derived>>();
const madeAtNothing = new Map<string, Derived>();

/** The made-up node of `kind` at `node` and `index`, the same object every time it is asked for. */
export function derived(
  kind: DerivedKind,
  node: GoNode | null,
  index = 0,
  options: readonly GoNode[] = [],
): Derived {
  const anchor = node ?? options[0] ?? null;
  const optionIds = options.map((option) => option.id).join(",");
  const id = `${kind}:${node?.id ?? ""}:${index}:${optionIds}`;
  let table = anchor === null ? madeAtNothing : madeAt.get(anchor);
  if (table === undefined) {
    table = new Map();
    madeAt.set(anchor as GoNode, table);
  }
  const known = table.get(id);
  if (known !== undefined) {
    return known;
  }
  const fresh: Derived = { derived: kind, node, index, options, id };
  table.set(id, fresh);
  return fresh;
}

/** The named children of a node, comments left out. */
export function namedOf(node: GoNode | null): GoNode[] {
  return (node?.namedChildren ?? []).filter(
    (child) => child.type !== "comment",
  );
}

/** The expression inside any parentheses around it. */
export function peelParens(node: GoNode): GoNode {
  const [inner] = namedOf(node);
  return node.type === "parenthesized_expression" && inner !== undefined
    ? peelParens(inner)
    : node;
}

/** The name the engine binds a value the lowering reads once under, such as one on the right of a multi-assignment. */
export function tempName(statement: GoNode, index: number): string {
  return `\u0001${statement.id}@${index}`;
}

/** The key the engine compares and remembers a node by. */
export function idOf(node: GoValueNode): unknown {
  return node.id;
}

/** The made-up nodes that read the same value as the parsed node they are made at. */
const READ_AS_PARSED = new Set<DerivedKind>(["iota", "writtenElsewhere"]);

/**
 * The parsed node a lowered node reads the same value as, for a lookup
 * in the facts. A repeated `iota` expression is its written expression,
 * and so is an expression the facts gave; any other made-up node has
 * none.
 */
export function parsedNodeOf(node: GoValueNode): GoNode | null {
  if (!isDerived(node)) {
    return node;
  }
  return READ_AS_PARSED.has(node.derived) ? node.node : null;
}

/** An expression the facts gave, marked as read away from the path that wrote it. */
export function writtenElsewhere(node: GoValueNode): GoValueNode {
  return isDerived(node) ? node : derived("writtenElsewhere", node);
}
