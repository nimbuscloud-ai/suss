import { describe, expect, it } from "vitest";

import { type CaseFiles, checkFactContract } from "@suss/resolution";

import { lines, rustFixture } from "../__fixtures__/rustProject.js";

function lib(...text: string[]): CaseFiles {
  return { "src/lib.rs": lines(...text) };
}

/** Rust's own spelling of each case the contract states. */
const SOURCES: Record<string, CaseFiles> = {
  "two functions, one parameter name": lib(
    "fn outer(loader: u8) {}",
    "fn inner(loader: u8) {}",
  ),
  "a name read inside a function": lib("fn handler(order: u8) -> u8 { order }"),
  "a function calling its parameter": lib(
    "fn guard(run: impl Fn(u8)) { run(1) }",
  ),
  "a name bound to a call": lib("static REGISTRY: Registry = build();"),
  "a written-out sequence": lib("static ITEMS: [&str; 2] = [FIRST, SECOND];"),
  "a module exporting a name": lib("pub fn build() {}"),
  "a class declaring a method": lib(
    "pub struct Loader;",
    "impl Loader { pub fn load(&self) {} }",
  ),
  "a class constructed with an argument": lib(
    "struct Loader(String);",
    "static LOADER: Loader = Loader(SOURCE);",
  ),
  "a name declared as a fallback": lib(
    "static CLIENT: Client = CACHED.unwrap_or(build());",
  ),
  "a property written through a name": lib(
    "struct ReportJob { retries: u8 }",
    "fn setup() {",
    "    let mut job = ReportJob { retries: 0 };",
    "    job.retries = 3;",
    "}",
  ),
  "a class extending another": lib(
    "trait User { fn save(&self) {} }",
    "struct Admin;",
    "impl User for Admin {}",
  ),
  "a value another file declares": {
    "src/source.rs": lines("pub static VALUE: u8 = 1;"),
    "src/lib.rs": lines("mod source;", "static RENAMED: u8 = source::VALUE;"),
  },
  "a table of functions called by a key worked out at run time": lib(
    "fn on_created(_: u8) {}",
    "fn on_deleted(_: u8) {}",
    "fn dispatch(kind: &str, payload: u8) {",
    '    let table: HashMap<&str, fn(u8)> = HashMap::from([("created", on_created as fn(u8)), ("deleted", on_deleted)]);',
    "    table[kind](payload)",
    "}",
  ),
  "a function written into a table under a computed key": lib(
    "static REGISTRY: Mutex<Vec<fn()>> = Mutex::new(Vec::new());",
    "fn register(name: usize, handler: fn()) {",
    "    REGISTRY.lock().unwrap()[name] = handler;",
    "}",
  ),
  "a list written with a spread": lib(
    "static ITEMS: Vec<&str> = [FIRST].into_iter().chain(REST).collect();",
  ),
  "an object written with a spread": lib(
    "struct Options { a: u8, b: u8 }",
    "static OPTIONS: Options = Options { a: FIRST, ..REST };",
  ),
  "a template string with a hole": lib(
    "static USER_ID: u64 = lookup();",
    'static PATH: String = format!("/users/{}/posts", USER_ID);',
  ),
  "a callback given each element of a list": lib(
    "fn first(users: Vec<String>) -> Vec<String> {",
    "    users.into_iter().map(|user| user).collect()",
    "}",
  ),
  "a callback given the parts of each element of a list": lib(
    "fn names(pairs: Vec<(String, String)>) -> Vec<String> {",
    "    pairs.into_iter().map(|(name, kind)| name).collect()",
    "}",
  ),
  "a callback given each position in a list": lib(
    "fn positions(users: Vec<String>) -> Vec<usize> {",
    "    users.iter().enumerate().map(|(at, user)| at).collect()",
    "}",
  ),
  "a call made on what another call returns": lib(
    "static QUERY: Query = build().r#where(FIRST);",
  ),
  "a function comparing its two parameters": lib(
    "fn same(left: u8, right: u8) -> bool { left == right }",
  ),
};

/** The cases Rust's facts do not satisfy, each with why. */
const KNOWN_GAPS: Record<string, string> = {
  "a class constructed with an argument":
    "a struct literal sets fields by name and passes no argument, and a tuple struct's fields are not yet stated as the parameters of the function its name is",
  "a name declared as a fallback":
    "Rust writes a fallback as a method call, cached.unwrap_or(build()), so the source has two calls and the case takes the first, which is the fallback rather than its branch",
  "a property written through a name":
    "no Rust fact states a write to a field yet, job.retries = 3",
  "a table of functions called by a key worked out at run time":
    "Rust has no map literal, and a table is HashMap::from over a list of pairs, a call that only a pack can read as a table",
  "a function written into a table under a computed key":
    "a Rust registry is a HashMap or a Vec that a call builds and insert or push fills, which only a pack knows, and xs[i] = v is not stated yet either",
  "a list written with a spread":
    "a Rust array cannot spread another collection, and [first].into_iter().chain(rest) is calls",
  "a callback given each element of a list":
    "neither a for loop's pattern nor a closure an iterator adapter calls is stated as given each element yet",
  "a callback given the parts of each element of a list":
    "a tuple pattern that takes an element apart, |(name, kind)|, is not stated as given its parts yet",
  "a callback given each position in a list":
    "enumerate() is a library call, and the position in a pattern taken apart is not stated yet",
  "a call made on what another call returns":
    "where is a keyword in Rust, so the method is written r#where, and the facts keep the r# in a member's name",
};

describe("the Rust adapter satisfies the fact contract", () => {
  it("keys every fact the way the rules expect", async () => {
    const failures = await checkFactContract(
      SOURCES,
      async (files) => {
        const fixture = await rustFixture(files);
        fixture.remove();
        return fixture.db;
      },
      { known: KNOWN_GAPS },
    );
    expect(failures).toEqual([]);
  });
});
