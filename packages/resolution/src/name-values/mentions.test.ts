import { describe, expect, it } from "vitest";

import { partsThatSay } from "./mentions.js";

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
