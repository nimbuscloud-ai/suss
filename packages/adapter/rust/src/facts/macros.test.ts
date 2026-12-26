import { describe, expect, it } from "vitest";

import { expressionFacts } from "../macros/__fixtures__/expressionFacts.js";

import type { MacroDeclaration } from "../macros/forms.js";

const PACK_MACROS: readonly MacroDeclaration[] = [
  { path: ["parcel_json::doc", "doc"], form: "jsonBody" },
  { path: ["once::once_static", "once_static"], form: "items" },
];

describe("standard library macros", () => {
  it("reads format! as a call whose value is a template, with positional, named and captured holes", async () => {
    const at = await expressionFacts(`
fn track(base: &str, id: u64, leg: u8) -> String {
    format!("{}/parcels/{id}/legs/{leg}", base, leg = leg + 1)
}
`);
    const call = 'format!("{}/parcels/{id}/legs/{leg}", base, leg = leg + 1)';
    expect(at.rowsAt("call", call)).toEqual([[call, "format"]]);
    expect(at.rowsAt("callKeywordArg", call)).toEqual([
      [call, "leg", "leg + 1"],
    ]);
    expect(at.rows("holeAt")).toEqual([
      [call, "0", "base"],
      [call, "2", "id"],
      [call, "4", "leg + 1"],
    ]);
    expect(at.rows("partAt")).toEqual([
      [call, "1", "/parcels/"],
      [call, "3", "/legs/"],
    ]);
  });

  it("keys a captured name at its place in the format string", async () => {
    const at = await expressionFacts(
      'fn label(id: u64) -> String { format!("#{id}") }\n',
    );
    expect(at.rows("holeAt").map(([, , hole]) => hole)).toEqual(["id"]);
  });

  it("states no template when a captured name comes after an escape, or a hole has no argument", async () => {
    const at = await expressionFacts(
      'fn label(id: u64) -> String { let a = format!("\\t{id}"); format!("{}-{}", id) }\n',
    );
    expect(at.rows("holeAt")).toEqual([]);
    expect(at.rows("call").map(([, callee]) => callee)).toEqual([
      "format",
      "format",
    ]);
  });

  it("reads a hole written with an argument's position", async () => {
    const at = await expressionFacts(
      'fn label(id: u64) -> String { format!("{0}-{0}", id) }\n',
    );
    const call = 'format!("{0}-{0}", id)';
    expect(at.rows("holeAt")).toEqual([
      [call, "0", "id"],
      [call, "2", "id"],
    ]);
    expect(at.rows("partAt")).toEqual([[call, "1", "-"]]);
  });

  it("states no template for a format string with a width taken from an argument", async () => {
    const at = await expressionFacts(
      'fn pad(w: usize) -> String { format!("{:1$}", "box", w) }\n',
    );
    expect(at.rows("holeAt")).toEqual([]);
    expect(at.rows("call").map(([, callee]) => callee)).toEqual(["format"]);
  });

  it("reads println! and write! as calls without a template", async () => {
    const at = await expressionFacts(`
fn report(out: &mut Out, n: u32) { println!("{} parcels", n); write!(out, "{}", n); }
`);
    expect(at.rows("call").map(([, callee]) => callee)).toEqual([
      "println",
      "write",
    ]);
    expect(at.rows("holeAt")).toEqual([]);
  });

  it("joins concat!'s arguments into a template", async () => {
    const at = await expressionFacts(
      'const ROUTE: &str = concat!("/depots/", 7, "/", DEPOT);\n',
    );
    expect(
      at.rows("partAt").map(([, position, text]) => [position, text]),
    ).toEqual([
      ["0", "/depots/"],
      ["1", "7"],
      ["2", "/"],
    ]);
    expect(
      at.rows("holeAt").map(([, position, value]) => [position, value]),
    ).toEqual([["3", "DEPOT"]]);
  });

  it("reads env! and option_env! as calls, never as reads of the environment at run time", async () => {
    const at = await expressionFacts(
      'const HOME: &str = env!("DEPOT_HOME");\nconst KEY: Option<&str> = option_env!("DEPOT_KEY");\n',
    );
    expect(at.rows("call").map(([, callee]) => callee)).toEqual([
      "env",
      "option_env",
    ]);
    expect(at.rows("environmentObject")).toEqual([]);
    expect(at.rows("readsKeyed")).toEqual([]);
  });

  it("reads vec! as the list it builds, and a macro under std:: the same way", async () => {
    const at = await expressionFacts(
      "fn stops() -> Vec<Stop> { let a = vec![north, south]; std::vec![west] }\n",
    );
    expect(at.rowsAt("holdsProperty", "vec![north, south]")).toEqual([
      ["vec![north, south]", "0", "north"],
      ["vec![north, south]", "1", "south"],
    ]);
    expect(at.rowsAt("holdsProperty", "[north, south]")).toEqual([]);
    expect(at.macros.map((read) => [read.path, read.form])).toEqual([
      ["vec", "list"],
      ["std::vec", "list"],
    ]);
  });

  it("leaves vec! opaque when its tokens don't parse as a list", async () => {
    const at = await expressionFacts(
      "fn stops() -> Vec<Stop> { vec![north south] }\n",
    );
    expect(at.rows("holdsProperty")).toEqual([]);
    expect(at.macros).toEqual([
      expect.objectContaining({
        path: "vec",
        form: "opaque",
        reason: "its tokens don't parse in the form its macro is read in",
      }),
    ]);
  });

  it("reads only the value matches! tests, and none of stringify!'s tokens", async () => {
    const at = await expressionFacts(`
fn arrived(leg: Leg) -> bool {
    let name = stringify!(dispatch(leg));
    matches!(leg.status, Status::Done(_) | Status::Held { .. })
}
`);
    expect(at.rows("call").map(([, callee]) => callee)).toEqual(["matches"]);
    expect(at.rows("callArg").map(([, , value]) => value)).toEqual([
      "leg.status",
    ]);
    expect(at.macros.map((read) => [read.path, read.form])).toEqual([
      ["stringify", "opaque"],
      ["matches", "argumentList"],
    ]);
  });
});

describe("macros a pack lists", () => {
  it("reads a JSON body as the object it writes, with each value read as Rust", async () => {
    const at = await expressionFacts(
      `
fn body(parcel: &Parcel) -> Value {
    doc!({ "id": parcel.id, "legs": [first, null], "dims": { "w": 2 }, (key()): 1 })
}
`,
      { macros: PACK_MACROS },
    );
    const call =
      'doc!({ "id": parcel.id, "legs": [first, null], "dims": { "w": 2 }, (key()): 1 })';
    expect(at.rowsAt("holdsProperty", call)).toEqual([
      [call, "id", "parcel.id"],
      [call, "legs", "[first, null]"],
      [call, "dims", '{ "w": 2 }'],
    ]);
    expect(at.rowsAt("holdsProperty", "[first, null]")).toEqual([
      ["[first, null]", "0", "first"],
      ["[first, null]", "1", "null"],
    ]);
    expect(at.rows("computedKeyAt")).toEqual([[call, "3", "key()"]]);
    expect(at.rows("call").map(([, callee]) => callee)).toEqual(["key"]);
  });

  it("reads a list with a trailing comma, and a JSON body that is one value", async () => {
    const at = await expressionFacts(
      'fn body(id: u64) -> Value { let a = doc!({ "id": id, }); doc!(id) }\n',
      { macros: PACK_MACROS },
    );
    expect(at.rows("holdsProperty")).toEqual([
      ['doc!({ "id": id, })', "id", "id"],
    ]);
    expect(at.rows("writtenValue").flat()).toEqual(["doc!(id)"]);
  });

  it("reads a key written as several tokens as a key the program works out", async () => {
    const at = await expressionFacts(
      "fn body(leg: &Leg) -> Value { doc!({ leg.code(): 1 }) }\n",
      { macros: PACK_MACROS },
    );
    expect(at.rows("computedKeyAt")).toEqual([
      ["doc!({ leg.code(): 1 })", "0", "leg.code()"],
    ]);
  });

  it.each([
    ["a value that isn't one expression", 'doc!({ "id": a b })'],
    ["a key that isn't one expression", "doc!({ (a b): 1 })"],
    ["an element that isn't one expression", "doc!([a b])"],
    ["an empty body", "doc!()"],
    ["an entry without a colon", 'doc!({ "id" })'],
    ["an entry without a key", "doc!({ : 1 })"],
    ["two commas in an object", 'doc!({ "a": 1,, "b": 2 })'],
    ["two commas in an array", "doc!([1,, 2])"],
  ])("leaves a JSON body opaque for %s", async (_what, call) => {
    const at = await expressionFacts(`fn body() -> Value { ${call} }\n`, {
      macros: PACK_MACROS,
    });
    expect(at.rows("holdsProperty")).toEqual([]);
    expect(at.macros).toEqual([
      expect.objectContaining({
        form: "opaque",
        reason: "a part of its JSON body doesn't parse",
      }),
    ]);
  });

  it("leaves a JSON body opaque when no pack lists its macro", async () => {
    const at = await expressionFacts(
      'fn body(id: u64) -> Value { doc!({ "id": id }) }\n',
    );
    expect(at.rows("holdsProperty")).toEqual([]);
    expect(at.macros).toEqual([
      expect.objectContaining({ path: "doc", form: "opaque" }),
    ]);
  });

  it("reads items written in a macro, with their calls keyed where they are in the file", async () => {
    const at = await expressionFacts(
      "once_static! { static ref COURIER: Courier = Courier::connect(DEPOT_URL); }\n",
      { macros: PACK_MACROS },
    );
    expect(at.rows("call")).toEqual([
      ["Courier::connect(DEPOT_URL)", "Courier::connect"],
    ]);
    expect(at.macros.map((read) => read.form)).toEqual(["items"]);
  });

  it("leaves items opaque when they don't parse", async () => {
    const at = await expressionFacts(
      "once_static! { static ref COURIER: = connect(); }\n",
      { macros: PACK_MACROS },
    );
    expect(at.rows("call")).toEqual([]);
    expect(at.macros).toEqual([
      expect.objectContaining({
        form: "opaque",
        reason: "its tokens don't parse in the form its macro is read in",
      }),
    ]);
  });
});

describe("macros no list mentions", () => {
  it("reads a macro in parentheses as an argument list, name = value included", async () => {
    const at = await expressionFacts(
      'fn find(id: u64) { depot_query!("SELECT 1 WHERE id = $1", id, limit = 5); }\n',
    );
    const call = 'depot_query!("SELECT 1 WHERE id = $1", id, limit = 5)';
    expect(
      at
        .rowsAt("callArg", call)
        .map(([, position, value]) => [position, value]),
    ).toEqual([
      ["0", '"SELECT 1 WHERE id = $1"'],
      ["1", "id"],
    ]);
    expect(at.rowsAt("callKeywordArg", call)).toEqual([[call, "limit", "5"]]);
  });

  it("leaves a macro opaque when its tokens aren't in parentheses or don't parse, and states nothing inside it", async () => {
    const at = await expressionFacts(`
fn log(n: u32) { courier_log!(target: "depot", "{}", n); route_table! { north => dispatch(n) } }
`);
    expect(at.macros).toEqual([
      expect.objectContaining({ path: "courier_log", form: "opaque" }),
      expect.objectContaining({ path: "route_table", form: "opaque" }),
    ]);
    expect(at.rows("call")).toEqual([]);
    expect(at.rows("writtenValue").flat()).toEqual([
      'courier_log!(target: "depot", "{}", n)',
      "route_table! { north => dispatch(n) }",
    ]);
  });

  it("leaves a macro opaque when its tokens have a syntax error", async () => {
    const at = await expressionFacts("fn log() { courier_log!(a ] b); }\n");
    expect(at.macros).toEqual([
      expect.objectContaining({
        form: "opaque",
        reason: "its tokens have a syntax error",
      }),
    ]);
  });

  it("puts a closure written in a macro's arguments in the enclosing function", async () => {
    const at = await expressionFacts(
      "fn watch() { spawn_task!(|| ping(DEPOT)); }\n",
    );
    expect(at.rows("containsFn").map(([, inner]) => inner)).toEqual([
      "|| ping(DEPOT)",
    ]);
    expect(at.rows("makesCall").map(([, call]) => call)).toEqual([
      "spawn_task!(|| ping(DEPOT))",
      "ping(DEPOT)",
    ]);
  });

  it("skips a match arm that panics", async () => {
    const at = await expressionFacts(
      'fn zone(n: u8) -> Zone { match n { 0 => Zone::North, _ => unreachable!("zone {}", n) } }\n',
    );
    expect(at.rows("conditionalBranch").map(([, value]) => value)).toEqual([
      "Zone::North",
    ]);
  });
});

describe("attributes", () => {
  const SOURCE = [
    "#[derive(Debug, serde::Serialize)]",
    '#[cfg_attr(feature = "wire", depot(rename_all = "camelCase"))]',
    '#[doc = "A parcel."]',
    '#[cfg(feature = "wire")]',
    "pub struct Parcel {",
    '    #[depot(rename = "w", skip)]',
    "    weight: u32,",
    "}",
    "",
    '#[courier::route("/parcels/{id}", method = "GET")]',
    "#[courier::traced]",
    "async fn fetch_parcel() -> Parcel { todo!() }",
    "",
  ].join("\n");

  it("states each attribute as a decorator of its item, with name = value as a keyword argument", async () => {
    const at = await expressionFacts(SOURCE);
    const route = 'courier::route("/parcels/{id}", method = "GET")';
    const fetch = "async fn fetch_parcel() -> Parcel { todo!() }";
    expect(
      at.rows("decoratedWith").map(([item, by]) => [item?.split("\n")[0], by]),
    ).toEqual([
      ["pub struct Parcel {", "Debug"],
      ["pub struct Parcel {", "serde::Serialize"],
      ["pub struct Parcel {", 'depot(rename_all = "camelCase")'],
      ["weight: u32", 'depot(rename = "w", skip)'],
      [fetch, route],
      [fetch, "courier::traced"],
    ]);
    expect(at.rowsAt("callKeywordArg", route)).toEqual([
      [route, "method", '"GET"'],
    ]);
    expect(at.rowsAt("callArg", route)).toEqual([
      [route, "0", '"/parcels/{id}"'],
    ]);
  });

  it("records each attribute it reads, and skips doc and cfg", async () => {
    const at = await expressionFacts(SOURCE);
    expect(
      at.macros
        .filter((read) => read.form === "attribute")
        .map((read) => read.path),
    ).toEqual([
      "derive",
      "depot",
      "depot",
      "courier::route",
      "courier::traced",
    ]);
  });

  it("skips an attribute without an item after it", async () => {
    const at = await expressionFacts("struct Crate;\n#[depot]\n");
    expect(at.rows("decoratedWith")).toEqual([]);
    expect(at.macros).toEqual([]);
  });

  it("states an attribute whose tokens don't parse as an opaque decorator", async () => {
    const at = await expressionFacts("#[depot(weight > = )]\nstruct Crate;\n");
    expect(at.rows("decoratedWith")).toEqual([
      ["struct Crate;", "#[depot(weight > = )]"],
    ]);
    expect(at.macros).toEqual([
      expect.objectContaining({ path: "depot", form: "opaque" }),
    ]);
  });

  it("states the arguments that parse of an attribute that writes a type among them", async () => {
    const at = await expressionFacts(
      [
        "#[courier::route(",
        "    get,",
        "    sends((status = 200, body = Vec<Parcel>)),",
        '    path = "/parcels",',
        ")]",
        "fn parcels() {}",
        "",
      ].join("\n"),
    );
    expect(
      at.rows("callArg").map(([, position, value]) => [position, value]),
    ).toEqual([["0", "get"]]);
    expect(
      at.rows("callKeywordArg").map(([, name, value]) => [name, value]),
    ).toEqual([["path", '"/parcels"']]);
    expect(at.rows("decoratedWith")).toHaveLength(1);
  });
});
