import { describe, expect, it } from "vitest";

import { children } from "./ast.js";
import { parseRuby } from "./parser.js";
import {
  asksOnlyPresence,
  isShownBy,
  NO_PRESENCE_METHODS,
  type Tested,
  testAround,
  testsBefore,
} from "./presence.js";

import type { RbNode } from "./parser.js";

const PRESENCE = new Map([
  ["present?", true],
  ["blank?", false],
]);

/** Asks about the value `kept`, which is also what `h` has under `"kept"`. */
const kept = (more: Partial<Tested> = {}): Tested => ({
  is: (expression) => expression.text === "kept",
  isKeyOf: (key, container) => key.text === '"kept"' && container.text === "h",
  methods: NO_PRESENCE_METHODS,
  ...more,
});

async function firstOf(source: string): Promise<RbNode> {
  const tree = await parseRuby(source);
  return children(tree.rootNode)[0] as RbNode;
}

/** The last node written as `text`, which is the read a test comes before. */
function lastWritten(root: RbNode, text: string): RbNode {
  const found = root
    .descendantsOfType(["identifier", "element_reference"])
    .filter((node): node is RbNode => node?.text === text);
  return found.at(-1) as RbNode;
}

describe("isShownBy", () => {
  it.each([
    ["kept", true, true],
    ["kept", false, false],
    ["!kept", false, true],
    ["not kept", false, true],
    ["kept.nil?", false, true],
    ["kept.nil?", true, false],
    ["kept != nil", true, true],
    ["nil == kept", false, true],
    ["kept && other", true, true],
    ["kept && other", false, false],
    ["kept || other", true, false],
    ["!kept || other", false, true],
    ["kept.is_a?(Hash)", true, true],
    ["kept.is_a?(Object)", true, false],
    ["Hash === kept", true, true],
    ['kept == "a"', true, true],
    ['kept != "a"', true, false],
    ["kept == other", true, false],
    ['h.key?("kept")', true, true],
    ['h.include?("kept")', true, true],
    ['h.key?("kept")', false, false],
    ['h.key?("other")', true, false],
    ["(kept)", true, true],
    ["other", true, false],
  ])(
    "reads %j coming out %j as kept being present: %j",
    async (source, outcome, present) => {
      expect(isShownBy(await firstOf(source), outcome, kept())).toBe(present);
    },
  );

  it("reads the presence methods a pack declares, and only those", async () => {
    const declared = kept({ methods: PRESENCE });
    const present = await firstOf("kept.present?");
    const blank = await firstOf("kept.blank?");
    expect(isShownBy(present, true, declared)).toBe(true);
    expect(isShownBy(blank, false, declared)).toBe(true);
    expect(isShownBy(blank, true, declared)).toBe(false);
    expect(isShownBy(present, true, kept())).toBe(false);
  });

  it("knows that a hash can have a key with nil under it", async () => {
    const test = await firstOf('h.key?("kept")');
    expect(isShownBy(test, true, kept({ what: "null" }))).toBe(false);
    expect(isShownBy(test, true, kept({ what: "missing" }))).toBe(true);
  });

  it("leaves out tests that ask what the value is, when told to", async () => {
    const type = await firstOf("kept.is_a?(Hash)");
    const value = await firstOf('kept == "a"');
    expect(isShownBy(type, true, kept({ leavesOut: "typeTests" }))).toBe(false);
    expect(isShownBy(type, true, kept({ leavesOut: "valueTests" }))).toBe(true);
    expect(isShownBy(value, true, kept({ leavesOut: "valueTests" }))).toBe(
      false,
    );
  });
});

describe("asksOnlyPresence", () => {
  it.each([
    ["kept", true],
    ["!kept.nil?", true],
    ["kept && kept.is_a?(Hash)", true],
    ["kept && other", false],
    ['kept == "a"', false],
    ["other", false],
  ])("%s: %j", async (source, expected) => {
    expect(asksOnlyPresence(await firstOf(source), kept())).toBe(expected);
  });
});

describe("testsBefore", () => {
  it.each([
    ["if a\n use(kept)\nend", ["a: true"]],
    ["if a\n b\nelse\n use(kept)\nend", ["a: false"]],
    ["if a\n b\nelsif c\n use(kept)\nend", ["c: true", "a: false"]],
    ["unless a\n use(kept)\nend", ["a: false"]],
    ["use(kept) if a", ["a: true"]],
    ["use(kept) unless a", ["a: false"]],
    ["a ? kept : b", ["a: true"]],
    ["a ? b : kept", ["a: false"]],
    ["a && kept", ["a: true"]],
    ["a || kept", ["a: false"]],
    ["while a\n use(kept)\nend", ["a: true"]],
    ["return if a\nuse(kept)", ["a: false"]],
    ["raise unless a\nuse(kept)", ["a: true"]],
    [
      "if a\n return\nelsif b\n return\nend\nuse(kept)",
      ["a: false", "b: false"],
    ],
    ["if a\n b\nend\nuse(kept)", []],
    ["use(kept)\nreturn if a", []],
  ])("lists what came out one way in %j", async (body, expected) => {
    const method = await firstOf(`def run\n${body}\nend`);
    expect(
      testsBefore(lastWritten(method, "kept")).map(
        ({ test, outcome }) => `${test.text}: ${outcome}`,
      ),
    ).toEqual(expected);
  });

  it("knows which arm of a case runs", async () => {
    const method = await firstOf(
      "def run\ncase kept\nwhen nil\n a\nwhen Hash\n use(kept)\nelse\n b\nend\nend",
    );
    const shown = testsBefore(lastWritten(method, "kept")).some(
      ({ test, outcome }) => isShownBy(test, outcome, kept()),
    );
    expect(shown).toBe(true);
  });
});

describe("testAround", () => {
  const askedIn = async (source: string, namesCount = false) => {
    const method = await firstOf(`def run\n${source}\nend`);
    const read = lastWritten(method, "h[:a]");
    return testAround(read, { methods: NO_PRESENCE_METHODS, namesCount });
  };

  it("climbs to what takes the answer of a test", async () => {
    const asked = await askedIn("use if !h[:a].nil?");
    expect(asked).toMatchObject({ compared: true, negated: true });
    expect(asked?.parent.type).toBe("if_modifier");
    expect(asked?.child.text).toBe("!h[:a].nil?");
  });

  it("finds no question where the value is used", async () => {
    expect(await askedIn("use if h[:a] > 1")).toBeNull();
    expect(await askedIn('use if h[:a] == "a"')).toBeNull();
  });

  it("goes through a local set in the condition only when each use of it is read too", async () => {
    const source = "if (a = h[:a])\n use(a)\nend";
    expect((await askedIn(source))?.parent.type).toBe("assignment");
    expect((await askedIn(source, true))?.parent.type).toBe("if");
  });
});
