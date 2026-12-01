/**
 * The `rescue` clauses written around a node: those of a `begin`, those of
 * the method or block body the node is in, and a `rescue` modifier.
 */

import { handlersAround } from "@suss/extractor";

import { children, field } from "./ast.js";

import type { HandlersAround } from "@suss/extractor";
import type { RbNode } from "./parser.js";

const RESCUING_BODIES = new Set(["begin", "body_statement"]);

/** The parts of a rescuing body that its own `rescue` clauses do not cover. */
const AFTER_CATCH = new Set(["rescue", "else", "ensure"]);

/** The rescues that cover a node, innermost first, up to the body `stopsAt` says it runs in. */
export function rescuesAround(
  node: RbNode,
  stopsAt: (node: RbNode) => boolean,
): HandlersAround<RbNode, RbNode>[] {
  return handlersAround(node, {
    parentOf: (one) => one.parent,
    stopsAt,
    clausesOver: rescuesOver,
  });
}

function rescuesOver(parent: RbNode, child: RbNode): RbNode[] {
  if (parent.type === "rescue_modifier") {
    return field(parent, "body")?.id === child.id ? [parent] : [];
  }
  return RESCUING_BODIES.has(parent.type) && !AFTER_CATCH.has(child.type)
    ? children(parent).filter((part) => part.type === "rescue")
    : [];
}
