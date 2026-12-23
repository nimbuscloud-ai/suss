/**
 * The cache can keep the summary of a reached function although something
 * it calls has changed. Its summary then goes through the passes with
 * what they wrote in an earlier run. This finds every place the passes
 * write to, by comparing the summaries from before and after them, leaves
 * something in each of those places, and expects a run to say the same as
 * without it.
 *
 * A pass is checked when the project below gives it something to write.
 */

import { beforeEach, expect, it, vi } from "vitest";

import { createTestProject } from "@suss/test-project";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

/** A run calls these with the functions it reached, before and after the passes. */
const around = vi.hoisted(() => ({
  before: (_reached: BehavioralSummary[]): void => {},
  after: (_reached: BehavioralSummary[]): void => {},
}));

vi.mock("./wholeRunPasses.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./wholeRunPasses.js")>();
  const addFromWholeRun: typeof real.addFromWholeRun = (summaries, run) => {
    const reached = summaries.filter(
      ({ identity }) => identity.boundaryBinding?.recognition === "reachable",
    );
    around.before(reached);
    const all = real.addFromWholeRun(summaries, run);
    around.after(reached);
    return all;
  };
  return { ...real, addFromWholeRun };
});

const entryPack: PatternPack = {
  name: "test-entry",
  protocol: "in-process",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["run"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

const exitPack: PatternPack = {
  name: "test-exit",
  protocol: "in-process",
  languages: ["typescript"],
  discovery: [],
  terminals: [
    {
      kind: "exit",
      inEveryUnit: true,
      match: { type: "functionCall", functionName: "process.exit" },
      extraction: { statusCode: { from: "argument", position: 0 } },
    },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

const PROJECT = {
  "/entry.ts": `import { code } from "./code";
import { guarded } from "./guarded";
export function run(id: string) {
  guarded(id);
  process.exit(code());
}
`,
  "/code.ts": "export function code() {\n  return 1;\n}\n",
  "/guarded.ts": `import { ids } from "./ids";
export function guarded(id: string) {
  try {
    ids.check(id);
  } catch (err) {
    throw err;
  }
}
`,
  "/ids.ts": `export const ids = {
  check(id: string) {
    if (id === "") {
      throw new RangeError("no id");
    }
  },
};
`,
};

async function extractProject(): Promise<void> {
  // Another test file may have loaded the adapter with the passes as they are.
  vi.resetModules();
  const { createTypeScriptAdapter } = await import("./adapter.js");
  const project = createTestProject();
  for (const [path, text] of Object.entries(PROJECT)) {
    project.createSourceFile(path, text);
  }
  await createTypeScriptAdapter({
    project,
    frameworks: [entryPack, exitPack],
  }).extractAll();
}

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const jsonOf = (value: unknown): Json => JSON.parse(JSON.stringify(value));

/** Every key that `after` has a new value under, by its path, with that value. */
function written(
  before: Json | undefined,
  after: Json,
  at: string[] = [],
): [path: string, value: Json][] {
  if (JSON.stringify(before) === JSON.stringify(after)) {
    return [];
  }

  if (Array.isArray(after) && Array.isArray(before)) {
    return after.flatMap((one, i) => written(before[i], one, [...at, "*"]));
  }

  if (!isObject(after)) {
    return [[at.join("."), after]];
  }
  return Object.entries(after).flatMap(([key, one]) =>
    written(isObject(before) ? before[key] : undefined, one, [...at, key]),
  );
}

/** Writes the value at a path, in every entry of a list the path goes through. */
function leaveAt(owner: Json, path: readonly string[], value: Json): void {
  const [key = "", ...rest] = path;
  if (Array.isArray(owner)) {
    for (const one of owner) {
      leaveAt(one, rest, value);
    }
    return;
  }

  if (!isObject(owner)) {
    return;
  }

  if (rest.length === 0) {
    owner[key] = value;
    return;
  }

  owner[key] ??= {};
  leaveAt(owner[key] as Json, rest, value);
}

beforeEach(() => {
  around.before = () => {};
  around.after = () => {};
});

it("replaces what an earlier run left on the summary of a reached function", async () => {
  let before: Json = [];
  let fresh: Json = [];
  around.before = (reached) => {
    before = jsonOf(reached);
  };
  around.after = (reached) => {
    fresh = jsonOf(reached);
  };
  await extractProject();

  const places = new Map(written(before, fresh));
  expect([...places.keys()].sort()).toEqual([
    "*.metadata.moduleImports",
    "*.metadata.process.exitCodeFrom",
    "*.transitions.*.metadata.rethrow.possibleSources",
  ]);

  let again: Json = [];
  around.before = (reached) => {
    for (const [path, value] of places) {
      leaveAt(reached as unknown as Json, path.split("."), value);
    }
  };
  around.after = (reached) => {
    again = jsonOf(reached);
  };
  await extractProject();
  expect(again).toEqual(fresh);
});
