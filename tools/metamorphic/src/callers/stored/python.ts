/** Runnable Python programs for stored-function caller tests. */

import {
  commonFieldForSeed,
  distractorsFor,
  makeRng,
  shuffle,
} from "../storedWays.js";

import type { StoredWay } from "../storedWays.js";
import type { StoredProgram, StoredWayTable } from "./types.js";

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

const RUNNER_PY = [
  "import json",
  "from app.entry import decoy_direct_caller, direct_caller, indirect_caller, noise_caller",
  "from app.trace import CALL_LOG, with_caller",
  "",
  'with_caller("direct_caller", direct_caller)',
  'with_caller("indirect_caller", indirect_caller)',
  'with_caller("noise_caller", noise_caller)',
  'with_caller("decoy_direct_caller", decoy_direct_caller)',
  "print(json.dumps(CALL_LOG))",
  "",
].join("\n");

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
    };
  },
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
      "    return target_hit()",
      "",
      "",
      "def indirect_caller():",
      ...snippet.body.split("\n").map((line) => `    ${line}`),
      "",
      "",
      "def noise_caller():",
      `    return ${plainReads} + noop_helper()`,
      "",
      "",
      "def decoy_direct_caller():",
      "    return decoy_target()",
      "",
    ].join("\n"),
  };

  return {
    lang: "python",
    way,
    seed,
    files,
    runnerFile: "__run.py",
    runnerSource: RUNNER_PY,
    targetHit: "target_hit",
    decoyTarget: "decoy_target",
    callers: {
      direct: "direct_caller",
      indirect: "indirect_caller",
      noise: "noise_caller",
      decoyDirect: "decoy_direct_caller",
    },
  };
}
