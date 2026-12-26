import { describe, expect, it } from "vitest";

import {
  formatExtractionReport,
  formatFolderLeftOut,
  incompletenessPathFor,
} from "./extract.js";
import { whyFolderIsLeftOut } from "./projectSource.js";
import { formatHandlersNotFound, formatSkippedFiles } from "./skippedLines.js";

import type { ExtractionReport, PackFunnel } from "@suss/adapter-typescript";

function pack(overrides: Partial<PackFunnel> = {}): PackFunnel {
  return {
    pack: "express",
    version: "1.0.0",
    discovers: true,
    recognizes: false,
    gates: ["express"],
    unresolvedGates: [],
    candidateFiles: 3,
    unitsDiscovered: 2,
    unitsInGatedFiles: 0,
    effectsRecognized: 0,
    unitsClaimed: 2,
    failures: [],
    helpersUnmatched: [],
    summariesProduced: 2,
    summariesBound: 2,
    providerSummaries: 2,
    summariesWithBehavior: 2,
    declarations: null,
    ...overrides,
  };
}

function report(overrides: Partial<ExtractionReport> = {}): ExtractionReport {
  return {
    filesInProject: 10,
    filesWalked: 5,
    packs: [pack()],
    summaries: 2,
    filesWithUnreadableExports: [],
    emptyStage: null,
    reassignedNamesUnstated: 0,
    ...overrides,
  };
}

describe("formatExtractionReport", () => {
  it("shows where the summaries came from on a run that found some", () => {
    const output = formatExtractionReport(report());

    expect(output).toContain("Where these came from");
    expect(output).toContain("files in the tsconfig");
    expect(output).toContain("boundaries recognized by express");
    expect(output).not.toContain("Where it stopped");
  });

  it("blames the tsconfig, and says what to look at", () => {
    const output = formatExtractionReport(
      report({
        filesInProject: 0,
        filesWalked: 0,
        summaries: 0,
        filesWithUnreadableExports: [],
        emptyStage: "tsconfig",
        packs: [
          pack({ candidateFiles: 0, unitsDiscovered: 0, summariesProduced: 0 }),
        ],
      }),
    );

    expect(output).toContain("doesn't match any source files");
    expect(output).toContain("`include`");
  });

  it("names the missing package when a gate does not resolve", () => {
    const output = formatExtractionReport(
      report({
        summaries: 0,
        filesWithUnreadableExports: [],
        emptyStage: "gateResolution",
        packs: [
          pack({
            pack: "apollo-client",
            gates: ["@apollo/client"],
            unresolvedGates: ["@apollo/client"],
            candidateFiles: 102,
            unitsDiscovered: 0,
            summariesProduced: 0,
          }),
        ],
      }),
    );

    expect(output).toContain("102 files import @apollo/client");
    expect(output).toContain("not installed here");
    expect(output).toContain("Install this project's dependencies");
  });

  // A project that does not use a package has that package missing from
  // node_modules too, so an unresolved gate on its own is evidence of nothing.
  it("does not blame a missing package when no file asked for it", () => {
    const output = formatExtractionReport(
      report({
        summaries: 0,
        filesWithUnreadableExports: [],
        emptyStage: "candidateFiles",
        packs: [
          pack({
            gates: ["express"],
            unresolvedGates: ["express"],
            candidateFiles: 0,
            unitsDiscovered: 0,
            summariesProduced: 0,
          }),
        ],
      }),
    );

    expect(output).toContain("files don't import anything");
    expect(output).not.toContain("not installed here");
    expect(output).not.toContain("Install this project's dependencies");
  });

  // Running with only recognizer packs can never produce a summary, so
  // the empty run is a missing pack, not a code shape the pack lacks.
  it("says a recognizer-only run needs a discovery pack, not an issue", () => {
    const output = formatExtractionReport(
      report({
        summaries: 0,
        filesWithUnreadableExports: [],
        emptyStage: "discovery",
        packs: [
          pack({
            pack: "aws-sqs",
            discovers: false,
            recognizes: true,
            unitsDiscovered: 0,
            summariesProduced: 0,
          }),
        ],
      }),
      ["aws-sqs"],
    );

    expect(output).toContain("There is no discovery pack loaded");
    expect(output).toContain("suss extract -f express -f aws-sqs");
    expect(output).not.toContain("Worth opening an issue");
  });

  // A recogniser pack attaches effects to units other packs found, so its
  // discovery rows are all zero.
  it("shows what a recogniser pack contributed", () => {
    const output = formatExtractionReport(
      report({
        summaries: 1,
        filesWithUnreadableExports: [],
        emptyStage: null,
        packs: [
          pack({
            pack: "prisma",
            discovers: false,
            recognizes: true,
            gates: ["@prisma/client"],
            candidateFiles: 4,
            unitsDiscovered: 0,
            unitsInGatedFiles: 7,
            effectsRecognized: 3,
            summariesProduced: 0,
            summariesBound: 0,
            providerSummaries: 0,
            summariesWithBehavior: 0,
          }),
        ],
      }),
    );

    expect(output).toContain("7  unit bodies prisma could look inside");
    expect(output).toContain("3  effects prisma recognized");
    expect(output).not.toContain("boundaries recognized by prisma");
    expect(output).not.toContain("summaries from prisma");
  });

  it("says no file imported anything the pack looks for", () => {
    const output = formatExtractionReport(
      report({
        summaries: 0,
        filesWithUnreadableExports: [],
        emptyStage: "candidateFiles",
        packs: [
          pack({ candidateFiles: 0, unitsDiscovered: 0, summariesProduced: 0 }),
        ],
      }),
    );

    expect(output).toContain("files don't import anything");
    expect(output).toContain("through a barrel or a module that builds");
  });

  it("says the pack read files and recognized nothing", () => {
    const output = formatExtractionReport(
      report({
        summaries: 0,
        filesWithUnreadableExports: [],
        emptyStage: "discovery",
        packs: [pack({ unitsDiscovered: 0, summariesProduced: 0 })],
      }),
    );

    expect(output).toContain("didn't recognize any boundaries");
    expect(output).toContain("Nothing is posted until you submit the form");
    expect(output).toContain("template=missed_bug.yml");
  });

  it("calls an assembly failure a bug in suss", () => {
    const output = formatExtractionReport(
      report({
        summaries: 0,
        filesWithUnreadableExports: [],
        emptyStage: "assembly",
        packs: [pack({ summariesProduced: 0 })],
      }),
    );

    expect(output).toContain("recognized 2 boundaries");
    expect(output).toContain("bug in suss");
  });

  it("notes a missing dependency without calling it a failure", () => {
    // A pack matching on import text works without the package installed.
    const output = formatExtractionReport(
      report({
        packs: [
          pack({
            pack: "aws-lambda",
            gates: ["aws-lambda"],
            unresolvedGates: ["aws-lambda"],
          }),
        ],
      }),
    );

    expect(output).toContain("matched on import names alone");
    expect(output).not.toContain("dependency not installed");
  });

  it("describes a pack with no gate as applying everywhere", () => {
    const output = formatExtractionReport(
      report({ packs: [pack({ pack: "node", gates: [] })] }),
    );

    expect(output).toContain("files node looked at");
  });

  it("leaves out the tsconfig row when a Project was supplied", () => {
    const output = formatExtractionReport(report({ filesInProject: null }));

    expect(output).not.toContain("files in the tsconfig");
    expect(output).toContain("files read");
  });

  it("lists two unresolved packages as a pair", () => {
    const output = formatExtractionReport(
      report({
        summaries: 0,
        filesWithUnreadableExports: [],
        emptyStage: "gateResolution",
        packs: [
          pack({
            gates: ["axios", "@apollo/client"],
            unresolvedGates: ["axios", "@apollo/client"],
            candidateFiles: 4,
            summariesProduced: 0,
          }),
        ],
      }),
    );

    expect(output).toContain("axios and @apollo/client");
    expect(output).toContain("those packages are");
  });

  it("says which files it could not read the re-exports of", () => {
    const output = formatExtractionReport(
      report({ filesWithUnreadableExports: ["/src/barrel.ts"] }),
    );

    expect(output).toContain("could not follow the re-exports of 1 file");
    expect(output).toContain("/src/barrel.ts");
  });

  it("names a few unreadable files and counts the rest", () => {
    const files = Array.from({ length: 8 }, (_, i) => `/src/barrel${i}.ts`);
    const output = formatExtractionReport(
      report({ filesWithUnreadableExports: files }),
    );

    expect(output).toContain("re-exports of 8 files");
    expect(output).toContain("/src/barrel0.ts");
    expect(output).not.toContain("/src/barrel7.ts");
    expect(output).toContain("and 3 more");
  });
});

describe("formatFolderLeftOut", () => {
  it("says in one line why the run had no file and which two flags to change", () => {
    const output = formatFolderLeftOut(
      whyFolderIsLeftOut("/work/tools", "/work/shop/tsconfig.json"),
    );

    expect(output).toBe(
      "  suss didn't read any file, because an extract here reads through ../shop/tsconfig.json, which doesn't include any file in this folder. Set --dir (`dir` in suss.json) to a folder with that tsconfig's files, or -p (`project`) to a tsconfig that includes this folder.\n",
    );
  });
});

describe("formatHandlersNotFound", () => {
  const missing = (index: number) => ({
    pack: "aws-lambda",
    manifest: "/shop/template.yaml",
    line: index,
    written: `src/fn${index}.handler`,
    reason: "noFunction" as const,
    file: `/shop/src/fn${index}.js`,
    sides: [],
  });

  it("prints nothing when every function was found", () => {
    expect(formatHandlersNotFound([], "/shop")).toBe("");
  });

  it("gives the template's line for each function, and counts the ones after ten", () => {
    const lines = formatHandlersNotFound(
      Array.from({ length: 12 }, (_, index) => missing(index + 1)),
      "/shop",
    ).split("\n");

    expect(lines).toHaveLength(12);
    expect(lines[0]).toContain(
      "Not read: template.yaml:1: the function src/fn1.handler, because suss didn't find it in src/fn1.js.",
    );
    expect(lines[10]).toBe(
      "Not read: 2 more functions a deploy manifest declares.",
    );
  });
});

describe("formatSkippedFiles", () => {
  const skipped = (name: string) => ({
    file: `/shop/src/${name}`,
    cause: "threw" as const,
    message: `cannot read ${name}`,
  });
  const shut = (name: string) => ({
    file: `/shop/src/${name}`,
    cause: "notOpened" as const,
    message: "permission denied",
  });

  it("says nothing for a run that read every file", () => {
    expect(formatSkippedFiles([], "/shop")).toBe("");
  });

  it.each([
    [["orders.ts"], "Skipped src/orders.ts because of a bug in suss"],
    [["a.ts", "b.ts"], "Skipped src/a.ts and 1 more file because"],
    [["a.ts", "b.ts", "c.ts"], "Skipped src/a.ts and 2 more files because"],
  ])(
    "lists %j with the first error and the crash report link",
    (names, start) => {
      const output = formatSkippedFiles(names.map(skipped), "/shop");

      expect(output).toContain(start);
      expect(output).toContain(`: cannot read ${names[0]}\n`);
      expect(output).toContain("template=crash.yml");
    },
  );

  it("says why it couldn't open a file, without the crash report link", () => {
    expect(formatSkippedFiles([shut("a.ts")], "/shop")).toBe(
      "Skipped src/a.ts because it couldn't be opened: permission denied\n",
    );
    expect(formatSkippedFiles([shut("a.ts"), shut("b.ts")], "/shop")).toBe(
      "Skipped src/a.ts and 1 more file because they couldn't be opened: permission denied\n",
    );
  });

  it("counts the folders it couldn't list in a line before the files", () => {
    const folder = (name: string) => ({
      file: `/shop/${name}`,
      cause: "notListed" as const,
      message: "permission denied",
    });

    expect(
      formatSkippedFiles(
        [shut("a.ts"), folder("pgdata"), folder("redis"), folder("mongo")],
        "/shop",
      ),
    ).toBe(
      "Skipped the folder pgdata and 2 more folders because they couldn't be opened: permission denied\n" +
        "Skipped src/a.ts because it couldn't be opened: permission denied\n",
    );
  });

  it("has a line for each when it skipped files for both reasons", () => {
    const lines = formatSkippedFiles(
      [skipped("a.ts"), shut("b.ts"), skipped("c.ts")],
      "/shop",
    ).split("\n");

    expect(lines.slice(0, 2)).toEqual([
      "Skipped src/b.ts because it couldn't be opened: permission denied",
      "Skipped src/a.ts and 1 more file because of a bug in suss: cannot read a.ts",
    ]);
    expect(lines[2]).toContain("This looks like a bug in suss.");
  });

  it("gives the first function suss threw on, how many more there are, and one offer to report it all", () => {
    const threwOn = (name: string, line: number) => ({
      file: "/shop/src/orders.ts",
      line,
      name,
      missing: "body" as const,
      message: "Debug Failure.",
    });
    const functions = [threwOn("total", 3), threwOn("refund", 9)];

    expect(
      formatSkippedFiles([], "/shop", functions.slice(0, 1)).split("\n")[0],
    ).toBe(
      "Read only part of total (src/orders.ts:3) because of a bug in suss: Debug Failure.",
    );
    const lines = formatSkippedFiles([skipped("a.ts")], "/shop", functions);
    expect(lines).toContain(
      "Skipped src/a.ts because of a bug in suss: cannot read a.ts\nRead only part of total (src/orders.ts:3) and 1 more function because of a bug in suss: Debug Failure.\n",
    );
    expect(lines.match(/template=crash\.yml/g)).toHaveLength(1);
  });
});

describe("incompletenessPathFor", () => {
  it("sits beside the summaries under a name derived from theirs", () => {
    expect(incompletenessPathFor("/out/summaries.json")).toBe(
      "/out/summaries.incomplete.json",
    );
  });

  it("names a note for a summaries file with no extension", () => {
    expect(incompletenessPathFor("/out/summaries")).toBe(
      "/out/summaries.incomplete.json",
    );
  });
});
