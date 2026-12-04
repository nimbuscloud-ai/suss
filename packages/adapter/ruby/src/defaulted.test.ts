import { describe, expect, it } from "vitest";

import { children } from "./ast.js";
import { isPresentAfter } from "./defaulted.js";
import { parseRuby } from "./parser.js";

import type { RbNode } from "./parser.js";

const PRESENCE = new Map([
  ["present?", true],
  ["blank?", false],
]);

/** Whether `kept` is present once the test written in this source comes out `outcome`. */
async function presentAfter(
  source: string,
  outcome: boolean,
  presence?: ReadonlyMap<string, boolean>,
): Promise<boolean> {
  const tree = await parseRuby(source);
  const test = children(tree.rootNode)[0] as RbNode;
  return isPresentAfter(
    test,
    outcome,
    (expression) => expression.text === "kept",
    presence,
  );
}

describe("isPresentAfter", () => {
  it.each([
    ["kept", true, true],
    ["kept", false, false],
    ["!kept", false, true],
    ["kept.nil?", false, true],
    ["kept.nil?", true, false],
    ["kept != nil", true, true],
    ["kept && other", true, true],
    ["other", true, false],
  ])(
    "reads %j coming out %j as kept being present: %j",
    async (source, outcome, present) => {
      expect(await presentAfter(source, outcome)).toBe(present);
    },
  );

  it("reads the presence methods a pack declares, and only those", async () => {
    expect(await presentAfter("kept.present?", true, PRESENCE)).toBe(true);
    expect(await presentAfter("kept.blank?", false, PRESENCE)).toBe(true);
    expect(await presentAfter("kept.blank?", true, PRESENCE)).toBe(false);
    expect(await presentAfter("kept.present?", true)).toBe(false);
  });
});
