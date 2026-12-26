/**
 * A handler that many clients give their response to, over the extraction
 * cache. Its body is read once and every client gets its paths, so each
 * client has to be read again when the handler changes. A run from source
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

import { fetchRequests } from "./__fixtures__/fetchRequests.js";

vi.mock("./version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));
vi.mock("./helperArguments.js", { spy: true });

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "./adapter.js";

const fetchPack: PatternPack = {
  name: "fetch",
  protocol: "http",
  languages: ["typescript"],
  discovery: [],
  requestRecognizers: fetchRequests(),
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
  responseSemantics: [
    { name: "status", access: "property", semantics: { type: "statusCode" } },
    { name: "json", access: "method", semantics: { type: "body" } },
  ],
};

let dir: string;
let createTypeScriptAdapter: typeof createAdapter;
let helperArguments: typeof import("./helperArguments.js");

function write(name: string, text: string): void {
  fs.writeFileSync(path.join(dir, name), text);
}

function writeAll(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    write(name, text);
  }
}

const handlerFor = (refused: string): string => `
  export async function handle(response: Response) {
    if (${refused}) {
      throw new Error("refused");
    }
    return response.json();
  }
`;

const refusalsAt = (status: number): string => `
  export const isRefused = (response: Response) =>
    response.status === ${status};
`;

const clientOf = (name: string): string => `
  import { handle } from "./handle";
  export function ${name}(id: string) {
    return fetch(\`/api/${name}/\${id}\`).then(handle);
  }
`;

async function run(cached: boolean): Promise<{
  summaries: BehavioralSummary[];
  kind: CacheDiagnostic["kind"] | undefined;
}> {
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: [fetchPack],
      cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }).extractAll();
    return { summaries, kind: diagnostics.at(-1)?.kind };
  } finally {
    noise.mockRestore();
  }
}

/** The statuses that each client's throws are for, by client. */
function refusedIn(
  summaries: readonly BehavioralSummary[],
): Record<string, string[]> {
  return Object.fromEntries(
    summaries
      .filter(({ kind }) => kind === "client")
      .map(({ identity, transitions }) => [
        identity.name,
        transitions
          .filter(({ output }) => output.type === "throw")
          .flatMap(({ conditions }) =>
            [...JSON.stringify(conditions).matchAll(/"value":(\d+)/g)].map(
              ([, status]) => status as string,
            ),
          ),
      ]),
  );
}

beforeAll(async () => {
  vi.resetModules();
  ({ createTypeScriptAdapter } = await import("./adapter.js"));
  helperArguments = await import("./helperArguments.js");
});

beforeEach(() => {
  vi.clearAllMocks();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-shared-")));
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { noLib: true }, include: ["*.ts"] }),
  );
  write("handle.ts", handlerFor("response.status === 404"));
  write("orders.ts", clientOf("orders"));
  write("users.ts", clientOf("users"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a handler that clients in several files share", () => {
  it("is read once", async () => {
    write("carts.ts", clientOf("carts"));

    const { summaries } = await run(false);

    expect(refusedIn(summaries)).toEqual({
      carts: ["404"],
      orders: ["404"],
      users: ["404"],
    });
    expect(helperArguments.namesTakenAgainIn).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      what: "it changes",
      files: { "handle.ts": handlerFor("response.status === 404") },
      edit: { "handle.ts": handlerFor("response.status === 409") },
    },
    {
      what: "a file changes that only the handler imports",
      files: {
        "handle.ts": `import { isRefused } from "./refusals";
          ${handlerFor("isRefused(response)")}`,
        "refusals.ts": refusalsAt(404),
      },
      edit: { "refusals.ts": refusalsAt(409) },
    },
  ])("gives every client its new paths when $what", async ({ files, edit }) => {
    writeAll(files);
    expect(refusedIn((await run(true)).summaries)).toEqual({
      orders: ["404"],
      users: ["404"],
    });

    writeAll(edit);
    const edited = await run(true);

    expect(edited.kind).toBe("partial");
    expect(refusedIn(edited.summaries)).toEqual({
      orders: ["409"],
      users: ["409"],
    });
    expect(edited.summaries).toEqual((await run(false)).summaries);
  });
});
