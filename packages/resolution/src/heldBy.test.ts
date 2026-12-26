// Where an app goes, over facts written by hand, so what is under test is
// which facts carry the app on and which calls the answer says it meets.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  closeGroup,
  FURTHER_HOLDERS_QUESTION,
  type HeldQuestion,
  HOLDERS_QUESTION,
  heldUsesOf,
} from "./index.js";

type Facts = Array<[string, ...string[]]>;

function databaseOf(facts: Facts): Database {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  return db;
}

function usesIn(db: Database, question: HeldQuestion, key = "made") {
  const uses = heldUsesOf(db, [key], question).get(key);
  expect(uses).toBeDefined();
  return uses as NonNullable<typeof uses>;
}

function usesAfter(facts: Facts, question: HeldQuestion = HOLDERS_QUESTION) {
  return usesIn(databaseOf(facts), question);
}

/** `app = FastAPI()` at the top of `main.py`. */
const BUILT: Facts = [["binds", "main#app", "made"]];

/** A project function `setup(server)`, called from `main.py` as `setup(...)`. */
const SETUP: Facts = [
  ["func", "setupFn"],
  ["binds", "main#setup", "setupFn"],
  ["paramOf", "setupFn", "0", "setupFn#server"],
  ["call", "setupCall", "main#setup"],
];

/** `const { setup } = helpers`, and the app as the argument of a call whose callee each test states. */
const TAKEN_OUT: Facts = [
  ...BUILT,
  ["callArg", "setupCall", "0", "main#app"],
  ["binds", "main#setup", "main#taken"],
  ["readsProperty", "main#taken", "main#helpers", "setup"],
  ["binds", "main#helpers", "helpers"],
  ["objectValue", "helpers"],
  ["holdsProperty", "helpers", "setup", "setupFn"],
  ["func", "setupFn"],
  ["paramOf", "setupFn", "0", "setupFn#server"],
];

describe("where an app goes", () => {
  it("lists each method called on it, under any name it is written to", () => {
    const uses = usesAfter([
      ...BUILT,
      ["binds", "main#application", "main#app"],
      ["readsProperty", "frontendRead", "main#application", "frontend"],
      ["call", "frontendCall", "frontendRead"],
    ]);

    expect(uses.calls).toEqual([{ call: "frontendCall", method: "frontend" }]);
    expect(uses.arguments).toEqual([]);
  });

  it("lists each place that has it, in the function it is passed to as well", () => {
    const uses = usesAfter([
      ...BUILT,
      ...SETUP,
      ["callArg", "setupCall", "0", "main#app"],
      ["binds", "setupFn#read", "setupFn#server"],
    ]);

    expect([...uses.places].sort()).toEqual([
      "made",
      "main#app",
      "setupFn#read",
      "setupFn#server",
    ]);
  });

  it("follows it into a function taken out of an object when that is asked, and says only the call shows it", () => {
    const uses = usesAfter(
      [...TAKEN_OUT, ["call", "setupCall", "main#setup"]],
      FURTHER_HOLDERS_QUESTION,
    );

    expect(uses.places).toContain("setupFn#server");
    expect([...uses.taken]).toEqual(["setupCall"]);
    expect([...uses.into]).toEqual([]);
  });

  it("lists what it meets in there, in a function that one calls, and in a second one taken out", () => {
    const uses = usesAfter(
      [
        ...TAKEN_OUT,
        ["call", "setupCall", "main#setup"],
        ["callArg", "plainCall", "0", "setupFn#server"],
        ["call", "plainCall", "main#plain"],
        ["binds", "main#plain", "plainFn"],
        ["func", "plainFn"],
        ["paramOf", "plainFn", "0", "plainFn#server"],
        ["readsProperty", "getRead", "plainFn#server", "get"],
        ["call", "getCall", "getRead"],
        ["callArg", "nextCall", "0", "plainFn#server"],
        ["call", "nextCall", "main#next"],
        ["binds", "main#next", "main#nextTaken"],
        ["readsProperty", "main#nextTaken", "main#helpers", "next"],
        ["holdsProperty", "helpers", "next", "nextFn"],
        ["func", "nextFn"],
        ["paramOf", "nextFn", "0", "nextFn#server"],
        ["readsProperty", "postRead", "nextFn#server", "post"],
        ["call", "postCall", "postRead"],
      ],
      FURTHER_HOLDERS_QUESTION,
    );

    expect(uses.calls).toEqual([
      { call: "getCall", method: "get" },
      { call: "postCall", method: "post" },
    ]);
    expect([...uses.taken]).toEqual(["nextCall", "setupCall"]);
    expect([...uses.into]).toEqual(["plainCall"]);
  });

  it("stops at the call into such a function when it isn't asked", () => {
    const uses = usesAfter([...TAKEN_OUT, ["call", "setupCall", "main#setup"]]);

    expect(uses.places).not.toContain("setupFn#server");
    expect(uses.arguments).toEqual(["setupCall"]);
    expect([...uses.taken, ...uses.into]).toEqual([]);
  });

  const BOTH: HeldQuestion[] = [HOLDERS_QUESTION, FURTHER_HOLDERS_QUESTION];
  const CALLED: Facts = [...TAKEN_OUT, ["call", "setupCall", "main#setup"]];

  it.each([
    ["in one group", () => {}],
    ["after the first one's rows went", closeGroup],
  ])(
    "gives each question what it finds alone, whichever comes first, %s",
    (_, between) => {
      for (const order of [BOTH, [...BOTH].reverse()]) {
        const db = databaseOf(CALLED);
        for (const question of [...order, ...order]) {
          expect(usesIn(db, question)).toEqual(usesAfter(CALLED, question));
          between(db);
        }
      }
    },
  );

  it("doesn't follow it through a `bind`, which moves the arguments", () => {
    const uses = usesAfter(
      [
        ...TAKEN_OUT,
        ["call", "setupCall", "main#bound"],
        ["call", "main#bound", "bindRead"],
        ["readsProperty", "bindRead", "main#setup", "bind"],
        ["returnsReceiver", "bind"],
        ["callArg", "main#bound", "1", "main#options"],
      ],
      FURTHER_HOLDERS_QUESTION,
    );

    expect(uses.places).not.toContain("setupFn#server");
    expect(uses.arguments).toEqual(["setupCall"]);
    expect([...uses.taken, ...uses.into]).toEqual([]);
  });

  it("doesn't follow it into the second choice of `custom || setup`", () => {
    const uses = usesAfter(
      [
        ...TAKEN_OUT,
        ["call", "setupCall", "main#either"],
        ["fallbackBranch", "main#either", "main#custom"],
        ["fallbackBranch", "main#either", "main#setup"],
      ],
      FURTHER_HOLDERS_QUESTION,
    );

    expect(uses.places).not.toContain("setupFn#server");
    expect([...uses.taken, ...uses.into]).toEqual([]);
  });

  it("lists a call it is passed to, by position or by keyword", () => {
    const uses = usesAfter([
      ...BUILT,
      ["callArg", "runCall", "0", "main#app"],
      ["callKeywordArg", "wrapCall", "app", "main#app"],
    ]);

    expect([...uses.arguments].sort()).toEqual(["runCall", "wrapCall"]);
    expect(uses.into.size).toBe(0);
  });

  it("lists what it meets by file and place, whatever order the facts came in", () => {
    const places = ["b.py:5-9", "a.py:120-130", "a.py:40-60"];
    const facts: Facts = [...BUILT];
    for (const place of places) {
      facts.push(
        ["callArg", place, "0", "main#app"],
        ["readsProperty", `${place}#read`, "main#app", "mount"],
        ["call", place, `${place}#read`],
      );
    }

    const inOrder = ["a.py:40-60", "a.py:120-130", "b.py:5-9"];
    for (const one of [facts, [...facts].reverse()]) {
      const uses = usesAfter(one);
      expect(uses.arguments).toEqual(inOrder);
      expect(uses.calls.map(({ call }) => call)).toEqual(inOrder);
    }
  });

  it("follows it into a project function's parameter, and says that call goes into the project", () => {
    const uses = usesAfter([
      ...BUILT,
      ...SETUP,
      ["callArg", "setupCall", "0", "main#app"],
      ["readsProperty", "mountRead", "setupFn#server", "mount"],
      ["call", "mountCall", "mountRead"],
    ]);

    expect(uses.arguments).toEqual(["setupCall"]);
    expect([...uses.into]).toEqual(["setupCall"]);
    expect(uses.calls).toEqual([{ call: "mountCall", method: "mount" }]);
  });

  it("follows it into another module that imports it, by name or off the module", () => {
    const uses = usesAfter([
      ...BUILT,
      ["exportsAs", "main", "app", "main#app"],
      ["imports", "metrics#app", "main", "app"],
      ["callArg", "exposeCall", "0", "metrics#app"],
      ["imports", "tasks#main", "main", "*"],
      ["readsProperty", "appRead", "tasks#main", "app"],
      ["callArg", "instrumentCall", "0", "appRead"],
    ]);

    expect([...uses.arguments].sort()).toEqual([
      "exposeCall",
      "instrumentCall",
    ]);
  });

  it("follows it out of a project function that returns it, to the call's result", () => {
    const uses = usesAfter([
      ["binds", "factory#app", "made"],
      ["func", "factory"],
      ["returnsValue", "factory", "factory#app"],
      ["binds", "main#create_app", "factory"],
      ["call", "createCall", "main#create_app"],
      ["binds", "main#app", "createCall"],
      ["readsProperty", "frontendRead", "main#app", "frontend"],
      ["call", "frontendCall", "frontendRead"],
    ]);

    expect(uses.calls).toEqual([{ call: "frontendCall", method: "frontend" }]);
  });

  it("follows it through a method listed as returning its receiver, and no other", () => {
    const chainedAfter = (method: string): Facts => [
      ["returnsReceiver", "typed"],
      ["readsProperty", "firstRead", "made", method],
      ["call", "firstCall", "firstRead"],
      ["binds", "main#app", "firstCall"],
      ["readsProperty", "frontendRead", "main#app", "frontend"],
      ["call", "frontendCall", "frontendRead"],
    ];
    const methodsAfter = (method: string): string[] =>
      usesAfter(chainedAfter(method))
        .calls.map((one) => one.method)
        .sort();

    expect(methodsAfter("typed")).toEqual(["frontend", "typed"]);
    expect(methodsAfter("other")).toEqual(["other"]);
  });

  it("lists a member read off it that has a method called or is passed on", () => {
    const uses = usesAfter([
      ...BUILT,
      ["readsProperty", "routerRead", "main#app", "router"],
      ["readsProperty", "addRead", "routerRead", "add_route"],
      ["call", "addCall", "addRead"],
      ["readsProperty", "wsgiRead", "main#app", "wsgi_app"],
      ["callArg", "fixCall", "0", "wsgiRead"],
    ]);

    expect(uses.partCalls).toEqual([{ call: "addCall", member: "router" }]);
    expect(uses.partArguments).toEqual([
      { call: "fixCall", read: "wsgiRead", member: "wsgi_app" },
    ]);
    expect(uses.partsPassed).toEqual([
      { read: "wsgiRead", member: "wsgi_app" },
    ]);
  });

  /** `module.exports = { app }`, which another file requires. */
  const EXPORTED_ON_OBJECT: Facts = [
    ...BUILT,
    ["holdsProperty", "exported", "app", "main#app"],
    ["exportsAs", "main", "export=", "exported"],
    ["imports", "tasks#main", "main", "export="],
  ];

  it("follows it off an object it is written into, by its name there", () => {
    const uses = usesAfter([
      ...EXPORTED_ON_OBJECT,
      ["readsProperty", "appRead", "tasks#main", "app"],
      ["binds", "tasks#app", "appRead"],
      ["readsProperty", "getRead", "tasks#app", "get"],
      ["call", "getCall", "getRead"],
      ["readsProperty", "dbRead", "tasks#main", "db"],
      ["readsProperty", "findRead", "dbRead", "find"],
      ["call", "findCall", "findRead"],
    ]);

    expect(uses.calls).toEqual([{ call: "getCall", method: "get" }]);
    expect(uses.stored).toEqual(["exported"]);
  });

  it("follows it off an object inside another, passed to a project function", () => {
    const uses = usesAfter([
      ...BUILT,
      ...SETUP,
      ["holdsProperty", "inner", "app", "main#app"],
      ["holdsProperty", "outer", "web", "inner"],
      ["callArg", "setupCall", "0", "outer"],
      ["readsProperty", "webRead", "setupFn#server", "web"],
      ["readsProperty", "appRead", "webRead", "app"],
      ["readsProperty", "getRead", "appRead", "get"],
      ["call", "getCall", "getRead"],
    ]);

    expect(uses.calls).toEqual([{ call: "getCall", method: "get" }]);
  });

  it("lists an object it is stored on", () => {
    const uses = usesAfter([
      ...BUILT,
      ["storesProperty", "selfRead", "app", "main#app", "unplaced"],
    ]);

    expect(uses.stored).toEqual(["selfRead"]);
  });
});
