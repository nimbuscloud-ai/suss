/**
 * The Rust copy of the CLI's cross-language test of a test's call to a
 * production function: what the function's parameter comes to with the
 * production caller, the test's, both or neither. Rust keeps a test in a
 * `#[cfg(test)]` module of the file it tests.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

/** Which callers a project has: the production one, the test one, both or neither. */
type Callers = "both" | "production" | "test" | "none";

const FUNCTION = lines(
  "pub fn notify(on_done: impl Fn()) {",
  "    on_done();",
  "}",
);

const PRODUCTION = lines(
  "mod alerts;",
  "",
  "fn deliver() {}",
  "",
  "fn main() {",
  "    alerts::notify(deliver);",
  "}",
);

const TEST = lines(
  "",
  "#[cfg(test)]",
  "mod tests {",
  "    use super::*;",
  "",
  "    fn check(run: impl Fn()) {",
  "        run();",
  "    }",
  "",
  "    #[test]",
  "    fn notifies() {",
  "        notify(|| {});",
  "        check(|| { two(); });",
  "    }",
  "}",
);

afterAll(removePackProjects);

/** What the value each named parameter's call runs comes to, as the text of each function. */
async function reading(
  callers: Callers,
): Promise<{ callback: string[]; helper: string[] }> {
  const production = callers === "both" || callers === "production";
  const test = callers === "both" || callers === "test";
  const at = await packProject({
    "src/main.rs": production ? PRODUCTION : "mod alerts;\n\nfn main() {}\n",
    "src/alerts.rs": test ? `${FUNCTION}${TEST}` : FUNCTION,
  });
  const calledThrough = (parameter: string): string[] => {
    const [call] = at.calls("src/alerts.rs", parameter);
    const callee = at.db
      .facts("call")
      .find((row) => String(row[0]) === call?.site?.());
    return callee === undefined
      ? []
      : (at.source.comesTo?.(String(callee[1])) ?? [])
          .map((key) => at.source.textOf(key))
          .sort();
  };
  return { callback: calledThrough("on_done"), helper: calledThrough("run") };
}

describe("a test's call in Rust", () => {
  it("leaves the production caller's callback as the only one", async () => {
    expect((await reading("both")).callback).toEqual(["fn deliver() {}"]);
  });

  it("fills nothing when a test is the only caller, the same as no caller", async () => {
    expect((await reading("test")).callback).toEqual([]);
    expect((await reading("none")).callback).toEqual([]);
  });

  it("still fills the parameter of a helper the test writes", async () => {
    expect((await reading("test")).helper).toEqual(["|| { two(); }"]);
  });

  it("fills the parameter from production code alone", async () => {
    expect((await reading("production")).callback).toEqual(["fn deliver() {}"]);
  });
});
