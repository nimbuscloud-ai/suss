/**
 * The Rust copy of the CLI's cross-language test of the decorators a
 * definition is written under. Rust writes an attribute where the other
 * languages write a decorator, on a function, a struct and a method.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

const ORDERS = lines(
  "use srv::{get, resource};",
  "",
  '#[get("/orders")]',
  "pub fn list() -> Vec<String> { vec![] }",
  "",
  '#[resource("orders")]',
  "pub struct Orders;",
  "",
  "impl Orders {",
  '    #[get("/{id}")]',
  "    pub fn show(&self) -> String { String::new() }",
  "",
  "    pub fn plain(&self) {}",
  "}",
);

afterAll(removePackProjects);

describe("the attributes a definition is written under, read in Rust", () => {
  it("lists each definition with the calls its attributes make, a method's included", async () => {
    const at = await packProject({ "src/lib.rs": ORDERS });

    expect(
      at
        .module("src/lib.rs")
        .decorated()
        .map((one) => ({
          name: one.name,
          decorators: one.decorators.map((decorator) =>
            decorator.form === "call"
              ? [
                  decorator.call.calleeText(),
                  decorator.call.valueAt(0)?.evaluated?.() ?? null,
                ]
              : [decorator.value.source?.() ?? null],
          ),
        })),
    ).toEqual([
      { name: "list", decorators: [["get", "/orders"]] },
      { name: "Orders", decorators: [["resource", "orders"]] },
      { name: "show", decorators: [["get", "/{id}"]] },
    ]);
  });
});
