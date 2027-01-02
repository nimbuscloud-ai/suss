import { describe, expect, it } from "vitest";

import { children } from "./ast.js";
import { parsePython } from "./parser.js";
import {
  asksOnlyPresence,
  isShownBy,
  type Tested,
  testAround,
  testsBefore,
} from "./presence.js";

import type { PyNode } from "./parser.js";

/** Asks about the value `kept`, which is also what `d` has under `"kept"`. */
const kept = (more: Partial<Tested> = {}): Tested => ({
  is: (expression) => expression.text === "kept",
  isKeyOf: (key, container) => key.text === '"kept"' && container.text === "d",
  ...more,
});

async function rootOf(source: string): Promise<PyNode> {
  return (await parsePython(source)).rootNode;
}

async function expressionOf(source: string): Promise<PyNode> {
  const [statement] = children(await rootOf(source));
  return children(statement)[0] as PyNode;
}

/** The last node written as `text`, which is the read a test comes before. */
function lastWritten(root: PyNode, text: string): PyNode {
  const found = root
    .descendantsOfType(["identifier", "subscript"])
    .filter((node): node is PyNode => node?.text === text);
  return found.at(-1) as PyNode;
}

const inFunction = (body: string) =>
  `def run():\n${body
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n")}\n`;

describe("isShownBy", () => {
  it.each([
    ["kept", true, true],
    ["kept", false, false],
    ["not kept", false, true],
    ["kept is not None", true, true],
    ["kept is None", false, true],
    ["None != kept", true, true],
    ["kept is None", true, false],
    ["kept and other", true, true],
    ["kept and other", false, false],
    ["kept or other", true, false],
    ["not kept or other", false, true],
    ["isinstance(kept, dict)", true, true],
    ["isinstance(kept, dict)", false, false],
    ["bool(kept)", true, true],
    ['kept == "a"', true, true],
    ['kept != "a"', true, false],
    ["kept == other", true, false],
    ['"kept" in d', true, true],
    ['"kept" not in d', false, true],
    ['"kept" in d', false, false],
    ['"other" in d', true, false],
    ["(kept)", true, true],
    ["other", true, false],
  ])(
    "reads %j coming out %j as kept being present: %j",
    async (source, outcome, present) => {
      expect(isShownBy(await expressionOf(source), outcome, kept())).toBe(
        present,
      );
    },
  );

  it("knows that a dict can have a key with None under it", async () => {
    const test = await expressionOf('"kept" in d');
    expect(isShownBy(test, true, kept({ what: "null" }))).toBe(false);
    expect(isShownBy(test, true, kept({ what: "missing" }))).toBe(true);
  });

  it("leaves out tests that ask what the value is, when told to", async () => {
    const type = await expressionOf("isinstance(kept, dict)");
    const value = await expressionOf('kept == "a"');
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
    ["kept is not None", true],
    ["kept and isinstance(kept, dict)", true],
    ["kept and other", false],
    ['kept == "a"', false],
    ["other", false],
  ])("%s: %j", async (source, expected) => {
    expect(asksOnlyPresence(await expressionOf(source), kept())).toBe(expected);
  });
});

describe("testsBefore", () => {
  it.each([
    ["if a:\n  use(kept)", ["a: true"]],
    ["if a:\n  b()\nelse:\n  use(kept)", ["a: false"]],
    ["if a:\n  b()\nelif c:\n  use(kept)", ["c: true", "a: false"]],
    ["use(kept if a else b)", ["a: true"]],
    ["use(b if a else kept)", ["a: false"]],
    ["use(a and kept)", ["a: true"]],
    ["use(a or kept)", ["a: false"]],
    ["while a:\n  use(kept)", ["a: true"]],
    ["if a:\n  return\nuse(kept)", ["a: false"]],
    ["if a:\n  b()\nelse:\n  raise E\nuse(kept)", ["a: true"]],
    ["assert a\nuse(kept)", ["a: true"]],
    ["if a:\n  b()\nuse(kept)", []],
    ["use(kept)\nif a:\n  return", []],
  ])("lists what came out one way in %j", async (body, expected) => {
    const root = await rootOf(inFunction(body));
    expect(
      testsBefore(lastWritten(root, "kept")).map(
        ({ test, outcome }) => `${test.text}: ${outcome}`,
      ),
    ).toEqual(expected);
  });

  it("knows which case of a match runs", async () => {
    const root = await rootOf(
      inFunction(
        "match kept:\n  case None:\n    a()\n  case _:\n    use(kept)",
      ),
    );
    const shown = testsBefore(lastWritten(root, "kept")).some(
      ({ test, outcome }) => isShownBy(test, outcome, kept()),
    );
    expect(shown).toBe(true);
  });
});

describe("testAround", () => {
  const askedIn = async (body: string, namesCount = false) => {
    const root = await rootOf(inFunction(body));
    return testAround(lastWritten(root, 'd["a"]'), { namesCount });
  };

  it("climbs to what takes the answer of a test", async () => {
    const asked = await askedIn('if not (d["a"] is None):\n  use()');
    expect(asked).toMatchObject({ compared: true, negated: true });
    expect(asked?.parent.type).toBe("if_statement");
    expect(asked?.child.text).toBe('not (d["a"] is None)');
  });

  it("finds no question where the value is used", async () => {
    expect(await askedIn('if d["a"] > 1:\n  use()')).toBeNull();
    expect(await askedIn('if d["a"] == "a":\n  use()')).toBeNull();
  });

  it("goes through a name set in the condition only when each use of it is read too", async () => {
    const body = 'if (a := d["a"]):\n  use(a)';
    expect((await askedIn(body))?.parent.type).toBe("named_expression");
    expect((await askedIn(body, true))?.parent.type).toBe("if_statement");
  });
});
