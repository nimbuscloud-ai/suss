/**
 * After a file or a caller comes or goes, a cached run has to say what a run
 * with an empty cache says. The import in question is two files below the
 * handler, because a result one step away is read again for other reasons.
 */

import nodeFs from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

// A run from source turns the cache off, and these tests need it on.
vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { CacheDiagnostic, PatternPack } from "@suss/extractor";

const pack: PatternPack = {
  name: "test-cached-imports",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["get"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(
    tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

const readSize = (least: number) =>
  [
    "export function readSize(name: string) {",
    `  if (name.length < ${least}) {`,
    "    throw new RangeError(name);",
    "  }",
    "  return Number(name);",
    "}",
    "",
  ].join("\n");

const READ_SIZE_JS = readSize(9).replace("name: string", "name");

const pagesWith = (importing: string) =>
  [
    importing,
    "export function firstPage() {",
    '  return readSize("SIZE") + 1;',
    "}",
    "export function nextPage() {",
    '  return readSize("SIZE") + 2;',
    "}",
    "",
  ].join("\n");

const HANDLER = [
  'import { firstPage, nextPage } from "./pages";',
  "export function get(id: string) {",
  "  firstPage();",
  "  return nextPage();",
  "}",
  "",
].join("\n");

const FROM_SIZES = 'import { readSize } from "./sizes";';

type Files = Readonly<Record<string, string>>;

/** One change to the project: files written, then files removed. */
interface Step {
  readonly write?: Files;
  readonly remove?: readonly string[];
}

/** A project whose `sizes` is `importing`'s, and the changes made to it in turn. */
interface Case {
  readonly importing: string;
  readonly files?: Files;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly links?: Readonly<Record<string, string>>;
  /** Set when suss doesn't follow this import, so a cold run's summaries may not change. */
  readonly notFollowed?: true;
  readonly steps: readonly Step[];
}

async function change(dir: string, step: Step): Promise<void> {
  for (const [rel, text] of Object.entries(step.write ?? {})) {
    const file = path.join(dir, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  }
  for (const rel of step.remove ?? []) {
    await fs.rm(path.join(dir, rel));
  }
}

async function projectOf(one: Case): Promise<string> {
  const dir = nodeFs.realpathSync(
    await fs.mkdtemp(path.join(os.tmpdir(), "suss-cached-imports-")),
  );
  tempDirs.push(dir);
  await change(dir, {
    write: {
      "package.json": JSON.stringify({ name: "orders" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ES2022",
          moduleResolution: "bundler",
          jsx: "preserve",
          strict: true,
          ...one.options,
        },
        include: ["src", "packages/*/src"],
      }),
      "src/orders.ts": HANDLER,
      "src/pages.ts": pagesWith(one.importing),
      ...one.files,
    },
  });
  for (const [link, target] of Object.entries(one.links ?? {})) {
    await fs.mkdir(path.dirname(path.join(dir, link)), { recursive: true });
    await fs.symlink(path.join(dir, target), path.join(dir, link));
  }
  return dir;
}

/** What a new adapter says, as a process started for one run would. */
async function run(
  dir: string,
  cacheDir: string | null,
  diagnostics: CacheDiagnostic[] = [],
): Promise<string> {
  vi.resetModules();
  const { createTypeScriptAdapter } = await import("./adapter.js");
  const adapter = createTypeScriptAdapter({
    tsConfigFilePath: path.join(dir, "tsconfig.json"),
    frameworks: [pack],
    cacheDir,
    onCacheDiagnostic: (one) => diagnostics.push(one),
  });
  return JSON.stringify(await adapter.extractAll());
}

const ADDS_SIZES: readonly Step[] = [
  { write: { "src/sizes.ts": readSize(1) } },
  { remove: ["src/sizes.ts"] },
];

const DECLARES_READ_SIZE =
  "export declare function readSize(name: string): number;\n";
const PASSES_ON_READ_SIZE = 'export { readSize } from "./read";\n';
const toolsManifest = (types: string) =>
  JSON.stringify({ name: "@acme/tools", types });

/**
 * A sibling package the project gets `readSize` from through an entry with
 * no source. The `sizes` entry can lead to the source, once its built file
 * and its source are both there. The package's own handler calls the source
 * too, which gives it a summary to link to.
 */
const TWO_ENTRIES: Files = {
  "packages/tools/package.json": JSON.stringify({
    name: "@acme/tools",
    exports: { ".": "./dist/main.d.ts", "./sizes": "./dist/sizes.d.ts" },
  }),
  "packages/tools/dist/main.d.ts": PASSES_ON_READ_SIZE,
  "packages/tools/dist/read.d.ts": DECLARES_READ_SIZE,
  "packages/tools/src/server.ts":
    'import { readSize } from "./sizes";\nexport const get = (id: string) => readSize(id);\n',
};
const LINKS_TOOLS = { "node_modules/@acme/tools": "packages/tools" };

const CASES: Record<string, Case> = {
  "the built file of an entry in a sibling package": {
    importing: 'import { readSize } from "@acme/tools";',
    files: { ...TWO_ENTRIES, "packages/tools/src/sizes.ts": readSize(1) },
    links: LINKS_TOOLS,
    steps: [
      { write: { "packages/tools/dist/sizes.d.ts": PASSES_ON_READ_SIZE } },
      { remove: ["packages/tools/dist/sizes.d.ts"] },
    ],
  },
  "the source of an entry in a sibling package": {
    importing: 'import { readSize } from "@acme/tools";',
    files: {
      ...TWO_ENTRIES,
      "packages/tools/dist/sizes.d.ts": PASSES_ON_READ_SIZE,
    },
    links: LINKS_TOOLS,
    steps: [
      { write: { "packages/tools/src/sizes.ts": readSize(1) } },
      { remove: ["packages/tools/src/sizes.ts"] },
    ],
  },
  "a sibling's package.json that points at its source or its built files": {
    importing: 'import { readSize } from "../packages/tools/dist/read";',
    files: {
      ...TWO_ENTRIES,
      "packages/tools/package.json": toolsManifest("src/sizes.ts"),
      "packages/tools/dist/sizes.d.ts": PASSES_ON_READ_SIZE,
      "packages/tools/src/sizes.ts": readSize(1),
    },
    steps: [
      {
        write: {
          "packages/tools/package.json": toolsManifest("dist/sizes.d.ts"),
        },
      },
      {
        write: { "packages/tools/package.json": toolsManifest("src/sizes.ts") },
      },
    ],
  },
  "sizes.ts": { importing: FROM_SIZES, steps: ADDS_SIZES },
  "sizes.tsx": {
    importing: FROM_SIZES,
    steps: [
      { write: { "src/sizes.tsx": readSize(1) } },
      { remove: ["src/sizes.tsx"] },
    ],
  },
  "sizes/index.ts": {
    importing: FROM_SIZES,
    steps: [
      { write: { "src/sizes/index.ts": readSize(1) } },
      { remove: ["src/sizes/index.ts"] },
    ],
  },
  "sizes.d.ts, and then sizes.ts beside it": {
    importing: FROM_SIZES,
    steps: [
      {
        write: {
          "src/sizes.d.ts":
            "export declare function readSize(name: string): 1 | 2;\n",
        },
      },
      { write: { "src/sizes.ts": readSize(1) } },
      { remove: ["src/sizes.ts"] },
    ],
  },
  "a file a tsconfig path alias points at": {
    importing: 'import { readSize } from "@/sizes";',
    options: { paths: { "@/*": ["./src/*"] } },
    steps: ADDS_SIZES,
  },
  "a file baseUrl points at": {
    importing: 'import { readSize } from "sizes";',
    options: { baseUrl: "src" },
    steps: ADDS_SIZES,
  },
  "the source of a workspace package": {
    importing: 'import { readSize } from "@acme/sizes";',
    files: {
      "packages/sizes/package.json": JSON.stringify({
        name: "@acme/sizes",
        main: "src/index.ts",
      }),
    },
    links: { "node_modules/@acme/sizes": "packages/sizes" },
    steps: [
      { write: { "packages/sizes/src/index.ts": readSize(1) } },
      { remove: ["packages/sizes/src/index.ts"] },
    ],
  },
  "a file a barrel re-exports": {
    importing: 'import { readSize } from "./all";',
    files: { "src/all.ts": 'export * from "./sizes";\n' },
    steps: ADDS_SIZES,
  },
  "a file a barrel of a barrel re-exports": {
    importing: 'import { readSize } from "./all";',
    files: {
      "src/all.ts": 'export * from "./some";\n',
      "src/some.ts": 'export { readSize } from "./sizes";\n',
    },
    steps: ADDS_SIZES,
  },
  "a file loaded with require": {
    importing: 'const { readSize } = require("./sizes");',
    steps: ADDS_SIZES,
  },
  "a file loaded with a require the project declares": {
    importing:
      'declare const require: any;\nconst { readSize } = require("./sizes");',
    notFollowed: true,
    steps: ADDS_SIZES,
  },
  "a file re-exported under a name": {
    importing: 'import { all } from "./all";\nconst readSize = all.readSize;',
    files: { "src/all.ts": 'export * as all from "./sizes";\n' },
    steps: ADDS_SIZES,
  },
  "a file imported after a regex with one backtick": {
    importing: `const tick = /\`/;\n${FROM_SIZES}`,
    steps: ADDS_SIZES,
  },
  "a file loaded with import = require": {
    importing:
      'import sizes = require("./sizes");\nconst readSize = sizes.readSize;',
    options: { module: "CommonJS", moduleResolution: "node" },
    steps: ADDS_SIZES,
  },
  "a file loaded with import()": {
    importing:
      'const loaded = import(\n  "./sizes"\n);\nconst readSize = (name: string) => loaded.then((one) => one.readSize(name)) as any;',
    steps: ADDS_SIZES,
  },
  "sizes.ts, which wins over sizes.js": {
    importing: FROM_SIZES,
    files: { "src/sizes.js": READ_SIZE_JS },
    options: { allowJs: true },
    steps: ADDS_SIZES,
  },
  "sizes.ts, which wins over sizes/index.ts": {
    importing: FROM_SIZES,
    files: { "src/sizes/index.ts": readSize(9) },
    steps: ADDS_SIZES,
  },
  "sizes.ts for an import written sizes.js": {
    importing: 'import { readSize } from "./sizes.js";',
    steps: ADDS_SIZES,
  },
  "a directory in place of a file with the same name": {
    importing: FROM_SIZES,
    files: { "src/sizes.ts": readSize(1) },
    steps: [
      {
        write: { "src/sizes/index.ts": readSize(9) },
        remove: ["src/sizes.ts"],
      },
      {
        write: { "src/sizes.ts": readSize(1) },
        remove: ["src/sizes/index.ts"],
      },
    ],
  },
};

const NO_CALL = "export const other = 1;\n";
const LOAD = [
  "function load(key: string) {",
  "  if (!key) {",
  "    throw new RangeError(key);",
  "  }",
  "  return key;",
  "}",
  "",
].join("\n");
const EXPORTED_LOAD = `export ${LOAD}`;
const LOAD_FROM_LIBRARY =
  'import { memo } from "memo";\nexport const load = memo((key: string) => key);\n';
const RUNS_ON_A_SUBCLASS = [
  "class Slow {",
  "  go() {",
  "    return this.start(load);",
  "  }",
  "  start(run: any) {",
  '    return run("a");',
  "  }",
  "}",
  "export class Fast extends Slow {",
  "  start(run: any) {",
  '    return run("b");',
  "  }",
  "}",
  "",
].join("\n");
const RUNS_ITS_ARGUMENT =
  "export function get(run: any) {\n  return run('a');\n}\n";

/** A handler, and a caller in `src/late.ts` that changes what the handler does. */
const CALLERS: Record<string, { files: Files; caller: string }> = {
  "a function passed to the handler": {
    files: { "src/orders.ts": RUNS_ITS_ARGUMENT },
    caller: `import { get } from "./orders";\n${LOAD}get(load);\n`,
  },
  "a function passed through a barrel": {
    files: {
      "src/orders.ts": RUNS_ITS_ARGUMENT,
      "src/all.ts": 'export * from "./orders";\n',
    },
    caller: `import { get } from "./all";\n${LOAD}get(load);\n`,
  },
  "a function passed through a file re-exported under a name": {
    files: {
      "src/orders.ts": RUNS_ITS_ARGUMENT,
      "src/all.ts": 'export * as orders from "./orders";\n',
    },
    caller: `import { orders } from "./all";\n${LOAD}orders.get(load);\n`,
  },
  "a function passed by a file with a backtick in a regex": {
    files: { "src/orders.ts": RUNS_ITS_ARGUMENT },
    caller: `const tick = /\`/;\nimport { get } from "./orders";\n${LOAD}get(load);\n`,
  },
  "a class constructed with a function": {
    files: {
      "src/orders.ts":
        'import type { Kept } from "./kept";\nexport function get(kept: Kept) {\n  return kept.go();\n}\n',
      "src/kept.ts":
        "export class Kept {\n  run: any;\n  constructor(run: any) {\n    this.run = run;\n  }\n  go() {\n    return this.run('a');\n  }\n}\n",
    },
    caller: `import { Kept } from "./kept";\n${LOAD}new Kept(load).go();\n`,
  },
  "a function added to a table": {
    files: {
      "src/orders.ts":
        'import { runOne } from "./table";\nexport function get(id: string) {\n  return runOne(id);\n}\n',
      "src/table.ts":
        "const table: Record<string, any> = {};\nexport function add(name: string, run: any) {\n  table[name] = run;\n}\nexport function runOne(name: string) {\n  return table[name]('a');\n}\n",
    },
    caller: `import { add } from "./table";\n${LOAD}add("x", load);\n`,
  },
};

/** Without the summaries of the files the steps write, so a change is a change to the handler's side. */
function besideTheCaller(summaries: string): unknown[] {
  return (JSON.parse(summaries) as { location: { file: string } }[]).filter(
    (one) => !/(late|new|all)\.ts$/.test(one.location.file),
  );
}

/** Runs with a cache after each step, and expects what a run without one says. Each step has to change the answer. */
async function agreesAfter(dir: string, steps: readonly Step[]): Promise<void> {
  const cacheDir = path.join(dir, ".suss", "cache");
  let before = await run(dir, cacheDir);
  for (const step of steps) {
    await change(dir, step);
    const cached = await run(dir, cacheDir);
    const cold = await run(dir, null);

    expect(besideTheCaller(cold)).not.toEqual(besideTheCaller(before));
    expect(JSON.parse(cached)).toEqual(JSON.parse(cold));
    before = cold;
  }
}

describe("a cached run after an import starts to lead somewhere else", () => {
  it.each(Object.entries(CASES))(
    "agrees with a run on an empty cache about %s",
    async (_name, one) => {
      const dir = await projectOf(one);
      const cacheDir = path.join(dir, ".suss", "cache");
      const diagnostics: CacheDiagnostic[] = [];
      let before = await run(dir, cacheDir, diagnostics);

      for (const step of one.steps) {
        await change(dir, step);
        const cached = await run(dir, cacheDir, diagnostics);
        const cold = await run(dir, null);

        expect(cold !== before || one.notFollowed === true).toBe(true);
        expect(JSON.parse(cached)).toEqual(JSON.parse(cold));
        expect(diagnostics.at(-1)?.kind).toBe("partial");
        before = cold;
      }
    },
  );

  it.each(Object.entries(CALLERS))(
    "agrees with a run on an empty cache about %s, as the caller comes and goes",
    async (_name, { files, caller }) => {
      const callerFirst = await projectOf({
        importing: FROM_SIZES,
        files: { ...files, "src/late.ts": caller },
        steps: [],
      });
      const callerLast = await projectOf({
        importing: FROM_SIZES,
        files: { ...files, "src/late.ts": NO_CALL },
        steps: [],
      });
      const drops = { write: { "src/late.ts": NO_CALL } };
      const adds = { write: { "src/late.ts": caller } };

      await agreesAfter(callerFirst, [
        drops,
        { write: { "src/new.ts": caller } },
        { remove: ["src/new.ts"] },
      ]);
      await agreesAfter(callerLast, [adds, drops]);
    },
  );

  it.each([
    ["starts", [LOAD_FROM_LIBRARY, EXPORTED_LOAD, LOAD_FROM_LIBRARY]],
    ["stops", [EXPORTED_LOAD, LOAD_FROM_LIBRARY, EXPORTED_LOAD]],
  ])(
    "notices when what a caller passes %s being a project function in a third file",
    async (_name, [first = "", ...edits]) => {
      const dir = await projectOf({
        importing: FROM_SIZES,
        files: {
          "src/orders.ts": RUNS_ITS_ARGUMENT,
          "src/loads.ts": first,
          "src/late.ts":
            'import { get } from "./orders";\nimport { load } from "./loads";\nget(load);\n',
        },
        steps: [],
      });

      await agreesAfter(
        dir,
        edits.map((text) => ({ write: { "src/loads.ts": text } })),
      );
    },
  );

  it("keeps what a method passes on a subclass, in a file it doesn't read again", async () => {
    const dir = await projectOf({
      importing: FROM_SIZES,
      files: {
        "src/orders.ts":
          'import { Fast } from "./runs";\nexport function get() {\n  return new Fast().go();\n}\n',
        "src/runs.ts": `${LOAD}${RUNS_ON_A_SUBCLASS}`,
        "src/late.ts": NO_CALL,
      },
      steps: [],
    });
    const cacheDir = path.join(dir, ".suss", "cache");
    const diagnostics: CacheDiagnostic[] = [];
    const before = await run(dir, cacheDir);
    await change(dir, {
      write: { "src/late.ts": "export const other = 2;\n" },
    });

    const cached = await run(dir, cacheDir, diagnostics);

    expect(before).toContain('"receiverClass"');
    expect(JSON.parse(cached)).toEqual(JSON.parse(await run(dir, null)));
    expect(diagnostics.at(-1)?.partial?.rootsReextracted).toBe(1);
  });

  it("notices a caller whose import starts to lead to another file", async () => {
    const dir = await projectOf({
      importing: FROM_SIZES,
      files: {
        "src/orders.ts": RUNS_ITS_ARGUMENT,
        "src/all/index.ts": 'export * from "../orders";\n',
        "src/late.ts": `import { get } from "./all";\n${LOAD}get(load);\n`,
      },
      steps: [],
    });

    await agreesAfter(dir, [
      { write: { "src/all.ts": "export function get(run: any) {}\n" } },
      { remove: ["src/all.ts"] },
    ]);
  });

  it("leaves a function alone when the edited file can't reach it", async () => {
    const dir = await projectOf({
      importing: FROM_SIZES,
      files: { "src/orders.ts": RUNS_ITS_ARGUMENT, "src/late.ts": NO_CALL },
      steps: [],
    });
    const cacheDir = path.join(dir, ".suss", "cache");
    const diagnostics: CacheDiagnostic[] = [];
    await run(dir, cacheDir);
    await change(dir, {
      write: { "src/late.ts": "export const other = 2;\n" },
    });

    await run(dir, cacheDir, diagnostics);

    expect(diagnostics.at(-1)?.partial?.rootsReextracted).toBe(1);
  });

  it("reads nothing again for a file no import was looking for", async () => {
    const dir = await projectOf({ importing: FROM_SIZES, steps: [] });
    const cacheDir = path.join(dir, ".suss", "cache");
    const diagnostics: CacheDiagnostic[] = [];
    await run(dir, cacheDir);
    await change(dir, {
      write: { "src/colors.ts": "export const red = 1;\n" },
    });

    const cached = await run(dir, cacheDir, diagnostics);

    expect(cached).toBe(await run(dir, null));
    expect(diagnostics.at(-1)?.partial?.rootsReextracted).toBe(1);
  });
});
