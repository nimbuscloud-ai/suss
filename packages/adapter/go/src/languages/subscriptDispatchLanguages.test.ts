/**
 * The Go copy of the CLI's cross-language test of a call through a
 * subscript. Go writes the table as a map of func literals, and has no
 * class whose methods a subscript could reach, so only the table's half
 * of the test has a Go spelling.
 */

import { afterAll, describe, expect, it } from "vitest";

import { dispatchOutcomes } from "@suss/resolution";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

const USE = `package main

var table = map[string]func() int{"created": func() int { return 1 }, "deleted": func() int { return 2 }}

func viaTable(kind string) int {
	return table[kind]()
}
`;

afterAll(removePackProjects);

describe("a call through a subscript, in Go", () => {
  it("may run any entry of a table written out", async () => {
    const at = await packProject({ "use.go": USE });
    const call = at.key("use.go", "table[kind]()", "call_expression");
    const functions = dispatchOutcomes(at.db, [call]).get(call)?.functions;

    expect((functions ?? []).map((fn) => at.source.textOf(fn)).sort()).toEqual([
      "func() int { return 1 }",
      "func() int { return 2 }",
    ]);
  });
});
