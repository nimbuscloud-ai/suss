import { afterAll, describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  JSON_MACROS,
  packProject,
  removePackProjects,
} from "./__fixtures__/packProject.js";
import { lines } from "./__fixtures__/rustProject.js";
import { rustFactSource, rustNodeAt } from "./factSource.js";
import { rustPackWords } from "./pack.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Typed } from "@suss/extractor";
import type { PackProject } from "./__fixtures__/packProject.js";

const MAIN = "src/main.rs";

afterAll(removePackProjects);

/** The key of each argument the first call to `callee` passes. */
function argumentKeys(at: PackProject, callee: string): string[] {
  const call = at.calls(MAIN, callee)[0];
  const keys: string[] = [];
  for (let position = 0; ; position += 1) {
    const key = call?.valueAt(position)?.site?.();
    if (key === undefined) {
      return keys;
    }
    keys.push(key);
  }
}

/** The JSON shape of what each call to `send` is handed, in source order. */
function shapesOf(at: PackProject): (TypeShape | null)[] {
  return at
    .calls(MAIN, "send")
    .map((call) => call.valueAt(0)?.shape?.() ?? null);
}

const typed = (importedFrom: string[], named?: string[]): Typed => ({
  origin: "typed",
  importedFrom,
  ...(named === undefined ? {} : { named }),
});

describe("the Rust fact source", () => {
  it("refuses a database no project was bound to", () => {
    expect(() => rustFactSource(new Database())).toThrow(/bindRustProject/);
  });

  it("goes from a function to the calls that run it, by its path, on a value and through a parameter", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "struct Shelf {}",
        "impl Shelf {",
        "    fn made() -> Shelf { Shelf {} }",
        "    fn count(&self, n: i32) -> i32 { n }",
        "    fn recount(&self, n: i32) -> i32 { self.count(n) }",
        "}",
        "fn passed(n: i32) -> i32 { n }",
        "fn run(each: fn(i32) -> i32) -> i32 { each(9) }",
        "fn main() {",
        "    let kept = Shelf::made();",
        "    kept.count(3);",
        "    kept.recount(4);",
        "    run(passed);",
        "}",
      ),
    });
    const functions = at.db.facts("func").map(([key]) => String(key));
    const callers = at.source.callers?.callersOf(functions);
    const listed = functions.flatMap((key) => {
      const name = /^fn (\w+)/.exec(at.source.textOf(key))?.[1];
      const calls = callers?.get(key) ?? [];
      return name === undefined
        ? []
        : [[name, calls.map(({ call }) => at.source.textOf(call))]];
    });

    expect(Object.fromEntries(listed)).toEqual({
      made: ["Shelf::made()"],
      count: ["self.count(n)", "kept.count(3)"],
      recount: ["kept.recount(4)"],
      passed: ["each(9)"],
      run: ["run(passed)"],
      main: [],
    });
  });

  it("finds a node inside a macro's tokens, and none for a key that isn't one of the project's", async () => {
    const at = await packProject(
      {
        [MAIN]: lines(
          "use serde_json::json;",
          "fn main() {",
          '    send(json!({"id": 41, "tags": ["new"]}));',
          "}",
        ),
      },
      { macros: JSON_MACROS },
    );
    const [body = ""] = argumentKeys(at, "send");
    const held = at.db.lookup("holdsProperty", 0, body).map((row) => row[2]);

    expect(held.map((key) => rustNodeAt(at.db, String(key))?.text)).toEqual([
      "41",
      '["new"]',
    ]);
    expect(rustNodeAt(at.db, "not a key")).toBeNull();
    expect(rustNodeAt(at.db, "/elsewhere.rs:0-4")).toBeNull();
    expect(rustNodeAt(at.db, `${at.path(MAIN)}:4-4`)).toBeNull();
    expect(at.source.textOf(`${at.path(MAIN)}:4-4#0`)).toBe("0");
    expect(at.source.lineOf?.("/elsewhere.rs:0-4")).toBeNull();
  });

  it("drops a member the facts state under a variant, and keeps a field", async () => {
    const at = await packProject({ [MAIN]: "fn main() {}\n" });

    expect(at.source.memberName?.("Ok::0")).toBeNull();
    expect(at.source.memberName?.("name")).toBe("name");
  });

  it("says which type a constructor's path makes, by the name its crate exports, and nothing for any other path", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "use lib::Thing as Renamed;",
        "struct Own;",
        "fn main() {",
        "    a(lib::Thing::new());",
        "    b(Renamed::default());",
        "    c(Renamed::<u8>::with_size(1));",
        "    d(Own::new());",
        "    e(lib::thing::new());",
        "    f(Renamed::open());",
        "    g(thing.new());",
        "    h(open());",
        "}",
      ),
    });
    const made = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) => {
      const [call = ""] = argumentKeys(at, name);
      const callee = String(at.db.lookup("call", 0, call)[0]?.[1]);
      return at.source.constructedClass?.(callee) ?? null;
    });

    expect(made).toEqual([
      "Thing",
      "Thing",
      "Thing",
      "Own",
      null,
      null,
      null,
      null,
    ]);
  });

  it("reads a value used through the standard library's pointers and locks as the value inside", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "use std::sync::{Arc, Mutex};",
        "use lib::Client;",
        "fn main() {",
        "    let shared = Arc::new(Mutex::new(Client::new()));",
        "    take(Arc::clone(&shared).lock().unwrap().clone());",
        "}",
      ),
    });
    const [taken = ""] = argumentKeys(at, "take");

    expect(at.source.textOf(at.source.writtenAs(taken) ?? "")).toBe(
      "Client::new()",
    );
  });

  it("reads a project's own lock() as what it returns, and keeps the lock beside it a lock", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "use std::sync::Mutex;",
        "use lib::Client;",
        "struct Door { key: u8 }",
        "impl Door {",
        "    fn lock(&self) -> Client { Client::new() }",
        "    fn ok(&self) -> u8 { lib::code() }",
        "}",
        "fn main() {",
        "    let door = Door { key: 1 };",
        "    let shared = Mutex::new(Client::open());",
        "    take(door.lock(), door.ok(), shared.lock().unwrap());",
        "}",
      ),
    });

    expect(
      argumentKeys(at, "take").map((key) => {
        const written = at.source.writtenAs(key);
        return written === null ? null : at.source.textOf(written);
      }),
    ).toEqual(["Client::new()", "lib::code()", "Client::open()"]);
  });

  it("reads through a wrapper around a call that can fail, and through a copy of it kept in a name", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "use std::sync::Arc;",
        "use lib::Client;",
        "fn main() -> Result<(), Error> {",
        "    let kept = Arc::new(Client::builder().build()?);",
        "    let copy = kept.clone();",
        "    take(copy, Arc::new(given), if a { Arc::new(Client::new()) } else { Arc::new(Client::open()) });",
        "    Ok(())",
        "}",
      ),
    });

    expect(
      argumentKeys(at, "take").map((key) => {
        const written = at.source.writtenAs(key);
        return written === null ? null : at.source.textOf(written);
      }),
    ).toEqual(["Client::builder()", null, null]);
  });

  it("reads what a builder makes as the call the builder starts with", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "use lib::{Client, ClientBuilder};",
        "fn main() {",
        "    let kept = Client::builder().timeout(5).build().unwrap();",
        "    take(kept, ClientBuilder::new(1).with(2).build(), Client::new().get(1), lib::start().build(), given.build());",
        "}",
      ),
    });

    expect(
      argumentKeys(at, "take").map((key) => {
        const written = at.source.writtenAs(key);
        return written === null ? null : at.source.textOf(written);
      }),
    ).toEqual(["Client::builder()", "ClientBuilder::new(1)", null, null, null]);
  });

  it("follows a library's own wrapper and result method only when a pack declares it", async () => {
    const files = {
      [MAIN]: lines(
        "fn main() -> Result<(), Error> {",
        '    let kept = relay::Cell::new(serde_json::to_string(&1).context("no")?);',
        "    take(kept);",
        "    Ok(())",
        "}",
      ),
    };
    const codecOf = (at: PackProject) => {
      const [taken = ""] = argumentKeys(at, "take");
      const written = at.source.writtenAs(taken) ?? taken;
      return at.source.encodedOf?.(written)?.codec ?? null;
    };
    const words = rustPackWords([
      {
        name: "relay",
        protocol: "in-process",
        returnsReceiver: ["context"],
        transparentWrappers: [
          { module: "relay::Cell", name: "new", argument: 0 },
        ],
      },
      { name: "plain", protocol: "in-process" },
    ]);

    expect(codecOf(await packProject(files))).toBeNull();
    expect(codecOf(await packProject(files, {}, words))).toBe("json");
  });

  it("reads what a method is called on out of the tuple it returns, only when a pack says at which position", async () => {
    const kept = async (words = {}, own = "") => {
      const at = await packProject(
        {
          [MAIN]: lines(
            own,
            "fn main() {",
            "    let (kept, rest) = relay::Cell::new(1).split();",
            "    take(kept);",
            "}",
          ),
        },
        {},
        words,
      );
      const [taken = ""] = argumentKeys(at, "take");
      const written = at.source.writtenAs(taken);
      return written === null ? null : at.source.textOf(written);
    };
    const words = rustPackWords([
      {
        name: "relay",
        protocol: "in-process",
        receiverInTuple: { split: 0 },
      },
    ]);

    expect(await kept()).not.toBe("relay::Cell::new(1)");
    expect(await kept(words)).toBe("relay::Cell::new(1)");
    expect(
      await kept(
        words,
        "struct Own; impl Own { fn split(self) -> (u8, u8) { (1, 2) } }",
      ),
    ).not.toBe("relay::Cell::new(1)");
  });

  it("reads literals, a closure, an object, a list and a name by their forms", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "struct Options { size: u8 }",
        "fn main() {",
        '    take("a", 2, true, |x| x, Options { size: 1 }, Ok(1), vec![1, 2], [3, 4], (5, 6), named, call());',
        "}",
      ),
    });
    const keys = argumentKeys(at, "take");

    expect(keys.map((key) => at.source.formOf?.(key))).toEqual([
      "other",
      "other",
      "other",
      "function",
      "object",
      "object",
      "other",
      "other",
      "other",
      "name",
      "other",
    ]);
    expect(keys.map((key) => at.source.literalOf(key)).slice(0, 4)).toEqual([
      "a",
      2,
      true,
      null,
    ]);
    expect(keys.map((key) => at.source.shapeOf(key)).slice(3)).toEqual([
      null,
      "object",
      "object",
      "list",
      "list",
      "list",
      null,
      null,
    ]);
    expect(
      keys.slice(5, 10).map((key) => at.source.writtenItemsOf?.(key)),
    ).toEqual([null, ["1", "2"], ["3", "4"], ["5", "6"], null]);
    expect(at.source.formOf?.("nowhere")).toBe("other");
    expect(at.source.literalOf("nowhere")).toBeNull();
  });

  it("reads an effect's arguments as a string, a number, a boolean, nothing, a call with its arguments, or the expression as written", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "fn main() {",
        '    emit("orders", 3, false, None, (), text(count), count);',
        "}",
      ),
    });

    expect(argumentKeys(at, "emit").map((key) => at.source.argOf(key))).toEqual(
      [
        { kind: "string", value: "orders" },
        { kind: "number", value: 3 },
        { kind: "boolean", value: false },
        { kind: "null" },
        { kind: "null" },
        {
          kind: "call",
          callee: "text",
          args: [{ kind: "identifier", name: "count" }],
        },
        { kind: "identifier", name: "count" },
      ],
    );
    expect(at.source.argOf("gone#0")).toEqual({
      kind: "identifier",
      name: "0",
    });
  });

  it("says which constant an argument's text came from when that has the name of a secret", async () => {
    const at = await packProject({
      [MAIN]: lines(
        'const API_TOKEN: &str = "made-up-value";',
        'const QUEUE: &str = "orders";',
        "fn main() {",
        '    login(API_TOKEN, QUEUE, "made-up-value");',
        "}",
      ),
    });

    expect(
      argumentKeys(at, "login").map((key) => at.source.argOf(key)),
    ).toEqual([
      { kind: "string", value: "made-up-value", secrets: ["made-up-value"] },
      { kind: "string", value: "orders" },
      { kind: "string", value: "made-up-value" },
    ]);
  });

  it("gives a name for a value that doesn't settle only when asked for the reference", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "struct S { table: String }",
        "impl S {",
        "    fn read(&self) {",
        '        take("orders", self.table, table_of(1));',
        "    }",
        "}",
      ),
    });
    const keys = argumentKeys(at, "take");

    expect(keys.map((key) => at.source.nameOf(key, "reference"))).toEqual([
      "orders",
      "{self.table}",
      null,
    ]);
    expect(keys.map((key) => at.source.nameOf(key, "nothing"))).toEqual([
      "orders",
      null,
      null,
    ]);
  });

  it("matches a receiver and a value by the type they are declared as, through a reference and an Arc", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "use std::sync::Arc;",
        "use lib::Client;",
        "fn main(client: &Client, shared: Arc<Client>, other: Other) {",
        "    client.send(client);",
        "    shared.send(shared);",
        "    other.send(other);",
        "    bare();",
        "}",
      ),
    });
    const calls = at
      .module(MAIN)
      .calls("file")
      .map((call) => call.site?.() ?? "");
    const client = typed(["lib"], ["Client"]);

    expect(calls.map((call) => at.source.typedAs?.(call, client))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(calls.map((call) => at.source.declares?.(call, "lib"))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    const [value = ""] = argumentKeys(at, "client.send");
    expect(at.source.valueTypedAs?.(value, client)).toBe(true);
    expect(at.source.declaredTypeOf(value)?.text).toBe("&Client");
    const [untyped = ""] = calls;
    expect(at.source.declaredTypeOf(untyped)).toBeNull();
  });

  it("spells a name by its full path, and a macro with its bang", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "use std::env;",
        "fn main() {",
        '    env::var("PORT");',
        '    std::env::var("HOST");',
        "    own();",
        '    println!("up");',
        "}",
        "fn own() {}",
      ),
    });
    const calls = at.module(MAIN).calls("file");
    const callsVar = calls.map((call) =>
      at.source.callsGlobal?.(call.site?.() ?? "", "std::env::var"),
    );

    expect(callsVar).toEqual([true, true, false, false]);
    expect(at.source.callsGlobal?.(calls[3]?.site?.() ?? "", "println!")).toBe(
      true,
    );
    const callee = at.db.lookup("call", 0, calls[0]?.site?.() ?? "")[0]?.[1];
    expect(at.source.spellsGlobal?.(String(callee), "std::env::var")).toBe(
      true,
    );
    expect(at.source.callsGlobal?.("nowhere", "std::env::var")).toBe(false);
  });

  it("evaluates a value, a field of one, a URL and the text around each part it can't settle", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "struct Page { path: String }",
        "fn main(id: u64) {",
        '    let page = Page { path: "/home" };',
        '    take(format!("/orders/{id}/items"), page, 2);',
        "}",
      ),
    });
    const [url = "", page = "", two = ""] = argumentKeys(at, "take");

    expect(at.source.partsOf?.(url)).toEqual(["/orders/", "/items"]);
    expect(at.source.urlOf?.(url)?.path).toBe("/orders/{id}/items");
    expect(at.source.evaluatedOf?.(url)).toBeNull();
    expect(at.source.evaluatedWith?.(url, new Map([["id", "7"]]))).toBe(
      "/orders/7/items",
    );
    expect(at.source.evaluatedOf?.(two)).toBe(2);
    expect(at.source.fieldReadingOf?.(page, "path")).toEqual({
      kind: "read",
      orAbsent: false,
      texts: ["/home"],
    });
    expect(at.source.partsOf?.("nowhere")).toBeNull();
    expect(at.source.urlOf?.("nowhere")).toBeNull();
    expect(at.source.evaluatedOf?.("nowhere")).toBeNull();
    expect(at.source.evaluatedWith?.("nowhere", new Map())).toBeNull();
    expect(at.source.fieldReadingOf?.("nowhere", "path")).toBeDefined();
  });

  it("follows what serde_json decodes, through a name", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "fn main() -> Result<(), Error> {",
        "    let order: Order = serde_json::from_str(&body)?;",
        "    take(order, serde_json::from_slice(&bytes), relay::from_str(&body));",
        "    Ok(())",
        "}",
      ),
    });

    expect(
      argumentKeys(at, "take").map((key) => {
        const read = at.source.decodedOf?.(key) ?? null;
        return read === null
          ? null
          : `${read.codec} ${at.source.textOf(read.value)}`;
      }),
    ).toEqual(["json body", "json bytes", null]);
  });

  it("keeps what a test writes out of what production code reads", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "fn serve(port: u16) { take(port); }",
        "#[cfg(test)]",
        "mod tests {",
        "    fn starts() { super::serve(1); }",
        "}",
      ),
    });
    const [port = ""] = argumentKeys(at, "take");

    expect(at.source.writtenAs(port)).toBeNull();
    expect(at.source.writtenAsEach?.(port)).toEqual([]);
  });

  it("lets a test file read what it writes itself", async () => {
    const at = await packProject({
      [MAIN]: "fn main() {}\n",
      "tests/api.rs": 'fn starts() { let port = "1"; take(port); }\n',
    });
    const [take] = at.calls("tests/api.rs", "take");
    const port = take?.valueAt(0)?.site?.() ?? "";

    expect(at.source.textOf(at.source.writtenAs(port) ?? "")).toBe('"1"');
  });

  it("says which calls a value was made by, and which value writes nothing", async () => {
    const at = await packProject({
      [MAIN]: "fn main() { let c = lib::open(); take(c, None); }\n",
    });
    const [made = "", none = ""] = argumentKeys(at, "take");

    expect(
      at.source
        .anchorCalls(made, typed(["lib"]))
        .map((key) => at.source.textOf(key)),
    ).toEqual(["lib::open()"]);
    expect(at.source.writesNothing?.(none)).toBe(true);
    expect(at.source.writesNothing?.("nowhere")).toBe(false);
  });

  it("gives no node for a key that starts and ends partway through what the file writes", async () => {
    const at = await packProject({ [MAIN]: "fn main() { take(1); }\n" });

    expect(rustNodeAt(at.db, `${at.path(MAIN)}:3-13`)).toBeNull();
  });

  it("says which module a path is imported from, and whether that is a file of the project", async () => {
    const at = await packProject({
      [MAIN]: "mod store;\nfn main() { take(relay::kit::Part); }\n",
      "src/store.rs": "pub fn find() {}\n",
    });
    const [part = ""] = argumentKeys(at, "take");

    expect(at.source.importSpecifierOf?.(part)).toBe("relay::kit");
    expect(at.source.importedFrom(part, "relay::kit")).toBe(true);
    expect(at.source.importedAs(part, "relay::kit")).toEqual(["Part"]);
    expect(at.source.importedAs(part, "relay")).toEqual([]);
    expect(at.source.importsProjectFile?.(at.path("src/store.rs"))).toBe(true);
    expect(
      at.source.importsProjectFile?.(`${at.path("src/store.rs")}@tests`),
    ).toBe(true);
    expect(at.source.importsProjectFile?.("relay::kit")).toBe(false);
  });

  it("lists the impl blocks of a type, and the constructions a method runs under", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "struct S { base: String }",
        "impl S {",
        "    fn read(&self) { take(self.base); }",
        "}",
        "fn main() {",
        '    let a = S { base: "/a" };',
        '    let b = S { base: "/b" };',
        "    free();",
        "}",
      ),
      "src/other.rs": "",
    });
    const struct = at.keyAt(MAIN, "struct S", "struct_item");
    const call = at.calls(MAIN, "take")[0]?.site?.() ?? "";
    const [base = ""] = argumentKeys(at, "take");
    const sites = at.source.constructionSitesOf?.(call) ?? [];

    expect(at.source.otherDeclarationsOf?.(struct)).toHaveLength(1);
    expect(at.source.otherDeclarationsOf?.(call)).toEqual([]);
    expect(sites.map((site) => at.source.textOf(site))).toEqual([
      'S { base: "/a" }',
      'S { base: "/b" }',
    ]);
    expect(
      sites.map((site) =>
        at.source.textOf(at.source.writtenUnder?.(base, site) ?? ""),
      ),
    ).toEqual(['"/a"', '"/b"']);
    const free = at.calls(MAIN, "free")[0]?.site?.() ?? "";
    expect(at.source.constructionSitesOf?.(free)).toEqual([]);
  });

  it("gives the function a factory call gives back", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "fn make() -> impl Fn() { || run() }",
        "fn main() { take(make()); }",
      ),
    });
    const [made = ""] = argumentKeys(at, "take");

    expect(at.source.textOf(at.source.givesBack?.(made) ?? "")).toBe(
      "|| run()",
    );
  });
});

describe("the JSON shape of a Rust value", () => {
  it("reads a struct the way serde writes it, from a literal, a declared type and a collection of one", async () => {
    const at = await packProject({
      [MAIN]: lines(
        "use std::collections::HashMap;",
        "use std::sync::Arc;",
        "#[derive(serde::Serialize)]",
        '#[serde(rename_all = "camelCase")]',
        "struct Order { order_id: u64 }",
        "fn main(one: Arc<Order>, many: Vec<Order>, named: HashMap<String, Order>, maybe: Option<Order>) {",
        "    send(Order { order_id: 1 });",
        "    send(one);",
        "    send(many);",
        "    send(named);",
        "    send(maybe);",
        "    send(relay::Order { id: 1 });",
        "}",
      ),
    });
    const order = {
      type: "record",
      properties: { orderId: { type: "integer" } },
    };

    expect(shapesOf(at)).toEqual([
      order,
      order,
      { type: "array", items: order },
      { type: "dictionary", values: order },
      { type: "union", variants: [order, { type: "null" }] },
      null,
    ]);
  });

  it("reads a JSON body, a list of mixed items, a literal, a variant and a value nothing settles", async () => {
    const at = await packProject(
      {
        [MAIN]: lines(
          "use serde_json::json;",
          "fn main() {",
          '    send(json!({"id": 1, "name": "a", "gone": null, "ok": true, "less": -1, "rate": 1.5, "tags": ["x"], "other": thing}));',
          "    send(json!({ key: 1 }));",
          '    send([1, "a", 2]);',
          "    send(vec![]);",
          "    send(Some(2));",
          "    send(None);",
          '    let text = "kept";',
          "    send(text);",
          '    send(format!("{x}"));',
          "    send(unknown());",
          "}",
        ),
      },
      { macros: JSON_MACROS },
    );

    expect(shapesOf(at)).toEqual([
      {
        type: "record",
        properties: {
          id: { type: "integer" },
          name: { type: "text" },
          gone: { type: "null" },
          ok: { type: "boolean" },
          less: { type: "integer" },
          rate: { type: "number" },
          tags: { type: "array", items: { type: "text" } },
          other: { type: "unknown" },
        },
      },
      { type: "dictionary", values: { type: "unknown" } },
      {
        type: "array",
        items: {
          type: "union",
          variants: [{ type: "integer" }, { type: "text" }],
        },
      },
      { type: "array", items: { type: "unknown" } },
      { type: "integer" },
      { type: "null" },
      { type: "text" },
      { type: "text" },
      null,
    ]);
  });
});
