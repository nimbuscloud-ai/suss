/**
 * The Rust copy of the CLI's cross-language test of the ops over a body's
 * statements. Rust writes no statement outside a function, so a file has
 * none of its own, and the list the other languages hand `setup` is a
 * `vec!` here. A struct is listed as a class, for the attributes it is
 * declared under.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

import type { CallOps } from "@suss/extractor";

const APP = lines(
  "struct Engine { base: Base }",
  "",
  "fn routes(kind: &str) {",
  '    get("a");',
  '    if kind != "" {',
  '        post("b");',
  "    }",
  '    for name in ["x", "y"] {',
  "        get(name);",
  "    }",
  "}",
  "",
  'static READY: Ready = setup(vec![get("c"), "d"]);',
);

/** Why a function's own statements do not read yet. */
const BODY_CALLS_UNSTATED =
  "waits for bodyCallAt rows in src/facts, which ValueOps.bodyCalls reads";

afterAll(removePackProjects);

/** What each call reaches for: its method, or the name it calls bare. */
const calleesOf = (calls: readonly CallOps[]) =>
  calls.map((call) => call.method() ?? call.calleeText());

describe("the ops over a body's statements, asked of Rust", () => {
  it.todo(
    `list a function's statements, through a conditional (${BODY_CALLS_UNSTATED})`,
    async () => {
      const at = await packProject({ "src/main.rs": APP });
      const routes = at.module("src/main.rs").export(["routes"]);

      expect(calleesOf(routes?.bodyCalls?.() ?? []).slice(0, 2)).toEqual([
        "get",
        "post",
      ]);
    },
  );

  it("list no statements at the top of a file, which Rust writes none of", async () => {
    const at = await packProject({ "src/main.rs": APP });

    expect(at.module("src/main.rs").bodyCalls()).toEqual([]);
  });

  it("read a list item written as a call as that call, and any other item as no call", async () => {
    const at = await packProject({ "src/main.rs": APP });
    const [setup] = at.calls("src/main.rs", "setup");
    const items = setup?.valueAt(0)?.items() ?? [];

    expect(
      items.map((item) => {
        const call = item.asCall?.() ?? null;
        return call === null ? null : calleesOf([call]);
      }),
    ).toEqual([["get"], null]);
  });

  it("list each struct and enum as a class", async () => {
    const at = await packProject({ "src/main.rs": APP });

    expect(at.module("src/main.rs").classes()).toHaveLength(1);
  });
});
