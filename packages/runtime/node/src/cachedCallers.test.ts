/**
 * What a caller in another file passes in can change what a handler does,
 * though nothing the handler reads has changed. A cached run after that
 * caller comes or goes has to say what a run with an empty cache says.
 */

import nodeFs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";

import nodeRuntimePack from "./index.js";

import type { PatternPack } from "@suss/extractor";

const handlers: PatternPack = {
  name: "test-cached-callers",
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

const NO_CALL = "export const other = 1;\n";

const CASES: Record<string, { files: Record<string, string>; caller: string }> =
  {
    "the environment passed to the handler": {
      files: {
        "src/orders.ts":
          "export function get(env: any) {\n  return env.SIZE;\n}\n",
      },
      caller: 'import { get } from "./orders";\nget(process.env);\n',
    },
    "the environment passed to a helper": {
      files: {
        "src/orders.ts":
          'import { size } from "./size";\nexport function get(id: any) {\n  return size(id);\n}\n',
        "src/size.ts":
          "export function size(env: any) {\n  return env.SIZE;\n}\n",
      },
      caller: 'import { size } from "./size";\nsize(process.env);\n',
    },
    "an output stream passed to the handler": {
      files: {
        "src/orders.ts":
          'export function get(out: any) {\n  out.write("a");\n  return 1;\n}\n',
      },
      caller: 'import { get } from "./orders";\nget(process.stdout);\n',
    },
  };

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeInto(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    nodeFs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    nodeFs.writeFileSync(path.join(dir, rel), text);
  }
}

function projectOf(files: Record<string, string>): string {
  const dir = nodeFs.realpathSync(
    nodeFs.mkdtempSync(path.join(os.tmpdir(), "suss-cached-callers-")),
  );
  tempDirs.push(dir);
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
    "src/env.d.ts": "declare const process: any;\n",
    ...files,
  });
  return dir;
}

function run(dir: string, cacheDir: string | null) {
  return createTypeScriptAdapter({
    tsConfigFilePath: path.join(dir, "tsconfig.json"),
    frameworks: [handlers, nodeRuntimePack()],
    cacheDir,
  }).extractAll();
}

describe("a cached run after a caller in another file comes or goes", () => {
  it.each(
    Object.entries(CASES).flatMap(([name, one]) => [
      { name, ...one, order: [NO_CALL, one.caller, NO_CALL], first: "added" },
      { name, ...one, order: [one.caller, NO_CALL], first: "removed" },
    ]),
  )(
    "agrees with a run on an empty cache about $name, with the call $first first",
    async ({ files, order }) => {
      const [start = "", ...edits] = order;
      const dir = projectOf({ ...files, "src/late.ts": start });
      const cacheDir = path.join(dir, ".suss", "cache");
      const besideTheCaller = (summaries: Awaited<ReturnType<typeof run>>) =>
        summaries.filter((one) => !one.location.file.endsWith("late.ts"));
      let before = await run(dir, cacheDir);

      for (const text of edits) {
        writeInto(dir, { "src/late.ts": text });
        const cached = await run(dir, cacheDir);
        const cold = await run(dir, null);

        expect(besideTheCaller(cold)).not.toEqual(besideTheCaller(before));
        expect(cached).toEqual(cold);
        before = cold;
      }
    },
  );
});
