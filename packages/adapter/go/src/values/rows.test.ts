import { describe, expect, it } from "vitest";

import { constant, hole, text, unbounded } from "@suss/values";

import { render } from "./__fixtures__/evaluatedProject.js";
import { BUILTIN } from "./origin.js";
import {
  APPEND_ALL,
  goRows,
  goSoundRows,
  leavesArgumentsAlone,
  RESULT_AT,
} from "./rows.js";

import type { Row, Value } from "@suss/values";

/** What the operator row for `operator` with as many operands gives back. */
function applied(
  rows: readonly Row[],
  operator: string,
  ...operands: Value[]
): string {
  const row = rows.find(
    (one) =>
      one.kind === "operator" &&
      one.operator === operator &&
      one.arity === operands.length,
  );
  if (row?.kind !== "operator") {
    throw new Error(`no ${operator}/${operands.length} row`);
  }
  return render(row.apply(operands, (value) => value));
}

/** What the callee row for `module.name` gives back. */
function called(module: string, name: string, ...args: Value[]): string {
  const row = goRows.find(
    (one) =>
      one.kind === "callee" &&
      one.origin.module === module &&
      one.origin.name === name,
  );
  if (row?.kind !== "callee") {
    throw new Error(`no ${module}.${name} row`);
  }
  const { result } = row.apply({
    receiver: null,
    args,
    contentOf: (value) => value,
  });
  return result === "receiver" ? result : render(result);
}

describe("+", () => {
  it("adds numbers and puts strings one after the other", () => {
    expect(applied(goRows, "+", constant(1), constant(2))).toBe("3");
    expect(applied(goRows, "+", text("/a"), hole("id"))).toBe("/a{id}");
    expect(applied(goRows, "+", constant(1), hole("n"))).toBe("{value}");
    expect(applied(goRows, "+", constant(true), text("a"))).toBe("{value}");
  });

  it("puts two values one after the other for a sound reader only when one is a string", () => {
    expect(applied(goSoundRows, "+", text("/a"), hole("id"))).toBe("/a{id}");
    expect(applied(goSoundRows, "+", constant(1), constant(2))).toBe("3");
    expect(applied(goSoundRows, "+", hole("a"), hole("b"))).toBe("{value}");
  });
});

describe("-", () => {
  it("subtracts and negates numbers it knows", () => {
    expect(applied(goRows, "-", constant(5), constant(2))).toBe("3");
    expect(applied(goRows, "-", constant(5), hole("n"))).toBe("{value}");
    expect(applied(goRows, "-", constant(4))).toBe("-4");
    expect(applied(goRows, "-", hole("n"))).toBe("{value}");
  });
});

describe("comparisons", () => {
  it("orders numbers and strings", () => {
    expect(applied(goRows, "<=", constant(2), constant(2))).toBe("true");
    expect(applied(goRows, ">", constant(1), constant(2))).toBe("false");
    expect(applied(goRows, "<", text("a"), text("b"))).toBe("true");
    expect(applied(goRows, ">=", text("a"), text("a"))).toBe("true");
    expect(applied(goRows, "<", text("a"), hole("b"))).toBe("{value}");
  });
});

describe("several results", () => {
  it("reads a position off several results, and nothing off one value", () => {
    expect(applied(goRows, RESULT_AT, text("a"), constant(0))).toBe("{value}");
  });
});

describe("builtins", () => {
  it("counts nil as empty and leaves a slice of unknown length unknown", () => {
    expect(called(BUILTIN, "len", constant(null))).toBe("0");
    expect(called(BUILTIN, "len", unbounded(text("a")))).toBe("{value}");
  });

  it("keeps appending to a slice of unknown length unknown in length", () => {
    expect(called(BUILTIN, "append", unbounded(text("a")), text("b"))).toBe(
      "[(a|b)...]",
    );
    expect(called(BUILTIN, "append", hole("xs"), text("b"))).toBe("{value}");
    expect(applied(goRows, APPEND_ALL, hole("xs"), hole("more"))).toBe(
      "{value}",
    );
  });
});

describe("library calls", () => {
  it("joins a file path the way path/filepath does on a slash system", () => {
    expect(called("path/filepath", "Join", text("a"), text("b/../c"))).toBe(
      "a/c",
    );
  });

  it("says which library calls leave their arguments alone", () => {
    expect(leavesArgumentsAlone({ module: "strings", name: "Join" })).toBe(
      true,
    );
    expect(leavesArgumentsAlone({ module: "sort", name: "Strings" })).toBe(
      false,
    );
  });
});
