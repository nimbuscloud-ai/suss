/**
 * The Go copy of the CLI's cross-language test of the ops over a body's
 * statements. Go writes no statement outside a function and no class, so
 * a file's own statements and its classes are both empty, and the list
 * the other languages hand `setup` is a slice literal here.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

import type { CallOps } from "@suss/extractor";

const APP = `package main

type Engine struct{ Base }

func routes(kind string) {
	get("a")
	if kind != "" {
		post("b")
	}
	for i, name := range []string{"x", "y"} {
		get(name)
		_ = i
	}
}

var _ = setup([]any{get("c"), "d"})
`;

/** Why a function's own statements do not read yet. */
const BODY_CALLS_UNSTATED =
  "waits for bodyCallAt rows in src/facts, which ValueOps.bodyCalls reads";

afterAll(removePackProjects);

/** What each call reaches for: its method, or the name it calls bare. */
const calleesOf = (calls: readonly CallOps[]) =>
  calls.map((call) => call.method() ?? call.calleeText());

describe("the ops over a body's statements, asked of Go", () => {
  it.todo(
    `list a function's statements, through a conditional (${BODY_CALLS_UNSTATED})`,
    async () => {
      const at = await packProject({ "app.go": APP });
      const routes = at.module("app.go").export(["routes"]);

      expect(calleesOf(routes?.bodyCalls?.() ?? []).slice(0, 2)).toEqual([
        "get",
        "post",
      ]);
    },
  );

  it("list no statements at the top of a file, which Go writes none of", async () => {
    const at = await packProject({ "app.go": APP });

    expect(at.module("app.go").bodyCalls()).toEqual([]);
  });

  it("read a list item written as a call as that call, and any other item as no call", async () => {
    const at = await packProject({ "app.go": APP });
    const [setup] = at.calls("app.go", "setup");
    const items = setup?.valueAt(0)?.items() ?? [];

    expect(
      items.map((item) => {
        const call = item.asCall?.() ?? null;
        return call === null ? null : calleesOf([call]);
      }),
    ).toEqual([["get"], null]);
  });

  it("list no classes, since a Go type is no class", async () => {
    const at = await packProject({ "app.go": APP });

    expect(at.module("app.go").classes()).toEqual([]);
  });
});
