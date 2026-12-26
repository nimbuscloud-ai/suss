/**
 * What a run could not read is reported on every run: one that reads
 * every file, one the cache serves whole, and one that reads only what
 * changed, which says what a full run would. A run from source declines
 * to cache, so `./version.js` is mocked here to let a cache directory
 * through.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { Node } from "ts-morph";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

/** The function of `b.ts` that suss throws on, while it reads the body or looks for the calls in it. */
const bug = vi.hoisted(() => ({
  on: null as { name: string; missing: "body" | "calls" } | null,
}));

vi.mock("./walk/descent.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./walk/descent.js")>();
  const READER = { body: "invocationEffects", calls: "reachableClosure" };
  const forEachInUnitBodyOfKinds: typeof actual.forEachInUnitBodyOfKinds = (
    root,
    ...rest
  ) => {
    if (
      bug.on !== null &&
      !Node.isSourceFile(root) &&
      root.getSourceFile().getBaseName() === "b.ts" &&
      new RegExp(`^(export )?function ${bug.on.name}\\(`).test(
        root.getText(),
      ) &&
      new Error().stack?.includes(READER[bug.on.missing])
    ) {
      throw new TypeError("cannot read this function\nmore");
    }
    actual.forEachInUnitBodyOfKinds(root, ...rest);
  };
  return { ...actual, forEachInUnitBodyOfKinds };
});

import { httpRouteDiscovery, wrapperDiscovery } from "@suss/extractor";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type {
  CacheDiagnostic,
  ExtractionReport,
  PatternPack,
  RunUnread,
} from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "./adapter.js";

/** Loaded again, so it picks up the mock above whichever file ran first. */
async function adapterModuleWithCacheOn(): Promise<
  typeof import("./adapter.js")
> {
  vi.resetModules();
  return await import("./adapter.js");
}

const HANDLERS: PatternPack = {
  name: "handlers",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["handler"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

const CRUD: PatternPack = {
  ...HANDLERS,
  name: "crud",
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationTemplate",
        helperName: "registerCrud",
        registrations: [
          { method: "get", pathTemplate: "/{1}", handlerArg: "{2}.list" },
        ],
      },
    },
  ],
};

const REGISTERS = `
function registerCrud(_app: unknown, _name: string, _handlers: { list(): void }) {}
registerCrud({}, "orders", { list() {} });
`;

/** A handler whose second line calls a function of this name in the same file. */
const handlerCalling = (name: string): string =>
  `export function handler(): number {\n  return ${name}();\n}\nfunction ${name}(): number {\n  return 1;\n}\n`;

const CALLS_HELPER = handlerCalling("total");

let dir: string;
let file: (name: string) => string;

function startProject(at: string): void {
  fs.mkdirSync(path.join(at, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(at, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, noLib: true },
      include: ["src"],
    }),
  );
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-ts-un-")));
  file = (name) => path.join(dir, "src", name);
  startProject(dir);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Run {
  summaries: BehavioralSummary[];
  unread: RunUnread;
  kind: CacheDiagnostic["kind"];
  /** How many files a partial run read again. */
  readAgain: number | undefined;
  /** Left out of a run the cache serves whole. */
  report: ExtractionReport | undefined;
}

/** Every run here shares this, as the runs of one server do. */
let createTypeScriptAdapter: typeof createAdapter;

beforeAll(async () => {
  ({ createTypeScriptAdapter } = await adapterModuleWithCacheOn());
});

async function run(
  packs: PatternPack[],
  { cached = true, project = dir, skipFailedFiles = true } = {},
): Promise<Run> {
  const reported: RunUnread[] = [];
  const diagnostics: CacheDiagnostic[] = [];
  const reports: ExtractionReport[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  let summaries: BehavioralSummary[];
  try {
    summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(project, "tsconfig.json"),
      projectRoot: project,
      frameworks: packs,
      skipFailedFiles,
      cacheDir: cached ? path.join(project, ".suss", "cache") : null,
      onRunUnread: (unread) => reported.push(unread),
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      onExtractionReport: (report) => reports.push(report),
    }).extractAll();
  } finally {
    noise.mockRestore();
  }
  expect(reported).toHaveLength(1);
  return {
    summaries,
    unread: reported[0] as RunUnread,
    kind: diagnostics.at(-1)?.kind ?? "miss",
    readAgain: diagnostics.at(-1)?.partial?.rootsReextracted,
    report: reports[0],
  };
}

/** A run over the cache, checked against a run without one. */
async function checkedRun(packs: PatternPack[]): Promise<Run> {
  const cached = await run(packs);
  const full = await run(packs, { cached: false });
  expect(cached.unread).toEqual(full.unread);
  expect(cached.summaries).toEqual(full.summaries);
  return cached;
}

/** The same for a run over the cache that reuses some files and reads the rest again. */
async function partialRun(packs: PatternPack[]): Promise<Run> {
  const partial = await checkedRun(packs);
  expect(partial.kind).toBe("partial");
  return partial;
}

/** What a hook makes of a call it can read, which the summary then shows. */
const readEffect = (name: string): Effect => ({
  type: "interaction",
  binding: {
    transport: "process-env",
    semantics: {
      name: "runtime-config",
      deploymentTarget: "container",
      instanceName: "probe",
    },
    recognition: "breaks",
  },
  callee: name,
  interaction: { class: "config-read", name, defaulted: false },
});

describe("a handler that calls a function a CommonJS file requires", () => {
  const total = (from: string): string =>
    `function total() {\n  return "${from}";\n}\nmodule.exports = { total };\n`;
  const compat = (lines: string): string =>
    `${lines}\nmodule.exports = { total };\n`;
  const ONE = compat('const sub = require("./sub");\nconst total = sub.total;');
  const EITHER = compat(
    'let total = require("./sub").total;\nif (process.env.FAST) {\n  total = require("./third").total;\n}',
  );

  const whereTotalGoes = (found: Run): string[] =>
    found.summaries.flatMap((one) =>
      one.identity.name === "total"
        ? [path.basename(one.location.file)]
        : one.gaps.map((gap) => gap.description),
    );

  // Each edit is undone afterwards, so both directions replay.
  it("is read again once that file has two sources for it, and again once it has one", async () => {
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { allowJs: true, noLib: true },
        include: ["src"],
      }),
    );
    fs.writeFileSync(file("sub.js"), total("sub"));
    fs.writeFileSync(file("third.js"), total("third"));
    fs.writeFileSync(file("compat.js"), ONE);
    fs.writeFileSync(
      file("caller.js"),
      'const { total } = require("./compat");\nexport function handler() {\n  return total();\n}\n',
    );
    expect(whereTotalGoes(await run([HANDLERS]))).toEqual(["sub.js"]);

    fs.writeFileSync(file("compat.js"), EITHER);
    expect(whereTotalGoes(await partialRun([HANDLERS]))).toEqual([
      expect.stringContaining("more than one possible source"),
    ]);

    fs.writeFileSync(file("compat.js"), ONE);
    expect(whereTotalGoes(await partialRun([HANDLERS]))).toEqual(["sub.js"]);
  });

  // No import joins these files, so only what the facts read says which
  // edit a cached summary depends on.
  it("is read again in TypeScript, where only the facts follow the require", async () => {
    const exported = "export function total() {\n  return 1;\n}\n";
    fs.writeFileSync(file("sub.ts"), exported);
    fs.writeFileSync(file("third.ts"), exported);
    fs.writeFileSync(file("compat.ts"), ONE);
    fs.writeFileSync(
      file("caller.ts"),
      'const m = require("./compat");\nexport function handler() {\n  return m.total();\n}\n',
    );
    expect(whereTotalGoes(await run([HANDLERS]))).toEqual(["sub.ts"]);

    fs.writeFileSync(file("compat.ts"), EITHER);
    expect(whereTotalGoes(await partialRun([HANDLERS]))).toEqual([
      expect.stringContaining("couldn't work out"),
    ]);

    fs.writeFileSync(file("compat.ts"), ONE.replace("./sub", "./third"));
    expect(whereTotalGoes(await partialRun([HANDLERS]))).toEqual(["third.ts"]);
  });
});

describe("a handler that calls a function through a file with export *", () => {
  const STAR = 'export * from "./sub";\n';
  const total = (from: string): string =>
    `export function total(): string {\n  return "${from}";\n}\n`;

  // Each edit is undone afterwards, so both directions replay.
  it.each([
    ["exports the name itself", `${STAR}${total("own")}`],
    [
      "exports the name from a third file",
      `${STAR}export { total } from "./third";\n`,
    ],
  ])(
    "is read again once the file %s, and again once it doesn't",
    async (_which, barrel) => {
      const callee = (found: Run): string[] =>
        found.summaries
          .filter((one) => one.identity.name === "total")
          .map((one) => path.basename(one.location.file));
      fs.writeFileSync(file("sub.ts"), total("sub"));
      fs.writeFileSync(file("third.ts"), total("third"));
      fs.writeFileSync(file("barrel.ts"), STAR);
      fs.writeFileSync(
        file("caller.ts"),
        'import { total } from "./barrel";\nexport function handler(): string {\n  return total();\n}\n',
      );
      const first = await run([HANDLERS]);
      expect(callee(first)).toEqual(["sub.ts"]);

      fs.writeFileSync(file("barrel.ts"), barrel);
      const changed = await partialRun([HANDLERS]);
      expect(callee(changed)).toHaveLength(1);
      expect(callee(changed)).not.toEqual(["sub.ts"]);

      fs.writeFileSync(file("barrel.ts"), STAR);
      expect(callee(await partialRun([HANDLERS]))).toEqual(["sub.ts"]);
    },
  );
});

describe("a pack hook that throws on one file", () => {
  /** Whether the hook throws, so a test can fix it without editing a file. */
  let broken: boolean;

  const breaks: PatternPack = {
    ...HANDLERS,
    name: "breaks",
    discovery: [],
    invocationRecognizers: [
      (node) => {
        const text = (node as { getText(): string }).getText();
        if (!text.startsWith("unreadable")) {
          return null;
        }
        if (broken) {
          throw new Error("cannot read this call");
        }
        return [readEffect(text)];
      },
    ],
  };
  const packs = [HANDLERS, breaks];

  const failures = (...names: string[]) =>
    (names.length === 0 ? ["b.ts"] : names).map((name) => ({
      pack: "breaks",
      hook: "invocationRecognizers",
      file: file(name),
      line: 2,
      message: "cannot read this call",
    }));

  beforeEach(() => {
    broken = true;
    fs.writeFileSync(file("a.ts"), CALLS_HELPER);
    fs.writeFileSync(file("b.ts"), handlerCalling("unreadable"));
  });

  it("is reported again by a run the cache serves whole", async () => {
    expect((await run(packs)).unread.failures).toEqual(failures());

    const second = await run(packs);

    expect(second.kind).toBe("hit");
    expect(second.unread.failures).toEqual(failures());
  });

  it("is reported again after a file is written with the same content", async () => {
    await run(packs);
    await new Promise((done) => setTimeout(done, 20));
    fs.writeFileSync(file("a.ts"), CALLS_HELPER);

    const second = await run(packs);

    expect(second.kind).toBe("hit");
    expect(second.unread.failures).toEqual(failures());
  });

  it("is reported by a partial run the way a full run reports it", async () => {
    await run(packs);
    fs.writeFileSync(file("a.ts"), `${CALLS_HELPER}// edited\n`);

    const partial = await partialRun(packs);

    expect(partial.unread.failures).toEqual(failures());
  });

  it("is dropped by a partial run once the hook reads the file it threw on", async () => {
    await run(packs);
    broken = false;
    fs.writeFileSync(file("a.ts"), `${CALLS_HELPER}// edited\n`);

    const partial = await partialRun(packs);

    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes the throw", async () => {
    await run(packs);
    fs.writeFileSync(file("b.ts"), CALLS_HELPER);

    const partial = await partialRun(packs);

    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes one throw of two", async () => {
    fs.writeFileSync(file("c.ts"), handlerCalling("unreadable"));
    expect((await run(packs)).unread.failures).toEqual(
      failures("b.ts", "c.ts"),
    );
    fs.writeFileSync(file("b.ts"), CALLS_HELPER);

    const partial = await partialRun(packs);

    expect(partial.unread.failures).toEqual(failures("c.ts"));
    // The list a hit gives back is the one the partial run stored.
    const hit = await run(packs);
    expect(hit.kind).toBe("hit");
    expect(hit.unread).toEqual(partial.unread);
  });

  it("is reported when a file reaches it through a call into another file", async () => {
    fs.writeFileSync(
      file("b.ts"),
      "export function total(): number {\n  return unreadable();\n}\nfunction unreadable(): number {\n  return 1;\n}\n",
    );
    fs.writeFileSync(
      file("a.ts"),
      'import { total } from "./b";\nexport function handler(): number {\n  return total();\n}\n',
    );
    fs.writeFileSync(file("c.ts"), "export const unrelated = 1;\n");
    await run(packs);
    fs.writeFileSync(file("c.ts"), "export const unrelated = 2;\n");

    const partial = await partialRun(packs);

    expect(partial.unread.failures).toEqual(failures());
  });
});

/** One throw that several files' records are made from. */
interface SharedThrow {
  files: Record<string, string>;
  /** The first file to ask for what the hook threw in. */
  first: string;
  /** The file with the text the hook throws on, and the text it reads. */
  thrower: string;
  unreadable: string;
  readable: string;
  /** The whole of another file the hook throws on. */
  elsewhere: string;
  /** Whether the hook says which functions are units, so every file is read again once it throws differently. */
  claims?: true;
}

const handlerReturning = (value: string): string =>
  `export function handler() {\n  return ${value};\n}\n`;

const SHARED_THROWS: Record<string, SharedThrow> = {
  "the sub-units of a function two files export": {
    files: {
      "claimed.ts": "export function claimed() {\n  return unclaimable();\n}\n",
      "a1.ts": 'export { claimed as handler } from "./claimed";\n',
      "a2.ts": 'export { claimed as handler } from "./claimed";\n',
    },
    first: "a1.ts",
    thrower: "claimed.ts",
    unreadable: "unclaimable()",
    readable: "claimable()",
    elsewhere: handlerReturning("unclaimable()"),
    claims: true,
  },
  "the sub-units of a file, one of which two others call": {
    files: {
      "tick.ts": "export function tick() {\n  return 1;\n}\n",
      "claimed.ts":
        'import { tick } from "./tick";\nexport function handler() {\n  unclaimable();\n  later(tick);\n}\n',
      "a1.ts": `import { tick } from "./tick";\n${handlerReturning("tick()")}`,
      "a2.ts": `import { tick } from "./tick";\n${handlerReturning("[tick()]")}`,
    },
    first: "a1.ts",
    thrower: "claimed.ts",
    unreadable: "unclaimable()",
    readable: "claimable()",
    elsewhere: handlerReturning("unclaimable()"),
    claims: true,
  },
  "a function three files export": {
    files: {
      "shared.ts": "export function shared() {\n  return unreadable();\n}\n",
      "a1.ts": 'export { shared as handler } from "./shared";\n',
      "a2.ts": 'export { shared as handler } from "./shared";\n',
      "a3.ts": 'export { shared as handler } from "./shared";\n',
    },
    first: "a1.ts",
    thrower: "shared.ts",
    unreadable: "unreadable()",
    readable: "readable()",
    elsewhere: handlerReturning("unreadable()"),
  },
  "a callback in a function two files export": {
    files: {
      "timed.ts":
        "export function timed() {\n  later(() => {\n    return unreadable();\n  });\n}\n",
      "a1.ts": 'export { timed as handler } from "./timed";\n',
      "a2.ts": 'export { timed as handler } from "./timed";\n',
    },
    first: "a1.ts",
    thrower: "timed.ts",
    unreadable: "unreadable()",
    readable: "readable()",
    elsewhere: handlerReturning("later(() => unreadable())"),
  },
  "a function two handlers reach": {
    files: {
      "shared.ts":
        'import { deep } from "./deep";\nexport function shared() {\n  return deep();\n}\n',
      "deep.ts": "export function deep() {\n  return unreadable();\n}\n",
      "a1.ts": `import { shared } from "./shared";\n${handlerReturning("shared()")}`,
      "a2.ts": `import { deep } from "./deep";\n${handlerReturning("deep()")}`,
    },
    first: "a1.ts",
    thrower: "deep.ts",
    unreadable: "unreadable()",
    readable: "readable()",
    elsewhere: handlerReturning("unreadable()"),
  },
  "a method body two handlers are read through": {
    files: {
      "jobs.ts":
        "export class Jobs {\n  run() {\n    return unreadable();\n  }\n}\nexport const jobs = new Jobs();\n",
      "a1.ts": `import { jobs } from "./jobs";\n${handlerReturning("jobs.run()")}`,
      "a2.ts": `import { jobs } from "./jobs";\n${handlerReturning("[jobs.run()]")}`,
    },
    first: "a1.ts",
    thrower: "jobs.ts",
    unreadable: "unreadable()",
    readable: "readable()",
    elsewhere: handlerReturning("[unreadable()]"),
  },
  "the discovery of a file two others call": {
    files: {
      "found.ts":
        "// undiscoverable\nexport function entry() {\n  return 1;\n}\n",
      "a1.ts": `import { entry } from "./found";\n${handlerReturning("entry()")}`,
      "a2.ts": `import { entry } from "./found";\n${handlerReturning("[entry()]")}`,
    },
    first: "a1.ts",
    thrower: "found.ts",
    unreadable: "// undiscoverable",
    readable: "// discoverable",
    elsewhere: `// undiscoverable\n${handlerReturning("1")}`,
    claims: true,
  },
  "the discovery of a file that exports what two others call and one exports again":
    {
      files: {
        "entry.ts": "export function entry() {\n  return 1;\n}\n",
        "again1.ts": '// undiscoverable\nexport { entry } from "./entry";\n',
        "again2.ts":
          '// discoverable\nexport { entry as again } from "./entry";\n',
        "a1.ts": `import { entry } from "./entry";\n${handlerReturning("entry()")}`,
        "a2.ts": `import { entry } from "./entry";\n${handlerReturning("[entry()]")}`,
      },
      first: "a1.ts",
      thrower: "again1.ts",
      unreadable: "// undiscoverable",
      readable: "// discoverable",
      elsewhere: `// undiscoverable\n${handlerReturning("1")}`,
      claims: true,
    },
  "the helpers a pack is told about": {
    files: {
      "helper.ts":
        'export function send(name: string) {\n  return Registry.put("unreadable", name);\n}\n',
      "barrel.ts": 'export * from "./helper";\nexport * from "./post";\n',
      "a1.ts": `import { send } from "./barrel";\n${handlerReturning('send("one")')}`,
      "a2.ts": `import { send } from "./barrel";\n${handlerReturning('send("two")')}`,
      "post.ts":
        'export function post(name: string) {\n  return Registry.post("readable", name);\n}\n',
      "middle.ts":
        'import { post } from "./barrel";\nexport function middle() {\n  return post("three");\n}\n',
      "a3.ts": `import { middle } from "./middle";\n${handlerReturning("middle()")}`,
    },
    first: "a1.ts",
    thrower: "helper.ts",
    unreadable: '"unreadable"',
    readable: '"readable"',
    elsewhere:
      'export function other(name: string) {\n  return Registry.put("unreadable", name);\n}\n',
  },
  "the folders a pack generates into": {
    files: {
      "lib/index.ts":
        '// unreadable\nimport { sdk } from "./generated";\nexport function inner() {\n  return sdk();\n}\n',
      "lib/generated/index.ts": "export function sdk() {\n  return 1;\n}\n",
      "a1.ts": `import { inner } from "./lib";\n${handlerReturning("inner()")}`,
      "a2.ts": `import { inner } from "./lib";\n${handlerReturning("[inner()]")}`,
    },
    first: "a1.ts",
    thrower: "lib/index.ts",
    unreadable: "// unreadable",
    readable: "// readable",
    elsewhere: `${handlerReturning("2")}// unreadable\n`,
  },
};

function isGivenToLater(node: Node): boolean {
  const call = node.getParent();
  return (
    Node.isCallExpression(call) &&
    call.getExpression().getText() === "later" &&
    call.getArguments()[0] === node
  );
}

function testSharedThrow(shared: SharedThrow): void {
  /** Whether the hooks throw, so a test can fix them without editing a file. */
  let broken: boolean;

  const throwsOn = (word: string, text: string): void => {
    if (broken && text.includes(word)) {
      throw new Error("cannot read this");
    }
  };
  const textOf = (node: unknown): string =>
    (node as { getText(): string }).getText();
  const reads: PatternPack = {
    ...HANDLERS,
    name: "reads",
    discovery: [],
    terminals: [],
  };
  const packs: PatternPack[] = [
    HANDLERS,
    {
      ...HANDLERS,
      name: "manifest",
      discovery: [
        {
          kind: "handler",
          match: {
            type: "manifest",
            entries: (filePath) => {
              const text = fs.readFileSync(filePath, "utf8");
              throwsOn("undiscoverable", text);
              return !text.includes("discoverable")
                ? []
                : ["entry", "again"].map((name) => ({
                    path: [name],
                    units: [{ kind: "handler", name }],
                  }));
            },
          },
        },
      ],
    },
    {
      ...reads,
      name: "breaks",
      invocationRecognizers: [
        (node) => {
          const text = textOf(node);
          if (!/^(un)?readable/.test(text)) {
            return null;
          }
          throwsOn("unreadable", text);
          return [readEffect(text)];
        },
      ],
    },
    {
      ...reads,
      name: "claims",
      invocationRecognizers: [() => null],
      subUnits: (parent) => {
        const func = parent.func as Node;
        throwsOn("unclaimable", func.getText());
        const callbacks: unknown[] = [];
        func.forEachDescendant((node) => {
          if (textOf(node).startsWith("() =>")) {
            callbacks.push(node);
          } else if (Node.isIdentifier(node) && isGivenToLater(node)) {
            const symbol = node.getSymbol();
            const declared = symbol?.getAliasedSymbol() ?? symbol;
            callbacks.push(declared?.getValueDeclaration());
          }
        });
        return (callbacks.length === 0 ? [func] : callbacks).map((one) => ({
          func: one,
          kind: "handler",
          name: `${parent.name}.claimed`,
        }));
      },
    },
    {
      ...reads,
      name: "helpers",
      invocationRecognizers: [() => null],
      projectHelpers: {
        find: { by: "text", contains: ["Registry."] },
        declare: (found) => {
          throwsOn("unreadable", JSON.stringify(found));
          const names = new Set(found.map((helper) => helper.name));
          return {
            invocationRecognizers: [
              (node) => {
                const text = textOf(node);
                return names.has(text.replace(/\(.*$/s, ""))
                  ? [readEffect(text)]
                  : null;
              },
            ],
          };
        },
      },
    },
    {
      ...reads,
      name: "generated",
      requiresImport: ["acme-sdk"],
      generatedModules: {
        of: "acme-sdk",
        dirs: (fromDir) => {
          for (const name of fs.readdirSync(fromDir)) {
            if (name.endsWith(".ts")) {
              const text = fs.readFileSync(path.join(fromDir, name), "utf8");
              throwsOn("// unreadable", text);
            }
          }

          return [path.join(fromDir, "generated")];
        },
      },
    },
  ];

  const write = (name: string, text: string): void => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), text);
  };
  const touch = (name: string): void =>
    fs.appendFileSync(file(name), "// edited\n");
  const rewrite = (name: string, from: string, to: string): void => {
    const text = fs.readFileSync(file(name), "utf8");
    expect(text).toContain(from);
    write(name, text.replace(from, to));
  };

  beforeEach(() => {
    broken = true;
    const others = {
      "other.ts": handlerReturning("1"),
      "unrelated.ts": handlerReturning("1"),
    };
    for (const [name, text] of Object.entries({ ...shared.files, ...others })) {
      write(name, text);
    }
  });

  const STEPS: Record<string, () => void> = {
    "something else is edited": () => touch("unrelated.ts"),
    "the first file to ask is edited": () => touch(shared.first),
    "the first file to ask is removed": () => fs.rmSync(file(shared.first)),
    "the file it threw on is edited": () => touch(shared.thrower),
    "an edit fixes the throw": () =>
      rewrite(shared.thrower, shared.unreadable, shared.readable),
    "the hook reads it now": () => {
      broken = false;
      touch("unrelated.ts");
    },
    "it throws in another file as well": () =>
      write("other.ts", shared.elsewhere),
  };

  const FIXES = new Set(["an edit fixes the throw", "the hook reads it now"]);
  const kindAfter = (before: Run, now: Run): Run["kind"] =>
    shared.claims === true &&
    !isDeepStrictEqual(before.unread.failures, now.unread.failures)
      ? "miss"
      : "partial";

  for (const [step, take] of Object.entries(STEPS)) {
    it(`gives a partial run what a full run gives when ${step}`, async () => {
      const cold = await run(packs);
      expect(cold.unread.failures).not.toEqual([]);

      take();
      const partial = await checkedRun(packs);

      expect(partial.kind).toBe(kindAfter(cold, partial));
      expect(partial.unread.failures.length > 0).toBe(!FIXES.has(step));
      // The records that partial run wrote are the next one's to reuse.
      touch("unrelated.ts");
      await partialRun(packs);
    });
  }

  it("gives a partial run what a full run gives when an edit makes it throw", async () => {
    write(
      shared.thrower,
      (shared.files[shared.thrower] ?? "").replace(
        shared.unreadable,
        shared.readable,
      ),
    );
    const cold = await run(packs);
    rewrite(shared.thrower, shared.readable, shared.unreadable);

    const partial = await checkedRun(packs);

    expect(partial.kind).toBe(kindAfter(cold, partial));
    expect(partial.unread.failures).not.toEqual([]);
    touch("unrelated.ts");
    await partialRun(packs);
  });
}

for (const [what, shared] of Object.entries(SHARED_THROWS)) {
  describe(`a hook that throws in ${what}`, () => testSharedThrow(shared));
}

describe("a partial run after a hook threw in a function two handlers reach", () => {
  const breaks: PatternPack = {
    ...HANDLERS,
    name: "breaks",
    discovery: [],
    invocationRecognizers: [
      (node) => {
        if ((node as { getText(): string }).getText() === "unreadable()") {
          throw new Error("cannot read this call");
        }
        return null;
      },
    ],
  };

  it("reads that file and the two again, and reuses a handler that reaches another function of the file", async () => {
    const packs = [HANDLERS, breaks];
    const imports = 'import { one, two } from "./shared";\n';
    fs.writeFileSync(
      file("shared.ts"),
      "export function one() {\n  return unreadable();\n}\nexport function two() {\n  return 2;\n}\n",
    );
    for (const name of ["a1.ts", "a2.ts"]) {
      fs.writeFileSync(file(name), `${imports}${handlerReturning("one()")}`);
    }
    for (const name of ["b1.ts", "b2.ts"]) {
      fs.writeFileSync(file(name), `${imports}${handlerReturning("two()")}`);
    }
    fs.writeFileSync(file("c.ts"), handlerReturning("1"));
    await run(packs);
    fs.appendFileSync(file("c.ts"), "// edited\n");

    const partial = await partialRun(packs);

    // The edited file, shared.ts, a1.ts and a2.ts.
    expect(partial.readAgain).toBe(4);
  });
});

describe("a run that reads every file after it tried to reuse some", () => {
  it("counts what it read once, and reports a hook that threw before it read anything", async () => {
    let broken = true;
    const claims: PatternPack = {
      ...HANDLERS,
      name: "claims",
      discovery: [],
      discoveryInputs: () => {
        throw new Error("cannot find the template");
      },
      invocationRecognizers: [() => [readEffect("counted")]],
      subUnits: () => {
        if (broken) {
          throw new Error("cannot read this");
        }
        return [];
      },
    };
    const packs = [HANDLERS, claims];
    for (const name of ["a1.ts", "a2.ts"]) {
      fs.writeFileSync(file(name), handlerReturning("called()"));
    }
    await run(packs);
    broken = false;
    fs.appendFileSync(file("a1.ts"), "// edited\n");

    const read = await run(packs);

    expect(read.kind).toBe("miss");
    expect(read.unread.failures.map((failure) => failure.hook)).toEqual([
      "discoveryInputs",
    ]);
    const full = await run(packs, { cached: false });
    const counts = ({ report }: Run) =>
      report?.packs.map(({ failures: _failures, ...counted }) => counted);
    expect(counts(read)).toEqual(counts(full));
    expect(read.report?.filesWalked).toBe(full.report?.filesWalked);
  });
});

describe("a generated module hook that throws", () => {
  const gated: PatternPack = { ...HANDLERS, requiresImport: ["acme-sdk"] };
  const generated: PatternPack = {
    ...gated,
    name: "generated",
    discovery: [],
    generatedModules: {
      of: "acme-client",
      dirs: () => {
        throw new Error("cannot find the output folder");
      },
    },
  };

  it("is reported by a partial run the way a full run reports it", async () => {
    const packs = [gated, generated];
    const library = path.join(dir, "node_modules", "acme-sdk");
    fs.mkdirSync(library, { recursive: true });
    fs.writeFileSync(
      path.join(library, "package.json"),
      JSON.stringify({ name: "acme-sdk", types: "index.d.ts" }),
    );
    fs.writeFileSync(
      path.join(library, "index.d.ts"),
      "export declare const sdk: unknown;\n",
    );
    fs.mkdirSync(file("lib"));
    fs.writeFileSync(
      file("a.ts"),
      'import "acme-sdk";\nimport { one } from "./lib/b";\nexport function handler(): number {\n  return one();\n}\n',
    );
    fs.writeFileSync(
      file("lib/b.ts"),
      'import { two } from "./d";\nconst table = { one: two };\nexport const one = table.one;\n',
    );
    fs.writeFileSync(
      file("lib/d.ts"),
      "export function two(): number {\n  return 2;\n}\n",
    );
    const unrelated =
      'import "acme-sdk";\nexport function handler(): number {\n  return 1;\n}\n';
    fs.writeFileSync(file("c.ts"), unrelated);
    // A run takes a package installed right before it for a later install.
    await new Promise((done) => setTimeout(done, 20));
    // The folder of a file that the packs' import gates left out, so the
    // hook is asked about it only while a.ts is walked.
    expect(
      (await run(packs)).unread.failures.map((failure) => failure.file),
    ).toContain(file("lib"));
    fs.writeFileSync(file("c.ts"), `${unrelated}// edited\n`);

    const partial = await partialRun(packs);

    expect(partial.unread.failures.map((failure) => failure.file)).toContain(
      file("lib"),
    );
  });
});

/** The files a run has summaries for. */
const filesIn = ({ summaries }: Run): string[] => [
  ...new Set(summaries.map(({ location }) => path.basename(location.file))),
];

describe("a file suss throws an error on", () => {
  let broken: boolean;

  /** Throws on the files that import `acme-sdk`, as a bug in suss would. */
  const throwsOnSome: PatternPack = {
    ...HANDLERS,
    name: "some",
    requiresImport: ["acme-sdk"],
    get terminals(): PatternPack["terminals"] {
      if (broken && new Error().stack?.includes("extractFromSourceFile")) {
        throw new TypeError("Cannot read properties of undefined\nmore");
      }
      return HANDLERS.terminals;
    },
  };
  const packs = [HANDLERS, throwsOnSome];
  beforeEach(() => {
    broken = true;
    fs.writeFileSync(
      file("a.ts"),
      `import "acme-sdk";\n${handlerCalling("total")}`,
    );
    fs.writeFileSync(file("b.ts"), CALLS_HELPER);
  });

  it("is skipped and reported, and the other files are read", async () => {
    const read = await run(packs, { cached: false });

    expect(read.unread.filesSkipped).toEqual([
      {
        file: file("a.ts"),
        cause: "threw",
        message: "Cannot read properties of undefined",
      },
    ]);
    expect(filesIn(read)).toEqual(["b.ts"]);
  });

  it("is tried again by the next run over the cache", async () => {
    await run(packs);
    const second = await partialRun(packs);
    expect(second.unread.filesSkipped).toHaveLength(1);
    expect(second.readAgain).toBe(1);

    broken = false;
    const third = await partialRun(packs);

    expect(third.unread.filesSkipped).toEqual([]);
    expect(filesIn(third)).toEqual(["a.ts", "b.ts"]);
    expect((await run(packs)).kind).toBe("hit");
  });

  it("ends the run when the caller doesn't ask to skip files", async () => {
    await expect(
      run(packs, { cached: false, skipFailedFiles: false }),
    ).rejects.toThrow("Cannot read properties of undefined");
  });
});

describe.each([
  ["frail", "body"],
  ["frail", "calls"],
  ["handler", "body"],
  ["handler", "calls"],
] as const)(
  "a function suss throws an error on: %s, its %s",
  (name, missing) => {
    const FRAIL =
      "export function handler() {\n  return frail();\n}\nfunction frail() {\n  return total();\n}\nfunction total() {\n  return 1;\n}\n";
    const packs = [HANDLERS];
    const listed = () => [
      {
        file: file("b.ts"),
        line: name === "handler" ? 1 : 4,
        name,
        missing,
        message: "cannot read this function",
      },
    ];

    beforeEach(() => {
      bug.on = { name, missing };
      fs.writeFileSync(file("a.ts"), CALLS_HELPER);
      fs.writeFileSync(file("b.ts"), FRAIL);
    });

    afterEach(() => {
      bug.on = null;
    });

    it("is reported, and again by a run the cache serves whole", async () => {
      expect((await run(packs)).unread.functionsUnread).toEqual(listed());

      const second = await run(packs);

      expect(second.kind).toBe("hit");
      expect(second.unread.functionsUnread).toEqual(listed());
    });

    it("is reported by a partial run the way a full run reports it", async () => {
      await run(packs);
      fs.appendFileSync(file("a.ts"), "// edited\n");

      const partial = await partialRun(packs);

      expect(partial.unread.functionsUnread).toEqual(listed());
    });

    it("is read by a partial run once suss can, and dropped from the list", async () => {
      await run(packs);
      bug.on = null;
      fs.appendFileSync(file("a.ts"), "// edited\n");

      const partial = await partialRun(packs);

      expect(partial.unread.functionsUnread).toEqual([]);
    });
  },
);

describe("a function that registers a route and a queue consumer", () => {
  const SERVER: PatternPack = {
    ...HANDLERS,
    name: "server",
    discovery: [
      {
        kind: "handler",
        match: {
          type: "registrationCall",
          importModule: "express",
          importName: "Router",
          registrationChain: [".get"],
        },
        bindingExtraction: {
          method: { type: "fromRegistration", position: "methodName" },
          path: { type: "fromArgument", position: 0 },
        },
      },
      {
        kind: "consumer",
        match: {
          type: "callbackArgument",
          importModule: "bullmq",
          importName: "Worker",
          callbackPosition: 1,
        },
        binding: {
          semantics: "message-bus",
          messageBus: "bullmq",
          channel: { from: "callArgument", position: 0 },
        },
      },
    ],
  };

  afterEach(() => {
    bug.on = null;
  });

  it.each(["body", "calls"] as const)(
    "still gives both when suss throws on its %s",
    async (missing) => {
      fs.writeFileSync(
        file("a.ts"),
        'import { Router } from "express";\nimport { register } from "./b";\nregister(Router());\n',
      );
      fs.writeFileSync(
        file("b.ts"),
        'import { Worker } from "bullmq";\nimport type { Router } from "express";\nexport function register(router: Router) {\n  router.get("/orders", () => 1);\n  new Worker("refunds", () => 2);\n}\n',
      );
      const registered = ({ summaries }: Run) =>
        summaries.flatMap(({ kind, identity }) =>
          kind === "handler" || kind === "consumer"
            ? [identity.boundaryBinding?.semantics]
            : [],
        );
      const read = registered(await run([SERVER], { cached: false }));
      expect(read).toEqual([
        expect.objectContaining({ method: "GET", path: "/orders" }),
        expect.objectContaining({ channel: "refunds" }),
      ]);

      bug.on = { name: "register", missing };
      const threw = await run([SERVER], { cached: false });

      expect(threw.unread.functionsUnread).toEqual([
        expect.objectContaining({ name: "register", missing }),
      ]);
      expect(registered(threw)).toEqual(read);
    },
  );
});

/** Root can open a file whatever its permissions are. */
const isRoot = process.getuid?.() === 0;

const PACKS_BY_GATE: Record<string, PatternPack[]> = {
  "a pack that reads every file": [HANDLERS],
  "a pack that reads the files importing its library": [
    { ...HANDLERS, requiresImport: ["acme-sdk"] },
  ],
};

describe.each(Object.entries(PACKS_BY_GATE))(
  "a file whose permissions don't let suss open it, under %s",
  (_which, packs) => {
    beforeEach(() => {
      for (const name of ["shut.ts", "open.ts"]) {
        fs.writeFileSync(
          file(name),
          `import "acme-sdk";\n${handlerCalling("total")}`,
        );
      }
      fs.chmodSync(file("shut.ts"), 0o000);
    });

    it.skipIf(isRoot)(
      "is reported with the system's reason, and read once suss can open it",
      async () => {
        const first = await run(packs);
        expect(first.unread.filesSkipped).toEqual([
          {
            file: file("shut.ts"),
            cause: "notOpened",
            message: "permission denied",
          },
        ]);
        expect(filesIn(first)).toEqual(["open.ts"]);

        const second = await partialRun(packs);
        expect(second.unread).toEqual(first.unread);

        fs.chmodSync(file("shut.ts"), 0o644);
        const third = await checkedRun(packs);

        expect(third.unread.filesSkipped).toEqual([]);
        expect(filesIn(third)).toEqual(["open.ts", "shut.ts"]);
      },
    );

    it.skipIf(isRoot)(
      "ends the run when the caller doesn't ask to skip files",
      async () => {
        await expect(
          run(packs, { cached: false, skipFailedFiles: false }),
        ).rejects.toThrow(`suss couldn't open ${file("shut.ts")}`);
      },
    );
  },
);

describe("a file another one imports", () => {
  const TOTAL = "export function total(): number {\n  return 1;\n}\n";
  const IMPORTED = {
    "in the project": { from: "./shut", at: "src/shut.ts" },
    "outside what the tsconfig includes": {
      from: "../generated/shut",
      at: "generated/shut.ts",
    },
    "in an installed package": {
      from: "shut",
      at: "node_modules/shut/index.ts",
    },
  };

  it.skipIf(isRoot).each(Object.entries(IMPORTED))(
    "%s is reported when suss can't open it, and followed once it can",
    async (_where, { from, at }) => {
      const shut = path.join(dir, at);
      fs.mkdirSync(path.dirname(shut), { recursive: true });
      fs.writeFileSync(shut, TOTAL);
      fs.writeFileSync(
        file("uses.ts"),
        `import { total } from "${from}";\nexport function handler() {\n  return total();\n}\n`,
      );
      const open = await run([HANDLERS], { cached: false });
      fs.chmodSync(shut, 0o000);

      const first = await run([HANDLERS]);
      const second = await checkedRun([HANDLERS]);
      expect(first.unread.filesSkipped).toEqual([
        { file: shut, cause: "notOpened", message: "permission denied" },
      ]);
      expect(second.unread).toEqual(first.unread);
      expect(filesIn(first)).toEqual(["uses.ts"]);
      expect(first.summaries).not.toEqual(open.summaries);

      fs.chmodSync(shut, 0o644);
      const third = await checkedRun([HANDLERS]);
      expect(third.unread.filesSkipped).toEqual([]);
      expect(third.summaries).toEqual(open.summaries);
    },
  );
});

describe("a folder suss can't list", () => {
  const skipped = (): RunUnread["filesSkipped"] => [
    { file: file("shut"), cause: "notListed", message: "permission denied" },
  ];

  beforeEach(() => {
    fs.writeFileSync(file("one.ts"), CALLS_HELPER);
    fs.mkdirSync(file("shut"));
    fs.writeFileSync(file("shut/two.ts"), CALLS_HELPER);
    fs.chmodSync(file("shut"), 0o000);
  });

  afterEach(() => {
    fs.chmodSync(file("shut"), 0o755);
  });

  it.skipIf(isRoot)(
    "is reported on every run, and doesn't keep the cache from serving one",
    async () => {
      const first = await run([HANDLERS]);
      const second = await run([HANDLERS]);
      fs.writeFileSync(file("one.ts"), `${CALLS_HELPER}\n`);
      const edited = await checkedRun([HANDLERS]);

      expect(first.unread.filesSkipped).toEqual(skipped());
      expect(second.kind).toBe("hit");
      expect(second.unread).toEqual(first.unread);
      expect(edited.unread).toEqual(first.unread);
    },
  );

  it.skipIf(isRoot)(
    "is read by the first run after suss can list it",
    async () => {
      await run([HANDLERS]);
      fs.chmodSync(file("shut"), 0o755);

      const opened = await checkedRun([HANDLERS]);

      expect(filesIn(opened)).toEqual(["one.ts", "two.ts"]);
      expect(opened.unread.filesSkipped).toEqual([]);
    },
  );

  it.skipIf(isRoot)("ends a run that can't go on without it", async () => {
    await expect(run([HANDLERS], { skipFailedFiles: false })).rejects.toThrow(
      `suss couldn't open ${file("shut")}: permission denied.`,
    );
  });
});

describe("a file the caller names", () => {
  it.skipIf(isRoot)("is reported when suss can't open it", async () => {
    fs.writeFileSync(file("shut.ts"), CALLS_HELPER);
    fs.chmodSync(file("shut.ts"), 0o000);
    const reported: RunUnread[] = [];

    await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      frameworks: [HANDLERS],
      cacheDir: null,
      skipFailedFiles: true,
      onRunUnread: (unread) => reported.push(unread),
    }).extractFromFiles([file("shut.ts"), file("gone.ts")]);

    expect(reported[0]?.filesSkipped).toEqual([
      {
        file: file("shut.ts"),
        cause: "notOpened",
        message: "permission denied",
      },
    ]);
  });
});

describe("a file a tsconfig lists that isn't there", () => {
  it("isn't reported, and doesn't keep the cache from serving the run", async () => {
    fs.writeFileSync(file("a.ts"), CALLS_HELPER);
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, noLib: true },
        files: ["src/a.ts", "src/gone.ts"],
      }),
    );

    const first = await run([HANDLERS]);
    const second = await run([HANDLERS]);

    expect(first.unread.filesSkipped).toEqual([]);
    expect(second.kind).toBe("hit");
  });
});

describe("two projects read one after the other", () => {
  /** Overflows the stack on a file it reads, as a very deep re-export chain does. */
  const overflows: PatternPack = {
    ...HANDLERS,
    name: "overflows",
    requiresImport: ["acme-sdk"],
    get terminals(): PatternPack["terminals"] {
      if (new Error().stack?.includes("extractFromSourceFile")) {
        throw new RangeError("Maximum call stack size exceeded");
      }
      return HANDLERS.terminals;
    },
  };

  const runFirst = () =>
    run([HANDLERS, overflows], { project: path.join(dir, "first") });
  const runSecond = () =>
    run([HANDLERS], { project: path.join(dir, "second") });
  const unreadable = (read: Run): string[] =>
    read.unread.filesWithUnreadableExports.map((name) =>
      path.relative(dir, name),
    );

  beforeEach(() => {
    for (const project of ["first", "second"]) {
      const src = path.join(dir, project, "src");
      startProject(path.join(dir, project));
      fs.writeFileSync(
        path.join(src, "deep.ts"),
        `import "acme-sdk";\n${handlerReturning("1")}`,
      );
      // A run that doesn't find anything is not cached.
      fs.writeFileSync(path.join(src, "plain.ts"), handlerReturning("1"));
    }
  });

  it("each report their own files with unreadable exports when both are read from source", async () => {
    expect(unreadable(await runFirst())).toEqual(["first/src/deep.ts"]);

    const second = await runSecond();

    expect(second.kind).toBe("miss");
    expect(unreadable(second)).toEqual([]);
  });

  it("each report their own when the cache serves the second", async () => {
    await runSecond();
    await runFirst();

    const second = await runSecond();

    expect(second.kind).toBe("hit");
    expect(unreadable(second)).toEqual([]);
  });

  it("each report their own when the cache serves the first again", async () => {
    await runFirst();
    await runSecond();

    const first = await runFirst();

    expect(first.kind).toBe("hit");
    expect(unreadable(first)).toEqual(["first/src/deep.ts"]);
  });

  it("stores the second's own list for the run after it", async () => {
    await runFirst();
    await runSecond();

    expect(unreadable(await runSecond())).toEqual([]);
  });
});

describe("a registration helper the pack reads", () => {
  const packs = [HANDLERS, CRUD];
  const unmatched = [{ pack: "crud", helper: "registerCrud" }];

  beforeEach(() => {
    fs.writeFileSync(file("a.ts"), REGISTERS);
    fs.writeFileSync(file("b.ts"), CALLS_HELPER);
  });

  it("counts as matched on a partial run when a file that run reused calls it", async () => {
    expect((await run(packs)).unread.helpersUnmatched).toEqual([]);
    fs.writeFileSync(file("b.ts"), `${CALLS_HELPER}// edited\n`);

    const partial = await run(packs);

    expect(partial.kind).toBe("partial");
    expect(partial.unread.helpersUnmatched).toEqual([]);
  });

  it("counts as unmatched on a partial run once the one file that called it stops", async () => {
    await run(packs);
    fs.writeFileSync(file("a.ts"), "export const nothing = 1;\n");

    const partial = await partialRun(packs);

    expect(partial.unread.helpersUnmatched).toEqual(unmatched);
  });

  it("is kept matched by the run after a partial run", async () => {
    await run(packs);
    fs.writeFileSync(file("b.ts"), `${CALLS_HELPER}// edited\n`);
    await run(packs);
    fs.writeFileSync(file("b.ts"), `${CALLS_HELPER}// edited again\n`);

    const second = await run(packs);

    expect(second.kind).toBe("partial");
    expect(second.unread.helpersUnmatched).toEqual([]);
  });
});

describe("a registration the pack doesn't read", () => {
  const shop = { importModule: "shop", importNames: ["default"] };
  const packs: PatternPack[] = [
    {
      ...HANDLERS,
      name: "shop",
      discovery: [
        ...httpRouteDiscovery({ ...shop, methods: [".get"] }),
        ...wrapperDiscovery({
          ...shop,
          wraps: [
            {
              method: "addHook",
              targetPosition: 1,
              runs: "whereverWritten",
              events: {
                eventPosition: 0,
                hooks: [
                  {
                    option: "before",
                    continuationParam: 1,
                    terminals: HANDLERS.terminals,
                    values: [{ parameter: 0, methods: [] }],
                  },
                ],
              },
            },
          ],
        }),
      ],
      registersUnread: ["register"],
    },
  ];
  const HOOKS = `import shop from "shop";
import { app } from "./app";
export const unused = shop;
`;
  const APP = `import shop from "shop";
export const app = shop();
app.get("/a", () => 1);
`;
  const listed = ({ unread }: Run): string[] =>
    unread.registrationsUnread.map(
      (one) => `${one.written} ${path.basename(one.file)}:${one.line}`,
    );
  const gaps = ({ summaries }: Run): number =>
    summaries.flatMap((one) => one.gaps).length;

  beforeEach(() => {
    fs.writeFileSync(file("app.ts"), APP);
    fs.writeFileSync(file("hooks.ts"), HOOKS);
  });

  it("is listed again by a run the cache serves whole", async () => {
    fs.writeFileSync(file("app.ts"), `${APP}app.register(() => {});\n`);
    await run(packs);

    const second = await run(packs);

    expect(second.kind).toBe("hit");
    expect(listed(second)).toEqual(["app.register app.ts:4"]);
  });

  it("doesn't make a partial run read a route again when it stays as it was", async () => {
    fs.writeFileSync(
      file("app.ts"),
      `${APP}app.addHook("before", app.guard);\n`,
    );
    await run(packs);
    fs.writeFileSync(file("hooks.ts"), `${HOOKS}export const two = 2;\n`);

    const partial = await partialRun(packs);

    expect(partial.readAgain).toBe(1);
    expect(gaps(partial)).toBe(1);
  });

  it("reads a route again when a helper its hook calls changes", async () => {
    const helper = (body: string): string =>
      `export function verify(request: any): void { ${body} }\n`;
    fs.writeFileSync(file("verify.ts"), helper(""));
    fs.writeFileSync(
      file("guard.ts"),
      `import { verify } from "./verify";
export function guard(request: any) { verify(request); return 2; }
`,
    );
    fs.writeFileSync(
      file("app.ts"),
      `import { guard } from "./guard";\n${APP}app.addHook("before", guard);\n`,
    );
    const first = await run(packs);
    fs.writeFileSync(file("verify.ts"), helper("request.jwtVerify();"));

    const partial = await partialRun(packs);

    expect(first.summaries.flatMap((one) => one.gaps)).toEqual([]);
    expect(gaps(partial)).toBe(1);
  });
});
