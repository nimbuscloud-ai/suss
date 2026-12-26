import { describe, expect, it } from "vitest";

import { literalOf, takenOverUnread } from "@suss/values";

import { CARGO_TOML, lines } from "../__fixtures__/rustProject.js";
import { parseRust } from "../parser.js";
import {
  evaluatedProject,
  render,
  sentValue as sent,
} from "./__fixtures__/evaluatedProject.js";
import {
  calledDefinition,
  evaluatedValue,
  forgetEvaluations,
  stringValueOf,
  writtenNodeOf,
} from "./evaluator.js";
import { parsedNodeOf } from "./nodes.js";

describe("strings and paths", () => {
  it("reads a literal through a let", async () => {
    expect(
      await sent(
        "fn main() {",
        '    let route = "/parcels";',
        "    send(route);",
        "}",
      ),
    ).toBe("/parcels");
  });

  it("reads format! as a template, a named hole and a captured name included", async () => {
    expect(
      await sent(
        "fn main(id: u32) {",
        '    let base = "/depots";',
        '    let route = format!("{}/crates/{id}/{kind}", base, kind = "open");',
        "    send(route);",
        "}",
      ),
    ).toBe("/depots/crates/{id}/open");
  });

  it("reads concat! and a string built with +", async () => {
    expect(
      await sent("fn main() {", '    send(concat!("/a", "/b", 3));', "}"),
    ).toBe("/a/b3");
    expect(
      await sent(
        "fn main() {",
        '    let head = String::from("/bins");',
        '    send(head + "/" + "lids");',
        "}",
      ),
    ).toBe("/bins/lids");
  });

  it("leaves a string as it is through to_string, to_owned, into and String::from", async () => {
    expect(
      await sent(
        "fn main() {",
        '    let a = "/x".to_string();',
        "    let b: String = a.to_owned().into();",
        "    send(String::from(b));",
        "}",
      ),
    ).toBe("/x");
  });

  it("joins a path, and a URL by the URL's rules", async () => {
    expect(
      await sent(
        "use std::path::Path;",
        'fn main() { send(Path::new("/srv").join("static")); }',
      ),
    ).toBe("/srv/static");
    expect(
      await sent(
        "use url::Url;",
        "fn main() {",
        '    let base = Url::parse("https://depot.test/api/v1/").unwrap();',
        '    send(base.join("crates").unwrap());',
        "}",
      ),
    ).toBe("https://depot.test/api/v1/crates");
    expect(
      await sent(
        "use url::Url;",
        'fn main() { send(Url::parse("https://depot.test/api/v1").unwrap().join("crates").unwrap()); }',
      ),
    ).toBe("https://depot.test/api/crates");
  });

  it("reads a const from the facts, and leaves out one only a test build has", async () => {
    expect(
      await sent(
        "#[cfg(test)]",
        'const ROOT: &str = "http://localhost";',
        "#[cfg(not(test))]",
        'const ROOT: &str = "https://depot.test";',
        'fn main() { send(format!("{ROOT}/crates")); }',
      ),
    ).toBe("https://depot.test/crates");
  });

  it("gives each value a function returns when a cfg picks between them, and none only a test build has", async () => {
    expect(
      await sent(
        "fn root() -> &'static str {",
        '    #[cfg(feature = "local")]',
        '    { return "http://localhost"; }',
        '    #[cfg(not(feature = "local"))]',
        '    "https://depot.test"',
        "}",
        "fn main() { send(root()); }",
      ),
    ).toBe("(http://localhost|https://depot.test)");
    expect(
      await sent(
        "fn root() -> &'static str {",
        "    #[cfg(test)]",
        '    return "http://localhost";',
        "    #[cfg(not(test))]",
        '    return "https://depot.test";',
        "}",
        "fn main() { send(root()); }",
      ),
    ).toBe("https://depot.test");
  });

  it("gives each value of a name when a cfg picks between its lets, and both when only one build writes it again", async () => {
    expect(
      await sent(
        "fn main() {",
        '    #[cfg(feature = "v2")]',
        '    let path = "/v2";',
        '    #[cfg(not(feature = "v2"))]',
        '    let path = "/v1";',
        "    send(path);",
        "}",
      ),
    ).toBe("(/v1|/v2)");
    expect(
      await sent(
        "fn main() {",
        '    let mut path = "/v1";',
        '    #[cfg(feature = "v2")]',
        '    { path = "/v2"; }',
        "    send(path);",
        "}",
      ),
    ).toBe("(/v1|/v2)");
  });

  it("reads what a cfg'd statement sends on its own side of the cfg", async () => {
    expect(
      await sent(
        "fn main() {",
        '    #[cfg(feature = "v1")]',
        '    let path = "/v1";',
        '    #[cfg(not(feature = "v1"))]',
        '    { let path = "/v2"; send(path); }',
        "}",
      ),
    ).toBe("/v2");
  });

  it("reads a static and a const in another module", async () => {
    expect(
      await sent(
        "mod paths {",
        '    pub static BINS: &str = "/bins";',
        '    pub const LIDS: &str = "/lids";',
        "}",
        'fn main() { send(format!("{}{}", paths::BINS, paths::LIDS)); }',
      ),
    ).toBe("/bins/lids");
  });
});

describe("statuses", () => {
  it("reads a StatusCode constant by the crate it is imported from", async () => {
    expect(
      await sent(
        "use axum::http::StatusCode;",
        "fn main() { send(StatusCode::CREATED); }",
      ),
    ).toBe("201");
    expect(await sent("fn main() { send(http::StatusCode::NOT_FOUND); }")).toBe(
      "404",
    );
    expect(
      await sent(
        "use reqwest::StatusCode;",
        "fn main() { send(StatusCode::from_u16(418).unwrap()); }",
      ),
    ).toBe("418");
  });

  it("leaves a project's own StatusCode alone", async () => {
    expect(
      await sent(
        "mod codes { pub struct StatusCode; impl StatusCode { pub const CREATED: u16 = 7; } }",
        "use codes::StatusCode;",
        "fn main() { send(StatusCode::CREATED); }",
      ),
    ).not.toBe("201");
  });

  it("reads an if and a match as values", async () => {
    expect(
      await sent(
        "fn main(fresh: bool) {",
        "    let status = if fresh { 200 } else { 304 };",
        "    send(status);",
        "}",
      ),
    ).toBe("200|304");
    expect(
      await sent(
        "fn main(level: u8) {",
        "    let status = match level { 0 => 200, 1 => { let warn = 429; warn } _ => return };",
        "    send(status);",
        "}",
      ),
    ).toBe("200|429");
  });
});

describe("enum patterns", () => {
  const FAULT = [
    "enum Fault { Missing, Store(String), Invalid { field: u8 } }",
    "impl Fault {",
    "    fn status(&self) -> u16 {",
    "        match self {",
    "            Fault::Missing => 404,",
    "            Fault::Store(_) => 500,",
    "            Fault::Invalid { .. } => 422,",
    "        }",
    "    }",
    "}",
    "fn status_of(fault: Fault) -> u16 {",
    "    match fault { Fault::Missing => 404, Fault::Store(_) | Fault::Invalid { .. } => 500 }",
    "}",
  ];

  it("keeps the one arm a value settled to one variant matches", async () => {
    expect(
      await sent(...FAULT, "fn main() { send(status_of(Fault::Missing)); }"),
    ).toBe("404");
    expect(
      await sent(
        ...FAULT,
        'fn main() { send(status_of(Fault::Store("down".into()))); }',
      ),
    ).toBe("500");
    expect(
      await sent(
        ...FAULT,
        "fn main() { send(status_of(Fault::Invalid { field: 1 })); }",
      ),
    ).toBe("500");
  });

  it("reads match self against the receiver a method is called on", async () => {
    expect(
      await sent(
        ...FAULT,
        "fn main() {",
        "    let fault = Fault::Store(String::new());",
        "    send(fault.status());",
        "}",
      ),
    ).toBe("500");
  });

  it("binds a variant's field in its arm, and an if let", async () => {
    expect(
      await sent(
        "enum Shelf { Top(&'static str), Bottom }",
        "fn main() {",
        '    let shelf = Shelf::Top("/top");',
        '    let route = match shelf { Shelf::Top(path) => path, Shelf::Bottom => "/bottom" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/top");
    expect(
      await sent(
        "fn main() {",
        '    let found = Some("/found");',
        '    let route = if let Some(path) = found { path } else { "/lost" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/found");
  });

  it("keeps both arms when the variant isn't settled", async () => {
    expect(
      await sent(
        "enum Lane { Fast, Slow }",
        "fn main(lane: Lane) {",
        '    let route = match lane { Lane::Fast => "/fast", Lane::Slow => "/slow" };',
        "    send(route);",
        "}",
      ),
    ).toBe("(/fast|/slow)");
  });

  it("takes `_` as an alternative and after `@`, where it matches any value", async () => {
    expect(
      await sent(
        "enum Lane { Fast, Slow, Shut }",
        "fn main() {",
        '    let named = match "/fast" { route @ _ => route };',
        '    let either = match Lane::Shut { Lane::Slow | _ => "/any", Lane::Shut => "/shut" };',
        "    match 3 { _ | _ => {} }",
        '    send(format!("{named}{either}"));',
        "}",
      ),
    ).toBe("/fast/any");
  });
});

describe("a Result or an Option", () => {
  const LOAD = [
    "enum Fault { Stale }",
    "fn load(fresh: bool) -> Result<&'static str, Fault> {",
    "    if fresh {",
    "        return Err(Fault::Stale);",
    "    }",
    '    Ok("/light")',
    "}",
  ];

  it("reads ? and unwrap off the Ok side only", async () => {
    expect(
      await sent(
        ...LOAD,
        "fn main(fresh: bool) -> Result<(), Fault> {",
        "    let route = load(fresh)?;",
        "    send(route);",
        "    Ok(())",
        "}",
      ),
    ).toBe("/light");
    expect(
      await sent(
        ...LOAD,
        "fn main(fresh: bool) { send(load(fresh).unwrap()); }",
      ),
    ).toBe("/light");
  });

  it("keeps an Err as the value a name has", async () => {
    expect(
      await sent(
        ...LOAD,
        "fn main() {",
        "    let failed: Result<&str, Fault> = Err(Fault::Stale);",
        "    send(failed);",
        "}",
      ),
    ).toBe("{(variant): Err, Err::0: {(variant): Stale}}");
  });

  it("gives unwrap_or both sides, or the one a settled value has", async () => {
    expect(
      await sent(
        ...LOAD,
        'fn main(fresh: bool) { send(load(fresh).unwrap_or("/dark")); }',
      ),
    ).toBe("(/dark|/light)");
    expect(
      await sent(...LOAD, 'fn main() { send(load(true).unwrap_or("/dark")); }'),
    ).toBe("/dark");
    expect(
      await sent('fn main() { send(Some("/kept").unwrap_or("/dark")); }'),
    ).toBe("/kept");
    expect(
      await sent(
        'fn main() { let none: Option<&str> = None; send(none.unwrap_or("/dark")); }',
      ),
    ).toBe("/dark");
    expect(
      await sent('fn main() { send(None.unwrap_or_else(|| "/made")); }'),
    ).toBe("/made");
    expect(
      await sent('fn main() { send(Some("/kept").unwrap_or_default()); }'),
    ).toBe("/kept");
  });

  it("matches on what a function returns, by its variant", async () => {
    expect(
      await sent(
        ...LOAD,
        "fn main(fresh: bool) {",
        '    let route = match load(fresh) { Ok(path) => path, Err(_) => "/failed" };',
        "    send(route);",
        "}",
      ),
    ).toBe("(/failed|/light)");
    expect(
      await sent(
        ...LOAD,
        "fn main() {",
        '    let route = match load(false) { Ok(path) => path, Err(_) => "/failed" };',
        "    send(route);",
        "}",
      ),
    ).toBe("/light");
  });
});

describe("structs", () => {
  it("gives a tuple struct's field the argument at its position", async () => {
    expect(
      await sent(
        "struct Pair(u16, &'static str);",
        "fn main() {",
        '    let pair = Pair(201, "/made");',
        "    send(pair.1);",
        "}",
      ),
    ).toBe("/made");
  });

  it("reads a field of a struct literal", async () => {
    expect(
      await sent(
        "struct Route { path: &'static str }",
        "fn main() {",
        '    let route = Route { path: "/r" };',
        "    send(route.path);",
        "}",
      ),
    ).toBe("/r");
  });
});

describe("reads through a bound project", () => {
  const SOURCE = lines(
    'const ROOT: &str = "/root";',
    "struct Client { base: &'static str }",
    "impl Client {",
    '    fn url(&self) -> String { format!("{}/orders", self.base) }',
    "}",
    "fn count() -> u16 { 7 }",
    "fn main(fresh: bool) {",
    '    let pick = if fresh { ROOT } else { "/other" };',
    "    let fixed = ROOT;",
    "    let made = count();",
    '    let local = "/local";',
    "    send((pick, fixed, made, local));",
    "}",
    "fn send<T>(_: T) {}",
  );

  it("gives the one string a node settles on, the node a name was written as, and the function a call runs", async () => {
    const { app } = await evaluatedProject({
      "Cargo.toml": CARGO_TOML,
      "src/main.rs": SOURCE,
    });
    try {
      const fixed = app.node("src/main.rs", "fixed, made", "identifier");
      const pick = app.node("src/main.rs", "pick, fixed", "identifier");
      expect(stringValueOf(fixed, app.db)).toBe("/root");
      expect(stringValueOf(pick, app.db)).toBeNull();
      const written = writtenNodeOf(fixed, app.db);
      expect(written === null ? null : parsedNodeOf(written)?.text).toBe(
        '"/root"',
      );
      expect(writtenNodeOf(fixed, undefined)).toBeNull();

      const call = app.node("src/main.rs", "count();", "call_expression");
      expect(calledDefinition(call, app.db)?.type).toBe("function_item");
      expect(calledDefinition(call, undefined)).toBeNull();

      forgetEvaluations(app.db);
      expect(stringValueOf(fixed, app.db)).toBe("/root");
    } finally {
      app.remove();
    }
  });

  it("reads only the function itself without the project, and a field under a site the facts don't state as a hole", async () => {
    const { app } = await evaluatedProject({
      "Cargo.toml": CARGO_TOML,
      "src/main.rs": SOURCE,
    });
    try {
      const fixed = app.node("src/main.rs", "fixed, made", "identifier");
      const local = app.node("src/main.rs", "local))", "identifier");
      expect(evaluatedValue(fixed).kind).toBe("hole");
      expect(render(evaluatedValue(local))).toBe("/local");

      const url = app.node(
        "src/main.rs",
        'format!("{}/orders"',
        "macro_invocation",
      );
      expect(render(evaluatedValue(url, app.db, "nowhere"))).toBe(
        "{base}/orders",
      );
      expect(literalOf(evaluatedValue(url, app.db))).toBeNull();
    } finally {
      app.remove();
    }
  });

  it("reads a value in a test file from that file", async () => {
    const project = await evaluatedProject({
      "Cargo.toml": CARGO_TOML,
      "src/main.rs": "fn main() {}\n",
      "tests/smoke.rs": lines(
        'const ROUTE: &str = "/smoke";',
        "#[test]",
        "fn smoke() { let route = ROUTE; send(route); }",
        "fn send<T>(_: T) {}",
      ),
    });
    const { app } = project;
    try {
      expect(
        project.valueOf(app.node("tests/smoke.rs", "route);", "identifier")),
      ).toBe("/smoke");
    } finally {
      app.remove();
    }
  });

  it("reads an argument written inside a macro's tokens", async () => {
    const project = await evaluatedProject({
      "Cargo.toml": CARGO_TOML,
      "src/main.rs": lines(
        "fn make(part: &'static str) -> &'static str { part }",
        "fn other(piece: &'static str) -> &'static str { piece }",
        "fn main() {",
        '    let a = format!("{}", make("/in-format"));',
        '    let b = vec![other("/in-vec")];',
        "}",
      ),
    });
    const { app } = project;
    try {
      expect(
        project.valueOf(app.node("src/main.rs", "part }", "identifier")),
      ).toBe("/in-format");
      expect(
        project.valueOf(app.node("src/main.rs", "piece }", "identifier")),
      ).toBe("/in-vec");
    } finally {
      app.remove();
    }
  });

  it("gives the default of unwrap_or over a value nobody can read, marked as taken over it", async () => {
    const { app } = await evaluatedProject({
      "Cargo.toml": CARGO_TOML,
      "src/main.rs": lines(
        "fn main(found: Option<&'static str>) {",
        '    send(found.unwrap_or("/d"));',
        "}",
        "fn send<T>(_: T) {}",
      ),
    });
    try {
      const call = app.node(
        "src/main.rs",
        'found.unwrap_or("/d")',
        "call_expression",
      );
      for (const value of [
        evaluatedValue(call, app.db),
        evaluatedValue(call),
      ]) {
        expect(render(value)).toBe("/d");
        expect(takenOverUnread(value)).toBe(true);
      }
    } finally {
      app.remove();
    }
  });

  it("reads a node from outside the project with nothing from the facts", async () => {
    const { app } = await evaluatedProject({
      "Cargo.toml": CARGO_TOML,
      "src/main.rs": lines(
        'mod paths { pub const ROOT: &str = "/root"; }',
        'fn make() -> &\'static str { "/made" }',
        "fn main() {}",
      ),
    });
    try {
      const tree = await parseRust(
        "fn main() { let r = paths::ROOT; let s = make(); send((r, s)); }",
      );
      const [tuple] = tree.rootNode.descendantsOfType("tuple_expression");
      if (tuple === undefined) {
        throw new Error("no tuple");
      }
      expect(render(evaluatedValue(tuple, app.db))).toBe("[?r, ?s]");
    } finally {
      app.remove();
    }
  });
});
