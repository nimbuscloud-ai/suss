// A project written in JavaScript with a tsconfig that includes only its
// typed files. Every command that reads the project says what the
// tsconfig leaves out, and a stray script or two goes in the JSON alone.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isLeftOutWorthSaying } from "@suss/behavioral-ir";

import { partsBeside } from "./__fixtures__/unreadNote.js";
import { checkDir } from "./check.js";
import { emptyProjectFinding } from "./checkOutcome.js";
import { extract } from "./extract.js";
import { formatInitReport, inspectProject, withReadableCode } from "./init.js";
import { initJson } from "./initReports.js";
import { javascriptLeftOut } from "./javascriptLeftOut.js";
import { declaredReads, readProjectInto } from "./projectRead.js";
import { unreadRecordIn } from "./summaryFolder.js";

import type { JavaScriptLeftOut } from "@suss/behavioral-ir";

let repo: string;
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  repo = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-javascript-left-out-")),
  );
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
});

afterEach(() => {
  process.exitCode = previousExitCode;
  fs.rmSync(repo, { recursive: true, force: true });
});

function write(files: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(files)) {
    const file = path.join(repo, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  }
}

function leftOut(): JavaScriptLeftOut | null {
  return javascriptLeftOut(path.join(repo, "tsconfig.json"), repo);
}

const TYPED = {
  "tsconfig.json": {},
  "src/types.ts": "export type Id = string;",
};
const ROUTE = `const express = require("express");
const app = express();
app.get("/gadgets", (req, res) => res.json([]));
app.listen(3000);
`;
const TYPED_ROUTE = `import express from "express";
export const app = express();
app.get("/health", (req, res) => { res.json({ ok: true }); });
`;

describe("the JavaScript a tsconfig leaves out", () => {
  it("counts the app's own files and no test, tooling, bundle or dependency", () => {
    write({
      ...TYPED,
      "src/orders.js": "",
      "src/panel.jsx": "",
      "src/job.mjs": "",
      "src/orders.test.js": "",
      "src/vendor.min.js": "",
      "vite.config.js": "",
      ".eslintrc.js": "",
      "scripts/release.js": "",
      "node_modules/left-pad/index.js": "",
      "packages/other/package.json": {},
      "packages/other/index.js": "",
    });

    expect(leftOut()).toEqual({
      tsconfig: "tsconfig.json",
      included: 1,
      count: 3,
      example: "src/job.mjs",
    });
  });

  it("has nothing to say when the tsconfig includes the JavaScript", () => {
    write({
      "tsconfig.json": { compilerOptions: { allowJs: true } },
      "src/orders.js": "",
    });

    expect(leftOut()).toBeNull();
  });

  it("doesn't count compiled code, in the output folder or beside its source", () => {
    write({
      "tsconfig.json": { compilerOptions: { outDir: "lib" }, include: ["src"] },
      "package.json": { main: "lib/server.js" },
      "src/server.ts": "export {};",
      "src/server.js": "",
      "src/view.tsx": "export {};",
      "src/view.js": "",
      "lib/server.js": "",
    });

    expect(leftOut()).toBeNull();
  });

  it("finds the output folder of a tsconfig the project's own references", () => {
    write({
      "tsconfig.json": {
        files: [],
        references: [{ path: "./tsconfig.app.json" }],
      },
      "tsconfig.app.json": {
        compilerOptions: { composite: true, outDir: "lib" },
        include: ["src"],
      },
      "src/server.ts": "export {};",
      "lib/server.js": "",
    });

    expect(leftOut()).toBeNull();
  });

  it("still counts files when the output folder is the project itself", () => {
    write({
      ...TYPED,
      "tsconfig.json": { compilerOptions: { outDir: "." } },
      "src/orders.js": "",
    });

    expect(leftOut()?.count).toBe(1);
  });

  it.each([
    ["main", { main: "./app/server" }, "app"],
    ["bin", { bin: { gadgets: "app/server.js" } }, "bin"],
    ["both", { main: "app/server.js", bin: "app/server.js" }, "app"],
    ["exports", { exports: { ".": { require: "./app/server.js" } } }, "app"],
    [
      "a start script",
      { scripts: { "start-it": "node app/server.js" } },
      "app",
    ],
    ["a dev script", { scripts: { dev: "nodemon 'app/server.js' -w" } }, "app"],
  ])(
    "gives the file package.json points to through %s",
    (_how, manifest, entry) => {
      write({
        ...TYPED,
        "package.json": manifest,
        "app/a.js": "",
        "app/server.js": "",
      });

      expect(leftOut()).toMatchObject({
        count: 2,
        example: "app/server.js",
        entry,
      });
    },
  );

  it("takes index.js as the entry of a package without a main", () => {
    write({ ...TYPED, "package.json": {}, "a.js": "", "index.js": "" });

    expect(leftOut()).toMatchObject({ example: "index.js", entry: "app" });
  });

  it("doesn't take a file a build script runs as an entry", () => {
    write({
      ...TYPED,
      "package.json": { scripts: { build: "node pack.js" } },
      "pack.js": "",
    });

    expect(leftOut()).toMatchObject({ count: 1, example: "pack.js" });
    expect(leftOut()).not.toHaveProperty("entry");
  });

  it.each([
    [{ count: 20 }, false],
    [{ count: 21 }, true],
    [{ count: 1, entry: "app" as const }, true],
    [{ count: 1, entry: "bin" as const }, false],
    [{ count: 2, entry: "bin" as const }, true],
    [{ count: 1, entry: "bin" as const, included: 0 }, true],
    [{ count: 1, included: 0 }, true],
  ])("with %o, printing it is %s", (facts, printed) => {
    expect(
      isLeftOutWorthSaying({
        tsconfig: "tsconfig.json",
        included: 5,
        example: "a.js",
        ...facts,
      }),
    ).toBe(printed);
  });
});

async function extractRepo(
  files?: string[],
): Promise<{ stderr: string; output: string }> {
  const output = path.join(repo, "summaries", "code.json");
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const original = process.stderr.write.bind(process.stderr);
  let stderr = "";
  process.stderr.write = ((chunk: string) => {
    stderr += chunk;
    return true;
  }) as typeof process.stderr.write;
  try {
    await extract({
      dir: repo,
      frameworks: ["express"],
      noCache: true,
      output,
      ...(files === undefined ? {} : { files }),
    });
    return { stderr, output };
  } finally {
    process.stderr.write = original;
  }
}

function checkReport(output: string): {
  unread: Array<{ part: { kind: string } }>;
  text: string;
} {
  const report = path.join(repo, "report");
  const options = {
    dir: path.dirname(output),
    allowEmpty: true,
    output: report,
  };
  checkDir({ ...options, json: true });
  const { unread } = JSON.parse(fs.readFileSync(report, "utf8"));
  checkDir(options);
  return { unread, text: fs.readFileSync(report, "utf8") };
}

const SAID =
  "tsconfig.json includes 1 file here and leaves out 1 JavaScript file, server.js, which package.json points to.";
const EXPRESS_APP = {
  "tsconfig.json": {},
  "package.json": {
    name: "gadgets",
    main: "server.js",
    dependencies: { express: "*" },
  },
  "src/app.ts": TYPED_ROUTE,
  "server.js": ROUTE,
};

describe("an extract through a tsconfig that leaves out JavaScript", () => {
  it("says so, records it beside the summaries, and leaves the exit code alone", async () => {
    write(EXPRESS_APP);

    const { stderr, output } = await extractRepo();

    expect(stderr).toContain(SAID);
    expect(stderr).toContain("set `allowJs` in that tsconfig");
    expect(process.exitCode).toBeUndefined();
    expect(partsBeside(output, "javascriptLeftOut")).toEqual([
      expect.objectContaining({
        workspace: "gadgets",
        directory: ".",
        tsconfig: "tsconfig.json",
        count: 1,
        example: "server.js",
        entry: "app",
      }),
    ]);
    expect(checkReport(output).text).toContain(
      "the project root: 1 JavaScript file, server.js, which package.json points to, because tsconfig.json doesn't include it.",
    );
  });

  it.each([
    ["a stray script", {}],
    ["a lone launcher under bin", { bin: "server.js" }],
  ])("keeps %s to the JSON", async (_what, manifest) => {
    write({ ...EXPRESS_APP, "package.json": { name: "gadgets", ...manifest } });

    const { stderr, output } = await extractRepo();
    const { unread, text } = checkReport(output);

    expect(stderr).not.toContain("JavaScript file");
    expect(text).not.toContain("JavaScript file");
    expect(unread.map(({ part }) => part.kind)).toContain("javascriptLeftOut");
  });

  it("doesn't say it for a run given its files by name", async () => {
    write(EXPRESS_APP);

    const { output } = await extractRepo([path.join(repo, "src/app.ts")]);

    expect(partsBeside(output, "javascriptLeftOut")).toEqual([]);
  });

  it("points at the JavaScript, once, when the tsconfig includes nothing", async () => {
    write({ ...EXPRESS_APP, "tsconfig.json": { files: [] } });

    const { stderr } = await extractRepo();

    expect(stderr.match(/doesn't include any file here/g)).toHaveLength(1);
    expect(stderr).toContain(
      "tsconfig.json doesn't include any file here, and leaves out 1 JavaScript file, server.js, which package.json points to.",
    );
    expect(stderr).not.toContain("`include` and `files` patterns");
    expect(process.exitCode).toBe(1);
  });
});

describe("init and a bare check on a tsconfig that leaves out JavaScript", () => {
  it("prints it under the commands and puts it in the JSON", async () => {
    write(EXPRESS_APP);

    const report = withReadableCode(await inspectProject(repo));
    const json = initJson(
      repo,
      [{ directory: ".", label: "gadgets", report }] as Parameters<
        typeof initJson
      >[1],
      [],
    );

    expect(formatInitReport(report)).toContain(SAID);
    expect(json.projects).toEqual([
      expect.objectContaining({
        javascriptLeftOut: {
          tsconfig: "tsconfig.json",
          included: 1,
          count: 1,
          example: "server.js",
          entry: "app",
        },
      }),
    ]);
  });

  it("keeps a stray script out of what init prints", async () => {
    write({
      ...EXPRESS_APP,
      "package.json": { dependencies: { express: "*" } },
    });

    const report = withReadableCode(await inspectProject(repo));

    expect(report.javascriptLeftOut?.count).toBe(1);
    expect(formatInitReport(report)).not.toContain("JavaScript left out");
  });

  it("tells a project whose tsconfig includes nothing how to read its JavaScript", () => {
    write({ ...EXPRESS_APP, "tsconfig.json": { files: [] } });

    const finding = emptyProjectFinding(repo);

    expect(finding.kind).toBe("noPackMatched");
    expect(finding.description).toBe(
      `suss didn't find a file to read in ${repo}. tsconfig.json doesn't include any file here, and leaves out 1 JavaScript file, server.js, which package.json points to. There is nothing to read or compare.`,
    );
    expect(finding.remedy).toContain("set `allowJs` in that tsconfig");
  });

  it("records it for a folder no read in the project covers", async () => {
    write({
      "pyproject.toml":
        '[project]\nname = "gadget-api"\ndependencies = ["fastapi"]\n',
      "main.py":
        'from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get("/gadgets")\ndef gadgets():\n    return []\n',
      "web/tsconfig.json": { files: [] },
      "web/package.json": {
        name: "web",
        main: "server.js",
        dependencies: { express: "*" },
      },
      "web/server.js": ROUTE,
    });
    const out = path.join(repo, "out");
    fs.mkdirSync(out);

    await readProjectInto(repo, out, await declaredReads(repo), {
      quiet: true,
    });

    expect(
      unreadRecordIn(out).filter((part) => part.kind === "javascriptLeftOut"),
    ).toEqual([
      expect.objectContaining({
        workspace: "web",
        directory: "web",
        tsconfig: "web/tsconfig.json",
        included: 0,
        example: "web/server.js",
      }),
    ]);
  }, 120_000);
});
