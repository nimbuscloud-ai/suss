/**
 * ts-morph throws away its program and type checker when a file joins the
 * project, and building them again takes seconds on a large one. A run
 * that does it too often still gives the right summaries, so these look at
 * which files join after the first program was built.
 */

import nodeFs from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// A run from source turns the cache off, and these tests need it on.
vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { TsInvocationRecognizerContext } from "./resolve/invocationEffects.js";

const pack: PatternPack = {
  name: "test-late-files",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["get"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
  // A pack for a library asks where each call comes from, and the store
  // follows the call's import to say.
  invocationRecognizers: [
    (_call, ctx) => {
      const { ops } = ctx as TsInvocationRecognizerContext;
      ops?.calleeImportedAs?.(["library"]);
      return null;
    },
  ],
};

type Files = Readonly<Record<string, string>>;

interface Case {
  readonly files: Files;
  readonly options?: Readonly<Record<string, unknown>>;
  /** Folders node_modules has a link to, by the name of the link. */
  readonly links?: Readonly<Record<string, string>>;
}

/** An installed package, with no types unless `types` has some. */
function installed(name: string, code: string, types?: string): Files {
  const folder = `node_modules/${name}`;
  return {
    [`${folder}/package.json`]: JSON.stringify({
      name,
      version: "1.0.0",
      main: "index.js",
      ...(types === undefined ? {} : { types: "index.d.ts" }),
    }),
    [`${folder}/index.js`]: code,
    ...(types === undefined ? {} : { [`${folder}/index.d.ts`]: types }),
  };
}

const EDITED = "src/check.ts";

/** The edit is in a file the handler calls, so a cached run reads the handler again with the imports it stored. */
const handler = (importing: string, call = "load(id)"): Files => ({
  "src/orders.ts": `import { check } from "./check";\n${importing}\nexport function get(id: string) {\n  check(id);\n  return ${call};\n}\n`,
  [EDITED]:
    "export function check(id: string) {\n  if (!id) {\n    throw new RangeError(id);\n  }\n}\n",
});

const LOAD_JS = "exports.load = (id) => ({ id });";
const LOAD_TYPES = "export declare function load(id: string): { id: string };";
const ALLOW_JS = { allowJs: true, noImplicitAny: false };

const CASES: Readonly<Record<string, Case>> = {
  "a project file it requires": {
    options: ALLOW_JS,
    files: {
      ...handler('const { load } = require("../lib/load");'),
      "lib/load.js": "module.exports = { load: (id) => ({ id }) };",
    },
  },
  "a package without types": {
    options: ALLOW_JS,
    files: {
      ...handler('import { load } from "untyped";'),
      ...installed("untyped", LOAD_JS),
    },
  },
  "two packages without types": {
    options: ALLOW_JS,
    files: {
      ...handler(
        'import { load } from "untyped";\nimport { load as other } from "plain";',
        "[load(id), other(id)]",
      ),
      ...installed("untyped", LOAD_JS),
      ...installed("plain", LOAD_JS),
    },
  },
  "a package with the same name as one of Node's modules": {
    options: ALLOW_JS,
    files: {
      ...handler('import { load } from "typed";'),
      ...installed("typed", LOAD_JS, 'export { load } from "events";'),
      ...installed("events", LOAD_JS),
    },
  },
  "a package a TypeScript file requires": {
    files: {
      ...handler('const { load } = require("typed");'),
      ...installed("typed", LOAD_JS, LOAD_TYPES),
    },
  },
  "a package loaded through createRequire": {
    files: {
      ...handler(
        'import { createRequire } from "node:module";\nconst from = createRequire(import.meta.url);\nconst { load } = from("typed");',
      ),
      ...installed("typed", LOAD_JS, LOAD_TYPES),
    },
  },
  "a sibling package through its built declarations": {
    links: { "@orders/tools": "packages/tools" },
    files: {
      ...handler('import { load } from "@orders/tools";'),
      "packages/tools/package.json": JSON.stringify({
        name: "@orders/tools",
        types: "dist/index.d.ts",
      }),
      "packages/tools/dist/index.d.ts": 'export { load } from "./load";',
      "packages/tools/dist/load.d.ts": LOAD_TYPES,
      "packages/tools/src/index.ts": 'export { load } from "./load";',
      "packages/tools/src/load.ts":
        "export function load(id: string) {\n  return { id };\n}\n",
    },
  },
  "a declaration written by hand in a sibling package": {
    links: { "@orders/types": "packages/types" },
    files: {
      ...handler('import { load } from "@orders/types/load";'),
      "packages/types/package.json": JSON.stringify({
        name: "@orders/types",
        main: "index.ts",
      }),
      "packages/types/index.ts": "export const version = 1;",
      "packages/types/load.d.ts": LOAD_TYPES,
    },
  },
  "a declaration written by hand beside a sibling package's JavaScript": {
    links: { "@orders/tools": "packages/tools" },
    options: ALLOW_JS,
    files: {
      ...handler('import { load } from "@orders/tools";'),
      "packages/tools/package.json": JSON.stringify({
        name: "@orders/tools",
        types: "index.d.ts",
        main: "index.js",
      }),
      "packages/tools/index.d.ts": LOAD_TYPES,
      "packages/tools/index.js": LOAD_JS,
    },
  },
  "a declaration written by hand that a sibling package's built entry exports":
    {
      links: { "@orders/tools": "packages/tools" },
      files: {
        ...handler('import { load } from "@orders/tools";'),
        "packages/tools/package.json": JSON.stringify({
          name: "@orders/tools",
          types: "dist/index.d.ts",
        }),
        "packages/tools/dist/index.d.ts":
          'export { load } from "../types/load";',
        "packages/tools/types/load.d.ts": LOAD_TYPES,
        "packages/tools/src/index.ts": 'export { load } from "./load";',
        "packages/tools/src/load.ts":
          "export function load(id: string) {\n  return { id };\n}\n",
      },
    },
};

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await Promise.all(
    tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function projectOf({ files, options, links }: Case): Promise<string> {
  const dir = nodeFs.realpathSync(
    await fs.mkdtemp(path.join(os.tmpdir(), "suss-late-files-")),
  );
  tempDirs.push(dir);
  const all: Files = {
    "package.json": JSON.stringify({ name: "orders" }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "bundler",
        strict: true,
        types: [],
        ...options,
      },
      include: ["src"],
    }),
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) {
    const file = path.join(dir, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  }
  for (const [name, to] of Object.entries(links ?? {})) {
    const link = path.join(dir, "node_modules", name);
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(path.join(dir, to), link);
  }
  return dir;
}

/** Whether ts-morph has a program it would lose if a file joined. */
function hasProgram(project: Project): boolean {
  const { program } = (
    project as unknown as {
      _context: { program: { _isCompilerProgramCreated(): boolean } };
    }
  )._context;
  return program._isCompilerProgramCreated();
}

/** The list it returns grows with each file that costs a program. */
function watchLateFiles(): string[] {
  const late: string[] = [];
  for (const method of [
    "addSourceFileAtPath",
    "addSourceFileAtPathIfExists",
  ] as const) {
    const original = Project.prototype[method];
    vi.spyOn(Project.prototype, method).mockImplementation(function (
      this: Project,
      filePath: string,
    ) {
      const built = hasProgram(this);
      const file = original.call(this, filePath);
      if (built && !hasProgram(this) && file !== undefined) {
        late.push(file.getFilePath());
      }
      return file as never;
    });
  }
  return late;
}

/** What a new adapter says, as a process started for one run would. */
async function run(
  dir: string,
  cacheDir: string | null,
  diagnostics: CacheDiagnostic[] = [],
): Promise<unknown> {
  vi.resetModules();
  const { createTypeScriptAdapter } = await import("./adapter.js");
  const summaries = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(dir, "tsconfig.json"),
    frameworks: [pack],
    cacheDir,
    onCacheDiagnostic: (one) => diagnostics.push(one),
  }).extractAll();
  return JSON.parse(JSON.stringify(summaries));
}

describe("a run that follows a call into", () => {
  it.each(Object.entries(CASES))(
    "%s adds no file after the first program, and says the same with a cache",
    async (_name, one) => {
      const dir = await projectOf(one);
      const cacheDir = path.join(dir, ".suss", "cache");
      const diagnostics: CacheDiagnostic[] = [];
      const late = watchLateFiles();

      await run(dir, cacheDir, diagnostics);
      await fs.appendFile(path.join(dir, EDITED), "export const edited = 1;\n");
      const cached = await run(dir, cacheDir, diagnostics);
      const cold = await run(dir, null);

      expect(late.map((file) => path.relative(dir, file))).toEqual([]);
      expect(diagnostics.at(-1)?.kind).toBe("partial");
      expect(cached).toEqual(cold);
      expect(JSON.stringify(cold)).toContain('"load"');
    },
  );
});
