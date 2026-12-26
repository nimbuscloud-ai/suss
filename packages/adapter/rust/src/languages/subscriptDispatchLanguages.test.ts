/**
 * The Rust copy of the CLI's cross-language test of a call through a
 * subscript. Rust writes the table as an array of closures, and has no
 * class whose methods a subscript could reach, so only the table's half
 * of the test has a Rust spelling.
 */

import { afterAll, describe, expect, it } from "vitest";

import { dispatchOutcomes } from "@suss/resolution";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

const USE = lines(
  "static TABLE: [fn() -> u8; 2] = [|| 1, || 2];",
  "",
  "fn via_table(kind: usize) -> u8 {",
  "    TABLE[kind]()",
  "}",
);

afterAll(removePackProjects);

describe("a call through a subscript, in Rust", () => {
  it("may run any entry of a table written out", async () => {
    const at = await packProject({ "src/lib.rs": USE });
    const call = at.keyAt("src/lib.rs", "TABLE[kind]()", "call_expression");
    const functions = dispatchOutcomes(at.db, [call]).get(call)?.functions;

    expect((functions ?? []).map((fn) => at.source.textOf(fn)).sort()).toEqual([
      "|| 1",
      "|| 2",
    ]);
  });
});
