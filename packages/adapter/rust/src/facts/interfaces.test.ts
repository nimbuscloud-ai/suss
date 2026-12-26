import { afterEach, describe, expect, it } from "vitest";

import {
  interfaceReadOutcomes,
  resolvedFunctions,
  stateImplementations,
} from "@suss/resolution";

import { lines, rustFixture } from "../__fixtures__/rustProject.js";

import type { RustFixture } from "../__fixtures__/rustProject.js";

let fixture: RustFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

async function project(files: Record<string, string>): Promise<RustFixture> {
  fixture = await rustFixture(files);
  stateImplementations(fixture.db);
  return fixture;
}

const STORE = lines(
  "trait Store { fn get(&self, id: u8) -> u8; }",
  "struct PgStore;",
  "impl Store for PgStore { fn get(&self, id: u8) -> u8 { id } }",
  "struct Cache;",
  "impl Cache { fn get(&self, id: u8) -> u8 { id } }",
  "fn show(store: &dyn Store) { store.get(1); }",
  "fn main() {}",
  "#[cfg(test)]",
  "mod tests {",
  "    struct FakeStore;",
  "    impl super::Store for FakeStore { fn get(&self, id: u8) -> u8 { id } }",
  "}",
);

describe("a call through a trait object", () => {
  it("is followed into the one type outside tests with an impl block for the trait", async () => {
    const app = await project({ "src/main.rs": STORE });
    const key = (text: string, type: string): string =>
      app.key("src/main.rs", text, type);
    const read = key("store.get", "field_expression");

    expect(interfaceReadOutcomes(app.db, [read]).get(read)).toEqual([
      {
        kind: "followed",
        iface: key("trait Store", "trait_item"),
        implementation: key("struct PgStore", "struct_item"),
      },
    ]);
    expect(resolvedFunctions(app.db, read)).toEqual([
      key("fn get(&self, id: u8) -> u8 { id }", "function_item"),
    ]);
  });

  it("is followed when the trait requires standard ones, as one shared between threads does", async () => {
    const app = await project({
      "src/main.rs": STORE.replace(
        "trait Store {",
        "trait Store: Send + Sync {",
      ),
    });
    const read = app.key("src/main.rs", "store.get", "field_expression");

    expect(interfaceReadOutcomes(app.db, [read]).get(read)).toMatchObject([
      { kind: "followed" },
    ]);
    expect(resolvedFunctions(app.db, read)).toEqual([
      app.key(
        "src/main.rs",
        "fn get(&self, id: u8) -> u8 { id }",
        "function_item",
      ),
    ]);
  });

  it("is followed through a pointer, whether its path is imported or written in place", async () => {
    const app = await project({
      "src/main.rs": `${STORE}${lines(
        "use std::sync::Arc;",
        "fn imported(shared: Arc<dyn Store>) { shared.get(2); }",
        "fn written(whole: std::sync::Arc<dyn Store>) { whole.get(3); }",
      )}`,
    });

    for (const read of ["shared.get", "whole.get"]) {
      const key = app.key("src/main.rs", read, "field_expression");
      expect(interfaceReadOutcomes(app.db, [key]).get(key)).toMatchObject([
        { kind: "followed" },
      ]);
    }
  });

  it("is left unfollowed with the count when a second type has an impl block for it", async () => {
    const app = await project({
      "src/main.rs": `${STORE}impl Store for Cache { fn get(&self, id: u8) -> u8 { id } }\n`,
    });
    const read = app.key("src/main.rs", "store.get", "field_expression");

    expect(interfaceReadOutcomes(app.db, [read]).get(read)).toEqual([
      {
        kind: "several",
        iface: app.key("src/main.rs", "trait Store", "trait_item"),
        count: 2,
      },
    ]);
  });
});
