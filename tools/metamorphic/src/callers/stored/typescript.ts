/** Runnable TypeScript programs for stored-function and receiver caller tests. */

import {
  commonFieldForSeed,
  distractorsFor,
  makeRng,
  shuffle,
} from "../storedWays.js";

import type { StoredWay } from "../storedWays.js";
import type {
  StoredProgram,
  StoredSnippet,
  StoredWayTable,
  TargetSpec,
} from "./types.js";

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

const ACCOUNT_FILES_TS: Readonly<Record<string, string>> = {
  "/app/gold.ts": [
    'import { recordCall } from "./trace.js";',
    "",
    "export class Gold {",
    "  close(): string {",
    '    recordCall("Gold.close");',
    '    return "gold";',
    "  }",
    "}",
    "",
  ].join("\n"),
  "/app/plain.ts": [
    'import { recordCall } from "./trace.js";',
    "",
    "export class Plain {",
    "  close(): string {",
    '    recordCall("Plain.close");',
    '    return "plain";',
    "  }",
    "}",
    "",
  ].join("\n"),
  "/app/decoyAccount.ts": [
    'import { recordCall } from "./trace.js";',
    "",
    "export class DecoyAccount {",
    "  close(): string {",
    '    recordCall("DecoyAccount.close");',
    '    return "decoy";',
    "  }",
    "}",
    "",
  ].join("\n"),
};

const ACCOUNT_IMPORTS_TS = [
  'import { DecoyAccount } from "./decoyAccount.js";',
  'import { Gold } from "./gold.js";',
  'import { Plain } from "./plain.js";',
].join("\n");

const ACCOUNT_TARGETS_TS: readonly TargetSpec[] = [
  {
    logName: "Gold.close",
    label: "Gold.close",
    fileSuffix: "gold.ts",
    askName: "close",
  },
  {
    logName: "Plain.close",
    label: "Plain.close",
    fileSuffix: "plain.ts",
    askName: "close",
  },
  {
    logName: "DecoyAccount.close",
    label: "DecoyAccount.close",
    fileSuffix: "decoyAccount.ts",
    askName: "close",
    decoy: true,
  },
];

function conditionalReceiverSnippet(body: string): StoredSnippet {
  return {
    files: ACCOUNT_FILES_TS,
    imports: ACCOUNT_IMPORTS_TS,
    directBody: "return new Gold().close();",
    directSecondBody: "return new Plain().close();",
    decoyDirectBody: "return new DecoyAccount().close();",
    indirectParams: "flag: boolean",
    indirectCalls: ["true", "false"],
    body,
    targets: ACCOUNT_TARGETS_TS,
    expectedRuntime: {
      "Gold.close": ["directCaller", "indirectCaller"],
      "Plain.close": ["directSecond", "indirectCaller"],
      "DecoyAccount.close": ["decoyDirectCaller"],
    },
  };
}

const DEFAULT_TARGETS_TS: readonly TargetSpec[] = [
  { logName: "targetHit", askName: "targetHit" },
  { logName: "decoyTarget", askName: "decoyTarget", decoy: true },
];

const DEFAULT_EXPECTED_TS: Readonly<Record<string, readonly string[]>> = {
  targetHit: ["directCaller", "indirectCaller"],
  decoyTarget: ["decoyDirectCaller"],
};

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
      allowDecoyCaller: "indirectCaller",
      noteMode: "required",
    };
  },
  receiverTernary: () =>
    conditionalReceiverSnippet(
      "return (flag ? new Gold() : new Plain()).close();",
    ),
  receiverLocal: () =>
    conditionalReceiverSnippet(
      [
        "const acct = flag ? new Gold() : new Plain();",
        "return acct.close();",
      ].join("\n"),
    ),
  receiverTwoAssignments: () =>
    conditionalReceiverSnippet(
      [
        "let acct: Gold | Plain;",
        "if (flag) {",
        "  acct = new Gold();",
        "} else {",
        "  acct = new Plain();",
        "}",
        "return acct.close();",
      ].join("\n"),
    ),
  subclassOrBase: () => ({
    files: {
      "/app/base.ts": [
        'import { recordCall } from "./trace.js";',
        "",
        "export class Base {",
        "  close(): string {",
        '    recordCall("Base.close");',
        '    return "base";',
        "  }",
        "}",
        "",
      ].join("\n"),
      "/app/derived.ts": [
        'import { Base } from "./base.js";',
        'import { recordCall } from "./trace.js";',
        "",
        "export class Derived extends Base {",
        "  override close(): string {",
        '    recordCall("Derived.close");',
        '    return "derived";',
        "  }",
        "}",
        "",
      ].join("\n"),
      "/app/decoyAccount.ts": ACCOUNT_FILES_TS[
        "/app/decoyAccount.ts"
      ] as string,
    },
    imports: [
      'import { Base } from "./base.js";',
      'import { DecoyAccount } from "./decoyAccount.js";',
      'import { Derived } from "./derived.js";',
    ].join("\n"),
    directBody: "return new Derived().close();",
    directSecondBody: "return new Base().close();",
    decoyDirectBody: "return new DecoyAccount().close();",
    indirectParams: "flag: boolean",
    indirectCalls: ["true", "false"],
    body: "return (flag ? new Derived() : new Base()).close();",
    targets: [
      {
        logName: "Derived.close",
        label: "Derived.close",
        fileSuffix: "derived.ts",
        askName: "close",
      },
      {
        logName: "Base.close",
        label: "Base.close",
        fileSuffix: "base.ts",
        askName: "close",
      },
      {
        logName: "DecoyAccount.close",
        label: "DecoyAccount.close",
        fileSuffix: "decoyAccount.ts",
        askName: "close",
        decoy: true,
      },
    ],
    expectedRuntime: {
      "Derived.close": ["directCaller", "indirectCaller"],
      "Base.close": ["directSecond", "indirectCaller"],
      "DecoyAccount.close": ["decoyDirectCaller"],
    },
  }),
  receiverFromEntry: ({ rng }) => {
    const entries = shuffle(rng, ["gold: new Gold()", "plain: new Plain()"]);
    return {
      files: ACCOUNT_FILES_TS,
      imports: ACCOUNT_IMPORTS_TS,
      setup: `const accounts = { ${entries.join(", ")} };`,
      directBody: "return new Plain().close();",
      decoyDirectBody: "return new Gold().close();",
      body: 'return accounts["plain"].close();',
      targets: [
        {
          logName: "Plain.close",
          label: "Plain.close",
          fileSuffix: "plain.ts",
          askName: "close",
        },
        {
          logName: "Gold.close",
          label: "Gold.close",
          fileSuffix: "gold.ts",
          askName: "close",
          decoy: true,
        },
      ],
      expectedRuntime: {
        "Plain.close": ["directCaller", "indirectCaller"],
        "Gold.close": ["decoyDirectCaller"],
      },
    };
  },
  importedConst: () => ({
    setup: [
      "const run = targetHit;",
      "const skip = decoyTarget;",
      "void skip;",
    ].join("\n"),
    body: "return run();",
  }),
  importedObject: () => ({
    setup: "const api = { get: targetHit, skip: decoyTarget };",
    body: "return api.get();",
  }),
  importedClassField: () => ({
    setup: [
      "class ApiClient {",
      "  readonly get = targetHit;",
      "  readonly skip = decoyTarget;",
      "}",
      "const api = new ApiClient();",
    ].join("\n"),
    body: "return api.get();",
  }),
  importedThirdFileObject: () => ({
    files: {
      "/app/api.ts": [
        'import { decoyTarget, targetHit } from "./targets.js";',
        "",
        "export const api = { get: targetHit, skip: decoyTarget };",
        "",
      ].join("\n"),
    },
    imports: 'import { api } from "./api.js";',
    body: "return api.get();",
  }),
  sameMethodUnreadReceiver: () => ({
    files: {
      "/app/account.ts": [
        'import { recordCall } from "./trace.js";',
        "",
        "export class Account {",
        "  close(): string {",
        '    recordCall("Account.close");',
        '    return "closed";',
        "  }",
        "}",
        "",
      ].join("\n"),
      "/app/decoyAccount.ts": ACCOUNT_FILES_TS[
        "/app/decoyAccount.ts"
      ] as string,
    },
    runnerFiles: {
      "/app/node_modules/ext-thing/package.json": JSON.stringify({
        name: "ext-thing",
        type: "module",
        main: "index.ts",
      }),
      "/app/node_modules/ext-thing/index.ts": [
        'import { Account } from "../../account.js";',
        "export function loadThing(): { close(): string } {",
        "  return new Account();",
        "}",
        "",
      ].join("\n"),
    },
    imports: [
      'import { loadThing } from "ext-thing";',
      'import { Account } from "./account.js";',
      'import { DecoyAccount } from "./decoyAccount.js";',
    ].join("\n"),
    directBody: "return new Account().close();",
    decoyDirectBody: "return new DecoyAccount().close();",
    body: "const thing = loadThing();\nreturn thing.close();",
    targets: [
      {
        logName: "Account.close",
        label: "Account.close",
        fileSuffix: "account.ts",
        askName: "close",
      },
      {
        logName: "DecoyAccount.close",
        label: "DecoyAccount.close",
        fileSuffix: "decoyAccount.ts",
        askName: "close",
        decoy: true,
      },
    ],
    expectedRuntime: {
      "Account.close": ["directCaller", "indirectCaller"],
      "DecoyAccount.close": ["decoyDirectCaller"],
    },
    noteMode: "required",
  }),
  functionGivenAway: () => ({
    runnerFiles: {
      "/app/node_modules/ext-registry/package.json": JSON.stringify({
        name: "ext-registry",
        type: "module",
        main: "index.ts",
      }),
      "/app/node_modules/ext-registry/index.ts": [
        "export const registry = {",
        "  add(fn: () => string): string {",
        "    return fn();",
        "  },",
        "};",
        "",
      ].join("\n"),
    },
    imports: 'import { registry } from "ext-registry";',
    body: "return registry.add(targetHit);",
    noteMode: "required",
  }),
  everyCallFollowed: () => ({
    body: "return noopHelper();",
    expectedRuntime: {
      targetHit: ["directCaller"],
      decoyTarget: ["decoyDirectCaller"],
    },
    noteMode: "forbidden",
  }),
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

  const entryCallers = [
    "directCaller",
    ...(snippet.directSecondBody === undefined ? [] : ["directSecond"]),
    "indirectCaller",
    "noiseCaller",
    "decoyDirectCaller",
  ];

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
      `  ${snippet.directBody ?? "return targetHit();"}`,
      "}",
      ...(snippet.directSecondBody === undefined
        ? []
        : [
            "",
            "export function directSecond(): string {",
            `  ${snippet.directSecondBody}`,
            "}",
          ]),
      "",
      `export function indirectCaller(${snippet.indirectParams ?? ""}): unknown {`,
      ...snippet.body.split("\n").map((line) => `  ${line}`),
      "}",
      "",
      "export function noiseCaller(): string {",
      `  return ${plainReads} + noopHelper();`,
      "}",
      "",
      "export function decoyDirectCaller(): string {",
      `  ${snippet.decoyDirectBody ?? "return decoyTarget();"}`,
      "}",
      "",
    ].join("\n"),
  };

  const indirectRuns = (snippet.indirectCalls ?? [""]).map(
    (arg) => `withCaller("indirectCaller", () => { indirectCaller(${arg}); });`,
  );
  const runnerSource = [
    `import { ${entryCallers.join(", ")} } from "./entry.js";`,
    'import { CALL_LOG, withCaller } from "./trace.js";',
    "",
    'withCaller("directCaller", () => { directCaller(); });',
    ...(snippet.directSecondBody === undefined
      ? []
      : ['withCaller("directSecond", () => { directSecond(); });']),
    ...indirectRuns,
    'withCaller("noiseCaller", () => { noiseCaller(); });',
    'withCaller("decoyDirectCaller", () => { decoyDirectCaller(); });',
    "console.log(JSON.stringify(CALL_LOG));",
    "",
  ].join("\n");

  return {
    lang: "typescript",
    way,
    seed,
    files,
    ...(snippet.runnerFiles === undefined
      ? {}
      : { runnerFiles: snippet.runnerFiles }),
    runnerFile: "/app/__run.ts",
    runnerSource,
    targets: snippet.targets ?? DEFAULT_TARGETS_TS,
    entryCallers,
    expectedRuntime: snippet.expectedRuntime ?? DEFAULT_EXPECTED_TS,
    ...(snippet.allowDecoyCaller === undefined
      ? {}
      : { allowDecoyCaller: snippet.allowDecoyCaller }),
    noteMode: snippet.noteMode ?? "none",
  };
}
