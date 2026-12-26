/**
 * The Rust copy of the CLI's cross-language test of a class-body
 * declaration. Rust writes no class body: a struct declares fields, and
 * its methods are written in an `impl`, so the declaration reads nothing
 * in a Rust file, even for a struct that has the library's type as a
 * field and implements its trait.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  association,
  callback,
  classBody,
  declareClassBodies,
  definesMethod,
} from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

const GATED = classBody({
  calls: {
    links: association({ name: { at: 0 }, plural: true }),
    runs: callback({ methods: { from: 0 }, events: ["save", "destroy"] }),
    defines: definesMethod({ name: { at: 0 }, body: { at: 1 } }),
  },
  in: [{ from: ["lib"], named: ["Model"] }],
});

const MODELS = lines(
  "use lib::Model;",
  "",
  "pub struct Account { base: Model, items: Vec<String> }",
  "",
  "impl Model for Account {",
  "    fn save(&self) {}",
  "}",
  "",
  "pub struct Plain;",
);

afterAll(removePackProjects);

describe("a class-body declaration, read from Rust", () => {
  it("reads nothing, since Rust writes no class body", async () => {
    const at = await packProject({ "src/lib.rs": MODELS });

    expect(
      declareClassBodies(GATED, at.module("src/lib.rs")).flatMap((declared) =>
        Object.values(declared).filter(Array.isArray).flat(),
      ),
    ).toEqual([]);
  });
});
