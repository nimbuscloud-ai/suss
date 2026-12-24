/**
 * An adapter kept between runs has to say what a fresh adapter says.
 * A long-lived process keeps one adapter per project, calls `refresh`
 * after files change, and runs again on the same ts-morph project. Each
 * test here edits the tree on disk and compares that second run with a
 * run from a new adapter over the same files.
 */

import nodeFs from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

import { afterAll, describe, expect, it, vi } from "vitest";

import { createTestProject } from "@suss/test-project";

// A run from source turns the cache off. The test that asks for a cache
// directory needs it on, and the rest pass null.
vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import { createTypeScriptAdapter } from "../adapter.js";

/**
 * The adapter module loaded again, so it picks up the mock above. The
 * package's tests share one module registry, and a file that ran earlier
 * may already have loaded the adapter with the cache off.
 */
async function adapterModuleWithCacheOn(): Promise<
  typeof import("../adapter.js")
> {
  vi.resetModules();
  return await import("../adapter.js");
}

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const pack: PatternPack = {
  name: "test-kept-adapter",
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

async function write(dir: string, rel: string, text: string): Promise<void> {
  const abs = path.join(dir, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text);
}

/** A handler whose status comes from a helper in another file. */
async function makeProject(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "suss-kept-"));
  tempDirs.push(dir);
  await write(dir, "package.json", JSON.stringify({ name: "orders" }));
  await write(
    dir,
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "bundler",
        strict: true,
      },
      include: ["src"],
    }),
  );
  await write(
    dir,
    "src/orders.ts",
    [
      'import { statusFor } from "./status";',
      "export function get(id: string): number {",
      "  return statusFor(id);",
      "}",
    ].join("\n"),
  );
  await write(dir, "src/status.ts", statusFile(200));
  await clockTick();
  return dir;
}

function statusFile(status: number): string {
  return [
    "export function statusFor(id: string): number {",
    `  return id === "" ? 400 : ${status};`,
    "}",
  ].join("\n");
}

function adapterFor(dir: string) {
  return createTypeScriptAdapter({
    tsConfigFilePath: path.join(dir, "tsconfig.json"),
    frameworks: [pack],
    cacheDir: null,
  });
}

async function freshRun(dir: string): Promise<BehavioralSummary[]> {
  return await adapterFor(dir).extractAll();
}

/**
 * An adapter made within a tick of the file system's clock can take a file
 * written before it for one that changed after it.
 */
const clockTick = (): Promise<void> => setTimeout(20);

/**
 * Stats `file`, or everything in it when it is a folder, with its mtime and
 * ctime held at `changedAt`, as a file system whose clock has not ticked
 * since would report them. `Date.now()` stays at `at`, so however long the
 * test runs, no time has passed. Returns the undo.
 */
function holdClockFor(file: string, at: number, changedAt = at): () => void {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  const hold = <S extends { mtimeMs: number; ctimeMs: number } | undefined>(
    target: unknown,
    stat: S,
  ): S => {
    if (
      stat !== undefined &&
      `${target}${path.sep}`.startsWith(file + path.sep)
    ) {
      stat.mtimeMs = changedAt;
      stat.ctimeMs = changedAt;
    }
    return stat;
  };
  const realSync = nodeFs.statSync;
  const realAsync = fs.stat.bind(fs);
  const sync = vi
    .spyOn(nodeFs, "statSync")
    .mockImplementation(((
      target: nodeFs.PathLike,
      options?: nodeFs.StatSyncOptions,
    ) =>
      hold(
        target,
        realSync(target, options) as nodeFs.Stats,
      )) as typeof nodeFs.statSync);
  const promised = vi
    .spyOn(fs, "stat")
    .mockImplementation((async (target: nodeFs.PathLike) =>
      hold(target, await realAsync(target))) as typeof fs.stat);
  return () => {
    sync.mockRestore();
    promised.mockRestore();
    vi.useRealTimers();
  };
}

/** What a run writes, as the bytes a caller compares. */
function comparable(summaries: BehavioralSummary[]): string {
  return JSON.stringify(summaries);
}

describe("an adapter kept between runs", () => {
  it("reads a changed helper again and says what a fresh adapter says", async () => {
    const dir = await makeProject();
    const kept = adapterFor(dir);
    const before = await kept.extractAll();

    await write(dir, "src/status.ts", statusFile(503));
    const report = kept.refresh();
    const after = await kept.extractAll();

    expect(report.changed).toEqual([path.join(dir, "src/status.ts")]);
    expect(report.startedOver).toBeNull();
    expect(comparable(after)).not.toEqual(comparable(before));
    expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
  });

  it("reads a file written after the refresh, with the cache on and a clock that did not tick", async () => {
    const dir = await makeProject();
    const status = path.join(dir, "src/status.ts");
    const release = holdClockFor(status, Date.now());
    try {
      const withCache = await adapterModuleWithCacheOn();
      const diagnostics: string[] = [];
      const kept = withCache.createTypeScriptAdapter({
        tsConfigFilePath: path.join(dir, "tsconfig.json"),
        frameworks: [pack],
        cacheDir: path.join(dir, ".suss", "cache"),
        onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic.kind),
      });
      await kept.extractAll();

      await write(dir, "src/status.ts", statusFile(503));
      kept.refresh();
      // No refresh after this write. The cache's lookup sees it, so the
      // run checks the kept project against the disk again.
      await write(dir, "src/status.ts", statusFile(504));
      const during = await kept.extractAll();
      kept.refresh();
      const after = await kept.extractAll();

      const fresh = comparable(await freshRun(dir));
      expect(diagnostics).toEqual(["miss", "miss", "partial", "hit"]);
      expect(comparable(during)).toEqual(fresh);
      expect(comparable(after)).toEqual(fresh);
    } finally {
      release();
    }
  });

  it("compares a file again when a write in the same clock tick kept its stamp", async () => {
    const dir = await makeProject();
    const release = holdClockFor(path.join(dir, "src/status.ts"), Date.now());
    try {
      const kept = adapterFor(dir);
      await kept.extractAll();
      kept.refresh();

      await write(dir, "src/status.ts", statusFile(503));
      kept.refresh();
      const after = await kept.extractAll();

      expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
    } finally {
      release();
    }
  });

  it("parses nothing again when a file was written with the same text", async () => {
    const dir = await makeProject();
    const kept = adapterFor(dir);
    await kept.extractAll();

    await write(dir, "src/status.ts", statusFile(200));

    expect(kept.refresh().changed).toEqual([]);
  });

  it("re-reads a file the caller passes even when its stamp did not move", async () => {
    const dir = await makeProject();
    const kept = adapterFor(dir);
    await kept.extractAll();
    const file = path.join(dir, "src/status.ts");
    const { mtime } = await fs.stat(file);
    await fs.writeFile(file, statusFile(201));
    await fs.utimes(file, mtime, mtime);

    kept.refresh([file]);
    const after = await kept.extractAll();

    expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
  });

  it("starts over when a file joins the include set", async () => {
    const dir = await makeProject();
    const kept = adapterFor(dir);
    await kept.extractAll();
    const project = kept.tsProject;

    await write(
      dir,
      "src/invoices.ts",
      "export function get(): number {\n  return 202;\n}",
    );
    kept.refresh();
    const after = await kept.extractAll();

    expect(kept.tsProject).not.toBe(project);
    expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
  });

  it("starts over when the tsconfig it extends moves a path", async () => {
    const dir = await makeProject();
    const mapping = (target: string): string =>
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ES2022",
          moduleResolution: "bundler",
          strict: true,
          paths: { "@status": [target] },
        },
      });
    await write(
      dir,
      "tsconfig.json",
      JSON.stringify({ extends: "./tsconfig.base.json", include: ["src"] }),
    );
    await write(dir, "tsconfig.base.json", mapping("./src/status.ts"));
    await write(dir, "src/teapot.ts", statusFile(418));
    await write(
      dir,
      "src/orders.ts",
      [
        'import { statusFor } from "@status";',
        "export function get(id: string): number {",
        "  return statusFor(id);",
        "}",
      ].join("\n"),
    );
    const kept = adapterFor(dir);
    const before = await kept.extractAll();
    const project = kept.tsProject;

    await write(dir, "tsconfig.base.json", mapping("./src/teapot.ts"));
    kept.refresh();
    const after = await kept.extractAll();

    expect(kept.tsProject).not.toBe(project);
    expect(comparable(after)).not.toEqual(comparable(before));
    expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
  });

  /** Makes `./status` a folder whose package.json says which of two files an import gets. */
  async function withStatusFolder(dir: string) {
    const manifest = (fields: object): Promise<void> =>
      write(dir, "src/status/package.json", JSON.stringify(fields));
    await fs.rm(path.join(dir, "src/status.ts"));
    await write(dir, "src/status/ok.ts", statusFile(200));
    await write(dir, "src/status/teapot.ts", statusFile(418));
    await manifest({ main: "./ok.ts" });
    await clockTick();
    return manifest;
  }

  it("starts over when a package.json changes and the file system's clock is behind", async () => {
    const dir = await makeProject();
    const manifest = await withStatusFolder(dir);
    const now = Date.now();
    const release = holdClockFor(path.join(dir, "src/status"), now, now - 8);
    try {
      const kept = adapterFor(dir);
      await kept.extractAll();

      await manifest({ main: "./teapot.ts" });

      expect(kept.refresh().startedOver).toContain("package.json");
    } finally {
      release();
    }
  });

  it("starts over when a package.json sends an import elsewhere, and not for another field", async () => {
    const dir = await makeProject();
    const manifest = await withStatusFolder(dir);
    const kept = adapterFor(dir);
    await kept.loadProgram();
    const before = await kept.extractAll();

    await manifest({ main: "./ok.ts", description: "Statuses" });
    expect(kept.refresh().startedOver).toBeNull();

    await manifest({ main: "./teapot.ts" });
    const report = kept.refresh();
    const after = await kept.extractAll();

    expect(report.startedOver).toContain("package.json");
    expect(comparable(after)).not.toEqual(comparable(before));
    expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
  });

  it.each([
    ["a file is generated where an import looked for it", {}, "generated/ now"],
    [
      "a .ts file appears beside the .js file an import led to",
      { "generated/client.js": "export const statusFor = () => 418;" },
      "client.ts now",
    ],
  ])(
    "starts over when %s, outside the include set",
    async (_name, already, reason) => {
      const dir = await makeProject();
      for (const [file, text] of Object.entries(already)) {
        await write(dir, file, text);
      }
      await write(
        dir,
        "src/orders.ts",
        [
          'import { statusFor } from "../generated/client";',
          "export function get(id: string): number {",
          "  return statusFor(id);",
          "}",
        ].join("\n"),
      );
      const kept = adapterFor(dir);
      const before = await kept.extractAll();
      expect(kept.refresh().startedOver).toBeNull();

      await write(dir, "generated/client.ts", statusFile(200));
      const report = kept.refresh();
      const after = await kept.extractAll();

      expect(report.startedOver).toContain(reason);
      expect(comparable(after)).not.toEqual(comparable(before));
      expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
    },
  );

  describe("with an installed package", () => {
    const install = async (
      dir: string,
      name: string,
      version: string,
      status: number,
    ): Promise<void> => {
      const at = `node_modules/${name}`;
      await write(
        dir,
        `${at}/package.json`,
        JSON.stringify({ name, version, types: "index.d.ts" }),
      );
      await write(
        dir,
        `${at}/index.d.ts`,
        `export declare function price(): { status: ${status} };\n`,
      );
      await clockTick();
    };
    const importsPricing = (dir: string): Promise<void> =>
      write(
        dir,
        "src/orders.ts",
        'import { price } from "pricing";\nexport function get() {\n  return price();\n}\n',
      );

    it.each([
      ["is installed", null],
      ["gets another version", "1.0.0"],
    ])("starts over when one that a file imports %s", async (_name, had) => {
      const dir = await makeProject();
      await importsPricing(dir);
      if (had !== null) {
        await install(dir, "pricing", had, 200);
      }
      const kept = adapterFor(dir);
      const before = await kept.extractAll();
      expect(kept.refresh().startedOver).toBeNull();

      await install(dir, "found", "1.0.0", 200);
      expect(kept.refresh().startedOver).toBeNull();

      await install(dir, "pricing", "2.0.0", 404);
      const report = kept.refresh();
      const after = await kept.extractAll();

      expect(report.startedOver).toBe("an installed package changed");
      expect(comparable(after)).not.toEqual(comparable(before));
      expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
    });

    it("starts over once when types are installed before it loads a file", async () => {
      const dir = await makeProject();
      const kept = adapterFor(dir);
      expect(kept.refresh().startedOver).toBeNull();

      await install(dir, "@types/pricing", "1.0.0", 200);

      expect(kept.refresh().startedOver).toBe("an installed package changed");
      expect(kept.refresh().startedOver).toBeNull();
    });

    it("starts over when one changes between the run that first read it and the next", async () => {
      const dir = await makeProject();
      await install(dir, "pricing", "1.0.0", 200);
      const kept = adapterFor(dir);
      await kept.extractAll();
      await importsPricing(dir);
      expect(kept.refresh().startedOver).toBeNull();
      await kept.extractAll();

      await install(dir, "pricing", "2.0.0", 404);

      expect(kept.refresh().startedOver).toBe("an installed package changed");
      expect(comparable(await kept.extractAll())).toEqual(
        comparable(await freshRun(dir)),
      );
    });

    it("starts over for an install right after a check, with the file system's clock behind", async () => {
      const dir = await makeProject();
      await install(dir, "pricing", "1.0.0", 200);
      const kept = adapterFor(dir);
      await kept.extractAll();
      expect(kept.refresh().startedOver).toBeNull();
      await importsPricing(dir);
      const now = Date.now();
      const release = holdClockFor(
        path.join(dir, "node_modules"),
        now,
        now - 8,
      );
      try {
        expect(kept.refresh().startedOver).toBeNull();
        await kept.extractAll();

        await install(dir, "pricing", "2.0.0", 404);

        expect(kept.refresh().startedOver).toBe("an installed package changed");
      } finally {
        release();
      }
    });
  });

  it("starts over when a loaded file is deleted", async () => {
    const dir = await makeProject();
    const kept = adapterFor(dir);
    await kept.extractAll();

    await fs.rm(path.join(dir, "src/status.ts"));
    const report = kept.refresh();
    const after = await kept.extractAll();

    expect(report.startedOver).toContain("status.ts");
    expect(comparable(after)).toEqual(comparable(await freshRun(dir)));
  });

  it("loads the program ahead of the first run that needs it", async () => {
    const dir = await makeProject();
    const kept = adapterFor(dir);

    await kept.loadProgram();
    const loaded = kept.tsProject
      .getSourceFiles()
      .map((sourceFile) => path.basename(sourceFile.getFilePath()));

    expect(loaded).toEqual(expect.arrayContaining(["orders.ts", "status.ts"]));
    expect(comparable(await kept.extractAll())).toEqual(
      comparable(await freshRun(dir)),
    );
  });

  it("compares the loaded files with their parse ahead of the first edit", async () => {
    const dir = await makeProject();
    const kept = adapterFor(dir);
    await kept.extractAll();
    // A file changed moments ago is compared on every refresh, so the
    // project's files are made to look a minute old.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    const reads = vi.spyOn(nodeFs, "readFileSync");
    try {
      await kept.loadProgram();
      reads.mockClear();
      kept.refresh();
      const sourceReads = reads.mock.calls.filter(([file]) =>
        String(file).startsWith(path.join(dir, "src")),
      );
      expect(sourceReads).toEqual([]);
    } finally {
      reads.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("an adapter kept for a folder with no tsconfig", () => {
  const adapterForFolder = (dir: string) =>
    createTypeScriptAdapter({
      directory: dir,
      frameworks: [pack],
      cacheDir: null,
    });

  const PRICES = `const { statusFor } = require("./status");
const { price } = require("pricing");
export function get(id) {
  return id === "" ? statusFor(id) : price();
}
`;

  async function makeFolder(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "suss-kept-folder-"));
    tempDirs.push(dir);
    await write(dir, "package.json", JSON.stringify({ name: "prices" }));
    await write(dir, "src/prices.js", PRICES);
    await write(
      dir,
      "src/status.js",
      "module.exports = { statusFor: () => 200 };\n",
    );
    await clockTick();
    return dir;
  }

  const types = "node_modules/@types/pricing";
  const installTypes = async (dir: string): Promise<void> => {
    await write(
      dir,
      `${types}/package.json`,
      JSON.stringify({ name: "@types/pricing", version: "1.0.0" }),
    );
    await write(
      dir,
      `${types}/index.d.ts`,
      "export declare function price(): { status: 404 };\n",
    );
  };

  it.each<[string, boolean, (dir: string) => Promise<void>]>([
    [
      "a changed helper",
      true,
      (dir) =>
        write(
          dir,
          "src/status.js",
          "module.exports = { statusFor: () => 503 };\n",
        ),
    ],
    [
      "a new file",
      false,
      (dir) =>
        write(dir, "src/late.js", "export function get() {\n  return 202;\n}"),
    ],
    ["types installed in the folder", false, installTypes],
  ])(
    "reads %s, and says what a fresh adapter says",
    async (_name, keepsProject, edit) => {
      const dir = await makeFolder();
      const kept = adapterForFolder(dir);
      const before = await kept.extractAll();
      const project = kept.tsProject;

      await edit(dir);
      kept.refresh();
      const after = await kept.extractAll();

      expect(kept.tsProject === project).toBe(keepsProject);
      expect(comparable(after)).not.toEqual(comparable(before));
      expect(comparable(after)).toEqual(
        comparable(await adapterForFolder(dir).extractAll()),
      );
    },
  );
});

describe("a project the caller gives to one adapter after another", () => {
  it.each([
    ["an import", 'import * as status from "./status";'],
    ["a require", 'const status = require("./status");'],
  ])("resolves %s among the files it has now", async (_name, loads) => {
    const readFrom = async (statusPath: string, text: string) => {
      const project = createTestProject();
      project.createSourceFile(statusPath, text);
      project.createSourceFile(
        "/orders.ts",
        `${loads}\nexport function get(id: string) { return status.statusFor(id); }`,
      );
      const summaries = await createTypeScriptAdapter({
        project,
        frameworks: [pack],
      }).extractAll();
      return summaries.map((summary) => summary.location.file);
    };

    await readFrom(
      "/status.js",
      "module.exports = { statusFor() { return 200; } };",
    );

    expect(await readFrom("/status.ts", statusFile(200))).toEqual([
      "/orders.ts",
      "/status.ts",
    ]);
  });
});
