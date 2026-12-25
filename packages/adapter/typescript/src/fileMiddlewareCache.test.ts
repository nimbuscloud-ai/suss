/**
 * A file that runs in front of the routes, over the extraction cache.
 * No route imports it, so adding, editing or removing it has to give
 * each route what a run without the cache does. A run from source
 * declines to cache, so `./version.js` is mocked here.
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

import { fileRoutes, statusesByRoute } from "./__fixtures__/fileMiddleware.js";

vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "./adapter.js";

let dir: string;
let createTypeScriptAdapter: typeof createAdapter;

function write(name: string, text: string): void {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

async function run(
  cached: boolean,
  pack: PatternPack = fileRoutes,
): Promise<{
  summaries: BehavioralSummary[];
  kind: CacheDiagnostic["kind"] | undefined;
}> {
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: [pack],
      cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }).extractAll();
    return { summaries, kind: diagnostics.at(-1)?.kind };
  } finally {
    noise.mockRestore();
  }
}

/** What each route sends on a run that reuses some files, checked against a run that reads them all. */
async function sentAfterEdit(): Promise<Record<string, string[]>> {
  const partial = await run(true);
  expect(partial.kind).toBe("partial");
  expect(partial.summaries).toEqual((await run(false)).summaries);
  return statusesByRoute(partial.summaries);
}

const ROUTE = "export function GET() { return Response.json({}); }\n";

function refuses(status: number, matcher = "/orders"): string {
  return `
    export const config = { matcher: ["${matcher}"] };
    export function proxy() { return Response.json({}, { status: ${status} }); }
  `;
}

beforeAll(async () => {
  vi.resetModules();
  ({ createTypeScriptAdapter } = await import("./adapter.js"));
});

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-file-mw-")),
  );
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { noLib: true }, include: ["**/*.ts"] }),
  );
  write("app/orders/route.ts", ROUTE);
  write("app/users/route.ts", ROUTE);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a file that runs in front of the routes, between cached runs", () => {
  it("reaches the routes it covers when it's added, and leaves them when it's removed", async () => {
    await run(true);

    write("proxy.ts", refuses(401));
    expect(await sentAfterEdit()).toEqual({
      "/orders": ["401", "200"],
      "/users": ["200"],
    });

    fs.rmSync(path.join(dir, "proxy.ts"));
    expect(await sentAfterEdit()).toEqual({
      "/orders": ["200"],
      "/users": ["200"],
    });
  });

  it("gives the routes a new status and new paths after an edit", async () => {
    write("proxy.ts", refuses(401));
    await run(true);

    write("proxy.ts", refuses(403));
    expect(await sentAfterEdit()).toEqual({
      "/orders": ["403", "200"],
      "/users": ["200"],
    });

    write("proxy.ts", refuses(403, "/users"));
    expect(await sentAfterEdit()).toEqual({
      "/orders": ["200"],
      "/users": ["403", "200"],
    });
  });

  it("follows an edit to a file the function or its matcher comes from", async () => {
    write("lib/login.ts", refuses(401).replace("const config", "const other"));
    write("lib/paths.ts", `export const ORDERS = "/orders";\n`);
    write(
      "proxy.ts",
      `
        import { ORDERS } from "./lib/paths";
        export { proxy } from "./lib/login";
        export const config = { matcher: [ORDERS] };
      `,
    );
    expect(statusesByRoute((await run(true)).summaries)).toEqual({
      "/orders": ["401", "200"],
      "/users": ["200"],
    });

    write("lib/login.ts", refuses(403).replace("const config", "const other"));
    expect(await sentAfterEdit()).toEqual({
      "/orders": ["403", "200"],
      "/users": ["200"],
    });

    write("lib/paths.ts", `export const ORDERS = "/users";\n`);
    expect(await sentAfterEdit()).toEqual({
      "/orders": ["200"],
      "/users": ["403", "200"],
    });
  });

  it("covers a route added after it", async () => {
    write("proxy.ts", refuses(401, "/:path*"));
    await run(true);

    write("app/items/route.ts", ROUTE);
    expect(await sentAfterEdit()).toEqual({
      "/items": ["401", "200"],
      "/orders": ["401", "200"],
      "/users": ["401", "200"],
    });
  });

  it("is in every route's list of what the app serves beside them once it's added", async () => {
    const pack: PatternPack = {
      ...fileRoutes,
      servedBeside: {
        middleware: {
          files: ["middleware.ts"],
          export: "config",
          property: "matcher",
        },
        patternSyntax: "pathToRegexp",
      },
    };
    const besideRoutes = async (kind: CacheDiagnostic["kind"]) => {
      const cached = await run(true, pack);
      expect(cached.kind).toBe(kind);
      expect(JSON.stringify(cached.summaries)).toBe(
        JSON.stringify((await run(false, pack)).summaries),
      );
      return new Set(
        cached.summaries.map(
          (summary) => readServedBesideMetadata(summary)?.entries.length,
        ),
      );
    };

    expect(await besideRoutes("miss")).toEqual(new Set([0]));
    expect(await besideRoutes("hit")).toEqual(new Set([0]));
    // One that only refuses requests serves nothing, and isn't in the list.
    write("middleware.ts", refuses(401).replace("proxy", "middleware"));
    expect(await besideRoutes("partial")).toEqual(new Set([0]));
    write("middleware.ts", refuses(200).replace("proxy", "middleware"));
    expect(await besideRoutes("partial")).toEqual(new Set([1]));
    expect(await besideRoutes("hit")).toEqual(new Set([1]));
  });
});
