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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { CacheDiagnostic, PatternPack, RunUnread } from "@suss/extractor";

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

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-ts-un-")));
  file = (name) => path.join(dir, "src", name);
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Run {
  unread: RunUnread;
  kind: CacheDiagnostic["kind"];
}

async function run(
  packs: PatternPack[],
  cacheDir: string | null = path.join(dir, ".suss", "cache"),
): Promise<Run> {
  const { createTypeScriptAdapter } = await adapterModuleWithCacheOn();
  const reported: RunUnread[] = [];
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: packs,
      cacheDir,
      onRunUnread: (unread) => reported.push(unread),
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }).extractAll();
  } finally {
    noise.mockRestore();
  }
  expect(reported).toHaveLength(1);
  return {
    unread: reported[0] as RunUnread,
    kind: diagnostics.at(-1)?.kind ?? "miss",
  };
}

const fullRun = (packs: PatternPack[]): Promise<Run> => run(packs, null);

describe("a pack hook that throws on one file", () => {
  /** Whether the hook throws, so a test can fix it without editing a file. */
  let broken: boolean;

  const breaks: PatternPack = {
    ...HANDLERS,
    name: "breaks",
    discovery: [],
    invocationRecognizers: [
      (node) => {
        const call = node as { getText(): string };
        if (broken && call.getText().startsWith("unreadable")) {
          throw new Error("cannot read this call");
        }
        return null;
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

    const partial = await run(packs);

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await fullRun(packs)).unread);
    expect(partial.unread.failures).toEqual(failures());
  });

  it("is dropped by a partial run once the hook reads the file it threw on", async () => {
    await run(packs);
    broken = false;
    fs.writeFileSync(file("a.ts"), `${CALLS_HELPER}// edited\n`);

    const partial = await run(packs);

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await fullRun(packs)).unread);
    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes the throw", async () => {
    await run(packs);
    fs.writeFileSync(file("b.ts"), CALLS_HELPER);

    const partial = await run(packs);

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await fullRun(packs)).unread);
    expect(partial.unread.failures).toEqual([]);
  });

  it("leaves a partial run with a full run's list after an edit that fixes one throw of two", async () => {
    fs.writeFileSync(file("c.ts"), handlerCalling("unreadable"));
    expect((await run(packs)).unread.failures).toEqual(
      failures("b.ts", "c.ts"),
    );
    fs.writeFileSync(file("b.ts"), CALLS_HELPER);

    const partial = await run(packs);

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await fullRun(packs)).unread);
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

    const partial = await run(packs);

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await fullRun(packs)).unread);
    expect(partial.unread.failures).toEqual(failures());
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
    // The folder of a file no pack's import gate picked, so the hook is
    // asked about it only while a.ts is walked.
    expect(
      (await run(packs)).unread.failures.map((failure) => failure.file),
    ).toContain(file("lib"));
    fs.writeFileSync(file("c.ts"), `${unrelated}// edited\n`);

    const partial = await run(packs);

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await fullRun(packs)).unread);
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

    const partial = await run(packs);

    expect(partial.kind).toBe("partial");
    expect(partial.unread).toEqual((await fullRun(packs)).unread);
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
