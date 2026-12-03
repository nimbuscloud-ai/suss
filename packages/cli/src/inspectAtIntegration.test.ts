/**
 * `suss inspect --at`, on one small app per language. Each app serves
 * `POST /notes` and four routes around it, and is read with `extract`.
 * The bar is that a route printed alone is the route's block in the full
 * render, line for line.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { summaryIdentifier } from "@suss/behavioral-ir";

import { extract } from "./extract.js";
import { readSummaryFilesFromDir, renderSummaryTrees } from "./inspect.js";
import { inspectGroups } from "./inspectAt.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const fixtures = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures",
);

let scratch: string;

beforeAll(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "suss-inspect-at-"));
});

afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

function printed(run: () => number): { out: string; code: number } {
  const write = process.stdout.write.bind(process.stdout);
  let out = "";
  process.stdout.write = ((chunk: string) => {
    out += chunk;
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = run();
    return { out, code };
  } finally {
    process.stdout.write = write;
  }
}

/**
 * The blocks of a render, keyed by their heading. The three characters
 * that draw the tree are dropped, because they depend on which siblings
 * print beside the block and a lone block always comes last.
 */
function blocksOf(text: string): Map<string, string[]> {
  const blocks = new Map<string, string[]>();
  let heading: string | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("├─ ") || line.startsWith("└─ ")) {
      // A client and the handler it calls print the same route, so the
      // kind of unit is part of the key.
      heading = line.slice(3).split(/ \| |\)/)[0] ?? line;
      blocks.set(heading, [line.slice(3)]);
      continue;
    }

    const inBlock = /^( {3}|│ {2})/.test(line);
    if (heading !== null && inBlock) {
      blocks.get(heading)?.push(line.slice(3));
    } else {
      heading = null;
    }
  }
  return blocks;
}

const APPS: ReadonlyArray<{
  language: string;
  read: (output: string) => Promise<BehavioralSummary[]>;
  file: string;
}> = [
  {
    language: "TypeScript",
    read: (output) =>
      extract({
        tsconfig: path.join(fixtures, "route-callers-typescript/tsconfig.json"),
        frameworks: ["express", "fetch"],
        output,
        noCache: true,
        quiet: true,
      }),
    file: "server.ts",
  },
  {
    language: "Python",
    read: (output) =>
      extract({
        dir: path.join(fixtures, "route-callers-python"),
        lang: "python",
        frameworks: ["fastapi", "httpx"],
        output,
        noCache: true,
        quiet: true,
      }),
    file: "main.py",
  },
  {
    language: "Ruby",
    read: (output) => {
      const app = path.join(fixtures, "route-callers-ruby");
      const config = path.join(scratch, "rails.json");
      fs.writeFileSync(
        config,
        JSON.stringify({
          root: path.join(app, "app"),
          routesFile: path.join(app, "config/routes.rb"),
        }),
      );
      return extract({
        dir: app,
        lang: "ruby",
        frameworks: [`rails=${config}`, "net-http"],
        output,
        noCache: true,
        quiet: true,
      });
    },
    file: "notes_controller.rb",
  },
];

describe.each(APPS)("inspect --at, in $language", (app) => {
  let groups: BehavioralSummary[][];
  let full: Map<string, string[]>;

  beforeAll(async () => {
    const dir = path.join(scratch, app.language);
    fs.mkdirSync(dir, { recursive: true });
    await app.read(path.join(dir, "0-extract.json"));
    groups = readSummaryFilesFromDir(dir);
    const all = groups.flat();
    full = blocksOf(renderSummaryTrees(all, all).text);
  }, 120_000);

  it("prints a route's block as the full render prints it", () => {
    const { out, code } = printed(() =>
      inspectGroups({ groups, at: "POST /notes" }),
    );
    expect(code).toBe(0);
    const handler = [...full.keys()].find((key) =>
      /^POST \/notes +\(\w+ handler$/.test(key),
    ) as string;
    expect(handler).toBeDefined();
    expect(blocksOf(out).get(handler)).toEqual(full.get(handler));
    expect(out).toMatch(/\n\d+ summar(y|ies)\.\n$/);
  });

  it("prints a file's units and no others", () => {
    const { out, code } = printed(() =>
      inspectGroups({ groups, at: app.file }),
    );
    expect(code).toBe(0);
    const inFile = groups
      .flat()
      .filter((s) => s.location.file.endsWith(`/${app.file}`)).length;
    expect(inFile).toBeGreaterThan(1);
    expect(out).toContain(`\n${inFile} summaries.\n`);
    expect(inFile).toBeLessThan(groups.flat().length);
  });

  it("prints one function by its summary id", () => {
    const route = groups.flat().find((s) => s.kind === "handler");
    expect(route).toBeDefined();
    const { out, code } = printed(() =>
      inspectGroups({
        groups,
        at: summaryIdentifier(route as BehavioralSummary),
      }),
    );
    expect(code).toBe(0);
    expect(out).toMatch(/\n1 summary\.\n$/);
  });

  it("says so and fails when the target matches nothing", () => {
    const { out, code } = printed(() =>
      inspectGroups({ groups, at: "GET /no/such/route" }),
    );
    expect(code).toBe(1);
    expect(out).toContain(
      "There is nothing at GET /no/such/route in these summaries",
    );
  });

  it("prints every route the way the full render does", () => {
    const routes = [...full.keys()].filter((key) =>
      /^(GET|POST|PUT|PATCH|DELETE) \S+ +\(\w+ handler$/.test(key),
    );
    expect(routes.length).toBeGreaterThanOrEqual(4);
    for (const key of routes) {
      const route = key.split(" ").slice(0, 2).join(" ");
      const { out, code } = printed(() => inspectGroups({ groups, at: route }));
      expect(code, route).toBe(0);
      expect(blocksOf(out).get(key), route).toEqual(full.get(key));
    }
  });
});
