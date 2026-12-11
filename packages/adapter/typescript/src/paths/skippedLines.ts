import { Node, type TryStatement } from "ts-morph";

import { linesJumpedOver } from "@suss/extractor";

import { endLineOf } from "../lines.js";

import type { CaughtIn, JumpSyntax } from "@suss/extractor";

const TS_JUMPS: JumpSyntax<Node> = {
  parentOf: (node) => node.getParent(),
  isLoop: (node) => Node.isIterationStatement(node),
  lastLine: endLineOf,
};

/** The lines of the `try` block the throw jumps over to reach the `catch` of `site`. */
export function jumpedOverIn(
  thrown: Node,
  site: TryStatement,
): Pick<CaughtIn, "skipped"> {
  const block = site.getTryBlock();
  const skipped = linesJumpedOver(
    thrown,
    (node) => node === block,
    endLineOf(block),
    TS_JUMPS,
  );
  return skipped === undefined ? {} : { skipped };
}
