/**
 * The Go copy of the CLI's cross-language test of a test's call to a
 * production function: what the function's parameter comes to with the
 * production caller, the test's, both or neither. Go keeps a test in a
 * `_test.go` file beside the package it tests.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

/** Which callers a project has: the production one, the test one, both or neither. */
type Callers = "both" | "production" | "test" | "none";

const FUNCTION = `package alerts

func Notify(onDone func()) {
	onDone()
}
`;

/** The production caller in another package, which calls through the import. */
const IMPORTER = `package main

import "example.com/app/alerts"

func deliver() {}

func main() {
	alerts.Notify(deliver)
}
`;

/** The production caller in the function's own package. */
const NEIGHBOUR = `package alerts

func deliver() {}

func Run() {
	Notify(deliver)
}
`;

/** Why a caller in another package does not fill the parameter yet. */
const IMPORTED_CALL_UNFILLED =
  "waits for a callsFunction rule over a call through a package's import, `alerts.Notify(deliver)`, in @suss/resolution or a package object in src/facts";

const TEST = `package alerts

import "testing"

func check(run func()) {
	run()
}

func TestNotify(t *testing.T) {
	Notify(func() {})
	check(func() { _ = 2 })
}
`;

afterAll(removePackProjects);

/** What the value each named parameter's call runs comes to, as the text of each function. */
async function reading(
  callers: Callers,
  production: "importer" | "neighbour" = "neighbour",
): Promise<{ callback: string[]; helper: string[] }> {
  const files: Record<string, string> = { "alerts/alerts.go": FUNCTION };
  if (callers === "both" || callers === "production") {
    Object.assign(
      files,
      production === "importer"
        ? { "main.go": IMPORTER }
        : { "alerts/run.go": NEIGHBOUR },
    );
  }
  if (callers === "both" || callers === "test") {
    files["alerts/alerts_test.go"] = TEST;
  }
  const at = await packProject(files);
  const calledThrough = (parameter: string): string[] => {
    const call = at.db
      .facts("call")
      .find((row) => String(row[1]).endsWith(`#${parameter}`));
    return call === undefined
      ? []
      : (at.source.comesTo?.(String(call[1])) ?? [])
          .map((key) => at.source.textOf(key))
          .sort();
  };
  return { callback: calledThrough("onDone"), helper: calledThrough("run") };
}

describe("a test's call in Go", () => {
  it("leaves the production caller's callback as the only one", async () => {
    expect((await reading("both")).callback).toEqual(["func deliver() {}"]);
  });

  it("fills nothing when a test is the only caller, the same as no caller", async () => {
    expect((await reading("test")).callback).toEqual([]);
    expect((await reading("none")).callback).toEqual([]);
  });

  it("still fills the parameter of a helper the test writes", async () => {
    expect((await reading("test")).helper).toEqual(["func() { _ = 2 }"]);
  });

  it("fills the parameter from production code alone", async () => {
    expect((await reading("production")).callback).toEqual([
      "func deliver() {}",
    ]);
  });

  it.todo(
    `fills the parameter from a production caller in another package (${IMPORTED_CALL_UNFILLED})`,
    async () => {
      expect((await reading("both", "importer")).callback).toEqual([
        "func deliver() {}",
      ]);
    },
  );
});
