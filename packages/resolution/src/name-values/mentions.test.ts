import { describe, expect, it } from "vitest";

import { type AskedName, mentionsOf, partsThatSay } from "./mentions.js";

/** Whether `part` of the source says one of the words. */
function says(
  words: readonly string[],
  source: string,
  part: string,
  startsAt = 0,
): boolean {
  const start = startsAt + source.indexOf(part);
  return partsThatSay(words, source, startsAt)(start, start + part.length);
}

describe("partsThatSay", () => {
  const SOURCE = "id = 1; id_token = kid; save(id); done()";

  it.each([
    ["a part with the name", "save(id)", true],
    ["a longer name that starts with it", "id_token = ", false],
    ["a longer name that ends with it", "kid", false],
    ["a part before the next mention", "done()", false],
    ["the whole source", SOURCE, true],
  ])("reads whole names: %s", (_what, part, expected) => {
    expect(says(["id"], SOURCE, part)).toBe(expected);
  });

  it("goes by any of several words", () => {
    expect(says(["id_token", "done"], SOURCE, "done()")).toBe(true);
    expect(says(["id_token", "done"], SOURCE, "save(id)")).toBe(false);
    expect(says([], SOURCE, SOURCE)).toBe(false);
  });

  it("finds a word that isn't a name wherever it is", () => {
    expect(says(["<<"], "run(<<~SQL)", "<<~SQL")).toBe(true);
    expect(says(["\\"], "\\u0061 = 1", "\\u0061")).toBe(true);
  });

  it("takes letters outside ASCII for a part of a name, and spaces not", () => {
    expect(says(["id"], "idé = 1", "idé")).toBe(false);
    expect(says(["id"], "let\u00a0id = 1", "let\u00a0id")).toBe(true);
  });

  it("counts from where a part of a file starts", () => {
    expect(says(["id"], SOURCE, "save(id)", 200)).toBe(true);
    expect(says(["id"], SOURCE, "done()", 200)).toBe(false);
  });
});

describe("mentionsOf", () => {
  /** The lines of a source, each a function with the name it starts with. */
  const LINES = [
    "sets: url = '/a'; return",
    "runs: sets()",
    "outer: runs()",
    "logs: return 1",
    "asks: logs()",
  ];
  const SOURCE = LINES.join("\n");
  const functions = LINES.map((line) => ({
    name: line.slice(0, line.indexOf(":")),
    start: SOURCE.indexOf(line),
    end: SOURCE.indexOf(line) + line.length,
  }));
  const asking = (...names: AskedName[]) =>
    mentionsOf({ source: SOURCE, names, functions, leaving: ["return"] });
  const spanOf = (name: string) => {
    const found = functions.find((one) => one.name === name);
    return [found?.start ?? -1, found?.end ?? -1] as const;
  };

  it("finds the functions that use the name, and the ones that call them", () => {
    const { callable } = asking({ text: "url", owner: null });
    expect([...callable].sort()).toEqual(["outer", "runs", "sets"]);
  });

  it("looks into a function for the name, and not for a way out of it", () => {
    const { inPart, inFunction } = asking({ text: "url", owner: null });
    expect(inFunction(...spanOf("outer"))).toBe(true);
    expect(inPart(...spanOf("logs"))).toBe(true);
    expect(inFunction(...spanOf("logs"))).toBe(false);
    expect(inPart(...spanOf("asks"))).toBe(false);
  });

  it("leaves out the function a local belongs to, and what calls it", () => {
    const [start, end] = spanOf("sets");
    const { callable, inFunction } = asking({
      text: "url",
      owner: { start, end },
    });
    expect([...callable]).toEqual([]);
    expect(inFunction(start, end)).toBe(true);
  });
});
