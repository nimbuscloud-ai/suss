/**
 * A GraphQL server whose resolvers a function in another file returns,
 * over the extraction cache. The fields belong to the server's file, so
 * an edit to the function has to have the server's file read again. A
 * run from source declines to cache, so `../version.js` is mocked here.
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

vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "../adapter.js";

const PACK: PatternPack = {
  name: "apollo",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "resolver",
      match: {
        type: "resolverMap",
        importModule: "@apollo/server",
        importName: "ApolloServer",
        mapProperty: "resolvers",
      },
      requiresImport: ["@apollo/server"],
    },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

/** A pack that reads every file, as the one for Node does. A file no pack reads isn't searched for uses. */
const FOR_EVERY_FILE: PatternPack = {
  ...PACK,
  name: "every-file",
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["handler"] } },
  ],
};

const SERVER = `
  import { ApolloServer } from "@apollo/server";
  import { deskQueries } from "./desk";
  export const server = new ApolloServer({
    resolvers: { Query: { exhibits: () => [], ...deskQueries() } },
  });
`;

const DESK = `
  import { hours } from "./hours";
  export function deskQueries() { return hours; }
`;

const HOURS = "export const hours = { deskHours: () => 1 };";

let dir: string;
let createTypeScriptAdapter: typeof createAdapter;

function write(name: string, text: string): void {
  fs.writeFileSync(path.join(dir, "src", name), text);
}

async function run(cached: boolean) {
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: [PACK, FOR_EVERY_FILE],
      cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }).extractAll();
    return { summaries, kind: diagnostics.at(-1)?.kind };
  } finally {
    noise.mockRestore();
  }
}

function resolversIn(summaries: readonly BehavioralSummary[]): string[] {
  return summaries
    .filter((summary) => summary.kind === "resolver")
    .map((summary) => summary.identity.name)
    .sort();
}

beforeAll(async () => {
  vi.resetModules();
  ({ createTypeScriptAdapter } = await import("../adapter.js"));
});

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-resolver-map-")),
  );
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noLib: true }, include: ["src"] }),
  );
  write("server.ts", SERVER);
  write("desk.ts", DESK);
  write("hours.ts", HOURS);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("resolvers that a function in another file returns", () => {
  it.each([
    [
      "the function returns another field",
      "desk.ts",
      "export function deskQueries() { return { deskSlots: () => 1 }; }",
      ["Query.deskSlots", "Query.exhibits"],
    ],
    [
      "the object it returns gets a field in a third file",
      "hours.ts",
      "export const hours = { deskHours: () => 1, deskDays: () => 2 };",
      ["Query.deskDays", "Query.deskHours", "Query.exhibits"],
    ],
    [
      "the function starts to return something suss can't read",
      "desk.ts",
      `import { load } from "loader";
       export function deskQueries() { return load("desk"); }`,
      ["Query resolvers", "Query.exhibits"],
    ],
    [
      "a new file adds a field to the object it returns",
      "slots.ts",
      `import { hours } from "./hours";
       (hours as any).deskSlots = () => 1;`,
      ["Query.deskHours", "Query.deskSlots", "Query.exhibits"],
    ],
  ])("are read again when %s", async (_edit, file, text, expected) => {
    const before = await run(true);
    expect(resolversIn(before.summaries)).toEqual([
      "Query.deskHours",
      "Query.exhibits",
    ]);

    write(file, text);

    const partial = await run(true);
    const full = await run(false);
    expect(partial.kind).toBe("partial");
    expect(partial.summaries).toEqual(full.summaries);
    expect(resolversIn(partial.summaries)).toEqual(expected);
  });
});
