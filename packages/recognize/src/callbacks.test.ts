import { describe, expect, it } from "vitest";

import { callbackCalls, callbackPositions, callbacks } from "./callbacks.js";
import { callbackHandedOver, compile } from "./compile.js";
import { constructedFrom, global, imported, modulesOf } from "./ops.js";
import { pack, subUnitsOf } from "./pack.js";

import type { Effect } from "@suss/behavioral-ir";
import type { ValueForm } from "@suss/extractor";
import type { CallbackPick } from "./chain.js";
import type { CallOps, ReceiverOrigin, ValueOps } from "./ops.js";

/** A value as a test writes it: how the source wrote it, and what reading it finds. */
interface Written {
  readonly form: ValueForm;
  readonly source?: string;
  /** Whether the value comes to an object, as a name for an options object does. */
  readonly object?: boolean;
  /** The object's own properties. */
  readonly own?: Readonly<Record<string, Written>>;
  readonly node?: string;
  /** The items of a list written here, each as written. */
  readonly items?: readonly string[];
}

function valueOps(written: Written): ValueOps {
  return {
    text: () => null,
    name: () => null,
    flag: () => null,
    entries: () => [],
    items: () => [],
    property: () => null,
    asArg: () => null,
    parts: () => null,
    holes: () => [],
    form: () => written.form,
    source: () => written.source ?? "",
    writtenItems: () => written.items ?? null,
    object: () =>
      written.object === true ? valueOps({ form: "object" }) : null,
    ownProperty: (name) => {
      const held = written.own?.[name];
      return held === undefined ? null : valueOps(held);
    },
    ast: () => written.node ?? null,
  } as ValueOps;
}

/**
 * A call to `callee`, made off the library `from` names, with these
 * arguments. `global` makes it a bare call of the runtime's global of
 * that name. `importedAs` is the export a bare callee was imported as.
 */
function callOps(over: {
  callee: string;
  from?: readonly string[];
  args?: readonly Written[];
  block?: Written;
  global?: boolean;
  importedAs?: string;
  method?: string;
}): CallOps {
  const from = over.from ?? ["@acme/jobs"];
  const args = over.args ?? [];
  const fromHere = (origin: ReceiverOrigin) =>
    (origin.origin === "global" && over.global === true) ||
    modulesOf(origin).some((module) => from.includes(module));
  return {
    method: () => over.method ?? null,
    calleeImportedAs: () => over.importedAs ?? null,
    calleeText: () => over.callee,
    receiverIsFrom: fromHere,
    isFrom: fromHere,
    valueAt: (index) => {
      const written = args[index];
      return written === undefined ? null : valueOps(written);
    },
    block: () => (over.block === undefined ? null : valueOps(over.block)),
    argumentCount: () => args.length,
    nameAt: () => null,
    receiver: () => null,
    argument: () => null,
    callee: () => null,
    propertyAt: () => null,
  } as CallOps;
}

/** The v3 positional form or an options object, as the react-query pack reads a query. */
function functionAt(property: string, from: number): CallbackPick[] {
  return [0, 1, 2].flatMap((at): CallbackPick[] => [
    ...(at >= from ? [{ written: "callback" as const, at }] : []),
    { written: "here", at, property: [property] },
  ]);
}

const JOBS = callbacks({ client: constructedFrom("@acme/jobs") })
  .methods({
    later: { callback: functionAt("run", 1) },
    now: { callback: [{ written: "block" }] },
  })
  .schedules({
    via: "asWritten",
    unread: { missing: "missing-job", other: "unread-job" },
  })
  .unitWhenInPlace({
    kind: "scheduled-callback",
    name: ["parent", "callee", "countPerCallee"],
  })
  .example('later("nightly", () => sweep())');

const JOBS_PACK = pack("jobs", [JOBS], {
  languages: ["typescript"],
  recognizedAs: "@suss/framework-jobs",
});

function scheduled(ops: CallOps): Effect[] | null {
  const [recognizer] = JOBS_PACK.invocationRecognizers ?? [];
  if (recognizer === undefined) {
    throw new Error("the pack compiled no recognizer");
  }
  return recognizer(null, { ops });
}

/** What the effect says about the callback a call hands over. */
function callbackRefOf(ops: CallOps): unknown {
  const [effect] = scheduled(ops) ?? [];
  return effect?.type === "interaction" &&
    effect.interaction.class === "schedule"
    ? effect.interaction.callbackRef
    : null;
}

const KEY: Written = { form: "other", source: '"nightly"' };
const INLINE: Written = { form: "function", node: "the arrow" };

/** A runtime timer: a bare global that takes its callback first and a delay after it. */
const LATER = callbacks({ client: global("later") })
  .methods({
    later: { callback: { written: "argument", at: 0 }, delay: { at: 1 } },
  })
  .schedules({
    via: "asWritten",
    unread: { missing: "missing-callback", other: "unread-callback" },
  })
  .unitWhenInPlace({
    kind: "scheduled-callback",
    name: ["parent", "callee", "countPerCallee"],
    metadata: { timers: { scheduledBy: { reads: "callee" } } },
  })
  .example("later(() => sweep(), 5)");

const TIMER_PACK = pack("timers", [LATER], {
  languages: ["typescript"],
  recognizedAs: "@suss/runtime-timers",
});

/** What the timer chain records for a bare call of the global. */
function timerScheduled(args: readonly Written[]): unknown {
  const [recognizer] = TIMER_PACK.invocationRecognizers ?? [];
  const [effect] =
    recognizer?.(null, {
      ops: callOps({ callee: "later", global: true, args }),
    }) ?? [];
  return effect?.type === "interaction" &&
    effect.interaction.class === "schedule"
    ? [effect.interaction.callbackRef, effect.interaction.hasDelay]
    : null;
}

describe("a timer, whose callback is whatever the call passes first", () => {
  it("reads a function or a name there, and says the call has a delay when it passes one", () => {
    expect(timerScheduled([INLINE, KEY])).toEqual([{ type: "literal" }, true]);
    expect(timerScheduled([{ form: "name", source: "sweep" }])).toEqual([
      { type: "identifier", name: "sweep" },
      false,
    ]);
  });

  it("takes a name for an object as the callback, and gives the other reason for anything that is neither a function nor a name", () => {
    const options: Written = { form: "name", source: "options", object: true };
    expect(timerScheduled([options, KEY])).toEqual([
      { type: "identifier", name: "options" },
      true,
    ]);
    expect(timerScheduled([{ form: "other", source: "undefined" }])).toEqual([
      { type: "opaque", reason: "unread-callback" },
      false,
    ]);
    expect(timerScheduled([])).toEqual([
      { type: "opaque", reason: "missing-callback" },
      false,
    ]);
  });
});

describe("a chain over calls that take a callback", () => {
  it("records a schedule effect on the callee as written, for a function written in place", () => {
    expect(
      scheduled(callOps({ callee: "later", args: [KEY, INLINE] })),
    ).toEqual([
      {
        type: "interaction",
        binding: {
          transport: "in-process",
          semantics: { name: "function-call" },
          recognition: "@suss/framework-jobs",
        },
        callee: "later",
        interaction: {
          class: "schedule",
          via: "later",
          callbackRef: { type: "literal" },
          hasDelay: false,
        },
      },
    ]);
  });

  it("records a name by what the source wrote", () => {
    const sweep: Written = { form: "name", source: "sweep" };
    expect(
      callbackRefOf(callOps({ callee: "later", args: [KEY, sweep] })),
    ).toEqual({ type: "identifier", name: "sweep" });
  });

  it("passes over a name for an options object and an argument written as undefined", () => {
    const options: Written = { form: "name", source: "options", object: true };
    const nothing: Written = { form: "other", source: "undefined" };
    expect(
      callbackRefOf(callOps({ callee: "later", args: [KEY, options] })),
    ).toEqual({ type: "opaque", reason: "missing-job" });
    expect(
      callbackRefOf(
        callOps({
          callee: "later",
          args: [KEY, nothing, { form: "object", own: { run: INLINE } }],
        }),
      ),
    ).toEqual({ type: "literal" });
  });

  it("reads an options object by its own keys, and only one written at the call", () => {
    const bySpread: Written = { form: "object", own: {} };
    const named: Written = {
      form: "name",
      object: true,
      own: { run: INLINE },
    };
    expect(
      callbackRefOf(callOps({ callee: "later", args: [bySpread] })),
    ).toEqual({ type: "opaque", reason: "missing-job" });
    expect(callbackRefOf(callOps({ callee: "later", args: [named] }))).toEqual({
      type: "opaque",
      reason: "missing-job",
    });
  });

  it("gives the pack's other reason for a value that is neither a function nor a name", () => {
    const read: Written = {
      form: "object",
      own: { run: { form: "other", source: "api.sweep" } },
    };
    expect(callbackRefOf(callOps({ callee: "later", args: [read] }))).toEqual({
      type: "opaque",
      reason: "unread-job",
    });
    const nested: Written = {
      form: "object",
      own: { run: { form: "object" } },
    };
    expect(callbackRefOf(callOps({ callee: "later", args: [nested] }))).toEqual(
      { type: "opaque", reason: "unread-job" },
    );
    const element: Written = {
      form: "object",
      own: { run: { form: "element", source: "<Job />" } },
    };
    expect(
      callbackRefOf(callOps({ callee: "later", args: [element] })),
    ).toEqual({ type: "opaque", reason: "unread-job" });
  });

  it("reads the block a call is written with", () => {
    expect(
      callbackRefOf(callOps({ callee: "now", block: { form: "function" } })),
    ).toEqual({ type: "literal" });
    expect(callbackRefOf(callOps({ callee: "now" }))).toEqual({
      type: "opaque",
      reason: "missing-job",
    });
  });

  it("reads a bare call as another name's export only where the file mentions the module, when the pack asks", () => {
    const aliased = (mentioned: boolean): CallOps => ({
      ...callOps({ callee: "runLater", args: [KEY, INLINE] }),
      calleeImportedAs: () => "later",
      mentions: () => mentioned,
    });
    const gated = compile(JOBS.declared, "@suss/framework-jobs", {
      onlyWhereWritten: true,
    });
    const plain = compile(JOBS.declared, "@suss/framework-jobs");
    expect(gated(null, { ops: aliased(false) })).toBeNull();
    expect(gated(null, { ops: aliased(true) })).toHaveLength(1);
    expect(plain(null, { ops: aliased(false) })).toHaveLength(1);
  });

  it("asks where a bare call starts only for a callee imported as a name the table lists", () => {
    const asked: string[] = [];
    const bare = (importedAs: string | null): CallOps => {
      const ops = callOps({ callee: "runLater", args: [KEY, INLINE] });
      return {
        ...ops,
        calleeImportedAs: () => importedAs,
        receiverIsFrom: (origin) => {
          asked.push("receiver");
          return ops.receiverIsFrom(origin);
        },
        callee: () => {
          asked.push("callee");
          return null;
        },
      };
    };

    expect(scheduled(bare(null))).toBeNull();
    expect(asked).toEqual([]);
    expect(scheduled(bare("later"))).toHaveLength(1);
    expect(asked).toEqual(["receiver"]);
  });

  it("matches nothing off another library", () => {
    expect(
      scheduled(
        callOps({
          callee: "later",
          from: ["@acme/other"],
          args: [KEY, INLINE],
        }),
      ),
    ).toBeNull();
  });
});

describe("the unit a callback written in place becomes", () => {
  const subUnits = JOBS_PACK.subUnits;
  const parent = { func: "the component", name: "Sweeper", kind: "component" };

  it("claims each function written in place, counted per callee in source order", () => {
    const calls = [
      callOps({ callee: "later", args: [KEY, { ...INLINE, node: "first" }] }),
      callOps({
        callee: "later",
        args: [KEY, { form: "name", source: "sweep" }],
      }),
      callOps({ callee: "now", block: { form: "function", node: "block" } }),
      callOps({ callee: "elsewhere", from: [], args: [INLINE] }),
      callOps({ callee: "later", args: [KEY, { ...INLINE, node: "second" }] }),
    ];
    const claimed = subUnits?.(parent, { calls: () => calls }) ?? [];
    expect(claimed.map((one) => [one.func, one.name, one.kind])).toEqual([
      ["first", "Sweeper.later#0", "scheduled-callback"],
      ["block", "Sweeper.now#0", "scheduled-callback"],
      ["second", "Sweeper.later#1", "scheduled-callback"],
    ]);
  });

  it("claims nothing from a context that lists no calls", () => {
    expect(subUnits?.(parent, {})).toEqual([]);
  });

  it("is left off a pack whose chains say nothing about it", () => {
    const plain = callbacks({ client: constructedFrom("@acme/jobs") }).methods({
      later: { callback: functionAt("run", 1) },
    });
    const built = pack("jobs", [plain], {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-jobs",
    });
    expect(built.subUnits).toBeUndefined();
    expect(built.protocol).toBe("in-process");
    expect(built.requiresImport).toEqual(["@acme/jobs"]);
    expect(
      subUnitsOf([plain])(parent, {
        calls: () => [callOps({ callee: "later", args: [KEY, INLINE] })],
      }),
    ).toEqual([]);
  });

  it("claims a callback a bare call of a global hands over, with the metadata the link declares", () => {
    const claimed =
      TIMER_PACK.subUnits?.(parent, {
        calls: () => [
          callOps({ callee: "later", global: true, args: [INLINE, KEY] }),
          callOps({ callee: "later", args: [INLINE] }),
        ],
      }) ?? [];
    expect(claimed.map((one) => [one.func, one.name, one.metadata])).toEqual([
      ["the arrow", "Sweeper.later#0", { timers: { scheduledBy: "later" } }],
    ]);
  });

  it("skips a parent whose file writes none of the chain's words, when the pack asks it to", () => {
    const hook = subUnitsOf([LATER], { onlyWhereWritten: true });
    const calls = () => [
      callOps({ callee: "later", global: true, args: [INLINE, KEY] }),
    ];
    const writing = (written: string) => ({
      calls,
      mentions: (_parent: unknown, word: string) => word === written,
    });
    expect(hook(parent, writing("sweep"))).toEqual([]);
    expect(hook(parent, writing("later")).map((one) => one.name)).toEqual([
      "Sweeper.later#0",
    ]);
    expect(hook(parent, { calls }).map((one) => one.name)).toEqual([
      "Sweeper.later#0",
    ]);
  });

  it("goes by the schedule ending in the pack health report", () => {
    expect(JOBS_PACK.declarations?.declarations).toEqual([
      expect.objectContaining({
        name: "schedule",
        example: 'later("nightly", () => sweep())',
      }),
    ]);
  });
});

/** A chain that says nothing about a schedule, numbering its claims across the parent with the metadata each records. */
const WATCHERS = callbacks({ client: constructedFrom("@acme/jobs") })
  .methods({ watch: { callback: { written: "callback", at: 0 } } })
  .unitWhenInPlace({
    kind: "handler",
    name: ["parent", "countInParent"],
    countedAs: "watcher",
    metadata: {
      jobs: {
        kind: { reads: "text", text: "watcher" },
        owner: { reads: "parent" },
        index: { reads: "count" },
        deps: { reads: "argumentItems", at: 1 },
      },
    },
  })
  .example("watch(() => sweep(), [table])");

const WATCHERS_PACK = pack("watchers", [WATCHERS], {
  languages: ["typescript"],
  recognizedAs: "@suss/framework-jobs",
});

describe("a chain that only claims callbacks", () => {
  const parent = { func: "the component", name: "Panel", kind: "component" };

  it("records nothing on the unit, and goes by its claims in the pack health report", () => {
    expect(WATCHERS_PACK.invocationRecognizers).toEqual([]);
    expect(
      compile(WATCHERS.declared, "@suss/framework-jobs")(null, {
        ops: callOps({ callee: "watch", args: [INLINE] }),
      }),
    ).toBeNull();
    expect(WATCHERS_PACK.accessRecognizers).toBeUndefined();
    expect(WATCHERS_PACK.protocol).toBe("in-process");
    expect(WATCHERS_PACK.declarations?.declarations).toEqual([
      expect.objectContaining({ name: "claims" }),
    ]);
  });

  it("numbers every claim in the parent however its callee is spelled, and reads each metadata leaf off the call", () => {
    const calls = [
      callOps({
        callee: "watch",
        args: [
          { ...INLINE, node: "listed" },
          { form: "other", items: ["table", "...rest"] },
        ],
      }),
      callOps({ callee: "observe", importedAs: "unwatch", args: [INLINE] }),
      callOps({ callee: "jobs.observe", method: "observe", args: [INLINE] }),
      callOps({
        callee: "observe",
        importedAs: "watch",
        args: [
          { ...INLINE, node: "aliased" },
          { form: "name", source: "deps" },
        ],
      }),
      callOps({ callee: "watch", args: [{ ...INLINE, node: "bare" }] }),
    ];
    const claimed = WATCHERS_PACK.subUnits?.(parent, { calls: () => calls });
    expect(
      (claimed ?? []).map((one) => [one.func, one.name, one.metadata]),
    ).toEqual([
      [
        "listed",
        "Panel.watcher#0",
        {
          jobs: {
            kind: "watcher",
            owner: "Panel",
            index: 0,
            deps: ["table", "...rest"],
          },
        },
      ],
      [
        "aliased",
        "Panel.watcher#1",
        { jobs: { kind: "watcher", owner: "Panel", index: 1, deps: ["deps"] } },
      ],
      [
        "bare",
        "Panel.watcher#2",
        { jobs: { kind: "watcher", owner: "Panel", index: 2, deps: null } },
      ],
    ]);
  });

  it("counts after the callee as written when the link names no count", () => {
    const counted = callbacks({ client: constructedFrom("@acme/jobs") })
      .methods({ watch: { callback: { written: "callback", at: 0 } } })
      .unitWhenInPlace({ kind: "handler", name: ["parent", "countInParent"] });
    const hook = subUnitsOf([counted]);
    const claimed = hook(parent, {
      calls: () => [callOps({ callee: "watch", args: [INLINE] })],
    });
    expect(claimed.map((one) => [one.name, one.metadata])).toEqual([
      ["Panel.watch#0", undefined],
    ]);
  });

  it("gives a pack built by hand a hook that claims nothing when no chain says what a callback becomes", () => {
    const plain = callbacks({ client: constructedFrom("@acme/jobs") }).methods({
      watch: { callback: { written: "callback", at: 0 } },
    });
    expect(
      subUnitsOf([plain])(parent, {
        calls: () => [callOps({ callee: "watch", args: [INLINE] })],
      }),
    ).toEqual([]);
  });
});

describe("the callback one call hands over, for a reader that found the call", () => {
  const DEPENDS = callbacks({ client: constructedFrom("@acme/jobs") }).methods({
    depends: { callback: { written: "callback", at: 0 } },
  }).declared;
  const NAME: Written = { form: "name", source: "current_user" };

  it("gives the name a call the chain takes hands over", () => {
    const handed = callbackHandedOver(
      DEPENDS,
      callOps({ callee: "depends", args: [NAME] }),
    );
    expect(handed?.source?.()).toBe("current_user");
  });

  it("gives nothing for a call off another library, a method it does not list, or a chain with no methods", () => {
    const other = callOps({
      callee: "depends",
      from: ["@acme/other"],
      args: [NAME],
    });
    expect(callbackHandedOver(DEPENDS, other)).toBeNull();
    expect(
      callbackHandedOver(DEPENDS, callOps({ callee: "later", args: [NAME] })),
    ).toBeNull();
    const bare = callbacks({ client: constructedFrom("@acme/jobs") }).declared;
    expect(
      callbackHandedOver(bare, callOps({ callee: "depends", args: [NAME] })),
    ).toBeNull();
  });
});

describe("the position each method of a callbacks chain takes its callback at", () => {
  it("gives the first place a method lists, across every methods link, and leaves out a method that takes a block", () => {
    const chain = callbacks({ client: constructedFrom("fastapi") })
      .methods({
        Depends: { callback: { written: "callback", at: 0 } },
        later: {
          callback: [
            { written: "argument", at: 1 },
            { written: "callback", at: 0 },
          ],
        },
      })
      .methods({ each: { callback: { written: "block" } } })
      .methods({
        Security: { callback: { written: "callback", at: 0 } },
      }).declared;

    expect([...callbackPositions(chain)]).toEqual([
      ["Depends", 0],
      ["later", 1],
      ["Security", 0],
    ]);
  });

  it("reads the modules and keyword positions of a callbacks chain", () => {
    const chain = callbacks({
      client: imported({ from: ["fastapi"] }),
    }).methods({
      Depends: {
        callback: { written: "argument", at: 0, keyword: "dependency" },
      },
      positionalOnly: {
        callback: { written: "argument", at: 1 },
      },
      blockOnly: {
        callback: { written: "block" },
      },
      Security: {
        callback: { written: "argument", at: 0, keyword: "dependency" },
      },
    }).declared;

    const info = callbackCalls(chain);
    expect(info.modules).toEqual(["fastapi"]);
    expect([...info.methods]).toEqual([
      ["Depends", { at: 0, keyword: "dependency" }],
      ["positionalOnly", { at: 1 }],
      ["Security", { at: 0, keyword: "dependency" }],
    ]);
  });
});
