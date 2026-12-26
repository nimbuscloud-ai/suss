import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { pickedValuesOf } from "./pickedValues.js";

const PREAMBLE = `
  import { more } from "a-package";
  declare const mode: string;
  function allow() {}
  function refuse() {}
  const guards = { open: allow, closed: refuse };
  const ordered = [allow, refuse];
  const partly = { ...more, closed: refuse };
  const methods = { open() {}, closed: refuse };
  const added: Record<string, () => void> = { open: allow };
  added.closed = refuse;
  const replaced = { open: allow, closed: refuse };
  replaced.open = refuse;
  const grown = [allow];
  grown.push(refuse);
  const empty: Record<string, () => void> = {};
  const byMode = { dev: guards };
  const chosen = mode === "dev" ? allow : refuse;
  const kept = guards[mode];
  let set = refuse;
  if (mode === "dev") { set = allow; }
  function make() { return mode === "dev" ? allow : refuse; }
`;

/** What the first argument of `apply(...)` picks from, as the code writes it. */
function picked(
  written: string,
): { values: string[]; complete: boolean } | null {
  const file = createTestProject().createSourceFile(
    "/app/routes.ts",
    `${PREAMBLE}\napply(${written});`,
  );
  const call = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((one) => one.getExpression().getText() === "apply");
  const [node] = call?.getArguments() ?? [];
  if (node === undefined) {
    throw new Error("the code has no `apply(...)`");
  }
  const found = pickedValuesOf(node, new ResolutionStore());
  return found === null
    ? null
    : {
        values: found.values.map((one) => one.getText()),
        complete: found.complete,
      };
}

const BOTH = { values: ["allow", "refuse"], complete: true };

describe("pickedValuesOf", () => {
  it.each([
    ["an entry of a table", "guards[mode]"],
    ["the same through a cast", "(guards[mode] as any)"],
    ["the same kept in a constant", "kept"],
    ["an element of a list", "ordered[Number(mode)]"],
    ["a condition written there", 'mode === "dev" ? allow : refuse'],
    ["a condition kept in a constant", "chosen"],
    ["either side of `||`", "allow || refuse"],
    ["either side of `??`", "allow ?? refuse"],
  ])("gives both values for %s", (_, written) => {
    expect(picked(written)).toEqual(BOTH);
  });

  it("gives the function behind each value a variable is set to", () => {
    const found = picked("set");

    expect(new Set(found?.values)).toEqual(
      new Set(["function allow() {}", "function refuse() {}"]),
    );
    expect(found?.complete).toBe(true);
  });

  it("gives every side of a condition inside another", () => {
    expect(picked('mode === "a" ? allow : (more ?? refuse)')).toEqual({
      values: ["allow", "more", "refuse"],
      complete: true,
    });
  });

  it("leaves out what `&&` tests", () => {
    expect(picked('mode === "dev" && allow')).toEqual({
      values: ["allow"],
      complete: true,
    });
  });

  it("gives the method a table writes in place", () => {
    expect(picked("methods[mode]")).toEqual({
      values: ["open() {}", "refuse"],
      complete: true,
    });
  });

  it("says when a table spreads something it can't read", () => {
    expect(picked("partly[mode]")).toEqual({
      values: ["refuse"],
      complete: false,
    });
  });

  it("has an entry the code adds after it wrote the table", () => {
    expect(picked("added[mode]")).toEqual(BOTH);
  });

  it.each([
    ["gives an entry another value later", "replaced[mode]"],
    ["adds to a list later", "grown[Number(mode)]"],
  ])("says the values may not be all when the code %s", (_, written) => {
    expect(picked(written)?.complete).toBe(false);
  });

  it.each([
    ["a table with no entry written anywhere", "empty[mode]"],
    ["a name with one value", "allow"],
    ["an entry the code states", "guards.open"],
    ["a call", "make()"],
    ["an entry of an entry it picks", "byMode[mode].open"],
    ["an import it has no source for", "more"],
  ])("is null for %s", (_, written) => {
    expect(picked(written)).toBeNull();
  });
});
