/**
 * The `rescue` clauses written around a node: those of a `begin`, those of
 * the method or block body the node is in, and a `rescue` modifier.
 */

import { handlersAround } from "@suss/extractor";

import { BLOCK_TYPES, children, field } from "./ast.js";

import type { HandlersAround } from "@suss/extractor";
import type { RbNode } from "./parser.js";

const RESCUING_BODIES = new Set(["begin", "body_statement"]);

/** The parts of a rescuing body that its own `rescue` clauses do not cover. */
const AFTER_CATCH = new Set(["rescue", "else", "ensure"]);

/** ActiveSupport's `suppress(KeyError) { ... }`, which rescues what its block raises. */
const SUPPRESSING_METHOD = "suppress";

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
 * and a call that suppresses what its block raises.
 */
export function handlersOver(
  node: RbNode,
  stopsAt: (node: RbNode) => boolean,
): Around[] {
  return handlersAround(node, {
    parentOf,
    stopsAt,
    clausesOver: (parent, child) => [
      ...rescuesOver(parent, child),
      ...(suppresses(parent, child) ? [parent] : []),
      ...ensuresOver(parent, child),
    ],
  });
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

function suppresses(parent: RbNode, child: RbNode): boolean {
  return (
    parent.type === "call" &&
    BLOCK_TYPES.has(child.type) &&
    field(parent, "receiver") === null &&
    field(parent, "method")?.text === SUPPRESSING_METHOD
  );
}

function partsOf(node: RbNode): RbNode[] {
  return RESCUING_BODIES.has(node.type) ? children(node) : [];
}
