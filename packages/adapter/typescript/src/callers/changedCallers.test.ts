/**
 * Which files a run hashes. Only the cache uses the hashes, so a run
 * without one mustn't make any, and a later run takes those of an
 * unedited file from the cache.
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

import type { PatternPack } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "../adapter.js";

const hashed = vi.hoisted((): string[] => []);

vi.mock("./importUses.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./importUses.js")>();
  const usesIn: typeof real.usesIn = (sourceFile, imports) => {
    hashed.push(sourceFile.getBaseName());
    return real.usesIn(sourceFile, imports);
  };
  return { ...real, usesIn };
});

// A run from source turns the cache off, and these tests need it on.
vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

const pack: PatternPack = {
  name: "test-changed-callers",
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

let dir: string;
let createTypeScriptAdapter: typeof createAdapter;

const write = (name: string, text: string): void =>
  fs.writeFileSync(path.join(dir, "src", name), text);

/** The files a run hashes, by name. */
async function hashedBy(cacheDir: string | null): Promise<string[]> {
  hashed.length = 0;
  await createTypeScriptAdapter({
    tsConfigFilePath: path.join(dir, "tsconfig.json"),
    frameworks: [pack],
    cacheDir,
  }).extractAll();
  return [...hashed].sort();
}

// Another test file may have loaded the adapter without the mocks.
beforeAll(async () => {
  vi.resetModules();
  ({ createTypeScriptAdapter } = await import("../adapter.js"));
});

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-changed-callers-")),
  );
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noLib: true }, include: ["src"] }),
  );
  write("find.ts", "export const find = (id: string) => id;\n");
  write(
    "orders.ts",
    'import { find } from "./find";\nexport const get = () => find("1");\n',
  );
  write("notes.ts", "export const notes = 1;\n");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the files a run hashes", () => {
  it("are none when the cache is off", async () => {
    expect(await hashedBy(null)).toEqual([]);
  });

  it("are all of them on a first run, and then the edited one", async () => {
    const cacheDir = path.join(dir, "cache");
    expect(await hashedBy(cacheDir)).toEqual([
      "find.ts",
      "notes.ts",
      "orders.ts",
    ]);

    write("notes.ts", "export const notes = 2;\n");
    expect(await hashedBy(cacheDir)).toEqual(["notes.ts"]);
  });
});
