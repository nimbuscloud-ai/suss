import { afterEach, describe, expect, it } from "vitest";

import { lines, rustFixture } from "../__fixtures__/rustProject.js";

import type { RustFixture } from "../__fixtures__/rustProject.js";

let fixture: RustFixture | null = null;

async function project(...source: string[]): Promise<RustFixture> {
  fixture = await rustFixture({
    "src/main.rs": lines(
      "struct Badge { label: u8, tier: u8 }",
      "fn load() -> Vec<u8> { Vec::new() }",
      ...source,
      "fn main() {}",
    ),
  });
  return fixture;
}

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

/** Each relation's rows for one first column, with the keys written as the text they cover. */
function rowsAt(
  app: RustFixture,
  relation: string,
  text: string,
  type: string,
) {
  return app.rows(relation, app.key("src/main.rs", text, type));
}

describe("a for loop", () => {
  it("gives its name each element of what it walks, through a reference or iter()", async () => {
    const app = await project(
      "fn show(badges: Vec<Badge>) {",
      "    for badge in &badges {}",
      "    for each in badges.iter().rev() {}",
      "    for n in load() {}",
      "}",
    );
    const badges = (text: string) => app.key("src/main.rs", text, "identifier");
    expect(rowsAt(app, "elementOf", "badge in", "identifier")).toEqual([
      badges("badges {}"),
    ]);
    expect(rowsAt(app, "elementOf", "each in", "identifier")).toEqual([
      badges("badges.iter()"),
    ]);
    expect(rowsAt(app, "elementOf", "n in", "identifier")).toEqual([
      app.key("src/main.rs", "load() {}", "call_expression"),
    ]);
  });

  it("states the parts a pattern takes each element apart into, by position or by field", async () => {
    const app = await project(
      "fn show(pairs: Vec<(u8, Badge)>) {",
      "    for &(ref count, Badge { label, tier: rank }) in &pairs {}",
      "}",
    );
    const pairs = app.key("src/main.rs", "pairs {}", "identifier");
    expect(rowsAt(app, "elementOf", "(ref count", "tuple_pattern")).toEqual([
      pairs,
    ]);
    expect(rowsAt(app, "elementPartOf", "count,", "identifier")).toEqual([
      `${pairs} 0`,
    ]);
    expect(
      rowsAt(app, "elementPartOf", "Badge { label,", "struct_pattern"),
    ).toEqual([]);
    expect(
      rowsAt(app, "elementPartOf", "label,", "shorthand_field_identifier"),
    ).toEqual([]);
  });

  it("takes a tuple struct's fields apart by position", async () => {
    const app = await project(
      "struct Wrapped(u8, u8);",
      "fn show(items: Vec<Wrapped>) {",
      "    for Wrapped(first, ..) in items {}",
      "}",
    );
    expect(rowsAt(app, "elementPartOf", "first,", "identifier")).toEqual([
      `${app.key("src/main.rs", "items {}", "identifier")} 0`,
    ]);
  });

  it("puts the position enumerate() counts beside the element", async () => {
    const app = await project(
      "fn show(badges: Vec<Badge>) {",
      "    for (at, Badge { label, tier: rank }) in badges.iter().enumerate() {}",
      "}",
    );
    const badges = app.key("src/main.rs", "badges.iter()", "identifier");
    const element = app.key("src/main.rs", "Badge { label,", "struct_pattern");
    expect(app.rows("elementOf", element)).toEqual([badges]);
    expect(rowsAt(app, "positionOf", "at,", "identifier")).toEqual([element]);
    expect(
      rowsAt(app, "elementPartOf", "label,", "shorthand_field_identifier"),
    ).toEqual([`${badges} label`]);
    expect(rowsAt(app, "elementPartOf", "rank }", "identifier")).toEqual([
      `${badges} tier`,
    ]);
  });
});

describe("a closure an iterator calls", () => {
  it("is given each element when the iterator starts at iter() and keeps the elements", async () => {
    const app = await project(
      "fn show(badges: Vec<Badge>) -> usize {",
      "    badges.iter().filter(|&shown| shown.tier > 0).count()",
      "}",
      "fn names(badges: Vec<Badge>) -> Vec<u8> {",
      "    badges.into_iter().skip(1).map(|kept: Badge| kept.label).collect()",
      "}",
    );
    expect(rowsAt(app, "elementOf", "shown|", "identifier")).toEqual([
      app.key("src/main.rs", "badges.iter()", "identifier"),
    ]);
    expect(rowsAt(app, "elementOf", "kept: Badge", "identifier")).toEqual([
      app.key("src/main.rs", "badges.into_iter()", "identifier"),
    ]);
  });

  it("is given nothing on an Option, after a step that changes the elements, or with a position counted after a filter", async () => {
    const app = await project(
      "fn show(maybe: Option<Badge>, badges: Vec<Badge>) {",
      "    maybe.map(|one| one.label);",
      "    badges.iter().map(|b| b.tier).filter(|tier| *tier > 0).count();",
      "    badges.iter().filter(|b| b.tier > 0).enumerate().map(|(at, c)| at).count();",
      "    badges.iter().enumerate().map(|pair| pair.0).count();",
      "}",
    );
    const given = app.db.facts("elementOf").map((row) => row[0]);
    expect(given).toEqual([
      app.key("src/main.rs", "b| b.tier)", "identifier"),
      app.key("src/main.rs", "b| b.tier >", "identifier"),
    ]);
    expect(app.db.facts("positionOf")).toEqual([]);
  });
});
