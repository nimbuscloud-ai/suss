/**
 * The `rescue` clauses written around a node: those of a `begin`, those of
 * the method or block body the node is in, and a `rescue` modifier.
 */

import { handlersAround, linesJumpedOver } from "@suss/extractor";

import { BLOCK_TYPES, children, field, rangeOf } from "./ast.js";

import type { CaughtIn, HandlersAround, JumpSyntax } from "@suss/extractor";
import type { RbNode } from "./parser.js";

/** The bodies that may have a `rescue` and an `ensure` of their own. */
export const RESCUING_BODIES = new Set(["begin", "body_statement"]);

/** The parts of a rescuing body that its own `rescue` clauses do not cover. */
export const AFTER_CATCH: ReadonlySet<string> = new Set([
  "rescue",
  "else",
  "ensure",
]);

/** A block counts as a loop, as the lowering walks the block of any call as one. */
const LOOPS = new Set([
  "while",
  "until",
  "for",
  "while_modifier",
  "until_modifier",
  ...BLOCK_TYPES,
]);

const RUBY_JUMPS: JumpSyntax<RbNode> = {
  parentOf,
  isLoop: (node) => LOOPS.has(node.type),
  lastLine: (node) => rangeOf(node).end,
};

type Around = HandlersAround<RbNode, RbNode>;

/** The rescues that cover a node, innermost first, up to the body `stopsAt` says it runs in. */
export function rescuesAround(
  node: RbNode,
  stopsAt: (node: RbNode) => boolean,
): Around[] {
  return handlersAround(node, { parentOf, stopsAt, clausesOver: rescuesOver });
}

/**
 * The same, with everything else a raise passes on its way out: the
 * `ensure` of each body, which covers its `rescue` and `else` as well,
 * and a call that `suppresses` says rescues what its block raises.
 */
export function handlersOver(
  node: RbNode,
  stopsAt: (node: RbNode) => boolean,
  suppresses: (call: RbNode) => boolean,
): Around[] {
  return handlersAround(node, {
    parentOf,
    stopsAt,
    clausesOver: (parent, child) => [
      ...rescuesOver(parent, child),
      ...(runsBlock(parent, child) && suppresses(parent) ? [parent] : []),
      ...ensuresOver(parent, child),
    ],
  });
}

/** Whether the call a block is written with runs it at most once, so the block is no loop. */
export type RunsOnce = (block: RbNode) => boolean;

/**
 * The lines the raise jumps over to reach the handlers of `at`: the
 * rescues of a body `rescuesAround` found, or a call that rescues what
 * its block raises.
 */
export function jumpedOverIn(
  raise: RbNode,
  at: RbNode,
  runsOnce: RunsOnce = () => false,
): Pick<CaughtIn, "skipped"> {
  const skipped = linesJumpedOver(
    raise,
    (node) => node.id === at.id,
    lastRescuedLine(at),
    {
      ...RUBY_JUMPS,
      isLoop: (node) =>
        RUBY_JUMPS.isLoop(node) &&
        !(BLOCK_TYPES.has(node.type) && runsOnce(node)),
    },
  );
  return skipped === undefined ? {} : { skipped };
}

/** The last line of the part of a body that its own rescues cover, or of the block a call rescues. */
function lastRescuedLine(at: RbNode): number {
  if (at.type === "rescue_modifier") {
    return rangeOf(field(at, "body") ?? at).end;
  }
  if (at.type === "call") {
    const block = field(at, "block");
    return block === null ? 0 : rangeOf(field(block, "body") ?? block).end;
  }
  return partsOf(at)
    .filter((part) => !AFTER_CATCH.has(part.type))
    .reduce((last, part) => Math.max(last, rangeOf(part).end), 0);
}

function parentOf(node: RbNode): RbNode | null {
  return node.parent;
}

function rescuesOver(parent: RbNode, child: RbNode): RbNode[] {
  if (parent.type === "rescue_modifier") {
    return field(parent, "body")?.id === child.id ? [parent] : [];
  }
  return AFTER_CATCH.has(child.type)
    ? []
    : partsOf(parent).filter((part) => part.type === "rescue");
}

function ensuresOver(parent: RbNode, child: RbNode): RbNode[] {
  return child.type === "ensure"
    ? []
    : partsOf(parent).filter((part) => part.type === "ensure");
}

/** Whether `child` is the block written with the call `parent`. */
function runsBlock(parent: RbNode, child: RbNode): boolean {
  return parent.type === "call" && BLOCK_TYPES.has(child.type);
}

function partsOf(node: RbNode): RbNode[] {
  return RESCUING_BODIES.has(node.type) ? children(node) : [];
}
