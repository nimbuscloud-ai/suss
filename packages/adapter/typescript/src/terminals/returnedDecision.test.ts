// returnedDecision.test.ts: a guard whose returned value lets a request
// go on to the route or turns it away.

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import {
  coversFallthrough,
  findTerminals,
  makeFallthroughTerminal,
} from "./index.js";

import type { TerminalPattern } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { FoundTerminal } from "./shared.js";

const REFUSED = ["acme.Refused", "globalThis.Error"];

const decision = (doubt?: string): TerminalPattern => ({
  kind: "response",
  match: {
    type: "returnedDecision",
    refusal: { status: 403, raises: REFUSED, statusFields: ["status"] },
    valueGivenBy: [],
    ...(doubt === undefined ? {} : { doubt }),
  },
  extraction: {},
});

/** The value of `lets` in this source, a function or an arrow. */
function guardIn(source: string): FunctionRoot {
  return createTestProject()
    .createSourceFile("/app/gate.ts", source)
    .getVariableDeclarationOrThrow("lets")
    .getInitializerOrThrow() as FunctionRoot;
}

function terminalsOf(source: string, doubt?: string): FoundTerminal[] {
  return findTerminals(
    guardIn(source),
    [decision(doubt)],
    undefined,
    new ResolutionStore(),
  );
}

const shown = ({ terminal, whenAlso }: FoundTerminal) => [
  terminal.kind,
  terminal.delegateTarget ?? terminal.statusCode,
  whenAlso?.polarity ?? "always",
];

const FORBIDDEN = { type: "literal", value: 403 };

describe("a returned value that decides whether the request goes on", () => {
  it("gives a test one terminal for each way it can come out", () => {
    const found = terminalsOf(
      'const lets = (user: any) => { return user.role === "admin"; };',
    );
    expect(found.map(shown)).toEqual([
      ["delegate", "the route", "positive"],
      ["response", FORBIDDEN, "negative"],
    ]);
    expect(found[1]?.whenAlso?.sourceText).toBe('user.role === "admin"');
    expect(found.map(({ notDefault }) => notDefault)).toEqual([
      undefined,
      true,
    ]);
  });

  it.each([
    ["a constant", "const lets = () => { return true; };", "delegate"],
    ["an arrow without a block", "const lets = () => false;", "response"],
    ["a bare return", "const lets = function () { return; };", "response"],
  ])("gives %s one terminal", (_title, source, kind) => {
    expect(terminalsOf(source).map(shown)).toEqual([
      [kind, kind === "delegate" ? "the route" : FORBIDDEN, "always"],
    ]);
  });

  it("says which exception the refusal is", () => {
    const [refusal] = terminalsOf("const lets = () => false;");
    expect(refusal?.raised).toMatchObject({
      exceptionType: "acme.Refused",
      exceptionAncestors: ["globalThis.Error"],
      statusFields: { status: 403 },
    });
  });

  it("doubts a refusal for a value it can't read, and for one the guard may replace", () => {
    const unread = terminalsOf("const lets = () => elsewhere();");
    expect(unread.map(({ terminal }) => terminal.statusDoubt)).toEqual([
      undefined,
      "suss couldn't tell whether `elsewhere()` can be false",
    ]);
    const replaced = terminalsOf("const lets = () => false;", "it may differ");
    expect(replaced.map(({ terminal }) => terminal.statusDoubt)).toEqual([
      "it may differ",
    ]);
  });

  it("refuses at the end of a function that returns nothing", () => {
    const pattern = decision();
    expect(coversFallthrough(pattern)).toBe(true);
    const found = makeFallthroughTerminal(
      guardIn("const lets = () => {\n};"),
      pattern,
    );
    expect(shown(found)).toEqual(["response", FORBIDDEN, "always"]);
    expect(found.terminal.location).toEqual({ start: 2, end: 2 });
  });
});
