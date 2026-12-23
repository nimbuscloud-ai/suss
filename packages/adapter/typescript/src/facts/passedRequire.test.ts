// Getting what a call passed on its way through a `require`. A call is
// followed to the same function whether or not the rules ran twice, so
// these count what the rules derived.

import { Node } from "ts-morph";
import { describe, expect, it } from "vitest";

import { profileEvaluation } from "@suss/datalog";
import { PASSED_THROUGH_ANSWER } from "@suss/resolution";
import { createTestProject } from "@suss/test-project";

import { type PassedRequire, ResolutionStore } from "./store.js";

const CONFIG = "module.exports = { load() { return 1; } };";
const THROUGH_A_REQUIRE = `const m = require("./config");\nm.load();`;
const THROUGH_AN_IMPORT = `import { load } from "./tools";\nload();`;

/** Asks where the entry file's last call goes, and counts what each rule derived for it. */
function following(entry: string, passed?: PassedRequire) {
  const project = createTestProject();
  project.createSourceFile("/config.js", CONFIG);
  project.createSourceFile("/tools.ts", "export const load = () => 1;");
  const callee = project
    .createSourceFile("/entry.ts", entry)
    .getDescendants()
    .filter(Node.isCallExpression)
    .at(-1)
    ?.getExpression();
  if (callee === undefined) {
    throw new Error("the entry file has no call");
  }

  const store = new ResolutionStore();
  const { result, profile } = profileEvaluation(() =>
    store.resolveCalledFunctions([callee], passed).get(callee),
  );
  const derived = new Map<string, number>();
  for (const rule of profile.rules) {
    derived.set(rule.head, (derived.get(rule.head) ?? 0) + rule.derived);
  }
  return { found: result?.getText(), derived };
}

describe("what a call passed on its way through a require", () => {
  it("comes with the function", () => {
    const passed: PassedRequire = new Map();
    const { found } = following(THROUGH_A_REQUIRE, passed);

    expect(found).toBe("load() { return 1; }");
    expect([...passed.values()].flat().map((one) => one.getText())).toContain(
      `m = require("./config")`,
    );
  });

  it("is listed without deriving a step again", () => {
    const steps = (derived: Map<string, number>) =>
      [...derived].filter(([head]) => /^(stepsTo|hop|reaches)/.test(head));
    const alone = steps(following(THROUGH_A_REQUIRE).derived);

    expect(alone.length).toBeGreaterThan(0);
    expect(steps(following(THROUGH_A_REQUIRE, new Map()).derived)).toEqual(
      alone,
    );
  });

  it("isn't asked for when no file has a require", () => {
    const passed: PassedRequire = new Map();
    const { found, derived } = following(THROUGH_AN_IMPORT, passed);

    expect(found).toBe("() => 1");
    expect(derived.has(PASSED_THROUGH_ANSWER)).toBe(false);
    expect(passed.size).toBe(0);
  });
});
