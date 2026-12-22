/**
 * Everything in the CLI that differs by language covers every language
 * suss reads. The typecheck covers a `Record<Language, ...>`. This covers
 * what it can't see: a list written out by hand, a partial record, and
 * the sentences that tell somebody which languages suss reads.
 */

import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  type PartialListing,
  partialListingsIn,
  partialListingsUnder,
} from "./__fixtures__/languageListings.js";
import { LANGUAGES, languageOfEcosystem } from "./language.js";

const CLI_SOURCE = import.meta.dirname;
const IR_CORE_SOURCE = path.join(CLI_SOURCE, "../../ir-core/src");

/** Part of each list that leaves a language out on purpose, with the reason. */
const ON_PURPOSE: Readonly<Record<string, string>> = {
  "when the code is Python or Ruby":
    "a stub for a TypeScript project is drafted through its tsconfig",
};

describe("a list of the languages suss reads", () => {
  const partial = [CLI_SOURCE, IR_CORE_SOURCE].flatMap((folder) =>
    partialListingsUnder(folder, LANGUAGES),
  );
  const excused = (listing: PartialListing, part: string): boolean =>
    listing.text.includes(part);

  it("has every language in it, unless it leaves one out on purpose", () => {
    expect(
      partial.filter(
        (listing) =>
          !Object.keys(ON_PURPOSE).some((part) => excused(listing, part)),
      ),
    ).toEqual([]);
  });

  it.each(Object.keys(ON_PURPOSE))(
    "still leaves one out where %j is written",
    (part) => {
      expect(partial.some((listing) => excused(listing, part))).toBe(true);
    },
  );

  it("has a registry for every language", () => {
    const registries = ["npm", "pypi", "rubygems", "crates", "go"] as const;
    expect(new Set(registries.map(languageOfEcosystem))).toEqual(
      new Set([...LANGUAGES, null]),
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
    ["one language", "const a = { python: 1, other: 2 };"],
    ["every language", 'const a = ["typescript", "python", "ruby"];'],
    ["a comment", "// Python or Ruby\nconst a = 1;"],
    ["pack names", 'const a = ["graphql-ruby", "bigquery-python"];'],
  ])("leaves %s alone", (_what, code) => {
    expect(missingIn(code)).toEqual([]);
  });
});
