import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { Language, Parser } from "web-tree-sitter";

import { KINDS, UNREAD_KINDS } from "./kinds.js";

/** Every kind of node the grammar can put in a tree, without the tokens such as `(`. */
async function kindsInTheGrammar(): Promise<Set<string>> {
  await Parser.init();
  const grammar = await Language.load(
    fileURLToPath(
      new URL("../../grammar/tree-sitter-python.wasm", import.meta.url),
    ),
  );
  return new Set(
    grammar.types.filter(
      (kind, id) =>
        kind !== undefined &&
        grammar.nodeTypeIsNamed(id) &&
        grammar.nodeTypeIsVisible(id),
    ),
  );
}

const listed: string[] = [
  ...Object.values(KINDS).flat(),
  ...Object.keys(UNREAD_KINDS),
];

describe("the kinds of node in the Python grammar", () => {
  it("are all listed", async () => {
    const kinds = await kindsInTheGrammar();
    expect(kinds).toContain("while_statement");
    expect([...kinds].filter((kind) => !listed.includes(kind))).toEqual([]);
  });

  it("are listed once each, without any others", async () => {
    const kinds = await kindsInTheGrammar();
    expect(listed.filter((kind) => !kinds.has(kind))).toEqual([]);
    expect(
      listed.filter((kind, index) => listed.indexOf(kind) !== index),
    ).toEqual([]);
  });
});
