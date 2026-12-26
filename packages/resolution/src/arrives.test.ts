// Which function a call runs and what it passes, over facts written by
// hand, so what is under test is the rules and not one language's facts.

import { describe, expect, it, vi } from "vitest";

import { Database, profileEvaluation } from "@suss/datalog";

import {
  arrivalsAt,
  callersAgain,
  callersOf,
  DependencyLedger,
  mayHaveUnreadCallers,
  observeDemand,
  parametersSurelyGiven,
} from "./index.js";

type Fact = [string, ...string[]];

function load(facts: readonly Fact[]): Database {
  const db = new Database();
  for (const [relation, ...row] of facts) {
    db.add(relation, row);
  }
  return db;
}

/** `function send(path, retries = 3)` in `helpers`, exported under its own name. */
const SEND: readonly Fact[] = [
  ["func", "sendFn"],
  ["binds", "helpers#send", "sendFn"],
  ["exportsAs", "helpers", "send", "helpers#send"],
  ["paramOf", "sendFn", "0", "send#path"],
  ["paramNamed", "sendFn", "path", "send#path"],
  ["paramOf", "sendFn", "1", "send#retries"],
  ["paramNamed", "sendFn", "retries", "send#retries"],
  ["paramDefault", "send#retries", "three"],
];

/** `<callee>("/orders")` in a file that isn't a test. */
const called = (callee: string): readonly Fact[] => [
  ["call", "site", callee],
  ["callArg", "site", "0", "orders"],
  ["callOutsideTests", "site"],
];

/** Every way a call can reach `send` under another name, with the callee it is written as. */
const OTHER_NAMES: Record<string, { callee: string; facts: readonly Fact[] }> =
  {
    "an import under its own name": {
      callee: "app#send",
      facts: [["imports", "app#send", "helpers", "send"]],
    },
    "an import under another name": {
      callee: "app#post",
      facts: [
        ["imports", "app#import", "helpers", "send"],
        ["binds", "app#post", "app#import"],
      ],
    },
    "a member of the whole module": {
      callee: "app#helpers.send",
      facts: [
        ["imports", "app#helpers", "helpers", "*"],
        ["readsProperty", "app#helpers.send", "app#helpers", "send"],
      ],
    },
    "a name taken off the module": {
      callee: "app#post",
      facts: [
        ["imports", "app#helpers", "helpers", "*"],
        ["readsProperty", "app#taken", "app#helpers", "send"],
        ["binds", "app#post", "app#taken"],
      ],
    },
    "a member of an object under another name": {
      callee: "app#client.post",
      facts: [
        ["imports", "app#send", "helpers", "send"],
        ["objectValue", "app#object"],
        ["holdsProperty", "app#object", "post", "app#send"],
        ["binds", "app#client", "app#object"],
        ["readsProperty", "app#client.post", "app#client", "post"],
      ],
    },
    "a second export under another name": {
      callee: "app#post",
      facts: [
        ["exportsAs", "helpers", "post", "helpers#send"],
        ["imports", "app#post", "helpers", "post"],
      ],
    },
    "what a factory returns": {
      callee: "app#made",
      facts: [
        ["func", "makeFn"],
        ["returnsValue", "makeFn", "sendFn"],
        ["binds", "app#make", "makeFn"],
        ["call", "makeCall", "app#make"],
        ["callOutsideTests", "makeCall"],
        ["binds", "app#made", "makeCall"],
      ],
    },
    "a parameter it is passed to": {
      callee: "run#callback",
      facts: [
        ["imports", "app#send", "helpers", "send"],
        ["func", "runFn"],
        ["binds", "app#run", "runFn"],
        ["paramOf", "runFn", "0", "run#callback"],
        ["call", "runCall", "app#run"],
        ["callArg", "runCall", "0", "app#send"],
        ["callOutsideTests", "runCall"],
      ],
    },
    "one side of a fallback": {
      callee: "app#either",
      facts: [
        ["imports", "app#send", "helpers", "send"],
        ["fallbackBranch", "app#either", "app#send"],
      ],
    },
    "one branch of a condition": {
      callee: "app#picked",
      facts: [
        ["imports", "app#send", "helpers", "send"],
        ["conditionalBranch", "app#condition", "app#send"],
        ["binds", "app#picked", "app#condition"],
      ],
    },
  };

describe("which function a call runs", () => {
  for (const [form, { callee, facts }] of Object.entries(OTHER_NAMES)) {
    it(`finds the call from both sides through ${form}`, () => {
      const db = load([...SEND, ...facts, ...called(callee)]);

      expect(arrivalsAt(db, ["site"]).get("site")?.functions).toEqual([
        "sendFn",
      ]);
      expect(callersOf(db, ["sendFn"]).get("sendFn")).toEqual([
        { call: "site", fn: "sendFn", passes: "inPlace", receivers: [] },
      ]);
    });
  }

  it("asks every call of that name what it runs, and gives only the one that runs it", () => {
    // One object is what a function gives back, and nothing says what `row` is.
    const db = load([
      ["func", "getFn"],
      ["objectValue", "settings"],
      ["holdsProperty", "settings", "get", "getFn"],
      ["func", "currentFn"],
      ["returnsValue", "currentFn", "settings"],
      ["objectValue", "store"],
      ["holdsProperty", "store", "current", "currentFn"],
      ["binds", "app#store", "store"],
      ["readsProperty", "store.current", "app#store", "current"],
      ["call", "made", "store.current"],
      ["readsProperty", "made.get", "made", "get"],
      ["call", "onSettings", "made.get"],
      ["callOutsideTests", "onSettings"],
      ["readsProperty", "row.get", "row", "get"],
      ["call", "onRow", "row.get"],
      ["callOutsideTests", "onRow"],
    ]);

    const calls = callersOf(db, ["getFn"]).get("getFn");
    expect(calls?.map(({ call }) => call)).toEqual(["onSettings"]);
    expect(mayHaveUnreadCallers(db, "getFn")).toBe(true);
    expect(db.facts("mayRun").map(([x]) => x)).toContain("onRow");
    expect(db.facts("mayBe").map(([x]) => x)).not.toContain("row.get");
  });

  it("asks what a test's call runs only for a function that a test has", () => {
    const db = load([
      ...SEND,
      ["imports", "app#send", "helpers", "send"],
      ...called("app#send"),
      ["imports", "spec#send", "helpers", "send"],
      ["call", "inTest", "spec#send"],
      ["func", "stubFn"],
      ["functionInTests", "stubFn"],
      ["binds", "spec#stub", "stubFn"],
      ["call", "ofStub", "spec#stub"],
    ]);
    const callsOf = (fn: string) =>
      callersOf(db, [fn])
        .get(fn)
        ?.map(({ call }) => call);

    expect(callsOf("sendFn")).toEqual(["site"]);
    expect(db.facts("mayRun").map(([x]) => x)).toContain("inTest");
    expect(db.facts("worthAsking")).toEqual([["site"]]);
    expect(callsOf("stubFn")).toEqual(["ofStub"]);
  });

  it("tells a cache to ask again, since a new call by the name has no key that the last answer had", () => {
    const facts: Fact[] = [
      ...SEND,
      ["imports", "app#send", "helpers", "send"],
      ...called("app#send"),
    ];
    const db = load(facts);
    const ledger = new DependencyLedger([]);
    observeDemand(db, ledger);
    const noted = vi.spyOn(ledger, "looked");
    callersOf(db, ["sendFn"]);
    const [id = "", found = ""] = noted.mock.calls[0] ?? [];

    expect(callersAgain(load(facts), id)).toBe(found);
    expect(callersAgain(load(facts), "memberNamed send")).toBeNull();
    const calledTwice = load([
      ...facts,
      ["imports", "late#send", "helpers", "send"],
      ["call", "lateSite", "late#send"],
      ["callOutsideTests", "lateSite"],
    ]);
    expect(callersAgain(calledTwice, id)).not.toBe(found);
    const calledOnUnread = load([
      ...facts,
      ["readsProperty", "row.send", "row", "send"],
      ["call", "onRow", "row.send"],
      ["callOutsideTests", "onRow"],
    ]);
    expect(callersAgain(calledOnUnread, id)).not.toBe(found);
  });

  it("says where the receiver of the call was made, or every place that makes one for a method's own", () => {
    const db = load([
      ["objectValue", "Api"],
      ["binds", "ApiRef", "Api"],
      ["func", "getFn"],
      ["holdsProperty", "Api", "get", "getFn"],
      ["instanceOf", "load#this", "Api"],
      ...["v1", "v2"].flatMap(
        (name): Array<[string, ...string[]]> => [
          ["call", `${name}Made`, "ApiRef"],
          ["writtenValue", `${name}Made`],
          ["binds", name, `${name}Made`],
        ],
      ),
      ["readsProperty", "v1.get", "v1", "get"],
      ["call", "onOne", "v1.get"],
      ["callOutsideTests", "onOne"],
      ["readsProperty", "this.get", "load#this", "get"],
      ["call", "onItself", "this.get"],
      ["callOutsideTests", "onItself"],
    ]);

    expect(
      callersOf(db, ["getFn"])
        .get("getFn")
        ?.map(({ call, receivers }) => [call, receivers]),
    ).toEqual([
      ["onItself", ["v1Made", "v2Made"]],
      ["onOne", ["v1Made"]],
    ]);
  });

  it("follows a field that the constructor fills with its parameter", () => {
    // class Box { constructor(fn) { this.run = fn } }
    const db = load([
      ...SEND,
      ["imports", "app#send", "helpers", "send"],
      ["objectValue", "Box"],
      ["func", "initFn"],
      ["initializes", "Box", "initFn"],
      ["paramOf", "initFn", "0", "initFn#fn"],
      ["storesProperty", "initFn", "run", "initFn#fn", "receiver"],
      ["binds", "app#Box", "Box"],
      ["call", "made", "app#Box"],
      ["writtenValue", "made"],
      ["callArg", "made", "0", "app#send"],
      ["binds", "app#box", "made"],
      ["readsProperty", "app#box.run", "app#box", "run"],
      ...called("app#box.run"),
    ]);

    expect(arrivalsAt(db, ["site"]).get("site")?.functions).toEqual(["sendFn"]);
    expect(callersOf(db, ["sendFn"]).get("sendFn")).toEqual([
      { call: "site", fn: "sendFn", passes: "inPlace", receivers: ["made"] },
    ]);
  });

  it("leaves out a member that has the name on an object that doesn't have the function", () => {
    const db = load([
      ...SEND,
      ["objectValue", "other"],
      ["holdsProperty", "other", "send", "elsewhere"],
      ["binds", "app#other", "other"],
      ["readsProperty", "app#other.send", "app#other", "send"],
      ...called("app#other.send"),
    ]);

    expect(callersOf(db, ["sendFn"]).get("sendFn")).toEqual([]);
  });

  describe("through a table", () => {
    /** `const table = { send, other }`, and `site` calls what `read` takes out of it. */
    const calledFrom = (...read: readonly Fact[]) =>
      load([
        ...SEND,
        ["imports", "app#send", "helpers", "send"],
        ["func", "otherFn"],
        ["objectValue", "table"],
        ["holdsProperty", "table", "send", "app#send"],
        ["writtenEntryAt", "table", "0", "app#send", "value"],
        ["holdsProperty", "table", "other", "otherFn"],
        ["writtenEntryAt", "table", "1", "otherFn", "value"],
        ["binds", "app#table", "table"],
        ...read,
        ...called("app#table[kind]"),
      ]);

    it("finds the call under a key worked out at run time, however the read is stated", () => {
      for (const relation of ["choosesEntry", "choosesWrittenEntry"]) {
        const db = calledFrom([relation, "app#table[kind]", "app#table"]);

        const { functions, chosen } =
          arrivalsAt(db, ["site"]).get("site") ?? {};
        expect([...(functions ?? [])].sort()).toEqual(["otherFn", "sendFn"]);
        expect(chosen).toBe(true);
        expect(
          callersOf(db, ["sendFn"])
            .get("sendFn")
            ?.map(({ call }) => call),
        ).toEqual(["site"]);
      }
    });

    it("finds the call of a variable that loops over a list with the function in it", () => {
      const db = calledFrom(
        ["binds", "app#table[kind]", "app#each"],
        ["elementOf", "app#each", "app#table"],
      );

      const { functions, chosen } = arrivalsAt(db, ["site"]).get("site") ?? {};
      expect([...(functions ?? [])].sort()).toEqual(["otherFn", "sendFn"]);
      expect(chosen).toBe(true);
      expect(callersOf(db, ["sendFn"]).get("sendFn")).toHaveLength(1);
    });

    it("takes a key written out in part only where the entry's name fits it", () => {
      const partly = (start: string) =>
        calledFrom([
          "choosesEntryLike",
          "app#table[kind]",
          "app#table",
          start,
          "",
        ]);

      expect(callersOf(partly("se"), ["sendFn"]).get("sendFn")).toHaveLength(1);
      expect(arrivalsAt(partly("se"), ["site"]).get("site")?.functions).toEqual(
        ["sendFn"],
      );
      expect(callersOf(partly("ot"), ["sendFn"]).get("sendFn")).toEqual([]);
    });

    it("finds a function stored under a key that is worked out as well", () => {
      const db = load([
        ...SEND,
        ["imports", "app#send", "helpers", "send"],
        ["objectValue", "table"],
        ["binds", "app#table", "table"],
        ["holdsUnderKey", "app#table", "app#send"],
        ["choosesEntry", "app#table[kind]", "app#table"],
        ...called("app#table[kind]"),
      ]);

      expect(callersOf(db, ["sendFn"]).get("sendFn")).toHaveLength(1);
    });
  });

  describe("through a subscript that runs a method", () => {
    /** Ruby's `def self.[](key)` and `def [](key)` on one class. */
    const CONFIG: readonly Fact[] = [
      ["runsForSubscript", "[]", "instance"],
      ["runsForSubscript", ".[]", "class"],
      ["objectValue", "Config"],
      ["binds", "app#Config", "Config"],
      ["func", "onClassFn"],
      ["holdsProperty", "Config", ".[]", "onClassFn"],
      ["paramOf", "onClassFn", "0", "onClass#key"],
      ["func", "onInstanceFn"],
      ["holdsProperty", "Config", "[]", "onInstanceFn"],
      ["paramOf", "onInstanceFn", "0", "onInstance#key"],
      ["selfReceiver", "onInstanceFn", "onInstance#self", "instance"],
    ];

    /** `config = Config.new`, at the call `made`. */
    const INSTANCE: readonly Fact[] = [
      ["call", "made", "app#Config"],
      ["writtenValue", "made"],
      ["binds", "app#config", "made"],
    ];

    /** `site` reads `<object>[path]`. */
    const subscripted = (object: string, ...more: readonly Fact[]) =>
      load([
        ...CONFIG,
        ["subscript", "site", object, "path"],
        ["callOutsideTests", "site"],
        ...more,
      ]);

    const callsOf = (db: Database, fn: string) =>
      callersOf(db, [fn])
        .get(fn)
        ?.map(({ call }) => call);

    it("finds the class's own method from both sides, with the key as its first argument", () => {
      const db = subscripted("app#Config");

      expect(callersOf(db, ["onClassFn"]).get("onClassFn")).toEqual([
        { call: "site", fn: "onClassFn", passes: "inPlace", receivers: [] },
      ]);
      expect(callsOf(db, "onInstanceFn")).toEqual([]);
      const arrivals = arrivalsAt(db, ["site"]).get("site");
      expect(arrivals?.functions).toEqual(["onClassFn"]);
      expect(arrivals?.given).toEqual(new Map([["onClass#key", ["path"]]]));
    });

    it("finds an instance's method, says where that was made, and passes it as the receiver", () => {
      const db = subscripted("app#config", ...INSTANCE);

      expect(
        callersOf(db, ["onInstanceFn"])
          .get("onInstanceFn")
          ?.map(({ call, receivers }) => [call, receivers]),
      ).toEqual([["site", ["made"]]]);
      expect(callsOf(db, "onClassFn")).toEqual([]);
      const arrivals = arrivalsAt(db, ["site"]).get("site");
      expect(arrivals?.functions).toEqual(["onInstanceFn"]);
      expect(arrivals?.given.get("onInstance#self")).toEqual(["app#config"]);
    });

    it("finds the method on an instance that a function without arguments hands back", () => {
      const db = subscripted(
        "current()",
        ...INSTANCE,
        ["func", "currentFn"],
        ["binds", "app#current", "currentFn"],
        ["returnsValue", "currentFn", "app#config"],
        ["call", "current()", "app#current"],
        ["callArgCount", "current()", "0"],
      );

      expect(callsOf(db, "onInstanceFn")).toEqual(["site"]);
    });

    it("leaves out a subscript on something else, and says that others may run it", () => {
      const db = subscripted("app#row");

      expect(callsOf(db, "onClassFn")).toEqual([]);
      expect(mayHaveUnreadCallers(db, "onClassFn")).toBe(true);
    });

    it("reads few rows for a class with many subscripts, whose results go elsewhere", () => {
      // `host = Config["HOST"]`, then `use(host)` and `host.strip`.
      const reads = Array.from({ length: 200 }, (_, at): Fact[] => [
        ["subscript", `site${at}`, "app#Config", `key${at}`],
        ["callOutsideTests", `site${at}`],
        ["readsEntry", `site${at}`, "app#Config", `KEY_${at}`],
        ["binds", `app#value${at}`, `site${at}`],
        ["call", `use${at}`, "app#use"],
        ["callArg", `use${at}`, "0", `app#value${at}`],
        ["readsProperty", `value${at}.strip`, `app#value${at}`, "strip"],
        ["call", `stripped${at}`, `value${at}.strip`],
        ["binds", `app#short${at}`, `stripped${at}`],
      ]);
      const db = load([
        ...CONFIG,
        ["func", "loadFn"],
        ["holdsProperty", "Config", ".load", "loadFn"],
        ["func", "useFn"],
        ["binds", "app#use", "useFn"],
        ["paramOf", "useFn", "0", "use#value"],
        ["binds", "use#kept", "use#value"],
        ...reads.flat(),
      ]);

      const { result, profile } = profileEvaluation(() =>
        callsOf(db, "loadFn"),
      );
      expect(result).toEqual([]);
      // Going on from each result reads about 100,000.
      expect(profile.examined).toBeLessThan(10_000);
    });

    it("doesn't take the result of a subscript on a class for one of its methods", () => {
      // `Config["HOST"].call` would otherwise look like a call of `[]`.
      const db = subscripted(
        "app#Config",
        ["readsEntry", "site", "app#Config", "HOST"],
        ["readsProperty", "site.call", "site", "call"],
        ["call", "onResult", "site.call"],
        ["callOutsideTests", "onResult"],
      );

      expect(callsOf(db, "onClassFn")).toEqual(["site"]);
      expect(db.facts("mayBe").map(([x]) => x)).not.toContain("site");
    });
  });

  describe("when the function is passed to another call", () => {
    /** `pool.submit(send, "/orders")`, where `site` passes `send` on. */
    const passedOn = (...facts: readonly Fact[]) => {
      const db = load([
        ...SEND,
        ["imports", "app#send", "helpers", "send"],
        ["imports", "app#submit", "pool", "submit"],
        ["call", "site", "app#submit"],
        ["callOutsideTests", "site"],
        ...facts,
      ]);
      return callersOf(db, ["sendFn"])
        .get("sendFn")
        ?.map(({ call, passes }) => [call, passes]);
    };

    it("counts a call of code that isn't in the run as a caller nobody can read", () => {
      expect(passedOn(["callArg", "site", "0", "app#send"])).toEqual([
        ["site", "handedOver"],
      ]);
      expect(
        passedOn(["callKeywordArg", "site", "target", "app#send"]),
      ).toEqual([["site", "handedOver"]]);
    });

    it("finds it in an object or a list written there, and under Ruby's `&`", () => {
      expect(
        passedOn(
          ["objectValue", "handlers"],
          ["writtenEntryAt", "handlers", "0", "app#send", "value"],
          ["holdsProperty", "handlers", "onDone", "app#send"],
          ["callArg", "site", "0", "handlers"],
        ),
      ).toEqual([["site", "handedOver"]]);
      expect(
        passedOn(
          ["holdsUnderKey", "&send", "app#send"],
          ["callArg", "site", "0", "&send"],
        ),
      ).toEqual([["site", "handedOver"]]);
    });

    it("finds the class whose constructor was asked about", () => {
      const db = load([
        ["objectValue", "Client"],
        ["func", "initFn"],
        ["initializes", "Client", "initFn"],
        ["imports", "app#register", "container", "register"],
        ["call", "site", "app#register"],
        ["callOutsideTests", "site"],
        ["callArg", "site", "0", "Client"],
      ]);

      expect(callersOf(db, ["initFn"]).get("initFn")).toEqual([
        { call: "site", fn: "initFn", passes: "handedOver", receivers: [] },
      ]);
    });

    it("doesn't count one whose parameter or result the rules follow", () => {
      const intoProject: readonly Fact[] = [
        ["callArg", "site", "0", "app#send"],
        ["binds", "app#submit", "submitFn"],
        ["func", "submitFn"],
        ["paramOf", "submitFn", "0", "submit#task"],
      ];
      expect(passedOn(...intoProject)).toEqual([]);
      expect(
        passedOn(
          ...intoProject,
          ["call", "inside", "submit#task"],
          ["callOutsideTests", "inside"],
        ),
      ).toEqual([["inside", "inPlace"]]);
      expect(
        passedOn(...intoProject, ["signatureOnly", "submitFn"]),
        "a library's types say nothing about what it does with the function",
      ).toEqual([["site", "handedOver"]]);
    });
  });

  it("leaves out a test's call of production code, and keeps it when asked from the call", () => {
    const db = load([
      ...SEND,
      ["imports", "app#send", "helpers", "send"],
      ["call", "site", "app#send"],
      ["callArg", "site", "0", "orders"],
    ]);

    expect(callersOf(db, ["sendFn"]).get("sendFn")).toEqual([]);
    expect(arrivalsAt(db, ["site"]).get("site")?.functions).toEqual(["sendFn"]);
  });
});

describe("what a call passes", () => {
  const DIRECT: readonly Fact[] = [
    ...SEND,
    ["imports", "app#send", "helpers", "send"],
    ...called("app#send"),
  ];
  const passedWith = (facts: readonly Fact[]) => {
    const found = arrivalsAt(load([...DIRECT, ...facts]), ["site"]).get("site");
    return {
      given: Object.fromEntries(found?.given ?? []),
      byDefault: Object.fromEntries(found?.byDefault ?? []),
      unreadFrom: found?.unreadFrom,
    };
  };

  it("gives the argument by position, and the default of the parameter left out", () => {
    expect(passedWith([])).toEqual({
      given: { "send#path": ["orders"] },
      byDefault: { "send#retries": ["three"] },
      unreadFrom: null,
    });
  });

  it("gives a keyword argument in place of the default", () => {
    const { given, byDefault } = passedWith([
      ["callKeywordArg", "site", "retries", "five"],
    ]);

    expect(given).toEqual({
      "send#path": ["orders"],
      "send#retries": ["five"],
    });
    expect(byDefault).toEqual({});
  });

  it("says a parameter after a spread is unread, and does not give its default", () => {
    expect(passedWith([["callSpreadAt", "site", "1", "app#rest"]])).toEqual({
      given: { "send#path": ["orders"] },
      byDefault: {},
      unreadFrom: 1,
    });
  });

  it("does not take the spread itself for an argument", () => {
    const { given } = passedWith([
      ["callSpreadAt", "site", "1", "app#rest"],
      ["callArg", "site", "1", "...rest"],
    ]);

    expect(given).toEqual({ "send#path": ["orders"] });
  });

  it("gives an entry of a spread dictionary to the parameter of that name", () => {
    const spread: readonly Fact[] = [
      ["callSpreadNamed", "site", "app#options"],
    ];
    const dictionary: readonly Fact[] = [
      ["objectValue", "written"],
      ["holdsProperty", "written", "retries", "five"],
      ["binds", "app#options", "written"],
    ];

    expect(passedWith([...spread, ...dictionary]).given).toEqual({
      "send#path": ["orders"],
      "send#retries": ["five"],
    });
    expect(passedWith(spread).byDefault).toEqual({});
  });

  it("says a bound function's parameters are unread, unless only the receiver is bound", () => {
    const boundWith = (...args: Fact[]) => {
      const db = load([
        ...SEND,
        ["imports", "app#send", "helpers", "send"],
        ["readsProperty", "app#send.bind", "app#send", "bind"],
        ["call", "bindCall", "app#send.bind"],
        ["callArg", "bindCall", "0", "app#null"],
        ...args,
        ["returnsReceiver", "bind"],
        ["bindsArgumentsFrom", "bind", "1"],
        ["binds", "app#bound", "bindCall"],
        ...called("app#bound"),
      ]);
      return {
        arrivals: arrivalsAt(db, ["site"]).get("site"),
        passes: callersOf(db, ["sendFn"])
          .get("sendFn")
          ?.map(({ passes }) => passes),
      };
    };

    const onlyReceiver = boundWith();
    expect(onlyReceiver.arrivals?.unreadFrom).toBe(null);
    expect(onlyReceiver.passes).toEqual(["inPlace"]);
    const bound = boundWith(["callArg", "bindCall", "1", "app#path"]);
    expect(bound.arrivals?.functions).toEqual(["sendFn"]);
    expect(bound.arrivals?.unreadFrom).toBe(0);
    expect(bound.passes).toEqual(["moved"]);
  });

  it("finds the call of a method that runs its receiver, with the arguments unread", () => {
    const calledThrough = (object: string) =>
      load([
        ...SEND,
        ["imports", "app#send", "helpers", "send"],
        ["objectValue", "api"],
        ["readsProperty", "app#send.call", object, "call"],
        ["runsReceiver", "call"],
        ...called("app#send.call"),
      ]);

    const db = calledThrough("app#send");
    expect(arrivalsAt(db, ["site"]).get("site")).toMatchObject({
      functions: ["sendFn"],
      unreadFrom: 0,
    });
    expect(callersOf(db, ["sendFn"]).get("sendFn")).toMatchObject([
      { call: "site", passes: "moved" },
    ]);
    expect(
      arrivalsAt(calledThrough("api"), ["site"]).get("site")?.functions,
    ).toEqual([]);
  });

  it("finds a call whose first argument says which method to run, with the arguments unread", () => {
    const sent = (choice: Fact) =>
      load([
        ...SEND,
        ["imports", "app#send", "helpers", "send"],
        ["objectValue", "api"],
        ["holdsProperty", "api", "send", "app#send"],
        ["callsChosenEntry", "site"],
        choice,
        ...called("api.public_send"),
        ["readsProperty", "api.public_send", "api", "public_send"],
      ]);

    for (const choice of [
      ["choosesNamedEntry", "site", "api", "send"],
      ["choosesEntry", "site", "api"],
      ["choosesEntryLike", "site", "api", "se", ""],
    ] satisfies Fact[]) {
      const db = sent(choice);
      expect(callersOf(db, ["sendFn"]).get("sendFn")).toMatchObject([
        { call: "site", passes: "moved" },
      ]);
      expect(arrivalsAt(db, ["site"]).get("site")?.unreadFrom).toBe(0);
    }

    const another = sent(["choosesNamedEntry", "site", "api", "other"]);
    expect(callersOf(another, ["sendFn"]).get("sendFn")).toEqual([]);
  });

  describe("which parameters surely get an argument", () => {
    /** `const { setup } = helpers`, and `site` passes the app to whatever `callee` is. */
    const parametersGiven = (callee: string, ...more: readonly Fact[]) => {
      const db = load([
        ["func", "setupFn"],
        ["paramOf", "setupFn", "0", "setup#server"],
        ["objectValue", "helpers"],
        ["holdsProperty", "helpers", "setup", "setupFn"],
        ["binds", "app#helpers", "helpers"],
        ["readsProperty", "app#taken", "app#helpers", "setup"],
        ["binds", "app#setup", "app#taken"],
        ["call", "site", callee],
        ["callArg", "site", "0", "app"],
        ...more,
      ]);
      const arrivals = arrivalsAt(db, ["site"]).get("site");
      return arrivals && parametersSurelyGiven(arrivals, new Set(["app"]));
    };

    it("gives the parameter of a function taken out of an object", () => {
      expect(parametersGiven("app#setup")).toEqual(["setup#server"]);
    });

    it("gives none after a `bind`, which moves the arguments", () => {
      expect(
        parametersGiven(
          "app#bound",
          ["bindsArgumentsFrom", "bind", "1"],
          ["returnsReceiver", "bind"],
          ["binds", "app#bound", "bindCall"],
          ["call", "bindCall", "bindRead"],
          ["readsProperty", "bindRead", "app#setup", "bind"],
          ["callArg", "bindCall", "1", "options"],
        ),
      ).toEqual([]);
    });

    it("gives none where the function is one of two, or comes off one of two objects", () => {
      expect(
        parametersGiven(
          "app#either",
          ["fallbackBranch", "app#either", "app#custom"],
          ["fallbackBranch", "app#either", "app#setup"],
        ),
      ).toEqual([]);
      expect(
        parametersGiven(
          "app#either.setup",
          ["readsProperty", "app#either.setup", "app#either", "setup"],
          ["conditionalBranch", "app#either", "app#custom"],
          ["conditionalBranch", "app#either", "app#helpers"],
        ),
      ).toEqual([]);
    });
  });

  it("gives the receiver of a method call to the method's own receiver", () => {
    const db = load([
      ["func", "getFn"],
      ["objectValue", "client"],
      ["holdsProperty", "client", "get", "getFn"],
      ["selfReceiver", "getFn", "get#this", "instance"],
      ["binds", "app#client", "client"],
      ["readsProperty", "app#client.get", "app#client", "get"],
      ["call", "site", "app#client.get"],
      ["callOutsideTests", "site"],
    ]);

    expect([...(arrivalsAt(db, ["site"]).get("site")?.given ?? [])]).toEqual([
      ["get#this", ["app#client"]],
    ]);
  });
});
