import { describe, expect, it } from "vitest";

import { withHttpMetadata } from "@suss/behavioral-ir";

import { consumer, statusEq, transition } from "../__fixtures__/pairs.js";
import { statusAccessorsFor, successAccessorsFor } from "../contract/declaredContract.js";
import {
  responseReadOf,
  responseRootsOf,
  unsureOf,
} from "./responseConditions.js";

import type {
  BehavioralSummary,
  Predicate,
  ValueRef,
} from "@suss/behavioral-ir";

const NOTHING = { type: "return", value: null } as const;

function rootsOf(summary: BehavioralSummary) {
  return responseRootsOf(
    summary,
    statusAccessorsFor(summary),
    successAccessorsFor(summary),
  );
}

const read = (from: ValueRef, ...path: string[]): ValueRef =>
  path.reduce<ValueRef>(
    (inner, property) => ({
      type: "derived",
      from: inner,
      derivation: { type: "propertyAccess", property },
    }),
    from,
  );

const dependency = (name: string): ValueRef => ({
  type: "dependency",
  name,
  accessChain: [],
});

const input = (inputRef: string): ValueRef => ({
  type: "input",
  inputRef,
  path: [],
});

const truthy = (subject: ValueRef): Predicate => ({
  type: "truthinessCheck",
  subject,
  negated: false,
});

const differs = (left: ValueRef, right: ValueRef): Predicate => ({
  type: "comparison",
  left,
  op: "neq",
  right,
});

/** A fetch consumer that tests the status, the shape every case below starts from. */
const fetchConsumer = consumer("Page", [
  transition("ct-404", { conditions: [statusEq(404)], output: NOTHING }),
]);

describe("responseReadOf", () => {
  it("reads the response through the call that crosses the boundary", () => {
    expect(
      responseReadOf(
        truthy(read(dependency("fetch"), "headers")),
        rootsOf(fetchConsumer),
      ),
    ).toBe("reads");
  });

  it("can't read the response from a prop, state or a literal", () => {
    const roots = rootsOf(fetchConsumer);

    expect(responseReadOf(truthy(read(input("props"), "admin")), roots)).toBe(
      "cannotRead",
    );
    expect(
      responseReadOf(truthy({ type: "state", name: "isOpen" }), roots),
    ).toBe("cannotRead");
    expect(
      responseReadOf(truthy({ type: "literal", value: true }), roots),
    ).toBe("cannotRead");
  });

  it("is unsure of another call's result, an unresolved value and an opaque test", () => {
    const roots = rootsOf(fetchConsumer);

    expect(
      responseReadOf(truthy(read(dependency("useRef"), "current")), roots),
    ).toBe("unsure");
    expect(
      responseReadOf(
        truthy({ type: "unresolved", sourceText: "pending" }),
        roots,
      ),
    ).toBe("unsure");
    expect(
      responseReadOf(
        { type: "opaque", sourceText: "catch", reason: "complexExpression" },
        roots,
      ),
    ).toBe("unsure");
  });

  it("reads the `res` of `.then((res) => ...)` when a status test reads it", () => {
    const status: Predicate = {
      type: "comparison",
      left: read(input("res"), "status"),
      op: "eq",
      right: { type: "literal", value: 404 },
    };
    const thenConsumer = consumer("Page", [
      transition("ct-404", { conditions: [status], output: NOTHING }),
    ]);

    expect(
      responseReadOf(
        truthy(read(input("res"), "redirected")),
        rootsOf(thenConsumer),
      ),
    ).toBe("reads");
  });

  it("reads `await res.json()`, which the adapter writes as the dependency `res.json`", () => {
    expect(
      responseReadOf(
        truthy(read(dependency("res.json"), "error")),
        rootsOf(
          consumer(
            "Page",
            [transition("ct-404", { conditions: [statusEq(404)], output: NOTHING })],
            withHttpMetadata(undefined, { bodyAccessors: ["json"] }),
          ),
        ),
      ),
    ).toBe("reads");
  });

  it("reads a comparison when one side reads the response and the other can't", () => {
    expect(
      responseReadOf(
        differs(read(dependency("fetch"), "url"), read(input("props"), "url")),
        rootsOf(fetchConsumer),
      ),
    ).toBe("reads");
  });

  it("is unsure of a comparison between another call's result and a prop", () => {
    const guard = differs(
      read(dependency("useRef"), "current"),
      read(input("item"), "id"),
    );
    const roots = rootsOf(fetchConsumer);

    expect(responseReadOf(guard, roots)).toBe("unsure");
    expect(unsureOf([guard], roots)).toBe("the result of `useRef`");
  });
});

describe("unsureOf", () => {
  it("picks a value the conditions test over an opaque condition", () => {
    const caught: Predicate = {
      type: "opaque",
      sourceText: "catch",
      reason: "complexExpression",
    };
    const roots = rootsOf(fetchConsumer);

    expect(
      unsureOf(
        [caught, truthy({ type: "unresolved", sourceText: "data" })],
        roots,
      ),
    ).toBe("`data`");
    expect(unsureOf([caught], roots)).toBe(
      "a condition suss couldn't read (`catch`)",
    );
  });
});
