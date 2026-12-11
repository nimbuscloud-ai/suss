import { Node, type TryStatement } from "ts-morph";

import { endLineOf } from "../lines.js";

import type { CaughtThrow, LineRange } from "@suss/extractor";

/** The lines each throw a `catch` caught on a path jumped over. */
export function linesSkipped(
  caughtThrows: readonly CaughtThrow<Node>[] | undefined,
): LineRange[] {
  return (caughtThrows ?? []).flatMap((caught) =>
    caught.skipped === undefined ? [] : [caught.skipped],
  );
}

/**
 * The lines a throw jumps over on its way to the `catch` of `site`: from
 * the throw to the end of the `try` block. A throw inside a loop in that
 * block skips only what comes after the loop, since an earlier pass may
 * have run the rest of it.
 */
export function linesJumpedOver(
  thrown: Node,
  site: TryStatement,
): LineRange | undefined {
  const block = site.getTryBlock();
  const start = endLineOf(outermostLoopBelow(thrown, block) ?? thrown) + 1;
  const end = endLineOf(block);
  return start <= end ? { start, end } : undefined;
}

function outermostLoopBelow(node: Node, block: Node): Node | undefined {
  let found: Node | undefined;
  let current = node.getParent();
  while (current !== undefined && current !== block) {
    if (Node.isIterationStatement(current)) {
      found = current;
    }
    current = current.getParent();
  }
  return found;
}
