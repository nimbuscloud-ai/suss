import { describe, expect, it } from "vitest";

import { pathsToNodes } from "@suss/extractor";

import { blocks, endsInSteps, withReadAfter } from "../__fixtures__/waysOut.js";
import { parsePython } from "../parser.js";
import { bodyWithNodes } from "../paths/statementsIn.js";

import type { PyNode } from "../parser.js";

describe("the steps of a body and the paths of a summary", () => {
  it("agree on which arms end", async () => {
    let compared = 0;
    const apart = new Set<string>();
    for (const [name, written] of blocks()) {
      const { rootNode } = await parsePython(withReadAfter(written));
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
