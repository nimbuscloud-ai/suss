/**
 * The element a `for` loop or an iterator's callback is given, so a read
 * of the name it is bound to leads to the collection it walks through.
 *
 * `for user in &users` and `users.iter().map(|user| ..)` both give user
 * an element of users. A tuple or a struct pattern also takes each
 * element apart, and `enumerate()` puts a position beside the element. A
 * callback counts only when the iterator it is called on starts at
 * `iter()`, `into_iter()` or `iter_mut()`, since `Option` and `Result`
 * have a `map` and a `filter` of their own.
 */

import { identifierName } from "../modules.js";
import { bindingIn } from "./items.js";
import { nodeKey, valueKeyOf } from "./keys.js";
import { valuesIn } from "./values.js";

import type { RustNode } from "../parser.js";
import type { RustFactContext } from "./names.js";

/** The calls that make an iterator over each element of their receiver. */
const WALKS_ELEMENTS: ReadonlySet<string> = new Set([
  "iter",
  "into_iter",
  "iter_mut",
]);

/** The iterator methods that pass on some of the elements they are given, unchanged. */
const KEEPS_ELEMENTS: ReadonlySet<string> = new Set([
  "cloned",
  "copied",
  "filter",
  "fuse",
  "inspect",
  "peekable",
  "rev",
  "skip",
  "skip_while",
  "step_by",
  "take",
  "take_while",
]);

/** The iterator methods that call the function they are given once with each element. */
const CALLS_WITH_EACH: ReadonlySet<string> = new Set([
  "all",
  "any",
  "filter",
  "filter_map",
  "find",
  "find_map",
  "flat_map",
  "for_each",
  "inspect",
  "map",
  "map_while",
  "max_by_key",
  "min_by_key",
  "partition",
  "position",
  "skip_while",
  "take_while",
  "try_for_each",
]);

interface MethodCall {
  readonly receiver: RustNode;
  readonly method: string;
  readonly args: readonly RustNode[];
}

function methodCall(node: RustNode): MethodCall | null {
  const callee = node.childForFieldName("function");
  const receiver = callee?.childForFieldName("value") ?? null;
  const field = callee?.childForFieldName("field") ?? null;
  if (
    node.type !== "call_expression" ||
    callee?.type !== "field_expression" ||
    receiver === null ||
    field === null
  ) {
    return null;
  }
  return {
    receiver,
    method: identifierName(field.text),
    args: valuesIn(node.childForFieldName("arguments")),
  };
}

/** What a loop or a callback walks through, and whether each element comes with its position. */
interface Walk {
  readonly over: RustNode;
  readonly positions: boolean;
}

/**
 * The collection an iterator walks, when it starts at `iter()` or one of
 * its kind. `enumerate()` may come right after that, and anything after
 * it has to pass the elements on unchanged.
 */
function walkOf(iterator: RustNode): Walk | null {
  let call = methodCall(iterator);
  while (call !== null && KEEPS_ELEMENTS.has(call.method)) {
    call = methodCall(call.receiver);
  }
  const positions = call?.method === "enumerate" && call.args.length === 0;
  const base = positions && call !== null ? methodCall(call.receiver) : call;
  return base !== null &&
    WALKS_ELEMENTS.has(base.method) &&
    base.args.length === 0
    ? { over: base.receiver, positions }
    : null;
}

/** A `for` loop walks whatever its value gives back, so it needs no `iter()` in front. */
function loopWalkOf(value: RustNode): Walk {
  const walk = walkOf(value);
  if (walk !== null) {
    return walk;
  }
  const call = methodCall(value);
  return call?.method === "enumerate" && call.args.length === 0
    ? { over: call.receiver, positions: true }
    : { over: value, positions: false };
}

/** The pattern under `&x`, `mut x` and `ref x`, which bind the same name. */
function bare(pattern: RustNode): RustNode {
  let at = pattern;
  while (BARE_WRAPPERS.has(at.type)) {
    const inner = at.namedChildren.at(-1);
    if (inner === undefined) {
      return at;
    }
    at = inner;
  }
  return at;
}

const BARE_WRAPPERS: ReadonlySet<string> = new Set([
  "reference_pattern",
  "mut_pattern",
  "ref_pattern",
]);

/** One name a pattern takes out of each element, with the position or the field it takes. */
interface Part {
  readonly node: RustNode;
  readonly key: string;
}

function byPosition(parts: readonly RustNode[]): Part[] {
  const until = parts.findIndex(
    (part) => part.type === "remaining_field_pattern",
  );
  return parts
    .slice(0, until === -1 ? parts.length : until)
    .map((node, index) => ({ node, key: String(index) }));
}

/** The parts each kind of pattern takes a value apart into. A part written as a nested pattern binds no one name, so it gets no row. */
const PARTS_OF: Readonly<Record<string, (pattern: RustNode) => Part[]>> = {
  tuple_pattern: (pattern) => byPosition(pattern.namedChildren),
  tuple_struct_pattern: (pattern) =>
    byPosition(
      pattern.namedChildren.filter((part) => part.fieldName !== "type"),
    ),
  struct_pattern: (pattern) =>
    pattern.namedChildren.flatMap((field) => {
      const name = field.childForFieldName("name");
      return field.type === "field_pattern" && name !== null
        ? [
            {
              node: field.childForFieldName("pattern") ?? name,
              key: identifierName(name.text),
            },
          ]
        : [];
    }),
};

function partsOf(pattern: RustNode): Part[] {
  return Object.hasOwn(PARTS_OF, pattern.type)
    ? (PARTS_OF[pattern.type]?.(pattern) ?? [])
    : [];
}

/** The key of the name a pattern binds, or of the pattern when it takes the value apart. */
function takerKey(ctx: RustFactContext, pattern: RustNode): string | null {
  const binding = bindingIn(ctx, pattern);
  if (binding !== null) {
    return nodeKey(ctx.file.path, binding);
  }
  return Object.hasOwn(PARTS_OF, pattern.type)
    ? nodeKey(ctx.file.path, pattern)
    : null;
}

/** The element a walk gives a pattern, and its position: `(at, user)` after `enumerate()`. */
function takenFrom(
  pattern: RustNode,
  walk: Walk,
): { element: RustNode; position: RustNode | null } | null {
  if (!walk.positions) {
    return { element: bare(pattern), position: null };
  }
  const pair = bare(pattern);
  const [position, element, ...more] =
    pair.type === "tuple_pattern" ? pair.namedChildren : [];
  return position !== undefined && element !== undefined && more.length === 0
    ? { element: bare(element), position: bare(position) }
    : null;
}

/** States what a pattern given each element of a walk takes, and the position beside it. */
function emitElements(
  ctx: RustFactContext,
  pattern: RustNode,
  walk: Walk,
): void {
  const taken = takenFrom(pattern, walk);
  const elementKey = taken === null ? null : takerKey(ctx, taken.element);
  if (taken === null || elementKey === null) {
    return;
  }
  const over = valueKeyOf(ctx.file.path, walk.over);
  ctx.db.add("elementOf", [elementKey, over]);
  for (const part of partsOf(taken.element)) {
    const binding = bindingIn(ctx, bare(part.node));
    if (binding !== null) {
      ctx.db.add("elementPartOf", [
        nodeKey(ctx.file.path, binding),
        over,
        part.key,
      ]);
    }
  }
  const position =
    taken.position === null ? null : bindingIn(ctx, taken.position);
  if (position !== null) {
    ctx.db.add("positionOf", [nodeKey(ctx.file.path, position), elementKey]);
  }
}

/** `for user in users` gives user each element of users. */
export function emitLoopElements(ctx: RustFactContext, loop: RustNode): void {
  const pattern = loop.childForFieldName("pattern");
  const value = loop.childForFieldName("value");
  if (pattern !== null && value !== null) {
    emitElements(ctx, pattern, loopWalkOf(value));
  }
}

/** `users.iter().map(|user| ..)` calls the closure with each element of users. */
export function emitCallbackElements(
  ctx: RustFactContext,
  closure: RustNode,
): void {
  const args = closure.parent;
  const call = args?.parent ?? null;
  const method = call === null ? null : methodCall(call);
  const first = valuesIn(args)[0];
  if (
    method === null ||
    !CALLS_WITH_EACH.has(method.method) ||
    first?.startIndex !== closure.startIndex
  ) {
    return;
  }
  const walk = walkOf(method.receiver);
  const [parameter] = valuesIn(closure.childForFieldName("parameters"));
  const pattern =
    parameter?.type === "parameter"
      ? parameter.childForFieldName("pattern")
      : (parameter ?? null);
  if (walk !== null && pattern !== null) {
    emitElements(ctx, pattern, walk);
  }
}
