/**
 * A framework's config over the extraction cache. No route imports the
 * config or the files it takes its rules from, so an edit of one of them
 * has to give each route what a run without the cache does. A run from
 * source declines to cache, so `./version.js` is mocked here.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { readServedBesideMetadata } from "@suss/behavioral-ir";

import { fileRoutes } from "./__fixtures__/fileMiddleware.js";

vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "./adapter.js";

const pack: PatternPack = {
  ...fileRoutes,
  servedBeside: {
    config: {
      files: ["shop.config.ts", "shop.config.mjs"],
      rules: [{ key: "rewrites", by: "rewrite" }],
      unread: [],
    },
    patternSyntax: "pathToRegexp",
  },
};

let dir: string;
let seen: CacheDiagnostic[] = [];
let createTypeScriptAdapter: typeof createAdapter;

function write(name: string, text: string): void {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

async function run(cached: boolean): Promise<BehavioralSummary[]> {
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    return await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: [pack],
      cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
      onCacheDiagnostic: (diagnostic) => seen.push(diagnostic),
    }).extractAll();
  } finally {
    noise.mockRestore();
  }
}

/** The path of each rewrite on the one route, in a run that uses the cache, checked against one that doesn't. */
async function rewritten(): Promise<(string | undefined)[]> {
  const summaries = await run(true);
  expect(summaries).toEqual(await run(false));
  return summaries.flatMap((summary) =>
    (readServedBesideMetadata(summary)?.entries ?? []).map((one) => one.path),
  );
}

beforeAll(async () => {
  ({ createTypeScriptAdapter } = await import("./adapter.js"));
});

beforeEach(() => {
  seen = [];
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-served-config-")),
  );
  write("tsconfig.json", JSON.stringify({ include: ["**/*.ts"] }));
  write(
    "app/orders/route.ts",
    "export function GET() { return Response.json({}); }\n",
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a config whose rules are in another file", () => {
  it.each([
    ["the program reads", "ts"],
    ["the program leaves out", "mjs"],
  ])("is read again after an edit of a file %s", async (_, extension) => {
    const rules = (source: string): void =>
      write(
        `rules.${extension}`,
        `export const rules = [{ source: "${source}", destination: "/" }];\n`,
      );
    rules("/old");
    write(
      `shop.config.${extension}`,
      `import { rules } from "./rules${extension === "ts" ? "" : ".mjs"}";
       const config = {};
       config.rewrites = async () => rules;
       export default config;\n`,
    );

    expect(await rewritten()).toEqual(["/old"]);
    await run(true);
    expect(seen.at(-1)?.kind).toBe("hit");
    rules("/older");
    expect(await rewritten()).toEqual(["/older"]);
  });
});
