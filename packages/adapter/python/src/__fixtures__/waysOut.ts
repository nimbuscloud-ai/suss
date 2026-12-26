/**
 * Every way out of a block, in every construct that has blocks, and that
 * construct in every other one. Each reader that decides which code a jump
 * hides is compared with the steps of the body on these.
 */

import { runsToTheEnd } from "@suss/resolution/body";

import { bodiesOf } from "../body/index.js";

import type { Steps } from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

type Construct = (one: string, other: string) => string;

/** A statement written further in, as the body of the one around it. */
const inside = (body: string): string => body.replace(/^/gm, "  ");

const CONSTRUCTS: Record<string, Construct> = {
  if: (one) => `if c:\n${one}`,
  "if else": (one, other) => `if c:\n${one}\nelse:\n${other}`,
  elif: (one, other) =>
    `if c:\n${one}\nelif d:\n${other}\nelse:\n${inside("raise E()")}`,
  match: (one, other) =>
    `match c:\n${inside(`case 1:\n${one}\ncase 2:\n${other}`)}`,
  "match with a default": (one, other) =>
    `match c:\n${inside(`case 1:\n${one}\ncase _:\n${other}`)}`,
  "match with a guard": (one, other) =>
    `match c:\n${inside(`case x if x > 1:\n${one}\ncase _ if d:\n${other}`)}`,
  except: (one, other) => `try:\n${one}\nexcept E:\n${other}`,
  "try else": (one, other) =>
    `try:\n${inside("f()")}\nexcept E:\n${one}\nelse:\n${other}`,
  finally: (one, other) => `try:\n${one}\nfinally:\n${other}`,
  with: (one) => `with f():\n${one}`,
  while: (one) => `while c:\n${one}`,
  "while True": (one) => `while True:\n${one}`,
  for: (one) => `for x in xs:\n${one}`,
  "for else": (one, other) => `for x in xs:\n${one}\nelse:\n${other}`,
};

const EXITS = ["f()", "return", "raise E()", "break", "continue"].map(inside);

/** Each block, with what to call it when a comparison fails. */
export function* blocks(): Generator<[string, string]> {
  for (const [name, construct] of Object.entries(CONSTRUCTS)) {
    for (const one of EXITS) {
      for (const other of EXITS) {
        const written = construct(one, other);
        yield [name, written];
        for (const [around, outer] of Object.entries(CONSTRUCTS)) {
          yield [
            `${name} in ${around}`,
            outer(inside(written), inside("return")),
          ];
        }
      }
    }
  }
}

/** A block with a read of `after` behind it, in a loop, where every way out can be written. */
export function withReadAfter(block: string): string {
  return `after = 1\nfor _ in xs:\n${inside(`${block}\nafter`)}\n`;
}

/** Whether the steps of what `withReadAfter` gives never get to the read. */
export function endsInSteps(rootNode: PyNode): boolean {
  const loop = inLastBlock(bodiesOf(rootNode).file.body.steps).at(-1);
  if (loop?.kind !== "loop") {
    throw new Error("the loop isn't the last statement");
  }
  return !runsToTheEnd(inLastBlock(loop.steps).slice(0, -1));
}

/** A `break` leaves a block around the loop, and a `continue` one around its round. */
function inLastBlock(steps: Steps): Steps {
  const last = steps.at(-1);
  return last?.kind === "block" ? inLastBlock(last.steps) : steps;
}
