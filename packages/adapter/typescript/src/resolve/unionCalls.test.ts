/**
 * Calls whose receiver has a union type, read by this adapter over the
 * project the CLI's dispatch integration test also reads, and over the same
 * calls in a JavaScript file.
 */

import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { summaryIdentifier } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const root = path.resolve(__dirname, "../../../../../fixtures/dispatch-edges");

function packDiscovering(
  match: PatternPack["discovery"][number]["match"],
): PatternPack {
  return {
    name: "test-exports",
    languages: ["typescript"],
    protocol: "in-process",
    discovery: [{ kind: "library", match }],
    terminals: [
      { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    ],
    inputMapping: { type: "allPositional" },
  };
}

const packageExports = packDiscovering({
  type: "packageExports",
  packageJsonPath: path.join(root, "package.json"),
});

/** What one call of a unit comes to. */
interface Reached {
  /** The one function the call runs. */
  runs?: string;
  /** The functions the call may run. */
  mayRun?: string[];
  /** Whether the unit says that a call runs something else as well. */
  gap?: true;
}

/**
 * What the last call in a unit comes to. The fixture's methods share their
 * names, and each calls a function of its own, so a method goes by what it
 * calls.
 */
function reachedFrom(summaries: BehavioralSummary[], name: string): Reached {
  const byId = new Map(summaries.map((one) => [summaryIdentifier(one), one]));
  const known = (id: string): string => {
    const target = byId.get(id);
    return target === undefined
      ? `nothing at ${id}`
      : (callsIn(target).at(-1)?.callee ?? target.identity.name);
  };
  const unit = summaries.find((one) => one.identity.name === name);
  const call = unit === undefined ? undefined : callsIn(unit).at(-1);
  const possible = call?.possibleSummaries;
  return {
    ...(call?.summary === undefined ? {} : { runs: known(call.summary) }),
    ...(possible === undefined ? {} : { mayRun: possible.map(known).sort() }),
    ...(unit?.gaps.some((one) => one.type === "unfollowedCall")
      ? { gap: true }
      : {}),
  };
}

function callsIn(unit: BehavioralSummary) {
  return unit.transitions
    .flatMap((transition) => transition.effects)
    .filter((effect) => effect.type === "invocation");
}

const EITHER: Reached = { mayRun: ["closeGold", "closePlain"] };

describe("a call whose receiver can be one of several classes", () => {
  let summaries: BehavioralSummary[] = [];

  beforeAll(async () => {
    summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
      frameworks: [packageExports],
      cacheDir: null,
    }).extractAll();
  });

  it.each([
    "unionParameter",
    "typeParameter",
    "ternaryInPlace",
    "ternaryInLocal",
    "twoAssignments",
    "nullishDefault",
    "orDefault",
    "elementOfArray",
    "eachOfArray",
    "classItself",
    "baseOrDerived",
  ])("may run the method of each class in %s", (name) => {
    expect(reachedFrom(summaries, name)).toEqual(EITHER);
  });

  it("may run the class's method or the object's in classOrObject", () => {
    expect(reachedFrom(summaries, "classOrObject")).toEqual({
      mayRun: ["closeByHand", "closeGold"],
    });
  });

  it.each([
    "classOrArrowInObject",
    "classOrNameInObject",
    "classOrInterface",
    "classOrPackage",
  ])(
    "keeps the method it knows and says that something is missing in %s",
    (name) => {
      expect(reachedFrom(summaries, name)).toEqual({
        mayRun: ["closeGold"],
        gap: true,
      });
    },
  );

  it.each([
    ["orNull", "closeGold"],
    ["narrowed", "closeGold"],
    ["bothAtOnce", "closeGold"],
    ["bothAtOnceOrNothing", "closeGold"],
    ["inheritedFromOne", "closeByHand"],
    ["overloads", "closeByHand"],
    ["mergedDeclarations", "closeByHand"],
    ["oneGenericClass", "closeByHand"],
  ])("runs one method in %s", (name, method) => {
    expect(reachedFrom(summaries, name)).toEqual({ runs: method });
  });
});

describe("the same calls in a JavaScript file", () => {
  const CLASSES = `
    function closeGold() { return "gold"; }
    function closePlain() { return "plain"; }
    class Gold { tier = "gold"; close() { return closeGold(); } }
    class Plain { seats = 1; close() { return closePlain(); } }
    class Silver extends Gold { close() { return closePlain(); } }
    class Bare { close() { return closeGold(); } }
  `;

  async function reachedBy(body: string): Promise<Reached> {
    const project = createTestProject();
    project.createSourceFile(
      "/entry.js",
      `${CLASSES}\nexport function run(given) {\n${body}\n}`,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [packDiscovering({ type: "namedExport", names: ["run"] })],
    }).extractAll();
    return reachedFrom(summaries, "run");
  }

  it.each<[string, string, Reached]>([
    ["a ternary", "return (given ? new Gold() : new Plain()).close();", EITHER],
    [
      "a local written as a ternary",
      "const account = given ? new Gold() : new Plain();\nreturn account.close();",
      EITHER,
    ],
    [
      "two assignments",
      "let account;\nif (given) { account = new Gold(); } else { account = new Plain(); }\nreturn account.close();",
      EITHER,
    ],
    [
      "an element of an array",
      "return [new Gold(), new Plain()][given].close();",
      EITHER,
    ],
    [
      "a default for a class that may be missing",
      "const found = [new Gold()].find((one) => one.tier === given);\nreturn (found ?? new Plain()).close();",
      EITHER,
    ],
    [
      "one class or null",
      "const account = given ? new Gold() : null;\nreturn account?.close();",
      { runs: "closeGold" },
    ],
  ])("reads %s", async (_which, body, expected) => {
    expect(await reachedBy(body)).toEqual(expected);
  });

  // The checker gives the value one type, because each `Silver` is a `Gold`
  // and the object has the same members as a `Bare`.
  it.fails.each([
    [
      "a class or its subclass",
      "return (given ? new Silver() : new Gold()).close();",
    ],
    [
      "a class or an object with the same members",
      "return (given ? new Bare() : { close() { return closePlain(); } }).close();",
    ],
  ])("reads %s", async (_which, body) => {
    expect(await reachedBy(body)).toEqual(EITHER);
  });
});
