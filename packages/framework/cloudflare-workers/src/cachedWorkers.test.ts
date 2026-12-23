/**
 * A Worker passes its `env` to a function in another file, so what that
 * function reads depends on the Worker. A cached run after either file
 * changes has to say what a run with an empty cache says.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";

import { cloudflareWorkersFramework } from "./index.js";

import type { CacheDiagnostic, PatternPack } from "@suss/extractor";

type Files = Readonly<Record<string, string>>;

const handlers: PatternPack = {
  name: "test-cached-workers",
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

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeInto(dir: string, files: Files): void {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
}

function projectOf(files: Files): string {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-cached-workers-")),
  );
  dirs.push(dir);
  writeInto(dir, {
    "package.json": JSON.stringify({ name: "orders" }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "bundler",
        strict: true,
        types: [],
      },
      include: ["src"],
    }),
    ...files,
  });
  return dir;
}

async function run(
  dir: string,
  cacheDir: string | null,
  diagnostics: CacheDiagnostic[] = [],
): Promise<string> {
  const summaries = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(dir, "tsconfig.json"),
    frameworks: [handlers, cloudflareWorkersFramework()],
    cacheDir,
    onCacheDiagnostic: (one) => diagnostics.push(one),
  }).extractAll();
  return JSON.stringify(summaries);
}

const NO_WORKER = "export const other = 1;\n";

function workerRunning(importing: string, body: string): string {
  return [
    importing,
    "export default {",
    "  async fetch(request: Request, env: any) {",
    `    ${body}`,
    '    return new Response("ok");',
    "  },",
    "};",
    "",
  ].join("\n");
}

const READS_ENV = {
  "src/orders.ts": "export function get(env: any) {\n  return env.SIZE;\n}\n",
};
const PASSES_ENV = workerRunning(
  'import { get } from "./orders";',
  "get(env);",
);

const KEEPS_ENV = {
  "src/kept.ts": [
    "export class Kept {",
    "  constructor(private env: any) {}",
    "  size() {",
    "    return this.env.SIZE;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/orders.ts": [
    'import type { Kept } from "./kept";',
    "export function get(kept: Kept) {",
    "  return kept.size();",
    "}",
    "",
  ].join("\n"),
};
const CONSTRUCTS_KEPT = workerRunning(
  'import { Kept } from "./kept";',
  "new Kept(env);",
);

describe("a cached run of a project with a Worker", () => {
  it.each([
    ["added, then removed", [NO_WORKER, PASSES_ENV, NO_WORKER]],
    ["removed, then added", [PASSES_ENV, NO_WORKER, PASSES_ENV]],
  ])(
    "agrees with a run on an empty cache when the only Worker is %s",
    async (_name, [first = "", ...edits]) => {
      const dir = projectOf({ ...READS_ENV, "src/late.ts": first });
      const cacheDir = path.join(dir, ".suss", "cache");
      let before = await run(dir, cacheDir);

      for (const text of edits) {
        writeInto(dir, { "src/late.ts": text });
        const cached = await run(dir, cacheDir);
        const cold = await run(dir, null);

        expect(cold.includes("SIZE")).not.toBe(before.includes("SIZE"));
        expect(JSON.parse(cached)).toEqual(JSON.parse(cold));
        before = cold;
      }
    },
  );

  it.each(["src/late.ts", "src/worker.ts"])(
    "agrees when the first Worker is added in %s, for a function the handler calls",
    async (worker) => {
      const dir = projectOf({ ...KEEPS_ENV, [worker]: NO_WORKER });
      const cacheDir = path.join(dir, ".suss", "cache");
      const without = await run(dir, cacheDir);
      writeInto(dir, { [worker]: CONSTRUCTS_KEPT });

      const cached = await run(dir, cacheDir);

      expect(without).not.toContain("SIZE");
      expect(cached).toContain("SIZE");
      expect(JSON.parse(cached)).toEqual(JSON.parse(await run(dir, null)));
    },
  );

  it("agrees when a Worker stops passing its env to a function two handlers call, after one of them was edited", async () => {
    const handler =
      'import { size } from "./size";\nexport function get(given: any) {\n  return size(given);\n}\n';
    const dir = projectOf({
      "src/size.ts":
        "export function size(env: any) {\n  return env.SIZE;\n}\n",
      "src/bikes.ts": handler,
      "src/orders.ts": handler,
      "src/worker.ts": workerRunning(
        'import { size } from "./size";',
        "size(env);",
      ),
    });
    const cacheDir = path.join(dir, ".suss", "cache");
    await run(dir, cacheDir);
    // This run takes what it says about `size` from the cache.
    writeInto(dir, { "src/bikes.ts": `${handler}export const more = 1;\n` });
    const before = await run(dir, cacheDir);
    writeInto(dir, { "src/worker.ts": NO_WORKER });

    const cached = await run(dir, cacheDir);
    const cold = await run(dir, null);

    expect(cold).not.toBe(before);
    expect(JSON.parse(cached)).toEqual(JSON.parse(cold));
  });

  // The Worker's file is walked before or after the handler's, by name.
  it.each(["src/late.ts", "src/worker.ts"])(
    "agrees when only the handler is edited and the Worker is in %s",
    async (worker) => {
      const dir = projectOf({ ...KEEPS_ENV, [worker]: CONSTRUCTS_KEPT });
      const cacheDir = path.join(dir, ".suss", "cache");
      const diagnostics: CacheDiagnostic[] = [];
      await run(dir, cacheDir);
      writeInto(dir, {
        "src/orders.ts": `${KEEPS_ENV["src/orders.ts"]}// more\n`,
      });

      const cached = await run(dir, cacheDir, diagnostics);

      expect(JSON.parse(cached)).toEqual(JSON.parse(await run(dir, null)));
      expect(diagnostics.at(-1)?.partial?.rootsReextracted).toBe(1);
    },
  );
});
