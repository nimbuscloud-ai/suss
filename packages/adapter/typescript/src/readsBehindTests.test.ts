/** Which paths a field of a response is read on, when the test in front of it is in the same statement or in a `try`. */

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { fetchRequests } from "./__fixtures__/fetchRequests.js";
import { createTypeScriptAdapter } from "./adapter.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const fetchPack: PatternPack = {
  name: "fetch",
  protocol: "http",
  languages: ["typescript"],
  discovery: [],
  requestRecognizers: fetchRequests(),
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
  responseSemantics: [
    {
      name: "ok",
      access: "property",
      semantics: { type: "statusRange", min: 200, max: 299 },
    },
    { name: "status", access: "property", semantics: { type: "statusCode" } },
    { name: "json", access: "method", semantics: { type: "body" } },
  ],
};

const TITLE = "(await res.json()).title";
const GET = 'const res = await fetch("/item");';

/** Whether the test came out true, and undefined for a test of anything but `res.ok`. */
function okOn(condition: Predicate): boolean | undefined {
  if (condition.type === "negation") {
    const inner = okOn(condition.operand);
    return inner === undefined ? undefined : !inner;
  }
  if (condition.type === "compound") {
    return condition.op === "and"
      ? condition.operands.map(okOn).find((one) => one !== undefined)
      : undefined;
  }
  return JSON.stringify(condition).includes('"status"')
    ? !(condition.type === "truthinessCheck" && condition.negated)
    : undefined;
}

/** Each path as what it says about `res.ok`, then the fields of the body that are read on it. */
async function readsIn(...lines: string[]): Promise<string[]> {
  const project = createTestProject();
  project.createSourceFile(
    "client.ts",
    `declare function show(value: unknown): void;
     export async function load(wanted: boolean) {
       ${lines.join("\n")}
     }`,
  );
  const adapter = createTypeScriptAdapter({ project, frameworks: [fetchPack] });
  const client = (await adapter.extractAll()).find((s) => s.kind === "client");
  const paths = (client?.transitions ?? []).map(
    ({ conditions, expectedInput }) => {
      const ok = conditions.map(okOn).find((one) => one !== undefined);
      const json =
        expectedInput?.type === "record"
          ? expectedInput.properties["json"]
          : undefined;
      const fields =
        json?.type === "record" ? Object.keys(json.properties) : [];
      return `${ok === undefined ? "either" : ok ? "ok" : "failed"}: ${fields.join(", ")}`;
    },
  );
  return [...new Set(paths)].sort();
}

describe("a field read behind a test in the same statement", () => {
  it.each([
    ["`?`", `return res.ok ? ${TITLE} : null;`],
    ["`?` as an argument", `show(res.ok ? ${TITLE} : null);`],
    ["`&&`", `return res.ok && ${TITLE};`],
    ["`||`", `return !res.ok || ${TITLE};`],
    ["`&&` inside `??`", `return (res.ok && ${TITLE}) ?? null;`],
    [
      "`&&` in an `if`",
      `if (res.ok && ${TITLE} === "a") { return 1; }\nreturn 0;`,
    ],
  ])("isn't on a path of a failure with %s", async (_title, line) => {
    const paths = await readsIn(GET, line);
    expect(paths).toContain("ok: title");
    expect(paths).not.toContain("failed: title");
    expect(paths).not.toContain("either: title");
  });

  it("is on every path when the test isn't of the status", async () => {
    expect(await readsIn(GET, `return wanted ? ${TITLE} : null;`)).toEqual([
      "either: title",
    ]);
  });
});

describe("a field read in a `try`", () => {
  it("isn't on the path an unknown error took to the `catch`", async () => {
    expect(
      await readsIn(
        "try {",
        GET,
        `return ${TITLE};`,
        "} catch {",
        "return null;",
        "}",
      ),
    ).toEqual(["either: ", "either: title"]);
  });
});
