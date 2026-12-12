/**
 * The lines of a try body that a throw skips on its way to one of the
 * try's handlers. A call written on those lines didn't run on the path
 * through the handler. Each lowering records the lines on the `CaughtIn`
 * it gives a throw, and the branches built from a path read them back
 * from the path's caught throws.
 */

import type { RawBranch } from "../index.js";
import type { CaughtThrow } from "./enumeratePaths.js";
import type { LineRange } from "./structuredStatement.js";

/** What an adapter says about its own tree for `linesJumpedOver`. */
export interface JumpSyntax<N> {
  parentOf: (node: N) => N | null | undefined;
  /** Whether the node is a loop, whose body may have run before the pass that threw. */
  isLoop: (node: N) => boolean;
  /** The one-based line a node ends on. */
  lastLine: (node: N) => number;
}

/**
 * The lines from the one after `thrown` to `bodyEnd`, the try body's last
 * line. The walk up from the throw stops at the node `stopsAt` accepts. A
 * throw inside a loop in the body skips only what comes after the loop,
 * since an earlier pass may have run the rest of it.
 */
export function linesJumpedOver<N>(
  thrown: N,
  stopsAt: (node: N) => boolean,
  bodyEnd: number,
  syntax: JumpSyntax<N>,
): LineRange | undefined {
  let last = thrown;
  let current = syntax.parentOf(thrown);
  while (current !== null && current !== undefined && !stopsAt(current)) {
    if (syntax.isLoop(current)) {
      last = current;
    }
    current = syntax.parentOf(current);
  }
  const start = syntax.lastLine(last) + 1;
  return start <= bodyEnd ? { start, end: bodyEnd } : undefined;
}

/** The lines a branch built from a path skipped: those each throw a handler caught on the path jumped over. */
export function skippedBy<Terminal>(
  caughtThrows: readonly CaughtThrow<Terminal>[] | undefined,
): Pick<RawBranch, "skipped"> {
  const skipped = (caughtThrows ?? []).flatMap((caught) =>
    caught.skipped === undefined ? [] : [caught.skipped],
  );
  return skipped.length === 0 ? {} : { skipped };
}
