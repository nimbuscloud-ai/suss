import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { comesBack, handsBackTo, pathsOfHelper } from "./handedHelpers.js";

import type { HandedHelper, HandedHelperReading } from "./handedHelpers.js";
import type { RawBranch } from "./index.js";

/** Whether a value `from` passes to `to` comes back, where each name passes it to the names listed for it. */
function back(
  calls: Record<string, string[]>,
  from: string,
  to: string,
): boolean {
  return comesBack(from, to, {
    keyOf: (name) => name,
    passesTo: (name) => calls[name] ?? [],
  });
}

describe("comesBack", () => {
  it("finds a helper that passes the value to itself", () => {
    expect(back({ a: ["a"] }, "a", "a")).toBe(true);
  });

  it("finds a circle through other helpers, from each of them", () => {
    const calls = { a: ["b"], b: ["c"], c: ["a"] };

    expect(back(calls, "a", "b")).toBe(true);
    expect(back(calls, "b", "c")).toBe(true);
    expect(back(calls, "c", "a")).toBe(true);
  });

  it("leaves a call into a circle that never gets back to the caller", () => {
    expect(back({ a: ["b"], b: ["c"], c: ["b"] }, "a", "b")).toBe(false);
  });

  it("looks at each helper once where every one of a layer calls all of the next", () => {
    const asked: string[] = [];
    const found = comesBack("start", "0-0", {
      keyOf: (name) => name,
      passesTo: (name) => {
        asked.push(name);
        const layer = Number(name.split("-")[0]) + 1;
        return layer === 20 ? [] : [0, 1, 2, 3].map((at) => `${layer}-${at}`);
      },
    });

    expect(found).toBe(false);
    expect(asked).toHaveLength(1 + 19 * 4);
  });
});

const PATH = {
  conditions: [],
  effects: [{ type: "invocation" }],
} as unknown as RawBranch;

function helper(key: string, ...handed: string[]): HandedHelper<string> {
  return { key, definition: key, handed: new Set(handed) };
}

/** A reading that lists the helpers it read. */
function reading(
  facts: Database | undefined,
  handsTo: Record<string, HandedHelper<string>[]> = {},
): { read: string[]; reading: HandedHelperReading<string> } {
  const read: string[] = [];
  return {
    read,
    reading: {
      facts,
      dependsOn: () => null,
      read: ({ key }) => {
        read.push(key);
        return [PATH];
      },
      handsTo: ({ key }) => handsTo[key] ?? [],
    },
  };
}

describe("pathsOfHelper", () => {
  it("reads a helper once in a run for the same parameters, and leaves its effects out", () => {
    const { read, reading: once } = reading(new Database());

    const paths = pathsOfHelper(helper("check", "a", "b"), once);

    expect(pathsOfHelper(helper("check", "b", "a"), once)).toBe(paths);
    expect(paths).toEqual([{ ...PATH, effects: [] }]);
    expect(read).toEqual(["check"]);

    pathsOfHelper(helper("check", "a"), once);
    expect(read).toEqual(["check", "check"]);
  });

  it("reads a helper again where what it depends on is different", () => {
    const { read, reading: once } = reading(new Database());

    pathsOfHelper(helper("check", "r"), once);
    pathsOfHelper(helper("check", "r"), { ...once, dependsOn: () => "axios" });

    expect(read).toHaveLength(2);
  });

  it("reads a helper each time when there are no facts to keep it with", () => {
    const { read, reading: each } = reading(undefined);

    pathsOfHelper(helper("check", "r"), each);
    pathsOfHelper(helper("check", "r"), each);

    expect(read).toHaveLength(2);
  });
});

describe("handsBackTo", () => {
  it("tells one helper with the response in two parameters apart", () => {
    const [first, second] = [helper("check", "r"), helper("check", "body")];
    const { reading: one } = reading(new Database(), { log: [second] });

    expect(handsBackTo(second, helper("log", "r"), one)).toBe(true);
    expect(handsBackTo(first, helper("log", "r"), one)).toBe(false);
  });
});
