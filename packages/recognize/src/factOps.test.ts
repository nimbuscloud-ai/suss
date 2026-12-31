import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { classMemberName } from "@suss/resolution";

import {
  classAttributeAt,
  type FactSource,
  factCallOps,
  factElementOps,
  factModuleOps,
  factValueOps,
  SlotsHeard,
  valueKeyOf,
} from "./factOps.js";
import {
  allOf,
  anyOf,
  constructedFrom,
  declaredBy,
  global,
  handedBy,
  handedIn,
  imported,
  inherits,
  readOff,
  returnedBy,
  spelled,
  typed,
} from "./ops.js";

import type { Effect } from "@suss/behavioral-ir";
import type { CallOps, ReceiverOrigin, ValueOps } from "@suss/extractor";
import type { Caller, CallerQuestions } from "@suss/resolution";

/**
 * The facts for, in source order:
 *
 *   const client = new Redis();
 *   client.set(`user:${id}`, { ttl: 5, tags: ["a", "b"] });
 *   send(new PutCommand({ TableName: TABLE }));
 */
function source(over: Partial<FactSource> = {}): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("call", "new", "Redis");
  add("writtenValue", "new");
  add("call", "set", "client.set");
  add("readsProperty", "client.set", "client", "set");
  add("callArg", "set", "0", "tpl");
  add("callArg", "set", "1", "opts");
  add("partAt", "tpl", "0", "user:");
  add("holeAt", "tpl", "1", "id");
  add("writtenValue", "tpl");
  add("objectValue", "opts");
  add("holdsProperty", "opts", "ttl", "five");
  add("holdsProperty", "opts", "tags", "tags");
  add("writtenEntryAt", "opts", "0", "five", "value");
  add("writtenEntryAt", "opts", "1", "tags", "value");
  add("objectValue", "tags");
  add("holdsProperty", "tags", "0", "a");
  add("holdsProperty", "tags", "1", "b");
  add("writtenEntryAt", "tags", "0", "a", "value");
  add("writtenEntryAt", "tags", "1", "b", "value");
  add("call", "send", "send");
  add("callArg", "send", "0", "put");
  add("call", "put", "PutCommand");
  add("writtenValue", "put");
  add("callArg", "put", "0", "input");
  add("objectValue", "input");
  add("holdsProperty", "input", "TableName", "TABLE");
  add("writtenEntryAt", "input", "0", "TABLE", "value");

  const text: Record<string, string> = {
    "client.set": "client.set",
    Redis: "Redis",
    send: "send",
    PutCommand: "PutCommand",
  };
  const literal: Record<string, string | number> = {
    five: 5,
    a: "a",
    b: "b",
  };
  const shape: Record<string, "object" | "list"> = {
    opts: "object",
    input: "object",
    tags: "list",
  };
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => (key === "client" ? "new" : null),
    anchorCalls: (key) => (key === "client" ? ["new"] : []),
    importedFrom: (key, module) =>
      (key === "Redis" && module === "ioredis") ||
      (key === "PutCommand" && module === "@aws-sdk/lib-dynamodb"),
    importedAs: (key, module) =>
      key === "Redis" && module === "ioredis" ? ["Redis"] : [],
    shapeOf: (key) => shape[key] ?? null,
    textOf: (key) => text[key] ?? key,
    literalOf: (key) => literal[key] ?? null,
    nameOf: (key) =>
      key === "TABLE"
        ? "orders"
        : typeof literal[key] === "string"
          ? String(literal[key])
          : null,
    argOf: (key) => ({ kind: "identifier", name: key }),
    ...over,
  };
}

const opsAt = (key: string, from = source()) => {
  const ops = factCallOps(key, from);
  if (ops === null) {
    throw new Error(`no call at ${key}`);
  }
  return ops;
};

describe("factCallOps", () => {
  it("gives nothing for a key no call is stated at", () => {
    expect(factCallOps("opts", source())).toBeNull();
  });

  it("reads the method, the callee and the arguments off the call", () => {
    const set = opsAt("set");

    expect(set.method()).toBe("set");
    expect(set.calleeText()).toBe("client.set");
    expect(set.argumentCount()).toBe(2);
    expect(opsAt("send").method()).toBeNull();
  });

  it("gives each member read the adapter says a path is written through, as ops asked where its object came from", () => {
    const writes = source({
      propertyWritesOf: (path) =>
        path.join(".") === "set.ttl" ? ["client.set"] : [],
    });
    const [write, ...more] =
      opsAt("send", writes).propertyWrites?.(["set", "ttl"]) ?? [];

    expect(more).toEqual([]);
    expect(write?.method()).toBe("set");
    expect(write?.receiverIsFrom(constructedFrom("ioredis"))).toBe(true);
    expect(opsAt("send", writes).propertyWrites?.(["other"])).toEqual([]);
    expect(opsAt("send").propertyWrites?.(["set", "ttl"])).toEqual([]);
  });

  it("follows a receiver kept in a name to the construction it was written as", () => {
    const receiver = opsAt("set").receiver();

    expect(receiver?.calleeText()).toBe("Redis");
    expect(opsAt("set").receiverIsFrom(constructedFrom("ioredis"))).toBe(true);
    expect(opsAt("set").receiverIsFrom(constructedFrom("redis"))).toBe(false);
  });

  it("gives the same site for every ops over one call, so a walk can tell it came back", () => {
    expect(opsAt("set").receiver()?.site?.()).toBe("new");
    expect(opsAt("new").site?.()).toBe("new");
  });

  it("reads a receiver the construction made in place, as in `new Redis().set(k)`", () => {
    const inPlace = source();
    const db = inPlace.db as Database;
    db.add("call", ["made", "Redis"]);
    db.add("call", ["setAtOnce", "made.set"]);
    db.add("readsProperty", ["made.set", "made", "set"]);

    expect(
      opsAt("setAtOnce", inPlace).receiverIsFrom(constructedFrom("ioredis")),
    ).toBe(true);
    expect(
      opsAt("setAtOnce", inPlace).receiverIsFrom(constructedFrom("redis")),
    ).toBe(false);
  });

  it("checks a callee by the module it was imported from and the export it names", () => {
    const put = opsAt("send").argument(0);

    expect(put?.isFrom(constructedFrom("@aws-sdk/lib-dynamodb"))).toBe(true);
    expect(
      put?.isFrom(
        constructedFrom({
          from: ["@aws-sdk/lib-dynamodb"],
          named: ["GetCommand"],
        }),
      ),
    ).toBe(false);
  });

  it("reads a property of the object a construction is handed", () => {
    expect(opsAt("send").propertyAt(0, "TableName", "nothing")).toBe("orders");
    expect(opsAt("send").propertyAt(0, "Key", "nothing")).toBeNull();
  });

  it("gives the one anchor call the origin accepts", () => {
    const anchor = opsAt("set").anchorCall?.(constructedFrom("ioredis"));

    expect(anchor?.calleeText()).toBe("Redis");
    expect(opsAt("set").anchorCall?.(declaredBy("ioredis"))).toBeNull();
  });

  it("asks the adapter whether a library declared the method", () => {
    const declares = source({ declares: (call) => call === "set" });

    expect(opsAt("set", declares).receiverIsFrom(declaredBy("ioredis"))).toBe(
      true,
    );
    expect(opsAt("set", declares).receiverIsFrom(declaredBy("redis"))).toBe(
      true,
    );
  });

  it("checks what made the receiver when the adapter cannot read declarations", () => {
    expect(opsAt("set").receiverIsFrom(declaredBy("ioredis"))).toBe(true);
    expect(opsAt("set").receiverIsFrom(declaredBy("redis"))).toBe(false);
    expect(opsAt("send").isFrom(declaredBy("ioredis"))).toBe(false);
  });
});

/**
 * More facts, for:
 *
 *   aws.sqs.send(makeClient(), { [table]: true, plain: "q" }, "text");
 *   query();
 *
 * where makeClient is a project function that returns `new SQS()`.
 */
function moreSource(over: Partial<FactSource> = {}): FactSource {
  const base = source();
  const db = base.db as Database;
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("call", "sqsSend", "aws.sqs.send");
  add("readsProperty", "aws.sqs.send", "aws.sqs", "send");
  add("readsProperty", "aws.sqs", "aws", "sqs");
  add("callArg", "sqsSend", "0", "make");
  add("callArg", "sqsSend", "1", "bag");
  add("callArg", "sqsSend", "2", "str");
  add("call", "make", "makeClient");
  add("writtenValue", "make");
  add("call", "newSqs", "SQS");
  add("writtenValue", "newSqs");
  add("objectValue", "bag");
  add("holdsUnderKey", "bag", "yes");
  add("computedKeyAt", "bag", "0", "table");
  add("holdsProperty", "bag", "plain", "q");
  add("writtenEntryAt", "bag", "0", "yes", "value");
  add("writtenEntryAt", "bag", "1", "q", "value");
  add("writtenValue", "str");
  add("call", "bare", "query");
  return {
    ...base,
    db,
    textOf: (key) => key,
    literalOf: (key) =>
      ({ yes: true, q: "q", str: "text" })[key as "yes" | "q" | "str"] ?? null,
    nameOf: (key, unsettled) => {
      if (key === "table") {
        return "orders";
      }
      return unsettled === "reference" ? `{${key}}` : null;
    },
    namesOf: (key) => (key === "str" ? ["text"] : null),
    shapeOf: (key) => (key === "bag" ? "object" : base.shapeOf(key)),
    importedFrom: (key, module) =>
      (key === "aws" && module === "aws-sdk") ||
      (key === "SQS" && module === "aws-sdk"),
    returnedBy: (call) => (call === "make" ? "newSqs" : null),
    ...over,
  };
}

describe("factCallOps, at the keywords a call passes and the call its result is handed to", () => {
  /**
   *   run(text("SELECT 1").bindparams(id=x, at=y), params=z)
   *   keep(text("SELECT 2"))
   *   keep(text("SELECT 2"))
   */
  function handing(): FactSource {
    const from = source();
    const add = (relation: string, ...row: string[]) =>
      (from.db as Database).add(relation, row);
    add("call", "run", "run");
    add("call", "text1", "text");
    add("call", "bind", "text1.bindparams");
    add("readsProperty", "text1.bindparams", "text1", "bindparams");
    add("callKeywordArg", "bind", "id", "x");
    add("callKeywordArg", "bind", "at", "y");
    add("callArg", "run", "0", "bind");
    add("callKeywordArg", "run", "params", "z");
    add("call", "text2", "text");
    add("call", "keep1", "keep");
    add("call", "keep2", "keep");
    add("callArg", "keep1", "0", "text2");
    add("callArg", "keep2", "0", "text2");
    add("call", "text3", "text");
    add("call", "runNamed", "run");
    add("callKeywordArg", "runNamed", "statement", "text3");
    return from;
  }

  it("lists the keywords in the order the call writes them, and none for a call that passes none", () => {
    expect(opsAt("bind", handing()).keywordNames?.()).toEqual(["id", "at"]);
    expect(opsAt("run", handing()).keywordNames?.()).toEqual(["params"]);
    expect(opsAt("text1", handing()).keywordNames?.()).toEqual([]);
  });

  it("gives the call a result is passed to, at its position or under its keyword", () => {
    const passed = opsAt("bind", handing()).passedTo?.() ?? null;

    expect(passed?.call.calleeText()).toBe("run");
    expect(passed?.at).toBe(0);
    expect(opsAt("text3", handing()).passedTo?.()?.at).toEqual({
      keyword: "statement",
    });
    expect(opsAt("text1", handing()).passedTo?.()).toBeNull();
  });

  it("gives no call for a result two calls are said to take", () => {
    expect(opsAt("text2", handing()).passedTo?.()).toBeNull();
  });
});

describe("the parts of a string the facts write as neither a literal nor a template", () => {
  it("asks the adapter, and reads nothing when the adapter cannot say", () => {
    const evaluated = source({
      partsOf: (key) => (key === "five" ? null : ["SELECT ", " FROM t"]),
    });

    expect(factValueOps("opts", evaluated).parts()).toEqual([
      "SELECT ",
      " FROM t",
    ]);
    expect(factValueOps("five", evaluated).parts()).toBeNull();
    expect(factValueOps("opts", source()).parts()).toBeNull();
  });
});

describe("factCallOps, further", () => {
  it("reads a call with no receiver, and a member read more than one level deep", () => {
    const send = opsAt("sqsSend", moreSource());

    expect(opsAt("bare", moreSource()).receiver()).toBeNull();
    expect(send.method()).toBe("send");
    expect(send.isFrom(constructedFrom("aws-sdk"))).toBe(true);
    expect(send.receiverIsFrom(constructedFrom("aws-sdk"))).toBe(true);
    expect(send.nameAt(2, "reference")).toBe("{str}");
    expect(send.nameAt(9, "nothing")).toBeNull();
    expect(send.callee()).toBeNull();
  });

  it("reads a construction a project function returns as the argument's call", () => {
    const made = opsAt("sqsSend", moreSource()).argument(0);

    expect(made?.calleeText()).toBe("makeClient");
    expect(
      opsAt("sqsSend", moreSource()).propertyAt(1, "plain", "nothing"),
    ).toBeNull();
    expect(
      opsAt("sqsSend", moreSource()).propertyAt(2, "plain", "nothing"),
    ).toBeNull();
  });

  it("says a call to a project method was not made by a library", () => {
    const project = moreSource({ callsProjectMethod: () => true });

    expect(
      opsAt("sqsSend", project).receiverIsFrom(constructedFrom("aws-sdk")),
    ).toBe(false);
    expect(opsAt("sqsSend", project).isFrom(declaredBy("aws-sdk"))).toBe(false);
  });

  it("follows a receiver a project function made to the construction it returns", () => {
    const fromProject = moreSource({
      writtenAs: (key) => (key === "client" ? "make" : null),
      importedFrom: (key, module) => key === "SQS" && module === "aws-sdk",
    });

    expect(
      opsAt("set", fromProject).receiverIsFrom(constructedFrom("aws-sdk")),
    ).toBe(true);
    expect(
      opsAt("set", fromProject).receiverIsFrom(constructedFrom("ioredis")),
    ).toBe(false);
  });
});

describe("factCallOps, over an adapter that spells a class's own method its own way", () => {
  /** `Order.create(...)`, stated once as the class's own method and once as an instance's. */
  function classCall(over: Partial<FactSource> = {}): FactSource {
    const base = source();
    const db = base.db as Database;
    db.add("call", ["create", "Order.create"]);
    db.add("readsProperty", ["Order.create", "Order", "::create"]);
    db.add("readsProperty", ["Order.create", "Order", "create"]);
    return { ...base, db, ...over };
  }

  it("reads the plain name back from the adapter's spelling", () => {
    const plain = classCall({
      memberName: (stated) => stated.replace(/^::/, ""),
    });

    expect(opsAt("create", plain).method()).toBe("create");
  });

  it("gives no method while two spellings disagree, and leaves out one the adapter drops", () => {
    expect(opsAt("create", classCall()).method()).toBeNull();
    expect(
      opsAt(
        "create",
        classCall({
          memberName: (stated) => (stated.startsWith("::") ? null : stated),
        }),
      ).method(),
    ).toBe("create");
  });
});

/**
 * The facts for `console.log(x)`, `out.write(x)` in a helper the given
 * streams reach, and `print(x)`, over an adapter that spells `console`
 * and calls `print` with no receiver.
 */
function globals(reaching: readonly string[]): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("call", "log", "console.log");
  add("readsProperty", "console.log", "console", "log");
  add("callArg", "log", "0", "x");
  add("call", "write", "out.write");
  add("readsProperty", "out.write", "out", "write");
  add("call", "print", "print");
  return {
    ...source(),
    db,
    textOf: (key) => key,
    spellsGlobal: (key, path) => key === "console" && path === "console",
    callsGlobal: (call, path) => call === "print" && path === "print",
    globalsReaching: (key) => (key === "out" ? reaching : []),
    typeShapeOf: (key) => (key === "x" ? { type: "text" } : null),
  };
}

describe("factCallOps, at the runtime's own globals", () => {
  const STREAMS = ["process.stdout", "process.stderr"];

  it("takes a receiver spelled as a path as that path", () => {
    const log = opsAt("log", globals([]));

    expect(log.receiverGlobal?.(["console"])).toBe("console");
    expect(log.receiverIsFrom(global("console"))).toBe(true);
    expect(log.receiverGlobal?.(STREAMS)).toBeUndefined();
    expect(log.valueAt(0)?.shape?.()).toEqual({ type: "text" });
  });

  it("takes the one path the rules followed into a receiver, and none when two did", () => {
    expect(
      opsAt("write", globals(["process.stdout"])).receiverGlobal?.(STREAMS),
    ).toBe("process.stdout");
    expect(
      opsAt("write", globals(STREAMS)).receiverGlobal?.(STREAMS),
    ).toBeNull();
    expect(
      opsAt("write", globals(["process.stdout"])).receiverGlobal?.(["console"]),
    ).toBeUndefined();
  });

  it("reads a call of the global with no receiver through the adapter", () => {
    const print = opsAt("print", globals([]));

    expect(print.isFrom(global("print"))).toBe(true);
    expect(print.isFrom(global("puts"))).toBe(false);
    expect(print.receiverGlobal?.(["print"])).toBeUndefined();
    expect(opsAt("set").valueAt(0)?.shape?.()).toBeNull();
  });

  it("takes a call or a receiver written with one of the names, whatever the program binds it to", () => {
    // The program binds both names itself, so neither is the runtime's.
    const bound: FactSource = {
      ...globals([]),
      callsGlobal: () => false,
      spellsGlobal: () => false,
    };

    expect(opsAt("print", bound).isFrom(global("print"))).toBe(false);
    expect(opsAt("print", bound).isFrom(spelled("print"))).toBe(true);
    expect(opsAt("log", bound).receiverIsFrom(spelled("console"))).toBe(true);
    expect(opsAt("log", bound).receiverIsFrom(spelled("print"))).toBe(false);
  });

  it("reads the path a value is spelled as, or the one the rules followed into it", () => {
    const STREAMS = ["process.stdout", "process.stderr"];
    const log = opsAt("log", globals([]));
    const pathOf = (key: string, reaching: readonly string[]) =>
      factValueOps(key, globals(reaching)).globalPath?.(STREAMS);

    expect(
      factValueOps("console", globals([])).globalPath?.(["console", "puts"]),
    ).toBe("console");
    expect(log.valueAt(0)?.globalPath?.(["console"])).toBeUndefined();
    expect(pathOf("out", ["process.stderr"])).toBe("process.stderr");
    expect(pathOf("out", STREAMS)).toBeNull();
    expect(pathOf("out", ["console"])).toBeUndefined();
  });

  it("counts what a call passes by position as the adapter does, or as every argument", () => {
    const counted: FactSource = {
      ...globals([]),
      positionalCount: (call) => (call === "log" ? 0 : 5),
    };

    expect(opsAt("log", counted).positionalCount?.()).toBe(0);
    expect(opsAt("log", globals([])).positionalCount?.()).toBe(1);
  });
});

describe("factCallOps, where nothing settles", () => {
  it("finds no receiver construction for a bare call, or for a receiver written as nothing", () => {
    const unwritten = source({ writtenAs: () => null });

    expect(
      opsAt("bare", moreSource()).receiverIsFrom(constructedFrom("aws-sdk")),
    ).toBe(false);
    expect(opsAt("set", unwritten).receiver()).toBeNull();
    expect(
      opsAt("set", unwritten).receiverIsFrom(constructedFrom("ioredis")),
    ).toBe(false);
  });

  it("checks the export a receiver was made from when the origin lists some", () => {
    expect(
      opsAt("set").receiverIsFrom(
        constructedFrom({ from: ["ioredis"], named: ["Cluster"] }),
      ),
    ).toBe(false);
    expect(
      opsAt("set").receiverIsFrom(
        constructedFrom({ from: ["ioredis"], named: ["Redis"] }),
      ),
    ).toBe(true);
  });

  it("reads no property off an argument the call does not pass", () => {
    expect(opsAt("send").propertyAt(5, "TableName", "nothing")).toBeNull();
    expect(opsAt("send").valueAt(5)).toBeNull();
    expect(opsAt("send").argument(5)).toBeNull();
  });
});

describe("SlotsHeard", () => {
  const effectAt = (callee: string): Effect => ({
    type: "invocation",
    callee,
    args: [],
    async: false,
  });

  it("keeps the slots stated about each effect, each value as the key the ops read it at", () => {
    const heard = new SlotsHeard();
    const options = opsAt("set").valueAt(1);
    const ttl = options?.property("ttl");
    const tags = options?.property("tags");
    if (ttl == null || tags == null) {
      throw new Error("the options pass no ttl or no tags");
    }
    const set = effectAt("client.set");
    heard.listen(set, [{ slot: "field", name: "ttl", value: ttl }]);
    heard.listen(set, [{ slot: "selector", name: "tags", value: tags }]);

    expect(heard.of(set)).toEqual([
      { slot: "field", name: "ttl", key: "five" },
      { slot: "selector", name: "tags", key: "tags" },
    ]);
    expect(heard.of(effectAt("client.set"))).toEqual([]);
  });

  it("gives a value the ops did not hand out no key", () => {
    const heard = new SlotsHeard();
    const set = effectAt("client.set");
    const made: ValueOps = {
      text: () => "5",
      name: () => null,
      flag: () => null,
      entries: () => [],
      items: () => [],
      property: () => null,
      asArg: () => null,
      parts: () => null,
      holes: () => [],
    };
    heard.listen(set, [{ slot: "field", name: "ttl", value: made }]);

    expect(heard.of(set)).toEqual([{ slot: "field", name: "ttl", key: null }]);
  });
});

describe("factValueOps, of a value an encoder was handed", () => {
  it("asks the adapter what the value a name was written as encodes", () => {
    const encoding = source({
      writtenAs: (key) => (key === "line" ? "put" : null),
      encodedOf: (key) =>
        key === "put" ? { codec: "json", value: "input" } : null,
    });
    const encoded = factValueOps("line", encoding).encoded?.();

    expect(encoded?.codec).toBe("json");
    expect(encoded?.value.property("TableName")?.name("nothing")).toBe(
      "orders",
    );
    expect(factValueOps("opts", encoding).encoded?.()).toBeNull();
    expect(factValueOps("put", source()).encoded?.()).toBeNull();
  });
});

describe("factElementOps", () => {
  it("reads an element's tag and its attributes in the order they were stated", () => {
    const facts = source();
    const db = facts.db as Database;
    db.add("jsxElement", ["button", "buttonTag"]);
    db.add("jsxAttribute", ["button", "onClick", "set"]);
    db.add("jsxAttribute", ["button", "type", "tpl"]);
    const element = factElementOps("button", facts);

    expect(element.tag()).toBe("buttonTag");
    expect(
      element.attributes().map(({ name, value }) => [name, value.source?.()]),
    ).toEqual([
      ["onClick", "set"],
      ["type", "tpl"],
    ]);
    expect(factElementOps("fragment", facts).tag()).toBe("");
  });
});

describe("factValueOps, the items of a list as written", () => {
  it("gives what the adapter reads at the value, and nothing where the adapter reads none", () => {
    const listed = source({
      writtenItemsOf: (key) => (key === "tags" ? ['"a"', "...rest"] : null),
    });
    expect(factValueOps("tags", listed).writtenItems?.()).toEqual([
      '"a"',
      "...rest",
    ]);
    expect(factValueOps("opts", listed).writtenItems?.()).toBeNull();
    expect(factValueOps("tags", source()).writtenItems?.()).toBeNull();
  });
});

describe("factValueOps, further", () => {
  it("reads a computed key through the adapter, and a flag the source wrote", () => {
    const bag = opsAt("sqsSend", moreSource()).valueAt(1);
    const entries = bag?.entries("nothing") ?? [];

    expect(entries.map((entry) => entry.key)).toEqual(["orders", "plain"]);
    expect(entries[0]?.value.flag()).toBe(true);
    expect(bag?.property("plain")?.text()).toBe("q");
    expect(bag?.text()).toBeNull();
    expect(bag?.parts()).toBeNull();
  });

  it("tells a computed key from a written one by position when both entries hold the same name", () => {
    // `{ key: x, "e": x, other: x }`, with `x` keyed by its scope.
    const facts = moreSource();
    const db = facts.db as Database;
    db.add("objectValue", ["shared"]);
    db.add("holdsUnderKey", ["shared", "x"]);
    db.add("computedKeyAt", ["shared", "0", "table"]);
    db.add("holdsProperty", ["shared", "e", "x"]);
    db.add("holdsUnderKey", ["shared", "x"]);
    db.add("computedKeyAt", ["shared", "2", "table"]);
    db.add("computedKeyAt", ["shared", "2", "other"]);
    for (const position of ["0", "1", "2"]) {
      db.add("writtenEntryAt", ["shared", position, "x", "value"]);
    }
    const shared = factValueOps("shared", {
      ...facts,
      shapeOf: (key) => (key === "shared" ? "object" : facts.shapeOf(key)),
    });

    expect(shared.entries("nothing").map((entry) => entry.key)).toEqual([
      "orders",
      "e",
      null,
    ]);
    expect(shared.property("e")?.source?.()).toBe("x");
  });

  it("leaves unsettled a computed key no expression is stated for, and leaves out a value under no key", () => {
    // `{ [k]: x, y }` where the adapter states no key for either entry.
    const facts = moreSource();
    const db = facts.db as Database;
    db.add("objectValue", ["bare"]);
    db.add("holdsUnderKey", ["bare", "x"]);
    db.add("writtenEntryAt", ["bare", "0", "x", "value"]);
    db.add("writtenEntryAt", ["bare", "1", "y", "value"]);
    const bare = factValueOps("bare", {
      ...facts,
      shapeOf: (key) => (key === "bare" ? "object" : facts.shapeOf(key)),
    });

    expect(bare.entries("reference").map((entry) => entry.key)).toEqual([null]);
  });

  it("reads a string as one piece, and asks the adapter for its name and its strings", () => {
    const text = factValueOps("str", moreSource());

    expect(text.parts()).toEqual(["text"]);
    expect(text.name("reference")).toBe("{str}");
    expect(text.names?.(4)).toEqual(["text"]);
    expect(text.entries("nothing")).toEqual([]);
    expect(text.property("plain")).toBeNull();
    expect(text.flag()).toBeNull();
  });
});

describe("factValueOps", () => {
  it("reads an object entry by entry, and a list item by item", () => {
    const options = opsAt("set").valueAt(1);
    const entries = options?.entries("nothing") ?? [];

    expect(entries.map((entry) => entry.key)).toEqual(["ttl", "tags"]);
    expect(entries[0]?.value.flag()).toBe(true);
    expect(
      options
        ?.property("tags")
        ?.items()
        .map((item) => item.text()),
    ).toEqual(["a", "b"]);
    expect(options?.items()).toEqual([]);
  });

  it("reads a template as its pieces, with a part for each side of a hole", () => {
    const template = factValueOps("tpl", source());

    expect(template.parts()).toEqual(["user:", ""]);
    expect(template.interpolated?.().map((hole) => hole.asArg())).toEqual([
      { kind: "identifier", name: "id" },
    ]);
    expect(template.holes()).toEqual([null]);
  });
});

/**
 * The facts for, in source order, with `x` keyed by its name the way
 * Python and Ruby key one, so two entries share it:
 *
 *   base = { table: "drafts", id: 1 }
 *   row = { ...base, table: "orders", name: x, alias: x, ...make() }
 *   ring = { ...ring, own: 2 }
 *   put(row)
 */
function spreads(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("objectValue", "base");
  add("holdsProperty", "base", "table", "drafts");
  add("holdsProperty", "base", "id", "one");
  add("writtenEntryAt", "base", "0", "drafts", "value");
  add("writtenEntryAt", "base", "1", "one", "value");
  add("objectValue", "row");
  add("writtenEntryAt", "row", "0", "baseName", "spread");
  add("holdsProperty", "row", "table", "orders");
  add("writtenEntryAt", "row", "1", "orders", "value");
  add("holdsProperty", "row", "name", "x");
  add("holdsProperty", "row", "alias", "x");
  add("writtenEntryAt", "row", "2", "x", "value");
  add("writtenEntryAt", "row", "3", "x", "value");
  add("call", "made", "make");
  add("writtenEntryAt", "row", "4", "made", "spread");
  add("objectValue", "ring");
  add("writtenEntryAt", "ring", "0", "ringName", "spread");
  add("holdsProperty", "ring", "own", "two");
  add("writtenEntryAt", "ring", "1", "two", "value");
  add("call", "put", "put");
  add("callArg", "put", "0", "rowName");

  const written: Record<string, string> = {
    baseName: "base",
    ringName: "ring",
    rowName: "row",
  };
  const literal: Record<string, string | number> = {
    drafts: "drafts",
    orders: "orders",
    one: 1,
    two: 2,
  };
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => written[key] ?? null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: (key) => (["base", "row", "ring"].includes(key) ? "object" : null),
    textOf: (key) => key,
    literalOf: (key) => literal[key] ?? null,
    nameOf: (key) => {
      const stated = literal[key];
      return typeof stated === "string" ? stated : null;
    },
    argOf: (key) => ({ kind: "identifier", name: key }),
  };
}

describe("factValueOps over a spread", () => {
  it("puts the entries a spread unpacks in its place, a key written again keeping its place and taking the later value", () => {
    const row = factValueOps("rowName", spreads());
    const entries = row.entries("nothing");

    expect(entries.map((entry) => entry.key)).toEqual([
      "table",
      "id",
      "name",
      "alias",
    ]);
    expect(entries[0]?.value.text()).toBe("orders");
    expect(entries[1]?.value.flag()).toBe(true);
  });

  it("reads a property through a spread, the last one written winning", () => {
    const row = factValueOps("rowName", spreads());

    expect(row.property("table")?.text()).toBe("orders");
    expect(row.property("id")?.flag()).toBe(true);
    expect(row.property("alias")?.asArg()).toEqual({
      kind: "identifier",
      name: "x",
    });
    expect(row.property("missing")).toBeNull();
    expect(opsAt("put", spreads()).propertyAt(0, "table", "nothing")).toBe(
      "orders",
    );
  });

  it("says whether a spread unpacks something other than an object written out", () => {
    // `row` spreads `make()`, a call the facts do not settle on an object.
    expect(factValueOps("rowName", spreads()).spreadsUnread?.()).toBe(true);
    expect(factValueOps("ring", spreads()).spreadsUnread?.()).toBe(false);
    expect(factValueOps("base", spreads()).spreadsUnread?.()).toBe(false);
  });

  it("reads an object that spreads itself once", () => {
    const ring = factValueOps("ring", spreads());

    expect(ring.entries("nothing").map((entry) => entry.key)).toEqual(["own"]);
    expect(ring.property("own")?.flag()).toBe(true);
    expect(ring.property("missing")).toBeNull();
  });

  it("reads an object written here by its own keys, a spread and a name left out", () => {
    const row = factValueOps("row", spreads());

    expect(row.ownProperty?.("table")?.text()).toBe("orders");
    expect(row.ownProperty?.("id")).toBeNull();
    expect(factValueOps("rowName", spreads()).ownProperty?.("table")).toBe(
      null,
    );
  });

  it("reads every value as other where the adapter says nothing of its form", () => {
    expect(factValueOps("row", spreads()).form?.()).toBe("other");
    expect(
      factValueOps("row", { ...spreads(), formOf: () => "object" }).form?.(),
    ).toBe("object");
  });
});

/**
 * The facts for, with makeRow a project function returning `{ made: 1 }`:
 *
 *   toRow = (u) => ({ name: u })
 *   pick = (u) => { if (u) return { a: u }; return { b: u } }
 *   users.map(toRow); users.map(pick); users.map(String)
 *   [{ name: u } for u in users]
 *   { ...makeRow(), d: 4 }
 *   save(makeRow())
 *   send(new PutCommand({ TableName: "orders" }))
 */
function mapped(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("func", "toRow");
  add("returnsValue", "toRow", "rowObject");
  add("objectValue", "rowObject");
  add("holdsProperty", "rowObject", "name", "u");
  add("writtenEntryAt", "rowObject", "0", "u", "value");
  add("func", "pick");
  add("returnsValue", "pick", "aObject");
  add("returnsValue", "pick", "bObject");
  for (const [call, callback] of [
    ["byName", "toRowName"],
    ["byPick", "pickName"],
    ["byString", "String"],
  ] as const) {
    add("call", call, "users.map");
    add("callArg", call, "0", callback);
    add("eachElement", call, callback);
  }
  add("eachElement", "comprehension", "rowObject");
  add("objectValue", "spreading");
  add("writtenEntryAt", "spreading", "0", "makeInSpread", "spread");
  add("holdsProperty", "spreading", "d", "four");
  add("writtenEntryAt", "spreading", "1", "four", "value");
  for (const call of ["makeInSpread", "makeInPlace"]) {
    add("call", call, "makeRow");
    add("writtenValue", call);
  }
  add("objectValue", "madeObject");
  add("holdsProperty", "madeObject", "made", "one");
  add("writtenEntryAt", "madeObject", "0", "one", "value");
  add("call", "save", "save");
  add("callArg", "save", "0", "makeInPlace");
  add("call", "send", "send");
  add("callArg", "send", "0", "put");
  add("call", "put", "PutCommand");
  add("callArg", "put", "0", "input");
  add("objectValue", "input");
  add("holdsProperty", "input", "TableName", "orders");
  add("writtenEntryAt", "input", "0", "orders", "value");

  const shapes: Record<string, "object"> = {
    rowObject: "object",
    spreading: "object",
    madeObject: "object",
    input: "object",
  };
  const comesTo: Record<string, string[]> = {
    toRowName: ["toRow"],
    pickName: ["pick"],
  };
  return {
    db,
    read: () => undefined,
    writtenAs: (key) =>
      key === "makeInSpread" || key === "makeInPlace" ? "madeObject" : null,
    comesTo: (key) => comesTo[key] ?? [],
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: (key) => shapes[key] ?? null,
    textOf: (key) => key,
    literalOf: (key) => (key === "orders" ? "orders" : null),
    nameOf: (key) => names[key] ?? null,
    argOf: (key) => ({ kind: "identifier", name: key }),
  };
}

const names: Record<string, string> = { orders: "orders", one: "first" };

describe("factValueOps over a mapped list and a project call", () => {
  const keysOf = (value: ValueOps | undefined) =>
    value?.entries("nothing").map((entry) => entry.key);

  it("reads a list built by map as one item, what its callback returns", () => {
    const [item, ...more] = factValueOps("byName", mapped()).items();

    expect(more).toEqual([]);
    expect(keysOf(item)).toEqual(["name"]);
  });

  it("reads a comprehension's one item as the element it writes in place", () => {
    const [item] = factValueOps("comprehension", mapped()).items();

    expect(keysOf(item)).toEqual(["name"]);
  });

  it("reads no item for a callback with two returns, or one that comes to no function", () => {
    expect(factValueOps("byPick", mapped()).items()).toEqual([]);
    expect(factValueOps("byString", mapped()).items()).toEqual([]);
  });

  it("reads an object off what a project call returns, in place or spread", () => {
    const made = factValueOps("makeInPlace", mapped());

    expect(keysOf(made)).toEqual(["made"]);
    expect(made.property("made")?.source?.()).toBe("one");
    expect(keysOf(factValueOps("spreading", mapped()))).toEqual(["made", "d"]);
    expect(
      factCallOps("save", mapped())?.propertyAt(0, "made", "nothing"),
    ).toBe("first");
  });

  it("keeps a construction as written, so a command is read off the object it was made with", () => {
    const send = factCallOps("send", mapped());

    expect(send?.propertyAt(0, "TableName", "nothing")).toBe("orders");
    expect(factValueOps("put", mapped()).entries("nothing")).toEqual([]);
  });
});

/**
 * The facts for, with TypeScript's reference, declaration and value rows,
 * and a Ruby name bound to its value:
 *
 *   const users = db.users;   users.find(1)
 *   const again = users;      again.find(2)
 *   const client = new Client();   client.find(3)
 *   models = db.models        models.find(4)
 *   run(ledgerQuery())   where ledgerQuery returns "SELECT * FROM ledger"
 *   run(forTable())      where forTable returns `SELECT * FROM ${name}`
 */
function heldFirst(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  const callOn = (call: string, object: string, method: string) => {
    add("call", call, `${object}.${method}`);
    add("readsProperty", `${object}.${method}`, object, method);
  };
  callOn("find1", "usersRef", "find");
  add("binds", "usersRef", "usersDecl");
  add("binds", "usersDecl", "db.users");
  add("readsProperty", "db.users", "db", "users");
  callOn("find2", "againRef", "find");
  add("binds", "againRef", "againDecl");
  add("binds", "againDecl", "usersCopied");
  add("binds", "usersCopied", "usersDecl");
  callOn("find3", "clientRef", "find");
  add("binds", "clientRef", "clientDecl");
  add("binds", "clientDecl", "newClient");
  add("call", "newClient", "Client");
  callOn("find4", "models", "find");
  add("binds", "models", "db.models()");
  callOn("db.models()", "db", "models");
  add("call", "run1", "run");
  add("callArg", "run1", "0", "ledgerQuery()");
  add("call", "ledgerQuery()", "ledgerQuery");
  add("call", "run2", "run");
  add("callArg", "run2", "0", "forTable()");
  add("call", "forTable()", "forTable");
  add("partAt", "template", "0", "SELECT * FROM ");
  add("holeAt", "template", "1", "name");
  add("writtenValue", "template");

  const returned: Record<string, string> = {
    "ledgerQuery()": "ledgerText",
    "forTable()": "template",
  };
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => returned[key] ?? null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: (key) => (key === "ledgerText" ? "SELECT * FROM ledger" : null),
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
  };
}

describe("the ops over a value kept in a name or returned by a project function", () => {
  it("reads the member a name was set to through its declaration", () => {
    const member = opsAt("find1", heldFirst()).member?.() ?? null;

    expect(member?.method()).toBe("users");
    expect(member?.calleeText()).toBe("db.users");
  });

  it("follows one declaration and no further, and leaves a name set to a construction alone", () => {
    expect(opsAt("find2", heldFirst()).member?.()).toBeNull();
    expect(opsAt("find3", heldFirst()).member?.()).toBeNull();
  });

  it("reads a name set to a call made on a receiver with no arguments, which is how Ruby reads a member", () => {
    expect(opsAt("find4", heldFirst()).member?.()?.method()).toBe("models");
  });

  it("reads a statement's pieces off what a project function returns", () => {
    const ledger = opsAt("run1", heldFirst()).valueAt(0);
    const table = opsAt("run2", heldFirst()).valueAt(0);

    expect(ledger?.parts?.()).toEqual(["SELECT * FROM ledger"]);
    expect(table?.parts?.()).toEqual(["SELECT * FROM ", ""]);
    expect(table?.interpolated?.().map((hole) => hole.source?.())).toEqual([
      "name",
    ]);
  });
});

/**
 * `app.include(users.router, routerRef)` in `handler`, with both names
 * written as `APIRouter()`, a literal for no value, and calls into
 * `api_route(path)`, which returns `ns.route(path)`, `swap(a, b)`, which
 * returns `ns.route(b, a)`, and `plain()`, which returns a string.
 */
function mounting(over: Partial<FactSource> = {}): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("call", "include1", "app.include");
  add("readsProperty", "app.include", "app", "include");
  add("callArg", "include1", "0", "users.router");
  add("callArg", "include1", "1", "routerRef");
  add("readsProperty", "users.router", "usersRef", "router");
  add("call", "routerCall", "APIRouter");
  add("makesCall", "handler", "include1");
  add("call", "wrapped", "api_route");
  add("func", "api_route");
  add("paramOf", "api_route", "0", "api_route#path");
  add("returnsValue", "api_route", "inner");
  add("call", "inner", "ns.route");
  add("readsProperty", "ns.route", "ns", "route");
  add("callArg", "inner", "0", "api_route#path");
  add("call", "swapped", "swap");
  add("func", "swap");
  add("paramOf", "swap", "0", "swap#a");
  add("paramOf", "swap", "1", "swap#b");
  add("returnsValue", "swap", "inner2");
  add("call", "inner2", "ns.route");
  add("callArg", "inner2", "0", "swap#b");
  add("callArg", "inner2", "1", "swap#a");
  add("call", "plainCall", "plain");
  add("func", "plain");
  add("returnsValue", "plain", "text");
  add("writtenValue", "text");
  add("call", "unknownCall", "unknown");
  const written: Record<string, string> = {
    "users.router": "routerCall",
    routerRef: "routerCall",
  };
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => written[key] ?? null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: () => null,
    ...over,
  };
}

describe("the ops a route table reads a mounted value, a wrapper and a dropped app through", () => {
  it("reads a name or a field as the call it was written as only when asked to follow them", () => {
    const mount = opsAt("include1", mounting());
    const field = mount.valueAt(0);
    const name = mount.valueAt(1);

    expect(field?.asCall?.()).toBeNull();
    expect(field?.asCall?.({ follow: "namesAndFields" })?.site?.()).toBe(
      "routerCall",
    );
    expect(name?.asCall?.({ follow: "namesAndFields" })?.site?.()).toBe(
      "routerCall",
    );
  });

  it("follows a value through names alone when asked to, and not a name with several values", () => {
    const facts = mounting();
    for (const [name, value] of [
      ["server", "other"],
      ["other", "routerCall"],
      ["either", "routerCall"],
      ["either", "include1"],
      ["round", "round"],
    ] as const) {
      (facts.db as Database).add("binds", [name, value]);
    }
    const behind = (key: string) =>
      factValueOps(key, facts).asCall?.({ follow: "names" })?.site?.() ?? null;

    expect(behind("server")).toBe("routerCall");
    expect(behind("either")).toBeNull();
    expect(behind("round")).toBeNull();
    expect(behind("users.router")).toBeNull();
  });

  it("says which method a value is the receiver of, and which function is a constructor", () => {
    const facts = mounting();
    const db = facts.db as Database;
    db.add("selfReceiver", ["plain", "plain#self"]);
    db.add("initializes", ["Server", "plain"]);
    const self = factValueOps("plain#self", facts);

    expect(self.isReceiverOf?.(factValueOps("plain", facts))).toBe(true);
    expect(self.isReceiverOf?.(factValueOps("swap", facts))).toBe(false);
    expect(self.isReceiverOf?.({} as ValueOps)).toBe(false);
    expect(factValueOps("plain", facts).isConstructor?.()).toBe(true);
    expect(factValueOps("swap", facts).isConstructor?.()).toBe(false);
    expect(self.isConstructor?.()).toBe(false);
  });

  it("reads the literal for no value where the adapter says it is written", () => {
    const facts = mounting({ writesNothing: (key) => key === "none" });

    expect(factValueOps("none", facts).nothing?.()).toBe(true);
    expect(factValueOps("text", facts).nothing?.()).toBe(false);
    expect(factValueOps("none", mounting()).nothing?.()).toBe(false);
  });

  it("reads the call a project wrapper returns only when the wrapper passes its parameters on in order", () => {
    const facts = mounting();

    expect(opsAt("wrapped", facts).returnedCall?.()?.site?.()).toBe("inner");
    expect(opsAt("swapped", facts).returnedCall?.()).toBeNull();
    expect(opsAt("plainCall", facts).returnedCall?.()).toBeNull();
    expect(opsAt("unknownCall", facts).returnedCall?.()).toBeNull();
  });

  it("says which function writes a call, and whether the adapter says what it builds is dropped", () => {
    const owned = new Set(["include"]);
    const dropping = mounting({ dropped: (call) => call === "include1" });

    expect(opsAt("include1", mounting()).callerSite?.()).toBe("handler");
    expect(opsAt("wrapped", mounting()).callerSite?.()).toBeNull();
    expect(opsAt("include1", dropping).dropped?.(owned)).toBe(true);
    expect(opsAt("include1", mounting()).dropped?.(owned)).toBe(false);
  });
});

/**
 * The facts for a Worker's trigger handed `env`, in TypeScript's rows:
 *
 *   env.SESSIONS.get("a")
 *   const sessions = env.SESSIONS;   sessions.get("b")
 *   other.SESSIONS.get("c")
 */
function handedEnv(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  const callOn = (call: string, object: string, method: string) => {
    add("call", call, `${object}.${method}`);
    add("readsProperty", `${object}.${method}`, object, method);
  };
  add("paramOf", "fetch", "1", "envParam");
  add("handedIn", "envParam", "env");
  add("binds", "envRef", "envParam");
  add("readsProperty", "env.SESSIONS", "envRef", "SESSIONS");
  callOn("getA", "env.SESSIONS", "get");
  add("binds", "sessionsRef", "sessionsDecl");
  add("binds", "sessionsDecl", "env.SESSIONS");
  callOn("getB", "sessionsRef", "get");
  add("readsProperty", "other.SESSIONS", "otherRef", "SESSIONS");
  callOn("getC", "other.SESSIONS", "get");
  return {
    db,
    read: () => undefined,
    writtenAs: () => null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
  };
}

describe("a receiver read off an object the runtime provides", () => {
  const OFF_ENV = readOff(handedIn("env"));
  const calls = ["getA", "getB", "getC"];

  it("takes a member read off the handed-in parameter, as written or kept in a local", () => {
    expect(
      calls.map((call) => opsAt(call, handedEnv()).receiverIsFrom(OFF_ENV)),
    ).toEqual([true, true, false]);
    expect(
      calls.map((call) => opsAt(call, handedEnv()).isFrom(OFF_ENV)),
    ).toEqual([true, true, false]);
  });

  it("takes a receiver every origin in allOf accepts, and no other", () => {
    const both = allOf(OFF_ENV, readOff(handedIn("env")));
    const neither = allOf(OFF_ENV, global("process.env"));

    expect(
      calls.map((call) => opsAt(call, handedEnv()).receiverIsFrom(both)),
    ).toEqual([true, true, false]);
    expect(
      calls.map((call) => opsAt(call, handedEnv()).receiverIsFrom(neither)),
    ).toEqual([false, false, false]);
    expect(opsAt("getA", handedEnv()).isFrom(neither)).toBe(false);
  });
});

describe("the block a call is written with", () => {
  it("is the function the call states as its block, and null for a call without one", () => {
    const facts = spreads();
    const db = facts.db as Database;
    db.add("call", ["each", "items.each"]);
    db.add("callBlock", ["each", "block"]);

    expect(factCallOps("each", facts)?.block?.()?.source?.()).toBe("block");
    expect(factCallOps("put", facts)?.block?.()).toBeNull();
  });
});

/**
 * The facts Ruby states for, in source order:
 *
 *   def run
 *     group "a" do
 *       check "b", -> { cancel(1) }
 *     end
 *   end
 *
 * with `makesCall` for the method and every block around a call, and
 * `containsFn` from the method.
 */
function blocksAround(): FactSource {
  const at = (span: string) => `/f.rb:${span}`;
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("func", at("0-100"));
  add("call", at("10-90"), "group");
  add("func", at("20-90"));
  add("callBlock", at("10-90"), at("20-90"));
  add("call", at("30-80"), "check");
  add("func", at("40-80"));
  add("callArg", at("30-80"), "1", at("40-80"));
  add("call", at("50-60"), "cancel");
  for (const [body, call] of [
    ["0-100", "10-90"],
    ["0-100", "30-80"],
    ["20-90", "30-80"],
    ["0-100", "50-60"],
    ["20-90", "50-60"],
    ["40-80", "50-60"],
  ] as const) {
    add("makesCall", at(body), at(call));
  }
  for (const fn of ["20-90", "40-80"]) {
    add("containsFn", at("0-100"), at(fn));
  }
  return { ...source(), db };
}

describe("the body a call or a function is written in", () => {
  it("is the innermost of the bodies around a call, the one that starts last", () => {
    const facts = blocksAround();
    expect(factCallOps("/f.rb:50-60", facts)?.enclosingBody?.()?.site?.()).toBe(
      "/f.rb:40-80",
    );
    expect(factCallOps("/f.rb:10-90", facts)?.enclosingBody?.()?.site?.()).toBe(
      "/f.rb:0-100",
    );
  });

  it("is the body of the call a block is written with or a function is passed to, else the function it is declared in", () => {
    const facts = blocksAround();
    const bodyOf = (key: string) =>
      factValueOps(key, facts).enclosingBody?.()?.site?.() ?? null;
    expect(bodyOf("/f.rb:20-90")).toBe("/f.rb:0-100");
    expect(bodyOf("/f.rb:40-80")).toBe("/f.rb:20-90");
    expect(bodyOf("/f.rb:0-100")).toBeNull();
    expect(factValueOps("/f.rb:40-80", facts).passedTo?.()?.at).toBe(1);
    expect(factValueOps("/f.rb:20-90", facts).passedTo?.()).toBeNull();
  });
});

/**
 * The facts for, in source order:
 *
 *   hook = Hook()
 *   hook.get_client().query(sql="SELECT 1")
 *   conn = PG::Connection.new
 *   conn.exec("SELECT 2")
 */
function clients(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("call", "mk", "Hook");
  add("writtenValue", "mk");
  add("call", "gc", "hook.get_client");
  add("readsProperty", "hook.get_client", "hook", "get_client");
  add("call", "q", "gc.query");
  add("readsProperty", "gc.query", "gc", "query");
  add("callKeywordArg", "q", "sql", "stmt");
  add("writtenValue", "stmt");
  add("call", "pg", "PG::Connection.new");
  add("readsProperty", "PG::Connection.new", "PG::Connection", "new");
  add("writtenValue", "pg");
  add("call", "ex", "conn.exec");
  add("readsProperty", "conn.exec", "conn", "exec");

  const made: Record<string, string> = { hook: "mk", conn: "pg" };
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => made[key] ?? null,
    anchorCalls: () => [],
    importedFrom: (key, module) =>
      (key === "Hook" && module === "airflow") ||
      (key === "PG::Connection" && module === "PG"),
    importedAs: () => [],
    shapeOf: () => null,
    constructedClass: (callee) =>
      callee === "PG::Connection.new" ? "Connection" : null,
    textOf: (key) => key,
    literalOf: (key) => (key === "stmt" ? "SELECT 1" : null),
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
  };
}

describe("the ops over a keyword, a client a method returned and a class made by its constructor method", () => {
  const hook = constructedFrom("airflow");

  it("reads an argument passed under a keyword, and nothing under another", () => {
    const query = opsAt("q", clients());

    expect(query.keywordAt?.("sql")?.text()).toBe("SELECT 1");
    expect(query.keywordAt?.("query") ?? null).toBeNull();
  });

  it("takes a receiver a library method returned when that method was called on the origin it names", () => {
    const query = opsAt("q", clients());

    expect(query.receiverIsFrom(returnedBy("get_client", hook))).toBe(true);
    expect(query.receiverIsFrom(returnedBy("get_conn", hook))).toBe(false);
    expect(
      query.receiverIsFrom(returnedBy("get_client", constructedFrom("other"))),
    ).toBe(false);
    expect(opsAt("gc", clients()).isFrom(returnedBy("get_client", hook))).toBe(
      true,
    );
  });

  it("takes a receiver any one of several origins accepts", () => {
    const query = opsAt("q", clients());

    expect(
      query.receiverIsFrom(
        anyOf(constructedFrom("other"), returnedBy("get_client", hook)),
      ),
    ).toBe(true);
    expect(query.receiverIsFrom(anyOf(constructedFrom("other")))).toBe(false);
    expect(
      opsAt("gc", clients()).isFrom(
        anyOf(constructedFrom("other"), returnedBy("get_client", hook)),
      ),
    ).toBe(true);
  });

  it("names a construction written through the class's constructor method after the class", () => {
    const exec = opsAt("ex", clients());

    expect(
      exec.receiverIsFrom(
        constructedFrom({ from: ["PG"], named: ["Connection"] }),
      ),
    ).toBe(true);
    expect(
      exec.receiverIsFrom(constructedFrom({ from: ["PG"], named: ["new"] })),
    ).toBe(false);
  });
});

/**
 * The facts for, in source order:
 *
 *   to.dispatch("orders", body);    // `to` a parameter
 *   ledger.publish("ledger", body); // `ledger` the module, imported whole
 *   publish("ledger", body);        // `publish` imported by name
 */
function dispatches(over: Partial<FactSource> = {}): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("call", "dispatch", "to.dispatch");
  add("readsProperty", "to.dispatch", "to", "dispatch");
  add("call", "viaModule", "ledger.publish");
  add("readsProperty", "ledger.publish", "ledger", "publish");
  add("call", "bare", "publish");
  const imports: Record<string, readonly string[]> = {
    ledger: ["*"],
    publish: ["publish"],
  };
  return {
    db,
    read: () => undefined,
    writtenAs: () => null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: (key, module) =>
      module === "ledger" ? (imports[key] ?? []) : [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
    ...over,
  };
}

describe("the ops over a typed or an imported receiver", () => {
  const relay = typed({ from: ["relay"], named: ["Dispatcher"] });

  it("asks the adapter whether a receiver is declared as one of the types", () => {
    const asked: string[] = [];
    const declaring = dispatches({
      typedAs: (call, origin) => {
        asked.push(call);
        return origin.named?.includes("Dispatcher") === true;
      },
    });

    expect(opsAt("dispatch", declaring).receiverIsFrom(relay)).toBe(true);
    expect(
      opsAt("dispatch", declaring).receiverIsFrom(
        typed({ from: ["relay"], named: ["Other"] }),
      ),
    ).toBe(false);
    expect(opsAt("bare", declaring).isFrom(relay)).toBe(false);
    expect(asked).toEqual(["dispatch", "dispatch"]);
  });

  it("checks what made the receiver where the language declares no types", () => {
    expect(
      opsAt("set").receiverIsFrom(
        typed({ from: ["ioredis"], named: ["Redis"] }),
      ),
    ).toBe(true);
    expect(
      opsAt("set").receiverIsFrom(
        typed({ from: ["ioredis"], named: ["Cluster"] }),
      ),
    ).toBe(false);
  });

  it("takes a receiver or a callee the file imported under a name the origin asks for", () => {
    const ops = dispatches();

    expect(
      opsAt("viaModule", ops).receiverIsFrom(
        imported({ from: ["ledger"], named: ["*"] }),
      ),
    ).toBe(true);
    expect(
      opsAt("viaModule", ops).receiverIsFrom(
        imported({ from: ["ledger"], named: ["publish"] }),
      ),
    ).toBe(false);
    expect(
      opsAt("bare", ops).isFrom(
        imported({ from: ["ledger"], named: ["publish"] }),
      ),
    ).toBe(true);
    expect(opsAt("bare", ops).isFrom(imported({ from: ["ledger"] }))).toBe(
      true,
    );
    expect(
      opsAt("bare", ops).receiverIsFrom(imported({ from: ["ledger"] })),
    ).toBe(false);
    expect(opsAt("dispatch", ops).isFrom(imported({ from: ["ledger"] }))).toBe(
      false,
    );
  });

  it("says a call to a name has a named callee, and a method call does not", () => {
    expect(opsAt("bare", dispatches()).namedCallee?.()).toBe(true);
    expect(opsAt("viaModule", dispatches()).namedCallee?.()).toBe(false);
  });
});

/**
 * The facts for, in source order, with `L` imported as ledger's `Ledger`,
 * and `Send` a parameter that a caller passes the same import to:
 *
 *   const book = new L();
 *   book.append("entry");
 *   new Send();
 *
 * Every key the ops ask `importedAs` about goes into `asked`.
 */
function aliased(asked: string[] = []): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("call", "made", "L");
  add("writtenValue", "made");
  add("imports", "L", "ledger", "Ledger");
  add("call", "append", "book.append");
  add("readsProperty", "book.append", "book", "append");
  add("call", "relayed", "Send");
  add("binds", "Send", "relay#Send");
  add("paramOf", "relay", "0", "relay#Send");
  const imports: Record<string, readonly string[]> = {
    L: ["Ledger"],
    ns: ["*"],
    Send: ["Ledger"],
  };
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => (key === "book" ? "made" : null),
    anchorCalls: () => [],
    importedFrom: (key, module) =>
      (key === "L" || key === "Send") && module === "ledger",
    importedAs: (key, module) => {
      asked.push(key);
      return module === "ledger" ? (imports[key] ?? []) : [];
    },
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
  };
}

describe("the ops over a name imported under another name", () => {
  it("matches `named` against the export the constructor was imported as", () => {
    const ledger = (named: string) =>
      constructedFrom({ from: ["ledger"], named: [named] });

    expect(opsAt("append", aliased()).receiverIsFrom(ledger("Ledger"))).toBe(
      true,
    );
    expect(opsAt("append", aliased()).receiverIsFrom(ledger("Other"))).toBe(
      false,
    );
    expect(opsAt("made", aliased()).isFrom(ledger("Ledger"))).toBe(true);
  });

  it("gives the export a callee was imported as, and nothing for a callee no import made", () => {
    expect(opsAt("made", aliased()).calleeImportedAs?.(["ledger"])).toBe(
      "Ledger",
    );
    expect(opsAt("made", aliased()).calleeImportedAs?.(["other"])).toBeNull();
    expect(
      opsAt("append", aliased()).calleeImportedAs?.(["ledger"]),
    ).toBeNull();
  });

  it("never asks what a parameter was imported as, whatever its callers pass", () => {
    const asked: string[] = [];
    const relayed = opsAt("relayed", aliased(asked));

    expect(relayed.calleeImportedAs?.(["ledger"])).toBeNull();
    expect(
      relayed.isFrom(constructedFrom({ from: ["ledger"], named: ["Ledger"] })),
    ).toBe(false);
    expect(asked).toEqual([]);
  });
});

/**
 * The facts for, in source order, where `keep` returns its argument and
 * `factory` returns a function it writes:
 *
 *   const made = keep({ label: TITLE });
 *   const either = cond ? made : () => null;
 *   const both = cond ? made : other;
 *   const row = { ...made, own: 1 };
 *   const items = [made];
 *   factory();
 */
function members(
  reads: "every member" | "no member" = "every member",
): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("objectValue", "obj");
  add("holdsProperty", "obj", "label", "TITLE");
  add("writtenEntryAt", "obj", "0", "TITLE", "value");
  add("objectValue", "other");
  add("func", "arrow");
  add("objectValue", "row");
  add("writtenEntryAt", "row", "0", "made", "spread");
  add("holdsProperty", "row", "own", "one");
  add("writtenEntryAt", "row", "1", "one", "value");
  add("objectValue", "items");
  add("call", "factoryCall", "factory");
  add("func", "inner");

  const comesTo: Record<string, readonly string[]> = {
    made: ["obj"],
    either: ["obj", "arrow"],
    both: ["obj", "other"],
  };
  const shape: Record<string, "object" | "list"> = {
    obj: "object",
    other: "object",
    row: "object",
    items: "list",
  };
  const base: FactSource = {
    db,
    read: () => undefined,
    writtenAs: () => null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: (key) => shape[key] ?? null,
    textOf: (key) => `text of ${key}`,
    literalOf: () => null,
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
  };
  if (reads === "no member") {
    return base;
  }
  return {
    ...base,
    evaluatedOf: (key) => (key === "TITLE" ? "Orders" : null),
    comesTo: (key) => comesTo[key] ?? [],
    givesBack: (key) => (key === "factoryCall" ? "inner" : null),
    importSpecifierOf: (key) => (key === "TITLE" ? "./titles" : null),
  };
}

/** The source text of the object a value comes to, or null for none. */
const objectText = (key: string, from = members()) =>
  factValueOps(key, from).object?.()?.source?.() ?? null;

/** The source text of the function a value is, or null for none. */
const functionText = (key: string, from = members()) =>
  factValueOps(key, from).function?.()?.source?.() ?? null;

describe("the value members over the facts", () => {
  it("gives the one object a value comes to, leaving out a function it may also come to", () => {
    expect(objectText("made")).toBe("text of obj");
    expect(objectText("either")).toBe("text of obj");
    expect(objectText("obj")).toBe("text of obj");
  });

  it("gives no object for a value that comes to two, to a list, or to nothing", () => {
    expect(objectText("both")).toBeNull();
    expect(objectText("items")).toBeNull();
    expect(objectText("factoryCall")).toBeNull();
    expect(objectText("made", members("no member"))).toBeNull();
  });

  it("gives the function a value is, comes to, or a factory call gives back", () => {
    expect(functionText("arrow")).toBe("text of arrow");
    expect(functionText("either")).toBe("text of arrow");
    expect(functionText("factoryCall")).toBe("text of inner");
    expect(functionText("made")).toBeNull();
  });

  it("reads what the evaluator settles a value to and where a name was imported from, as the adapter says", () => {
    const label = factValueOps("made", members()).object?.()?.property("label");

    expect(label?.evaluated?.()).toBe("Orders");
    expect(label?.importedFrom?.()).toBe("./titles");
    expect(label?.source?.()).toBe("text of TITLE");
    expect(factValueOps("one", members()).evaluated?.()).toBeNull();
    expect(factValueOps("one", members()).importedFrom?.()).toBeNull();
  });

  it("gives nothing for a member the adapter does not read", () => {
    const bare = members("no member");

    expect(factValueOps("TITLE", bare).evaluated?.()).toBeNull();
    expect(functionText("factoryCall", bare)).toBeNull();
    expect(factValueOps("TITLE", bare).importedFrom?.()).toBeNull();
  });

  it("unpacks a spread of an object a name only comes to through a call that returns its argument", () => {
    const row = factValueOps("row", members());

    expect(row.entries("nothing").map((entry) => entry.key)).toEqual([
      "label",
      "own",
    ]);
    expect(row.property("label")?.evaluated?.()).toBe("Orders");
  });
});

/**
 * The facts for a class whose body writes, in source order, a method, a
 * dict, a name for another class and two classes, the second stated first
 * the way a walk that states each nested class before its parent's row can.
 */
function nesting(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("objectValue", "t.py:0-200");
  add("func", "t.py:10-20");
  add("holdsProperty", "t.py:0-200", "helper", "t.py:10-20");
  add("objectValue", "t.py:30-40");
  add("holdsProperty", "t.py:0-200", "TABLE", "t.py:30-40");
  add("holdsProperty", "t.py:0-200", "Alias", "t.py:45-50");
  add("objectValue", "t.py:120-180");
  add("objectValue", "t.py:60-110");
  add("holdsProperty", "t.py:0-200", "TestLast", "t.py:120-180");
  add("holdsProperty", "t.py:0-200", "TestFirst", "t.py:60-110");
  return {
    db,
    read: () => undefined,
    writtenAs: () => null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: (key) => (key === "t.py:30-40" ? "object" : null),
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
    comesTo: (key) => (key === "t.py:45-50" ? ["t.py:60-110"] : []),
  };
}

/** Two classes that extend each other, the second writing `setUp` and a class method `build`. */
function cyclic(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("objectValue", "a.py:0-100");
  add("extends", "a.py:0-100", "a.py:10-14");
  add("objectValue", "a.py:200-300");
  add("extends", "a.py:200-300", "a.py:210-214");
  add("func", "a.py:220-240");
  add("holdsProperty", "a.py:200-300", "setUp", "a.py:220-240");
  add("func", "a.py:250-270");
  add(
    "holdsProperty",
    "a.py:200-300",
    classMemberName("build"),
    "a.py:250-270",
  );
  const bases: Record<string, readonly string[]> = {
    "a.py:10-14": ["a.py:200-300"],
    "a.py:210-214": ["a.py:0-100"],
  };
  return { ...nesting(), db, comesTo: (key) => bases[key] ?? [] };
}

describe("the method a class runs, over the facts", () => {
  it("finds a method on a project base, of the kind asked for, and stops at a class it has already looked in", () => {
    const cls = factValueOps("a.py:0-100", cyclic()).asClass?.();

    expect(cls?.method("setUp", "instance")?.source?.()).toBe("a.py:220-240");
    expect(cls?.method("build", "singleton")?.source?.()).toBe("a.py:250-270");
    expect(cls?.method("build", "instance")).toBeNull();
    expect(cls?.method("tearDown", "instance")).toBeNull();
  });
});

describe("the classes a class body writes, over the facts", () => {
  it("gives each class held under a name in source order, leaving out a method, an object written out and a name for a class", () => {
    const outer = factValueOps("t.py:0-200", nesting()).asClass?.();

    expect(
      outer?.classes().map((nested) => [nested.name, nested.value.source?.()]),
    ).toEqual([
      ["TestFirst", "t.py:60-110"],
      ["TestLast", "t.py:120-180"],
    ]);
  });
});

/**
 * The facts for, in `/app/models.ts`:
 *
 *   const db = new Client();
 *   db.user.find();
 *   class Db extends Client {}
 *   const sub = new Db();
 *   sub.post.find();
 *   db.run((tx) => tx.order.find());
 *   db.run(handler);  // function handler(tx2) { tx2.item.find(); }
 *   db.run { |tx3| tx3.line.find }  // a Ruby block, with no paramOf row
 *   db.users.find  // Ruby's member read, a call with no arguments
 */
function models(
  over: Partial<FactSource> = {},
  more: readonly (readonly [string, ...string[]])[] = [],
): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  for (const [relation, ...row] of more) {
    add(relation, ...row);
  }
  const at = (name: string) => `/app/models.ts:${name}`;
  const callOn = (call: string, object: string, member: string) => {
    add("call", at(call), `${object}.${member}.find`);
    add(
      "readsProperty",
      `${object}.${member}.find`,
      `${object}.${member}`,
      "find",
    );
    add("readsProperty", `${object}.${member}`, object, member);
  };
  add("call", "new", "Client");
  add("writtenValue", "new");
  callOn("user", "db", "user");
  add("extends", "DbClass", "ClientBase");
  add("call", "newDb", "Db");
  add("writtenValue", "newDb");
  callOn("post", "sub", "post");
  add("call", "run", "db.run");
  add("readsProperty", "db.run", "db", "run");
  add("callArg", "run", "0", "arrow");
  add("func", "arrow");
  add("paramOf", "arrow", "0", "txParam");
  add("binds", "tx", "txParam");
  callOn("order", "tx", "order");
  add("call", "runByName", "db.run");
  add("callArg", "runByName", "0", "handlerRef");
  add("binds", "handlerRef", "handler");
  add("func", "handler");
  add("paramOf", "handler", "0", "tx2Param");
  add("binds", "tx2", "tx2Param");
  callOn("item", "tx2", "item");
  add("call", "runBlock", "db.run");
  add("callBlock", "runBlock", "block");
  add("func", "block");
  callOn("line", "block#tx3", "line");
  add("call", "users", "db.users");
  add("readsProperty", "db.users", "db", "users");
  add("call", at("rubyUsers"), "users.find");
  add("readsProperty", "users.find", "users", "find");
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => ({ db: "new", sub: "newDb" })[key] ?? null,
    anchorCalls: () => [],
    importedFrom: (key, module) => key === "Client" && module === "kvcache",
    importedAs: (key, module) =>
      key === "ClientBase" && module === "kvcache" ? ["Client"] : [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
    comesTo: (key) => (key === "Db" ? ["DbClass"] : []),
    parameterOf: (key) =>
      key === "block#tx3" ? { func: "block", position: 0 } : null,
    ...over,
  };
}

const CLIENT = constructedFrom({ from: ["kvcache"], named: ["Client"] });

/** Whether the client one member read along from the call is from the origin. */
function memberFrom(call: string, origin: ReceiverOrigin, from = models()) {
  return (
    opsAt(`/app/models.ts:${call}`, from).member?.()?.receiverIsFrom(origin) ??
    false
  );
}

describe("the member a call is made on, over the facts", () => {
  it("gives ops for the member read, named after the member and asking about its object", () => {
    const find = opsAt("/app/models.ts:user", models());
    const member = find.member?.() ?? null;

    expect(member?.method()).toBe("user");
    expect(member?.calleeText()).toBe("db.user");
    expect(member?.argumentCount()).toBe(0);
    expect(member?.receiverIsFrom(CLIENT)).toBe(true);
    expect(find.receiverIsFrom(CLIENT)).toBe(false);
  });

  it("gives a call with no arguments as the member, the way Ruby writes one", () => {
    const member =
      opsAt("/app/models.ts:rubyUsers", models()).member?.() ?? null;

    expect(member?.method()).toBe("users");
    expect(member?.receiverIsFrom(CLIENT)).toBe(true);
  });

  it("gives nothing for a call made on a name", () => {
    expect(opsAt("run", models()).member?.()).toBeNull();
    expect(opsAt("new", models()).member?.()).toBeNull();
  });

  it("says which file the call is in, off its key", () => {
    const call = "/app/models.ts:12-40";
    const from = models({}, [["call", call, "db.run"]]);

    expect(opsAt(call, from).file?.()).toBe("/app/models.ts");
  });
});

describe("a receiver of a class that reaches a library base, over the facts", () => {
  const BASE = inherits({ from: ["kvcache"], named: ["Client"] });

  it("reads the class the receiver was made from, up to the base it extends", () => {
    expect(memberFrom("post", BASE)).toBe(true);
    expect(memberFrom("user", BASE)).toBe(false);
    expect(
      memberFrom("post", inherits({ from: ["kvcache"], named: ["Other"] })),
    ).toBe(false);
  });

  it("reads the class the facts say the receiver is one of", () => {
    const said = models({}, [["instanceOf", "tx", "DbClass"]]);

    expect(memberFrom("order", BASE, said)).toBe(true);
    expect(memberFrom("order", BASE)).toBe(false);
  });

  it("gives up on a project base that leads back to the class it started from", () => {
    const looped = models({
      importedAs: () => [],
      comesTo: (key) =>
        key === "Db" || key === "ClientBase" ? ["DbClass"] : [],
    });

    expect(memberFrom("post", BASE, looped)).toBe(false);
  });

  it("reads nothing for a call that is made on no member read", () => {
    const made = opsAt("new", models());

    expect(made.receiverIsFrom(BASE)).toBe(false);
    expect(made.receiverIsFrom(handedBy("run", CLIENT, { parameter: 0 }))).toBe(
      false,
    );
  });

  it("asks the adapter instead, where it reads declared types", () => {
    const asked: string[] = [];
    const typedSource = models({
      typedInherits: (call, spec) => {
        asked.push(call);
        return spec.named.includes("Client");
      },
    });

    expect(memberFrom("user", BASE, typedSource)).toBe(true);
    expect(asked).toEqual(["db.user"]);
  });
});

describe("the receiver a library method hands its callback, over the facts", () => {
  const HANDED = handedBy("run", CLIENT, { parameter: 0 });

  it("reads a callback written at the call", () => {
    expect(memberFrom("order", HANDED)).toBe(true);
  });

  it("reads a callback passed by the name bound to it", () => {
    expect(memberFrom("item", HANDED)).toBe(true);
  });

  it("reads a Ruby block through the adapter's read of its variables", () => {
    expect(memberFrom("line", HANDED)).toBe(true);
  });

  it("reads nothing for another method, another parameter, or a client from elsewhere", () => {
    expect(
      memberFrom("order", handedBy("transaction", CLIENT, { parameter: 0 })),
    ).toBe(false);
    expect(memberFrom("order", handedBy("run", CLIENT, { parameter: 1 }))).toBe(
      false,
    );
    expect(
      memberFrom(
        "order",
        handedBy("run", constructedFrom("other"), { parameter: 0 }),
      ),
    ).toBe(false);
    expect(memberFrom("user", HANDED)).toBe(false);
  });

  it("asks the same of the call itself", () => {
    const tx = opsAt("/app/models.ts:order", models()).member?.() ?? null;

    expect(tx?.isFrom(HANDED)).toBe(true);
    expect(tx?.isFrom(inherits({ from: ["kvcache"], named: ["Client"] }))).toBe(
      false,
    );
  });
});

/**
 * The facts for, in source order:
 *
 *   records.update(t).set(v).where(and(
 *     eq(t.id, x), t.a.gt(1), `${t.b}`, flag ? t.c : t.d, t.e ?? 0,
 *     [t.f], { k: t.g }, t.h == y, other.i, (r) => t.j, helper(), eq(t.id, 2),
 *   ));
 *   const kept = eq(t.k, x);
 *   records.delete(t).where(kept);
 */
function builder(
  over: Partial<FactSource> = {},
  more: readonly (readonly string[])[] = [],
): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  const read = (key: string, object: string, name: string) =>
    add("readsProperty", key, object, name);
  const call = (key: string, callee: string, ...args: string[]) => {
    add("call", key, callee);
    args.forEach((arg, at) => add("callArg", key, String(at), arg));
  };
  call("update", "records.update", "t");
  read("records.update", "records", "update");
  call("set", "update.set", "v");
  read("update.set", "update", "set");
  call("where", "set.where", "cond");
  read("set.where", "set", "where");
  call(
    "cond",
    "and",
    "eq1",
    "gt",
    "tpl",
    "ternary",
    "fallback",
    "list",
    "obj",
    "cmp",
    "other.i",
    "arrow",
    "helper()",
    "eq2",
  );
  call("eq1", "eq", "t.id", "x");
  read("t.id", "t", "id");
  call("gt", "t.a.gt", "one");
  read("t.a.gt", "t.a", "gt");
  read("t.a", "t", "a");
  add("holeAt", "tpl", "0", "t.b");
  read("t.b", "t", "b");
  add("conditionalBranch", "ternary", "t.c");
  add("conditionalBranch", "ternary", "t.d");
  read("t.c", "t", "c");
  read("t.d", "t", "d");
  add("fallbackBranch", "fallback", "t.e");
  add("fallbackBranch", "fallback", "zero");
  read("t.e", "t", "e");
  add("writtenEntryAt", "list", "0", "t.f", "value");
  read("t.f", "t", "f");
  add("writtenEntryAt", "obj", "0", "t.g", "value");
  read("t.g", "t", "g");
  add("compares", "cmp", "t.h", "y");
  read("t.h", "t", "h");
  read("other.i", "other", "i");
  add("func", "arrow");
  add("returnsValue", "arrow", "t.j");
  read("t.j", "t", "j");
  call("helper()", "helper");
  call("eq2", "eq", "t.id2", "two", "t.l");
  read("t.id2", "t", "id");
  read("t.l", "t", ".l");
  call("kept", "eq", "t.k", "x");
  read("t.k", "t", "k");
  call("delete", "records.delete", "t");
  read("records.delete", "records", "delete");
  call("whereKept", "delete.where", "keptName");
  read("delete.where", "delete", "where");
  for (const [relation = "", ...row] of more) {
    add(relation, ...row);
  }
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => (key === "keptName" ? "kept" : null),
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: (key) => ({ kind: "identifier", name: key }),
    ...over,
  };
}

describe("the calls chained on a result, over the facts", () => {
  it("gives the call whose callee reads a method off this one's result, one hop at a time", () => {
    const set = opsAt("update", builder()).chainedOn?.() ?? null;

    expect(set?.method()).toBe("set");
    expect(set?.chainedOn?.()?.method()).toBe("where");
    expect(set?.chainedOn?.()?.chainedOn?.()).toBeNull();
  });
});

describe("a local that has the key of its value, over the facts", () => {
  // q = records.update(t)
  // q.set(v).where(cond)
  const from = builder({
    localOf: (key) => (key === "update" ? "q" : null),
    literalOf: () => "written",
  });

  it("isn't a call that the next one is chained on in place", () => {
    expect(opsAt("update", from).chainedOn?.()).toBeNull();
    expect(opsAt("set", from).chainedOn?.()?.method()).toBe("where");
  });

  it("is still a name where the source passes it", () => {
    const read = factValueOps("update", from);

    expect([read.source?.(), read.form?.(), read.literal?.()]).toEqual([
      "q",
      "name",
      null,
    ]);
    expect(factValueOps("t.a.gt", from).literal?.()).toBe("written");
  });

  it("has its name as an argument, and none as a part of a text", () => {
    // get(q, `${q}/${t}`)
    const facts = builder(
      {
        localOf: (key) => (key === "update" ? "q" : null),
        nameOf: (key, unsettled) =>
          unsettled === "nothing" ? null : `{${key === "update" ? "q" : key}}`,
      },
      [
        ["call", "get", "http.get"],
        ["callArg", "get", "0", "update"],
        ["callArg", "get", "1", "text"],
        ["holeAt", "text", "0", "update"],
        ["holeAt", "text", "1", "t"],
      ],
    );
    const get = opsAt("get", facts);
    const parts = get.valueAt(1)?.interpolated?.();

    expect(get.nameAt(0, "reference")).toBe("{q}");
    expect(parts?.map((part) => part.name("reference"))).toEqual([null, "{t}"]);
  });

  it("isn't a list or an object written in place", () => {
    // options = { users: 1 }
    // fields = ["users"]
    const kept = (names: Record<string, string>) =>
      builder(
        {
          localOf: (key) => names[key] ?? null,
          shapeOf: (key) => (key === "options" ? "object" : null),
          writtenItemsOf: () => ["users"],
          typeShapeOf: () => ({ type: "array", items: { type: "text" } }),
        },
        [
          ["holdsProperty", "options", "users", "one"],
          ["writtenEntryAt", "options", "0", "one", "value"],
        ],
      );
    const asked = (from: FactSource) => {
      const options = factValueOps("options", from);
      return [
        options.ownProperty?.("users")?.source?.() ?? null,
        options.writtenItems?.(),
        options.shape?.()?.type,
      ];
    };

    expect(asked(kept({}))).toEqual(["one", ["users"], "array"]);
    expect(asked(kept({ options: "options" }))).toEqual([
      null,
      null,
      "unknown",
    ]);
  });

  it("is the same object as a second name for it", () => {
    // again = q
    // q.id
    const two = builder(
      {
        localOf: (key) => (key === "update" ? "q" : null),
        writtenAs: (key) => (key === "again" ? "update" : null),
      },
      [["readsProperty", "q.id", "update", "id"]],
    );

    expect(
      factValueOps("q.id", two).readsOff?.(factValueOps("again", two)),
    ).toEqual(["id"]);
  });

  it("is the member it was set to when a call runs on it", () => {
    // store = app.store
    // store.find()
    const facts = builder(
      { localOf: (key) => (key === "app.store" ? "store" : null) },
      [
        ["call", "find", "store.find"],
        ["readsProperty", "store.find", "app.store", "find"],
        ["readsProperty", "app.store", "app", "store"],
      ],
    );
    expect(opsAt("find", facts).member?.()?.method()).toBe("store");
  });

  it("has no comparison and no property read where a local is", () => {
    // paid = t.total > zero
    const rows: [string, ...string[]][] = [
      ["comparesWith", "paid", "t.total", ">", "zero"],
      ["readsProperty", "paid", "t", "total"],
    ];
    const asked = (localOf: (key: string) => string | null) => {
      const facts = builder({ localOf }, rows);
      const paid = factValueOps("paid", facts);
      return [
        paid.comparisons?.().length,
        paid.readsOff?.(factValueOps("t", facts)),
      ];
    };

    expect(asked(() => null)).toEqual([1, ["total"]]);
    expect(asked((key) => (key === "paid" ? "paid" : null))).toEqual([0, []]);
  });
});

describe("the comparisons, the class and the receiver a query reads, over the facts", () => {
  it("reads each comparison row on the value's own key, with its operator, in the order stated", () => {
    // a < b <= c
    const db = new Database();
    db.add("comparesWith", ["cmp", "a", "<", "b"]);
    db.add("comparesWith", ["cmp", "b", "<=", "c"]);
    const from = source({ db });

    expect(
      factValueOps("cmp", from)
        .comparisons?.()
        .map((row) => [
          row.left.source?.(),
          row.operator,
          row.right.source?.(),
        ]),
    ).toEqual([
      ["a", "<", "b"],
      ["b", "<=", "c"],
    ]);
    expect(factValueOps("tpl", from).comparisons?.()).toEqual([]);
  });

  it("names a class the way the adapter does, handing it the modules whose types are no class", () => {
    const asked: [string, readonly string[]][] = [];
    const from = source({
      classNameOf: (key, notFrom) => {
        asked.push([key, notFrom]);
        return key === "Orders" ? "Orders" : null;
      },
    });

    expect(factValueOps("Orders", from).className?.(["orm"])).toBe("Orders");
    expect(factValueOps("opts", from).className?.(["orm"])).toBeNull();
    expect(asked).toEqual([
      ["Orders", ["orm"]],
      ["opts", ["orm"]],
    ]);
  });

  it("names the class the facts settle a value to when the adapter has no reading of its own", () => {
    const db = new Database();
    db.add("objectValue", ["Orders"]);
    db.add("exportsAs", ["models.py", "Orders", "Orders"]);
    const from = source({ db });

    expect(factValueOps("Orders", from).className?.([])).toBe("Orders");
    expect(factValueOps("tpl", from).className?.([])).toBeNull();
  });

  it("reads the string a class body assigns, shared or the class's own, off the class the adapter says a value names", () => {
    const db = new Database();
    db.add("holdsProperty", ["OrdersClass", "__tablename__", "ordersText"]);
    db.add("holdsProperty", ["NotesClass", "__tablename__", "notesMethod"]);
    db.add("holdsProperty", [
      "TagsClass",
      classMemberName("table"),
      "tagsText",
    ]);
    const from = source({
      db,
      classKeyOf: (key) => `${key}Class`,
      literalOf: (key) =>
        ({ ordersText: "orders", tagsText: "tags" })[key] ?? null,
    });

    expect(
      factValueOps("Orders", from).classAttribute?.("__tablename__", []),
    ).toBe("orders");
    expect(factValueOps("Tags", from).classAttribute?.("table", [])).toBe(
      "tags",
    );
    expect(
      factValueOps("Notes", from).classAttribute?.("__tablename__", []),
    ).toBeNull();
    expect(classAttributeAt("OrdersClass", "__tablename__", from)).toBe(
      "orders",
    );
  });

  it("reads the string off the class the facts settle a value to when the adapter says nothing", () => {
    const db = new Database();
    db.add("objectValue", ["Orders"]);
    db.add("exportsAs", ["models.py", "Orders", "Orders"]);
    db.add("holdsProperty", ["Orders", "__tablename__", "ordersText"]);
    const from = source({
      db,
      literalOf: (key) => (key === "ordersText" ? "orders" : null),
    });

    expect(
      factValueOps("Orders", from).classAttribute?.("__tablename__", []),
    ).toBe("orders");
    expect(
      factValueOps("tpl", from).classAttribute?.("__tablename__", []),
    ).toBeNull();
  });

  it("says whether the class a value is reaches one of the bases", () => {
    const spec = [{ from: ["lib"], named: ["Model"] }];
    const db = new Database();
    db.add("objectValue", ["Orders"]);
    db.add("exportsAs", ["models.py", "Orders", "Orders"]);
    db.add("extendsNamed", ["Orders", "lib.Model"]);
    const spells = {
      db,
      spellsBase: (written: string) => written === "lib.Model",
    };
    const settled = source(spells);
    const byAdapter = source({
      ...spells,
      classKeyOf: (key) => (key === "order" ? "Orders" : null),
    });

    expect(factValueOps("Orders", settled).classInherits?.(spec, [])).toBe(
      true,
    );
    expect(factValueOps("tpl", settled).classInherits?.(spec, [])).toBe(false);
    expect(factValueOps("order", byAdapter).classInherits?.(spec, [])).toBe(
      true,
    );
    expect(factValueOps("tpl", byAdapter).classInherits?.(spec, [])).toBe(
      false,
    );
  });

  it("reads a member written in place, and a call with no arguments as one only where the language writes members that way", () => {
    // Entry.id as a read, Entry.id as a Ruby call, Entry.find(1), and a name
    const db = new Database();
    db.add("readsProperty", ["read", "Entry", "id"]);
    db.add("call", ["bare", "bare.callee"]);
    db.add("readsProperty", ["bare.callee", "Entry", "id"]);
    db.add("call", ["passing", "passing.callee"]);
    db.add("readsProperty", ["passing.callee", "Entry", "find"]);
    db.add("callArg", ["passing", "0", "one"]);
    const asRead = (from: FactSource, key: string) => {
      const read = factValueOps(key, from).memberRead?.() ?? null;
      return read === null ? null : [read.object.source?.(), read.key];
    };
    const plain = source({ db });
    const ruby = source({ db, readsMembersAsCalls: true });

    expect(asRead(plain, "read")).toEqual(["Entry", "id"]);
    expect(asRead(plain, "bare")).toBeNull();
    expect(asRead(ruby, "bare")).toEqual(["Entry", "id"]);
    expect(asRead(ruby, "passing")).toBeNull();
    expect(asRead(ruby, "Entry")).toBeNull();
  });

  it("gives the value a method is called on as written, and none for a call that is not a method call", () => {
    expect(opsAt("set").receiverValue?.()?.source?.()).toBe("client");
    expect(opsAt("send").receiverValue?.()).toBeNull();
  });

  it("gives the calls that a later write of the name makes again", () => {
    const db = new Database();
    db.add("call", ["first", "Router"]);
    db.add("call", ["again", "Router"]);
    const facts = source({
      db,
      builtEarlier: (key) => (key === "router" ? ["first"] : []),
    });
    const earlier = (from: FactSource, key: string) =>
      factValueOps(key, from)
        .earlierCalls?.()
        .map((call) => call.site?.());

    expect(earlier(facts, "router")).toEqual(["first"]);
    expect(earlier(facts, "again")).toEqual([]);
    expect(earlier(source({ db }), "router")).toEqual([]);
  });
});

describe("the columns a condition reads, over the facts", () => {
  /** What the `where` call's condition reads off the table the first call took. */
  function columns(first: string, where: string, from = builder()) {
    const table = opsAt(first, from).valueAt(0);
    const condition = opsAt(where, from).valueAt(0);
    return table === null ? null : (condition?.readsOff?.(table) ?? null);
  }

  it("reads them through calls, a method on a column, holes, branches, entries and comparisons, each once", () => {
    expect(columns("update", "where")).toEqual([
      "id",
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
      "h",
      ".l",
    ]);
  });

  it("reads a keyword argument and a block the way it reads a positional one", () => {
    // Python passes `eq(t.id, two, t.l, key=t.m)`, and Ruby a block, `{ t.n }`.
    const from = builder({}, [
      ["callKeywordArg", "eq2", "key", "t.m"],
      ["readsProperty", "t.m", "t", "m"],
      ["callBlock", "eq2", "t.n"],
      ["readsProperty", "t.n", "t", "n"],
    ]);

    expect(columns("update", "where", from)).toEqual([
      "id",
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
      "h",
      ".l",
      "m",
      "n",
    ]);
  });

  it("goes into no function written in the condition, no helper and no name it was kept in", () => {
    expect(columns("delete", "whereKept")).toEqual([]);
  });

  it("reads a class's own spelling back as the column, and leaves out one the adapter drops", () => {
    const spelled = builder({
      memberName: (stated) =>
        stated === "h" ? null : stated.replace(/^\./, ""),
    });

    expect(columns("update", "where", spelled)).toEqual([
      "id",
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
      "l",
    ]);
  });

  /**
   * The builder's facts, with two more columns in the condition: `z` off
   * `alias`, and `q` off another name spelled `t` that is not the table.
   */
  function withAliases(settledTo: Record<string, string>): FactSource {
    return builder(
      {
        writtenAs: (key) => settledTo[key] ?? null,
        textOf: (key) => (key === "t#inner" ? "t" : key),
      },
      [
        ["readsProperty", "alias.z", "alias", "z"],
        ["callArg", "eq2", "4", "alias.z"],
        ["readsProperty", "inner.q", "t#inner", "q"],
        ["callArg", "eq2", "5", "inner.q"],
      ],
    );
  }

  const SPELLED_T = ["id", "a", "b", "c", "d", "e", "f", "g", "h", ".l"];

  it("reads off a name that settles to what the table settles to, and not off one spelled the same that settles elsewhere", () => {
    const from = withAliases({
      t: "tableCall",
      alias: "tableCall",
      "t#inner": "otherCall",
    });

    expect(columns("update", "where", from)).toEqual([...SPELLED_T, "z"]);
  });

  it("reads off a spelling only where neither side settles", () => {
    const from = withAliases({ "t#inner": "otherCall" });

    expect(columns("update", "where", from)).toEqual(SPELLED_T);
  });

  it("reads nothing off an object that cannot say how it was written", () => {
    const condition = opsAt("where", builder()).valueAt(0);
    const unspelled: ValueOps = {
      text: () => null,
      name: () => null,
      flag: () => null,
      entries: () => [],
      items: () => [],
      property: () => null,
      asArg: () => null,
      parts: () => null,
      holes: () => [],
    };

    expect(condition?.readsOff?.(unspelled)).toEqual([]);
  });
});

/**
 * The facts for a consumer, keyed the way TypeScript keys them, with the
 * spans the source order is read from:
 *
 *   for (const record of event.Records) {
 *     const text = record.body;
 *     const order = JSON.parse(text);
 *     order.seen = 1;
 *     use(order.id, order.toString(), order["kind"], order.id);
 *   }
 */
function consumer(
  over: Partial<FactSource> = {},
  more: readonly (readonly string[])[] = [],
): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  for (const [relation, ...row] of more) {
    add(relation ?? "", ...row);
  }
  add("readsProperty", "f:10-23", "event", "Records");
  add("binds", "f:40-46", "record");
  add("elementOf", "record", "f:10-23");
  add("readsProperty", "f:40-51", "f:40-46", "body");
  add("binds", "text", "f:40-51");
  add("binds", "f:70-74", "text");
  add("call", "f:60-75", "f:60-70");
  add("callArg", "f:60-75", "0", "f:70-74");
  add("binds", "order", "f:60-75");
  for (const reference of [
    "f:80-85",
    "f:100-105",
    "f:110-115",
    "f:130-135",
    "f:150-155",
  ]) {
    add("binds", reference, "order");
  }
  add("readsProperty", "f:80-90", "f:80-85", "seen");
  add("assigns", "f:80-90", "one");
  add("readsProperty", "f:100-108", "f:100-105", "id");
  add("readsProperty", "f:110-124", "f:110-115", "toString");
  add("call", "f:110-126", "f:110-124");
  add("readsProperty", "f:130-143", "f:130-135", "kind");
  add("readsProperty", "f:150-158", "f:150-155", "id");
  return {
    db,
    read: () => undefined,
    writtenAs: () => null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: () => null,
    decodedOf: (key) =>
      key === "f:60-75" ? { codec: "json", value: "f:70-74" } : null,
    ...over,
  };
}

describe("the ops a receive asks, over the facts", () => {
  it("reads what a decoder was handed, a name set to a read as that read, and the collection a loop's record comes from", () => {
    const decoded = opsAt("f:60-75", consumer()).decodes?.();
    const body = decoded?.value.read?.();
    const records = body?.object.element?.()?.read?.();

    expect(decoded?.codec).toBe("json");
    expect(body?.key).toBe("body");
    expect(records?.key).toBe("Records");
    expect(opsAt("f:110-126", consumer()).decodes?.()).toBeNull();
  });

  it("reads the keys off the decoded value through the name it is kept in, once each in source order, leaving out a write and a method", () => {
    const decoded = opsAt("f:60-75", consumer()).decodes?.();

    expect(decoded?.result.keysRead?.()).toEqual(["id", "kind"]);
  });

  it("reads the keys at the sites an adapter lists, when it lists them", () => {
    const listing = consumer({
      readSitesOf: (key) => (key === "f:60-75" ? ["f:130-143"] : []),
    });

    expect(factValueOps("f:60-75", listing).keysRead?.()).toEqual(["kind"]);
  });

  it("reads the sites the adapter's readsOff gives off the name the value is kept in, and an entry written out", () => {
    const destructured = consumer(
      { readsOff: (key) => (key === "order" ? ["f:170-180"] : []) },
      [
        ["readsProperty", "f:170-180", "order", "total"],
        ["readsEntry", "f:190-199", "order", "region"],
      ],
    );

    expect(factValueOps("f:60-75", destructured).keysRead?.()).toEqual([
      "id",
      "kind",
      "total",
      "region",
    ]);
  });

  it("orders keys read in two files by file, and keeps a site with no span where the adapter listed it", () => {
    const sites = (listed: string[]) =>
      consumer({ readSitesOf: () => listed }, [
        ["readsProperty", "g:5-9", "other", "zeta"],
        ["readsProperty", "nospan", "other", "alpha"],
      ]);

    expect(
      factValueOps("f:60-75", sites(["g:5-9", "f:130-143"])).keysRead?.(),
    ).toEqual(["kind", "zeta"]);
    expect(
      factValueOps("f:60-75", sites(["nospan", "f:130-143"])).keysRead?.(),
    ).toEqual(["alpha", "kind"]);
  });

  it("reads an entry written out as a read, as Python and Ruby state one", () => {
    const python = consumer({}, [
      ["readsEntry", "f:200-215", "f:200-206", "body"],
      ["elementOf", "f:200-206", "f:10-23"],
    ]);

    const body = factValueOps("f:200-215", python).read?.();
    expect(body?.key).toBe("body");
    expect(body?.object.element?.()?.read?.()?.key).toBe("Records");
  });

  it("asks the adapter whether a value is typed, and reads what made it where the language declares no types", () => {
    const typedRecord = typed({ from: ["aws-lambda"], named: ["SQSRecord"] });
    const declaring = consumer({
      valueTypedAs: (key, origin) =>
        key === "f:40-46" && origin.named?.includes("SQSRecord") === true,
    });
    const made = consumer(
      {
        writtenAs: (key) => (key === "made" ? "f:300-320" : null),
        importedFrom: (key, module) =>
          key === "SQSRecord" && module === "aws-lambda",
      },
      [["call", "f:300-320", "SQSRecord"]],
    );

    expect(factValueOps("f:40-46", declaring).typed?.(typedRecord)).toBe(true);
    expect(factValueOps("f:100-105", declaring).typed?.(typedRecord)).toBe(
      false,
    );
    expect(factValueOps("made", made).typed?.(typedRecord)).toBe(true);
    expect(
      factValueOps("made", made).typed?.(
        typed({ from: ["aws-lambda"], named: ["SNSRecord"] }),
      ),
    ).toBe(false);
  });

  it("gives no read, no element and no keys where nothing is stated", () => {
    const value = factValueOps("one", consumer());

    expect(value.read?.()).toBeNull();
    expect(value.element?.()).toBeNull();
    expect(value.keysRead?.()).toEqual([]);
  });
});

/**
 * The facts for a render function and the JSX it writes:
 *
 *   function render(args, { ...rest }) {
 *     <Chip label="x" {...args}>text</Chip>;
 *     <Chip {...rest} />;
 *     <Badge tone="warm" {...local} />;
 *   }
 *
 * The second parameter is also keyed as a name is in Python and Ruby,
 * where the name inside the function is the parameter itself.
 */
function rendered(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("func", "render");
  add("paramOf", "render", "0", "argsParam");
  add("paramOf", "render", "1", "restParam");
  add("jsxElement", "chipWithChild", "chipTag");
  add("jsxAttribute", "chipWithChild", "label", "x");
  add("jsxSpread", "chipWithChild", "argsName");
  add("jsxChild", "chipWithChild", "0", "text");
  add("binds", "argsName", "argsParam");
  add("jsxElement", "chipBare", "chipTag2");
  add("jsxSpread", "chipBare", "restName");
  add("binds", "restName", "restElement");
  add("restOf", "restElement", "restParam");
  add("jsxElement", "badge", "badgeTag");
  add("jsxAttribute", "badge", "tone", "warm");
  add("jsxSpread", "badge", "localName");
  add("binds", "localName", "local");
  const text: Record<string, string> = {
    chipTag: "Chip",
    chipTag2: "Chip",
    badgeTag: "Badge",
  };
  return {
    db,
    read: () => undefined,
    writtenAs: () => null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: () => null,
    textOf: (key) => text[key] ?? key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: () => null,
    elementsOf: (func) =>
      func === "render" ? ["chipWithChild", "chipBare", "badge"] : [],
  };
}

describe("the JSX a function writes and the parameter a value is, over the facts", () => {
  it("gives the elements with the tag asked for, each with its props, its spreads and whether it has children", () => {
    const facts = rendered();
    const render = factValueOps("render", facts);
    const read = (tag: string) =>
      (render.elements?.(tag) ?? []).map((element) => ({
        props: element.props(),
        spreads: element
          .spreads()
          .map((spread) => spread.parameterAt?.(render)),
        children: element.hasChildren(),
      }));

    expect(read("Chip")).toEqual([
      { props: ["label"], spreads: [0], children: true },
      { props: [], spreads: [1], children: false },
    ]);
    expect(read("Badge")).toEqual([
      { props: ["tone"], spreads: [null], children: false },
    ]);
    expect(factValueOps("argsName", facts).elements?.("Chip")).toEqual([]);
  });

  it("reads a value that is the parameter itself, and nothing at a function that is no function", () => {
    const facts = rendered();
    const render = factValueOps("render", facts);

    expect(factValueOps("restParam", facts).parameterAt?.(render)).toBe(1);
    expect(
      factValueOps("argsName", facts).parameterAt?.(
        factValueOps("local", facts),
      ),
    ).toBeNull();
    const unread: ValueOps = {
      text: () => null,
      name: () => null,
      flag: () => null,
      entries: () => [],
      items: () => [],
      property: () => null,
      asArg: () => null,
      parts: () => null,
      holes: () => [],
    };
    expect(factValueOps("argsName", facts).parameterAt?.(unread)).toBeNull();
  });

  it("names the parameter a value is, one a call can pass only by name too", () => {
    const facts = rendered();
    const db = facts.db as Database;
    db.add("paramNamed", ["render", "args", "argsParam"]);
    db.add("paramNamed", ["render", "verb", "verbParam"]);
    db.add("binds", ["verbName", "verbParam"]);
    const render = factValueOps("render", facts);

    expect(factValueOps("argsName", facts).parameterNamed?.(render)).toBe(
      "args",
    );
    expect(factValueOps("verbName", facts).parameterNamed?.(render)).toBe(
      "verb",
    );
    expect(factValueOps("verbName", facts).parameterAt?.(render)).toBeNull();
    expect(factValueOps("local", facts).parameterNamed?.(render)).toBeNull();
    expect(
      factValueOps("verbName", facts).parameterNamed?.(
        factValueOps("local", facts),
      ),
    ).toBeNull();
    const unread = { text: () => null } as unknown as ValueOps;
    expect(factValueOps("verbName", facts).parameterNamed?.(unread)).toBeNull();
  });

  it("reads a kept value as a callback's parameter, when that is all it may be", () => {
    const stated = rendered();
    const db = stated.db as Database;
    db.add("paramOf", ["callback", "0", "group"]);
    db.add("call", ["grouping", "groupCallee"]);
    db.add("callArg", ["grouping", "0", "callback"]);
    db.add("paramOf", ["named", "0", "given"]);
    db.add("paramOf", ["one", "0", "shared"]);
    db.add("paramOf", ["another", "0", "shared"]);
    const behind: Record<string, string[]> = {
      kept: ["group"],
      keptShared: ["shared"],
      keptTwice: ["group", "given"],
      keptOrBuilt: ["group"],
      keptByName: ["given"],
    };
    const facts: FactSource = {
      ...stated,
      parametersBehind: (key) => behind[key] ?? [],
      writtenAsEach: (key) => (key === "keptOrBuilt" ? ["grouping"] : []),
    };
    const read = (key: string) =>
      factValueOps(key, facts).callbackParameter?.() ?? null;

    expect(read("kept")?.at).toBe(0);
    expect(read("kept")?.fn.site?.()).toBe("callback");
    expect(read("keptShared")).toBeNull();
    expect(read("keptTwice")).toBeNull();
    expect(read("keptOrBuilt")).toBeNull();
    expect(read("keptByName")).toBeNull();
    expect(read("local")).toBeNull();
    expect(
      factValueOps("kept", stated).callbackParameter?.() ?? null,
    ).toBeNull();
  });

  it("gives no elements where the adapter states no JSX", () => {
    const { elementsOf: _, ...withoutJsx } = rendered();

    expect(factValueOps("render", withoutJsx).elements?.("Chip")).toEqual([]);
  });
});

/**
 * The facts for a file `/f.tsx`, keyed by span as TypeScript keys them,
 * with each relation's rows stated out of source order:
 *
 *   <Routes>                                         0-100
 *     <Route path="/a" path="/b" element={<A />}>   10-90, values 15, 20, 30
 *       <Route />                                    50-60
 *     </Route>
 *   </Routes>
 *   <Loose />                                        110-120
 *   const routes = [a, ...more, c];                  the list at 200-260
 *   router(routesName);
 */
function nested(): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  const at = (span: string) => `/f.tsx:${span}`;
  add("jsxParent", at("50-60"), at("10-90"));
  add("jsxParent", at("30-40"), at("10-90"));
  add("jsxParent", at("10-90"), at("0-100"));
  add("jsxAttribute", at("10-90"), "element", at("30-40"));
  add("jsxAttribute", at("10-90"), "path", at("20-23"));
  add("jsxAttribute", at("10-90"), "path", at("15-18"));
  add("writtenEntryAt", at("200-260"), "2", "c", "value");
  add("writtenEntryAt", at("200-260"), "0", "a", "value");
  add("writtenEntryAt", at("200-260"), "1", "more", "spread");
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => (key === "routesName" ? at("200-260") : null),
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: (key) => (key === at("200-260") ? "list" : null),
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: () => null,
  };
}

describe("a value evaluated with names bound", () => {
  const plain = (over: Partial<FactSource>): FactSource => ({
    ...nested(),
    nameOf: () => "as a name",
    ...over,
  });

  it("asks the adapter's bound evaluator, else its own evaluator when nothing is bound, else reads the value as a name", () => {
    const bound = new Map([["root", "users"]]);
    const evaluatedOf = () => "evaluated";

    expect(
      factValueOps(
        "x",
        plain({ evaluatedWith: () => "bound", evaluatedOf }),
      ).evaluatedWith?.(bound),
    ).toBe("bound");
    expect(
      factValueOps("x", plain({ evaluatedOf })).evaluatedWith?.(new Map()),
    ).toBe("evaluated");
    expect(
      factValueOps("x", plain({ evaluatedOf })).evaluatedWith?.(bound),
    ).toBe("as a name");
    expect(factValueOps("x", plain({})).evaluatedWith?.(new Map())).toBe(
      "as a name",
    );
  });
});

describe("a file's JSX and a list as written, over the facts", () => {
  const at = (span: string) => `/f.tsx:${span}`;
  const keyOf = (value: ValueOps | undefined) => value?.source?.();

  it("lists the elements no element written with children encloses, and the elements within each, in source order", () => {
    const module = factModuleOps("/f.tsx", nested(), {
      calls: () => [],
      elements: () => [at("110-120"), at("0-100"), at("10-90"), at("30-40")],
    });

    expect(module.elements().map(keyOf)).toEqual([at("110-120"), at("0-100")]);
    expect(
      factValueOps(at("10-90"), nested()).elementsWithin?.().map(keyOf),
    ).toEqual([at("30-40"), at("50-60")]);
  });

  it("gives an element's attributes in the order they are written, the first of each name", () => {
    const attributes = factValueOps(at("10-90"), nested()).attributes?.();

    expect(attributes?.map(({ key, value }) => [key, keyOf(value)])).toEqual([
      ["path", at("15-18")],
      ["element", at("30-40")],
    ]);
  });

  it("reads a list through a name, each entry in order and a spread marked as one, and no list for any other value", () => {
    const listed = factValueOps("routesName", nested()).listed?.();

    expect(listed?.key).toBe(at("200-260"));
    expect(
      listed?.entries.map(({ form, value }) => `${form} ${keyOf(value)}`),
    ).toEqual(["value a", "spread more", "value c"]);
    expect(factValueOps("a", nested()).listed?.()).toBeNull();
  });

  it("gives no elements and no imported names where the adapter lists none", () => {
    const module = factModuleOps("/f.tsx", nested(), { calls: () => [] });

    expect(module.elements()).toEqual([]);
    expect(module.importedNames(["react-router"]).size).toBe(0);
    expect(
      factModuleOps("/f.tsx", nested(), {
        calls: () => [],
        importedNames: () => new Map([["R", "Route"]]),
      }).importedNames(["react-router"]),
    ).toEqual(new Map([["R", "Route"]]));
  });
});

/**
 * The facts for, as Python keys them:
 *
 *   # chip.py
 *   def Chip(): ...
 *   # barrel.py
 *   from chip import Chip as Badge
 *   # use.py
 *   from barrel import Badge
 *   from missing import Gone
 *   def local(): ...
 *   loop = loop   # a name that binds back to itself
 */
function declared(extra: readonly string[][] = []): FactSource {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  for (const [relation, ...row] of extra) {
    add(relation ?? "", ...row);
  }
  add("exportsAs", "chip.py", "Chip", "chip.py:0-20");
  add("imports", "barrel.py#Badge", "chip.py", "Chip");
  add("exportsAs", "barrel.py", "Badge", "barrel.py#Badge");
  add("imports", "use.py#Badge", "barrel.py", "Badge");
  add("imports", "use.py#Gone", "missing", "Gone");
  add("binds", "use.py#local", "use.py:40-60");
  add("exportsAs", "use.py", "local", "use.py:40-60");
  add("binds", "use.py#loop", "use.py#loop");
  // ring_a.py and ring_b.py each import Ring from the other.
  add("imports", "use.py#Ring", "ring_a.py", "Ring");
  add("exportsAs", "ring_a.py", "Ring", "ring_a.py#Ring");
  add("imports", "ring_a.py#Ring", "ring_b.py", "Ring");
  add("exportsAs", "ring_b.py", "Ring", "ring_b.py#Ring");
  add("imports", "ring_b.py#Ring", "ring_a.py", "Ring");
  return {
    db,
    read: () => undefined,
    writtenAs: () => null,
    anchorCalls: () => [],
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: () => null,
    nameOf: () => null,
    argOf: () => null,
  };
}

describe("where a value is declared, over the facts", () => {
  it("follows an import through a module that imports it in turn, to the module that writes it", () => {
    const facts = declared();
    const at = (key: string) => factValueOps(key, facts).declaration?.();

    expect(at("use.py#Badge")).toEqual({ file: "chip.py", name: "Chip" });
    expect(at("use.py#local")).toEqual({ file: "use.py", name: "local" });
    expect(at("use.py#Gone")).toBeNull();
    expect(at("use.py#loop")).toBeNull();
    expect(at("use.py#Ring")).toBeNull();
  });

  it("asks the adapter instead when it reads declarations its own way", () => {
    const facts: FactSource = {
      ...declared(),
      declarationOf: (key) =>
        key === "use.py#Badge" ? { file: "elsewhere.ts", name: null } : null,
    };

    expect(factValueOps("use.py#Badge", facts).declaration?.()).toEqual({
      file: "elsewhere.ts",
      name: null,
    });
    expect(factValueOps("use.py#local", facts).declaration?.()).toBeNull();
  });

  it("reads a member off an object the module writes out where the member's value is declared, and stops at an object that reads itself", () => {
    // card.ts: export const Card = { Root: CardRoot }, with CardRoot
    // imported from root.ts; loop.ts: const loop = { self: loop.self }.
    const facts = declared([
      ["readsProperty", "use.ts#Card.Root", "use.ts#Card", "Root"],
      ["imports", "use.ts#Card", "card.ts", "Card"],
      ["exportsAs", "card.ts", "Card", "card.ts#object"],
      ["holdsProperty", "card.ts#object", "Root", "card.ts#CardRoot"],
      ["writtenEntryAt", "card.ts#object", "0", "card.ts#CardRoot", "value"],
      ["imports", "card.ts#CardRoot", "root.ts", "CardRoot"],
      ["exportsAs", "root.ts", "CardRoot", "root.ts:0-30"],
      ["readsProperty", "loop.self", "loopObject", "self"],
      ["holdsProperty", "loopObject", "self", "loop.self"],
      ["writtenEntryAt", "loopObject", "0", "loop.self", "value"],
      ["readsProperty", "use.ts#Card.Other", "use.ts#Card", "Other"],
    ]);
    const objects = new Set(["card.ts#object", "loopObject"]);
    const withObjects: FactSource = {
      ...facts,
      shapeOf: (key) => (objects.has(key) ? "object" : null),
      comesTo: (key) => (key === "use.ts#Card" ? ["card.ts#object"] : []),
    };
    const at = (key: string) => factValueOps(key, withObjects).declaration?.();

    expect(at("use.ts#Card.Root")).toEqual({
      file: "root.ts",
      name: "CardRoot",
    });
    expect(at("use.ts#Card.Other")).toBeNull();
    expect(at("loop.self")).toBeNull();
  });
});

describe("a value read as the source writes it", () => {
  /** `KEY = "K"`, then `KEY` and `"B"` passed somewhere: a name, and a string written out. */
  function written(): FactSource {
    const db = new Database();
    db.add("writtenValue", ["lit"]);
    db.add("writtenValue", ["kDecl"]);
    const literals: Record<string, string> = { lit: "B", kDecl: "K" };
    return {
      db,
      read: () => undefined,
      writtenAs: (key) => (key === "keyRef" ? "kDecl" : null),
      anchorCalls: () => [],
      importedFrom: () => false,
      importedAs: () => [],
      shapeOf: () => null,
      textOf: (key) => key,
      literalOf: (key) => literals[key] ?? null,
      nameOf: () => null,
      argOf: () => null,
    };
  }

  it("reads a literal at its own spot, where text follows a name to what it was set to", () => {
    const facts = written();
    const name = factValueOps("keyRef", facts);
    const string = factValueOps("lit", facts);
    expect([name.text(), name.literal?.()]).toEqual(["K", null]);
    expect([string.text(), string.literal?.()]).toEqual(["B", "B"]);
  });

  it("gives back the key a value was read at, and nothing for one the ops did not hand out", () => {
    const facts = written();
    expect(valueKeyOf(factValueOps("keyRef", facts))).toBe("keyRef");
    expect(valueKeyOf({} as ValueOps)).toBeNull();
  });
});

describe("what a route table asks of the facts", () => {
  it("lists each call a receiver written twice is written as, and none for a receiver that comes to one", () => {
    const twice = source({
      writtenAs: () => null,
      writtenAsEach: (key) => (key === "client" ? ["new", "put"] : []),
    });
    const shared = opsAt("set", twice);
    expect(shared.receiver()).toBeNull();
    expect(shared.receiverCalls?.().map((call) => call.site?.())).toEqual([
      "new",
      "put",
    ]);
    expect(opsAt("set").receiverCalls?.()).toEqual([]);
    expect(opsAt("send").receiverCalls?.()).toEqual([]);
    expect(
      opsAt("set", source({ writtenAs: () => null })).receiverCalls?.(),
    ).toEqual([]);
  });

  it("lists each call a name written twice is written as, and none for a name that comes to one", () => {
    const twice = source({
      writtenAs: () => null,
      writtenAsEach: (key) => (key === "client" ? ["new", "put"] : []),
    });
    const shared = factValueOps("client", twice);
    expect(shared.asCall?.({ follow: "namesAndFields" })).toBeNull();
    expect(shared.asCalls?.().map((call) => call.site?.())).toEqual([
      "new",
      "put",
    ]);
    expect(
      factValueOps("client", source({ writtenAsEach: () => ["new", "put"] }))
        .asCalls?.()
        .map((call) => call.site?.()),
    ).toEqual([]);
  });

  it("lists each call the source sets a name to, through other names, and none when one of them isn't a call", () => {
    const named = (...rows: [relation: string, ...row: string[]][]) => {
      const facts = source();
      for (const [relation, ...row] of rows) {
        (facts.db as Database).add(relation, row);
      }
      return factValueOps("router", facts)
        .callsNamed?.()
        .map((call) => call.site?.());
    };
    expect(
      named(["binds", "router", "made"], ["binds", "made", "new"]),
    ).toEqual(["new"]);
    expect(
      named(["binds", "router", "new"], ["binds", "router", "put"]),
    ).toEqual(["new", "put"]);
    expect(
      named(["binds", "router", "new"], ["binds", "router", "opts"]),
    ).toEqual([]);
    // Each name is set to the other, so neither is ever a call.
    expect(
      named(["binds", "router", "made"], ["binds", "made", "router"]),
    ).toEqual([]);
  });

  it("counts what a name may have only when the facts have each of its writes", () => {
    const calls = (writesAllStated: boolean) => {
      const facts = source();
      const db = facts.db as Database;
      db.add("mayHold", ["router", "new"]);
      db.add("mayHold", ["router", "put"]);
      if (writesAllStated) {
        db.add("writesAllStated", ["router"]);
      }
      return factValueOps("router", facts)
        .callsNamed?.()
        .map((call) => call.site?.());
    };
    expect(calls(true)).toEqual(["new", "put"]);
    expect(calls(false)).toEqual([]);
  });

  it("lists the calls that run a function, and null when a call's arguments may be elsewhere", () => {
    const callersOf = (...passes: Caller["passes"][]) => {
      const calls = ["new", "send"].flatMap((call, at): Caller[] => {
        const passed = passes[at];
        return passed === undefined
          ? []
          : [{ call, fn: "build", passes: passed, receivers: [] }];
      });
      const callers = {
        callersOf: () => new Map([["build", calls]]),
      } as unknown as CallerQuestions;
      return factValueOps("build", source({ callers }))
        .callers?.()
        ?.map((call) => call.site?.());
    };
    expect(callersOf("inPlace", "spread")).toEqual(["new", "send"]);
    expect(callersOf("inPlace", "handedOver")).toEqual(["new"]);
    expect(callersOf("inPlace", "moved")).toBeUndefined();
    expect(factValueOps("build", source()).callers?.()).toBeNull();
  });

  it("lists what a function sets its parameter to again, and nothing for a name that is no parameter", () => {
    const facts = source();
    (facts.db as Database).add("binds", ["read", "router"]);
    (facts.db as Database).add("setAgain", ["router", "put"]);
    const again = (key: string) =>
      factValueOps(key, facts)
        .setAgainTo?.()
        .map((value) => value.asCall?.()?.site?.());

    expect(again("read")).toEqual(["put"]);
    expect(again("client")).toEqual([]);
  });

  it("lists each call a function returns for a call to it, and none when it returns one", () => {
    const returning = (...calls: string[]) =>
      factValueOps(
        "send",
        source({ writtenAsEach: (key) => (key === "send" ? calls : []) }),
      )
        .asCalls?.()
        .map((call) => call.site?.());
    expect(returning("new", "put")).toEqual(["new", "put"]);
    expect(returning("new")).toEqual([]);
    expect(returning()).toEqual([]);
  });

  it("lists those calls from the call itself, and none for a call made on another", () => {
    const returning = (site: string, ...calls: string[]) =>
      opsAt(site, source({ writtenAsEach: () => calls }))
        .returnedCalls?.()
        .map((call) => call.site?.());
    expect(returning("new", "send", "put")).toEqual(["send", "put"]);
    expect(returning("new", "send")).toEqual([]);
    expect(returning("set", "send", "put")).toEqual([]);
    expect(opsAt("new").returnedCalls?.()).toEqual([]);
  });

  it("gives the module a call's function is imported from, and null where the adapter knows none", () => {
    const importing = source({ importSpecifierOf: () => "docs" });
    expect(opsAt("new", importing).calleeImportedFrom?.()).toBe("docs");
    expect(opsAt("new").calleeImportedFrom?.()).toBeNull();
  });

  it("gives each value in the collection a call returns, and nothing where the adapter settles none", () => {
    const returning = source({
      returnedItemsOf: (call) => (call === "send" ? ["a", "b"] : null),
    });
    expect(
      factValueOps("send", returning)
        .returnedItems?.()
        ?.map((item) => item.source?.()),
    ).toEqual(["a", "b"]);
    expect(factValueOps("put", returning).returnedItems?.()).toBeNull();
    expect(factValueOps("send", source()).returnedItems?.()).toBeNull();
  });

  it("says which collection a loop takes an element apart from, and nothing for a value it does not", () => {
    const db = new Database();
    db.add("elementPartOf", ["router", "pairs", "1"]);
    const facts = source({ db });
    expect(factValueOps("router", facts).elementPart?.()?.source?.()).toBe(
      "pairs",
    );
    expect(factValueOps("router", facts).element?.()).toBeNull();
    expect(factValueOps("tpl", facts).elementPart?.()).toBeNull();
  });

  it("hands the modules a file imports whole and the receivers it will read on to the adapter", () => {
    const asked: string[] = [];
    const module = factModuleOps("/f.py", source(), {
      calls: () => [],
      importedWhole: () => new Set(["fastapi"]),
      readingReceivers: (methods, of) => {
        asked.push(`${of}: ${[...methods].join(" ")}`);
      },
    });
    module.readingReceivers?.(new Set(["get"]), "decorators");
    expect(module.importedWhole?.(["fastapi"])).toEqual(new Set(["fastapi"]));
    expect(asked).toEqual(["decorators: get"]);
    const bare = factModuleOps("/f.py", source(), { calls: () => [] });
    bare.readingReceivers?.(new Set(["get"]), "calls");
    expect(bare.importedWhole?.(["fastapi"])).toEqual(new Set());
  });

  it("says what the file binds at its top level only when the adapter lists it", () => {
    const module = factModuleOps("/f.ts", source(), {
      calls: () => [],
      bindsAtTopLevel: (name) => name === "it",
    });
    expect(module.bindsAtTopLevel?.("it")).toBe(true);
    expect(module.bindsAtTopLevel?.("describe")).toBe(false);
    const bare = factModuleOps("/f.py", source(), { calls: () => [] });
    expect(bare.bindsAtTopLevel).toBeUndefined();
  });
});

describe("a request's URL and the receiver it is made on, over the facts", () => {
  /**
   * The facts for, in one file:
   *
   *   import requests
   *   from proj import util          # a project module
   *   requests.get(url)
   *   params.get("q", timeout=5)     # params = {}
   *   arg.get("q")                   # a parameter nothing settles
   *   util.get("q")
   *   s.get("/x")                    # s = requests.Session()
   *   requests.adapters.get("/x")
   *   get("/x")
   */
  function requesting(extra: readonly (readonly string[])[] = []): {
    facts: FactSource;
    urls: { key: string; site?: string; at?: unknown }[];
  } {
    const db = new Database();
    const add = (relation: string, ...row: string[]) => db.add(relation, row);
    for (const [relation = "", ...row] of extra) {
      add(relation, ...row);
    }
    add("imports", "requests", "requests", "*");
    add("imports", "util", "/proj/util.py", "util");
    add("imports", "util", "proj", "util");
    add("importsFile", "/app.py", "/proj/util.py");
    const call = (key: string, object: string) => {
      add("call", key, `${key}.callee`);
      add("readsProperty", `${key}.callee`, object, "get");
    };
    call("viaModule", "requests");
    add("callArg", "viaModule", "0", "url");
    call("viaDict", "params");
    add("callKeywordArg", "viaDict", "timeout", "five");
    call("viaParameter", "arg");
    call("viaProject", "util");
    call("viaSession", "s");
    add("call", "made", "requests.Session");
    add("readsProperty", "requests.Session", "requests", "Session");
    call("viaSubmodule", "requests.adapters");
    add("readsProperty", "requests.adapters", "requests", "adapters");
    add("call", "bare", "get");
    add("imports", "other", "other", "*");
    call("viaOtherSession", "t");
    add("call", "otherMade", "other.Session");
    add("readsProperty", "other.Session", "other", "Session");
    call("viaUnimportedSession", "u");
    add("call", "madeHere", "here.Session");
    add("readsProperty", "here.Session", "here", "Session");
    const written: Record<string, string> = {
      params: "dict",
      s: "made",
      t: "otherMade",
      u: "madeHere",
    };
    const urls: { key: string; site?: string; at?: unknown }[] = [];
    return {
      urls,
      facts: {
        db,
        read: () => undefined,
        writtenAs: (key) => written[key] ?? null,
        anchorCalls: () => [],
        importedFrom: () => {
          throw new Error("the rules were asked");
        },
        importedAs: () => {
          throw new Error("the rules were asked");
        },
        shapeOf: () => null,
        textOf: (key) => key,
        literalOf: () => null,
        nameOf: () => null,
        argOf: () => null,
        urlOf: (key, site, at) => {
          urls.push({ key, ...(site === undefined ? {} : { site }), at });
          return { path: "/orders", host: undefined };
        },
        constructionSitesOf: (call) => (call === "viaModule" ? ["c1"] : []),
      },
    };
  }

  const REQUESTS = imported({ from: ["requests"], named: ["*", "get"] });
  const SESSION = constructedFrom({ from: ["requests"], named: ["Session"] });

  function settled(call: string, origin: typeof REQUESTS | typeof SESSION) {
    return factCallOps(call, requesting().facts)?.receiverSettledFrom?.(origin);
  }

  it("hands the source the call and argument a URL was read off", () => {
    const { facts, urls } = requesting();
    const ops = factCallOps("viaModule", facts);
    ops?.valueAt(0)?.url?.("c1");
    factCallOps("viaDict", facts)?.keywordAt?.("timeout")?.url?.();
    expect(urls).toEqual([
      { key: "url", site: "c1", at: { call: "viaModule", at: 0 } },
      { key: "five", at: { call: "viaDict", at: { keyword: "timeout" } } },
    ]);
    expect(ops?.constructionSites?.()).toEqual(["c1"]);
  });

  it("asks the source what an argument says for a field, read where the call states it, and takes the field as unread when the source can't say", () => {
    const { facts } = requesting();
    const asked: { key: string; name: string | null; at?: unknown }[] = [];
    const reading = {
      ...facts,
      fieldReadingOf: (key: string, name: string | null, at?: unknown) => {
        asked.push({ key, name, at });
        return { kind: "read" as const, texts: ["POST"], orAbsent: false };
      },
    };
    expect(
      factCallOps("viaModule", reading)?.valueAt(0)?.fieldReading?.("method"),
    ).toEqual({ kind: "read", texts: ["POST"], orAbsent: false });
    expect(asked).toEqual([
      { key: "url", name: "method", at: { call: "viaModule", at: 0 } },
    ]);
    expect(
      factCallOps("viaModule", facts)?.valueAt(0)?.fieldReading?.("method"),
    ).toEqual({ kind: "unread" });
  });

  it("hands the forks of a call on from the source, and reads it again through the source that takes arms", () => {
    const { facts } = requesting();
    const met = { forks: [], reached: true, exhausted: false };
    const taken: ReadonlyMap<string, number>[] = [];
    const forking = {
      ...facts,
      forksOf: () => met,
      takingArms: (arms: ReadonlyMap<string, number>) => {
        taken.push(arms);
        return forking;
      },
    };
    const ops = factCallOps("viaModule", forking);
    const arms = new Map([["id", 1]]);

    expect(ops?.forks?.()).toBe(met);
    expect(ops?.takingArms?.(arms)?.method()).toBe(ops?.method());
    expect(taken).toEqual([arms]);
    // A source that cannot take arms reads the call as it is.
    const plain = factCallOps("viaModule", facts);
    expect(plain?.forks?.()).toBeNull();
    expect(plain?.takingArms?.(arms)).toBe(plain);
  });

  it("says where a call unpacks its arguments, and that it unpacks none when the adapter does not say", () => {
    const { facts } = requesting();
    const unpacking = {
      ...facts,
      splatsOf: () => ({ positionalFrom: 1, keywords: true }),
    };
    expect(factCallOps("viaModule", unpacking)?.splats?.()).toEqual({
      positionalFrom: 1,
      keywords: true,
    });
    expect(factCallOps("viaModule", facts)?.splats?.()).toEqual({
      positionalFrom: null,
      keywords: false,
    });
  });

  it("says which files a call runs, and that it runs none when the adapter does not say", () => {
    const { facts } = requesting();
    const run = { files: ["/app/a.rb"] };
    const running: FactSource = {
      ...facts,
      filesRunBy: (_call, bound) => (bound.get("name") === "a" ? run : null),
    };
    const ops = factCallOps("viaModule", running);
    expect(ops?.filesRun?.(new Map([["name", "a"]]))).toBe(run);
    expect(ops?.filesRun?.(new Map())).toBeNull();
    expect(
      factCallOps("viaModule", facts)?.filesRun?.(new Map([["name", "a"]])),
    ).toBeNull();
  });

  it("hands the source the reads of a host and its port, and of a string", () => {
    const asked: unknown[] = [];
    const facts: FactSource = {
      ...requesting().facts,
      hostOf: (host, port, site) => {
        asked.push({ host, port, site });
        return "api.example.com:8080";
      },
      isStringOf: (key, site, at) => {
        asked.push({ key, site, at });
        return true;
      },
    };
    const ops = factCallOps("viaModule", facts);
    const host = ops?.valueAt(0);
    const port = factCallOps("viaDict", facts)?.keywordAt?.("timeout");
    expect(host?.host?.(port ?? null, "c1")).toBe("api.example.com:8080");
    expect(host?.isString?.()).toBe(true);
    expect(asked).toEqual([
      {
        host: { key: "url", at: { call: "viaModule", at: 0 } },
        port: {
          key: "five",
          at: { call: "viaDict", at: { keyword: "timeout" } },
        },
        site: "c1",
      },
      { key: "url", site: undefined, at: { call: "viaModule", at: 0 } },
    ]);
  });

  it("reads a call as the construction the source says it was written as, under a site when asked", () => {
    const written: FactSource = {
      ...requesting().facts,
      writtenAs: (key) => (key === "viaParameter" ? "made" : null),
    };
    const value = factValueOps("viaParameter", written);
    const siteOf = (call: CallOps | null | undefined) => call?.site?.();
    expect(siteOf(value.asCall?.({ follow: "writtenAs" }))).toBe("made");
    expect(siteOf(value.asCall?.({ follow: "writtenAs", site: "c1" }))).toBe(
      "made",
    );
    expect(siteOf(value.asCall?.({ follow: "namesAndFields" }))).toBe(
      "viaParameter",
    );
    const underSite = factValueOps("viaParameter", {
      ...written,
      writtenUnder: (key, site) =>
        key === "viaParameter" && site === "c1" ? "viaSession" : null,
    });
    expect(
      siteOf(underSite.asCall?.({ follow: "writtenAs", site: "c1" })),
    ).toBe("viaSession");
  });

  it("settles a receiver an import binds by the import", () => {
    expect(settled("viaModule", REQUESTS)).toBe(true);
    expect(settled("viaModule", SESSION)).toBe(false);
  });

  it("settles a receiver written as something else as no import", () => {
    expect(settled("viaDict", REQUESTS)).toBe(false);
    expect(settled("viaDict", SESSION)).toBe(false);
  });

  it("settles a receiver written as a construction by the construction's import", () => {
    expect(settled("viaSession", SESSION)).toBe(true);
    expect(settled("viaSession", REQUESTS)).toBe(false);
  });

  it("settles a member read off a whole module by the member's name", () => {
    expect(settled("viaSubmodule", REQUESTS)).toBe(false);
    expect(
      factCallOps("viaSubmodule", requesting().facts)?.receiverSettledFrom?.(
        imported({ from: ["requests"], named: ["adapters"] }),
      ),
    ).toBe(true);
  });

  it("settles a construction of the same name from another module as no client", () => {
    expect(settled("viaOtherSession", SESSION)).toBe(false);
  });

  it("settles a parameter as from no import, without following its callers", () => {
    expect(settled("viaParameter", REQUESTS)).toBe(false);
  });

  it("leaves open a name imported from a project file", () => {
    expect(settled("viaProject", REQUESTS)).toBeUndefined();
  });

  it("settles a receiver as imported where the adapter says so and no row does", () => {
    const { facts } = requesting();
    const reading: FactSource = {
      ...facts,
      importedUnder: (key, modules) =>
        modules.includes("requests") && key === "arg" ? ["*"] : [],
    };
    expect(
      factCallOps("viaParameter", reading)?.receiverSettledFrom?.(REQUESTS),
    ).toBe(true);
    expect(settled("viaParameter", REQUESTS)).toBe(false);
    const constructing: FactSource = {
      ...facts,
      importedUnder: (key) => (key === "here" ? ["*"] : []),
    };
    expect(
      factCallOps("viaUnimportedSession", constructing)?.receiverSettledFrom?.(
        SESSION,
      ),
    ).toBe(true);
    expect(settled("viaUnimportedSession", SESSION)).toBeUndefined();
  });

  it("settles a call with no receiver, and one into a project method, as from no client", () => {
    const { facts } = requesting();
    expect(factCallOps("bare", facts)?.receiverSettledFrom?.(REQUESTS)).toBe(
      false,
    );
    const projectMethod = { ...facts, callsProjectMethod: () => true };
    expect(
      factCallOps("viaSession", projectMethod)?.receiverSettledFrom?.(SESSION),
    ).toBe(false);
  });

  it("settles the callee of a call with no receiver by its own import statement, without asking the rules", () => {
    const { facts } = requesting([
      ["imports", "fetchIt", "requests", "get"],
      ["call", "importedBare", "fetchIt"],
      ["call", "projectBare", "util"],
    ]);
    const calleeSettled = (call: string) =>
      factCallOps(call, facts)?.calleeSettledFrom?.(REQUESTS);

    expect(calleeSettled("importedBare")).toBe(true);
    expect(calleeSettled("bare")).toBe(false);
    expect(calleeSettled("projectBare")).toBeUndefined();
  });

  it("reports alwaysReturns on a function behind a value when the source provides it", () => {
    const base = builder();
    expect(factValueOps("arrow", base).alwaysReturns?.()).toBe(false);
    const withCheck = {
      ...base,
      alwaysReturns: (key: string) => key === "arrow",
    };
    expect(factValueOps("arrow", withCheck).alwaysReturns?.()).toBe(true);
    expect(factValueOps("t.j", withCheck).alwaysReturns?.()).toBe(false);
  });

  it("forwards readShape to facts.readShapeOf and falls back to null", () => {
    const { facts } = requesting();
    const shape = {
      type: "record" as const,
      properties: { id: { type: "unknown" as const } },
    };
    expect(factValueOps("arg", facts).readShape?.()).toBeNull();
    const withReads: FactSource = {
      ...facts,
      readShapeOf: (key) => (key === "arg" ? shape : null),
    };
    expect(factValueOps("arg", withReads).readShape?.()).toEqual(shape);
    expect(factValueOps("other", withReads).readShape?.()).toBeNull();
  });
});
