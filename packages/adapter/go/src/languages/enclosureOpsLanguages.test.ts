/**
 * The Go copy of the CLI's cross-language test of the ops over what code
 * is written inside. Go writes no statement outside a function, so the
 * calls the other languages write at the top of a file are a package
 * variable's value here, and a function inside another is a func literal
 * kept in a name.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

import type { CallOps, ValueOps } from "@suss/extractor";

const APP = `package main

import "example.com/other"

func orders() {
	check("cancels", func() { cancel(1) })
	helper := func() {
		check("inside", func() { cancel(2) })
	}
	helper()
}

var _ = setup(cancel(3))

var _ = other.it.skip("later")
`;

afterAll(removePackProjects);

/** The function the call passes at `at`. */
function handed(call: CallOps | undefined, at: number): ValueOps | null {
  return call?.valueAt(at)?.function?.() ?? null;
}

/** The key the value or call is at, which the test expects the ops to give. */
function site(value: ValueOps | CallOps | null | undefined): string {
  const key = value?.site?.();
  expect(key).toBeDefined();
  return key as string;
}

describe("the ops over what code is written inside, asked of Go", () => {
  it("give the call a function written in place is passed to, and where", async () => {
    const at = await packProject({ "app.go": APP });
    const inside = at.calls("app.go", "check")[1];
    const passed = handed(inside, 1)?.passedTo?.();

    expect(site(passed?.call)).toBe(site(inside));
    expect(passed?.at).toBe(1);
  });

  it("give a call the innermost function it is written in, and none at the top of a file", async () => {
    const at = await packProject({ "app.go": APP });
    const [cancels] = at.calls("app.go", "check");
    const [first, , top] = at.calls("app.go", "cancel");

    expect(site(first?.enclosingBody?.())).toBe(site(handed(cancels, 1)));
    expect(top?.enclosingBody?.()).toBeNull();
  });

  it("give a function passed in place the body of the call it is passed to", async () => {
    const at = await packProject({ "app.go": APP });
    const orders = at.module("app.go").export(["orders"]);
    const [cancels, inside] = at.calls("app.go", "check");

    expect(site(handed(cancels, 1)?.enclosingBody?.())).toBe(site(orders));
    expect(site(handed(inside, 1)?.enclosingBody?.())).toBe(
      site(inside?.enclosingBody?.()),
    );
  });

  it("read a callee's member reads back to the name it starts from", async () => {
    const at = await packProject({ "app.go": APP });
    const [skip] = at.calls("app.go", "other.it.skip");
    const member = skip?.member?.() ?? null;
    const root = member?.receiverValue?.() ?? null;

    expect(skip?.receiverValue?.()?.form?.()).not.toBe("name");
    expect(member?.method()).toBe("it");
    expect(root?.form?.()).toBe("name");
    expect(root?.source?.()).toBe("other");
  });
});
