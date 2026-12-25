/** Runnable Python programs for stored-function and receiver caller tests. */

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

const TRACE_PY = [
  "CALL_LOG: list[list[str]] = []",
  'ACTIVE_CALLER = ""',
  "",
  "",
  "def with_caller(name: str, fn) -> None:",
  "    global ACTIVE_CALLER",
  "    prev = ACTIVE_CALLER",
  "    ACTIVE_CALLER = name",
  "    try:",
  "        fn()",
  "    finally:",
  "        ACTIVE_CALLER = prev",
  "",
  "",
  "def record_call(target: str) -> None:",
  "    CALL_LOG.append([ACTIVE_CALLER, target])",
  "",
].join("\n");

const TARGETS_PY = [
  "from app.trace import record_call",
  "",
  "",
  "def target_hit() -> str:",
  '    record_call("target_hit")',
  '    return "hit"',
  "",
  "",
  "def decoy_target() -> str:",
  '    record_call("decoy_target")',
  '    return "decoy"',
  "",
  "",
  "def noop_helper() -> str:",
  '    return "noop"',
  "",
].join("\n");

const ACCOUNT_FILES_PY: Readonly<Record<string, string>> = {
  "app/gold.py": [
    "from app.trace import record_call",
    "",
    "",
    "class Gold:",
    "    def close(self) -> str:",
    '        record_call("Gold.close")',
    '        return "gold"',
    "",
  ].join("\n"),
  "app/plain.py": [
    "from app.trace import record_call",
    "",
    "",
    "class Plain:",
    "    def close(self) -> str:",
    '        record_call("Plain.close")',
    '        return "plain"',
    "",
  ].join("\n"),
  "app/decoy_account.py": [
    "from app.trace import record_call",
    "",
    "",
    "class DecoyAccount:",
    "    def close(self) -> str:",
    '        record_call("DecoyAccount.close")',
    '        return "decoy"',
    "",
  ].join("\n"),
};

const ACCOUNT_IMPORTS_PY = [
  "from app.decoy_account import DecoyAccount",
  "from app.gold import Gold",
  "from app.plain import Plain",
].join("\n");

const ACCOUNT_TARGETS_PY: readonly TargetSpec[] = [
  {
    logName: "Gold.close",
    label: "Gold.close",
    fileSuffix: "gold.py",
    askName: "Gold.close",
  },
  {
    logName: "Plain.close",
    label: "Plain.close",
    fileSuffix: "plain.py",
    askName: "Plain.close",
  },
  {
    logName: "DecoyAccount.close",
    label: "DecoyAccount.close",
    fileSuffix: "decoy_account.py",
    askName: "DecoyAccount.close",
    decoy: true,
  },
];

function conditionalReceiverSnippet(body: string): StoredSnippet {
  return {
    files: ACCOUNT_FILES_PY,
    imports: ACCOUNT_IMPORTS_PY,
    directBody: "return Gold().close()",
    directSecondBody: "return Plain().close()",
    decoyDirectBody: "return DecoyAccount().close()",
    indirectParams: "flag: bool",
    indirectCalls: ["True", "False"],
    body,
    targets: ACCOUNT_TARGETS_PY,
    expectedRuntime: {
      "Gold.close": ["direct_caller", "indirect_caller"],
      "Plain.close": ["direct_second", "indirect_caller"],
      "DecoyAccount.close": ["decoy_direct_caller"],
    },
  };
}

const DEFAULT_TARGETS_PY: readonly TargetSpec[] = [
  { logName: "target_hit", askName: "target_hit" },
  { logName: "decoy_target", askName: "decoy_target", decoy: true },
];

const DEFAULT_EXPECTED_PY: Readonly<Record<string, readonly string[]>> = {
  target_hit: ["direct_caller", "indirect_caller"],
  decoy_target: ["decoy_direct_caller"],
};

const WAYS: StoredWayTable = {
  fieldLiteral: ({ field }) => ({
    imports: "from types import SimpleNamespace",
    setup: [
      `handler_box = SimpleNamespace(${field}=target_hit)`,
      `decoy_box = SimpleNamespace(${field}=decoy_target)`,
    ].join("\n"),
    body: `return handler_box.${field}()`,
  }),
  fieldClass: ({ field }) => ({
    setup: [
      "class HandlerBox:",
      "    def __init__(self, fn):",
      `        self.${field} = fn`,
      "",
      "handler_box = HandlerBox(target_hit)",
      "decoy_box = HandlerBox(decoy_target)",
    ].join("\n"),
    body: `return handler_box.${field}()`,
  }),
  listLoop: ({ rng }) => {
    const ordered = shuffle(rng, ["noop_helper", "target_hit", "noop_helper"]);
    return {
      setup: [
        `handlers = [${ordered.join(", ")}]`,
        "unused_list = [decoy_target]",
      ].join("\n"),
      body: ["for fn in handlers:", "    fn()"].join("\n"),
    };
  },
  mapByKey: ({ rng }) => {
    const entries = shuffle(rng, [
      '"hit": target_hit',
      '"decoy": decoy_target',
      '"noop": noop_helper',
    ]);
    return {
      setup: `handlers = {${entries.join(", ")}}`,
      body: 'return handlers["hit"]()',
    };
  },
  boundFunction: () => ({
    imports: "from functools import partial",
    setup: [
      "bound_hit = partial(target_hit)",
      "bound_decoy = partial(decoy_target)",
    ].join("\n"),
    body: "return bound_hit()",
  }),
  factoryFunction: () => ({
    setup: [
      "def make_invoker(fn):",
      "    def invoker():",
      "        return fn()",
      "    return invoker",
      "",
      "",
      "run_hit = make_invoker(target_hit)",
      "run_decoy = make_invoker(decoy_target)",
    ].join("\n"),
    body: "return run_hit()",
  }),
  decorator: () => ({
    setup: [
      "def run_before(target):",
      "    def decorator(fn):",
      "        def wrapped():",
      "            target()",
      "            return fn()",
      "        return wrapped",
      "    return decorator",
      "",
      "",
      "@run_before(target_hit)",
      "def decorated_action():",
      '    return "ok"',
      "",
      "",
      "@run_before(decoy_target)",
      "def unused_decorated_action():",
      '    return "unused"',
    ].join("\n"),
    body: "return decorated_action()",
  }),
  twoObjectsCrossFile: () => ({
    files: {
      "app/holder.py": [
        "class AppHolder:",
        "    def __init__(self):",
        "        self.handlers = None",
        "",
        "",
        "app_state = AppHolder()",
        "",
      ].join("\n"),
      "app/registry.py": [
        "from app.holder import app_state",
        "from app.targets import decoy_target, target_hit",
        "",
        "",
        "class HandlerBag:",
        "    def __init__(self):",
        "        self.save = target_hit",
        "        self.skip = decoy_target",
        "",
        "",
        "def wire_handlers() -> None:",
        "    app_state.handlers = HandlerBag()",
        "",
        "",
        "wire_handlers()",
        "",
      ].join("\n"),
    },
    imports: [
      "from app import registry",
      "from app.holder import app_state",
    ].join("\n"),
    setup: "_wired = registry",
    body: "return app_state.handlers.save()",
  }),
  unreadableBetween: ({ rng }) => {
    const entries = shuffle(rng, [
      '"hit": target_hit',
      '"decoy": decoy_target',
      '"noop": noop_helper',
    ]);
    return {
      imports: "import json\nimport os",
      setup: `handlers = {${entries.join(", ")}}`,
      body: [
        'raw = os.environ.get("SUSS_PICK", \'"hit"\')',
        "picked = json.loads(raw)",
        "return handlers[picked]()",
      ].join("\n"),
      allowDecoyCaller: "indirect_caller",
      noteMode: "required",
    };
  },
  receiverTernary: () =>
    conditionalReceiverSnippet("return (Gold() if flag else Plain()).close()"),
  receiverLocal: () =>
    conditionalReceiverSnippet(
      ["acct = Gold() if flag else Plain()", "return acct.close()"].join("\n"),
    ),
  receiverTwoAssignments: () =>
    conditionalReceiverSnippet(
      [
        "if flag:",
        "    acct = Gold()",
        "else:",
        "    acct = Plain()",
        "return acct.close()",
      ].join("\n"),
    ),
  subclassOrBase: () => ({
    files: {
      "app/base.py": [
        "from app.trace import record_call",
        "",
        "",
        "class Base:",
        "    def close(self) -> str:",
        '        record_call("Base.close")',
        '        return "base"',
        "",
      ].join("\n"),
      "app/derived.py": [
        "from app.base import Base",
        "from app.trace import record_call",
        "",
        "",
        "class Derived(Base):",
        "    def close(self) -> str:",
        '        record_call("Derived.close")',
        '        return "derived"',
        "",
      ].join("\n"),
      "app/decoy_account.py": ACCOUNT_FILES_PY[
        "app/decoy_account.py"
      ] as string,
    },
    imports: [
      "from app.base import Base",
      "from app.decoy_account import DecoyAccount",
      "from app.derived import Derived",
    ].join("\n"),
    directBody: "return Derived().close()",
    directSecondBody: "return Base().close()",
    decoyDirectBody: "return DecoyAccount().close()",
    indirectParams: "flag: bool",
    indirectCalls: ["True", "False"],
    body: "return (Derived() if flag else Base()).close()",
    targets: [
      {
        logName: "Derived.close",
        label: "Derived.close",
        fileSuffix: "derived.py",
        askName: "Derived.close",
      },
      {
        logName: "Base.close",
        label: "Base.close",
        fileSuffix: "base.py",
        askName: "Base.close",
      },
      {
        logName: "DecoyAccount.close",
        label: "DecoyAccount.close",
        fileSuffix: "decoy_account.py",
        askName: "DecoyAccount.close",
        decoy: true,
      },
    ],
    expectedRuntime: {
      "Derived.close": ["direct_caller", "indirect_caller"],
      "Base.close": ["direct_second", "indirect_caller"],
      "DecoyAccount.close": ["decoy_direct_caller"],
    },
  }),
  receiverFromEntry: ({ rng }) => {
    const entries = shuffle(rng, ['"gold": Gold()', '"plain": Plain()']);
    return {
      files: ACCOUNT_FILES_PY,
      imports: ACCOUNT_IMPORTS_PY,
      setup: `accounts = {${entries.join(", ")}}`,
      directBody: "return Plain().close()",
      decoyDirectBody: "return Gold().close()",
      body: 'return accounts["plain"].close()',
      targets: [
        {
          logName: "Plain.close",
          label: "Plain.close",
          fileSuffix: "plain.py",
          askName: "Plain.close",
        },
        {
          logName: "Gold.close",
          label: "Gold.close",
          fileSuffix: "gold.py",
          askName: "Gold.close",
          decoy: true,
        },
      ],
      expectedRuntime: {
        "Plain.close": ["direct_caller", "indirect_caller"],
        "Gold.close": ["decoy_direct_caller"],
      },
    };
  },
  importedConst: () => ({
    setup: ["run = target_hit", "skip = decoy_target"].join("\n"),
    body: "return run()",
  }),
  importedObject: () => ({
    setup: 'api = {"get": target_hit, "skip": decoy_target}',
    body: 'return api["get"]()',
  }),
  importedClassField: () => ({
    setup: [
      "class ApiClient:",
      "    def __init__(self):",
      "        self.get = target_hit",
      "        self.skip = decoy_target",
      "",
      "",
      "api = ApiClient()",
    ].join("\n"),
    body: "return api.get()",
  }),
  importedThirdFileObject: () => ({
    files: {
      "app/api.py": [
        "from app.targets import decoy_target, target_hit",
        "",
        'api = {"get": target_hit, "skip": decoy_target}',
        "",
      ].join("\n"),
    },
    imports: "from app.api import api",
    body: 'return api["get"]()',
  }),
  sameMethodUnreadReceiver: () => ({
    files: {
      "app/account.py": [
        "from app.trace import record_call",
        "",
        "",
        "class Account:",
        "    def close(self) -> str:",
        '        record_call("Account.close")',
        '        return "closed"',
        "",
      ].join("\n"),
      "app/decoy_account.py": ACCOUNT_FILES_PY[
        "app/decoy_account.py"
      ] as string,
    },
    runnerFiles: {
      "ext_thing.py": [
        "from app.account import Account",
        "",
        "",
        "def load_thing():",
        "    return Account()",
        "",
      ].join("\n"),
    },
    imports: [
      "from ext_thing import load_thing",
      "from app.account import Account",
      "from app.decoy_account import DecoyAccount",
    ].join("\n"),
    directBody: "return Account().close()",
    decoyDirectBody: "return DecoyAccount().close()",
    body: "thing = load_thing()\nreturn thing.close()",
    targets: [
      {
        logName: "Account.close",
        label: "Account.close",
        fileSuffix: "account.py",
        askName: "Account.close",
      },
      {
        logName: "DecoyAccount.close",
        label: "DecoyAccount.close",
        fileSuffix: "decoy_account.py",
        askName: "DecoyAccount.close",
        decoy: true,
      },
    ],
    expectedRuntime: {
      "Account.close": ["direct_caller", "indirect_caller"],
      "DecoyAccount.close": ["decoy_direct_caller"],
    },
    noteMode: "required",
  }),
  functionGivenAway: () => ({
    runnerFiles: {
      "ext_registry.py": [
        "class _Registry:",
        "    def add(self, fn):",
        "        return fn()",
        "",
        "",
        "registry = _Registry()",
        "",
      ].join("\n"),
    },
    imports: "from ext_registry import registry",
    body: "return registry.add(target_hit)",
    noteMode: "required",
  }),
  everyCallFollowed: () => ({
    body: "return noop_helper()",
    expectedRuntime: {
      target_hit: ["direct_caller"],
      decoy_target: ["decoy_direct_caller"],
    },
    noteMode: "forbidden",
  }),
};

export function pythonStoredProgram(
  way: StoredWay,
  seed: number,
): StoredProgram | null {
  const build = WAYS[way];
  if (build === undefined) {
    return null;
  }

  const rng = makeRng(seed * 37 + way.length);
  const distractors = distractorsFor(seed);
  const snippet = build({ rng, field: commonFieldForSeed(seed) });

  const plainDefs = [
    "class PlainRecord:",
    "    def __init__(self, id: str, name: str, user: str):",
    "        self.id = id",
    "        self.name = name",
    "        self.user = user",
    "",
    ...distractors.map(
      (d) =>
        `${d.varName} = PlainRecord("${d.idValue}", "${d.nameValue}", "${d.userValue}")`,
    ),
  ].join("\n");

  const plainReads = distractors
    .map((d) => `${d.varName}.id + ${d.varName}.name + ${d.varName}.user`)
    .join(' + "," + ');

  const entryCallers = [
    "direct_caller",
    ...(snippet.directSecondBody === undefined ? [] : ["direct_second"]),
    "indirect_caller",
    "noise_caller",
    "decoy_direct_caller",
  ];

  const files: Record<string, string> = {
    "app/__init__.py": "",
    "app/trace.py": TRACE_PY,
    "app/targets.py": TARGETS_PY,
    ...(snippet.files ?? {}),
    "app/entry.py": [
      ...(snippet.imports === undefined ? [] : [snippet.imports]),
      "from app.targets import decoy_target, noop_helper, target_hit",
      "",
      plainDefs,
      ...(snippet.setup === undefined ? [] : ["", snippet.setup]),
      "",
      "",
      "def direct_caller():",
      `    ${snippet.directBody ?? "return target_hit()"}`,
      ...(snippet.directSecondBody === undefined
        ? []
        : ["", "", "def direct_second():", `    ${snippet.directSecondBody}`]),
      "",
      "",
      `def indirect_caller(${snippet.indirectParams ?? ""}):`,
      ...snippet.body.split("\n").map((line) => `    ${line}`),
      "",
      "",
      "def noise_caller():",
      `    return ${plainReads} + noop_helper()`,
      "",
      "",
      "def decoy_direct_caller():",
      `    ${snippet.decoyDirectBody ?? "return decoy_target()"}`,
      "",
    ].join("\n"),
  };

  const indirectRuns = (snippet.indirectCalls ?? [""]).map((arg) =>
    arg === ""
      ? 'with_caller("indirect_caller", indirect_caller)'
      : `with_caller("indirect_caller", lambda: indirect_caller(${arg}))`,
  );
  const runnerSource = [
    "import json",
    `from app.entry import ${entryCallers.join(", ")}`,
    "from app.trace import CALL_LOG, with_caller",
    "",
    'with_caller("direct_caller", direct_caller)',
    ...(snippet.directSecondBody === undefined
      ? []
      : ['with_caller("direct_second", direct_second)']),
    ...indirectRuns,
    'with_caller("noise_caller", noise_caller)',
    'with_caller("decoy_direct_caller", decoy_direct_caller)',
    "print(json.dumps(CALL_LOG))",
    "",
  ].join("\n");

  return {
    lang: "python",
    way,
    seed,
    files,
    ...(snippet.runnerFiles === undefined
      ? {}
      : { runnerFiles: snippet.runnerFiles }),
    runnerFile: "__run.py",
    runnerSource,
    targets: snippet.targets ?? DEFAULT_TARGETS_PY,
    entryCallers,
    expectedRuntime: snippet.expectedRuntime ?? DEFAULT_EXPECTED_PY,
    ...(snippet.allowDecoyCaller === undefined
      ? {}
      : { allowDecoyCaller: snippet.allowDecoyCaller }),
    noteMode: snippet.noteMode ?? "none",
  };
}
