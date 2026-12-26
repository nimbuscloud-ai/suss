/**
 * The Rust copy of the CLI's cross-language test of the value ops over
 * the facts, asked the same questions about the same call. Rust writes
 * the object as a struct literal, a component as a path into a module,
 * and the text with `format!`. An import gives a path only for
 * another crate.
 */

import { afterAll, describe, expect, it } from "vitest";

import { factValueOps } from "@suss/recognize/ops";

import {
  JSON_MACROS,
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

import type { ValueOps } from "@suss/extractor";
import type { PackProject } from "../__fixtures__/packProject.js";

const OBJECT =
  'Options { label: format!("{KIND} x"), count: 2, render: || None, comp: things::thing, named: named, made: make_render() }';

const USE = lines(
  "mod things;",
  "",
  'const KIND: &str = "primary";',
  "",
  "fn named() -> Option<u8> { None }",
  "",
  "fn keep<T>(value: T) -> T { value }",
  "",
  "fn make_render() -> impl Fn() -> Option<u8> { || None }",
  "",
  "fn main() {",
  `    register(${OBJECT});`,
  `    let options = ${OBJECT};`,
  "    register(keep(options));",
  "}",
);

const THINGS = "pub fn thing() {}\n";

afterAll(removePackProjects);

/** The first argument of each call to `callee` in the file, in source order. */
function argumentsOf(
  at: PackProject,
  relative: string,
  callee: string,
): (ValueOps | null)[] {
  return at.calls(relative, callee).map((call) => call.valueAt(0) ?? null);
}

/** What each of the five members says about the object a call is handed. */
function readingsOf(argument: ValueOps | null) {
  const object = argument?.object?.() ?? null;
  const property = (name: string) => object?.property(name) ?? null;
  const isFunction = (name: string) =>
    (property(name)?.function?.() ?? null) !== null;
  return {
    keys: object?.entries("nothing").map((entry) => entry.key) ?? null,
    label: property("label")?.evaluated?.() ?? null,
    count: property("count")?.evaluated?.() ?? null,
    functions: ["render", "named", "made", "label"].filter(isFunction),
    component: property("comp")?.source?.() ?? null,
  };
}

/** The encoding a value is written with, and the keys of what went in. */
function encodingOf(argument: ValueOps | null) {
  const encoded = argument?.encoded?.() ?? null;
  return encoded === null
    ? null
    : {
        codec: encoded.codec,
        keys: encoded.value.entries("nothing").map((entry) => entry.key),
      };
}

const READ_IN_RUST = {
  keys: ["label", "count", "render", "comp", "named", "made"],
  label: "primary x",
  count: 2,
  functions: ["render", "named", "made"],
  component: "things::thing",
};

describe("the value ops over Rust's facts", () => {
  it("read an object written in place the way the other languages do", async () => {
    const at = await packProject({
      "src/main.rs": USE,
      "src/things.rs": THINGS,
    });
    const [written] = argumentsOf(at, "src/main.rs", "register");

    expect(readingsOf(written ?? null)).toEqual(READ_IN_RUST);
  });

  it("say which crate's module a value was imported from, and none for the project's own", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "mod things;",
        "use relay::parts::Wheel;",
        "",
        "fn main() {",
        "    register(Wheel);",
        "    register(relay::parts::Axle);",
        "    register(things::thing);",
        "}",
      ),
      "src/things.rs": THINGS,
    });

    expect(
      argumentsOf(at, "src/main.rs", "register").map(
        (value) => value?.importedFrom?.() ?? null,
      ),
    ).toEqual(["relay::parts", "relay::parts", null]);
  });

  it("follow an object through a name and a function that returns its argument", async () => {
    const at = await packProject({
      "src/main.rs": USE,
      "src/things.rs": THINGS,
    });
    const [, kept] = argumentsOf(at, "src/main.rs", "register");

    expect(readingsOf(kept ?? null)).toEqual(READ_IN_RUST);
  });

  it("read what serde_json was handed, through a name, an unwrap and a map_err too, and no other crate's encoder", async () => {
    const at = await packProject(
      {
        "src/main.rs": lines(
          "use serde_json::json;",
          "",
          "fn main() -> Result<(), Error> {",
          '    let kept = serde_json::to_string_pretty(&json!({"b": 2})).unwrap();',
          '    send(serde_json::to_string(&json!({"a": 1})));',
          "    send(&kept, 1);",
          '    send(serde_json::to_vec(&json!({"c": 3})).map_err(wrapped)?);',
          '    send(relay::to_string(&json!({"d": 4})));',
          "    Ok(())",
          "}",
        ),
      },
      { macros: JSON_MACROS },
    );

    expect(argumentsOf(at, "src/main.rs", "send").map(encodingOf)).toEqual([
      { codec: "json", keys: ["a"] },
      { codec: "json", keys: ["b"] },
      { codec: "json", keys: ["c"] },
      null,
    ]);
  });

  it("read a statement's pieces off what a project function returns", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "fn ledger_query() -> String {",
        '    "SELECT * FROM ledger".to_string()',
        "}",
        "",
        "fn by_side(side: &str) -> String {",
        '    format!("SELECT id FROM tapes WHERE side = {side}")',
        "}",
        "",
        "fn main() {",
        "    run(ledger_query());",
        '    run(by_side("a"));',
        "}",
      ),
    });
    const piecesOf = (statement: ValueOps | null) => ({
      parts: statement?.parts?.() ?? null,
      holes: statement?.interpolated?.().length ?? null,
    });

    expect(argumentsOf(at, "src/main.rs", "run").map(piecesOf)).toEqual([
      { parts: ["SELECT * FROM ledger"], holes: 0 },
      { parts: ["SELECT id FROM tapes WHERE side = ", ""], holes: 1 },
    ]);
  });

  it("say which parameter of a function a value is", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "fn handle(first: u8, second: u8) {",
        "    take(second);",
        "    take(first);",
        "    take(other);",
        "}",
      ),
    });
    const handle = factValueOps(
      at.keyAt("src/main.rs", "fn handle", "function_item"),
      at.source,
    );

    expect(
      argumentsOf(at, "src/main.rs", "take").map((value) =>
        value?.parameterAt?.(handle),
      ),
    ).toEqual([1, 0, null]);
    expect(handle.elements?.("Chip")).toEqual([]);
  });

  it("say where a value is declared, through a renamed import, in its own file, and as a field of a struct", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "mod things;",
        "use things::thing as renamed;",
        "",
        "fn local() {}",
        "",
        "const CARD: Card = Card { root: local };",
        "",
        "fn main() {",
        "    register(renamed);",
        "    register(local);",
        "    register(CARD.root);",
        "    register(relay::missing);",
        "}",
      ),
      "src/things.rs": THINGS,
    });

    expect(
      argumentsOf(at, "src/main.rs", "register").map(
        (value) => value?.declaration?.() ?? null,
      ),
    ).toEqual([
      { file: at.path("src/things.rs"), name: "thing" },
      { file: at.path("src/main.rs"), name: "local" },
      { file: at.path("src/main.rs"), name: "local" },
      null,
    ]);
  });
});
