/**
 * The pieces of Rust syntax the lowering, the exit reader and the spawn
 * reader share: the nodes a function body can be, a walk of one
 * function's own body that leaves nested functions and macro tokens to
 * themselves, a block's statements, and where each `break` and
 * `continue` goes. A block's tail and the panicking macros come from
 * the expression facts.
 */

import { COMMENTS } from "../attributes.js";
import { ENDING_MACROS, macroName } from "../facts/values.js";

import type { RustNode } from "../parser.js";

/** The nodes a function body can be: a `fn`, and a closure or an `async` block, which are functions of their own. */
export const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  "function_item",
  "closure_expression",
  "async_block",
]);

/** What a walk of one function's own body does not go into: nested functions, and a macro's tokens, which are not parsed as code. */
const OTHER_BODIES: ReadonlySet<string> = new Set([
  ...FUNCTION_TYPES,
  "token_tree",
]);

/** A block's children that declare something and run nothing when the block runs. */
const NOT_RUN: ReadonlySet<string> = new Set([
  "empty_statement",
  "use_declaration",
  "extern_crate_declaration",
  "macro_definition",
  "attribute_item",
  "inner_attribute_item",
  "label",
  "line_comment",
  "block_comment",
]);

/** Whether a child of a block runs when the block does. Items declared in a block are left out. */
function runs(child: RustNode): boolean {
  return !NOT_RUN.has(child.type) && !child.type.endsWith("_item");
}

/** The children of a block that run: its statements and its tail, in order. */
export function runIn(block: RustNode): RustNode[] {
  return block.namedChildren.filter(runs);
}

/** Whether a node is one of the children of a block that run. */
export function runsInBlock(node: RustNode): boolean {
  return node.parent?.type === "block" && runs(node);
}

/** The first named child that isn't a comment or a label: the value of an expression statement, a `return`, a `break` or a `?`. */
export function innerValue(node: RustNode): RustNode | null {
  return (
    node.namedChildren.find(
      (child) => !COMMENTS.has(child.type) && child.type !== "label",
    ) ?? null
  );
}

/** The body of a function: the block of a `fn` or an `async` block, and a closure's block or expression. */
export function bodyOf(fn: RustNode): RustNode | null {
  if (fn.type === "async_block") {
    return fn.namedChildren.find((child) => child.type === "block") ?? null;
  }
  return fn.childForFieldName("body");
}

/**
 * Calls `visit` on every node below `root` that belongs to the same
 * function as `root`. A closure or an `async` block belongs to itself,
 * so the walk visits it and stops there, and so it does at a macro's
 * tokens.
 */
export function walkOwnBody(
  root: RustNode,
  visit: (node: RustNode) => void,
): void {
  const stack = [...root.children].reverse();
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    visit(node);
    if (!OTHER_BODIES.has(node.type)) {
      for (let at = node.childCount - 1; at >= 0; at -= 1) {
        const child = node.child(at);
        if (child !== null) {
          stack.push(child);
        }
      }
    }
  }
}

/** Every node of these types in `root`'s own function, in source order. */
export function ownNodesOfType(
  root: RustNode,
  types: ReadonlySet<string>,
): RustNode[] {
  const found: RustNode[] = [];
  walkOwnBody(root, (node) => {
    if (types.has(node.type)) {
      found.push(node);
    }
  });
  return found;
}

/** Whether a node is a call of a macro that never returns. */
export function isEndingMacro(node: RustNode): boolean {
  return node.type === "macro_invocation" && ENDING_MACROS.has(macroName(node));
}

const LOOP_TYPES: ReadonlySet<string> = new Set([
  "loop_expression",
  "while_expression",
  "for_expression",
]);

/** The label written on a loop, a block or a jump, `outer` for `'outer`, or null. */
export function labelOf(node: RustNode): string | null {
  const label = node.namedChildren.find((child) => child.type === "label");
  return label?.namedChildren[0]?.text ?? null;
}

/** The nearest node around `node` that `matches`, stopping at the function `node` is written in. */
function enclosingInFunction(
  node: RustNode,
  matches: (candidate: RustNode) => boolean,
): RustNode | null {
  for (
    let at = node.parent;
    at !== null && !FUNCTION_TYPES.has(at.type);
    at = at.parent
  ) {
    if (matches(at)) {
      return at;
    }
  }
  return null;
}

/**
 * The loop or the labeled block a `break` or `continue` leaves: the one
 * its label is written on, or else the innermost loop. Null when its
 * function has none around it, which rustc rejects.
 */
export function jumpTargetOf(jump: RustNode): RustNode | null {
  const label = labelOf(jump);
  if (label === null) {
    return enclosingInFunction(jump, (candidate) =>
      LOOP_TYPES.has(candidate.type),
    );
  }
  return enclosingInFunction(
    jump,
    (candidate) =>
      (LOOP_TYPES.has(candidate.type) || candidate.type === "block") &&
      labelOf(candidate) === label,
  );
}

/** Whether a node is a loop: `loop`, `while` or `for`. */
export function isLoop(node: RustNode): boolean {
  return LOOP_TYPES.has(node.type);
}

/** Whether a `match` is between a jump and the loop it leaves. */
export function leavesThroughMatch(jump: RustNode, target: RustNode): boolean {
  for (
    let at = jump.parent;
    at !== null && at.id !== target.id;
    at = at.parent
  ) {
    if (at.type === "match_expression") {
      return true;
    }
  }
  return false;
}

const BREAKS: ReadonlySet<string> = new Set(["break_expression"]);

/** Whether a `break` in `target`'s own function leaves `target`. */
export function containsBreakTo(target: RustNode): boolean {
  return ownNodesOfType(target, BREAKS).some(
    (jump) => jumpTargetOf(jump)?.id === target.id,
  );
}

/** The keywords in a macro's arguments that leave the function or a loop. */
const JUMP_TOKENS: ReadonlySet<string> = new Set([
  "return",
  "break",
  "continue",
]);

function tokensJump(tokens: RustNode): boolean {
  return tokens.children.some((token, at) => {
    if (token.type === "token_tree") {
      return tokensJump(token);
    }

    if (!token.isNamed && JUMP_TOKENS.has(token.type)) {
      return true;
    }
    // `x?` returns from the function, while `?x` is how a logging macro prints a value.
    return token.type === "?" && tokens.children[at - 1]?.isNamed === true;
  });
}

const MACROS: ReadonlySet<string> = new Set(["macro_invocation"]);

/**
 * The macro calls in `fn`'s own body whose arguments have a `?`, a
 * `return`, a `break` or a `continue` in them. A macro's arguments are
 * tokens rather than code, so the lowering cannot see where these go.
 */
export function macrosHidingFlow(fn: RustNode): RustNode[] {
  return ownNodesOfType(fn, MACROS).filter((invocation) =>
    invocation.namedChildren.some(
      (child) => child.type === "token_tree" && tokensJump(child),
    ),
  );
}

/** The one-based line a node starts on. */
export function firstLineOf(node: RustNode): number {
  return node.startPosition.row + 1;
}

/** The one-based line a node ends on. */
export function lastLineOf(node: RustNode): number {
  return node.endPosition.row + 1;
}
