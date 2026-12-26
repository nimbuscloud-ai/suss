// A listed pack can belong to a language the CLI doesn't run yet. Asking
// for one stops the run with a message, and nothing offers it to anyone.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  JAVA_LIBRARY,
  JAVA_PACK,
  listJavaPack,
} from "./__fixtures__/unreadLanguagePack.js";
import {
  builtinDeclarations,
  extract,
  languageOfPack,
  languageOfRun,
  resolveFramework,
  resolveGoPack,
  resolvePythonPack,
  resolveRubyPack,
  resolveRustPack,
} from "./extract.js";
import { feedbackFor } from "./feedback/feedbackFor.js";
import { loadKnownLibraries } from "./feedback/knownLibraries.js";
import { inspectProject } from "./init.js";
import { LANGUAGES } from "./language.js";
import { runCli } from "./run.js";

const NOT_READ_YET =
  "suss doesn't read java yet, and the acme-router pack only reads java.\n" +
  "suss reads TypeScript, Python, Ruby, Go, and Rust. Take out -f acme-router and run it again.";

let unlist: () => void;
let project: string;

beforeAll(() => {
  unlist = listJavaPack();
  project = fs.mkdtempSync(path.join(os.tmpdir(), "suss-unread-language-"));
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ dependencies: { express: "^4.18.0" } }),
    "src/app.ts": 'import express from "express";\nexport default express();\n',
    "pom.xml": `<project><dependencies><dependency><artifactId>${JAVA_LIBRARY}</artifactId></dependency></dependencies></project>\n`,
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), text);
  }
});

afterAll(() => {
  unlist();
  fs.rmSync(project, { recursive: true, force: true });
});

async function printedBy(
  argv: string[],
): Promise<{ code: number; stderr: string }> {
  let stderr = "";
  const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const err = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  try {
    return { code: await runCli(argv), stderr };
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

describe("a pack in a language the CLI doesn't run", () => {
  it("is listed, under its own language", async () => {
    const listed = (await builtinDeclarations()).map(({ name }) => name);
    expect(listed).toContain(JAVA_PACK);
    expect(languageOfPack(JAVA_PACK)).toBe("java");
  });

  it("stops a run that asks for it, and says suss doesn't read the language", async () => {
    const { code, stderr } = await printedBy([
      "extract",
      "--dir",
      project,
      "-f",
      JAVA_PACK,
    ]);

    expect(stderr).toBe(`${NOT_READ_YET}\n`);
    expect(code).toBe(1);
  });

  it("stops a run that asks for it beside a pack the CLI does run", () => {
    expect(() =>
      languageOfRun({ dir: project, frameworks: ["express", JAVA_PACK] }),
    ).toThrow(NOT_READ_YET);
  });

  it.each(LANGUAGES)(
    "gives the same message when the run is told to read %s",
    async (lang) => {
      await expect(
        extract({ dir: project, lang, frameworks: [JAVA_PACK], noCache: true }),
      ).rejects.toThrow(NOT_READ_YET);
    },
  );

  it.each([
    ["TypeScript", resolveFramework],
    ["Python", resolvePythonPack],
    ["Ruby", resolveRubyPack],
    ["Go", resolveGoPack],
    ["Rust", resolveRustPack],
  ])("isn't handed to the %s adapter", async (_language, resolve) => {
    await expect(resolve(JAVA_PACK)).rejects.toThrow(NOT_READ_YET);
  });

  it("isn't among the packs an unknown name is answered with", async () => {
    const message = await resolveFramework("acme").then(
      () => "",
      (error: Error) => error.message,
    );
    expect(message).toContain("Built in: ts-rest, react-router, express,");
    expect(message).not.toContain(JAVA_PACK);
  });

  it("isn't suggested by init, beside a pom.xml that lists its library", async () => {
    const { suggestions, languages } = await inspectProject(project);
    const names = suggestions.map(({ name }) => name);
    expect(names).toContain("express");
    expect(names).not.toContain(JAVA_PACK);
    expect(languages).toEqual(["typescript"]);
  });
});

describe("a feedback link about a pack in a language the CLI doesn't run", () => {
  it.each([JAVA_PACK, JAVA_LIBRARY])(
    "has the name %s and leaves the language out",
    async (library) => {
      const { link } = feedbackFor(
        "missed-bug",
        { library },
        await loadKnownLibraries(),
        { version: "0.42.0", node: "22.11.0", platform: "darwin" },
      );

      expect(Object.fromEntries(new URL(link).searchParams)).toEqual({
        template: "missed_bug.yml",
        title: "Missed bug: ",
        library,
        version: "0.42.0",
        node: "22",
        os: "macOS",
      });
    },
  );
});
