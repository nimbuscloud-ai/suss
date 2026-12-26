// The calls that run a function, asked from the function, beside what
// asking every call in the project which function it runs gives.

import { afterAll, describe, expect, it } from "vitest";

import { factCallOps, factValueOps } from "@suss/recognize/ops";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { lines } from "./__fixtures__/rustProject.js";
import { rustNodeAt } from "./factSource.js";

import type { PackProject } from "./__fixtures__/packProject.js";

afterAll(removePackProjects);

/** Each named function with the calls that run it, as `callers` lists them, or null where it gives no list. */
function callersIn(at: PackProject): Record<string, string[] | null> {
  const written = (key: string) => rustNodeAt(at.db, key)?.text ?? "";
  const named = at.db.facts("func").flatMap(([key]) => {
    const name = rustNodeAt(at.db, String(key))?.childForFieldName("name");
    return name === null || name === undefined
      ? []
      : [{ key: String(key), name: name.text }];
  });
  return Object.fromEntries(
    named.map(({ key, name }) => {
      const callers = factValueOps(key, at.source).callers?.() ?? null;
      return [
        name,
        callers?.map((call) => written(call.site?.() ?? "")) ?? null,
      ];
    }),
  );
}

/** The same, from the function each call says it runs. */
function askedOfEachCall(at: PackProject): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const [key] of at.db.facts("call")) {
    const runs = factCallOps(String(key), at.source)
      ?.functionCalled?.()
      ?.site?.();
    const fn = runs === undefined ? null : rustNodeAt(at.db, runs);
    const name = fn?.childForFieldName("name")?.text;
    if (name !== undefined) {
      found[name] = [
        ...(found[name] ?? []),
        rustNodeAt(at.db, String(key))?.text ?? "",
      ];
    }
  }
  return found;
}

const SHELF = lines("pub fn stock(n: u8) -> u8 { n }");

const MAIN = lines(
  "mod shelf;",
  "use shelf::stock as fill;",
  "struct Store;",
  "trait Find { fn find(&self, id: u8) -> u8; }",
  "impl Store { fn count(&self, n: u8) -> u8 { n } }",
  "impl Find for Store { fn find(&self, id: u8) -> u8 { id } }",
  "fn add(n: u8) -> u8 { n }",
  "fn passed(n: u8) -> u8 { n }",
  "fn run(each: fn(u8) -> u8) { each(9); }",
  "fn main() {",
  "    add(1);",
  "    let also = add;",
  "    also(2);",
  "    fill(3);",
  "    let store = Store;",
  "    store.count(4);",
  "    Store::count(&store, 5);",
  "    store.find(6);",
  "    run(passed);",
  "}",
);

describe("the calls that run a function", () => {
  it("are found through another name, an import, a parameter, and a method on an instance or a trait", async () => {
    const at = await packProject({
      "src/main.rs": MAIN,
      "src/shelf.rs": SHELF,
    });

    const callers = callersIn(at);
    expect(callers).toEqual({
      add: ["add(1)", "also(2)"],
      stock: ["fill(3)"],
      count: ["store.count(4)", "Store::count(&store, 5)"],
      find: ["store.find(6)"],
      run: ["run(passed)"],
      passed: ["each(9)"],
      main: [],
    });
    expect({ ...askedOfEachCall(at), main: [] }).toEqual(callers);
  });

  it("leave out a method of the same name on another type", async () => {
    const at = await packProject({
      "src/main.rs": lines(
        "struct Store;",
        "struct Till;",
        "impl Store { fn count(&self) -> u8 { 1 } }",
        "impl Till { fn count(&self) -> u8 { 2 } }",
        "fn shut(till: &Till) { till.count(); }",
        "fn main() { Store.count(); }",
      ),
    });

    const [store, till] = at.db
      .facts("func")
      .map(([key]) => String(key))
      .filter((key) => rustNodeAt(at.db, key)?.text.startsWith("fn count"))
      .map((key) => factValueOps(key, at.source).callers?.()?.length);
    expect([store, till]).toEqual([1, 1]);
  });
});
