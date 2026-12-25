// A project written in JavaScript with a tsconfig that includes only its
// typed files. Every command that reads the project reads the JavaScript
// too and says so, and says what the tsconfig keeps it from reading.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { describeJavaScriptRead } from "@suss/behavioral-ir";

import { partsBeside } from "./__fixtures__/unreadNote.js";
import { checkDir } from "./check.js";
import { emptyProjectFinding } from "./checkOutcome.js";
import { extract } from "./extract.js";
import { formatInitReport, inspectProject, withReadableCode } from "./init.js";
import { initJson } from "./initReports.js";
import { javascriptReadLineIn } from "./javascriptLeftOut.js";
import { declaredReads, readProjectInto } from "./projectRead.js";
import { unreadRecordIn } from "./summaryFolder.js";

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

const ROUTE = `const express = require("express");
const app = express();
app.get("/gadgets", (req, res) => res.json([]));
app.listen(3000);
`;
const TYPED_ROUTE = `import express from "express";
export const app = express();
app.get("/health", (req, res) => { res.json({ ok: true }); });
`;

async function extractRepo(files?: string[]): Promise<{
  stderr: string;
  output: string;
  routes: string[];
}> {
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
    return { stderr, output, routes: routesIn(output) };
  } finally {
    process.stderr.write = original;
  }
}

function routesIn(output: string): string[] {
  const text = fs.readFileSync(output, "utf8");
  return ["/gadgets", "/health"].filter((route) => text.includes(`"${route}"`));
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

const READ =
  "suss reads 1 JavaScript file that tsconfig.json doesn't include, server.js, which package.json points to. To leave it out, add the file to the `exclude` in that tsconfig, or set its `allowJs` to false.";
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
const TURNED_OFF = {
  ...EXPRESS_APP,
  "tsconfig.json": { compilerOptions: { allowJs: false } },
};

describe("an extract through a tsconfig that doesn't include the JavaScript", () => {
  it("reads it and says so in one line", async () => {
    write(EXPRESS_APP);

    const { stderr, output, routes } = await extractRepo();

    expect(routes).toEqual(["/gadgets", "/health"]);
    expect(stderr.split("\n").filter((line) => line === READ)).toHaveLength(1);
    expect(partsBeside(output, "javascriptLeftOut")).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  it("reads an app whose tsconfig doesn't include any file", async () => {
    write({ ...EXPRESS_APP, "tsconfig.json": { files: [] } });

    const { stderr, routes } = await extractRepo();

    expect(routes).toEqual(["/gadgets"]);
    expect(stderr).toContain(READ);
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    ["a stray script", {}],
    ["a lone launcher under bin", { bin: "server.js" }],
  ])("keeps %s to the JSON", async (_what, manifest) => {
    write({
      ...EXPRESS_APP,
      "package.json": { name: "gadgets", ...manifest },
      "server.js": 'console.log("seeded");\n',
    });

    const { stderr, output, routes } = await extractRepo();
    const { unread, text } = checkReport(output);

    expect(routes).toEqual(["/health"]);
    expect(stderr).not.toContain("JavaScript file");
    expect(text).not.toContain("JavaScript file");
    expect(unread.map(({ part }) => part.kind)).toContain("javascriptLeftOut");
  });

  it("says it about one file that package.json doesn't point to when the file serves requests", async () => {
    write({ ...EXPRESS_APP, "package.json": { name: "gadgets" } });

    const { stderr, output } = await extractRepo();

    expect(stderr).toContain("leaves out 1 JavaScript file, server.js.");
    expect(partsBeside(output, "javascriptLeftOut")).toEqual([
      expect.objectContaining({
        serves: { pack: "express", file: "server.js" },
      }),
    ]);
  });

  it("reads only the given files for a run that gets them by name", async () => {
    write(EXPRESS_APP);

    const { stderr, output, routes } = await extractRepo([
      path.join(repo, "src/app.ts"),
    ]);

    expect(routes).toEqual(["/health"]);
    expect(stderr).not.toContain("JavaScript file");
    expect(partsBeside(output, "javascriptLeftOut")).toEqual([]);
  });

  it("prints a line that a quiet command can pick out and repeat", () => {
    for (const count of [1, 2_551]) {
      const line = describeJavaScriptRead({
        tsconfig: "tsconfig.json",
        included: 3,
        count,
        example: "src/App.jsx",
      });

      expect(javascriptReadLineIn(`before\n${line}\nafter\n`)).toBe(line);
    }
    expect(javascriptReadLineIn("wrote 3 summaries\n")).toBeUndefined();
  });
});

describe("an extract through a tsconfig that says to leave JavaScript out", () => {
  it.each([
    [
      "allowJs",
      { compilerOptions: { allowJs: false } },
      "because it sets `allowJs` to false. To read JavaScript too, take that out of the tsconfig, or pass `suss extract` another one with -p.",
      "because tsconfig.json sets `allowJs` to false.",
    ],
    [
      "exclude",
      { exclude: ["server.js"] },
      "because its `exclude` matches it. To read JavaScript too, take the files out of that `exclude`, or pass `suss extract` another tsconfig with -p.",
      "because the `exclude` in tsconfig.json matches it.",
    ],
  ])(
    "says so with %s, records it, and leaves the exit code alone",
    async (_what, tsconfig, said, checked) => {
      write({ ...EXPRESS_APP, "tsconfig.json": tsconfig });

      const { stderr, output, routes } = await extractRepo();

      expect(routes).toEqual(["/health"]);
      expect(stderr).toContain(
        `tsconfig.json includes 1 file here and leaves out 1 JavaScript file, server.js, which package.json points to, ${said}`,
      );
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
        `the project root: 1 JavaScript file, server.js, which package.json points to, ${checked}`,
      );
    },
  );

  it("says it for a stray script too", async () => {
    write({ ...TURNED_OFF, "package.json": { name: "gadgets" } });

    const { stderr } = await extractRepo();

    expect(stderr).toContain(
      "leaves out 1 JavaScript file, server.js, because",
    );
  });

  it("says it once when the tsconfig doesn't include any file", async () => {
    write({
      ...EXPRESS_APP,
      "tsconfig.json": { files: [], compilerOptions: { allowJs: false } },
    });

    const { stderr } = await extractRepo();

    expect(stderr.match(/doesn't include any file here/g)).toHaveLength(1);
    expect(stderr).toContain(
      "tsconfig.json doesn't include any file here, and leaves out 1 JavaScript file, server.js, which package.json points to, because it sets `allowJs` to false.",
    );
    expect(stderr).not.toContain("`include` and `files` patterns");
    expect(process.exitCode).toBe(1);
  });
});

describe("init and a bare check on such a project", () => {
  const initOf = async (): Promise<{ text: string; project: unknown }> => {
    const report = withReadableCode(await inspectProject(repo));
    const json = initJson(
      repo,
      [{ directory: ".", label: "gadgets", report }] as Parameters<
        typeof initJson
      >[1],
      [],
    );
    const [project] = json.projects as unknown[];
    return { text: formatInitReport(report), project };
  };
  const SERVER = {
    tsconfig: "tsconfig.json",
    included: 1,
    count: 1,
    example: "server.js",
    entry: "app",
  };

  it("says what an extract reads, and puts it in the JSON", async () => {
    write(EXPRESS_APP);

    const { text, project } = await initOf();

    expect(text).toContain(READ);
    expect(text).not.toContain("JavaScript left out");
    expect(project).toMatchObject({ javascriptRead: SERVER });
    expect(project).not.toHaveProperty("javascriptLeftOut");
  });

  it("says what an extract leaves out, and puts it in the JSON", async () => {
    write(TURNED_OFF);

    const { text, project } = await initOf();

    expect(text).toContain("JavaScript left out");
    expect(project).toMatchObject({
      javascriptLeftOut: { ...SERVER, allowJs: false },
    });
    expect(project).not.toHaveProperty("javascriptRead");
  });

  it("keeps a stray script out of what init prints", async () => {
    write({
      ...EXPRESS_APP,
      "package.json": { dependencies: { express: "*" } },
    });

    const { text, project } = await initOf();

    expect(project).toMatchObject({ javascriptLeftOut: { count: 1 } });
    expect(text).not.toContain("JavaScript");
  });

  it.each([
    ["suggests", {}, ["fetch", "node"]],
    ["doesn't suggest", { allowJs: false }, []],
  ])(
    "%s the packs for a call in the JavaScript, with the options %j",
    async (_says, compilerOptions, expected) => {
      write({
        "tsconfig.json": { compilerOptions, include: ["src/*.ts"] },
        "package.json": { name: "gadgets", main: "client.js" },
        "src/types.ts": "export type Id = string;",
        "client.js": 'fetch("/gadgets").then((res) => res.json());',
      });

      const { suggestions } = withReadableCode(await inspectProject(repo));

      expect(suggestions.map(({ name }) => name)).toEqual(expected);
    },
  );

  it("tells a project that turned it off how to read its JavaScript", () => {
    write({
      ...EXPRESS_APP,
      "tsconfig.json": { files: [], compilerOptions: { allowJs: false } },
    });

    const finding = emptyProjectFinding(repo);

    expect(finding.kind).toBe("noPackMatched");
    expect(finding.description).toBe(
      `suss didn't find a file to read in ${repo}. tsconfig.json doesn't include any file here, and leaves out 1 JavaScript file, server.js, which package.json points to, because it sets \`allowJs\` to false. There is nothing to read or compare.`,
    );
    expect(finding.remedy).toContain("take that out of the tsconfig");
  });

  it("records it for a folder no read in the project covers", async () => {
    write({
      "pyproject.toml":
        '[project]\nname = "gadget-api"\ndependencies = ["fastapi"]\n',
      "main.py":
        'from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get("/gadgets")\ndef gadgets():\n    return []\n',
      "web/tsconfig.json": { files: [], compilerOptions: { allowJs: false } },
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
