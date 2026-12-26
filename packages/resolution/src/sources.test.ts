// The source question over facts written by hand, so what is under test
// is the walk from a value to where it came from.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { askSources, sourceMembersOf } from "./sources.js";

function databaseOf(facts: Array<[string, ...string[]]>): Database {
  const db = new Database();
  for (const [name, ...tuple] of facts) {
    db.add(name, tuple);
  }
  return db;
}

/** `(req) => { const tenant = req.headers["x-tenant-id"]; ... tenant ... }` */
const HANDLER: Array<[string, ...string[]]> = [
  ["func", "handler"],
  ["paramOf", "handler", "0", "req"],
  ["binds", "reqRef", "req"],
  ["readsProperty", "headers", "reqRef", "headers"],
  ["readsProperty", "tenantRead", "headers", "x-tenant-id"],
  ["binds", "tenant", "tenantRead"],
  ["binds", "tenantRef", "tenant"],
];

describe("askSources", () => {
  it("ends at the handler's parameter, with the properties read off it", () => {
    const db = databaseOf(HANDLER);
    expect(askSources(db, ["tenantRef"]).get("tenantRef")).toEqual([
      {
        key: "req",
        path: ["headers", "x-tenant-id"],
        computedAt: null,
        conversions: [],
        end: { is: "parameter", of: "handler" },
      },
    ]);
  });

  it("gives both paths to a parameter that two reads lead to, whatever order the facts came in", () => {
    // `const id = flag ? req.query.id : req.body.id`
    const facts: Array<[string, ...string[]]> = [
      ["func", "handler"],
      ["paramOf", "handler", "0", "req"],
      ["readsProperty", "a.ts:50-59", "req", "query"],
      ["readsProperty", "a.ts:50-62", "a.ts:50-59", "id"],
      ["readsProperty", "a.ts:70-78", "req", "body"],
      ["readsProperty", "a.ts:70-81", "a.ts:70-78", "id"],
      ["binds", "id", "a.ts:50-62"],
      ["binds", "id", "a.ts:70-81"],
    ];
    const pathsOf = (stated: typeof facts) =>
      (askSources(databaseOf(stated), ["id"]).get("id") ?? []).map(
        ({ path }) => path,
      );
    expect(pathsOf(facts)).toEqual([
      ["body", "id"],
      ["query", "id"],
    ]);
    expect(pathsOf([...facts].reverse())).toEqual(pathsOf(facts));
  });

  it("goes through a helper's result and stops at the helper's own parameter", () => {
    const db = databaseOf([
      ...HANDLER,
      ["func", "tenantOf"],
      ["paramOf", "tenantOf", "0", "r"],
      ["binds", "rRef", "r"],
      ["readsProperty", "bodyRead", "rRef", "body"],
      ["returnsValue", "tenantOf", "bodyRead"],
      ["binds", "tenantOfRef", "tenantOf"],
      ["call", "helperCall", "tenantOfRef"],
      ["callArg", "helperCall", "0", "reqRef"],
    ]);
    expect(askSources(db, ["helperCall"]).get("helperCall")).toEqual([
      {
        key: "r",
        path: ["body"],
        computedAt: null,
        conversions: [],
        end: { is: "parameter", of: "tenantOf" },
      },
    ]);
  });

  it("stops at a helper's call when the question is which input a guard reads", () => {
    const db = databaseOf([
      ["func", "tenantOf"],
      ["paramOf", "tenantOf", "0", "r"],
      ["returnsValue", "tenantOf", "r"],
      ["binds", "tenantOfRef", "tenantOf"],
      ["call", "helperCall", "tenantOfRef"],
      ["binds", "tenant", "helperCall"],
      ["binds", "tenantRef", "tenant"],
    ]);
    expect(
      askSources(db, ["tenantRef"], undefined, "wantedInputRead").get(
        "tenantRef",
      ),
    ).toEqual([
      {
        key: "helperCall",
        path: [],
        computedAt: null,
        conversions: [],
        end: { is: "call" },
      },
    ]);
  });

  it("stops at a library call, a literal and a library import", () => {
    const db = databaseOf([
      ["call", "verifyCall", "verifyRef"],
      ["imports", "verifyRef", "jsonwebtoken", "verify"],
      ["readsProperty", "claim", "verifyCall", "tenantId"],
      ["writtenValue", "literal"],
      ["fallbackBranch", "either", "claim"],
      ["fallbackBranch", "either", "literal"],
      ["imports", "request", "flask", "request"],
      ["readsProperty", "argsRead", "request", "args"],
    ]);
    const found = askSources(db, ["either", "argsRead"]);
    expect(found.get("either")).toEqual([
      {
        key: "literal",
        path: [],
        computedAt: null,
        conversions: [],
        end: { is: "written" },
      },
      {
        key: "verifyCall",
        path: ["tenantId"],
        computedAt: null,
        conversions: [],
        end: { is: "call" },
      },
    ]);
    expect(found.get("argsRead")).toEqual([
      {
        key: "request",
        path: ["args"],
        computedAt: null,
        conversions: [],
        end: { is: "import", module: "flask", name: "request" },
      },
    ]);
  });

  it("keeps the key of an entry read at a key the source writes out", () => {
    const db = databaseOf([
      ["func", "action"],
      ["paramOf", "action", "0", "params"],
      ["readsEntry", "entry", "params", "tenant_id"],
    ]);
    expect(askSources(db, ["entry"]).get("entry")).toEqual([
      {
        key: "params",
        path: ["tenant_id"],
        computedAt: null,
        conversions: [],
        end: { is: "parameter", of: "action" },
      },
    ]);
  });

  it("says when the way to a value read an entry at a computed key", () => {
    const db = databaseOf([
      ...HANDLER,
      ["readsKeyed", "entry", "reqRef", "name"],
    ]);
    expect(askSources(db, ["entry"]).get("entry")).toEqual([
      {
        key: "req",
        path: [],
        computedAt: "entry",
        conversions: [],
        end: { is: "parameter", of: "handler" },
      },
    ]);
  });

  it("ends at a member the caller picks, before a computed read off it", () => {
    const db = databaseOf([
      ["call", "request", "clientRef"],
      ["readsKeyed", "request", "clientRef", "url"],
      ["readsProperty", "body", "request", "body"],
      ["binds", "parsed", "body"],
      ["binds", "parsedRef", "parsed"],
    ]);
    expect(
      askSources(
        db,
        ["parsedRef"],
        undefined,
        "wantedInputRead",
        (member) => member === "request",
      ).get("parsedRef"),
    ).toEqual([
      {
        key: "request",
        path: ["body"],
        computedAt: null,
        conversions: [],
        end: { is: "call" },
      },
    ]);
  });

  it("goes through the language's own conversion and says it did", () => {
    const db = databaseOf([
      ...HANDLER,
      ["call", "toNumber", "numberRef"],
      ["converts", "toNumber", "tenantRef", "Number"],
      ["binds", "id", "toNumber"],
      ["binds", "idRef", "id"],
    ]);
    expect(askSources(db, ["idRef"]).get("idRef")).toEqual([
      {
        key: "req",
        path: ["headers", "x-tenant-id"],
        computedAt: null,
        conversions: ["Number"],
        end: { is: "parameter", of: "handler" },
      },
    ]);
  });

  it("walks a member two branches reach once, and ends at a name nothing writes", () => {
    const db = databaseOf([
      ["fallbackBranch", "either", "left"],
      ["fallbackBranch", "either", "right"],
      ["binds", "left", "shared"],
      ["binds", "right", "shared"],
    ]);
    expect(askSources(db, ["either"]).get("either")).toEqual([
      {
        key: "shared",
        path: [],
        computedAt: null,
        conversions: [],
        end: { is: "other" },
      },
    ]);
  });

  it("ends at the read of a name whose write has no value the source writes out", () => {
    // total += 1; and, further down, total after an if that wrote it once more
    const db = databaseOf([
      ["binds", "/a.rb:40-45", "/a.rb:10-15="],
      ["writesUnstated", "/a.rb:10-15="],
      ["binds", "/a.rb:90-95", "/a.rb:join2"],
      ["mayHold", "/a.rb:join2", "/a.rb:70-71"],
      ["writtenValue", "/a.rb:70-71"],
      ["writesUnstated", "/a.rb:join2"],
      ["readsProperty", "/a.rb:90-101", "/a.rb:90-95", "size"],
    ]);
    const endsOf = (key: string) =>
      askSources(db, [key])
        .get(key)
        ?.map((leaf) => [leaf.key, ...leaf.path, leaf.end.is]);
    expect(endsOf("/a.rb:40-45")).toEqual([["/a.rb:40-45", "other"]]);
    expect(endsOf("/a.rb:90-101")).toEqual([["/a.rb:90-95", "size", "other"]]);
  });

  /** Where `out` can be in what the request gives back, for the values each write gives `out`. */
  const placesOf = (writes: Array<[string, ...string[]]>) =>
    askSources(
      databaseOf([
        ["call", "request", "clientRef"],
        ["binds", "out", "request"],
        ...writes,
      ]),
      ["out"],
      undefined,
      "wantedInputRead",
    )
      .get("out")
      ?.map(({ key, path }) => [key, ...path]);

  it("gives both places of `out = out.data || out`", () => {
    expect(
      placesOf([
        ["binds", "out", "either"],
        ["fallbackBranch", "either", "dataRead"],
        ["fallbackBranch", "either", "request"],
        ["readsProperty", "dataRead", "request", "data"],
      ]),
    ).toEqual([["request"], ["request", "data"]]);
  });

  it("goes round a loop that reads `out = out.next` once", () => {
    expect(
      placesOf([
        ["binds", "out", "nextRead"],
        ["readsProperty", "nextRead", "out", "next"],
      ]),
    ).toEqual([["request"], ["request", "next"]]);
  });

  it("stops telling paths apart when each step doubles them", () => {
    const steps = Array.from({ length: 30 }, (_, i) => i);
    const places = placesOf([
      ...steps.flatMap(
        (i): Array<[string, ...string[]]> => [
          ["binds", i === 0 ? "out" : `out${i}`, `read${i}`],
          ["binds", i === 0 ? "out" : `out${i}`, `out${i + 1}`],
          ["readsProperty", `read${i}`, `out${i + 1}`, `field${i}`],
        ],
      ),
      ["binds", "out30", "request"],
    ]);
    expect(places?.length).toBe(8);
  });

  it("asks nothing for no values", () => {
    expect(askSources(databaseOf(HANDLER), [])).toEqual(new Map());
  });
});

describe("sourceMembersOf", () => {
  it("gives each call the walk goes through, and not the object a property was read off", () => {
    const db = databaseOf([
      ["binds", "exported", "outerCall"],
      ["call", "outerCall", "outerRef"],
      ["imports", "outerRef", "plugins", "withOuter"],
      ["unwrapsByName", "plugins", "withOuter", "0"],
      ["callArg", "outerCall", "0", "configRef"],
      ["binds", "configRef", "configRead"],
      ["readsProperty", "configRead", "settings", "config"],
    ]);
    askSources(db, ["exported"]);

    expect(sourceMembersOf(db, "exported").sort()).toEqual([
      "configRead",
      "configRef",
      "exported",
      "outerCall",
    ]);
  });
});
