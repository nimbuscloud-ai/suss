/**
 * The nodes the value lowering gives the engine. Most are tree-sitter
 * nodes. The rest are made up where one Rust construct reads as several
 * of the engine's: an `if` or a `match` whose value a `let` takes is a
 * branch that assigns the name in each arm, and a `match` is a chain of
 * `if`s, one per arm. Each made-up node is made once for its kind, node,
 * number and the node it reads, so the engine can key and compare it like
 * a parsed one.
 */

import { valuesIn } from "../facts/values.js";

import type { RustNode } from "../parser.js";

/** Where an expression's value goes when the lowering writes it as statements. */
export type Sink = "return" | "assign" | "discard";

/** The kinds of made-up node, and what each one is. */
export type DerivedKind =
  /** A statement that gives an expression's value to its sink: back from the function, to a name, or nowhere. */
  | "into"
  /** One arm of a `match` as an `if`, whose `else` is the arms after it. */
  | "arm"
  /** One of the statements a `cfg` picks between, as an `if` whose `else` is the ones after it. `node` is the first of them. */
  | "cfgArm"
  /** An `if let` as an `if` on its pattern, which binds the pattern's names first in its body. */
  | "ifLet"
  /** A statement that keeps a value once under a name of its own, for a pattern to read. */
  | "temp"
  /** A read of that name. */
  | "tempRead"
  /** A statement that binds each name the pattern at `node` declares to what it takes from `reads`. */
  | "bind"
  /** A statement declaring a name a later statement gives its value. */
  | "unset"
  /** A `match`'s value from one arm on, as a chain of `?:`. */
  | "armValue"
  /** Whether the value `reads` matches the pattern at `node`. */
  | "test"
  /** True: what a `_` arm's test is before its guard. */
  | "always"
  /** Whether it matches every part of the pattern at `node`, from part `index` on. */
  | "all"
  /** Whether it matches any alternative of the or-pattern at `node`, from `index` on. */
  | "any"
  /** Whether it is the variant the pattern at `node` is written with. */
  | "variantIs"
  /** The value inside `reads` that the pattern at `node` takes apart. */
  | "part"
  /** The last name of a path, as text. */
  | "variant"
  /** What a struct or a variant called as a constructor gives: one value with each argument in its field. */
  | "construct"
  /** A constructor's argument at a position. */
  | "argument"
  /**
   * A call the source doesn't write, of the function at `node` on what
   * `reads` gives: the `into_response` a library runs on what a handler
   * returns, or the closure `map_err` runs on an error.
   */
  | "applied"
  /** An expression nothing can read. */
  | "unknown";

export interface Derived {
  readonly derived: DerivedKind;
  /** The parsed node the made-up one is written at. */
  readonly node: RustNode;
  readonly index: number;
  readonly sink: Sink;
  /** The node a made-up node reads or writes to: the value a pattern tests, or the name an arm's value goes to. */
  readonly reads: RustValueNode | null;
  readonly id: string;
}

export type RustValueNode = RustNode | Derived;

export function isDerived(node: RustValueNode): node is Derived {
  return "derived" in node;
}

/** The key the engine compares and remembers a node by. */
export function idOf(node: RustValueNode): unknown {
  return isDerived(node) ? node.id : node.id;
}

/** Made-up nodes by the parsed node they are written at, so they go when the tree goes. */
const madeAt = new WeakMap<RustNode, Map<string, Derived>>();

export interface DerivedOptions {
  readonly index?: number;
  readonly sink?: Sink;
  readonly reads?: RustValueNode | null;
}

/** The made-up node of `kind` at `node`, the same object every time it is asked for. */
export function derived(
  kind: DerivedKind,
  node: RustNode,
  options: DerivedOptions = {},
): Derived {
  const index = options.index ?? 0;
  const sink = options.sink ?? "discard";
  const reads = options.reads ?? null;
  const id = `${kind}:${node.id}:${index}:${sink}:${reads === null ? "" : String(idOf(reads))}`;
  let table = madeAt.get(node);
  if (table === undefined) {
    table = new Map();
    madeAt.set(node, table);
  }
  const known = table.get(id);
  if (known !== undefined) {
    return known;
  }
  const fresh: Derived = { derived: kind, node, index, sink, reads, id };
  table.set(id, fresh);
  return fresh;
}

/** The parsed node a lowered node reads the same value as, for a lookup in the facts, or null for a made-up one. */
export function parsedNodeOf(node: RustValueNode): RustNode | null {
  return isDerived(node) ? null : node;
}

/**
 * Throws for a child the grammar always writes, or a value the lowering
 * always gives a made-up node, when it isn't there. Tree-sitter builds a
 * node only once its rule matched, putting a missing token in where the
 * source left one out, so a node has every child its rule requires even
 * in code that doesn't compile. Not finding one means the lowering asked
 * a node for a child its type doesn't have.
 */
export function missing(what: string): never {
  throw new Error(`the Rust value lowering found no ${what}`);
}

/** The child the grammar always writes under `field`, such as a call's `function`. */
export function requiredField(node: RustNode, field: string): RustNode {
  return node.childForFieldName(field) ?? missing(`${field} in a ${node.type}`);
}

/** The value the grammar always writes at `position` among a node's values, counted from the end when negative, such as the operand of `!x`. */
export function requiredValue(node: RustNode, position = 0): RustNode {
  return (
    valuesIn(node).at(position) ??
    missing(`value at ${position} in a ${node.type}`)
  );
}

/** The value a made-up test, part or binding reads, which the lowering always gives it. */
export function readsOf(node: Derived): RustValueNode {
  return node.reads ?? missing(`value a ${node.derived} node reads`);
}
