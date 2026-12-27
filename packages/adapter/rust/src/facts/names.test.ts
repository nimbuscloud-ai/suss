import { afterEach, describe, expect, it } from "vitest";

import { spanOfKey } from "@suss/resolution";

import { CARGO_TOML, lines, rustFixture } from "../__fixtures__/rustProject.js";
import { parseRust } from "../parser.js";

import type { RustFixture } from "../__fixtures__/rustProject.js";

const WITH_RELAY = `${CARGO_TOML}\n[dependencies]\nrelay = "1.2"\n`;

let fixture: RustFixture | null = null;

async function project(files: Record<string, string>): Promise<RustFixture> {
  fixture = await rustFixture(files);
  return fixture;
}

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

describe("use trees", () => {
  it("imports each name of a nested list from the path before it", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": lines(
        "use relay::{routing::{get, post}, Router};",
        "fn main() { Router::new().route(get(list)).route(post(add)); }",
      ),
    });
    expect(
      app.comesFrom(app.key("src/main.rs", "get(list", "identifier")),
    ).toEqual(["relay::routing get"]);
    expect(
      app.comesFrom(app.key("src/main.rs", "post(add", "identifier")),
    ).toEqual(["relay::routing post"]);
    expect(
      app.comesFrom(app.key("src/main.rs", "Router::new", "scoped_identifier")),
    ).toEqual(["relay::Router new"]);
  });

  it("reads a renamed name, the module a `self` names, and a glob from one outside crate", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": lines(
        "use relay::Client as HttpClient;",
        "use relay::routing::{self};",
        "use relay::prelude::*;",
        "fn main() { HttpClient::new(); routing::get(list); spawn(work); }",
      ),
    });
    expect(
      app.comesFrom(
        app.key("src/main.rs", "HttpClient::new", "scoped_identifier"),
      ),
    ).toEqual(["relay::Client new"]);
    expect(
      app.comesFrom(
        app.key("src/main.rs", "routing::get", "scoped_identifier"),
      ),
    ).toEqual(["relay::routing get"]);
    expect(
      app.comesFrom(app.key("src/main.rs", "spawn(work)", "identifier")),
    ).toEqual(["relay::prelude spawn"]);
  });

  it("reads a use path's first name as the dependency when a macro of that name is imported too", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": lines(
        "mod prelude { pub use relay::{relay, Client}; }",
        "use prelude::*;",
        "fn main() { Client::new(); }",
      ),
    });
    expect(
      app.comesFrom(app.key("src/main.rs", "Client::new", "scoped_identifier")),
    ).toEqual(["relay::Client new"]);
  });

  it("follows crate::, super:: and self:: to the declaration", async () => {
    const app = await project({
      "src/main.rs": lines(
        "mod store;",
        "mod api;",
        "fn main() { api::checkout(); }",
      ),
      "src/store.rs": lines("pub struct Basket;", "pub fn restock() {}"),
      "src/api.rs": lines(
        "use crate::store::Basket;",
        "use super::store::restock;",
        "use self::inner::audit;",
        "mod inner { pub fn audit() {} }",
        "pub fn checkout() { let _b: Basket = Basket; restock(); audit(); }",
      ),
    });
    const basket = app.key("src/store.rs", "pub struct Basket;", "struct_item");
    const restock = app.key(
      "src/store.rs",
      "pub fn restock() {}",
      "function_item",
    );
    const audit = app.key("src/api.rs", "pub fn audit() {}", "function_item");
    expect(
      app.comesTo(app.key("src/api.rs", "Basket = Basket", "type_identifier")),
    ).toContain(basket);
    expect(
      app.resolvesTo(app.key("src/api.rs", "restock();", "identifier")),
    ).toEqual([restock]);
    expect(
      app.resolvesTo(app.key("src/api.rs", "audit();", "identifier")),
    ).toEqual([audit]);
  });
});

describe("re-exports", () => {
  it("reads a name a module re-exports, from the project or from an outside crate", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": lines(
        "mod ledger;",
        "mod api { pub use crate::ledger::Ledger; pub use relay::Client; pub use crate::ledger::*; }",
        "fn main() { api::Ledger::open(); api::Client::new(); api::close(); }",
      ),
      "src/ledger.rs": lines(
        "pub struct Ledger;",
        "impl Ledger { pub fn open() {} }",
        "pub fn close() {}",
      ),
    });
    const open = app.key("src/ledger.rs", "pub fn open() {}", "function_item");
    const close = app.key(
      "src/ledger.rs",
      "pub fn close() {}",
      "function_item",
    );
    expect(
      app.resolvesTo(
        app.key("src/main.rs", "api::Ledger::open", "scoped_identifier"),
      ),
    ).toEqual([open]);
    expect(
      app.comesFrom(
        app.key("src/main.rs", "api::Client::new", "scoped_identifier"),
      ),
    ).toEqual(["relay::Client new"]);
    expect(
      app.resolvesTo(app.key("src/main.rs", "api::close", "scoped_identifier")),
    ).toEqual([close]);
  });

  it("follows a crate of the project that another crate re-exports", async () => {
    const app = await project({
      "Cargo.toml":
        '[workspace]\nmembers = ["shop", "types", "ledger", "tools"]\n',
      "shop/Cargo.toml": lines(
        '[package]\nname = "shop"\nedition = "2021"\n',
        '[dependencies]\ntypes = { path = "../types" }\ntools = { path = "../tools" }',
      ),
      "shop/src/main.rs": lines(
        "use types::ledger::book::Entry;",
        "fn main() { let e: Entry = Entry; tools::run(); }",
      ),
      "tools/Cargo.toml": '[package]\nname = "tools"\nedition = "2021"\n',
      "tools/src/main.rs": "fn main() {}\n",
      "types/Cargo.toml": lines(
        '[package]\nname = "types"\nedition = "2021"\n',
        '[dependencies]\nledger = { path = "../ledger" }',
      ),
      "types/src/lib.rs": "pub use ledger;\n",
      "ledger/Cargo.toml": '[package]\nname = "ledger"\nedition = "2021"\n',
      "ledger/src/lib.rs": "pub mod book;\n",
      "ledger/src/book.rs": "pub struct Entry;\n",
    });
    const entry = app.key(
      "ledger/src/book.rs",
      "pub struct Entry;",
      "struct_item",
    );
    expect(
      app.comesTo(
        app.key("shop/src/main.rs", "Entry = Entry", "type_identifier"),
      ),
    ).toContain(entry);
    expect(
      app.readAt("shop/src/main.rs", "tools::run", "scoped_identifier")
        .outcomes,
    ).toEqual([
      { kind: "unresolved", reason: "the package tools has no library crate" },
    ]);
  });
});

describe("globs", () => {
  it("reads a name once when two globs bring it in from one module", async () => {
    const app = await project({
      "src/main.rs": lines(
        "mod base { pub fn shared() -> u8 { 1 } }",
        "mod mid { pub use crate::base::*; }",
        "mod left { pub use crate::mid::*; }",
        "mod right { pub use crate::mid::*; }",
        "use left::*;",
        "use right::*;",
        "fn main() { shared(); }",
      ),
    });
    expect(
      app.readAt("src/main.rs", "shared();", "identifier").outcomes,
    ).toEqual([
      {
        kind: "item",
        declaration: app.key("src/main.rs", "pub fn shared", "function_item"),
      },
    ]);
  });

  it("brings in a parent's private items through use super::*, and only a module's public ones from outside it", async () => {
    const app = await project({
      "src/main.rs": lines(
        "mod tools { fn hidden() {} pub fn shown() {} }",
        "use tools::*;",
        "fn helper() -> u8 { 1 }",
        "fn main() { shown(); hidden(); }",
        "mod inner { use super::*; fn check() -> u8 { helper() } }",
      ),
    });
    const outcomes = (text: string) =>
      app.readAt("src/main.rs", text, "identifier").outcomes;
    expect(outcomes("helper() }")).toEqual([
      {
        kind: "item",
        declaration: app.key("src/main.rs", "fn helper", "function_item"),
      },
    ]);
    expect(outcomes("shown();")).toMatchObject([{ kind: "item" }]);
    expect(outcomes("hidden();")).toMatchObject([{ kind: "unresolved" }]);
  });

  it("brings in nothing through a glob of a module that wasn't read or a crate that isn't listed", async () => {
    const app = await project({
      "src/main.rs": lines(
        "mod absent;",
        "use absent::*;",
        "use nowhere::*;",
        "fn main() { run(); }",
      ),
    });
    expect(app.readAt("src/main.rs", "run();", "identifier").outcomes).toEqual([
      { kind: "unresolved", reason: "nothing in scope declares it" },
    ]);
  });

  it("reads an enum's variants through a glob when a function has the enum's name", async () => {
    const app = await project({
      "src/main.rs": lines(
        "enum Action { Run, Stop }",
        "#[allow(non_snake_case)]",
        "fn Action() {}",
        "use Action::*;",
        "fn main() { let _r = Run; }",
      ),
    });
    expect(app.comesTo(app.key("src/main.rs", "Run; }", "identifier"))).toEqual(
      [app.key("src/main.rs", "Run,", "enum_variant")],
    );
  });
});

describe("a module that re-exports another's names with a glob", () => {
  const PATHS = `${lines(
    'mod base { pub fn run() -> &\'static str { "base" } fn hidden() {} }',
    'mod other { pub fn run() -> &\'static str { "other" } pub fn hidden() {} }',
    'mod own { pub use crate::base::*; pub fn run() -> &\'static str { "own" } }',
    "mod named { pub use crate::base::*; pub use crate::other::run; }",
    "mod whole { pub use crate::base::*; }",
    "mod deep { pub use crate::own::*; }",
    "mod chosen { pub use crate::base::*; pub use crate::other::*; }",
    "mod twice { pub use crate::whole::*; pub use crate::base::*; }",
    "mod inside { pub use crate::base::*; mod child { use super::*; } }",
    "mod shapes { pub enum Shape { Circle, Square } pub use Shape::*; }",
    "mod drawn { pub use crate::shapes::*; }",
    'mod jobs { pub mod sync { pub fn sync() -> &\'static str { "sync" } } }',
    "mod module { pub use crate::jobs::sync; pub use crate::jobs::sync::*; }",
    "mod typed { pub use crate::jobs::sync::*; pub trait sync {} }",
    "mod opened { pub use crate::jobs::*; }",
    "mod further { pub use crate::opened::*; pub use crate::further::*; }",
    'mod beside { pub use crate::jobs::*; pub mod sync { pub fn sync() -> &\'static str { "beside" } } }',
    'mod fenced { pub use crate::jobs::*; #[cfg(unix)] pub mod sync { pub fn sync() -> &\'static str { "fenced" } } }',
    'mod mixed { pub use crate::module::*; pub mod sync { pub fn sync() -> &\'static str { "mixed" } } }',
    'mod gated { pub use crate::base::*; #[cfg(unix)] pub fn run() -> &\'static str { "unix" } }',
    'mod tested { pub use crate::base::*; #[cfg(test)] pub fn run() -> &\'static str { "test" } }',
  )}`;

  const textIn = (source: string) => (key: string) => {
    const span = spanOfKey(key);
    return source.slice(span?.start, span?.end);
  };

  /** The text of each function `path` runs when it is called from the crate's root. */
  async function runsAt(path: string): Promise<string[]> {
    const source = `${PATHS}fn main() { ${path}(); }\n`;
    const app = await project({ "src/main.rs": source });
    const called = app.key("src/main.rs", `${path}();`, "scoped_identifier");
    return app
      .resolvesTo(called)
      .map(textIn(source))
      .map((text) => text.replace(/^.*"(.*)".*$/, "$1"));
  }

  it.each([
    ["the module the glob reads", "whole::run", ["base"]],
    ["the module's own item over the glob's", "own::run", ["own"]],
    ["a name a use lists over the glob's", "named::run", ["other"]],
    ["the item that wins, through a glob of the glob", "deep::run", ["own"]],
    ["both when two globs clash", "chosen::run", ["base", "other"]],
    ["one item two globs lead to", "twice::run", ["base"]],
    ["the module with a child that globs it back", "inside::run", ["base"]],
    ["a function beside a module of its name", "module::sync", ["sync"]],
    [
      "both when the module's own is behind a cfg",
      "gated::run",
      ["base", "unix"],
    ],
    ["the glob's when the module's own is a test's", "tested::run", ["base"]],
    ["a function in a module the glob reads", "opened::sync::sync", ["sync"]],
    ["the same through a glob of the glob", "further::sync::sync", ["sync"]],
    [
      "a function in the module's own child over the glob's",
      "beside::sync::sync",
      ["beside"],
    ],
    [
      "both when the module's own child is behind a cfg",
      "fenced::sync::sync",
      ["fenced", "sync"],
    ],
    [
      "a glob's function beside the module's own child",
      "mixed::sync",
      ["sync"],
    ],
  ])("reads %s", async (_which, path, expected) => {
    expect(await runsAt(path)).toEqual(expected);
  });

  it("reads a function a glob brings in beside the module's own trait of that name", async () => {
    expect(await runsAt("typed::sync")).toContain("sync");
  });

  it("leaves out a private item, so the public one another glob brings in is the only one", async () => {
    expect(await runsAt("chosen::hidden")).toEqual(["pub fn hidden() {}"]);
  });

  it.each(["shapes::Circle", "drawn::Circle"])(
    "reads an enum's variant through a glob of the enum, at %s",
    async (path) => {
      const source = `${PATHS}fn main() { let _c = ${path}; }\n`;
      const app = await project({ "src/main.rs": source });
      const read = app.key("src/main.rs", `${path};`, "scoped_identifier");

      expect(app.comesTo(read).map(textIn(source))).toEqual(["Circle"]);
    },
  );
});

describe("paths written in full", () => {
  it("reads a method off a type written with its type arguments, such as Wrapper::<u8>::new", async () => {
    const app = await project({
      "src/main.rs": lines(
        "struct Wrapper<T>(T);",
        "impl<T> Wrapper<T> { fn new(value: T) -> Self { Wrapper(value) } }",
        "fn main() { Wrapper::<u8>::new(1); }",
      ),
    });
    expect(
      app.resolvesTo(
        app.key("src/main.rs", "Wrapper::<u8>::new", "scoped_identifier"),
      ),
    ).toEqual([app.key("src/main.rs", "fn new", "function_item")]);
  });

  it("says a type alias of an outside type comes from the outside crate", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": lines(
        "type Sender = relay::sync::Sender<u8>;",
        "fn main() {}",
        "fn send(to: Sender) {}",
      ),
    });
    expect(
      app.comesFrom(app.key("src/main.rs", "Sender) {}", "type_identifier")),
    ).toEqual(["relay::sync Sender"]);
  });

  it("imports the last segment from the module path before it, with or without a use", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": lines(
        "fn main() { relay::routing::get(list); relay::Client::new(); }",
      ),
    });
    expect(
      app.comesFrom(
        app.key("src/main.rs", "relay::routing::get", "scoped_identifier"),
      ),
    ).toEqual(["relay::routing get"]);
    expect(
      app.comesFrom(
        app.key("src/main.rs", "relay::Client::new", "scoped_identifier"),
      ),
    ).toEqual(["relay::Client new"]);
    const read = app.readAt(
      "src/main.rs",
      "relay::routing::get",
      "scoped_identifier",
    );
    expect(read.outcomes).toMatchObject([
      {
        kind: "outside",
        module: "relay::routing",
        dependency: { name: "relay" },
      },
    ]);
  });

  it("reads a name off the standard library and Rust's prelude", async () => {
    const app = await project({
      "src/main.rs": lines(
        "fn main() { std::env::var(KEY); let x: Option<u8> = None; usize::try_from(x); }",
        "fn wait<F: Future>(work: F) {}",
      ),
    });
    expect(
      app.comesFrom(
        app.key("src/main.rs", "std::env::var", "scoped_identifier"),
      ),
    ).toEqual(["std::env var"]);
    expect(app.comesFrom(app.key("src/main.rs", "None", "identifier"))).toEqual(
      ["std::option::Option None"],
    );
    expect(
      app.comesFrom(
        app.key("src/main.rs", "usize::try_from", "scoped_identifier"),
      ),
    ).toEqual(["std::primitive::usize try_from"]);
    expect(
      app.comesFrom(app.key("src/main.rs", "Future>", "type_identifier")),
    ).toEqual(["std::future Future"]);
  });
});

describe("impl blocks", () => {
  it("puts a method written in another file on the type, and finds it on a value of the type", async () => {
    const app = await project({
      "src/main.rs": lines(
        "mod basket;",
        "mod pricing;",
        "use basket::Basket;",
        "fn main() {}",
        "fn checkout(cart: &Basket) { cart.total(); }",
      ),
      "src/basket.rs": "pub struct Basket { pub items: Vec<u32> }\n",
      "src/pricing.rs": lines(
        "use crate::basket::Basket;",
        "impl Basket {",
        "    pub fn total(&self) -> u32 { self.count() }",
        "    fn count(&self) -> u32 { 0 }",
        "    fn fresh() -> Self { Self::empty() }",
        "    fn empty() -> Self { Basket { items: vec![] } }",
        "}",
      ),
    });
    const total = app.key("src/pricing.rs", "pub fn total", "function_item");
    const count = app.key("src/pricing.rs", "fn count", "function_item");
    const empty = app.key("src/pricing.rs", "fn empty", "function_item");
    expect(
      app.resolvesTo(app.key("src/main.rs", "cart.total", "field_expression")),
    ).toEqual([total]);
    expect(
      app.resolvesTo(
        app.key("src/pricing.rs", "self.count", "field_expression"),
      ),
    ).toEqual([count]);
    expect(
      app.resolvesTo(
        app.key("src/pricing.rs", "Self::empty", "scoped_identifier"),
      ),
    ).toEqual([empty]);
    const basket = app.key("src/basket.rs", "pub struct Basket", "struct_item");
    expect(app.facts.implBlocks.get(basket)).toHaveLength(1);
  });

  it("makes a type extend a trait it implements, and finds the trait's default method on it", async () => {
    const app = await project({
      "src/main.rs": lines(
        "trait Priced { fn price(&self) -> u32 { 0 } fn label(&self) -> u32 { self.price() } }",
        "struct Parcel;",
        "impl<T> Priced for Wrapper<T> {}",
        "struct Wrapper<T>(T);",
        "impl Priced for Parcel {}",
        "fn main() { let p = Parcel; p.price(); }",
      ),
    });
    const parcel = app.key("src/main.rs", "struct Parcel;", "struct_item");
    const wrapper = app.key(
      "src/main.rs",
      "struct Wrapper<T>(T);",
      "struct_item",
    );
    const price = app.key("src/main.rs", "fn price", "function_item");
    expect(app.rows("extendsNamed", parcel)).toEqual(["Priced"]);
    expect(app.rows("extendsNamed", wrapper)).toEqual(["Priced"]);
    expect(
      app.resolvesTo(app.key("src/main.rs", "p.price", "field_expression")),
    ).toEqual([price]);
    expect(
      app.resolvesTo(app.key("src/main.rs", "self.price", "field_expression")),
    ).toEqual([price]);
  });

  it("reads Self's associated type off the trait, and off the impl that gives it one", async () => {
    const app = await project({
      "src/main.rs": lines(
        "trait Job { type Context; fn run(self, ctx: Self::Context); }",
        "struct Mailer;",
        "struct Outbox;",
        "impl Job for Mailer { type Context = Outbox; fn run(self, ctx: Self::Context) {} }",
        "fn main() { let v: Vec<_> = Vec::new(); }",
      ),
    });
    expect(
      app.comesTo(
        app.key("src/main.rs", "Self::Context);", "scoped_type_identifier"),
      ),
    ).toEqual([app.key("src/main.rs", "type Context;", "associated_type")]);
    expect(
      app.comesTo(
        app.key("src/main.rs", "Self::Context) {}", "scoped_type_identifier"),
      ),
    ).toContain(app.key("src/main.rs", "struct Outbox;", "struct_item"));
    expect(app.facts.reads.map((read) => read.text)).not.toContain("_");
  });

  it("leaves a method from a test-only impl off a type with a method of that name in other code", async () => {
    const app = await project({
      "src/main.rs": lines(
        "struct Store;",
        "impl Store { fn load(&self) {} }",
        "#[cfg(test)]",
        "impl Store { fn load_fixture(&self) {} }",
        "#[cfg(test)]",
        "mod tests { impl super::Store { fn load(&self) {} } }",
        "fn main() {}",
      ),
    });
    const store = app.key("src/main.rs", "struct Store;", "struct_item");
    const load = app.key(
      "src/main.rs",
      "fn load(&self) {} }\n#",
      "function_item",
    );
    expect(
      app.rows("holdsProperty", store).map((row) => row.split(" ")[0]),
    ).toEqual(["load", "load_fixture"]);
    expect(app.rows("holdsProperty", store)).toContain(`load ${load}`);
  });
});

describe("impls of outside types", () => {
  it("puts an impl for a prelude type such as String on no type of the project with that name", async () => {
    const app = await project({
      "src/main.rs": lines(
        "mod text { pub struct String; impl String { pub fn len(&self) -> u8 { 0 } } }",
        "trait Shout { fn shout(&self) -> u8; }",
        "impl Shout for String { fn shout(&self) -> u8 { 1 } }",
        "fn main() {}",
      ),
    });
    const string = app.key("src/main.rs", "pub struct String", "struct_item");
    expect(app.facts.implBlocks.get(string)).toHaveLength(1);
    expect(app.rows("extends", string)).toEqual([]);
  });
});

describe("raw identifiers", () => {
  it("states a member, a field and a variant written with r# under the name without it", async () => {
    const app = await project({
      "src/main.rs": lines(
        "struct Query { r#type: u8 }",
        "enum Clause { r#Match }",
        "trait Filter { fn r#in(&self); }",
        "impl Query { fn r#where(&self) -> u8 { self.r#type } }",
        "fn main() {",
        "    let query = Query { r#type: 1 };",
        "    let Query { r#type: kind } = query;",
        "    query.r#where();",
        "}",
      ),
    });
    const names = (relation: string, key: string): string[] =>
      app.rows(relation, key).map((row) => row.split(" ")[0] ?? "");
    expect(
      names(
        "holdsProperty",
        app.key("src/main.rs", "struct Query", "struct_item"),
      ),
    ).toEqual(["type", "where"]);
    expect(
      names(
        "holdsProperty",
        app.key("src/main.rs", "enum Clause", "enum_item"),
      ),
    ).toEqual(["Match"]);
    expect(
      names(
        "holdsProperty",
        app.key("src/main.rs", "trait Filter", "trait_item"),
      ),
    ).toEqual(["in"]);
    expect(
      names(
        "holdsProperty",
        app.key("src/main.rs", "Query { r#type: 1 }", "struct_expression"),
      ),
    ).toEqual(["type"]);
    const read = app.key("src/main.rs", "query.r#where", "field_expression");
    expect(app.rows("readsProperty", read)).toEqual([
      `${app.key("src/main.rs", "query.r#where", "identifier")} where`,
    ]);
    const query = app.key("src/main.rs", "query;", "identifier");
    expect(
      app.rows("readsProperty", app.key("src/main.rs", "kind }", "identifier")),
    ).toEqual([`${query} Query::type`, `${query} type`]);
  });
});

describe("structs, enums and aliases", () => {
  it("states fields by name and position, variants with their fields under the variant's name, and the type each field is", async () => {
    const app = await project({
      "src/main.rs": lines(
        "struct Order { owner: Owner, lines: Vec<u32> }",
        "struct Owner;",
        "struct Pair(u8, Owner);",
        "enum Event { Placed(Owner), Cancelled { reason: Owner }, Idle }",
        "type Outcome = Owner;",
        "fn main() { Event::Idle; }",
      ),
    });
    const order = app.key("src/main.rs", "struct Order", "struct_item");
    const pair = app.key("src/main.rs", "struct Pair", "struct_item");
    const event = app.key("src/main.rs", "enum Event", "enum_item");
    const owner = app.key("src/main.rs", "struct Owner;", "struct_item");
    const ownerField = app.key(
      "src/main.rs",
      "owner: Owner",
      "field_declaration",
    );
    expect(
      app.rows("holdsProperty", order).map((row) => row.split(" ")[0]),
    ).toEqual(["lines", "owner"]);
    expect(app.comesTo(ownerField)).toContain(owner);
    expect(
      app.rows("holdsProperty", pair).map((row) => row.split(" ")[0]),
    ).toEqual(["0", "1"]);
    expect(
      app.rows("holdsProperty", event).map((row) => row.split(" ")[0]),
    ).toEqual(["Cancelled", "Idle", "Placed"]);
    const placed = app.key("src/main.rs", "Placed(Owner)", "enum_variant");
    const cancelled = app.key("src/main.rs", "Cancelled {", "enum_variant");
    expect(app.rows("holdsProperty", placed)).toEqual([
      `Placed::0 ${placed}#0`,
    ]);
    expect(
      app.rows("holdsProperty", cancelled).map((row) => row.split(" ")[0]),
    ).toEqual(["Cancelled::reason"]);
    const idle = app.key("src/main.rs", "Idle }", "enum_variant");
    expect(
      app.comesTo(app.key("src/main.rs", "Event::Idle", "scoped_identifier")),
    ).toContain(idle);
    const alias = app.key("src/main.rs", "type Outcome", "type_item");
    expect(app.comesTo(alias)).toContain(owner);
  });

  it("reads an alias of a type with no declaration, such as u8, as the alias", async () => {
    const app = await project({
      "src/main.rs": lines(
        "mod index { pub type Slope = u8; }",
        "use index::Slope;",
        "struct Keys { slope: Slope }",
        "fn main() {}",
      ),
    });
    expect(
      app.comesTo(app.key("src/main.rs", "Slope }", "type_identifier")),
    ).toEqual([app.key("src/main.rs", "pub type Slope", "type_item")]);
  });

  it("reads a variant a pattern names through a glob of the enum, and binds the rest", async () => {
    const app = await project({
      "src/main.rs": lines(
        "enum Action { Run(u8), Stop }",
        "use Action::*;",
        "fn main() {}",
        "fn act(a: Action) -> u8 { match a { Run(speed) => speed, Stop => 0 } }",
      ),
    });
    const stop = app.key("src/main.rs", "Stop }", "enum_variant");
    const run = app.key("src/main.rs", "Run(u8)", "enum_variant");
    expect(
      app.comesTo(app.key("src/main.rs", "Stop =>", "identifier")),
    ).toContain(stop);
    expect(
      app.comesTo(app.key("src/main.rs", "Run(speed)", "identifier")),
    ).toContain(run);
    expect(
      app.readAt("src/main.rs", "speed,", "identifier").outcomes,
    ).toMatchObject([
      {
        kind: "local",
        declaration: app.key("src/main.rs", "speed)", "identifier"),
      },
    ]);
  });

  it("reads the enum in each path of an or-pattern, a unit variant's too", async () => {
    const app = await project({
      "src/main.rs": lines(
        "enum Action { Run(u8), Stop, Wait(u8) }",
        "fn main() {}",
        "fn idle(a: Action) -> bool { match a { Action::Run(_) => false, Action::Stop | Action::Wait(..) => true } }",
      ),
    });
    expect(
      app.comesTo(
        app.key("src/main.rs", "Action::Wait(..)", "scoped_identifier"),
      ),
    ).toEqual([app.key("src/main.rs", "Wait(u8)", "enum_variant")]);
  });
});

describe("patterns and conditions", () => {
  const SHAPES = lines(
    "mod shapes {",
    "    pub struct Point { pub x: u8, pub y: u8 }",
    "    pub struct Unit;",
    "    pub const ORIGIN: u8 = 0;",
    "    pub enum Shape { Dot(Point), Pair(u8, u8), Empty }",
    "}",
    "use shapes::Shape::{Dot, Pair};",
    "use shapes::{Point, Unit, ORIGIN};",
    "use relay::{self as transport};",
    "use std::fmt::Write as _;",
    "pub use relay::*;",
    "trait Draw { fn draw(&self) -> Box<dyn Draw>; fn size(&self) -> &impl Draw; }",
    "fn area(shape: shapes::Shape, list: Vec<(u8, u8)>, cells: [u8; 2]) -> u8 {",
    "    { use shapes::Point as P; let _q = P { x: 1, y: 2 }; }",
    "    let (a, b) = (1, 2);",
    "    let Point { x, y: height } = origin();",
    "    let p @ Point { .. } = origin();",
    "    let [one, two] = cells;",
    "    let mut total = a + b + x + height + one + two;",
    "    total += p.x;",
    "    if let Pair(first, ref second) = shape { total += first + *second; }",
    "    if let Some(n) = list.first() && let (left, _) = n { total += left; }",
    "    while let Some((k, v)) = list.iter().next() { total += k + v; }",
    "    for (key, value) in list { total += key + value; }",
    "    match shape { Dot(Point { x: across, .. }) | Pair(across, _) => total += across, _ => {} }",
    "    match total { ORIGIN => 0, _ => total }",
    "}",
    "fn closure() { let add = |left: u8, (right, _): (u8, u8)| left + right; let u = Unit; match u { Unit => {} } }",
    "fn stray() { transport::connect(); self.count; Self::new(); <u8 as Default>::default(); }",
    "fn main() {}",
  );

  it("binds each name a pattern or a condition writes, and reads the rest", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": SHAPES,
    });
    const local = (text: string, declared: string) => {
      expect(
        app.readAt("src/main.rs", text, "identifier").outcomes,
      ).toMatchObject([
        {
          kind: "local",
          declaration: app.key("src/main.rs", declared, "identifier"),
        },
      ]);
    };
    local("first + *second", "first, ref");
    local("second; }", "second) = shape");
    local("left; }", "left, _) = n");
    local("k + v", "k, v)) = list");
    local("value; }", "value) in list");
    local("height + one", "height } = origin");
    local("right; let u", "right, _): (u8");
    expect(
      app.readAt("src/main.rs", "across, _ =>", "identifier").outcomes,
    ).toEqual([
      {
        kind: "local",
        declaration: app.key("src/main.rs", "across, .. }", "identifier"),
      },
      {
        kind: "local",
        declaration: app.key("src/main.rs", "across, _)", "identifier"),
      },
    ]);
    expect(
      app.comesTo(app.key("src/main.rs", "Pair(first", "identifier")),
    ).toEqual([app.key("src/main.rs", "Pair(u8, u8)", "enum_variant")]);
    expect(
      app.readAt("src/main.rs", "ORIGIN =>", "identifier").outcomes,
    ).toMatchObject([{ kind: "use" }]);
    expect(
      app.readAt("src/main.rs", "Unit => {}", "identifier").outcomes,
    ).toMatchObject([{ kind: "use" }]);
    expect(
      app.comesFrom(
        app.key("src/main.rs", "transport::connect", "scoped_identifier"),
      ),
    ).toEqual(["relay connect"]);
  });

  it("says why a read it can't resolve stays unresolved", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": SHAPES,
    });
    const reason = (text: string, type: string) =>
      app.readAt("src/main.rs", text, type).outcomes;
    expect(reason("self.count", "self")).toEqual([
      { kind: "unresolved", reason: "no method around it takes self" },
    ]);
    expect(reason("Self::new", "scoped_identifier")).toEqual([
      { kind: "unresolved", reason: "no impl or trait is around Self" },
    ]);
    expect(reason("<u8 as Default>::default", "scoped_identifier")).toEqual([
      {
        kind: "unresolved",
        reason: "a qualified path such as <T as Trait>::f",
      },
    ]);
  });
});

describe("items in a block", () => {
  it("reads a block's items, settles a local across its writes, and says which module was not read", async () => {
    const app = await project({
      "Cargo.toml": WITH_RELAY,
      "src/main.rs": lines(
        "mod shapes { pub struct Point { #[allow(dead_code)] pub x: u8 } pub enum Mode { #[allow(unused)] Fast, Slow } }",
        "use shapes::{Point, Mode};",
        "use missing::Thing;",
        "mod absent;",
        "trait Draw: Clone + Send {}",
        "impl Draw for relay::Client {}",
        "impl Draw for (u8, u8) {}",
        "struct Marker;",
        "static HOME: Point = Point { x: 0 };",
        "fn pick() {}",
        "fn other() {}",
        "fn wrap(x: &(dyn Draw + Send), y: impl Draw + Send) {}",
        "mod modes {",
        "    use super::shapes::Mode::*;",
        "    pub fn speed(m: super::Mode) -> u8 { match m { Fast => 1, Slow => 2 } }",
        "    pub fn slow() -> bool { let _s = Slow; let _f = Fast; true }",
        "}",
        "mod twice {",
        "    mod a { pub use crate::shapes::Point; }",
        "    mod b { pub use crate::shapes::Point; }",
        "    use a::*;",
        "    use b::*;",
        "    pub fn make() -> Point { Point { x: 1 } }",
        "}",
        "fn main() {",
        "    use shapes::Mode::*;",
        "    const LIMIT: u8 = 3;",
        "    fn helper() -> u8 { 1 }",
        "    struct Local;",
        "    impl Local { fn go(&self) {} }",
        "    let mut p = Point { x: LIMIT };",
        "    p.x = helper();",
        "    match p.x { LIMIT => {} _ => {} }",
        "    match p { Point { x: LIMIT } => {} _ => {} }",
        "    let m = Marker; match m { Marker => { fn inner() -> Mode { Mode::Fast } } }",
        "    { use shapes::Mode as M; let _m = M::Slow; }",
        "    let inc = |n| n + 1; inc(1);",
        "    let mut handler = pick; handler = other; handler();",
        "    let mut chosen = pick; if true { chosen = other; } chosen();",
        "    absent::run();",
        "    Local.go();",
        "}",
      ),
    });
    const outcomes = (text: string, type = "identifier") =>
      app.readAt("src/main.rs", text, type).outcomes;
    expect(outcomes("LIMIT => {}")).toMatchObject([{ kind: "item" }]);
    expect(outcomes("LIMIT } =>")).toMatchObject([{ kind: "item" }]);
    expect(outcomes("Marker => {")).toMatchObject([{ kind: "item" }]);
    const slow = app.key("src/main.rs", "Slow }", "enum_variant");
    expect(
      app.comesTo(app.key("src/main.rs", "M::Slow", "scoped_identifier")),
    ).toEqual([slow]);
    expect(
      app.comesTo(
        app.key("src/main.rs", "Point { x: 1 } }", "type_identifier"),
      ),
    ).toEqual([app.key("src/main.rs", "pub struct Point", "struct_item")]);
    expect(
      app.comesTo(app.key("src/main.rs", "Slow => 2", "identifier")),
    ).toEqual([slow]);
    expect(
      app.comesTo(app.key("src/main.rs", "Slow; let", "identifier")),
    ).toEqual([slow]);
    expect(outcomes("n + 1")).toMatchObject([
      {
        kind: "local",
        declaration: app.key("src/main.rs", "n| n", "identifier"),
      },
    ]);
    expect(outcomes("absent::run", "scoped_identifier")).toEqual([
      {
        kind: "unresolved",
        reason: expect.stringContaining("the module absent was not read"),
      },
    ]);
    const handler = app.key("src/main.rs", "handler = pick", "identifier");
    const chosen = app.key("src/main.rs", "chosen = pick", "identifier");
    expect(app.rows("endsHolding", handler)).toHaveLength(1);
    expect(app.rows("writesAllStated", chosen)).toHaveLength(1);
    expect(
      app.rows("extends", app.key("src/main.rs", "trait Draw", "trait_item")),
    ).toHaveLength(2);
    expect(
      app.rows(
        "instanceOf",
        app.key("src/main.rs", "static HOME", "static_item"),
      ),
    ).toHaveLength(1);
    expect(
      app.resolvesTo(app.key("src/main.rs", "Local.go", "field_expression")),
    ).toEqual([app.key("src/main.rs", "fn go", "function_item")]);
  });
});

describe("a parameter its function sets again", () => {
  it("has each value it's set to, one that starts at the parameter among them, and a local has none", async () => {
    const app = await project({
      "src/main.rs": lines(
        "fn more(mut total: Sum, other: Sum) -> Sum {",
        "    let mut left = other.half();",
        "    left = left.half();",
        "    if left.any() { total = total.add(left); }",
        "    total = other;",
        "    total",
        "}",
      ),
    });
    const main = "src/main.rs";

    expect(
      app.rows("setAgain", app.key(main, "total: Sum", "identifier")),
    ).toEqual([
      app.key(main, "total.add(left)", "call_expression"),
      app.key(main, "other;", "identifier"),
    ]);
    expect(
      app.rows("setAgain", app.key(main, "left = other", "identifier")),
    ).toEqual([]);
  });
});

describe("block scope", () => {
  it("starts a new name at each let, so a shadowing let reads the one before it", async () => {
    const app = await project({
      "src/main.rs": lines(
        "fn main() {",
        "    let total = 1;",
        "    let total = total + 1;",
        "    { let total = 9; }",
        "    total;",
        "}",
      ),
    });
    const first = app.key("src/main.rs", "total = 1", "identifier");
    const second = app.key("src/main.rs", "total = total", "identifier");
    expect(
      app.rows("binds", app.key("src/main.rs", "total + 1", "identifier")),
    ).toEqual([first]);
    expect(
      app.rows("binds", app.key("src/main.rs", "total;", "identifier")),
    ).toEqual([second]);
  });

  it("reads a function parameter, a closure parameter and an if let binding", async () => {
    const app = await project({
      "src/main.rs": lines(
        "fn main() {}",
        "fn pick(limit: u8, found: Option<u8>) -> u8 {",
        "    let clamp = |value: u8| value.min(limit);",
        "    if let Some(hit) = found { clamp(hit) } else { limit }",
        "}",
      ),
    });
    const limit = app.key("src/main.rs", "limit: u8", "identifier");
    const value = app.key("src/main.rs", "value: u8", "identifier");
    const hit = app.key("src/main.rs", "hit)", "identifier");
    expect(
      app.rows("binds", app.key("src/main.rs", "limit)", "identifier")),
    ).toEqual([limit]);
    expect(
      app.rows("binds", app.key("src/main.rs", "value.min", "identifier")),
    ).toEqual([value]);
    expect(
      app.rows("binds", app.key("src/main.rs", "hit) }", "identifier")),
    ).toEqual([hit]);
  });
});

describe("names in a macro's tokens", () => {
  const SOURCE = lines(
    "fn main() {}",
    "fn label(id: u64, leg: u8) -> String {",
    "    let zone = 3;",
    '    let body = json!({ "id": id, "zone": zone });',
    '    format!("{zone}/{leg}", leg = leg + 1)',
    "}",
  );

  async function labelled(): Promise<RustFixture> {
    fixture = await rustFixture({ "src/main.rs": SOURCE }, undefined, {
      macros: [{ path: ["serde_json::json", "json"], form: "jsonBody" }],
    });
    return fixture;
  }

  it("reads a name in json! as the local of the function around the macro", async () => {
    const app = await labelled();
    const id = app.key("src/main.rs", "id: u64", "identifier");
    const zone = app.key("src/main.rs", "zone = 3", "identifier");
    expect(
      app.rows("binds", app.key("src/main.rs", 'id, "zone"', "identifier")),
    ).toEqual([id]);
    expect(
      app.rows("binds", app.key("src/main.rs", "zone })", "identifier")),
    ).toEqual([zone]);
    expect(
      app.rows(
        "holdsProperty",
        app.key("src/main.rs", "json!", "macro_invocation"),
      ),
    ).toEqual([
      `id ${app.key("src/main.rs", 'id, "zone"', "identifier")}`,
      `zone ${app.key("src/main.rs", "zone })", "identifier")}`,
    ]);
    expect(app.readAt("src/main.rs", 'id, "zone"', "identifier").line).toBe(4);
  });

  it("reads a name a format string captures, and only the value of a keyword argument", async () => {
    const app = await labelled();
    const at = SOURCE.indexOf("{zone}") + 1;
    const captured = `${app.path("src/main.rs")}:${at}-${at + "zone".length}`;
    expect(app.rows("binds", captured)).toEqual([
      app.key("src/main.rs", "zone = 3", "identifier"),
    ]);
    expect(
      app.rows("binds", app.key("src/main.rs", "leg + 1", "identifier")),
    ).toEqual([app.key("src/main.rs", "leg: u8", "identifier")]);
    const named = app.key("src/main.rs", "leg = leg", "identifier");
    expect(app.facts.reads.filter((read) => read.key === named)).toEqual([]);
    expect(
      app.rows("mayHold", app.key("src/main.rs", "leg: u8", "identifier")),
    ).toEqual([]);
  });

  it("never reads the pattern assert_matches! tests against, so a name it binds reaches no local", async () => {
    fixture = await rustFixture({
      "src/main.rs": lines(
        "enum Status { Done(u8), Held { id: u8 } }",
        "fn main() {}",
        "fn check(status: Status) {",
        "    let id = 1;",
        "    assert_matches!(status, Status::Done(id));",
        "    std::debug_assert_matches!(status, Status::Held { id, .. });",
        "}",
      ),
    });
    const status = fixture.key("src/main.rs", "status: Status", "identifier");
    expect(
      fixture.rows(
        "binds",
        fixture.key("src/main.rs", "status, Status::Done", "identifier"),
      ),
    ).toEqual([status]);
    expect(fixture.facts.reads.filter((read) => read.text === "id")).toEqual(
      [],
    );
  });

  it("follows a macro's path out of the project to the listed macro of its name", async () => {
    fixture = await rustFixture({
      "Cargo.toml": `${CARGO_TOML}\n[dependencies]\nassert_matches = "1.5"\n`,
      "src/main.rs": lines(
        "enum Status { Done(u8) }",
        "fn main() {}",
        "fn check(status: Status) {",
        "    let id = 1;",
        "    assert_matches::assert_matches!(status, Status::Done(id));",
        "}",
      ),
    });
    expect(fixture.facts.reads.filter((read) => read.text === "id")).toEqual(
      [],
    );
  });
});

describe("a macro the project defines", () => {
  const SOURCE = lines(
    "enum Reply { Done(u8), Held }",
    "struct Unix { name: u8, gidnumber: u8 }",
    "macro_rules! expect_reply {",
    "    ($value:expr, $want:pat) => { matches!($value, $want) };",
    "}",
    "macro_rules! sized { ($kind:ty) => { std::mem::size_of::<$kind>() }; }",
    "macro_rules! try_from_entry {",
    "    ($value:expr, $inner:expr) => { ($value, $inner) };",
    "}",
    "fn main() {}",
    "fn check(reply: Reply) -> bool {",
    "    let code = 3;",
    "    expect_reply!(reply, Reply::Done(code)) && crate::expect_reply!(reply, code)",
    "}",
    "fn size() -> usize { sized!(Vec<Reply>) }",
    "fn build(value: u8) {",
    "    let name = 1;",
    "    let gidnumber = 2;",
    "    try_from_entry!(value, Unix { name, gidnumber });",
    "}",
  );

  it("reads an argument its arms take as a pattern for the paths in it, and binds no name from it", async () => {
    fixture = await rustFixture({ "src/main.rs": SOURCE });
    const reply = fixture.key("src/main.rs", "reply: Reply", "identifier");
    expect(
      fixture.rows(
        "binds",
        fixture.key("src/main.rs", "reply, Reply::Done", "identifier"),
      ),
    ).toEqual([reply]);
    expect(
      fixture.facts.reads
        .filter((read) => read.text === "code" || read.text === "Reply::Done")
        .map((read) => [read.text, read.outcomes.map((one) => one.kind)]),
    ).toEqual([["Reply::Done", ["member"]]]);
  });

  it("reads an argument its arms take as a type where a type goes", async () => {
    fixture = await rustFixture({ "src/main.rs": SOURCE });
    const reads = fixture.facts.reads.filter((read) => read.line === 15);
    expect(
      reads.map((read) => [read.text, read.outcomes.map((one) => one.kind)]),
    ).toEqual([
      ["Vec", ["outside"]],
      ["Reply", ["item"]],
    ]);
  });

  it("reads an argument its arms take as an expression as a value, so a struct literal reads the locals", async () => {
    fixture = await rustFixture({ "src/main.rs": SOURCE });
    const app = fixture;
    const local = (text: string) => [
      {
        kind: "local",
        declaration: app.key("src/main.rs", text, "identifier"),
      },
    ];
    const reads = app.facts.reads.filter(
      (read) =>
        read.line === 19 && (read.text === "name" || read.text === "gidnumber"),
    );
    expect(reads.map((read) => read.outcomes)).toEqual([
      local("name = 1"),
      local("gidnumber = 2"),
    ]);
  });
});

describe("test code", () => {
  it("never resolves a read in normal code to a declaration only tests compile", async () => {
    const app = await project({
      "src/main.rs": lines(
        "fn main() { seed(); }",
        "#[cfg(test)]",
        "fn seed() {}",
        "#[cfg(test)]",
        "mod tests { fn check() { super::seed(); } }",
      ),
    });
    const seed = app.key("src/main.rs", "fn seed() {}", "function_item");
    expect(
      app.readAt("src/main.rs", "seed();", "identifier").outcomes,
    ).toMatchObject([{ kind: "unresolved" }]);
    expect(
      app.resolvesTo(app.key("src/main.rs", "seed();", "identifier")),
    ).toEqual([]);
    expect(
      app.resolvesTo(
        app.key("src/main.rs", "super::seed", "scoped_identifier"),
      ),
    ).toEqual([seed]);
  });

  it("states each function and closure in test code as test code", async () => {
    const app = await project({
      "src/main.rs": lines(
        "fn main() { let run = |x: u8| x; }",
        "#[cfg(test)]",
        "mod tests { #[test] fn adds() { let twice = |y: u8| y; } }",
      ),
    });
    const adds = app.key("src/main.rs", "fn adds", "function_item");
    const twice = app.key("src/main.rs", "|y: u8| y", "closure_expression");
    const run = app.key("src/main.rs", "|x: u8| x", "closure_expression");
    expect(app.rows("functionInTests", adds)).toEqual([""]);
    expect(app.rows("functionInTests", twice)).toEqual([""]);
    expect(app.rows("functionInTests", run)).toEqual([]);
  });

  it("states a trait as an interface type, and each struct, enum and union only tests compile as a test type", async () => {
    const app = await project({
      "src/main.rs": lines(
        "trait Store { fn get(&self) -> u8; }",
        "struct PgStore;",
        "impl Store for PgStore { fn get(&self) -> u8 { 1 } }",
        "fn main() {}",
        "#[cfg(test)]",
        "mod tests {",
        "    struct FakeStore;",
        "    enum Mode { On }",
        "    union Bits { a: u8 }",
        "}",
      ),
    });
    const key = (text: string, type: string): string =>
      app.key("src/main.rs", text, type);
    expect(app.rows("interfaceType", key("trait Store", "trait_item"))).toEqual(
      [""],
    );
    expect(
      app.rows("interfaceType", key("struct PgStore", "struct_item")),
    ).toEqual([]);
    expect(
      app.rows("typeInTests", key("struct FakeStore", "struct_item")),
    ).toEqual([""]);
    expect(app.rows("typeInTests", key("enum Mode", "enum_item"))).toEqual([
      "",
    ]);
    expect(app.rows("typeInTests", key("union Bits", "union_item"))).toEqual([
      "",
    ]);
    expect(
      app.rows("typeInTests", key("struct PgStore", "struct_item")),
    ).toEqual([]);
  });
});

describe("cfg", () => {
  it("keeps both declarations of a name under two cfg predicates, never the later one alone", async () => {
    const app = await project({
      "src/main.rs": lines(
        "#[cfg(unix)]",
        "fn socket_path() -> u8 { 1 }",
        "#[cfg(windows)]",
        "fn socket_path() -> u8 { 2 }",
        "fn main() { socket_path(); }",
      ),
    });
    const unix = app.key(
      "src/main.rs",
      "fn socket_path() -> u8 { 1 }",
      "function_item",
    );
    const windows = app.key(
      "src/main.rs",
      "fn socket_path() -> u8 { 2 }",
      "function_item",
    );
    expect(
      app.resolvesTo(app.key("src/main.rs", "socket_path();", "identifier")),
    ).toEqual([unix, windows].sort());
  });

  it("reads a member off a type once when its module is declared under two cfg predicates", async () => {
    const app = await project({
      "src/main.rs": lines(
        "#[cfg(unix)]",
        "mod imp { pub struct Socket; }",
        "#[cfg(windows)]",
        "mod imp { pub struct Socket; }",
        "fn main() { imp::Socket::open(); }",
      ),
    });
    expect(
      app.readAt("src/main.rs", "imp::Socket::open", "scoped_identifier")
        .outcomes,
    ).toEqual([{ kind: "member" }]);
  });

  it("takes a cfg of more than twelve options as one some build compiles, without checking which options exclude each other", async () => {
    const features = "abcdefghijk"
      .split("")
      .map((letter) => `feature = "${letter}"`)
      .join(", ");
    const app = await project({
      "src/main.rs": lines(
        "#[cfg(all(unix, windows))]",
        "fn never() {}",
        `#[cfg(all(unix, windows, ${features}))]`,
        "fn unchecked() {}",
        "fn main() { never(); unchecked(); }",
      ),
    });
    expect(
      app.resolvesTo(app.key("src/main.rs", "never();", "identifier")),
    ).toEqual([]);
    expect(
      app.resolvesTo(app.key("src/main.rs", "unchecked();", "identifier")),
    ).toEqual([app.key("src/main.rs", "fn unchecked", "function_item")]);
  });
});

describe("files that fail", () => {
  it("lists a file that fails to parse as unread with its reason, and reads the rest", async () => {
    const parse = async (source: string, file: string) => {
      if (file.endsWith("broken.rs")) {
        throw new Error("the parser gave up");
      }
      return parseRust(source);
    };
    fixture = await rustFixture(
      {
        "src/main.rs": lines(
          "mod broken;",
          "mod fine;",
          "fn main() { fine::go(); }",
        ),
        "src/broken.rs": "pub fn go() {}\n",
        "src/fine.rs": "pub fn go() {}\n",
      },
      parse,
    );
    const app = fixture;
    expect(app.read.unread).toEqual([
      {
        path: app.path("src/broken.rs"),
        reason: "it cannot be parsed: the parser gave up",
      },
    ]);
    const go = app.key("src/fine.rs", "pub fn go", "function_item");
    expect(
      app.resolvesTo(app.key("src/main.rs", "fine::go", "scoped_identifier")),
    ).toEqual([go]);
  });
});
