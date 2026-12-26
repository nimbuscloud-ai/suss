/**
 * A list of languages in the CLI has every language suss reads in it. The
 * typecheck covers a `Record<Language, ...>`. This covers a list written
 * out by hand, a partial record, and the sentences that tell somebody
 * which languages suss reads.
 *
 * It doesn't see code that tests for one language or falls back to one,
 * such as `?? "typescript"`, and it only reads the source of the CLI and
 * of `ir-core`. Look for those by hand when you add a language.
 */

import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  type PartialListing,
  partialListingsIn,
  partialListingsUnder,
} from "./__fixtures__/languageListings.js";
import { LANGUAGES, languageOfEcosystem } from "./language.js";

import type { PackLanguage } from "@suss/ir-core";

const CLI_SOURCE = import.meta.dirname;
const IR_CORE_SOURCE = path.join(CLI_SOURCE, "../../ir-core/src");

interface LeftOut {
  /** Text that is only in the list this excuses. */
  part: string;
  missing: PackLanguage[];
  because: string;
}

const ON_PURPOSE: readonly LeftOut[] = [
  {
    part: "when the code is Python or Ruby",
    missing: ["typescript", "go", "rust"],
    because:
      "a stub for a TypeScript project is drafted through its tsconfig, and suss doesn't draft one for Go or Rust",
  },
];

/** Whether a list leaves out the languages it means to, and no others. */
const excuses = (one: LeftOut, listing: PartialListing): boolean =>
  listing.text.includes(one.part) &&
  listing.missing.join() === one.missing.join();

describe("a list of the languages suss reads", () => {
  const partial = [CLI_SOURCE, IR_CORE_SOURCE].flatMap((folder) =>
    partialListingsUnder(folder, LANGUAGES),
  );

  it("has every language in it, unless it leaves one out on purpose", () => {
    expect(
      partial.filter(
        (listing) => !ON_PURPOSE.some((one) => excuses(one, listing)),
      ),
    ).toEqual([]);
  });

  it.each(ON_PURPOSE)("still leaves $missing out of $part", (one) => {
    expect(partial.some((listing) => excuses(one, listing))).toBe(true);
  });

  it.each(ON_PURPOSE)("is reported when $part leaves out more", (one) => {
    const listing: PartialListing = {
      at: "run.ts:1",
      missing: [...one.missing, "ruby"],
      text: one.part,
    };
    expect(excuses(one, listing)).toBe(false);
  });

  it("has a registry for every language", () => {
    const registries = ["npm", "pypi", "rubygems", "crates", "go"] as const;
    expect(new Set(registries.map(languageOfEcosystem))).toEqual(
      new Set(LANGUAGES),
    );
  });
});

describe("finding a list with a language missing", () => {
  const missingIn = (code: string): PartialListing["missing"][] =>
    partialListingsIn("table.ts", code, ["typescript", "python", "ruby"]).map(
      (listing) => listing.missing,
    );

  it.each([
    ["the keys of an object", "const a = { python: 1, ruby: 2 };"],
    ["an array", 'for (const one of ["python", "ruby"] as const) {}'],
    [
      "an array of calls",
      'const a = [...below(root, "python"), ...below(root, "ruby")];',
    ],
    ["an array of labels", 'const a = ["Python", "Ruby"];'],
    ["an array of pairs", 'new Map([["python", one], ["ruby", two]]);'],
    ["a union", 'type Language = "python" | "ruby";'],
    ["an interface", "interface PackOf { python: One; ruby: Two }"],
    ["an or", 'if (read.has("python") || read.has("ruby")) {}'],
    ["file suffixes", 'const a = new Set([".py", ".rb"]);'],
    ["a message", "say(`It has no Python or Ruby source.`);"],
    ["a message with a value", "say(`$" + "{root} has no Python or Ruby.`);"],
  ])("finds it in %s", (_where, code) => {
    expect(missingIn(code)).toEqual([["typescript"]]);
  });

  it("finds a partial record however few languages it has", () => {
    const code =
      'const PACKS: Partial<Record<Language, string>> = { typescript: "aws-sqs" };';
    expect(missingIn(code)).toEqual([["typescript", "python", "ruby"]]);
  });

  it("reads a help text one option at a time", () => {
    const code = [
      "const USAGE = `",
      "  --lang    typescript, python or ruby",
      "  --dir     for Python or Ruby",
      "`;",
    ].join("\n");
    expect(
      partialListingsIn("run.ts", code, ["typescript", "python", "ruby"]),
    ).toEqual([
      {
        at: "run.ts:3",
        missing: ["typescript"],
        text: "--dir for Python or Ruby",
      },
    ]);
  });

  it.each([
    ["the verb beside one language", "say(`Python files go first.`);", []],
    [
      "the verb beside three",
      "say(`TypeScript, Python and Ruby go first.`);",
      [["go"]],
    ],
    ["the language", "say(`Python or Go`);", [["typescript", "ruby"]]],
    ["the name of a flag", "say(`--lang typescript, python, ruby or go`);", []],
  ])("tells the verb go from the language in %s", (_what, code, missing) => {
    expect(
      partialListingsIn("run.ts", code, [
        "typescript",
        "python",
        "ruby",
        "go",
      ]).map((listing) => listing.missing),
    ).toEqual(missing);
  });

  it.each([
    ["one language", "const a = { python: 1, other: 2 };"],
    [
      "pairs with a language second",
      'const a = [[one, "python"], [two, "ruby"]];',
    ],
    ["every language", 'const a = ["typescript", "python", "ruby"];'],
    ["a comment", "// Python or Ruby\nconst a = 1;"],
    ["pack names", 'const a = ["graphql-ruby", "bigquery-python"];'],
  ])("leaves %s alone", (_what, code) => {
    expect(missingIn(code)).toEqual([]);
  });
});
