import { Node, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import {
  isMiddlewareFirst,
  parametersTakenBy,
  registeredBy,
  unfollowedKindOf,
} from "./registeredFunctions.js";

import type { RegisteredFunction } from "./registeredFunctions.js";

const PREAMBLE = `
  import helmet from "helmet";
  import web, { type RequestHandler } from "a-framework-that-is-missing";
  declare const mounted: web.Router[];
  declare const guard: RequestHandler;
  type Handler = (req: unknown, res: unknown, next: () => void) => void;
  declare const mode: string;
  declare const prefix: string;
  declare const router: { use(path: string): void } & Handler;
  declare const options: { limit: number };
  declare const maybe: Handler | undefined;
  declare const several: Handler[];
  declare function make(): Handler;
  declare function onError(): (err: unknown, req: unknown, res: unknown, next: unknown) => void;
  declare function anything(): any;
  function allow() {}
  function refuse() {}
  function audit() {}
  const both = [allow, refuse];
  const guards = { open: allow, closed: refuse };
  const partly = { ...helmet, closed: refuse };
  const security = helmet();
  const partList = [allow, ...several];
  const looped: Handler[] = [allow, ...looped];
  const filled: Handler[] = [];
  filled.push(allow);
  const grown = [allow, ...several];
  grown.push(refuse);
`;

/** The arguments of the one call to `apply(...)`. Every test's file has the same path, so each needs a store of its own. */
function argumentsOf(written: string): Node[] {
  const file = createTestProject().createSourceFile(
    "/app/routes.ts",
    `${PREAMBLE}\napply(${written});`,
  );
  const call = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((one) => one.getExpression().getText() === "apply");
  return call?.getArguments() ?? [];
}

function functionsOf(
  written: string,
  resolution = new ResolutionStore(),
): RegisteredFunction[] {
  return argumentsOf(written).flatMap(
    (argument) => registeredBy(argument, resolution).functions,
  );
}

/** What the call registers: a function by its name, one suss can't follow in brackets, with a question mark when it may not run. */
function registered(written: string): string[] {
  return functionsOf(written).map((one) => {
    const text = one.written.getText();
    const known = one.target === null ? `(${text})` : text;
    return one.mayNotRun === undefined ? known : `${known}?`;
  });
}

describe("registeredBy", () => {
  it.each([
    ["a function", "allow", ["allow"]],
    ["each one in a list", "[allow, refuse]", ["allow", "refuse"]],
    ["a list in a constant", "both", ["allow", "refuse"]],
    ["a list spread into the call", "...both", ["allow", "refuse"]],
    [
      "each entry of a table the code picks from",
      "guards[mode]",
      ["allow?", "refuse?"],
    ],
    [
      "a table with something to fall back on",
      "guards[mode] ?? audit",
      ["allow?", "refuse?", "audit?"],
    ],
    [
      "a table it can only read in part, with the pick itself",
      "partly[mode]",
      ["refuse?", "(partly[mode])"],
    ],
    [
      "one side of a condition, without `undefined`",
      'mode === "dev" ? undefined : refuse',
      ["refuse?"],
    ],
    [
      "a list that a condition adds",
      '...(mode === "dev" ? [] : [allow, refuse])',
      ["allow?", "refuse?"],
    ],
    ["what suss can't follow, as it's written", "make()", ["(make())"]],
    [
      "the rest of a list beside something it can't follow",
      "[allow, ...several]",
      ["allow", "(several)"],
    ],
    ["the same in a constant", "partList", ["allow", "(several)"]],
    ["a list that spreads itself", "looped", ["allow", "(looped)"]],
    ["an empty list the code adds to", "filled", ["(filled)"]],
  ])("gives %s", (_, written, expected) => {
    expect(registered(written)).toEqual(expected);
  });

  it("says where a list it can only read in part may change", () => {
    const changeTo = (written: string) =>
      argumentsOf(written).map(
        (argument) => registeredBy(argument, new ResolutionStore()).changedAt,
      );
    expect(changeTo("partList")).toEqual([null]);
    expect(changeTo("grown")[0]?.at.getText()).toContain("grown.push");
  });

  it("quotes what the code picks from in the reason", () => {
    expect(functionsOf("guards[mode]")[0]?.mayNotRun).toBe(
      "suss couldn't tell whether `guards[mode]` gives this one",
    );
  });
});

describe("unfollowedKindOf", () => {
  it.each([
    ["make()", "middleware"],
    ["maybe", "middleware"],
    ["several", "middleware"],
    ["anything()", "unknown"],
    ["router", "router"],
    ["options", "neither"],
    ["prefix", "neither"],
    ['"/users"', "neither"],
    ["/users/", "neither"],
  ])("takes %s for %s", (written, kind) => {
    const [argument] = argumentsOf(written);

    expect(argument && unfollowedKindOf(argument, "use")).toBe(kind);
  });

  it.each([
    ["mounted", "router"],
    ["...mounted", "router"],
    ["guard", "unknown"],
    ["anything()", "unknown"],
  ])("goes by the name of a type it can't find, for %s", (written, kind) => {
    const [argument] = argumentsOf(written);
    const value = Node.isSpreadElement(argument)
      ? argument.getExpression()
      : argument;

    expect(
      value && unfollowedKindOf(value, "use", new Set(["default", "Router"])),
    ).toBe(kind);
  });
});

describe("isMiddlewareFirst", () => {
  it.each([
    ["a function", "allow", true],
    ["a call with a type", "make()", true],
    ["a call without one", "anything()", true],
    ["what a package gives, in a constant", "security", true],
    ["a router", "router", true],
    ["a path", '"/users"', false],
    ["a path in a variable", "prefix", false],
    ["a pattern", "/users/", false],
  ])("is right about %s", (_, written, expected) => {
    const resolution = new ResolutionStore();
    const functions = functionsOf(written, resolution);

    expect(isMiddlewareFirst(functions, "use", resolution)).toBe(expected);
  });
});

describe("parametersTakenBy", () => {
  it.each([
    ["make()", 3],
    ["onError()", 4],
    ["anything()", null],
  ])("counts the parameters of %s", (written, expected) => {
    const [argument] = argumentsOf(written);

    expect(argument && parametersTakenBy(argument)).toBe(expected);
  });
});
