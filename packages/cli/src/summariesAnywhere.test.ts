/**
 * One project read from two folders writes the same summaries. `check
 * --base` reads the base under the temp folder and the checkout where it
 * is, so any part of a summary that follows the absolute path shows up as
 * a change nobody made. The first folder sorts before TypeScript's default
 * library at /node_modules/typescript/lib, and the second is under the temp
 * folder, which sorts after it.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "./run.js";

const FIXTURES = path.resolve(__dirname, "../../../fixtures");
const DEFAULT_LIBRARY = "/node_modules/typescript/lib";

const WINDOW_APP: Record<string, string> = {
  "package.json": '{ "name": "window-app", "private": true }\n',
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      noEmit: true,
      jsx: "react-jsx",
      lib: ["dom", "es2022"],
      types: [],
    },
    include: ["src/**/*.ts", "src/**/*.tsx"],
  }),
  "src/debug.ts":
    "export {};\ndeclare global { interface Window { __debugBuffer?: () => string[] } }\n",
  "src/flags.d.ts": "interface Window { __flags?: Record<string, boolean> }\n",
  "src/popup.tsx": [
    "export function ReportLink({ url }: { url: string }) {",
    "  return <button onClick={() => window.open(url)}>Open the report</button>;",
    "}",
    "",
  ].join("\n"),
};

const made: string[] = [];

afterEach(() => {
  for (const folder of made.splice(0)) {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

/**
 * A new folder under `parent`, with the project at `<folder>/<name>` so
 * both copies end in the same name. Each project is a repository of its
 * own, since every summary records the repository it was read in.
 */
function projectFolder(parent: string, name: string): string {
  fs.mkdirSync(parent, { recursive: true });
  const folder = fs.realpathSync(
    fs.mkdtempSync(path.join(parent, "suss-anywhere-")),
  );
  made.push(folder);
  const project = path.join(folder, name);
  fs.mkdirSync(project);
  execFileSync("git", ["init", "--quiet"], { cwd: project });
  return project;
}

/**
 * In this package's `.suss`, which git ignores. A checkout under the temp
 * folder sorts after the library too, so then it's in the home folder.
 */
function beforeTheLibrary(name: string): string {
  const inThisPackage = path.resolve(__dirname, "..", ".suss");
  return projectFolder(
    inThisPackage < DEFAULT_LIBRARY ? inThisPackage : os.homedir(),
    name,
  );
}

function inTheTempFolder(name: string): string {
  return projectFolder(os.tmpdir(), name);
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
}

function copyFixture(name: string, to: string): void {
  fs.cpSync(path.join(FIXTURES, name), to, { recursive: true });
}

async function summariesOf(root: string, flags: string[]): Promise<string> {
  const out = path.join(path.dirname(root), "summaries.json");
  const exit = await runCli([
    "extract",
    "--dir",
    root,
    "--no-cache",
    "-o",
    out,
    ...flags,
  ]);
  expect(exit).toBe(0);
  return fs.readFileSync(out, "utf8");
}

describe("a project read from two folders", () => {
  it("writes the same TypeScript summaries when the project augments a global interface", async () => {
    const before = beforeTheLibrary("window-app");
    const after = inTheTempFolder("window-app");
    expect(before < DEFAULT_LIBRARY && DEFAULT_LIBRARY < after).toBe(true);
    writeFiles(before, WINDOW_APP);
    writeFiles(after, WINDOW_APP);
    const flags = (root: string) => [
      "--lang",
      "typescript",
      "-p",
      path.join(root, "tsconfig.json"),
      "-f",
      "react",
    ];

    const first = await summariesOf(before, flags(before));
    const second = await summariesOf(after, flags(after));

    expect(first).toContain("__debugBuffer");
    expect(second).toBe(first);
  });

  it("writes the same Python summaries", async () => {
    const before = beforeTheLibrary("dispatch-app");
    const after = inTheTempFolder("dispatch-app");
    copyFixture("dispatch-edges-python", before);
    copyFixture("dispatch-edges-python", after);
    const flags = ["--lang", "python", "-f", "fastapi"];

    const first = await summariesOf(before, flags);
    const second = await summariesOf(after, flags);

    expect(JSON.parse(first)).not.toEqual([]);
    expect(second).toBe(first);
  });

  it("writes the same Ruby summaries", async () => {
    const before = beforeTheLibrary("dispatch-app");
    const after = inTheTempFolder("dispatch-app");
    copyFixture("dispatch-edges-ruby", before);
    copyFixture("dispatch-edges-ruby", after);
    const flags = ["--lang", "ruby", "-f", "rails"];

    const first = await summariesOf(before, flags);
    const second = await summariesOf(after, flags);

    expect(JSON.parse(first)).not.toEqual([]);
    expect(second).toBe(first);
  });
});
