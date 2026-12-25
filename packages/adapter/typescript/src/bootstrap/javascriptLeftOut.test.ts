// A project written in JavaScript with a tsconfig that includes only its
// typed files. A run reads the JavaScript too, unless it's a stray script
// or the tsconfig says to leave it out.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openWholeProject } from "./refusedFiles.js";
import { readTsconfig } from "./tsconfigRead.js";

import type { JavaScriptLeftOut } from "@suss/behavioral-ir";
import type { TsconfigRead } from "./tsconfigRead.js";

let repo: string;

beforeEach(() => {
  repo = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-javascript-outside-")),
  );
});

afterEach(() => {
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

const at = (relative: string): string => path.join(repo, relative);

const readRepo = (folder?: string): TsconfigRead =>
  readTsconfig(at("tsconfig.json"), folder);

const listed = ({ fileNames }: TsconfigRead): string[] =>
  fileNames.map((file) => path.relative(repo, file)).sort();

function spelled(files: JavaScriptLeftOut | null): JavaScriptLeftOut | null {
  return files === null
    ? null
    : {
        ...files,
        tsconfig: path.relative(repo, files.tsconfig),
        example: path.relative(repo, files.example),
      };
}

const leftOut = (): JavaScriptLeftOut | null =>
  spelled(readRepo().javascriptOutside.leftOut?.summary ?? null);

/** More of them than a project has stray scripts. */
const manyFiles = (folder: string, count = 21): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `${folder}/page${index}.js`,
      "",
    ]),
  );

/** One long line of code, the way a minifier writes it. */
const BUILT =
  "var a=t=>t.map(n=>n.id);export function r(t){return a(t).length}".repeat(20);

const TYPED = {
  "tsconfig.json": {},
  "src/types.ts": "export type Id = string;",
};

describe("the JavaScript that counts", () => {
  it("is the app's own, and no test, tooling, bundle or dependency", () => {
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

  it("is none when the tsconfig includes it already", () => {
    write({
      "tsconfig.json": { compilerOptions: { allowJs: true } },
      "src/orders.js": "",
    });

    expect(readRepo().javascriptOutside).toEqual({ read: null, leftOut: null });
  });

  it("has no compiled code in it, from the output folder or beside its source", () => {
    write({
      "tsconfig.json": { compilerOptions: { outDir: "lib" }, include: ["src"] },
      "package.json": { main: "lib/server.js" },
      "src/server.ts": "export {};",
      "src/server.js": "",
      "src/view.tsx": "export {};",
      "src/view.js": "",
      "lib/server.js": "",
    });

    expect(readRepo().javascriptOutside).toEqual({ read: null, leftOut: null });
  });

  it("leaves out the output folder of a tsconfig the project's own references", () => {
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

    expect(readRepo().javascriptOutside).toEqual({ read: null, leftOut: null });
  });

  it("is all of it when the output folder is the project itself", () => {
    write({
      ...TYPED,
      "tsconfig.json": { compilerOptions: { outDir: "." } },
      "src/orders.js": "",
    });

    expect(leftOut()?.count).toBe(1);
  });
});

describe("the JavaScript a run reads anyway", () => {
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
    "is what package.json points to through %s, and the files next to it",
    (_how, manifest, entry) => {
      write({
        ...TYPED,
        "package.json": manifest,
        "app/a.js": "",
        "app/server.js": "",
      });

      const read = readRepo();

      expect(spelled(read.javascriptOutside.read?.summary ?? null)).toEqual({
        tsconfig: "tsconfig.json",
        included: 1,
        count: 2,
        example: "app/server.js",
        entry,
      });
      expect(read.javascriptOutside.leftOut).toBeNull();
      expect(listed(read)).toEqual([
        "app/a.js",
        "app/server.js",
        "src/types.ts",
      ]);
      expect(read.options.allowJs).toBe(true);
    },
  );

  it("is index.js in a package without a main", () => {
    write({ ...TYPED, "package.json": {}, "a.js": "", "index.js": "" });

    expect(readRepo().javascriptOutside.read?.summary).toMatchObject({
      example: at("index.js"),
      entry: "app",
    });
  });

  it("isn't a file that only a build script runs", () => {
    write({
      ...TYPED,
      "package.json": { scripts: { build: "node pack.js" } },
      "pack.js": "",
    });

    expect(leftOut()).toEqual({
      tsconfig: "tsconfig.json",
      included: 1,
      count: 1,
      example: "pack.js",
    });
    expect(listed(readRepo())).toEqual(["src/types.ts"]);
    expect(readRepo().options.allowJs).toBeUndefined();
  });

  it("is a single file when the tsconfig doesn't include any", () => {
    write({ "tsconfig.json": { files: [] }, "pack.js": "" });

    expect(listed(readRepo())).toEqual(["pack.js"]);
  });

  it("is in the folder the run was pointed at, below the tsconfig", () => {
    write({
      ...TYPED,
      ...manyFiles("web"),
      ...manyFiles("admin"),
    });

    const files = listed(readRepo(at("web")));

    expect(files.filter((file) => file.startsWith("web/"))).toHaveLength(21);
    expect(files.filter((file) => file.startsWith("admin/"))).toEqual([]);
  });

  it("is in the tsconfig's folder for a run pointed above it", () => {
    write({ "web/tsconfig.json": { files: [] }, "web/a.js": "", "b.js": "" });

    const read = readTsconfig(at("web/tsconfig.json"), repo);

    expect(listed(read)).toEqual(["web/a.js"]);
  });

  it("isn't read when TypeScript can't read the tsconfig", () => {
    write({ "tsconfig.json": "{ not json", ...manyFiles("src") });

    expect(listed(readRepo())).toEqual([]);
    expect(leftOut()?.count).toBe(21);
  });

  it("isn't a file a build tool wrote, whatever its name", () => {
    write({ ...TYPED, ...manyFiles("web"), "web/assets/main-B0rG.js": BUILT });

    const { read, leftOut: other } = readRepo().javascriptOutside;

    expect(read?.files).toHaveLength(21);
    expect(read?.summary.count).toBe(21);
    expect(read?.summary.builtFiles).toEqual({
      count: 1,
      example: at("web/assets/main-B0rG.js"),
    });
    expect(other).toBeNull();
  });

  it("says beside the files it reads that package.json points to a built one", () => {
    write({
      ...TYPED,
      ...manyFiles("web"),
      "package.json": { main: "server.min.js" },
      "server.min.js": BUILT,
      "vendor/chart.min.js": BUILT,
    });

    expect(readRepo().javascriptOutside.read?.summary.builtFiles).toEqual({
      count: 1,
      example: at("server.min.js"),
      entry: "app",
    });
  });

  it("isn't there when a build tool wrote every file", () => {
    write({ ...TYPED, "vendor/charts.js": BUILT, "vendor/chart.min.js": "" });

    expect(readRepo().javascriptOutside).toEqual({ read: null, leftOut: null });
  });

  it.each([
    ["told from its text", { main: "app.js" }, "app.js"],
    ["told from its name", { main: "server.min.js" }, "server.min.js"],
    [
      "run by a start script",
      { scripts: { start: "node ./web/app-bundle.js" } },
      "web/app-bundle.js",
    ],
  ])(
    "is left out with a reason when package.json points to a built file, %s",
    (_told, manifest, file) => {
      write({ ...TYPED, "package.json": manifest, [file]: BUILT });

      expect(readRepo().javascriptOutside.read).toBeNull();
      expect(leftOut()).toEqual({
        tsconfig: "tsconfig.json",
        included: 1,
        count: 1,
        built: 1,
        example: file,
        entry: "app",
      });
    },
  );

  it("doesn't count a bundle in a build folder, or one with its TypeScript beside it", () => {
    write({
      ...TYPED,
      "package.json": { main: "dist/app.min.js", exports: "./src/ui.min.js" },
      "dist/app.min.js": BUILT,
      "src/ui.min.js": BUILT,
      "src/ui.ts": "export {};",
    });

    expect(readRepo().javascriptOutside).toEqual({ read: null, leftOut: null });
  });

  it("is loaded with the rest when a command opens the whole project", () => {
    write({
      "tsconfig.json": { files: [] },
      "app.js": 'export const at = "/orders";',
    });

    const project = openWholeProject(at("tsconfig.json"));
    const [file] = project.getSourceFiles();

    expect(file?.getBaseName()).toBe("app.js");
    // The checker throws on a file the program left out.
    expect(file?.getVariableDeclarationOrThrow("at").getType().getText()).toBe(
      '"/orders"',
    );
  });
});

describe("a tsconfig that says to leave JavaScript out", () => {
  it("leaves out what its exclude matches and reads the rest", () => {
    write({
      "tsconfig.json": { exclude: ["src/old"] },
      "src/types.ts": "",
      ...manyFiles("src/pages"),
      ...manyFiles("src/old", 3),
    });

    expect(readRepo().javascriptOutside.read?.files).toHaveLength(21);
    expect(leftOut()).toEqual({
      tsconfig: "tsconfig.json",
      included: 1,
      count: 3,
      excluded: 3,
      example: "src/old/page0.js",
    });
  });

  it("says how many it excludes when the rest is a stray script", () => {
    write({
      "tsconfig.json": { exclude: ["src/old"] },
      "src/types.ts": "",
      "src/pack.js": "",
      ...manyFiles("src/old", 3),
    });

    expect(readRepo().javascriptOutside.read).toBeNull();
    expect(leftOut()).toMatchObject({ count: 4, excluded: 3 });
  });

  it.each([
    ["a wildcard", { exclude: ["**/*.legacy.js"] }, "src/a.legacy.js"],
    [
      "a path from the config's folder",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: tsconfig syntax.
      { exclude: ["${configDir}/src/old"] },
      "src/old/a.js",
    ],
    [
      "a config it extends",
      { extends: "./base/tsconfig.base.json" },
      "src/old/a.js",
    ],
  ])("follows %s in its exclude", (_what, tsconfig, excluded) => {
    write({
      "base/tsconfig.base.json": { exclude: ["../src/old"] },
      "tsconfig.json": { include: ["src"], ...tsconfig },
      "src/types.ts": "",
      ...manyFiles("src/pages"),
      [excluded]: "",
    });

    expect(leftOut()).toMatchObject({ count: 1, example: excluded });
  });

  it("leaves out all of it with a written allowJs false", () => {
    write({
      "tsconfig.json": { compilerOptions: { allowJs: false } },
      "src/types.ts": "",
      ...manyFiles("src/pages"),
    });

    const read = readRepo();

    expect(listed(read)).toEqual(["src/types.ts"]);
    expect(leftOut()).toMatchObject({ count: 21, allowJs: false });
  });
});
