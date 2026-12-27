import { describe, expect, it } from "vitest";

import { AlwaysThrows, namesThatMayThrow } from "./alwaysThrows.js";
import { UnmodeledFlow } from "./enumeratePaths.js";

import type { StructuredStatement } from "./structuredStatement.js";

type S = StructuredStatement<string>;

/** Writes the statements of a function, where `call` ends the path if the function of that name always throws. */
type Written = (call: (name: string) => S) => S[];

const goesOn: S = { kind: "opaque", exitKind: null };
const raises: S = { kind: "exit", exit: "throw", exitKind: "throw" };
const returns: S = { kind: "exit", exit: "return", exitKind: "return" };
const quits: S = { kind: "exit", exit: "quit", exitKind: "return" };

const either = (thenBody: S[], elseBody: S[] | null): S => ({
  kind: "if",
  condition: { sourceText: "a", expression: null },
  thenBody,
  elseBody,
  exitKind: "throw",
});

const tried = (tryBody: S[], handler: S[], finallyBody: S[] | null): S => ({
  kind: "try",
  tryBody,
  handlers: [handler],
  elseBody: null,
  finallyBody,
  exitKind: "throw",
});

/** The question over a program, with how often each function was read. */
function programOf(functions: Readonly<Record<string, Written | null>>) {
  const reads = new Map<string, number>();
  const throwers = new AlwaysThrows<string>({
    keyOf: (name) => name,
    statementsOf: (name, throws) => {
      reads.set(name, (reads.get(name) ?? 0) + 1);
      const written = functions[name] ?? null;
      return written === null
        ? null
        : written((called) => (throws(called) ? raises : goesOn));
    },
  });
  return { throwers, reads };
}

const throwing = (functions: Readonly<Record<string, Written | null>>) => {
  const { throwers } = programOf(functions);
  return Object.keys(functions).filter((name) => throwers.has(name));
};

describe("AlwaysThrows", () => {
  it("reads the paths of the function", () => {
    expect(
      throwing({
        refuse: () => [goesOn, raises],
        onBothSides: () => [either([raises], [raises])],
        onOneSide: () => [either([raises], null)],
        comesBack: () => [either([returns], null), raises],
        quits: () => [quits],
        empty: () => [],
        notRunByTheCall: null,
      }),
    ).toEqual(["refuse", "onBothSides"]);
  });

  it("goes on through a function that calls one that throws", () => {
    expect(
      throwing({
        outer: (call) => [goesOn, call("inner")],
        inner: (call) => [call("refuse")],
        refuse: () => [raises],
        maybe: (call) => [either([call("refuse")], null)],
      }),
    ).toEqual(["outer", "inner", "refuse"]);
  });

  it("takes a function that only calls itself to throw", () => {
    expect(
      throwing({
        forever: (call) => [call("forever")],
        countdown: (call) => [either([raises], [call("countdown")])],
        walk: (call) => [either([returns], null), call("walk")],
      }),
    ).toEqual(["forever", "countdown"]);
  });

  it("gives the same answer whichever function of a ring is asked about first", () => {
    const ring: Record<string, Written> = {
      first: (call) => [either([raises], [call("second")])],
      second: (call) => [call("third")],
      third: (call) => [either([call("first")], [call("second")])],
    };
    const withAWayBack: Record<string, Written> = {
      ...ring,
      third: (call) => [either([call("first")], [returns])],
    };
    for (const start of Object.keys(ring)) {
      const { throwers: all } = programOf(ring);
      const { throwers: none } = programOf(withAWayBack);
      all.has(start);
      none.has(start);
      expect(Object.keys(ring).filter((name) => all.has(name))).toHaveLength(3);
      expect(Object.keys(ring).filter((name) => none.has(name))).toEqual([]);
    }
  });

  it("reads a function again when the one it waited for comes back", () => {
    const { throwers, reads } = programOf({
      outer: (call) => [either([call("inner")], [returns])],
      inner: (call) => [call("outer"), raises],
    });
    expect(throwers.has("outer")).toBe(false);
    expect(throwers.has("inner")).toBe(true);
    expect(reads.get("inner")).toBe(2);
  });

  it("keeps the way into a handler around a function that throws only by way of a ring", () => {
    expect(
      throwing({
        outer: (call) => [tried([call("inner")], [returns], null), raises],
        inner: (call) => [call("again")],
        again: (call) => [either([call("inner")], [raises])],
      }),
    ).toEqual(["inner", "again"]);
  });

  it("is false where a cleanup returns, and true where it throws", () => {
    expect(
      throwing({
        returnsInCleanup: () => [tried([raises], [raises], [returns])],
        throwsInCleanup: () => [tried([returns], [returns], [raises])],
      }),
    ).toEqual(["throwsInCleanup"]);
  });

  it("is false for a function with too many paths", () => {
    const manyWays = Array.from({ length: 12 }, () =>
      either([either([returns], null)], [either([returns], null)]),
    );
    expect(throwing({ busy: () => [...manyWays, raises] })).toEqual([]);
  });

  it("reads each function of a large ring once, however many calls there are between them", () => {
    const names = Array.from({ length: 200 }, (_, at) => `fn${at}`);
    const { throwers, reads } = programOf(
      Object.fromEntries(
        names.map((name): [string, Written] => [
          name,
          (call) => [either([raises], names.map(call))],
        ]),
      ),
    );
    expect(names.every((name) => throwers.has(name))).toBe(true);
    expect(Math.max(...reads.values())).toBe(1);
  });

  it("asks for what was read again when it gives a kept answer", () => {
    const again: string[] = [];
    let reading: string[] = [];
    const throwers = new AlwaysThrows<string>({
      keyOf: (name) => name,
      statementsOf: (name, throws) => {
        reading.push(name);
        return name === "refuse" ? [raises] : throws("refuse") ? [raises] : [];
      },
      keep: (ask) => {
        const around = reading;
        reading = [];
        const value = ask();
        const read = reading;
        reading = [...around, ...read];
        return () => {
          again.push(...read);
          return value;
        };
      },
    });
    throwers.has("deny");
    again.length = 0;
    expect(throwers.has("deny")).toBe(true);
    expect(again).toEqual(["deny", "refuse"]);
  });

  it("takes a function whose paths can't be written down to come back", () => {
    const jumps: Written = () => {
      throw new UnmodeledFlow("goto");
    };
    expect(throwing({ jumps, refuse: () => [raises] })).toEqual(["refuse"]);
  });

  it("passes on any other error", () => {
    const breaks: Written = () => {
      throw new TypeError("no such node");
    };
    expect(() => throwing({ breaks })).toThrow("no such node");
  });
});

describe("namesThatMayThrow", () => {
  it("leaves out a name whose last call can't throw on every path", () => {
    expect([
      ...namesThatMayThrow([
        { name: "refuse", ifThrows: [] },
        { name: "deny", ifThrows: ["refuse"] },
        { name: "save", ifThrows: ["commit"] },
        { name: "saveAll", ifThrows: ["save", "refuse"] },
        { name: "ping", ifThrows: ["pong"] },
        { name: "pong", ifThrows: ["ping"] },
      ]),
    ]).toEqual(["refuse", "deny", "ping", "pong"]);
  });

  it("keeps a name that one of its functions may throw under", () => {
    expect([
      ...namesThatMayThrow([
        { name: "fail", ifThrows: ["log"] },
        { name: "fail", ifThrows: [] },
      ]),
    ]).toEqual(["fail"]);
    expect(namesThatMayThrow([]).size).toBe(0);
  });
});
