// The rules on their own, fed facts by hand.
//
// Every case here is written as facts rather than as source, so what is
// being tested is the inference and nothing else. A language adapter
// that can produce these facts inherits every answer below without
// writing a rule.

import { describe, expect, it } from "vitest";

import { Database, evaluate } from "@suss/datalog";

import { stateCallsOutsideTests } from "./handWrittenFacts.js";
import {
  askResolution,
  askResolutionUnder,
  isWrittenAsUnder,
  RESOLUTION_RULES,
  resolutionProgram,
} from "./index.js";

/**
 * Feed facts in, run the rules, and read one relation back, keeping the
 * tuples with `subject` in column `at`. Every relation here is keyed by
 * the value asked about except `passesArgument`, which is keyed by the call.
 */
function derive(
  facts: Array<[string, ...string[]]>,
  relation: string,
  subject: string,
  at = 0,
): ReadonlyArray<ReadonlyArray<string | number>> {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  stateCallsOutsideTests(db);
  return evaluate(db, RESOLUTION_RULES)
    .facts(relation)
    .filter((t) => t[at] === subject);
}

/** What a value comes down to. */
function resolutionsOf(
  facts: Array<[string, ...string[]]>,
  value: string,
): string[] {
  return derive(facts, "resolves", value)
    .map((t) => String(t[1]))
    .sort();
}

/** What calling a value gives back. */
function resultsOf(
  facts: Array<[string, ...string[]]>,
  value: string,
): string[] {
  return derive(facts, "givesBack", value)
    .map((t) => String(t[1]))
    .sort();
}

/** The expressions a value is written as. */
function writtenAsOf(
  facts: Array<[string, ...string[]]>,
  value: string,
): string[] {
  return derive(facts, "isWrittenAs", value)
    .map((t) => String(t[1]))
    .sort();
}

/** The kinds of walk that get from one value to another. */
function kindsReached(
  facts: Array<[string, ...string[]]>,
  from: string,
  to: string,
): string[] {
  return derive(facts, "reaches", from)
    .filter((t) => t[1] === to)
    .map((t) => String(t[2]))
    .sort();
}

/** What each call site put in a parameter, as `call:argument`. */
function perCallSite(
  facts: Array<[string, ...string[]]>,
  param: string,
): string[] {
  return derive(facts, "passesArgument", param, 1)
    .map((t) => `${t[0]}:${t[2]}`)
    .sort();
}

/** The objects an expression refers to, narrowed the way the question is. */
function objectsOf(
  facts: Array<[string, ...string[]]>,
  value: string,
): string[] {
  const stated = new Set(
    facts.filter(([relation]) => relation === "objectValue").map(([, o]) => o),
  );
  return derive(facts, "objectOf", value)
    .map((t) => String(t[1]))
    .filter((object) => stated.has(object))
    .sort();
}

/** Every object an expression refers to, an allocation site included. */
function everyObjectOf(
  facts: Array<[string, ...string[]]>,
  value: string,
): string[] {
  return derive(facts, "objectOf", value)
    .map((t) => String(t[1]))
    .sort();
}

/** What an object contains, as `name:value` pairs. */
function containedIn(
  facts: Array<[string, ...string[]]>,
  object: string,
): string[] {
  return derive(facts, "contains", object)
    .map((t) => `${String(t[1])}:${String(t[2])}`)
    .sort();
}

/** The expressions a value is written as, read under one allocation site. */
function writtenAsUnder(
  facts: Array<[string, ...string[]]>,
  value: string,
  site: string,
): string[] {
  return derive(facts, "isWrittenAsUnder", value)
    .filter((t) => t[1] === site)
    .map((t) => String(t[2]))
    .sort();
}

/** The (module, name) pairs a value's chain arrives at. */
function originsOf(
  facts: Array<[string, ...string[]]>,
  value: string,
): string[] {
  return pairs(derive(facts, "comesFrom", value));
}

/** The (module, name) pairs calling a function ends up reaching. */
function callsOf(facts: Array<[string, ...string[]]>, fn: string): string[] {
  return pairs(derive(facts, "callsInto", fn));
}

const pairs = (
  tuples: ReadonlyArray<ReadonlyArray<string | number>>,
): string[] => tuples.map((t) => `${t[1]}:${t[2]}`).sort();

describe("following a name to a function", () => {
  it("stops at a function, which resolves to itself", () => {
    expect(resolutionsOf([["func", "f"]], "f")).toEqual(["f"]);
  });

  it("follows a name declared as another name", () => {
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["binds", "alias", "f"],
          ["binds", "again", "alias"],
        ],
        "again",
      ),
    ).toEqual(["f"]);
  });

  it("follows an import to what the module exports", () => {
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["exportsAs", "mod", "thing", "f"],
          ["imports", "here", "mod", "thing"],
        ],
        "here",
      ),
    ).toEqual(["f"]);
  });

  it("follows a chain of barrels", () => {
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["exportsAs", "deep", "thing", "f"],
          ["reExports", "middle", "thing", "deep", "thing"],
          ["reExports", "top", "thing", "middle", "thing"],
          ["imports", "here", "top", "thing"],
        ],
        "here",
      ),
    ).toEqual(["f"]);
  });

  it("follows a barrel that forwards everything, under a new name", () => {
    // The re-export renames on the way through, which is what makes a
    // star export more than a shortcut.
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["exportsAs", "deep", "inner", "f"],
          ["reExportsAll", "top", "deep"],
          ["imports", "here", "top", "inner"],
        ],
        "here",
      ),
    ).toEqual(["f"]);
  });
});

describe("a barrel that forwards everything and exports a name of its own", () => {
  const barrel: Array<[string, ...string[]]> = [
    ["func", "own"],
    ["func", "forwarded"],
    ["func", "other"],
    ["exportsAs", "top", "run", "own"],
    ["exportsAs", "deep", "run", "forwarded"],
    ["exportsAs", "deep", "stop", "other"],
    ["exportsOver", "top", "run", "deep"],
    ["reExportsAll", "top", "deep"],
    ["imports", "run", "top", "run"],
    ["imports", "stop", "top", "stop"],
  ];

  it("takes its own over the forwarded one, and forwards the rest", () => {
    expect(resolutionsOf(barrel, "run")).toEqual(["own"]);
    expect(resolutionsOf(barrel, "stop")).toEqual(["other"]);
  });
});

describe("a factory that hands back what it was given", () => {
  // handler = make(body): make returns a function whose body calls its
  // parameter, so calling make gives back body.
  const wrapper: Array<[string, ...string[]]> = [
    ["func", "body"],
    ["func", "make"],
    ["func", "returned"],
    ["paramOf", "make", "0", "p"],
    ["returnsValue", "make", "returned"],
    ["containsFn", "make", "returned"],
    ["bodyCalls", "returned", "pRef"],
    ["binds", "pRef", "p"],
    ["call", "handler", "makeRef"],
    ["binds", "makeRef", "make"],
    ["callArg", "handler", "0", "body"],
  ];

  it("resolves the call to the argument the factory wraps", () => {
    expect(resolutionsOf(wrapper, "handler")).toEqual(["body"]);
  });

  it("reaches the argument through a closure two levels down", () => {
    // The returned function declares a closure that declares another,
    // and the innermost one makes the call. No rule mentions depth.
    const nested: Array<[string, ...string[]]> = [
      ...wrapper.filter(([r, f]) => !(r === "bodyCalls" && f === "returned")),
      ["containsFn", "returned", "inner"],
      ["containsFn", "inner", "innermost"],
      ["bodyCalls", "innermost", "pRef"],
    ];
    expect(resolutionsOf(nested, "handler")).toEqual(["body"]);
  });

  it("carries through a factory that hands off to another factory", () => {
    // outer(body) returns inner(cfg, body), and inner is the wrapper.
    // Neither rule says anything about two factories.
    const delegating: Array<[string, ...string[]]> = [
      ...wrapper.filter(([r]) => r !== "call" && r !== "callArg"),
      ["func", "outer"],
      ["paramOf", "outer", "1", "outerBody"],
      ["returnsValue", "outer", "innerCall"],
      ["call", "innerCall", "makeRef"],
      ["callArg", "innerCall", "0", "outerBodyRef"],
      ["binds", "outerBodyRef", "outerBody"],
      ["call", "handler", "outerRef"],
      ["binds", "outerRef", "outer"],
      ["callArg", "handler", "1", "body"],
    ];
    expect(resolutionsOf(delegating, "handler")).toEqual(["body"]);
  });

  it("says nothing when the factory ignores its argument", () => {
    const ignores = wrapper.filter(([r]) => r !== "bodyCalls");
    expect(resolutionsOf(ignores, "handler")).toEqual([]);
  });

  // useOrders = (c) => make(body); site = useOrders("orders").
  const returnsWrapperCall: Array<[string, ...string[]]> = [
    ...wrapper,
    ["func", "useOrders"],
    ["returnsValue", "useOrders", "wrapCall"],
    ["call", "wrapCall", "makeRef"],
    ["callArg", "wrapCall", "0", "body"],
    ["binds", "useOrdersRef", "useOrders"],
    ["call", "site", "useOrdersRef"],
  ];

  it("gives back both the wrapper's closure and its argument from a factory returning the wrapper's call", () => {
    expect(resultsOf(returnsWrapperCall, "site")).toEqual(["body", "returned"]);
  });

  it("gives back only the argument when asked for the unwrapped reading", () => {
    expect(
      derive(returnsWrapperCall, "givesBackUnwrapped", "site").map((t) =>
        String(t[1]),
      ),
    ).toEqual(["body"]);
  });

  it("gives back no unwrapped reading when the factory returns a plain function", () => {
    // usePlain = () => closure; site = usePlain().
    const plain: Array<[string, ...string[]]> = [
      ["func", "usePlain"],
      ["func", "closure"],
      ["returnsValue", "usePlain", "closure"],
      ["binds", "usePlainRef", "usePlain"],
      ["call", "site", "usePlainRef"],
    ];
    expect(resultsOf(plain, "site")).toEqual(["closure"]);
    expect(derive(plain, "givesBackUnwrapped", "site")).toEqual([]);
  });

  // Python and Ruby key a read of a parameter as the parameter itself.
  const readAsParam: Array<[string, ...string[]]> = wrapper.filter(
    ([r, x]) => r !== "bodyCalls" && !(r === "binds" && x === "pRef"),
  );

  it("resolves the call when the closure calls the parameter by its own key", () => {
    expect(
      resolutionsOf(
        [...readAsParam, ["bodyCalls", "returned", "p"]],
        "handler",
      ),
    ).toEqual(["body"]);
  });

  it("resolves the call when the factory returns the parameter itself", () => {
    const returnsParam = readAsParam.filter(
      ([r, f]) => !(r === "returnsValue" && f === "make"),
    );
    expect(
      resolutionsOf(
        [...returnsParam, ["returnsValue", "make", "p"]],
        "handler",
      ),
    ).toEqual(["body"]);
  });
});

describe("an argument reaching a parameter", () => {
  it("follows a positional argument into the parameter it lands in", () => {
    // function take(h) { ... }; take(handler)
    expect(
      resolutionsOf(
        [
          ["func", "handler"],
          ["func", "take"],
          ["binds", "takeRef", "take"],
          ["binds", "handlerRef", "handler"],
          ["paramOf", "take", "0", "take#h"],
          ["call", "site", "takeRef"],
          ["callArg", "site", "0", "handlerRef"],
        ],
        "take#h",
      ),
    ).toEqual(["handler"]);
  });

  it("follows an argument of a call whose callee has the function's own key", () => {
    // const take = (h) => { ... }; take(handler)
    expect(
      resolutionsOf(
        [
          ["func", "handler"],
          ["func", "take"],
          ["paramOf", "take", "0", "take#h"],
          ["call", "site", "take"],
          ["callArg", "site", "0", "handler"],
        ],
        "take#h",
      ),
    ).toEqual(["handler"]);
  });

  it("follows a keyword argument by the name the caller wrote", () => {
    expect(
      resolutionsOf(
        [
          ["func", "handler"],
          ["func", "take"],
          ["binds", "takeRef", "take"],
          ["binds", "handlerRef", "handler"],
          ["paramNamed", "take", "h", "take#h"],
          ["call", "site", "takeRef"],
          ["callKeywordArg", "site", "h", "handlerRef"],
        ],
        "take#h",
      ),
    ).toEqual(["handler"]);
  });

  it("passes a parameter on through a second call", () => {
    expect(
      resolutionsOf(
        [
          ["func", "handler"],
          ["func", "outer"],
          ["func", "inner"],
          ["binds", "outerRef", "outer"],
          ["binds", "innerRef", "inner"],
          ["binds", "handlerRef", "handler"],
          ["paramNamed", "outer", "h", "outer#h"],
          ["paramNamed", "inner", "h", "inner#h"],
          ["call", "top", "outerRef"],
          ["callKeywordArg", "top", "h", "handlerRef"],
          ["call", "mid", "innerRef"],
          ["callKeywordArg", "mid", "h", "outer#h"],
        ],
        "inner#h",
      ),
    ).toEqual(["handler"]);
  });

  it("gives a parameter every value its callers pass, so the caller can see there is more than one", () => {
    expect(
      resolutionsOf(
        [
          ["func", "first"],
          ["func", "second"],
          ["func", "take"],
          ["binds", "takeRef", "take"],
          ["binds", "firstRef", "first"],
          ["binds", "secondRef", "second"],
          ["paramOf", "take", "0", "take#h"],
          ["call", "siteA", "takeRef"],
          ["callArg", "siteA", "0", "firstRef"],
          ["call", "siteB", "takeRef"],
          ["callArg", "siteB", "0", "secondRef"],
        ],
        "take#h",
      ),
    ).toEqual(["first", "second"]);
  });

  it("says nothing about a parameter of a function nobody calls by name", () => {
    expect(
      resolutionsOf(
        [
          ["func", "handler"],
          ["func", "take"],
          ["paramOf", "take", "0", "take#h"],
          ["call", "site", "someUnknownThing"],
          ["callArg", "site", "0", "handler"],
        ],
        "take#h",
      ),
    ).toEqual([]);
  });

  it("follows an argument into a function the caller imported", () => {
    // import { take } from "mod"; take(handler)
    expect(
      resolutionsOf(
        [
          ["func", "handler"],
          ["func", "take"],
          ["exportsAs", "mod", "take", "take"],
          ["imports", "takeImport", "mod", "take"],
          ["binds", "takeRef", "takeImport"],
          ["binds", "handlerRef", "handler"],
          ["paramOf", "take", "0", "take#h"],
          ["call", "site", "takeRef"],
          ["callArg", "site", "0", "handlerRef"],
        ],
        "take#h",
      ),
    ).toEqual(["handler"]);
  });

  // const client = { get: (o) => ... }; the object literal is `clientObj`,
  // its declaration `client`, and `get` is the function `client.get`.
  const clientObject: Array<[string, ...string[]]> = [
    ["func", "handler"],
    ["binds", "handlerRef", "handler"],
    ["objectValue", "clientObj"],
    ["binds", "client", "clientObj"],
    ["func", "client.get"],
    ["holdsProperty", "clientObj", "get", "client.get"],
    ["paramOf", "client.get", "0", "get#o"],
  ];

  it("follows an argument into a function written on an object literal, called off a name for it", () => {
    // client.get(handler)
    expect(
      resolutionsOf(
        [
          ...clientObject,
          ["binds", "clientRef", "client"],
          ["readsProperty", "getRead", "clientRef", "get"],
          ["call", "site", "getRead"],
          ["callArg", "site", "0", "handlerRef"],
        ],
        "get#o",
      ),
    ).toEqual(["handler"]);
  });

  it("follows an argument into a function on an object literal the caller imported", () => {
    // import { client } from "mod"; client.get(handler)
    expect(
      resolutionsOf(
        [
          ...clientObject,
          ["exportsAs", "mod", "client", "client"],
          ["imports", "clientImport", "mod", "client"],
          ["binds", "clientRef", "clientImport"],
          ["readsProperty", "getRead", "clientRef", "get"],
          ["call", "site", "getRead"],
          ["callArg", "site", "0", "handlerRef"],
        ],
        "get#o",
      ),
    ).toEqual(["handler"]);
  });

  it("follows an argument into a function on an object literal the caller reached through a fallback", () => {
    // (options.client ?? client).get(handler)
    expect(
      resolutionsOf(
        [
          ...clientObject,
          ["binds", "clientRef", "client"],
          ["fallbackBranch", "either", "optionsClient"],
          ["fallbackBranch", "either", "clientRef"],
          ["readsProperty", "getRead", "either", "get"],
          ["call", "site", "getRead"],
          ["callArg", "site", "0", "handlerRef"],
        ],
        "get#o",
      ),
    ).toEqual(["handler"]);
  });

  it("does not look for a caller of a function on an object literal through a value walk", () => {
    // make().get(handler), where make returns the object. Finding that
    // caller meant walking from every `.get` read in the project, which
    // was most of a whole run, so the caller is not found.
    const facts: Array<[string, ...string[]]> = [
      ...clientObject,
      ["func", "make"],
      ["returnsValue", "make", "clientObj"],
      ["binds", "makeRef", "make"],
      ["call", "made", "makeRef"],
      ["readsProperty", "getRead", "made", "get"],
      ["call", "site", "getRead"],
      ["callArg", "site", "0", "handlerRef"],
    ];
    expect(resolutionsOf(facts, "get#o")).toEqual([]);

    const db = new Database();
    for (const [name, ...tuple] of facts) {
      db.add(name, tuple);
    }
    stateCallsOutsideTests(db);
    askResolution(db, ["get#o"], "wanted", resolutionProgram());
    const walkedFrom = db
      .relationNames()
      .filter((name) =>
        /^wanted:(reaches|objectOf|comesTo|allocates)/.test(name),
      )
      .flatMap((name) => db.facts(name).map((row) => String(row[0])));
    expect(walkedFrom).toContain("get#o");
    expect(walkedFrom).not.toContain("getRead");
    expect(walkedFrom).not.toContain("made");
  });
});

describe("a parameter that is an environment variable's name", () => {
  /**
   * Every parameter-and-site pair the rules derive, from one question
   * over the environment objects, the way an adapter asks it.
   */
  function namersFromObjects(
    facts: Array<[string, ...string[]]>,
  ): Array<[string, string]> {
    const db = new Database();
    for (const [name, ...tuple] of facts) {
      db.add(name, tuple);
    }
    stateCallsOutsideTests(db);
    const objects = facts
      .filter(([name]) => name === "environmentObject")
      .map((row) => row[1] as string);
    askResolution(db, objects, "wantedEnvObject", resolutionProgram());
    return db
      .facts("wantedParamNamesEnv")
      .map((row): [string, string] => [String(row[0]), String(row[1])])
      .sort();
  }

  /** The parameters whose value ends up naming one site. */
  function namersOf(
    facts: Array<[string, ...string[]]>,
    site: string,
  ): string[] {
    return namersFromObjects(facts)
      .filter(([, named]) => named === site)
      .map(([parameter]) => parameter)
      .sort();
  }

  /** The sites this parameter's value ends up naming. */
  function sitesNamedBy(
    facts: Array<[string, ...string[]]>,
    parameter: string,
  ): string[] {
    return namersFromObjects(facts)
      .filter(([named]) => named === parameter)
      .map(([, site]) => site)
      .sort();
  }

  // def env(key): return os.environ[key], with the read keyed as the parameter
  const helper: Array<[string, ...string[]]> = [
    ["func", "env"],
    ["paramOf", "env", "0", "env#key"],
    ["environmentObject", "environ"],
    ["readsKeyed", "envGet", "environ", "env#key"],
  ];

  it("lands on the site whose name is the parameter itself", () => {
    expect(sitesNamedBy(helper, "env#key")).toEqual(["envGet"]);
  });

  it("gives every parameter that names the site from one question about it", () => {
    // def setting(name): return env(name); def env(key): return os.environ.get(key)
    expect(
      namersOf(
        [
          ...helper,
          ["func", "setting"],
          ["paramOf", "setting", "0", "setting#name"],
          ["binds", "envRef", "env"],
          ["call", "inner", "envRef"],
          ["callArg", "inner", "0", "setting#name"],
        ],
        "envGet",
      ),
    ).toEqual(["env#key", "setting#name"]);
  });

  it("answers nothing when asked from the parameter instead of the object", () => {
    const db = new Database();
    for (const [name, ...tuple] of helper) {
      db.add(name, tuple);
    }
    stateCallsOutsideTests(db);
    askResolution(db, ["env#key"], "wanted", resolutionProgram());
    expect(db.facts("wantedParamNamesEnv")).toEqual([]);
  });

  it("lands on the site through a name declared as the parameter", () => {
    // function env(key) { const name = key; return process.env[name]; }
    expect(
      sitesNamedBy(
        [
          ["func", "env"],
          ["paramOf", "env", "0", "env#key"],
          ["binds", "keyRef", "env#key"],
          ["binds", "name", "keyRef"],
          ["binds", "nameRef", "name"],
          ["environmentObject", "environ"],
          ["readsKeyed", "envIndex", "environ", "nameRef"],
        ],
        "env#key",
      ),
    ).toEqual(["envIndex"]);
  });

  it("follows a parameter handed on to the helper's parameter", () => {
    // def setting(name): return env(name)
    expect(
      sitesNamedBy(
        [
          ...helper,
          ["func", "setting"],
          ["paramOf", "setting", "0", "setting#name"],
          ["binds", "envRef", "env"],
          ["call", "inner", "envRef"],
          ["callArg", "inner", "0", "setting#name"],
        ],
        "setting#name",
      ),
    ).toEqual(["envGet"]);
  });

  it("follows a keyword argument by the name the caller wrote", () => {
    // def setting(name): return env(key=name)
    expect(
      sitesNamedBy(
        [
          ...helper,
          ["paramNamed", "env", "key", "env#key"],
          ["func", "setting"],
          ["paramOf", "setting", "0", "setting#name"],
          ["binds", "envRef", "env"],
          ["call", "inner", "envRef"],
          ["callKeywordArg", "inner", "key", "setting#name"],
        ],
        "setting#name",
      ),
    ).toEqual(["envGet"]);
  });

  it("says nothing for a parameter the helper never reads the environment through", () => {
    expect(
      sitesNamedBy(
        [
          ...helper,
          ["paramOf", "env", "1", "env#default"],
          ["func", "log"],
          ["paramOf", "log", "0", "log#message"],
        ],
        "log#message",
      ),
    ).toEqual([]);
    expect(sitesNamedBy(helper, "env#default")).toEqual([]);
  });

  // function makeReader(env) { return (name) => env[name]; }
  // const requireEnv = makeReader(process.env);
  const returned: Array<[string, ...string[]]> = [
    ["func", "makeReader"],
    ["func", "reader"],
    ["paramOf", "reader", "0", "reader#name"],
    ["returnsValue", "makeReader", "reader"],
    ["environmentObject", "processEnv"],
    ["readsKeyed", "readerIndex", "processEnv", "reader#name"],
    ["binds", "makeReaderRef", "makeReader"],
    ["call", "built", "makeReaderRef"],
    ["binds", "requireEnv", "built"],
  ];

  it("lands on the site inside a function a factory returned", () => {
    expect(sitesNamedBy(returned, "reader#name")).toEqual(["readerIndex"]);
  });

  it("follows a parameter handed to a function a factory returned", () => {
    // function setting(key) { return requireEnv(key); }
    expect(
      sitesNamedBy(
        [
          ...returned,
          ["func", "setting"],
          ["paramOf", "setting", "0", "setting#key"],
          ["binds", "requireEnvRef", "requireEnv"],
          ["call", "inner", "requireEnvRef"],
          ["callArg", "inner", "0", "setting#key"],
        ],
        "setting#key",
      ),
    ).toEqual(["readerIndex"]);
  });

  it("says nothing when the function a factory returned never reads the environment", () => {
    // function makeLogger(out) { return (message) => out(message); }
    expect(
      sitesNamedBy(
        [
          ...helper,
          ["func", "makeLogger"],
          ["func", "logger"],
          ["paramOf", "logger", "0", "logger#message"],
          ["returnsValue", "makeLogger", "logger"],
          ["binds", "makeLoggerRef", "makeLogger"],
          ["call", "builtLogger", "makeLoggerRef"],
          ["binds", "log", "builtLogger"],
          ["binds", "logRef", "log"],
          ["call", "logged", "logRef"],
          ["callArg", "logged", "0", "greeting"],
        ],
        "logger#message",
      ),
    ).toEqual([]);
  });

  it("ends at a pair of helpers that hand the name to each other", () => {
    expect(
      sitesNamedBy(
        [
          ...helper,
          ["func", "again"],
          ["paramOf", "again", "0", "again#k"],
          ["binds", "envRef", "env"],
          ["binds", "againRef", "again"],
          ["call", "toEnv", "envRef"],
          ["callArg", "toEnv", "0", "again#k"],
          ["call", "toAgain", "againRef"],
          ["callArg", "toAgain", "0", "env#key"],
        ],
        "again#k",
      ),
    ).toEqual(["envGet"]);
  });

  // function makeReader(env) { return (name) => env[name]; }
  // const requireEnv = makeReader(process.env);
  const handedEnv: Array<[string, ...string[]]> = [
    ["environmentObject", "processEnv"],
    ["func", "makeReader"],
    ["paramOf", "makeReader", "0", "makeReader#env"],
    ["func", "reader"],
    ["paramOf", "reader", "0", "reader#name"],
    ["returnsValue", "makeReader", "reader"],
    ["binds", "envRef", "makeReader#env"],
    ["readsKeyed", "readerIndex", "envRef", "reader#name"],
    ["binds", "makeReaderRef", "makeReader"],
    ["call", "built", "makeReaderRef"],
    ["callArg", "built", "0", "processEnv"],
    ["binds", "requireEnv", "built"],
  ];

  it("reads off a parameter the factory was handed the environment in", () => {
    expect(sitesNamedBy(handedEnv, "reader#name")).toEqual(["readerIndex"]);
  });

  it("gives one pair back for the whole project from that one question", () => {
    expect(namersFromObjects(handedEnv)).toEqual([
      ["reader#name", "readerIndex"],
    ]);
  });

  it("reads off a name declared as the environment object", () => {
    // const env = process.env; function get(key) { return env[key]; }
    expect(
      sitesNamedBy(
        [
          ["environmentObject", "processEnv"],
          ["binds", "envDecl", "processEnv"],
          ["binds", "envRef", "envDecl"],
          ["func", "get"],
          ["paramOf", "get", "0", "get#key"],
          ["readsKeyed", "envIndex", "envRef", "get#key"],
        ],
        "get#key",
      ),
    ).toEqual(["envIndex"]);
  });

  it("follows the environment object through two calls", () => {
    // outer(process.env) hands it to makeReader(e), which closes over it
    expect(
      sitesNamedBy(
        [
          ...handedEnv.filter(([name]) => name !== "callArg"),
          ["func", "outer"],
          ["paramOf", "outer", "0", "outer#e"],
          ["binds", "outerRef", "outer"],
          ["call", "toOuter", "outerRef"],
          ["callArg", "toOuter", "0", "processEnv"],
          ["binds", "eRef", "outer#e"],
          ["callArg", "built", "0", "eRef"],
        ],
        "reader#name",
      ),
    ).toEqual(["readerIndex"]);
  });

  it("says nothing when the factory is handed a plain object instead", () => {
    expect(
      sitesNamedBy(
        [
          ...handedEnv.filter(([name]) => name !== "callArg"),
          ["objectValue", "settings"],
          ["callArg", "built", "0", "settings"],
        ],
        "reader#name",
      ),
    ).toEqual([]);
  });
});

describe("a class the caller makes one of", () => {
  it("follows a method read off an instance to the method the class declares", () => {
    // class Loader { load() {} }; new Loader().load
    expect(
      resolutionsOf(
        [
          ["func", "load"],
          ["objectValue", "Loader"],
          ["holdsProperty", "Loader", "load", "load"],
          ["binds", "LoaderRef", "Loader"],
          ["call", "made", "LoaderRef"],
          ["binds", "loader", "made"],
          ["readsProperty", "x", "loader", "load"],
        ],
        "x",
      ),
    ).toEqual(["load"]);
  });

  it("puts a construction's argument in the constructor's parameter", () => {
    // class Service { constructor(dao) {} }; new Service(dao)
    expect(
      resolutionsOf(
        [
          ["func", "dao"],
          ["objectValue", "Service"],
          ["paramOf", "Service", "0", "Service#dao"],
          ["binds", "ServiceRef", "Service"],
          ["binds", "daoRef", "dao"],
          ["call", "made", "ServiceRef"],
          ["callArg", "made", "0", "daoRef"],
        ],
        "Service#dao",
      ),
    ).toEqual(["dao"]);
  });

  it("follows a call through a field the constructor was handed", () => {
    // new Service(new Dao()), and the service calls this.dao.find()
    expect(
      resolutionsOf(
        [
          ["func", "find"],
          ["objectValue", "Dao"],
          ["holdsProperty", "Dao", "find", "find"],
          ["objectValue", "Service"],
          ["paramOf", "Service", "0", "Service#dao"],
          ["binds", "DaoRef", "Dao"],
          ["binds", "ServiceRef", "Service"],
          ["call", "madeDao", "DaoRef"],
          ["call", "madeService", "ServiceRef"],
          ["callArg", "madeService", "0", "madeDao"],
          ["binds", "thisDao", "Service#dao"],
          ["readsProperty", "callee", "thisDao", "find"],
        ],
        "callee",
      ),
    ).toEqual(["find"]);
  });

  it("gives both methods when two construction sites pass different classes", () => {
    expect(
      resolutionsOf(
        [
          ["func", "find"],
          ["func", "findAgain"],
          ["objectValue", "Dao"],
          ["objectValue", "OtherDao"],
          ["holdsProperty", "Dao", "find", "find"],
          ["holdsProperty", "OtherDao", "find", "findAgain"],
          ["objectValue", "Service"],
          ["paramOf", "Service", "0", "Service#dao"],
          ["binds", "DaoRef", "Dao"],
          ["binds", "OtherDaoRef", "OtherDao"],
          ["binds", "ServiceRef", "Service"],
          ["call", "madeDao", "DaoRef"],
          ["call", "madeOther", "OtherDaoRef"],
          ["call", "siteA", "ServiceRef"],
          ["callArg", "siteA", "0", "madeDao"],
          ["call", "siteB", "ServiceRef"],
          ["callArg", "siteB", "0", "madeOther"],
          ["binds", "thisDao", "Service#dao"],
          ["readsProperty", "callee", "thisDao", "find"],
        ],
        "callee",
      ),
    ).toEqual(["find", "findAgain"]);
  });

  it("leaves a factory call alone, since a function is not a class", () => {
    expect(
      resolutionsOf(
        [
          ["func", "make"],
          ["func", "inner"],
          ["binds", "makeRef", "make"],
          ["returnsValue", "make", "inner"],
          ["call", "made", "makeRef"],
        ],
        "made",
      ),
    ).toEqual([]);
  });

  it("is written as the construction and not the class it made one of", () => {
    // const app = new App()
    expect(
      writtenAsOf(
        [
          ["objectValue", "App"],
          ["binds", "AppRef", "App"],
          ["call", "made", "AppRef"],
          ["writtenValue", "made"],
          ["binds", "app", "made"],
        ],
        "app",
      ),
    ).toEqual(["made"]);
  });

  it("resolves a method read off a construction through the instance step", () => {
    // new App().run()
    expect(
      resolutionsOf(
        [
          ["func", "run"],
          ["objectValue", "App"],
          ["holdsProperty", "App", "run", "run"],
          ["binds", "AppRef", "App"],
          ["call", "made", "AppRef"],
          ["readsProperty", "callee", "made", "run"],
        ],
        "callee",
      ),
    ).toEqual(["run"]);
  });

  it("steps a declared finder to the class under the instance kind", () => {
    // User.find(1), where a pack says find on an ActiveRecord::Base gives back one User
    const finder: Array<[string, ...string[]]> = [
      ["func", "touch"],
      ["objectValue", "User"],
      ["holdsProperty", "User", "touch", "touch"],
      ["extendsNamed", "User", "ActiveRecord::Base"],
      ["givesBackOne", "ActiveRecord::Base", "find"],
      ["binds", "UserRef", "User"],
      ["readsProperty", "findRead", "UserRef", "find"],
      ["call", "found", "findRead"],
    ];
    expect(kindsReached(finder, "found", "User")).toEqual(["instance"]);
    expect(
      resolutionsOf(
        [...finder, ["readsProperty", "callee", "found", "touch"]],
        "callee",
      ),
    ).toEqual(["touch"]);
  });

  it("steps a conditional to the class one of its arms is one of", () => {
    // User.find(1) if id, and the same handed back by a function that is called
    const finder: Array<[string, ...string[]]> = [
      ["objectValue", "User"],
      ["extendsNamed", "User", "ActiveRecord::Base"],
      ["givesBackOne", "ActiveRecord::Base", "find"],
      ["binds", "UserRef", "User"],
      ["readsProperty", "findRead", "UserRef", "find"],
      ["call", "found", "findRead"],
      ["writtenValue", "found if id"],
      ["conditionalBranch", "found if id", "found"],
      ["binds", "user", "found if id"],
      ["func", "pending"],
      ["returnsValue", "pending", "found if id"],
      ["binds", "pendingRef", "pending"],
      ["call", "pending()", "pendingRef"],
    ];
    expect(kindsReached(finder, "user", "User")).toEqual(["instance"]);
    expect(kindsReached(finder, "pending()", "User")).toEqual(["result"]);
  });

  it("steps a conditional to no function and no object an arm is", () => {
    // const run = ok ? start : { go }
    const chosen: Array<[string, ...string[]]> = [
      ["func", "start"],
      ["objectValue", "written"],
      ["writtenValue", "ok ? start : written"],
      ["conditionalBranch", "ok ? start : written", "start"],
      ["conditionalBranch", "ok ? start : written", "written"],
      ["binds", "run", "ok ? start : written"],
    ];
    expect(kindsReached(chosen, "run", "start")).toEqual([]);
    expect(kindsReached(chosen, "run", "written")).toEqual([]);
  });

  it("steps a class-declared finder to the receiver's class, including chained and inherited scopes", () => {
    // module Filterable declares scope :ready; class Asset includes Filterable and declares scope :active;
    // Asset.ready.active.find(id) settles to Asset, while Other.ready does not.
    const scopes: Array<[string, ...string[]]> = [
      ["objectValue", "Filterable"],
      ["classGivesBackOne", "Filterable", ".ready"],
      ["classGivesBackOne", "Filterable", "ready"],
      ["objectValue", "Asset"],
      ["binds", "FilterableRef", "Filterable"],
      ["extends", "Asset", "FilterableRef"],
      ["classGivesBackOne", "Asset", ".active"],
      ["classGivesBackOne", "Asset", "active"],
      ["objectValue", "Other"],
      ["binds", "AssetRef", "Asset"],
      ["readsProperty", "readyRead", "AssetRef", ".ready"],
      ["call", "readyCall", "readyRead"],
      ["readsProperty", "activeRead", "readyCall", "active"],
      ["call", "activeCall", "activeRead"],
      ["binds", "OtherRef", "Other"],
      ["readsProperty", "otherReadyRead", "OtherRef", ".ready"],
      ["call", "otherReadyCall", "otherReadyRead"],
    ];
    expect(kindsReached(scopes, "readyCall", "Asset")).toEqual(["instance"]);
    expect(kindsReached(scopes, "activeCall", "Asset")).toEqual(["instance"]);
    expect(kindsReached(scopes, "otherReadyCall", "Other")).toEqual([]);
  });
});

describe("a construction as an object of its own", () => {
  // class Api { constructor(base) { this.client = axios.create({ baseURL: base }) }
  // items() { return this.client.get("/items") } }, and const v1 = new Api(...)
  const api: Array<[string, ...string[]]> = [
    ["objectValue", "Api"],
    ["func", "ctor"],
    ["initializes", "Api", "ctor"],
    ["writtenValue", "created"],
    ["storesProperty", "ctor", "client", "created", "receiver"],
    ["func", "items"],
    ["holdsProperty", "Api", "items", "items"],
    ["binds", "ApiRef", "Api"],
    ["call", "v1Site", "ApiRef"],
    ["writtenValue", "v1Site"],
    ["binds", "v1", "v1Site"],
  ];

  it("contains what the constructor stored, and the class's methods", () => {
    expect(containedIn(api, "v1Site")).toEqual([
      "client:created",
      "items:items",
    ]);
  });

  it("is an object of its own, and so is a name for it", () => {
    expect(everyObjectOf(api, "v1Site")).toEqual(["Api", "v1Site"]);
    expect(everyObjectOf(api, "v1")).toEqual(["Api", "v1Site"]);
  });

  it("reads the stored value back off a name for the construction", () => {
    expect(
      writtenAsOf([...api, ["readsProperty", "read", "v1", "client"]], "read"),
    ).toEqual(["created"]);
  });

  it("reads it back off a receiver that is one of the class", () => {
    expect(
      writtenAsOf(
        [
          ...api,
          ["instanceOf", "ctor#self", "Api"],
          ["readsProperty", "selfClient", "ctor#self", "client"],
        ],
        "selfClient",
      ),
    ).toEqual(["created"]);
  });

  it("contains what a method other than the constructor stored", () => {
    expect(
      containedIn(
        [
          ...api,
          ["func", "prime"],
          ["holdsProperty", "Api", "prime", "prime"],
          ["writtenValue", "cached"],
          ["storesProperty", "prime", "cache", "cached", "receiver"],
        ],
        "v1Site",
      ),
    ).toContain("cache:cached");
  });

  it("contains what a base class's constructor stored", () => {
    expect(
      containedIn(
        [
          ["objectValue", "Base"],
          ["func", "baseCtor"],
          ["initializes", "Base", "baseCtor"],
          ["writtenValue", "created"],
          ["storesProperty", "baseCtor", "client", "created", "receiver"],
          ["objectValue", "Sub"],
          ["binds", "BaseRef", "Base"],
          ["extends", "Sub", "BaseRef"],
          ["binds", "SubRef", "Sub"],
          ["call", "subSite", "SubRef"],
        ],
        "subSite",
      ),
    ).toEqual(["client:created"]);
  });

  it("makes a site of a finder call as well as of a construction", () => {
    // User.find(1), where a pack says find on an ActiveRecord::Base gives
    // back one User.
    expect(
      containedIn(
        [
          ["objectValue", "User"],
          ["func", "userCtor"],
          ["initializes", "User", "userCtor"],
          ["writtenValue", "tableName"],
          ["storesProperty", "userCtor", "table", "tableName", "receiver"],
          ["extendsNamed", "User", "ActiveRecord::Base"],
          ["givesBackOne", "ActiveRecord::Base", "find"],
          ["binds", "UserRef", "User"],
          ["readsProperty", "findRead", "UserRef", "find"],
          ["call", "found", "findRead"],
        ],
        "found",
      ),
    ).toEqual(["table:tableName"]);
  });

  describe("a store through a name", () => {
    // client = Client(); client.timeout = 5; then client.timeout
    const written: Array<[string, ...string[]]> = [
      ["objectValue", "Client"],
      ["binds", "ClientRef", "Client"],
      ["call", "clientSite", "ClientRef"],
      ["binds", "client", "clientSite"],
      ["writtenValue", "five"],
      ["storesProperty", "client", "timeout", "five", "name"],
      ["readsProperty", "read", "client", "timeout"],
    ];

    it("lands on the construction the name refers to", () => {
      expect(containedIn(written, "clientSite")).toEqual(["timeout:five"]);
      expect(writtenAsOf(written, "read")).toEqual(["five"]);
    });

    it("checks each store forward from its name instead of walking back from the object", () => {
      // Asking objectOf about every name that writes the property, or
      // walking back from the object to every name for it, ran a large
      // Ruby project out of memory.
      const seeds = resolutionProgram().rules.filter(
        (r) =>
          r.head.relation.startsWith("wanted:") &&
          r.body.some((l) => l.relation.startsWith("wanted:contains")) &&
          r.body.some((l) => l.relation === "storesProperty"),
      );
      expect(new Set(seeds.map((r) => r.head.relation))).toEqual(
        new Set(["wanted:refersToObject:bb", "wanted:refersToObject:bf"]),
      );
    });

    it("gives the same answer when only the read is asked about", () => {
      const db = new Database();
      for (const [name, ...tuple] of written) {
        db.add(name, tuple);
      }
      stateCallsOutsideTests(db);
      askResolution(db, ["read"], "wanted", resolutionProgram());
      expect(db.facts("wantedIsWrittenAs")).toEqual([["read", "five"]]);
    });

    it("reaches a method's read of its receiver under the construction", () => {
      // class Client: def fetch(self): return self.timeout
      const method: Array<[string, ...string[]]> = [
        ...written,
        ["func", "fetch"],
        ["holdsProperty", "Client", "fetch", "fetch"],
        ["instanceOf", "fetch#self", "Client"],
        ["readsProperty", "selfRead", "fetch#self", "timeout"],
      ];
      expect(writtenAsUnder(method, "selfRead", "clientSite")).toEqual([
        "five",
      ]);
    });

    it("leaves the class alone, so another construction does not see it", () => {
      const other: Array<[string, ...string[]]> = [
        ...written,
        ["call", "otherSite", "ClientRef"],
        ["binds", "other", "otherSite"],
        ["readsProperty", "otherRead", "other", "timeout"],
      ];
      expect(containedIn(other, "Client")).toEqual([]);
      expect(writtenAsOf(other, "otherRead")).toEqual([]);
    });

    it("follows an alias and an import to the construction", () => {
      const aliased: Array<[string, ...string[]]> = [
        ...written.filter((row) => row[0] !== "storesProperty"),
        ["exportsAs", "a.py", "client", "client"],
        ["imports", "imported", "a.py", "client"],
        ["binds", "alias", "imported"],
        ["storesProperty", "alias", "timeout", "five", "name"],
      ];
      expect(writtenAsOf(aliased, "read")).toEqual(["five"]);
    });

    it("does not reach an object through a parameter's declared class", () => {
      // def configure(c: Client): c.timeout = 5
      const typed: Array<[string, ...string[]]> = [
        ...written.filter((row) => row[0] !== "storesProperty"),
        ["instanceOf", "c", "ClientRef"],
        ["storesProperty", "c", "timeout", "five", "name"],
      ];
      expect(containedIn(typed, "Client")).toEqual([]);
      expect(writtenAsOf(typed, "read")).toEqual([]);
    });

    it("is not a store by a method that a class keeps under the same key", () => {
      // class Holder: kept = client, where client is also what the write goes through
      const kept: Array<[string, ...string[]]> = [
        ...written,
        ["objectValue", "Holder"],
        ["holdsProperty", "Holder", "kept", "client"],
      ];
      expect(containedIn(kept, "Holder")).toEqual(["kept:client"]);
    });
  });
});

describe("a value the class body assigns", () => {
  // class ReportJob: table = "orders"; region: str = "eu"; def run(self): ...
  const job: Array<[string, ...string[]]> = [
    ["objectValue", "ReportJob"],
    ["writtenValue", "orders"],
    ["holdsProperty", "ReportJob", "table", "orders"],
    ["writtenValue", "eu"],
    ["declaresDefault", "ReportJob", "region", "eu"],
    ["func", "run"],
    ["holdsProperty", "ReportJob", "run", "run"],
    ["binds", "ReportJobRef", "ReportJob"],
    ["instanceOf", "run#self", "ReportJob"],
  ];
  const construction = (
    ...args: Array<[string, ...string[]]>
  ): Array<[string, ...string[]]> => [
    ...job,
    ["call", "site", "ReportJobRef"],
    ["writtenValue", "site"],
    ["binds", "made", "site"],
    ["readsProperty", "read", "made", "region"],
    ...args,
  ];

  it("is shared by every instance when it is a plain attribute", () => {
    expect(
      writtenAsOf(
        [...job, ["readsProperty", "read", "run#self", "table"]],
        "read",
      ),
    ).toEqual(["orders"]);
  });

  it("is not read off a receiver when it is a field default a constructor may replace", () => {
    expect(
      writtenAsOf(
        [...job, ["readsProperty", "read", "run#self", "region"]],
        "read",
      ),
    ).toEqual([]);
  });

  it("is a field default on a construction that passes nothing", () => {
    expect(
      writtenAsOf(construction(["callArgCount", "site", "0"]), "read"),
    ).toEqual(["eu"]);
  });

  it("is no field default on a construction that passes an argument", () => {
    // ReportJob(region="us").region
    expect(
      writtenAsOf(
        construction(
          ["callArgCount", "site", "1"],
          ["writtenValue", "us"],
          ["callKeywordArg", "site", "region", "us"],
        ),
        "read",
      ),
    ).toEqual([]);
  });

  it("is a field default a base class declares, on a construction of a subclass", () => {
    expect(
      writtenAsOf(
        [
          ...job,
          ["objectValue", "DailyJob"],
          ["extends", "DailyJob", "ReportJobRef"],
          ["binds", "DailyJobRef", "DailyJob"],
          ["call", "site", "DailyJobRef"],
          ["callArgCount", "site", "0"],
          ["readsProperty", "read", "site", "region"],
        ],
        "read",
      ),
    ).toEqual(["eu"]);
  });

  it("is no field default on what a finder gave back, which was built elsewhere", () => {
    // ReportJob.first(), where a pack says first gives back one ReportJob.
    expect(
      writtenAsOf(
        [
          ...job,
          ["extendsNamed", "ReportJob", "Model"],
          ["givesBackOne", "Model", "first"],
          ["readsProperty", "firstRead", "ReportJobRef", "first"],
          ["call", "found", "firstRead"],
          ["callArgCount", "found", "0"],
          ["readsProperty", "read", "found", "region"],
        ],
        "read",
      ),
    ).toEqual([]);
  });

  it("is a field default on a construction that passes nothing, handed back by a call", () => {
    // def make(): return ReportJob()
    // made = make(); made.region
    expect(
      writtenAsOf(
        [
          ...job,
          ["func", "make"],
          ["call", "site", "ReportJobRef"],
          ["callArgCount", "site", "0"],
          ["writtenValue", "site"],
          ["returnsValue", "make", "site"],
          ["binds", "makeRef", "make"],
          ["call", "made", "makeRef"],
          ["writtenValue", "made"],
          ["binds", "named", "made"],
          ["readsProperty", "read", "named", "region"],
        ],
        "read",
      ),
    ).toEqual(["eu"]);
  });

  it("is read off the receiver under a construction that passes nothing, and not under one that passes something", () => {
    const sites: Array<[string, ...string[]]> = [
      ...job,
      ["readsProperty", "read", "run#self", "region"],
      ["call", "plain", "ReportJobRef"],
      ["callArgCount", "plain", "0"],
      ["callOutsideMethod", "plain"],
      ["call", "given", "ReportJobRef"],
      ["callArgCount", "given", "1"],
      ["writtenValue", "us"],
      ["callKeywordArg", "given", "region", "us"],
      ["callOutsideMethod", "given"],
    ];
    expect(writtenAsUnder(sites, "read", "plain")).toEqual(["eu"]);
    expect(writtenAsUnder(sites, "read", "given")).toEqual([]);
  });
});

describe("an annotated attribute on a plain class", () => {
  // class ReportJob: region: str = "eu"; def run(self): ...
  const job: Array<[string, ...string[]]> = [
    ["objectValue", "ReportJob"],
    ["plainClass", "ReportJob"],
    ["writtenValue", "eu"],
    ["declaresDefault", "ReportJob", "region", "eu"],
    ["func", "run"],
    ["holdsProperty", "ReportJob", "run", "run"],
    ["binds", "ReportJobRef", "ReportJob"],
    ["instanceOf", "run#self", "ReportJob"],
  ];
  // class DailyJob(ReportJob): kind: str = "daily"; def load(self): ...
  const daily: Array<[string, ...string[]]> = [
    ["objectValue", "DailyJob"],
    ["extends", "DailyJob", "ReportJobRef"],
    ["writtenValue", "daily"],
    ["declaresDefault", "DailyJob", "kind", "daily"],
    ["func", "load"],
    ["holdsProperty", "DailyJob", "load", "load"],
    ["instanceOf", "load#self", "DailyJob"],
  ];

  it("is shared by every instance, a receiver included", () => {
    expect(
      writtenAsOf(
        [...job, ["readsProperty", "read", "run#self", "region"]],
        "read",
      ),
    ).toEqual(["eu"]);
  });

  it("is read off a construction that passes an argument", () => {
    // ReportJob("x").region, where the class writes its own constructor
    expect(
      writtenAsOf(
        [
          ...job,
          ["call", "site", "ReportJobRef"],
          ["callArgCount", "site", "1"],
          ["writtenValue", "site"],
          ["binds", "made", "site"],
          ["readsProperty", "read", "made", "region"],
        ],
        "read",
      ),
    ).toEqual(["eu"]);
  });

  it("is shared on a subclass written over one plain base, its own and the base's", () => {
    const facts: Array<[string, ...string[]]> = [
      ...job,
      ...daily,
      ["extendsOnly", "DailyJob", "ReportJobRef"],
      ["readsProperty", "ownRead", "load#self", "kind"],
      ["readsProperty", "baseRead", "load#self", "region"],
    ];
    expect(writtenAsOf(facts, "ownRead")).toEqual(["daily"]);
    expect(writtenAsOf(facts, "baseRead")).toEqual(["eu"]);
  });

  it("is not shared on a subclass whose statement the adapter could not show is plain", () => {
    // @dataclass class DailyJob(ReportJob), or one over a second base
    expect(
      writtenAsOf(
        [...job, ...daily, ["readsProperty", "read", "load#self", "kind"]],
        "read",
      ),
    ).toEqual([]);
  });

  it("is not shared on a plain subclass of a class the adapter could not show is plain", () => {
    // class ReportJob(Model), class DailyJob(ReportJob)
    const facts: Array<[string, ...string[]]> = [
      ...job.filter(([relation]) => relation !== "plainClass"),
      ...daily,
      ["extendsOnly", "DailyJob", "ReportJobRef"],
      ["readsProperty", "read", "load#self", "kind"],
    ];
    expect(writtenAsOf(facts, "read")).toEqual([]);
  });

  it("overrides the base's attribute when a subclass writes its own under the same name", () => {
    // class DailyJob(ReportJob): region: str = "us"
    const facts: Array<[string, ...string[]]> = [
      ...job,
      ...daily,
      ["extendsOnly", "DailyJob", "ReportJobRef"],
      ["writtenValue", "us"],
      ["declaresDefault", "DailyJob", "region", "us"],
      ["readsProperty", "x", "load#self", "region"],
    ];
    expect(derive(facts, "overrides", "us").map((t) => t[2])).toEqual(["eu"]);
    expect(
      derive(facts, "readsOverridden", "x").map((t) => `${t[1]}:${t[2]}`),
    ).toEqual(["DailyJob:eu"]);
  });
});

describe("a value read under the site its receiver was made at", () => {
  // class Api { constructor(base) { this.client = axios.create(base) }
  // items(path) {} refresh() { this.items("/c") } }, with two module-level
  // constructions, new Api(urlA) and new Api(urlB).
  const twoClients: Array<[string, ...string[]]> = [
    ["objectValue", "Api"],
    // The class is its own constructor, which is how TypeScript keys one.
    ["initializes", "Api", "Api"],
    ["paramOf", "Api", "0", "base"],
    ["writtenValue", "created"],
    ["call", "created", "axiosCreate"],
    ["bodyCalls", "Api", "axiosCreate"],
    ["makesCall", "Api", "created"],
    ["storesProperty", "Api", "client", "created", "receiver"],
    ["instanceOf", "Api#self", "Api"],
    ["func", "items"],
    ["paramOf", "items", "0", "path"],
    ["holdsProperty", "Api", "items", "items"],
    ["func", "refresh"],
    ["holdsProperty", "Api", "refresh", "refresh"],
    ["binds", "ApiRef", "Api"],
    ["call", "v1Site", "ApiRef"],
    ["writtenValue", "v1Site"],
    ["callOutsideMethod", "v1Site"],
    ["callArg", "v1Site", "0", "urlA"],
    ["writtenValue", "urlA"],
    ["binds", "v1", "v1Site"],
    ["call", "v2Site", "ApiRef"],
    ["writtenValue", "v2Site"],
    ["callOutsideMethod", "v2Site"],
    ["callArg", "v2Site", "0", "urlB"],
    ["writtenValue", "urlB"],
    ["binds", "v2", "v2Site"],
    ["readsProperty", "v1Client", "v1", "client"],
    ["readsProperty", "selfClient", "Api#self", "client"],
  ];

  it("gives one construction's base url under its site and both under none", () => {
    expect(writtenAsUnder(twoClients, "base", "none")).toEqual([
      "urlA",
      "urlB",
    ]);
    expect(writtenAsUnder(twoClients, "base", "v1Site")).toEqual(["urlA"]);
    expect(writtenAsUnder(twoClients, "base", "v2Site")).toEqual(["urlB"]);
  });

  it("reads a field off the receiver inside a method under one site", () => {
    expect(writtenAsUnder(twoClients, "selfClient", "v1Site")).toEqual([
      "created",
    ]);
    expect(writtenAsUnder(twoClients, "v1Client", "v1Site")).toEqual([
      "created",
    ]);
  });

  // v1.items("/a"), v2.items("/b"), and this.items("/c") inside refresh.
  const withCalls: Array<[string, ...string[]]> = [
    ...twoClients,
    ["readsProperty", "v1Items", "v1", "items"],
    ["call", "callA", "v1Items"],
    ["callArg", "callA", "0", "pathA"],
    ["writtenValue", "pathA"],
    ["callOutsideMethod", "callA"],
    ["readsProperty", "v2Items", "v2", "items"],
    ["call", "callB", "v2Items"],
    ["callArg", "callB", "0", "pathB"],
    ["writtenValue", "pathB"],
    ["callOutsideMethod", "callB"],
    ["readsProperty", "selfItems", "Api#self", "items"],
    ["call", "callC", "selfItems"],
    ["callArg", "callC", "0", "pathC"],
    ["writtenValue", "pathC"],
    ["bodyCalls", "refresh", "selfItems"],
    ["makesCall", "refresh", "callC"],
  ];

  it("puts a method's parameter under the site the receiver was made at", () => {
    expect(writtenAsUnder(withCalls, "path", "v1Site")).toEqual([
      "pathA",
      "pathC",
    ]);
    expect(writtenAsUnder(withCalls, "path", "v2Site")).toEqual([
      "pathB",
      "pathC",
    ]);
  });

  // function url(u) {}, called from the constructor as
  // this.client = axios.create(url(base)).
  const throughPlainFunction: Array<[string, ...string[]]> = [
    ...twoClients,
    ["func", "url"],
    ["paramOf", "url", "0", "u"],
    ["binds", "urlRef", "url"],
    ["call", "urlCall", "urlRef"],
    ["callArg", "urlCall", "0", "base"],
    ["bodyCalls", "Api", "urlRef"],
    ["makesCall", "Api", "urlCall"],
  ];

  it("keeps the site through a plain function the constructor calls", () => {
    expect(writtenAsUnder(throughPlainFunction, "u", "v1Site")).toEqual([
      "urlA",
    ]);
    expect(writtenAsUnder(throughPlainFunction, "u", "v2Site")).toEqual([
      "urlB",
    ]);
    expect(writtenAsUnder(throughPlainFunction, "u", "none")).toEqual([
      "urlA",
      "urlB",
    ]);
  });

  // The constructor calls helper(base), and helper's body calls url(b).
  it("keeps the site through one plain function calling another", () => {
    const twoDeep: Array<[string, ...string[]]> = [
      ...twoClients,
      ["func", "helper"],
      ["paramOf", "helper", "0", "b"],
      ["binds", "helperRef", "helper"],
      ["call", "helperCall", "helperRef"],
      ["callArg", "helperCall", "0", "base"],
      ["bodyCalls", "Api", "helperRef"],
      ["makesCall", "Api", "helperCall"],
      ["func", "url"],
      ["paramOf", "url", "0", "u"],
      ["binds", "innerUrlRef", "url"],
      ["call", "innerUrlCall", "innerUrlRef"],
      ["callArg", "innerUrlCall", "0", "b"],
      ["bodyCalls", "helper", "innerUrlRef"],
      ["makesCall", "helper", "innerUrlCall"],
      ["callOutsideMethod", "innerUrlCall"],
    ];
    expect(writtenAsUnder(twoDeep, "u", "v1Site")).toEqual(["urlA"]);
    expect(writtenAsUnder(twoDeep, "u", "v2Site")).toEqual(["urlB"]);
  });

  it("leaves another class's arguments out of the site that did not call it", () => {
    const twoClasses: Array<[string, ...string[]]> = [
      ...throughPlainFunction,
      ["objectValue", "Other"],
      ["initializes", "Other", "Other"],
      ["paramOf", "Other", "0", "otherBase"],
      ["binds", "otherUrlRef", "url"],
      ["bodyCalls", "Other", "otherUrlRef"],
      ["makesCall", "Other", "otherUrlCall"],
      ["call", "otherUrlCall", "otherUrlRef"],
      ["callArg", "otherUrlCall", "0", "otherBase"],
      ["binds", "OtherRef", "Other"],
      ["call", "otherSite", "OtherRef"],
      ["callOutsideMethod", "otherSite"],
      ["callArg", "otherSite", "0", "urlC"],
      ["writtenValue", "urlC"],
    ];
    expect(writtenAsUnder(twoClasses, "u", "v1Site")).toEqual(["urlA"]);
    expect(writtenAsUnder(twoClasses, "u", "none")).toEqual([
      "urlA",
      "urlB",
      "urlC",
    ]);
  });

  // Python and Ruby key a call written as a bare name on that name, so
  // `url(base)` in the constructor and `url("/static")` in a plain
  // function have one callee between them.
  it("keeps a call out of a site when another body calls the same name", () => {
    const sharedName: Array<[string, ...string[]]> = [
      ...twoClients,
      ["func", "url"],
      ["paramOf", "url", "0", "u"],
      ["binds", "urlName", "url"],
      ["call", "urlCall", "urlName"],
      ["callArg", "urlCall", "0", "base"],
      ["bodyCalls", "Api", "urlName"],
      ["makesCall", "Api", "urlCall"],
      ["func", "fixed"],
      ["call", "fixedUrlCall", "urlName"],
      ["callArg", "fixedUrlCall", "0", "staticPath"],
      ["writtenValue", "staticPath"],
      ["callOutsideMethod", "fixedUrlCall"],
      ["bodyCalls", "fixed", "urlName"],
      ["makesCall", "fixed", "fixedUrlCall"],
    ];
    expect(writtenAsUnder(sharedName, "u", "v1Site")).toEqual(["urlA"]);
    expect(writtenAsUnder(sharedName, "u", "none")).toEqual([
      "staticPath",
      "urlA",
      "urlB",
    ]);
  });

  // A method called with no receiver written, which Ruby keys to the
  // receiver of the body it is in, beside the same call written `self.`.
  it("keeps the site whether or not the receiver is written out", () => {
    const spellings: Array<[string, ...string[]]> = [
      ...twoClients,
      ["binds", "selfNode", "Api#self"],
      ["readsProperty", "bareItems", "Api#self", "items"],
      ["call", "bareCall", "bareItems"],
      ["callArg", "bareCall", "0", "barePath"],
      ["writtenValue", "barePath"],
      ["bodyCalls", "refresh", "bareItems"],
      ["makesCall", "refresh", "bareCall"],
      ["readsProperty", "writtenItems", "selfNode", "items"],
      ["call", "writtenCall", "writtenItems"],
      ["callArg", "writtenCall", "0", "writtenPath"],
      ["writtenValue", "writtenPath"],
      ["bodyCalls", "refresh", "writtenItems"],
      ["makesCall", "refresh", "writtenCall"],
    ];
    expect(writtenAsUnder(spellings, "path", "v1Site")).toEqual([
      "barePath",
      "writtenPath",
    ]);
  });

  it("gives both stores when the constructor and a method write one field", () => {
    const twoStores: Array<[string, ...string[]]> = [
      ...twoClients,
      ["func", "prime"],
      ["holdsProperty", "Api", "prime", "prime"],
      ["writtenValue", "primed"],
      ["storesProperty", "prime", "client", "primed", "receiver"],
    ];
    expect(writtenAsUnder(twoStores, "v1Client", "v1Site")).toEqual([
      "created",
      "primed",
    ]);
  });

  it("resolves through the class when the run has no site of it", () => {
    const noSites: Array<[string, ...string[]]> = [
      ["objectValue", "Api"],
      ["initializes", "Api", "Api"],
      ["writtenValue", "created"],
      ["storesProperty", "Api", "client", "created", "receiver"],
      ["instanceOf", "Api#self", "Api"],
      ["readsProperty", "selfClient", "Api#self", "client"],
    ];
    expect(writtenAsUnder(noSites, "selfClient", "none")).toEqual(["created"]);
  });

  it("fills a base constructor's parameter from the subclass's own site", () => {
    const subclass: Array<[string, ...string[]]> = [
      ["objectValue", "Base"],
      ["initializes", "Base", "Base"],
      ["paramOf", "Base", "0", "baseParam"],
      ["writtenValue", "baseCreated"],
      ["storesProperty", "Base", "client", "baseCreated", "receiver"],
      ["objectValue", "Sub"],
      ["initializes", "Sub", "Sub"],
      ["binds", "BaseRef", "Base"],
      ["extends", "Sub", "BaseRef"],
      ["binds", "SubRef", "Sub"],
      ["call", "subSite", "SubRef"],
      ["writtenValue", "subSite"],
      ["callOutsideMethod", "subSite"],
      ["callArg", "subSite", "0", "subUrl"],
      ["writtenValue", "subUrl"],
      ["binds", "sub", "subSite"],
      ["readsProperty", "subClient", "sub", "client"],
    ];
    expect(writtenAsUnder(subclass, "subClient", "subSite")).toEqual([
      "baseCreated",
    ]);
    expect(writtenAsUnder(subclass, "baseParam", "subSite")).toEqual([
      "subUrl",
    ]);
  });

  it("leaves the context-free answers where they were", () => {
    const db = new Database();
    for (const [name, ...tuple] of twoClients) {
      db.add(name, tuple);
    }
    stateCallsOutsideTests(db);
    askResolution(db, ["base"], "wanted", resolutionProgram());
    const writtenAs = (): string[] =>
      db
        .facts("wantedIsWrittenAs")
        .map((tuple) => tuple.join(" "))
        .sort();
    const before = writtenAs();

    askResolutionUnder(db, [["base", "v1Site"]]);

    expect(writtenAs()).toEqual(before);
    expect(isWrittenAsUnder(db, "base", "v1Site")).toEqual(["urlA"]);
  });
});

describe("what a call gives back", () => {
  // function makeDao() { return new Dao(); }; const dao = makeDao()
  const factory: Array<[string, ...string[]]> = [
    ["func", "load"],
    ["objectValue", "Dao"],
    ["holdsProperty", "Dao", "load", "load"],
    ["binds", "DaoRef", "Dao"],
    ["call", "madeDao", "DaoRef"],
    ["func", "makeDao"],
    ["returnsValue", "makeDao", "madeDao"],
    ["binds", "makeDaoRef", "makeDao"],
    ["call", "site", "makeDaoRef"],
  ];

  it("gives back the class the factory made one of", () => {
    expect(resultsOf(factory, "site")).toEqual(["Dao"]);
  });

  it("gives back the same through the name the call was declared as", () => {
    expect(resultsOf([...factory, ["binds", "dao", "site"]], "dao")).toEqual([
      "Dao",
    ]);
  });

  it("gives back the same through the parameter the call was passed to", () => {
    // new Service(makeDao()), and the service calls this.dao.load().
    const passedIn: Array<[string, ...string[]]> = [
      ...factory,
      ["objectValue", "Service"],
      ["paramOf", "Service", "0", "Service#dao"],
      ["binds", "ServiceRef", "Service"],
      ["call", "madeService", "ServiceRef"],
      ["callArg", "madeService", "0", "site"],
    ];
    expect(resultsOf(passedIn, "Service#dao")).toEqual(["Dao"]);
  });

  it("gives back the same through the property an object contains", () => {
    // const deps = { dao: makeDao() }; deps.dao.load()
    const inAnObject: Array<[string, ...string[]]> = [
      ...factory,
      ["objectValue", "deps"],
      ["holdsProperty", "deps", "dao", "site"],
      ["binds", "depsRef", "deps"],
      ["readsProperty", "read", "depsRef", "dao"],
    ];
    expect(resultsOf(inAnObject, "read")).toEqual(["Dao"]);
  });

  it("gives back the same through the module the factory is imported from", () => {
    const imported: Array<[string, ...string[]]> = [
      ...factory.filter(([r, x]) => !(r === "binds" && x === "makeDaoRef")),
      ["exportsAs", "factoryMod", "makeDao", "makeDao"],
      ["imports", "makeDaoImport", "factoryMod", "makeDao"],
      ["binds", "makeDaoRef", "makeDaoImport"],
    ];
    expect(resultsOf(imported, "site")).toEqual(["Dao"]);
  });

  it("gives back what the inner call does, for a factory returning a factory", () => {
    // const dao = daoBuilder()(), where daoBuilder returns () => new Dao().
    const twoHops: Array<[string, ...string[]]> = [
      ...factory.filter(([r, x]) => !(r === "call" && x === "site")),
      ["func", "builtFactory"],
      ["returnsValue", "builtFactory", "madeDao"],
      ["func", "daoBuilder"],
      ["returnsValue", "daoBuilder", "builtFactory"],
      ["binds", "daoBuilderRef", "daoBuilder"],
      ["call", "inner", "daoBuilderRef"],
      ["call", "outer", "inner"],
      ["binds", "dao", "outer"],
    ];
    expect(resultsOf(twoHops, "dao")).toEqual(["Dao"]);
  });

  it("gives back nothing when the returned value resolves to nothing", () => {
    // The factory returns a name nothing says anything about.
    const opaque = factory.filter(([r]) => r !== "call" && r !== "binds");
    expect(
      resultsOf(
        [
          ...opaque,
          ["binds", "makeDaoRef", "makeDao"],
          ["call", "site", "makeDaoRef"],
        ],
        "site",
      ),
    ).toEqual([]);
  });

  it("gives back nothing for a call whose callee resolves to nothing", () => {
    expect(resultsOf([["call", "site", "unknown"]], "site")).toEqual([]);
  });

  it("leaves the call's own comesTo alone, so a wrapper still unwraps", () => {
    expect(resolutionsOf(factory, "site")).toEqual([]);
  });

  it("reaches a method read off a name the factory built", () => {
    expect(
      resolutionsOf(
        [
          ...factory,
          ["binds", "dao", "site"],
          ["readsProperty", "callee", "daoRef", "load"],
          ["binds", "daoRef", "dao"],
        ],
        "callee",
      ),
    ).toEqual(["load"]);
  });
});

describe("what a function is annotated as returning", () => {
  // def current_user() -> User: ...; u = current_user(); u.save()
  const annotated: Array<[string, ...string[]]> = [
    ["func", "save"],
    ["objectValue", "User"],
    ["holdsProperty", "User", "save", "save"],
    ["binds", "UserRef", "User"],
    ["func", "currentUser"],
    ["returnsClass", "currentUser", "UserRef"],
    ["binds", "currentUserRef", "currentUser"],
    ["call", "site", "currentUserRef"],
  ];

  it("gives back the class the annotation names", () => {
    expect(resultsOf(annotated, "site")).toEqual(["User"]);
  });

  it("reads a method off the result through the name the call was declared as", () => {
    expect(
      resolutionsOf(
        [
          ...annotated,
          ["binds", "u", "site"],
          ["readsProperty", "callee", "u", "save"],
        ],
        "callee",
      ),
    ).toEqual(["save"]);
  });

  it("gives back nothing when the annotation names something the run has no class for", () => {
    expect(
      resultsOf(
        [
          ["func", "currentUser"],
          ["returnsClass", "currentUser", "RouterRef"],
          ["binds", "currentUserRef", "currentUser"],
          ["call", "site", "currentUserRef"],
        ],
        "site",
      ),
    ).toEqual([]);
  });
});

describe("a call written as what its callee returns", () => {
  // function client() { return construction; }, and construction is
  // itself a call, so it has no comesTo answer of its own.
  const wrapper: Array<[string, ...string[]]> = [
    ["writtenValue", "construction"],
    ["call", "construction", "clsRef"],
    ["func", "client"],
    ["returnsValue", "client", "construction"],
    ["binds", "clientRef", "client"],
    ["call", "site", "clientRef"],
  ];

  it("is written as the construction its callee returns", () => {
    expect(writtenAsOf(wrapper, "site")).toEqual(["construction"]);
  });

  it("comes to nothing", () => {
    expect(resolutionsOf(wrapper, "site")).toEqual([]);
  });

  it("is written as nothing when the callee returns one of its own parameters", () => {
    expect(
      writtenAsOf(
        [
          ["func", "pick"],
          ["paramOf", "pick", "0", "pick#a"],
          ["returnsValue", "pick", "pick#a"],
          ["binds", "pickRef", "pick"],
          ["call", "site", "pickRef"],
        ],
        "site",
      ),
    ).toEqual([]);
  });
});

describe("a value reached through a property", () => {
  it("follows a name to what an object holds under it", () => {
    // const routes = { list: f }; routes.list
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["objectValue", "obj"],
          ["holdsProperty", "obj", "list", "f"],
          ["binds", "routes", "obj"],
          ["readsProperty", "x", "routesRef", "list"],
          ["binds", "routesRef", "routes"],
        ],
        "x",
      ),
    ).toEqual(["f"]);
  });

  it("keeps sibling properties apart", () => {
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["func", "g"],
          ["objectValue", "obj"],
          ["holdsProperty", "obj", "list", "f"],
          ["holdsProperty", "obj", "remove", "g"],
          ["readsProperty", "x", "objRef", "remove"],
          ["binds", "objRef", "obj"],
        ],
        "x",
      ),
    ).toEqual(["g"]);
  });

  it("follows a property read off a factory call", () => {
    // make(f).handle, where make returns { handle: g }.
    expect(
      resolutionsOf(
        [
          ["func", "g"],
          ["func", "make"],
          ["objectValue", "ret"],
          ["holdsProperty", "ret", "handle", "g"],
          ["returnsValue", "make", "ret"],
          ["call", "site", "makeRef"],
          ["binds", "makeRef", "make"],
          ["readsProperty", "x", "site", "handle"],
        ],
        "x",
      ),
    ).toEqual(["g"]);
  });

  it("answers nothing for a property the object does not hold", () => {
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["objectValue", "obj"],
          ["holdsProperty", "obj", "list", "f"],
          ["readsProperty", "x", "objRef", "missing"],
          ["binds", "objRef", "obj"],
        ],
        "x",
      ),
    ).toEqual([]);
  });
});

describe("a member read off a whole-module import", () => {
  it("steps to what the module exports under that name", () => {
    // import settings; settings.TIMEOUT, where settings.py writes TIMEOUT = 30
    expect(
      writtenAsOf(
        [
          ["writtenValue", "thirty"],
          ["binds", "timeout", "thirty"],
          ["exportsAs", "settings.py", "TIMEOUT", "timeout"],
          ["imports", "ns", "settings.py", "*"],
          ["readsProperty", "x", "ns", "TIMEOUT"],
        ],
        "x",
      ),
    ).toEqual(["thirty"]);
  });

  it("follows a barrel that re-exports the name", () => {
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["exportsAs", "impl", "handler", "f"],
          ["reExports", "barrel", "handler", "impl", "handler"],
          ["imports", "ns", "barrel", "*"],
          ["readsProperty", "x", "ns", "handler"],
        ],
        "x",
      ),
    ).toEqual(["f"]);
  });

  it("steps under a receiver context as well", () => {
    expect(
      derive(
        [
          ["writtenValue", "thirty"],
          ["exportsAs", "settings.py", "TIMEOUT", "thirty"],
          ["imports", "ns", "settings.py", "*"],
          ["readsProperty", "x", "ns", "TIMEOUT"],
        ],
        "reachesUnder",
        "x",
      ).map((t) => String(t[2])),
    ).toContain("thirty");
  });

  it("says nothing about a member read off a named import", () => {
    expect(
      writtenAsOf(
        [
          ["writtenValue", "thirty"],
          ["exportsAs", "settings.py", "TIMEOUT", "thirty"],
          ["imports", "ns", "settings.py", "settings"],
          ["readsProperty", "x", "ns", "TIMEOUT"],
        ],
        "x",
      ),
    ).toEqual([]);
  });
});

describe("a wrapper the caller declared transparent", () => {
  /** handler = wrapHandler(body), with the word on `tracing`'s wrapHandler. */
  const WRAPPED: Array<[string, ...string[]]> = [
    ["func", "body"],
    ["unwrapsByName", "tracing", "wrapHandler", "0"],
    ["call", "handler", "callee"],
    ["callArg", "handler", "0", "body"],
  ];

  it("resolves through a wrapper imported from the module the word names", () => {
    expect(
      resolutionsOf(
        [...WRAPPED, ["imports", "callee", "tracing", "wrapHandler"]],
        "handler",
      ),
    ).toEqual(["body"]);
  });

  it("resolves through a member of the module, whatever the namespace is called", () => {
    // import * as Monitoring from "tracing"; Monitoring.wrapHandler(body)
    expect(
      resolutionsOf(
        [
          ...WRAPPED,
          ["readsProperty", "callee", "monitoringRef", "wrapHandler"],
          ["binds", "monitoringRef", "monitoring"],
          ["imports", "monitoring", "tracing", "*"],
        ],
        "handler",
      ),
    ).toEqual(["body"]);
  });

  it("resolves through a member of a default import", () => {
    // import Tracing from "tracing"; Tracing.wrapHandler(body)
    expect(
      resolutionsOf(
        [
          ...WRAPPED,
          ["readsProperty", "callee", "tracingRef", "wrapHandler"],
          ["binds", "tracingRef", "tracingImport"],
          ["imports", "tracingImport", "tracing", "default"],
        ],
        "handler",
      ),
    ).toEqual(["body"]);
  });

  it("ignores a function spelled the same way that another module exports", () => {
    expect(
      resolutionsOf(
        [...WRAPPED, ["imports", "callee", "./lib/tracing", "wrapHandler"]],
        "handler",
      ),
    ).toEqual([]);
  });

  /** merged = Object.assign(target, extra), with the word on the global. */
  const ASSIGNED: Array<[string, ...string[]]> = [
    ["unwrapsByName", "global", "Object.assign", "0"],
    ["call", "merged", "assign"],
    ["imports", "assign", "global", "Object.assign"],
  ];

  it("resolves through a global the word names", () => {
    expect(
      objectsOf(
        [
          ...ASSIGNED,
          ["objectValue", "target"],
          ["holdsProperty", "target", "table", "tableName"],
          ["binds", "targetRef", "target"],
          ["callArg", "merged", "0", "targetRef"],
        ],
        "merged",
      ),
    ).toEqual(["target"]);
  });

  it("hands back an object written with properties at the argument", () => {
    expect(
      objectsOf(
        [
          ...ASSIGNED,
          ["objectValue", "route"],
          ["holdsProperty", "route", "path", "pathText"],
          ["callArg", "merged", "0", "route"],
        ],
        "merged",
      ),
    ).toEqual(["route"]);
  });

  it("does not hand back an object written with nothing in it", () => {
    // Object.assign({}, a, b) copies onto the empty object, which then
    // describes none of what the call gives back.
    expect(
      everyObjectOf(
        [
          ...ASSIGNED,
          ["objectValue", "fresh"],
          ["callArg", "merged", "0", "fresh"],
        ],
        "merged",
      ),
    ).toEqual([]);
  });
});

describe("a wrapper the caller declared transparent once it's called", () => {
  /** configured = traced(options), with the word on `tracing`'s traced. */
  const CONFIGURED: Array<[string, ...string[]]> = [
    ["func", "body"],
    ["unwrapsWhenCalled", "tracing", "traced", "0"],
    ["call", "configured", "tracedRef"],
    ["callArg", "configured", "0", "options"],
    ["func", "options"],
  ];
  const IMPORTED: [string, ...string[]] = [
    "imports",
    "tracedRef",
    "tracing",
    "traced",
  ];

  it("resolves a call of what the wrapper returned, written in place", () => {
    // traced(options)(body)
    expect(
      resolutionsOf(
        [
          ...CONFIGURED,
          IMPORTED,
          ["call", "handler", "configured"],
          ["callArg", "handler", "0", "body"],
        ],
        "handler",
      ),
    ).toEqual(["body"]);
  });

  it("resolves one written through names for what the wrapper returned", () => {
    // const wrap = traced(options); const again = wrap; again(body)
    expect(
      resolutionsOf(
        [
          ...CONFIGURED,
          IMPORTED,
          ["binds", "wrap", "configured"],
          ["binds", "again", "wrap"],
          ["call", "handler", "again"],
          ["callArg", "handler", "0", "body"],
        ],
        "handler",
      ),
    ).toEqual(["body"]);
  });

  it("resolves a wrapper around another one", () => {
    // traced(options)(wrapHandler(traced(options)(body)))
    expect(
      resolutionsOf(
        [
          ...CONFIGURED,
          IMPORTED,
          ["unwrapsByName", "tracing", "wrapHandler", "0"],
          ["imports", "wrapHandlerRef", "tracing", "wrapHandler"],
          ["call", "outer", "configured"],
          ["callArg", "outer", "0", "middle"],
          ["call", "middle", "wrapHandlerRef"],
          ["callArg", "middle", "0", "inner"],
          ["call", "inner", "configured"],
          ["callArg", "inner", "0", "body"],
        ],
        "outer",
      ),
    ).toEqual(["body"]);
  });

  it("doesn't take the first call for the wrapped value", () => {
    expect(resolutionsOf([...CONFIGURED, IMPORTED], "configured")).toEqual([]);
  });

  it("ignores a function spelled the same way that another module exports", () => {
    expect(
      resolutionsOf(
        [
          ...CONFIGURED,
          ["imports", "tracedRef", "./lib/tracing", "traced"],
          ["call", "handler", "configured"],
          ["callArg", "handler", "0", "body"],
        ],
        "handler",
      ),
    ).toEqual([]);
  });
});

describe("a parameter a decorator supplies", () => {
  /**
   * `constructor(@InjectRepository(Order) repo)`, and `repoRef` reads
   * the parameter. The word is on `orm`'s InjectRepository.
   */
  const INJECTED: Array<[string, ...string[]]> = [
    ["binds", "repoRef", "repo"],
    ["paramOf", "Service", "0", "repo"],
    ["decoratedWith", "repo", "inject"],
    ["writtenValue", "inject"],
    ["call", "inject", "injectCallee"],
    ["callArg", "inject", "0", "orderRef"],
    ["suppliesParameter", "orm", "InjectRepository"],
  ];

  it("is written as the call of a decorator the word names", () => {
    expect(
      writtenAsOf(
        [...INJECTED, ["imports", "injectCallee", "orm", "InjectRepository"]],
        "repoRef",
      ),
    ).toEqual(["inject"]);
  });

  it("does not write a method as the decorator call it is written under", () => {
    expect(
      writtenAsOf(
        [
          ["binds", "handlerRef", "handler"],
          ["func", "handler"],
          ["decoratedWith", "handler", "inject"],
          ["writtenValue", "inject"],
          ["call", "inject", "injectCallee"],
          ["suppliesParameter", "orm", "InjectRepository"],
          ["imports", "injectCallee", "orm", "InjectRepository"],
        ],
        "handlerRef",
      ),
    ).toEqual([]);
  });

  it("ignores a decorator no word names", () => {
    expect(
      writtenAsOf(
        [...INJECTED, ["imports", "injectCallee", "orm", "InjectConnection"]],
        "repoRef",
      ),
    ).toEqual([]);
  });

  it("ignores a decorator spelled the same way that another module exports", () => {
    expect(
      writtenAsOf(
        [
          ...INJECTED,
          ["imports", "injectCallee", "./decorators", "InjectRepository"],
        ],
        "repoRef",
      ),
    ).toEqual([]);
  });
});

/**
 * `class ApplicationRecord < ActiveRecord::Base` and `class Account <
 * ApplicationRecord`, with `suspend!` written on Account. The library
 * base is two `extends` hops above the model, which is what a Rails
 * project looks like, and the pack's word is that `find`, `where` and
 * `first` each give back one of the class.
 */
const MODEL_FACTS: Array<[string, ...string[]]> = [
  ["objectValue", "AppRecord"],
  ["extendsNamed", "AppRecord", "ActiveRecord::Base"],
  ["objectValue", "Account"],
  ["extends", "Account", "#AppRecord"],
  ["extendsNamed", "Account", "ApplicationRecord"],
  ["binds", "#AppRecord", "AppRecord"],
  ["binds", "#Account", "Account"],
  ["func", "suspend"],
  ["holdsProperty", "Account", "suspend!", "suspend"],
  ["givesBackOne", "ActiveRecord::Base", "find"],
  ["givesBackOne", "ActiveRecord::Base", "where"],
  ["givesBackOne", "ActiveRecord::Base", "first"],
];

describe("a method a pack says gives back one of the class", () => {
  it("follows a finder on the class object to the class two extends hops below the base", () => {
    // Account.find(id)
    expect(
      objectsOf(
        [
          ...MODEL_FACTS,
          ["readsProperty", "findCallee", "#Account", "find"],
          ["call", "findCall", "findCallee"],
        ],
        "findCall",
      ),
    ).toEqual(["Account"]);
  });

  it("reads a method off what a finder gave back", () => {
    // @account = Account.find(id); @account.suspend!
    expect(
      resolutionsOf(
        [
          ...MODEL_FACTS,
          ["readsProperty", "findCallee", "#Account", "find"],
          ["call", "findCall", "findCallee"],
          ["binds", "account", "findCall"],
          ["readsProperty", "suspendCallee", "account", "suspend!"],
        ],
        "suspendCallee",
      ),
    ).toEqual(["suspend"]);
  });

  it("follows a relation chain one declared method at a time", () => {
    // account = Account.where(x).first; account.suspend!
    expect(
      resolutionsOf(
        [
          ...MODEL_FACTS,
          ["readsProperty", "whereCallee", "#Account", "where"],
          ["call", "whereCall", "whereCallee"],
          ["readsProperty", "firstCallee", "whereCall", "first"],
          ["call", "firstCall", "firstCallee"],
          ["binds", "account", "firstCall"],
          ["readsProperty", "suspendCallee", "account", "suspend!"],
        ],
        "suspendCallee",
      ),
    ).toEqual(["suspend"]);
  });

  it("follows a project method whose own body returns a finder result", () => {
    // def self.by_name(n) = Account.find(name: n); Account.by_name(n).suspend!
    expect(
      resolutionsOf(
        [
          ...MODEL_FACTS,
          ["func", "byName"],
          ["holdsProperty", "Account", "by_name", "byName"],
          ["readsProperty", "findCallee", "#Account", "find"],
          ["call", "findCall", "findCallee"],
          ["returnsValue", "byName", "findCall"],
          ["readsProperty", "byNameCallee", "#Account", "by_name"],
          ["call", "byNameCall", "byNameCallee"],
          ["binds", "account", "byNameCall"],
          ["readsProperty", "suspendCallee", "account", "suspend!"],
        ],
        "suspendCallee",
      ),
    ).toEqual(["suspend"]);
  });

  it("leaves a class on another hierarchy that writes a method of the same name alone", () => {
    // class Registry; def self.find(k); end; end
    expect(
      objectsOf(
        [
          ["objectValue", "Registry"],
          ["binds", "#Registry", "Registry"],
          ["func", "registryFind"],
          ["holdsProperty", "Registry", "find", "registryFind"],
          ["givesBackOne", "ActiveRecord::Base", "find"],
          ["readsProperty", "findCallee", "#Registry", "find"],
          ["call", "findCall", "findCallee"],
        ],
        "findCall",
      ),
    ).toEqual([]);
  });

  it("gives one answer when a class overrides the method and its own body agrees", () => {
    // def self.find(id) = where(id: id).first, written on Account itself.
    expect(
      objectsOf(
        [
          ...MODEL_FACTS,
          ["func", "ownFind"],
          ["holdsProperty", "Account", "find", "ownFind"],
          ["readsProperty", "whereCallee", "#Account", "where"],
          ["call", "whereCall", "whereCallee"],
          ["readsProperty", "firstCallee", "whereCall", "first"],
          ["call", "firstCall", "firstCallee"],
          ["returnsValue", "ownFind", "firstCall"],
          ["readsProperty", "findCallee", "#Account", "find"],
          ["call", "findCall", "findCallee"],
        ],
        "findCall",
      ),
    ).toEqual(["Account"]);
  });

  it("gives both when an override hands back one of another class", () => {
    // The single-answer policy is what refuses the pair; the rules
    // report the declared step and the written method side by side.
    expect(
      objectsOf(
        [
          ...MODEL_FACTS,
          ["objectValue", "Cache"],
          ["func", "ownFind"],
          ["holdsProperty", "Account", "find", "ownFind"],
          ["binds", "cached", "Cache"],
          ["returnsValue", "ownFind", "cached"],
          ["readsProperty", "findCallee", "#Account", "find"],
          ["call", "findCall", "findCallee"],
        ],
        "findCall",
      ),
    ).toEqual(["Account", "Cache"]);
  });
});

/**
 * A second model alongside the one above, and the finder that leaves an
 * Account behind for an association to be read off: `@account =
 * Account.find(id)`.
 */
const ASSOCIATION_FACTS: Array<[string, ...string[]]> = [
  ...MODEL_FACTS,
  ["objectValue", "Status"],
  ["extends", "Status", "#AppRecord"],
  ["binds", "#Status", "Status"],
  ["binds", "statusesTarget", "Status"],
  ["readsProperty", "findCallee", "#Account", "find"],
  ["call", "findCall", "findCallee"],
  ["binds", "account", "findCall"],
  ["readsProperty", "statusesRead", "account", "statuses"],
];

describe("an association a class declares", () => {
  it("settles a read of its name on the class it targets", () => {
    // @account.statuses
    expect(
      objectsOf(
        [
          ...ASSOCIATION_FACTS,
          ["declaresAssociation", "Account", "statuses", "statusesTarget"],
        ],
        "statusesRead",
      ),
    ).toEqual(["Status"]);
  });

  it("is reached through what the model mixes in", () => {
    // module Account::Associations, included by Account
    expect(
      objectsOf(
        [
          ...ASSOCIATION_FACTS,
          ["objectValue", "Associations"],
          ["binds", "#Associations", "Associations"],
          ["extends", "Account", "#Associations"],
          ["declaresAssociation", "Associations", "statuses", "statusesTarget"],
        ],
        "statusesRead",
      ),
    ).toEqual(["Status"]);
  });

  it("composes with a finder on the target", () => {
    // @account.statuses.find(params[:id])
    expect(
      objectsOf(
        [
          ...ASSOCIATION_FACTS,
          ["declaresAssociation", "Account", "statuses", "statusesTarget"],
          ["readsProperty", "statusFindCallee", "statusesRead", "find"],
          ["call", "statusFindCall", "statusFindCallee"],
        ],
        "statusFindCall",
      ),
    ).toEqual(["Status"]);
  });

  it("says nothing about a name no class in the ancestry declares", () => {
    expect(
      objectsOf(
        [
          ...ASSOCIATION_FACTS,
          ["declaresAssociation", "Status", "account", "accountTarget"],
        ],
        "statusesRead",
      ),
    ).toEqual([]);
  });
});

/**
 * The other way an adapter can say a class has one: it read a field
 * given a call, `statuses = relationship("Status")`, and a pack said
 * which callable makes that call an association.
 */
const FIELD_CALL_FACTS: Array<[string, ...string[]]> = [
  ...ASSOCIATION_FACTS,
  ["fieldCall", "Account", "statuses", "#relationship", "statusesTarget"],
  ["imports", "#relationship", "sqlalchemy.orm", "relationship"],
];

describe("an association a pack's own constructor declares", () => {
  it("settles a read of the field on the class the call is about", () => {
    expect(
      objectsOf(
        [
          ...FIELD_CALL_FACTS,
          ["associationConstructor", "sqlalchemy.orm", "relationship"],
        ],
        "statusesRead",
      ),
    ).toEqual(["Status"]);
  });

  it("leaves a field alone when the callable comes from somewhere else", () => {
    // A project function of the same name, imported from the project.
    expect(
      objectsOf(
        [
          ...ASSOCIATION_FACTS,
          ["fieldCall", "Account", "statuses", "#own", "statusesTarget"],
          ["imports", "#own", "app.helpers", "relationship"],
          ["associationConstructor", "sqlalchemy.orm", "relationship"],
        ],
        "statusesRead",
      ),
    ).toEqual([]);
  });

  it("leaves a field alone when no pack declared the callable", () => {
    expect(objectsOf(FIELD_CALL_FACTS, "statusesRead")).toEqual([]);
  });
});

/**
 * `class User(SQLModel, table=True)`, with `deactivate` written on it.
 * The pack's word is that `get`, `query` and `exec` take the class at
 * argument 0, that `select` does the same when it is imported from
 * `sqlmodel`, and that `filter` and `first` give back the same again.
 */
const SQLMODEL_FACTS: Array<[string, ...string[]]> = [
  ["objectValue", "User"],
  ["extendsNamed", "User", "SQLModel"],
  ["binds", "#User", "User"],
  ["func", "deactivate"],
  ["holdsProperty", "User", "deactivate", "deactivate"],
  ["givesBackOneOfArgument", "SQLModel", "get", "0"],
  ["givesBackOneOfArgument", "SQLModel", "query", "0"],
  ["givesBackOneOfArgument", "SQLModel", "exec", "0"],
  ["givesBackOneOfImport", "sqlmodel", "select", "0"],
  ["givesBackOne", "SQLModel", "filter"],
  ["givesBackOne", "SQLModel", "first"],
];

/** `select(User)`, imported from the module the pack named. */
const SELECT_CALL: Array<[string, ...string[]]> = [
  ["imports", "#select", "sqlmodel", "select"],
  ["writtenValue", "selectCall"],
  ["call", "selectCall", "#select"],
  ["callArg", "selectCall", "0", "#User"],
];

describe("a method a pack says gives back one of the class it was passed", () => {
  it("follows a call that takes the class at the declared argument", () => {
    // session.get(User, item_id)
    expect(
      objectsOf(
        [
          ...SQLMODEL_FACTS,
          ["readsProperty", "getCallee", "session", "get"],
          ["call", "getCall", "getCallee"],
          ["callArg", "getCall", "0", "#User"],
          ["callArg", "getCall", "1", "itemId"],
        ],
        "getCall",
      ),
    ).toEqual(["User"]);
  });

  it("reads a method off what such a call gave back", () => {
    // user = session.get(User, item_id); user.deactivate()
    expect(
      resolutionsOf(
        [
          ...SQLMODEL_FACTS,
          ["readsProperty", "getCallee", "session", "get"],
          ["call", "getCall", "getCallee"],
          ["callArg", "getCall", "0", "#User"],
          ["binds", "user", "getCall"],
          ["readsProperty", "deactivateCallee", "user", "deactivate"],
        ],
        "deactivateCallee",
      ),
    ).toEqual(["deactivate"]);
  });

  it("carries on through the chain methods the same pack declared", () => {
    // session.query(User).filter(...).first()
    expect(
      objectsOf(
        [
          ...SQLMODEL_FACTS,
          ["readsProperty", "queryCallee", "session", "query"],
          ["call", "queryCall", "queryCallee"],
          ["callArg", "queryCall", "0", "#User"],
          ["readsProperty", "filterCallee", "queryCall", "filter"],
          ["call", "filterCall", "filterCallee"],
          ["readsProperty", "firstCallee", "filterCall", "first"],
          ["call", "firstCall", "firstCallee"],
        ],
        "firstCall",
      ),
    ).toEqual(["User"]);
  });

  it("says nothing when the argument is no class of the pack's base", () => {
    // config.get("timeout")
    expect(
      objectsOf(
        [
          ...SQLMODEL_FACTS,
          ["objectValue", "config"],
          ["readsProperty", "getCallee", "config", "get"],
          ["call", "getCall", "getCallee"],
          ["callArg", "getCall", "0", "timeoutKey"],
        ],
        "getCall",
      ),
    ).toEqual([]);
  });

  it("reaches the base through a class the project wrote a call to build", () => {
    // Base = declarative_base(); class Model(Base); class Incident(Model)
    expect(
      objectsOf(
        [
          [
            "imports",
            "#declarative_base",
            "sqlalchemy.orm",
            "declarative_base",
          ],
          ["writtenValue", "baseCall"],
          ["call", "baseCall", "#declarative_base"],
          ["binds", "#Base", "baseCall"],
          ["objectValue", "Model"],
          ["extends", "Model", "#Base"],
          ["binds", "#Model", "Model"],
          ["objectValue", "Incident"],
          ["extends", "Incident", "#Model"],
          ["binds", "#Incident", "Incident"],
          ["givesBackOneOfArgument", "declarative_base", "get", "0"],
          ["readsProperty", "getCallee", "session", "get"],
          ["call", "getCall", "getCallee"],
          ["callArg", "getCall", "0", "#Incident"],
        ],
        "getCall",
      ),
    ).toEqual(["Incident"]);
  });
});

describe("a bare function a pack says gives back one of the class it was passed", () => {
  it("follows a call of the function the pack's module exports", () => {
    // select(User)
    expect(
      objectsOf([...SQLMODEL_FACTS, ...SELECT_CALL], "selectCall"),
    ).toEqual(["User"]);
  });

  it("leaves a function of the same name from another module alone", () => {
    expect(
      objectsOf(
        [
          ...SQLMODEL_FACTS,
          ["imports", "#select", "app.helpers", "select"],
          ["writtenValue", "selectCall"],
          ["call", "selectCall", "#select"],
          ["callArg", "selectCall", "0", "#User"],
        ],
        "selectCall",
      ),
    ).toEqual([]);
  });

  it("hands the statement on to the method that runs it, and to the read after that", () => {
    // item = session.exec(select(User)).first(); item.deactivate()
    expect(
      resolutionsOf(
        [
          ...SQLMODEL_FACTS,
          ...SELECT_CALL,
          ["readsProperty", "execCallee", "session", "exec"],
          ["call", "execCall", "execCallee"],
          ["callArg", "execCall", "0", "selectCall"],
          ["readsProperty", "firstCallee", "execCall", "first"],
          ["call", "firstCall", "firstCallee"],
          ["binds", "item", "firstCall"],
          ["readsProperty", "deactivateCallee", "item", "deactivate"],
        ],
        "deactivateCallee",
      ),
    ).toEqual(["deactivate"]);
  });
});

/** `with httpx.Client() as client`, read off a whole-module import. */
const ENTERED_CLIENT: Array<[string, ...string[]]> = [
  ["imports", "#httpx", "httpx", "*"],
  ["readsProperty", "clientCallee", "#httpx", "Client"],
  ["writtenValue", "clientCall"],
  ["call", "clientCall", "clientCallee"],
  ["entersAs", "#client", "clientCall"],
];

describe("a name a block opens over a call", () => {
  it("is the call, when a pack says entering one gives back the object", () => {
    expect(
      writtenAsOf(
        [...ENTERED_CLIENT, ["entersAsSelf", "httpx", "Client"]],
        "#client",
      ),
    ).toEqual(["clientCall"]);
  });

  it("is the call for a constructor imported by name as well", () => {
    expect(
      writtenAsOf(
        [
          ["imports", "#Client", "httpx", "Client"],
          ["writtenValue", "clientCall"],
          ["call", "clientCall", "#Client"],
          ["entersAs", "#client", "clientCall"],
          ["entersAsSelf", "httpx", "Client"],
        ],
        "#client",
      ),
    ).toEqual(["clientCall"]);
  });

  it("is nothing when no pack said what entering the call gives back", () => {
    expect(writtenAsOf(ENTERED_CLIENT, "#client")).toEqual([]);
  });

  it("is nothing when the pack declared a different class of the module", () => {
    expect(
      writtenAsOf(
        [...ENTERED_CLIENT, ["entersAsSelf", "httpx", "AsyncClient"]],
        "#client",
      ),
    ).toEqual([]);
  });
});

describe("where a name comes from", () => {
  it("answers with the module an import names", () => {
    expect(
      originsOf([["imports", "here", "@nestjs/graphql", "Resolver"]], "here"),
    ).toEqual(["@nestjs/graphql:Resolver"]);
  });

  it("follows aliases to the import underneath", () => {
    expect(
      originsOf(
        [
          ["imports", "spec", "@nestjs/graphql", "Resolver"],
          ["binds", "use", "spec"],
        ],
        "use",
      ),
    ).toEqual(["@nestjs/graphql:Resolver"]);
  });

  it("follows a project barrel to the package behind it", () => {
    // Both hops are true and both are reported. A caller asks whether
    // the module it cares about is among them, so the barrel's own
    // answer costs it nothing.
    expect(
      originsOf(
        [
          ["imports", "here", "barrel", "Resolver"],
          ["exportsAs", "barrel", "Resolver", "local"],
          ["imports", "local", "@nestjs/graphql", "Resolver"],
        ],
        "here",
      ),
    ).toEqual(["@nestjs/graphql:Resolver", "barrel:Resolver"]);
  });

  it("reads a member off a whole-module import as that module's export", () => {
    expect(
      originsOf(
        [
          ["imports", "ns", "fastapi", "*"],
          ["readsProperty", "member", "ns", "APIRouter"],
        ],
        "member",
      ),
    ).toEqual(["fastapi:APIRouter"]);
  });

  it("reads a member off a name for a whole-module import", () => {
    expect(
      originsOf(
        [
          ["imports", "ns", "express", "*"],
          ["binds", "local", "ns"],
          ["readsProperty", "member", "local", "Router"],
        ],
        "member",
      ),
    ).toEqual(["express:Router"]);
  });

  it("reads a name set to a member of the module, as `const { Router } = express` sets it", () => {
    expect(
      originsOf(
        [
          ["imports", "required", "express", "default"],
          ["binds", "express", "required"],
          ["readsProperty", "taken", "express", "Router"],
          ["binds", "Router", "taken"],
        ],
        "Router",
      ),
    ).toEqual(["express:Router"]);
  });

  it("says nothing about a member read off a named import", () => {
    expect(
      originsOf(
        [
          ["imports", "client", "httpx", "Client"],
          ["readsProperty", "member", "client", "get"],
        ],
        "member",
      ),
    ).toEqual([]);
  });
});

describe("what calling a project wrapper reaches", () => {
  // `const Wrapped = (t) => compose(Resolver(t), SetMetadata(k, v))`,
  // as facts: a function whose body calls three imported names.
  const wrapper: Array<[string, ...string[]]> = [
    ["func", "wrapped"],
    ["binds", "Wrapped", "wrapped"],
    ["bodyCalls", "wrapped", "composeRef"],
    ["bodyCalls", "wrapped", "resolverRef"],
    ["bodyCalls", "wrapped", "metadataRef"],
    ["imports", "composeRef", "@nestjs/common", "applyDecorators"],
    ["imports", "resolverRef", "@nestjs/graphql", "Resolver"],
    ["imports", "metadataRef", "@nestjs/common", "SetMetadata"],
  ];

  it("answers with every library name the wrapper applies", () => {
    expect(callsOf(wrapper, "wrapped")).toEqual([
      "@nestjs/common:SetMetadata",
      "@nestjs/common:applyDecorators",
      "@nestjs/graphql:Resolver",
    ]);
  });

  it("reaches through a wrapper of a wrapper", () => {
    expect(
      callsOf(
        [...wrapper, ["func", "outer"], ["bodyCalls", "outer", "Wrapped"]],
        "outer",
      ),
    ).toContain("@nestjs/graphql:Resolver");
  });

  it("reaches a call made from a closure the wrapper declares", () => {
    expect(
      callsOf(
        [
          ["func", "outer"],
          ["func", "inner"],
          ["containsFn", "outer", "inner"],
          ["bodyCalls", "inner", "resolverRef"],
          ["imports", "resolverRef", "@nestjs/graphql", "Resolver"],
        ],
        "outer",
      ),
    ).toEqual(["@nestjs/graphql:Resolver"]);
  });

  it("says nothing about a wrapper that calls only project code", () => {
    expect(
      callsOf(
        [
          ["func", "outer"],
          ["func", "helper"],
          ["bodyCalls", "outer", "helperRef"],
          ["binds", "helperRef", "helper"],
        ],
        "outer",
      ),
    ).toEqual([]);
  });
});

describe("a name written more than once", () => {
  it("comes to the value the writes leave it holding", () => {
    expect(
      resolutionsOf(
        [
          ["func", "first"],
          ["func", "second"],
          ["endsHolding", "panel", "second"],
        ],
        "panel",
      ),
    ).toEqual(["second"]);
  });

  it("comes to nothing when the adapter cannot say which write reaches", () => {
    // A write inside a branch, a loop, or a function body: the adapter
    // emits no `endsHolding`, and two values with no way to tell which
    // one a read sees is not an answer.
    expect(
      resolutionsOf(
        [
          ["func", "first"],
          ["func", "second"],
        ],
        "panel",
      ),
    ).toEqual([]);
  });

  it("comes to both writes when nothing says which of them ran last", () => {
    expect(
      resolutionsOf(
        [
          ["func", "first"],
          ["func", "second"],
          ["mayHold", "panel", "first"],
          ["mayHold", "panel", "second"],
          ["writesAllStated", "panel"],
        ],
        "panel",
      ),
    ).toEqual(["first", "second"]);
  });

  it("comes to neither write when one of them states no value", () => {
    expect(
      resolutionsOf(
        [
          ["func", "first"],
          ["func", "second"],
          ["mayHold", "panel", "first"],
          ["mayHold", "panel", "second"],
          ["writesUnstated", "panel"],
        ],
        "panel",
      ),
    ).toEqual([]);
  });

  it("carries both writes on through an alias", () => {
    expect(
      resolutionsOf(
        [
          ["func", "first"],
          ["func", "second"],
          ["mayHold", "panel", "first"],
          ["mayHold", "panel", "second"],
          ["writesAllStated", "panel"],
          ["binds", "alias", "panel"],
        ],
        "alias",
      ),
    ).toEqual(["first", "second"]);
  });

  it("carries the surviving value through an alias and an import", () => {
    expect(
      resolutionsOf(
        [
          ["func", "second"],
          ["endsHolding", "panel", "second"],
          ["exportsAs", "mod", "Panel", "panel"],
          ["imports", "here", "mod", "Panel"],
          ["binds", "alias", "here"],
        ],
        "alias",
      ),
    ).toEqual(["second"]);
  });

  it("follows the surviving value through a wrapper call", () => {
    expect(
      resolutionsOf(
        [
          ["func", "body"],
          ["func", "wrap"],
          ["call", "wrapped", "wrapRef"],
          ["binds", "wrapRef", "wrap"],
          ["paramOf", "wrap", "0", "p"],
          ["returnsValue", "wrap", "inner"],
          ["func", "inner"],
          ["bodyCalls", "inner", "pRef"],
          ["binds", "pRef", "p"],
          ["callArg", "wrapped", "0", "body"],
          ["endsHolding", "panel", "wrapped"],
        ],
        "panel",
      ),
    ).toEqual(["body"]);
  });
});

describe("a value written as a fallback", () => {
  // The client singleton: `const client = global.client || new Client()`.
  // The global read resolves to nothing, so the construction is the only
  // claim the source makes.
  const singleton: Array<[string, ...string[]]> = [
    ["binds", "client", "fallback"],
    ["fallbackBranch", "fallback", "globalRead"],
    ["readsProperty", "globalRead", "globalObj", "client"],
    ["fallbackBranch", "fallback", "construction"],
    ["call", "construction", "clsRef"],
    ["writtenValue", "construction"],
  ];

  it("is written as the branch that resolves when the other makes no claim", () => {
    expect(writtenAsOf(singleton, "client")).toEqual(["construction"]);
  });

  it("comes to the function a resolvable branch reaches", () => {
    expect(
      resolutionsOf(
        [
          ["func", "handler"],
          ["binds", "picked", "fallback"],
          ["fallbackBranch", "fallback", "globalRead"],
          ["readsProperty", "globalRead", "globalObj", "cached"],
          ["fallbackBranch", "fallback", "handlerRef"],
          ["binds", "handlerRef", "handler"],
        ],
        "picked",
      ),
    ).toEqual(["handler"]);
  });

  it("derives both answers when both branches resolve, for the caller to refuse", () => {
    expect(
      resolutionsOf(
        [
          ["func", "primary"],
          ["func", "secondary"],
          ["binds", "picked", "fallback"],
          ["fallbackBranch", "fallback", "primaryRef"],
          ["binds", "primaryRef", "primary"],
          ["fallbackBranch", "fallback", "secondaryRef"],
          ["binds", "secondaryRef", "secondary"],
        ],
        "picked",
      ),
    ).toEqual(["primary", "secondary"]);
  });

  it("comes to the class a construction branch makes one of", () => {
    expect(
      derive(
        [
          ["objectValue", "Cls"],
          ["binds", "clsRef", "Cls"],
          ["binds", "client", "fallback"],
          ["fallbackBranch", "fallback", "globalRead"],
          ["readsProperty", "globalRead", "globalObj", "client"],
          ["fallbackBranch", "fallback", "construction"],
          ["call", "construction", "clsRef"],
          ["writtenValue", "construction"],
        ],
        "comesTo",
        "client",
      ).map((t) => String(t[1])),
    ).toEqual(["Cls"]);
  });

  it("gives back through a fallback whose branch is a factory call", () => {
    expect(
      resultsOf(
        [
          ["func", "makeClient"],
          ["func", "made"],
          ["returnsValue", "makeClient", "made"],
          ["binds", "factoryRef", "makeClient"],
          ["binds", "client", "fallback"],
          ["fallbackBranch", "fallback", "globalRead"],
          ["readsProperty", "globalRead", "globalObj", "client"],
          ["fallbackBranch", "fallback", "factoryCall"],
          ["call", "factoryCall", "factoryRef"],
          ["writtenValue", "factoryCall"],
        ],
        "client",
      ),
    ).toEqual(["made"]);
  });

  it("reaches a method off the instance a fallback's construction makes", () => {
    expect(
      resolutionsOf(
        [
          ["objectValue", "Cls"],
          ["func", "load"],
          ["holdsProperty", "Cls", "load", "load"],
          ["binds", "clsRef", "Cls"],
          ["binds", "client", "fallback"],
          ["fallbackBranch", "fallback", "globalRead"],
          ["readsProperty", "globalRead", "globalObj", "client"],
          ["fallbackBranch", "fallback", "construction"],
          ["call", "construction", "clsRef"],
          ["writtenValue", "construction"],
          ["readsProperty", "methodRead", "client", "load"],
        ],
        "methodRead",
      ),
    ).toEqual(["load"]);
  });

  it("follows a nested fallback branch by branch", () => {
    expect(
      resolutionsOf(
        [
          ["func", "f"],
          ["binds", "picked", "outer"],
          ["fallbackBranch", "outer", "inner"],
          ["fallbackBranch", "outer", "deadRight"],
          ["fallbackBranch", "inner", "deadLeft"],
          ["fallbackBranch", "inner", "fRef"],
          ["binds", "fRef", "f"],
        ],
        "picked",
      ),
    ).toEqual(["f"]);
  });
});

describe("the same steps, whichever question is asked", () => {
  it("reads a name handed to a constructor back off the field", () => {
    // new Dao("orders-v1"), and the class reads this.table.
    expect(
      writtenAsOf(
        [
          ["writtenValue", "orders-v1"],
          ["objectValue", "Dao"],
          ["paramOf", "Dao", "0", "Dao#table"],
          ["binds", "DaoRef", "Dao"],
          ["call", "made", "DaoRef"],
          ["callArg", "made", "0", "orders-v1"],
          ["binds", "thisTable", "Dao#table"],
        ],
        "thisTable",
      ),
    ).toEqual(["orders-v1"]);
  });

  it("follows a parameter to the library its argument was imported from", () => {
    // take(client), where client is the SDK's own export.
    expect(
      originsOf(
        [
          ["func", "take"],
          ["paramOf", "take", "0", "take#client"],
          ["binds", "takeRef", "take"],
          ["call", "site", "takeRef"],
          ["callArg", "site", "0", "clientRef"],
          ["binds", "clientRef", "clientImport"],
          ["imports", "clientImport", "@aws-sdk/client-s3", "S3Client"],
        ],
        "take#client",
      ),
    ).toEqual(["@aws-sdk/client-s3:S3Client"]);
  });

  it("reads a property out of an object a caller passed in", () => {
    // new Service({ table: "orders-v1" }), and the class reads
    // this.deps.table.
    expect(
      writtenAsOf(
        [
          ["writtenValue", "orders-v1"],
          ["objectValue", "deps"],
          ["holdsProperty", "deps", "table", "orders-v1"],
          ["objectValue", "Service"],
          ["paramOf", "Service", "0", "Service#deps"],
          ["binds", "ServiceRef", "Service"],
          ["binds", "depsRef", "deps"],
          ["call", "made", "ServiceRef"],
          ["callArg", "made", "0", "depsRef"],
          ["binds", "thisDeps", "Service#deps"],
          ["readsProperty", "read", "thisDeps", "table"],
        ],
        "read",
      ),
    ).toEqual(["orders-v1"]);
  });

  it("tells two call sites apart, where the parameter's own answer cannot", () => {
    const twoCallers: Array<[string, ...string[]]> = [
      ["func", "first"],
      ["func", "second"],
      ["func", "take"],
      ["binds", "takeRef", "take"],
      ["paramOf", "take", "0", "take#h"],
      ["call", "siteA", "takeRef"],
      ["callArg", "siteA", "0", "first"],
      ["call", "siteB", "takeRef"],
      ["callArg", "siteB", "0", "second"],
    ];
    expect(resolutionsOf(twoCallers, "take#h")).toEqual(["first", "second"]);
    expect(perCallSite(twoCallers, "take#h")).toEqual([
      "siteA:first",
      "siteB:second",
    ]);
  });
});

describe("a name followed by every chain that stops somewhere", () => {
  type Facts = Array<[string, ...string[]]>;
  type NameHop =
    | "binds"
    | "endsHolding"
    | "mayHold"
    | "fallbackBranch"
    | "import";

  /** One hop from a name to its value, written the way an adapter writes each kind. */
  const NAME_HOPS: Record<NameHop, (from: string, to: string) => Facts> = {
    binds: (from, to) => [["binds", from, to]],
    endsHolding: (from, to) => [["endsHolding", from, to]],
    mayHold: (from, to) => [
      ["mayHold", from, "otherWrite"],
      ["mayHold", from, to],
      ["writesAllStated", from],
    ],
    fallbackBranch: (from, to) => [
      ["fallbackBranch", from, "otherBranch"],
      ["fallbackBranch", from, to],
    ],
    import: (from, to) => [
      ["imports", from, "./shared", "shared"],
      ["exportsAs", "./shared", "shared", to],
    ],
  };

  /** Ask about one key the way an adapter does and read one answer relation back. */
  function answered(
    facts: Facts,
    key: string,
    asking: string,
    answer: string,
  ): string[] {
    const db = new Database();
    for (const [name, ...tuple] of facts) {
      db.add(name, tuple);
    }
    stateCallsOutsideTests(db);
    askResolution(db, [key], asking, resolutionProgram());
    return db
      .lookup(answer, 0, key)
      .map((row) => row.slice(1).join(":"))
      .sort();
  }

  interface Chain {
    /** The hops the chain takes. The call-origin chains stop at an import. */
    hops: NameHop[];
    /** What the chain gives back with this hop between the name and its value. */
    ask: (hop: (from: string, to: string) => Facts) => string[];
    expected: string[];
  }

  const EVERY_HOP: NameHop[] = [
    "binds",
    "endsHolding",
    "mayHold",
    "fallbackBranch",
    "import",
  ];
  const UP_TO_AN_IMPORT: NameHop[] = EVERY_HOP.filter((h) => h !== "import");

  const CHAINS: Record<string, Chain> = {
    // function load(opts) { const settings = opts || {}; }
    refersToParam: {
      hops: UP_TO_AN_IMPORT,
      ask: (hop) =>
        derive(
          [["paramOf", "load", "0", "opts"], ...hop("settings", "opts")],
          "refersToParam",
          "settings",
        ).map((t) => String(t[1])),
      expected: ["opts"],
    },
    refersToObject: {
      hops: EVERY_HOP,
      ask: (hop) =>
        derive(
          [["objectValue", "defaults"], ...hop("settings", "defaults")],
          "refersToObject",
          "settings",
        ).map((t) => String(t[1])),
      expected: ["defaults"],
    },
    callOriginChain: {
      hops: UP_TO_AN_IMPORT,
      ask: (hop) =>
        answered(
          [
            ["imports", "clientImport", "@lib/client", "Client"],
            ...hop("client", "clientImport"),
          ],
          "client",
          "wantedCallOrigin",
          "wantedCallOriginPair",
        ),
      expected: ["@lib/client:Client"],
    },
    // const client = createClient()
    callMadeChain: {
      hops: UP_TO_AN_IMPORT,
      ask: (hop) =>
        answered(
          [
            ["binds", "client", "made"],
            ["call", "made", "callee"],
            ["imports", "makerImport", "@lib/client", "createClient"],
            ...hop("callee", "makerImport"),
          ],
          "client",
          "wantedCallOrigin",
          "wantedCallOriginPair",
        ),
      expected: ["@lib/client:createClient"],
    },
    // const { get } = createClient()
    callMemberChain: {
      hops: UP_TO_AN_IMPORT,
      ask: (hop) =>
        answered(
          [
            ["binds", "get", "member"],
            ["readsProperty", "member", "made", "get"],
            ["call", "made", "callee"],
            ["imports", "makerImport", "@lib/client", "createClient"],
            ...hop("callee", "makerImport"),
          ],
          "get",
          "wantedCallOrigin",
          "wantedCallOriginMember",
        ),
      expected: ["@lib/client:createClient:get"],
    },
    anchorChain: {
      hops: EVERY_HOP,
      ask: (hop) =>
        answered(
          [["call", "modelCall", "modelRef"], ...hop("orders", "modelCall")],
          "orders",
          "wantedAnchor",
          "wantedAnchorCall",
        ),
      expected: ["modelCall"],
    },
    // class ReportJob < BaseJob, with BaseJob written as a name for the class
    ancestryChain: {
      hops: EVERY_HOP,
      ask: (hop) =>
        answered(
          [
            ["objectValue", "ReportJob"],
            ["extends", "ReportJob", "baseRef"],
            ["objectValue", "BaseJob"],
            ["extendsNamed", "BaseJob", "ApplicationJob"],
            ...hop("baseRef", "BaseJob"),
          ],
          "ReportJob",
          "wantedAncestry",
          "wantedBaseName",
        ),
      expected: ["ApplicationJob"],
    },
    // class ReportWorker < BaseWorker, where only BaseWorker defines perform
    inheritedMethodChain: {
      hops: EVERY_HOP,
      ask: (hop) =>
        answered(
          [
            ["objectValue", "ReportWorker"],
            ["extends", "ReportWorker", "baseRef"],
            ["objectValue", "BaseWorker"],
            ["holdsProperty", "BaseWorker", "perform", "basePerform"],
            ...hop("baseRef", "BaseWorker"),
          ],
          "ReportWorker",
          "wantedAncestry",
          "wantedMethodBody",
        ),
      expected: ["perform:basePerform"],
    },
    // class ReportWorker < BaseWorker, where BaseWorker includes Sidekiq::Job
    mixinChain: {
      hops: EVERY_HOP,
      ask: (hop) =>
        answered(
          [
            ["objectValue", "ReportWorker"],
            ["extends", "ReportWorker", "baseRef"],
            ["objectValue", "BaseWorker"],
            ["mixesInNamed", "BaseWorker", "Sidekiq::Job"],
            ...hop("baseRef", "BaseWorker"),
          ],
          "ReportWorker",
          "wantedAncestry",
          "wantedMixinName",
        ),
      expected: ["Sidekiq::Job"],
    },
  };

  const cases = Object.entries(CHAINS).flatMap(([name, chain]) =>
    chain.hops.map((hop) => ({ name, hop, chain })),
  );

  it.each(cases)("$name follows $hop", ({ hop, chain }) => {
    expect(chain.ask(NAME_HOPS[hop])).toEqual(chain.expected);
  });

  it.each(Object.entries(CHAINS))(
    "%s stops at a name one of whose writes states no value",
    (_, chain) => {
      const unstated = (from: string, to: string): Facts => [
        ["mayHold", from, to],
        ["writesUnstated", from],
      ];
      expect(chain.ask(unstated)).toEqual([]);
    },
  );

  it.each(Object.entries(CHAINS))(
    "%s follows two hops of different kinds in a row",
    (_, chain) => {
      const twoHops = (from: string, to: string): Facts => [
        ["binds", from, "between"],
        ["endsHolding", "between", to],
      ];
      expect(chain.ask(twoHops)).toEqual(chain.expected);
    },
  );
});

describe("a method a subclass overrides", () => {
  // class Base { save() }; class Sub extends Base { save() }; sub.save
  const classes: Array<[string, ...string[]]> = [
    ["func", "baseSave"],
    ["func", "subSave"],
    ["objectValue", "Base"],
    ["objectValue", "Sub"],
    ["holdsProperty", "Base", "save", "baseSave"],
    ["holdsProperty", "Sub", "save", "subSave"],
    ["binds", "BaseRef", "Base"],
    ["binds", "SubRef", "Sub"],
    ["extends", "Sub", "BaseRef"],
  ];

  /** `[object, member]` rows a relation lists for the read `x`. */
  function membersOn(facts: Array<[string, ...string[]]>, relation: string) {
    return derive(facts, relation, "x")
      .map((t) => `${t[1]}:${t[2]}`)
      .sort();
  }

  it("says the subclass's own method overrides the one its base declares", () => {
    expect(
      derive(classes, "overrides", "subSave").map((t) => `${t[1]}:${t[2]}`),
    ).toEqual(["save:baseSave"]);
  });

  it("lists the base's method as overridden on the subclass a read goes through", () => {
    const facts: Array<[string, ...string[]]> = [
      ...classes,
      ["call", "made", "SubRef"],
      ["binds", "sub", "made"],
      ["readsProperty", "x", "sub", "save"],
    ];
    expect(resolutionsOf(facts, "x")).toEqual(["baseSave", "subSave"]);
    expect(membersOn(facts, "readsOverridden")).toEqual([
      "Sub:baseSave",
      "made:baseSave",
    ]);
    expect(membersOn(facts, "readsMemberOn")).toEqual([
      "Sub:baseSave",
      "Sub:subSave",
      "made:baseSave",
      "made:subSave",
    ]);
  });

  it("says a prepended module's method overrides the class's own and what it inherits", () => {
    // module Audit { save }; class Sub < Base { prepend Audit; save }
    const facts: Array<[string, ...string[]]> = [
      ...classes,
      ["func", "auditSave"],
      ["objectValue", "Audit"],
      ["holdsProperty", "Audit", "save", "auditSave"],
      ["binds", "AuditRef", "Audit"],
      ["prepends", "Sub", "AuditRef"],
    ];
    expect(
      derive(facts, "overrides", "auditSave")
        .map((t) => `${t[1]}:${t[2]}`)
        .sort(),
    ).toEqual(["save:baseSave", "save:subSave"]);
    expect(derive(facts, "overrides", "subSave").map((t) => t[2])).toEqual([
      "baseSave",
    ]);
    expect(containedIn(facts, "Sub")).toEqual([
      "save:auditSave",
      "save:baseSave",
      "save:subSave",
    ]);
  });

  it("lists the base itself as an object the read finds the base's method on", () => {
    const facts: Array<[string, ...string[]]> = [
      ...classes,
      ["call", "madeSub", "SubRef"],
      ["call", "madeBase", "BaseRef"],
      ["mayHold", "either", "madeSub"],
      ["mayHold", "either", "madeBase"],
      ["writesAllStated", "either"],
      ["readsProperty", "x", "either", "save"],
    ];
    expect(membersOn(facts, "readsOverridden")).toEqual([
      "Sub:baseSave",
      "madeSub:baseSave",
    ]);
    expect(membersOn(facts, "readsMemberOn")).toEqual([
      "Base:baseSave",
      "Sub:baseSave",
      "Sub:subSave",
      "madeBase:baseSave",
      "madeSub:baseSave",
      "madeSub:subSave",
    ]);
  });
});

describe("asking only what a value is written as", () => {
  // const timeout = 30; const handler = run; function run() {}
  const facts: Array<[string, ...string[]]> = [
    ["binds", "timeoutRead", "timeout"],
    ["binds", "timeout", "thirty"],
    ["writtenValue", "thirty"],
    ["binds", "handlerRead", "run"],
    ["func", "run"],
  ];
  const asked = (asking: string): Database => {
    const db = new Database();
    for (const [name, ...tuple] of facts) {
      db.add(name, tuple);
    }
    stateCallsOutsideTests(db);
    askResolution(db, ["timeoutRead", "handlerRead"], asking);
    return db;
  };

  it("fills the written-as relation the way a plain question does", () => {
    expect(asked("wantedWritten").facts("wantedIsWrittenAs")).toEqual(
      asked("wanted").facts("wantedIsWrittenAs"),
    );
    expect(asked("wantedWritten").facts("wantedIsWrittenAs")).toContainEqual([
      "timeoutRead",
      "thirty",
    ]);
  });

  it("derives nothing a plain question's other relations need", () => {
    expect(asked("wanted").facts("wantedResolves")).toEqual([
      ["handlerRead", "run"],
    ]);
    expect(asked("wantedWritten").facts("wantedResolves")).toEqual([]);
  });
});
