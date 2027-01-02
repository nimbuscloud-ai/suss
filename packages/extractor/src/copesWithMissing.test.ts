/**
 * The shared rule on a small language of its own, so that these tests
 * don't depend on how any adapter reads its source. A program is a tree
 * that the functions below build, and `read()` reads the one variable.
 */

import { describe, expect, it } from "vitest";

import {
  comparedWhenMissing,
  eitherWayRound,
  isShownByFixed,
} from "./comparedWhenMissing.js";
import { askedAround, isSafeUse } from "./copesWithMissing.js";

import type { ComparisonReading } from "./comparedWhenMissing.js";
import type { AskedAt, TestStep, UseReading } from "./copesWithMissing.js";
import type { PassedTest } from "./testedReads.js";

interface Tree {
  readonly kind: string;
  readonly text: string;
  readonly children: readonly Tree[];
  parent: Tree | null;
}

const made = (kind: string, text: string, children: Tree[]): Tree => {
  const tree: Tree = { kind, text, children, parent: null };
  for (const child of children) {
    child.parent = tree;
  }

  return tree;
};

const leaf =
  (kind: string) =>
  (text = ""): Tree =>
    made(kind, text, []);
const around =
  (kind: string) =>
  (...children: Tree[]): Tree =>
    made(kind, "", children);

const read = leaf("read");
const name = leaf("name");
const fixed = leaf("fixed");
const nothing = leaf("nothing");
const fail = leaf("throw");
const exit = leaf("exit");
const leave = leaf("leave");
const work = leaf("work");
const assign = leaf("assign");
const equal = around("equal");
const differs = around("differs");
const oneOf = around("oneOf");
const lower = around("lower");
const not = around("not");
const and = around("and");
const fallback = around("fallback");
const use = around("use");
const field = around("field");
const when = around("if");
const block = around("block");
const choose = around("switch");
const arm = around("case");
const otherwise = around("default");
const inFunction = around("function");
const keep = (text: string, value: Tree): Tree => made("keep", text, [value]);

const all = (tree: Tree): Tree[] => [tree, ...tree.children.flatMap(all)];
const rootOf = (tree: Tree): Tree =>
  tree.parent === null ? tree : rootOf(tree.parent);
const has = (tree: Tree | undefined, kind: string): boolean =>
  tree !== undefined && all(tree).some((one) => one.kind === kind);

const COMPARISON: ComparisonReading<Tree> = {
  comparisonsAt: ({ kind, children, parent }) => {
    const [left, ...rest] = children;
    if (left === undefined) {
      return [];
    }

    if (kind === "equal" || kind === "differs") {
      return rest.flatMap((right) =>
        eitherWayRound(left, right, kind === "equal"),
      );
    }

    if (kind === "oneOf") {
      return [{ value: left, fixed: rest, whenEqual: true }];
    }

    const chosen = kind === "case" ? parent?.children[0] : undefined;
    return chosen === undefined
      ? []
      : [{ value: chosen, fixed: [left], whenEqual: true }];
  },
  fixedValue: ({ kind, text }) => {
    if (kind === "nothing") {
      return null;
    }

    return kind === "fixed" ? text : undefined;
  },
  whenMissing: (node, comparedWith) => {
    const [inside] = node.children;
    if (node.kind === "lower" && inside !== undefined) {
      return COMPARISON.whenMissing(inside, comparedWith);
    }

    return node.kind === "read" ? null : undefined;
  },
};

/** The names an outcome was given to, with the test it came from. */
type Kept = ReadonlyMap<string, Tree>;

/** What a test comes out as without the variable, or null when that isn't known. */
function comesOut(test: Tree, kept: Kept): boolean | null {
  const [left, right] = test.children;
  const from = kept.get(test.text);
  if (test.kind === "name" && from !== undefined) {
    return comesOut(from, kept);
  }

  if (test.kind === "not" && left !== undefined) {
    const inside = comesOut(left, kept);
    return inside === null ? null : !inside;
  }

  if (test.kind === "and" && left !== undefined && right !== undefined) {
    return comesOut(left, kept) === false ? false : comesOut(right, kept);
  }

  return test.kind === "read" ? false : comparedWhenMissing(test, COMPARISON);
}

const STEPS: Readonly<Record<string, TestStep>> = {
  not: "negated",
  and: "throughLogical",
  if: "answer",
  block: "answer",
};

const stepOf = (parent: Tree, _child: Tree, isAnswer: boolean): TestStep => {
  if (parent.kind === "equal" && has(parent, "nothing")) {
    return "compared";
  }

  return STEPS[parent.kind] ?? (isAnswer ? "answer" : "uses");
};

const after = (node: Tree): Tree | undefined => {
  const beside = node.parent?.children ?? [];
  return beside[beside.indexOf(node) + 1];
};

/** The part of an `if` that runs without the variable, and the part that doesn't. */
function armsWithout(branch: Tree, kept: Kept): (Tree | undefined)[] {
  const [test, then, or] = branch.children;
  const isTrue = test !== undefined && comesOut(test, kept) === true;
  return isTrue ? [then, or] : [or, then];
}

function throwsWithout(branch: Tree, kept: Kept): boolean {
  if (branch.kind === "switch") {
    return has(
      branch.children.find(({ kind }) => kind === "default"),
      "throw",
    );
  }

  const [taken, other] = armsWithout(branch, kept);
  return (
    has(taken, "throw") ||
    (has(other, "leave") && after(branch)?.kind === "throw")
  );
}

const branchOf = ({ parent, child }: AskedAt<Tree>): Tree | null => {
  if (child.kind === "switch") {
    return child;
  }

  return parent.kind === "if" ? parent : null;
};

const READING: UseReading<Tree, Kept> = {
  parentOf: ({ parent }) => parent,
  isFunction: ({ kind }) => kind === "function",
  fallbackOf: ({ parent }) =>
    parent?.kind === "fallback" ? (parent.children[1] ?? null) : null,
  askedAround: (at) =>
    askedAround(
      at,
      {
        parentOf: ({ parent }) => parent,
        climbed: (node) => node,
        stepOf,
        isLeftOfAnd: (parent, child) => parent.children[0] === child,
        armsOf: ({ kind, children }) =>
          kind === "switch"
            ? children.filter((one) => one.kind === "case")
            : null,
      },
      COMPARISON,
    ),
  throwsAfter: (asked, kept) => {
    const branch = branchOf(asked);
    return branch === null ? null : throwsWithout(branch, kept);
  },
  failingExits: (asked) => {
    const branch = branchOf(asked);
    const next = branch === null ? undefined : after(branch);
    const inside = branch === null ? [] : all(branch);
    return [...inside, ...(next === undefined ? [] : [next])].filter(
      ({ kind }) => kind === "exit",
    );
  },
  keptOutcome: (outcome, kept) => {
    const { parent } = outcome;
    return parent?.kind === "keep"
      ? {
          uses: all(rootOf(outcome)).filter(
            ({ kind, text }) => kind === "name" && text === parent.text,
          ),
          tested: new Map([...kept, [parent.text, outcome]]),
        }
      : null;
  },
  testsInto: (parent, child): PassedTest<Tree>[] => {
    const [test, then] = parent.children;
    if (test === undefined || child === test) {
      return [];
    }

    return parent.kind === "if" || parent.kind === "and"
      ? [{ test, outcome: child === then }]
      : [];
  },
  testsLeftBefore: (parent, child, counts) =>
    parent.children
      .slice(0, parent.children.indexOf(child))
      .filter(
        ({ kind, children }) => kind === "if" && has(children[1], "leave"),
      )
      .filter(() => counts("leave"))
      .flatMap(({ children }) =>
        children.slice(0, 1).map((test) => ({ test, outcome: false })),
      ),
  isShownBy: (test, outcome, kept) => comesOut(test, kept) === !outcome,
  missingThrowsAt: (owner, kept) =>
    owner.kind === "if" && throwsWithout(owner, kept),
  assignedBefore: (parent, child) =>
    parent.children
      .slice(0, parent.children.indexOf(child))
      .some(({ kind }) => kind === "assign"),
};

const NO_NAMES: Kept = new Map();

/** Whether the program works without the variable: every read of it is safe. */
function works(...statements: Tree[]): boolean {
  return all(block(...statements))
    .filter(({ kind }) => kind === "read")
    .every((at) => isSafeUse(at, NO_NAMES, READING));
}

const isA = (): Tree => equal(read(), fixed("a"));

describe("a variable that is compared with a fixed value", () => {
  it("isn't needed when the program goes on", () => {
    expect(works(when(isA(), block(work())))).toBe(true);
    expect(works(when(differs(fixed("a"), read()), block(work())))).toBe(true);
    expect(works(when(oneOf(read(), fixed("a"), fixed("b")), work()))).toBe(
      true,
    );
    expect(works(when(equal(lower(read()), fixed("a")), work()))).toBe(true);
    expect(works(use(isA()))).toBe(true);
  });

  it("is needed when a missing value ends in a throw", () => {
    expect(works(when(differs(read(), fixed("a")), block(fail())))).toBe(false);
    expect(works(when(not(isA()), block(fail())))).toBe(false);
    expect(works(when(isA(), block(leave())), fail())).toBe(false);
    expect(works(when(isA(), block(fail())))).toBe(true);
    const listed = oneOf(read(), fixed("a"), nothing());
    expect(works(when(listed, block(fail())))).toBe(false);
  });

  it("is needed when the comparison can't be worked out", () => {
    expect(works(when(equal(read(), name("other")), work()))).toBe(false);
  });

  it("is needed when the program also uses it where it may be missing", () => {
    expect(works(when(isA(), work()), use(read()))).toBe(false);
    expect(works(when(isA(), use(read())))).toBe(true);
    expect(works(when(not(isA()), block(leave())), use(read()))).toBe(true);
  });

  it("goes by the arm for everything else in a switch", () => {
    const arms = () => [read(), arm(fixed("a"), work())];
    expect(works(choose(...arms(), otherwise(work())))).toBe(true);
    expect(works(choose(...arms(), otherwise(fail())))).toBe(false);
  });
});

describe("an exit that says the program failed", () => {
  it("counts on the way a missing value takes", () => {
    expect(works(when(not(isA()), block(exit())))).toBe(false);
    expect(works(when(isA(), block(leave())), exit())).toBe(false);
    expect(works(when(isA(), block(exit())))).toBe(true);
  });

  it("doesn't count behind a second test", () => {
    const second = when(name("locked"), block(exit()));
    expect(works(when(not(isA()), block(second)))).toBe(true);
  });
});

describe("an outcome that is given to a name", () => {
  it("is followed to the tests of the name", () => {
    const failing = when(not(name("on")), block(fail()));
    expect(works(keep("on", isA()), failing)).toBe(false);
    const going = when(name("on"), block(work()));
    expect(works(keep("on", isA()), going)).toBe(true);
    expect(works(keep("on", isA()), use(name("on")))).toBe(true);
  });

  it("is followed through three names and no further", () => {
    const through = (...names: string[]): boolean => {
      const last = names.at(-1) ?? "";
      const kept = names.map((one, at) =>
        keep(one, at === 0 ? isA() : not(name(names[at - 1]))),
      );
      const isOff = names.length % 2 === 1;
      const test = isOff ? not(name(last)) : name(last);
      return works(...kept, when(test, block(fail())));
    };
    expect(through("one")).toBe(false);
    expect(through("one", "two")).toBe(false);
    expect(through("one", "two", "three")).toBe(false);
    expect(through("one", "two", "three", "four")).toBe(true);
  });

  it("isn't followed into a field", () => {
    expect(works(field(isA()), when(name("on"), block(fail())))).toBe(true);
  });
});

describe("a variable that is tested without a fixed value", () => {
  it("isn't needed with a fallback, a test that goes on or an earlier write", () => {
    expect(works(use(fallback(read(), fixed("a"))))).toBe(true);
    expect(works(when(read(), use(read())))).toBe(true);
    expect(works(assign(), use(read()))).toBe(true);
    expect(works(and(read(), use(read())))).toBe(true);
    expect(works(use(equal(read(), nothing())))).toBe(true);
    expect(works(use(not(read())))).toBe(true);
  });

  it("is needed when it's used as it is, or when the test throws without it", () => {
    expect(works(use(read()))).toBe(false);
    expect(works(read())).toBe(false);
    expect(works(when(read(), use(read()), block(fail())))).toBe(false);
    expect(works(assign(), inFunction(use(read())))).toBe(false);
  });
});

describe("isShownByFixed", () => {
  it("knows the value is there on the way a missing one doesn't take", () => {
    expect(isShownByFixed(isA(), true, {}, COMPARISON)).toBe(true);
    expect(isShownByFixed(isA(), false, {}, COMPARISON)).toBe(false);
  });

  it("says nothing about null, or when the caller leaves tests out", () => {
    expect(isShownByFixed(isA(), true, { what: "null" }, COMPARISON)).toBe(
      false,
    );
    expect(
      isShownByFixed(isA(), true, { leavesOut: "typeTests" }, COMPARISON),
    ).toBe(false);
  });
});
