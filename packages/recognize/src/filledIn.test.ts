import { describe, expect, it } from "vitest";

import { constant, hole, joinAll, text } from "@suss/values";

import { EnvironmentReads } from "./environmentFilledIn.js";
import { filledInByCallers, readsFilledIn } from "./filledIn.js";

import type {
  ArgumentsPassed,
  CalleeCheck,
  CalleeParameter,
  PassedCallee,
  PassedQuestion,
} from "@suss/resolution";
import type { CallInto, Evaluator, Value } from "@suss/values";
import type { CallerSource } from "./filledIn.js";

const HOLE = hole("value");

/** A function, a call or an expression, and the function it is written in. */
interface Written {
  readonly id: string;
  readonly inside: string | null;
}

/** A call of a function with one parameter for the key, and what it passes there. */
interface Call {
  /** The function it runs, or each one it may run. */
  readonly runs: string | readonly string[];
  /** The function the call is written in, or null for the top of a file. */
  readonly inside: string | null;
  /** The value passed, or "its own parameter" for the caller's. */
  readonly passes: Value | "its own parameter";
  /** What the expression is worth on the instance that each construction made. */
  readonly madeAt?: Readonly<Record<string, Value>>;
  /** How the arguments get to the parameters. In place unless this says something else. */
  readonly how?: ArgumentsPassed;
  /** What the rules say about its callee. It runs the function whoever calls it unless this says something else. */
  readonly callee?: Partial<CalleeCheck>;
  /** The function it passes to the parameter `fn` of the one it runs. */
  readonly hands?: Partial<PassedCallee>;
}

const functionsOf = ({ runs }: Call): readonly string[] => [runs].flat();

/**
 * Calls of functions, as the walk asks an adapter about them. `unread` are
 * the functions that may have more callers than these.
 */
function programOf(
  calls: Readonly<Record<string, Call>>,
  unread: readonly string[] = [],
) {
  const functions = new Set(
    Object.values(calls).flatMap((call) => [...functionsOf(call), call.inside]),
  );
  const nodes = new Map<string, Written>();
  for (const id of functions) {
    if (id !== null) {
      nodes.set(id, { id, inside: null });
    }
  }
  for (const [id, { inside }] of Object.entries(calls)) {
    nodes.set(id, { id, inside });
  }

  const asked: string[][] = [];
  const passed: PassedQuestion[] = [];
  const evaluator = {
    functionsAround: ({ inside }: Written) =>
      inside === null ? [] : [nodes.get(inside)],
    valueThrough: (
      expression: Written,
      chain: readonly CallInto<Written>[],
      { open }: { open?: Written } = {},
    ) => {
      let at = expression.inside;
      for (const { call, site = "" } of chain) {
        const { passes, inside, madeAt } = calls[call.id] as Call;
        if (passes !== "its own parameter") {
          return { value: madeAt?.[site] ?? passes, readsOpen: false };
        }
        at = inside;
      }
      return { value: HOLE, readsOpen: open !== undefined && open.id === at };
    },
  } as unknown as Evaluator<Written>;

  const source: CallerSource<Written> = {
    evaluatorFor: () => evaluator,
    nodeOf: (key) => nodes.get(key) ?? null,
    keyOf: ({ id }) => id,
    callersOf: (fns) => {
      asked.push([...fns]);
      return new Map(
        fns.map((fn) => [
          fn,
          Object.entries(calls)
            .filter(([, call]) => functionsOf(call).includes(fn))
            .map(([call, { madeAt = {}, how = "inPlace" }]) => ({
              call,
              fn,
              passes: how,
              receivers: Object.keys(madeAt),
            })),
        ]),
      );
    },
    mayHaveUnreadCallers: (fn) => unread.includes(fn),
    calleeChecksAt: (asking) =>
      new Map(
        asking.map((call) => [
          call,
          {
            runsSeveral: false,
            certain: [],
            from: [],
            ...calls[call]?.callee,
          },
        ]),
      ),
    calleesPassedAt: (questions) => {
      passed.push(...questions);
      return questions.map(({ call }) => ({
        passedOn: null,
        functions: [],
        isComplete: true,
        ...calls[call]?.hands,
      }));
    },
  };
  return { source, asked, passed };
}

/** `process.env[key]` in a function whose parameter is `key`. */
const readIn = (fn: string) => ({
  site: `read in ${fn}`,
  expression: { id: `key of ${fn}`, inside: fn },
});

/** What each call decides about the read in `read`. */
const readsOf = (source: CallerSource<Written>) => [
  ...readsFilledIn([readIn("read")], source).byCall,
];

describe("a value the callers fill in", () => {
  it("goes out until a call says it, with one question for each round", () => {
    const { source, asked } = programOf({
      forwards: { runs: "read", inside: "middle", passes: "its own parameter" },
      region: { runs: "middle", inside: null, passes: text("REGION") },
      port: { runs: "read", inside: "start", passes: text("PORT") },
    });
    const { byCall } = filledInByCallers([readIn("read")], source);

    expect(
      [...byCall].map(([call, [filled]]) => [
        call,
        filled?.value,
        filled?.calls.map((one) => one.call),
        filled?.end,
      ]),
    ).toEqual([
      ["port", text("PORT"), ["port"], "settled"],
      ["region", text("REGION"), ["forwards", "region"], "settled"],
    ]);
    expect(asked).toEqual([["read"], ["middle"]]);
  });

  it("gives an expression that needs no caller no entry", () => {
    const { source, asked } = programOf({});
    const settled = { site: "read", expression: { id: "key", inside: null } };

    expect(filledInByCallers([settled], source)).toEqual({
      byCall: new Map(),
      unreadCallers: new Map(),
    });
    expect(asked).toEqual([]);
  });

  it("gives a read nobody calls an entry at the last function that passes it on", () => {
    const { source } = programOf({
      forwards: { runs: "read", inside: "middle", passes: "its own parameter" },
    });

    const { byCall } = filledInByCallers([readIn("read")], source);

    expect(byCall.get("forwards")).toEqual([
      expect.objectContaining({ end: "notCalled", value: HOLE }),
    ]);
    expect(readsOf(source)).toEqual([
      [
        "forwards",
        [{ site: "read in read", entries: null, unread: "noCaller" }],
      ],
    ]);
  });

  it("stops where a function calls itself, and leaves that to its other callers", () => {
    const { source } = programOf({
      again: { runs: "read", inside: "read", passes: "its own parameter" },
      region: { runs: "read", inside: null, passes: text("REGION") },
    });
    const { byCall } = filledInByCallers([readIn("read")], source);

    expect(byCall.get("again")?.map((filled) => filled.end)).toEqual(["again"]);
    expect(readsOf(source)).toEqual([
      ["region", [{ site: "read in read", entries: ["REGION"] }]],
    ]);
  });

  it("goes no further out past the number of chains it follows, and says so", () => {
    const { source } = programOf({
      one: { runs: "read", inside: "middle", passes: "its own parameter" },
      two: { runs: "read", inside: "middle", passes: "its own parameter" },
      region: { runs: "middle", inside: null, passes: text("REGION") },
    });
    const found = filledInByCallers([readIn("read")], source, 2);

    expect([...found.byCall.keys()]).toEqual(["one", "two"]);
    expect(found.byCall.get("two")?.map((filled) => filled.end)).toEqual([
      "tooMany",
    ]);
    expect([...found.unreadCallers]).toEqual([
      ["read in read", "tooManyCallers"],
    ]);
  });

  it("gives every text a call may pass, and nothing where it passes undefined", () => {
    const { source } = programOf({
      either: {
        runs: "read",
        inside: null,
        passes: joinAll([text("HOST"), text("PORT")]),
      },
      unread: { runs: "read", inside: null, passes: HOLE },
      leftOut: { runs: "read", inside: null, passes: constant(undefined) },
    });

    expect(readsOf(source)).toEqual([
      ["either", [{ site: "read in read", entries: ["HOST", "PORT"] }]],
      [
        "unread",
        [{ site: "read in read", entries: null, unread: "unreadValue" }],
      ],
    ]);
  });

  it("says why it couldn't read what a call gives, and never asks past code that isn't in the run", () => {
    const { source, asked } = programOf({
      bound: { runs: "read", inside: null, passes: HOLE, how: "moved" },
      spread: { runs: "read", inside: null, passes: HOLE, how: "spread" },
      spreadRead: {
        runs: "read",
        inside: null,
        passes: text("REGION"),
        how: "spread",
      },
      toLibrary: {
        runs: "read",
        inside: "middle",
        passes: "its own parameter",
        how: "handedOver",
      },
    });

    expect(
      readsOf(source).map(([call, [read]]) => [
        call,
        read?.entries,
        read?.unread,
      ]),
    ).toEqual([
      ["bound", null, "boundArguments"],
      ["spread", null, "spreadArguments"],
      ["spreadRead", ["REGION"], undefined],
      ["toLibrary", null, "handedOver"],
    ]);
    expect(asked).toEqual([["read"]]);
  });

  it("reads what the receiver was made with, for every instance it may be", () => {
    const onEither = (madeAt: Readonly<Record<string, Value>>) => {
      const call: Call = { runs: "read", inside: null, passes: HOLE, madeAt };
      const { source } = programOf({ call });
      return readsFilledIn([readIn("read")], source).byCall.get("call");
    };
    const made = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, at) => [`site${at}`, text("HOST")]),
      );

    expect(onEither({ a: text("A_HOST"), b: text("B_HOST") })).toEqual([
      { site: "read in read", entries: ["A_HOST", "B_HOST"] },
    ]);
    expect(onEither({ a: text("A_HOST"), b: HOLE })).toEqual([
      { site: "read in read", entries: null, unread: "unreadValue" },
    ]);
    expect(onEither(made(16))).toEqual([
      { site: "read in read", entries: ["HOST"] },
    ]);
    expect(onEither(made(17))).toEqual([
      { site: "read in read", entries: null, unread: "unreadValue" },
    ]);
  });

  it("counts a chain it has no node for as unread", () => {
    const { source } = programOf({
      region: { runs: "read", inside: null, passes: text("REGION") },
    });
    const withoutCalls = {
      ...source,
      nodeOf: (key: string) => (key === "region" ? null : source.nodeOf(key)),
    };

    expect(readsOf(withoutCalls)).toEqual([
      [
        "region",
        [{ site: "read in read", entries: null, unread: "unreadValue" }],
      ],
    ]);
  });

  it("leaves a callback that is written in its call to the function around both", () => {
    const { source } = programOf({
      "a.ts:10-90": {
        runs: ["a.ts:30-80", "a.ts:200-240"],
        inside: null,
        passes: HOLE,
        how: "handedOver",
      },
    });
    const written = readIn("a.ts:30-80");
    const declared = readIn("a.ts:200-240");
    const { byCall, unreadCallers } = readsFilledIn(
      [written, declared],
      source,
    );

    expect([...byCall.values()].flat().map(({ site }) => site)).toEqual([
      declared.site,
    ]);
    expect([...unreadCallers]).toEqual([
      [written.site, "handedOver"],
      [declared.site, "handedOver"],
    ]);
  });
});

describe("the callers that may be missing", () => {
  const missingIn = (
    calls: Readonly<Record<string, Call>>,
    unread: readonly string[] = [],
  ) => {
    const { source } = programOf(calls, unread);
    return [...readsFilledIn([readIn("read")], source).unreadCallers.values()];
  };
  const region: Call = { runs: "read", inside: null, passes: text("REGION") };
  const forwards: Call = {
    runs: "read",
    inside: "middle",
    passes: "its own parameter",
  };

  it("are none when every call was found and says what it passes", () => {
    expect(missingIn({ region })).toEqual([]);
  });

  it("are none when a call was found and what it passes is unread", () => {
    expect(missingIn({ region: { ...region, passes: HOLE } })).toEqual([]);
  });

  it("have a reason when a call by the function's name is on something unread", () => {
    expect(missingIn({ region }, ["read"])).toEqual(["unreadCaller"]);
  });

  it("have a reason when that goes for a function further out", () => {
    const port: Call = { runs: "middle", inside: null, passes: text("PORT") };

    expect(missingIn({ forwards, port }, ["middle"])).toEqual(["unreadCaller"]);
    expect(missingIn({ forwards, port }, ["other"])).toEqual([]);
  });

  it("have a reason when nothing calls the function, or one that passes the key on", () => {
    const elsewhere: Call = { ...region, runs: "other", inside: "read" };

    expect(missingIn({ elsewhere })).toEqual(["noCaller"]);
    expect(missingIn({ region, forwards })).toEqual(["noCaller"]);
  });

  it("have the reason that says the most when there are several", () => {
    const toLibrary: Call = { ...region, how: "handedOver" };

    expect(missingIn({ toLibrary, forwards }, ["read"])).toEqual([
      "handedOver",
    ]);
    expect(missingIn({ forwards }, ["middle"])).toEqual(["unreadCaller"]);
  });
});

describe("a call that runs the function its caller passes", () => {
  const fromParameter = (
    over: Partial<CalleeParameter> = {},
  ): Partial<CalleeCheck> => ({
    runsSeveral: true,
    from: [
      {
        parameter: "relay's fn",
        of: ["relay"],
        methods: [null],
        optional: false,
        ...over,
      },
    ],
  });
  /** The `fn(key)` in `relay(fn, key)`, which every caller of `relay` gets to. */
  const inRelay = (callee = fromParameter()): Call => ({
    runs: ["read", "other"],
    inside: "relay",
    passes: "its own parameter",
    callee,
  });
  const relayed = (hands: Partial<PassedCallee>, name = "REGION"): Call => ({
    runs: "relay",
    inside: null,
    passes: text(name),
    hands,
  });
  const unread = { entries: null, unread: "unreadValue" };

  it("counts for the callers that pass this function, and for no other", () => {
    const { source, passed } = programOf({
      "fn(key)": inRelay(),
      region: relayed({ functions: ["read"] }),
      port: relayed({ functions: ["other"] }, "PORT"),
    });

    expect(readsOf(source)).toEqual([
      ["region", [{ site: "read in read", entries: ["REGION"] }]],
    ]);
    expect(passed).toEqual(
      ["region", "port"].map((call) => ({
        call,
        parameter: "relay's fn",
        method: null,
      })),
    );
  });

  it("goes on to the callers of a function that passes its own parameter there", () => {
    const { source, passed } = programOf({
      "fn(key)": inRelay(),
      "relay(fn, key)": {
        runs: "relay",
        inside: "twice",
        passes: "its own parameter",
        hands: { passedOn: { parameter: "twice's fn", of: ["twice"] } },
      },
      region: { ...relayed({ functions: ["read"] }), runs: "twice" },
      port: { ...relayed({ functions: ["other"] }, "PORT"), runs: "twice" },
    });

    expect(readsOf(source)).toEqual([
      ["region", [{ site: "read in read", entries: ["REGION"] }]],
    ]);
    expect(passed.map(({ parameter }) => parameter)).toEqual([
      "relay's fn",
      "twice's fn",
      "twice's fn",
    ]);
  });

  it("is unread for a caller when nothing says what that one passes", () => {
    const { source } = programOf({
      "fn(key)": inRelay(),
      nothingFound: relayed({ functions: [] }),
      oneOfSeveral: relayed({ functions: ["other"], isComplete: false }),
      moved: { ...relayed({ functions: ["read"] }), how: "moved" },
    });

    expect(readsOf(source)).toEqual([
      ["nothingFound", [{ site: "read in read", ...unread }]],
      ["oneOfSeveral", [{ site: "read in read", ...unread }]],
      [
        "moved",
        [{ site: "read in read", entries: null, unread: "boundArguments" }],
      ],
    ]);
  });

  it("may still run it when the callee is only sometimes the parameter", () => {
    const { source } = programOf({
      "(fn || read)(key)": inRelay(fromParameter({ optional: true })),
      port: relayed({ functions: ["other"] }, "PORT"),
    });

    expect(readsOf(source)).toEqual([
      ["port", [{ site: "read in read", ...unread }]],
    ]);
  });

  it("runs the other branch of a condition whatever the caller passes, and a fallback only without a function", () => {
    const port = relayed({ functions: ["other"] }, "PORT");
    const readsThrough = (optional: boolean) => {
      const callee = { ...fromParameter({ optional }), certain: ["read"] };
      return readsOf(programOf({ "(…)(key)": inRelay(callee), port }).source);
    };

    expect(readsThrough(true)).toEqual([
      ["port", [{ site: "read in read", entries: ["PORT"] }]],
    ]);
    expect(readsThrough(false)).toEqual([]);
  });

  it("is unread when it runs one of several and no caller decides which", () => {
    const { source } = programOf({
      "pick()(key)": {
        runs: ["read", "other"],
        inside: null,
        passes: text("REGION"),
        callee: { runsSeveral: true },
      },
      "found(key)": {
        runs: ["read", "other"],
        inside: null,
        passes: text("PORT"),
        callee: { runsSeveral: true, certain: ["read"] },
      },
    });

    expect(readsOf(source)).toEqual([
      ["pick()(key)", [{ site: "read in read", ...unread }]],
      ["found(key)", [{ site: "read in read", entries: ["PORT"] }]],
    ]);
  });

  it("counts in the function around it when the key is written there", () => {
    const { source } = programOf({
      'fn("REGION")': { ...inRelay(), passes: text("REGION") },
    });

    expect(readsOf(source)).toEqual([
      ['fn("REGION")', [{ site: "read in read", entries: ["REGION"] }]],
    ]);
  });
});

describe("the environment reads that calls decide", () => {
  function readsOver(passes: Value, copes = false) {
    const { source, asked } = programOf({
      "a.py:1-9": { runs: "read", inside: null, passes },
    });
    const noted: Array<[string, string]> = [];
    const reads = new EnvironmentReads({
      ...source,
      keys: () => [readIn("read")],
      copes: () => copes,
      noteLookup: (id, found) => noted.push([id, found()]),
    });
    return { reads, noted, asked };
  }

  it("works them out once, for every file", () => {
    const { reads, asked } = readsOver(text("REGION"));
    reads.settle();

    expect(reads.decidedAt("a.py:1-9")).toEqual([
      { site: "read in read", entries: ["REGION"] },
    ]);
    expect(reads.decidedAt("a.py:20-29")).toEqual([]);
    expect(reads.decidedAt("b.py:1-9")).toEqual([]);
    expect(asked).toEqual([["read"]]);
  });

  it("keeps two calls in one file apart", () => {
    const { source } = programOf({
      "a.py:1-9": { runs: "read", inside: null, passes: text("REGION") },
      "a.py:20-29": { runs: "read", inside: null, passes: text("PORT") },
    });
    const reads = new EnvironmentReads({
      ...source,
      keys: () => [readIn("read")],
      copes: () => false,
      noteLookup: () => undefined,
    });

    expect(
      ["a.py:1-9", "a.py:20-29"].map((call) => reads.decidedAt(call)),
    ).toEqual([
      [{ site: "read in read", entries: ["REGION"] }],
      [{ site: "read in read", entries: ["PORT"] }],
    ]);
  });

  it("notes what the call's file got, which another run can work out again", () => {
    const { reads, noted } = readsOver(text("REGION"));
    reads.decidedAt("a.py:20-29");
    reads.decidedAt("b.py:1-9");
    const [inA, inB] = noted.map(([id]) => id);
    const again = (other: EnvironmentReads<Written>) => [
      other.lookupAgain(inA ?? ""),
      other.lookupAgain(inB ?? ""),
    ];

    expect(again(readsOver(text("REGION")).reads)).toEqual(
      noted.map(([, found]) => found),
    );
    expect(again(readsOver(text("PORT")).reads)[0]).not.toBe(noted[0]?.[1]);
    expect(again(readsOver(text("REGION"), true).reads)[0]).not.toBe(
      noted[0]?.[1],
    );
    expect(reads.lookupAgain("something else")).toBeNull();
  });

  it("says why a read may have more callers, and notes that with the read's file", () => {
    const site = "a.py:40-60";
    const settingFrom = (unread: readonly string[]) => {
      const region = { runs: "read", inside: null, passes: text("REGION") };
      const { source } = programOf({ "b.py:1-9": region }, unread);
      const noted: Array<[string, string]> = [];
      const reads = new EnvironmentReads({
        ...source,
        keys: () => [{ ...readIn("read"), site }],
        copes: () => false,
        noteLookup: (id, found) => noted.push([id, found()]),
      });
      return { reason: reads.unreadCallersOf(site), noted, reads };
    };
    const missing = settingFrom(["read"]);
    const complete = settingFrom([]);

    expect(missing.reason).toBe("unreadCaller");
    expect(complete.reason).toBeNull();
    expect(complete.reads.lookupAgain(missing.noted[0]?.[0] ?? "")).not.toBe(
      missing.noted[0]?.[1],
    );
  });
});
