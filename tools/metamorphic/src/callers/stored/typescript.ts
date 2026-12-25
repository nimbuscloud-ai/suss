/** Runnable TypeScript programs for stored-function caller tests. */

import {
  commonFieldForSeed,
  distractorsFor,
  makeRng,
  shuffle,
} from "../storedWays.js";

import type { StoredWay } from "../storedWays.js";
import type { StoredProgram, StoredWayTable } from "./types.js";

const TRACE_TS = [
  "export const CALL_LOG: Array<[string, string]> = [];",
  'let activeCaller = "";',
  "export function withCaller(name: string, fn: () => void): void {",
  "  const prev = activeCaller;",
  "  activeCaller = name;",
  "  try {",
  "    fn();",
  "  } finally {",
  "    activeCaller = prev;",
  "  }",
  "}",
  "export function recordCall(target: string): void {",
  "  CALL_LOG.push([activeCaller, target]);",
  "}",
  "",
].join("\n");

const TARGETS_TS = [
  'import { recordCall } from "./trace.js";',
  "",
  "export function targetHit(): string {",
  '  recordCall("targetHit");',
  '  return "hit";',
  "}",
  "",
  "export function decoyTarget(): string {",
  '  recordCall("decoyTarget");',
  '  return "decoy";',
  "}",
  "",
  "export function noopHelper(): string {",
  '  return "noop";',
  "}",
  "",
].join("\n");

const RUNNER_TS = [
  'import { decoyDirectCaller, directCaller, indirectCaller, noiseCaller } from "./entry.js";',
  'import { CALL_LOG, withCaller } from "./trace.js";',
  "",
  'withCaller("directCaller", () => { directCaller(); });',
  'withCaller("indirectCaller", () => { indirectCaller(); });',
  'withCaller("noiseCaller", () => { noiseCaller(); });',
  'withCaller("decoyDirectCaller", () => { decoyDirectCaller(); });',
  "console.log(JSON.stringify(CALL_LOG));",
  "",
].join("\n");

const WAYS: StoredWayTable = {
  fieldLiteral: ({ field }) => ({
    setup: [
      `const handlerBox = { ${field}: targetHit };`,
      `const decoyBox = { ${field}: decoyTarget };`,
      "void decoyBox;",
    ].join("\n"),
    body: `return handlerBox.${field}();`,
  }),
  fieldClass: ({ field }) => ({
    setup: [
      "class HandlerBox {",
      `  readonly ${field}: () => string;`,
      "  constructor(fn: () => string) {",
      `    this.${field} = fn;`,
      "  }",
      "}",
      "const handlerBox = new HandlerBox(targetHit);",
      "const decoyBox = new HandlerBox(decoyTarget);",
      "void decoyBox;",
    ].join("\n"),
    body: `return handlerBox.${field}();`,
  }),
  listLoop: ({ rng }) => {
    const ordered = shuffle(rng, ["noopHelper", "targetHit", "noopHelper"]);
    return {
      setup: [
        `const handlers = [${ordered.join(", ")}];`,
        "const unusedList = [decoyTarget];",
        "void unusedList;",
      ].join("\n"),
      body: ["for (const fn of handlers) {", "  fn();", "}"].join("\n"),
    };
  },
  mapByKey: ({ rng }) => {
    const entries = shuffle(rng, [
      "hit: targetHit",
      "decoy: decoyTarget",
      "noop: noopHelper",
    ]);
    return {
      setup: `const handlers: Record<string, () => string> = { ${entries.join(", ")} };`,
      body: 'return handlers["hit"]();',
    };
  },
  boundFunction: () => ({
    setup: [
      "const boundHit = targetHit.bind(null);",
      "const boundDecoy = decoyTarget.bind(null);",
      "void boundDecoy;",
    ].join("\n"),
    body: "return boundHit();",
  }),
  factoryFunction: () => ({
    setup: [
      "function makeInvoker(fn: () => string): () => string {",
      "  return () => fn();",
      "}",
      "const runHit = makeInvoker(targetHit);",
      "const runDecoy = makeInvoker(decoyTarget);",
      "void runDecoy;",
    ].join("\n"),
    body: "return runHit();",
  }),
  twoObjectsCrossFile: () => ({
    files: {
      "/app/holder.ts": [
        "export interface HandlerBag {",
        "  save: () => string;",
        "  skip: () => string;",
        "}",
        "export const appState: { handlers?: HandlerBag } = {};",
        "",
      ].join("\n"),
      "/app/registry.ts": [
        'import { appState } from "./holder.js";',
        'import { decoyTarget, targetHit } from "./targets.js";',
        "",
        "export function wireHandlers(): void {",
        "  appState.handlers = { save: targetHit, skip: decoyTarget };",
        "}",
        "wireHandlers();",
        "",
      ].join("\n"),
    },
    imports: [
      'import { appState } from "./holder.js";',
      'import "./registry.js";',
    ].join("\n"),
    body: "return appState.handlers!.save();",
  }),
  unreadableBetween: ({ rng }) => {
    const entries = shuffle(rng, [
      "hit: targetHit",
      "decoy: decoyTarget",
      "noop: noopHelper",
    ]);
    return {
      setup: `const handlers: Record<string, () => string> = { ${entries.join(", ")} };`,
      body: [
        "const raw = process.env.SUSS_PICK ?? '\"hit\"';",
        "const picked = JSON.parse(raw) as string;",
        "return handlers[picked]();",
      ].join("\n"),
    };
  },
};

export function typescriptStoredProgram(
  way: StoredWay,
  seed: number,
): StoredProgram | null {
  const build = WAYS[way];
  if (build === undefined) {
    return null;
  }

  const rng = makeRng(seed * 31 + way.length);
  const distractors = distractorsFor(seed);
  const snippet = build({ rng, field: commonFieldForSeed(seed) });

  const plainDefs = distractors
    .map(
      (d) =>
        `const ${d.varName} = { id: "${d.idValue}", name: "${d.nameValue}", user: "${d.userValue}" };`,
    )
    .join("\n");
  const plainReads = distractors
    .map((d) => `${d.varName}.id + ${d.varName}.name + ${d.varName}.user`)
    .join(' + "," + ');

  const files: Record<string, string> = {
    "/app/trace.ts": TRACE_TS,
    "/app/targets.ts": TARGETS_TS,
    ...(snippet.files ?? {}),
    "/app/entry.ts": [
      'import { decoyTarget, noopHelper, targetHit } from "./targets.js";',
      ...(snippet.imports === undefined ? [] : [snippet.imports]),
      "",
      plainDefs,
      ...(snippet.setup === undefined ? [] : ["", snippet.setup]),
      "",
      "export function directCaller(): string {",
      "  return targetHit();",
      "}",
      "",
      "export function indirectCaller(): unknown {",
      ...snippet.body.split("\n").map((line) => `  ${line}`),
      "}",
      "",
      "export function noiseCaller(): string {",
      `  return ${plainReads} + noopHelper();`,
      "}",
      "",
      "export function decoyDirectCaller(): string {",
      "  return decoyTarget();",
      "}",
      "",
    ].join("\n"),
  };

  return {
    lang: "typescript",
    way,
    seed,
    files,
    runnerFile: "/app/__run.ts",
    runnerSource: RUNNER_TS,
    targetHit: "targetHit",
    decoyTarget: "decoyTarget",
    callers: {
      direct: "directCaller",
      indirect: "indirectCaller",
      noise: "noiseCaller",
      decoyDirect: "decoyDirectCaller",
    },
  };
}
