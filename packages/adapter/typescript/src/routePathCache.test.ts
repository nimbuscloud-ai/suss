/**
 * The path of a route file when two folders with the same project share
 * one extraction cache, as every worktree of a repository does. A folder
 * called like the routing directory must not show in the other's paths.
 * A run from source declines to cache, so `./version.js` is mocked here.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fileRoutes } from "./__fixtures__/fileMiddleware.js";

vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { BehavioralSummary } from "@suss/behavioral-ir";

const HANDLER = "export function GET() { return Response.json({}); }\n";

const PROJECT = {
  "package.json": `{ "name": "shop" }`,
  "tsconfig.json": `{ "include": ["**/*.ts"] }`,
  "app/api/orders/route.ts": HANDLER,
  "lib/route.ts": HANDLER,
};

describe("a project checked out in two folders with one cache", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-route-path-")),
    );
    for (const folder of ["app", "shop"]) {
      for (const [name, text] of Object.entries(PROJECT)) {
        const file = path.join(dir, folder, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
    }
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function run(
    folder: string,
    cacheDir: string | null,
  ): Promise<BehavioralSummary[]> {
    const { createTypeScriptAdapter } = await import("./adapter.js");
    const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      return await createTypeScriptAdapter({
        tsConfigFilePath: path.join(dir, folder, "tsconfig.json"),
        projectRoot: path.join(dir, folder),
        frameworks: [fileRoutes],
        cacheDir,
      }).extractAll();
    } finally {
      noise.mockRestore();
    }
  }

  function pathsOf(summaries: readonly BehavioralSummary[]): unknown[] {
    return summaries.flatMap(({ identity }) => {
      const semantics = identity.boundaryBinding?.semantics;
      return semantics?.name === "rest" ? [semantics.path] : [];
    });
  }

  it.each([
    ["app", "shop"],
    ["shop", "app"],
  ])("has the same paths in %s and then in %s", async (first, second) => {
    const cacheDir = path.join(dir, "cache");
    expect(pathsOf(await run(first, cacheDir))).toEqual(["/api/orders"]);

    const cached = await run(second, cacheDir);
    expect(pathsOf(cached)).toEqual(["/api/orders"]);
    expect(cached).toEqual(await run(second, null));
  });
});
