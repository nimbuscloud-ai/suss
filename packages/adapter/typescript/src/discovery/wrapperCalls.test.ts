/**
 * How often a run reads the library calls that wrappers make. The pass
 * over wrappers needs the calls discovery found, which it takes from the
 * walk, and it reads a file itself only when the walk took that file from
 * the cache. A run from source declines to cache, so `../version.js` is
 * mocked here.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Node } from "ts-morph";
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

import { fetchRequests } from "../__fixtures__/fetchRequests.js";

import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "../adapter.js";

/** The fetch calls the pack's hook was asked about, as they are written. */
let read: string[] = [];

const PACK: PatternPack = {
  name: "fetch",
  protocol: "http",
  languages: ["typescript"],
  discovery: [],
  requestRecognizers: fetchRequests().map((hook) =>
    Object.assign((...asked: Parameters<typeof hook>) => {
      const [call] = asked;
      if (call instanceof Node && call.getText().startsWith("fetch(")) {
        read.push(call.getText());
      }
      return hook(...asked);
    }, hook),
  ),
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

const API = `
  export function get(path: string) { return fetch(path); }
  export function put(path: string) { return fetch(path, { method: "PUT" }); }
`;

/** Two callers with different paths, since one caller's path would be read as the wrapper's own. */
function callersOf(path: string): string {
  return `
    import { get, put } from "./api";
    export function list() { return get("${path}"); }
    export function save() { return put("${path}"); }
  `;
}

let dir: string;
let createTypeScriptAdapter: typeof createAdapter;

function write(name: string, text: string): void {
  fs.writeFileSync(path.join(dir, "src", name), text);
}

/** The requests with the files that make them, the fetch calls the run read, and how much of the cache it used. */
async function run(cached: boolean): Promise<{
  requests: string[];
  calls: string[];
  kind: CacheDiagnostic["kind"] | undefined;
}> {
  read = [];
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: [PACK],
      cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }).extractAll();
    const requests = summaries.flatMap(({ identity, location }) => {
      const semantics = identity.boundaryBinding?.semantics;
      const file = path.basename(location.file);
      return semantics?.name === "rest"
        ? [`${file}: ${semantics.method} ${semantics.path}`]
        : [];
    });
    return {
      requests: requests.sort(),
      calls: [...read].sort(),
      kind: diagnostics.at(-1)?.kind,
    };
  } finally {
    noise.mockRestore();
  }
}

beforeAll(async () => {
  vi.resetModules();
  ({ createTypeScriptAdapter } = await import("../adapter.js"));
});

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-wrapper-calls-")),
  );
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noLib: true }, include: ["src"] }),
  );
  write("api.ts", API);
  write("users.ts", callersOf("/users"));
  write("orders.ts", callersOf("/orders"));
  write("other.ts", "export const other = 1;");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the library calls that wrappers make", () => {
  const CALLS = ["fetch(path)", 'fetch(path, { method: "PUT" })'];

  it("reads each call once on a first run", async () => {
    const { requests, calls } = await run(false);

    expect(requests).toEqual(
      expect.arrayContaining([
        "orders.ts: GET /orders",
        "orders.ts: PUT /orders",
        "users.ts: GET /users",
        "users.ts: PUT /users",
      ]),
    );
    expect(calls).toEqual(CALLS);
  });

  it("reads them again in a file the run takes from the cache", async () => {
    const first = await run(true);
    write("other.ts", "export const other = 2;");

    const partial = await run(true);
    expect(partial.kind).toBe("partial");
    expect(partial.calls).toEqual(CALLS);
    expect(partial.requests).toEqual(first.requests);
  });
});
