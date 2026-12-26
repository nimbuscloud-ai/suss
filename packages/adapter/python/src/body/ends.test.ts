import { describe, expect, it } from "vitest";

import { pathsToNodes } from "@suss/extractor";
import { runsToTheEnd } from "@suss/resolution/body";

import { parsePython } from "../parser.js";
import { bodyWithNodes } from "../paths/statementsIn.js";
import { bodiesOf } from "./index.js";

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

/** Each construct with every pair of ways out, on its own and in every other construct. */
function* blocks(): Generator<[string, string]> {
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

describe("the steps of a body and the paths of a summary", () => {
  it("agree on which arms end", async () => {
    let compared = 0;
    const apart = new Set<string>();
    for (const [name, written] of blocks()) {
      // Statements in a loop, where every way out can be written.
      const { rootNode } = await parsePython(
        `after = 1\nfor _ in xs:\n${inside(`${written}\nafter`)}\n`,
      );
      const ends = endsInPaths(rootNode);
      const isElsewhere = ends ? ENDS_IN_PATHS : GOES_ON_IN_PATHS;
      if (ends === null || isElsewhere.test(written)) {
        continue;
      }
      compared++;
      if (endsInSteps(rootNode) !== ends) {
        apart.add(`${name}\n${written}`);
      }
    }
    expect([...apart]).toEqual([]);
    expect(compared).toBeGreaterThan(1000);
  });
});

/** A path that returns or raises ends there, also when a `finally` breaks out of a loop after it. */
const ENDS_IN_PATHS = /(return|raise E\(\))\n *finally:\n *break/;

/**
 * The paths go on after a `finally` that leaves a round, after a `with` whose
 * object may stop errors, and after a loop that nothing leaves.
 */
const GOES_ON_IN_PATHS = /finally|with|while True/;

/** Whether no path gets to the read after the block. Null for a block whose paths can't be read. */
function endsInPaths(rootNode: PyNode): boolean | null {
  const after = rootNode.descendantsOfType("identifier").at(-1) as PyNode;
  const { byTerminal, degraded } = pathsToNodes(bodyWithNodes(rootNode), {
    ends: [after],
  });
  return degraded === null ? (byTerminal.get(after) ?? []).length === 0 : null;
}

/** The same by the steps, which are the ones in the round before the read. */
function endsInSteps(rootNode: PyNode): boolean {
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
