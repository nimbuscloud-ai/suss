// A listed pack can belong to a language the CLI doesn't run yet. Asking
// for one stops the run with a message, and nothing offers it to anyone.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  listRustPack,
  RUST_CRATE,
  RUST_PACK,
} from "./__fixtures__/rustPack.js";
import {
  builtinDeclarations,
  extract,
  languageOfPack,
  languageOfRun,
  resolveFramework,
  resolveGoPack,
  resolvePythonPack,
  resolveRubyPack,
} from "./extract.js";
import { feedbackFor } from "./feedback/feedbackFor.js";
import { loadKnownLibraries } from "./feedback/knownLibraries.js";
import { inspectProject } from "./init.js";
import { LANGUAGES } from "./language.js";
import { runCli } from "./run.js";

const NOT_READ_YET =
  "suss doesn't read Rust yet, and the acme-router pack only reads Rust.\n" +
  "suss reads TypeScript, Python, Ruby, and Go. Take out -f acme-router and run it again.";

let unlist: () => void;
let project: string;

beforeAll(() => {
  unlist = listRustPack();
  project = fs.mkdtempSync(path.join(os.tmpdir(), "suss-rust-pack-"));
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ dependencies: { express: "^4.18.0" } }),
    "src/app.ts": 'import express from "express";\nexport default express();\n',
    "Cargo.toml": `[package]\nname = "gateway"\n\n[dependencies]\n${RUST_CRATE} = "2.1"\n`,
    "src/main.rs": "fn main() {}\n",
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
    expect(listed).toContain(RUST_PACK);
    expect(languageOfPack(RUST_PACK)).toBe("rust");
  });

  it("stops a run that asks for it, and says suss doesn't read the language", async () => {
    const { code, stderr } = await printedBy([
      "extract",
      "--dir",
      project,
      "-f",
      RUST_PACK,
    ]);

    expect(stderr).toBe(`${NOT_READ_YET}\n`);
    expect(code).toBe(1);
  });

  it("stops a run that asks for it beside a pack the CLI does run", () => {
    expect(() =>
      languageOfRun({ dir: project, frameworks: ["express", RUST_PACK] }),
    ).toThrow(NOT_READ_YET);
  });

  it.each(LANGUAGES)(
    "gives the same message when the run is told to read %s",
    async (lang) => {
      await expect(
        extract({ dir: project, lang, frameworks: [RUST_PACK], noCache: true }),
      ).rejects.toThrow(NOT_READ_YET);
    },
  );

  it.each([
    ["TypeScript", resolveFramework],
    ["Python", resolvePythonPack],
    ["Ruby", resolveRubyPack],
    ["Go", resolveGoPack],
  ])("isn't handed to the %s adapter", async (_language, resolve) => {
    await expect(resolve(RUST_PACK)).rejects.toThrow(NOT_READ_YET);
  });

  it("isn't among the packs an unknown name is answered with", async () => {
    const message = await resolveFramework("acme").then(
      () => "",
      (error: Error) => error.message,
    );
    expect(message).toContain("Built in: ts-rest, react-router, express,");
    expect(message).not.toContain(RUST_PACK);
  });

  it("isn't suggested by init, beside a Cargo.toml that lists its library", async () => {
    const { suggestions, languages } = await inspectProject(project);
    const names = suggestions.map(({ name }) => name);
    expect(names).toContain("express");
    expect(names).not.toContain(RUST_PACK);
    expect(languages).toEqual(["typescript"]);
  });
});

describe("a feedback link about a pack in a language the CLI doesn't run", () => {
  it.each([RUST_PACK, RUST_CRATE])(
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
