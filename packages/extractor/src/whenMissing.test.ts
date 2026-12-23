import { describe, expect, it } from "vitest";

import { whenMissingAt } from "./whenMissing.js";

import type { FallbackReading } from "./whenMissing.js";

/** One expression of a made-up language, with the expressions written in it. */
interface Expr {
  id: string;
  is: "read" | "or" | "parens" | "ifElse" | "call" | "default";
  parts: Expr[];
  around: Expr | null;
}

function expr(id: string, is: Expr["is"], ...parts: Expr[]): Expr {
  const made: Expr = { id, is, parts, around: null };
  for (const part of parts) {
    part.around = made;
  }
  return made;
}

const read = (id: string): Expr => expr(id, "read");
const or = (id: string, ...sides: [Expr, Expr]): Expr =>
  expr(id, "or", ...sides);
const parens = (inner: Expr): Expr => expr(`(${inner.id})`, "parens", inner);
const call = (id: string, ...args: Expr[]): Expr => expr(id, "call", ...args);

const peeled = (node: Expr): Expr =>
  node.is === "parens" ? peeled(node.parts[0] as Expr) : node;

const reading = (throws = false): FallbackReading<Expr> => ({
  idOf: (node) => node.id,
  around: (node) => node.around,
  peeled,
  fallbackAt: ({ is, parts }) => {
    if (is === "or") {
      return { first: parts[0] as Expr, otherwise: parts[1] as Expr };
    }
    return is === "default"
      ? { first: null, otherwise: parts[0] as Expr, alwaysRuns: true }
      : null;
  },
  testedBy: ({ is, parts }) => (is === "ifElse" ? (parts[0] as Expr) : null),
  throwsWhenMissing: () => throws,
});

describe("whenMissingAt", () => {
  it("counts every value of a chain, however it's grouped", () => {
    const [a, b, c] = [read("a"), read("b"), read("c")];
    call("throw", or("chain", a, parens(or("inner", b, c))));

    for (const one of [a, b, c]) {
      expect(whenMissingAt(one, reading())).toEqual({
        is: "another",
        of: "chain",
        among: 3,
      });
    }
  });

  it("needs a value that something is built from before the fallback is tried", () => {
    const [a, b] = [read("a"), read("b")];
    or("chain", call("text(a)", a), call("text(b)", b));

    expect(whenMissingAt(a, reading())).toBeNull();
    expect(whenMissingAt(b, reading())).toEqual({
      is: "another",
      of: "chain",
      among: 2,
    });
  });

  it("copes without a value that is tested, and needs one an arm uses", () => {
    const [test, arm] = [read("test"), read("arm")];
    expr("choice", "ifElse", call("not(test)", test), arm);

    expect(whenMissingAt(test, reading())).toEqual({ is: "tested" });
    expect(whenMissingAt(arm, reading())).toBeNull();
  });

  it("takes the default a read is given, and the chain that read is in", () => {
    const own = expr("get(a, 0)", "default", read("0"));
    expect(whenMissingAt(own, reading())).toEqual({
      is: "another",
      of: "get(a, 0)",
      among: 2,
    });

    const later = expr("get(b, 0)", "default", read("0"));
    or("chain", read("a"), later);
    expect(whenMissingAt(later, reading())).toEqual({
      is: "another",
      of: "chain",
      among: 3,
    });
  });

  it("needs a value whose read throws, unless it runs only when another is missing", () => {
    const [a, b, test] = [read("a"), read("b"), read("test")];
    or("chain", a, b);
    expr("choice", "ifElse", test, read("arm"));

    expect(whenMissingAt(a, reading(true))).toBeNull();
    expect(whenMissingAt(test, reading(true))).toBeNull();
    expect(whenMissingAt(b, reading(true))).toEqual({
      is: "another",
      of: "chain",
      among: 2,
    });

    // `get(c, body["d"])` reads `d` before it looks for `c`.
    const d = read("d");
    expr("get(c, d)", "default", d);
    expect(whenMissingAt(d, reading(true))).toBeNull();
    expect(whenMissingAt(d, reading())).toEqual({
      is: "another",
      of: "get(c, d)",
      among: 2,
    });
  });
});
