/**
 * Why no read came out of a project, for every command that reads the
 * project by itself. Either nothing in it matches a pack, or its
 * tsconfig includes no file and leaves out the JavaScript the packs
 * would have read.
 */

import { describeJavaScriptLeftOut } from "@suss/behavioral-ir";

import { javascriptOutsideAt } from "./javascriptLeftOut.js";

export interface NothingMatched {
  /** One or two whole sentences. */
  problem: string;
  /** Set when a change to the tsconfig would give suss something to read. */
  fix?: string;
}

/** The whole message on one line: why, what the command can't do for it, and what to do next. */
export function nothingMatchedMessage(
  root: string,
  consequence: string,
  next: string,
): string {
  const { problem, fix } = nothingMatchedIn(root);
  return [problem, consequence, fix, next]
    .filter((sentence) => sentence !== undefined)
    .join(" ");
}

export function nothingMatchedIn(root: string): NothingMatched {
  const { javascriptRead, javascriptLeftOut: leftOut } =
    javascriptOutsideAt(root);
  if (javascriptRead !== null || leftOut === null || leftOut.included > 0) {
    return {
      problem: `suss didn't find anything in ${root} that matches a pack.`,
    };
  }

  const { problem, fix } = describeJavaScriptLeftOut(leftOut);
  return {
    problem: `suss didn't find a file to read in ${root}. ${problem}`,
    fix,
  };
}
