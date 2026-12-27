// Whether a function may have callers that the rules didn't find, over
// facts written by hand: `box.save(key)`, and nothing says what `box` is.

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { callersOf, mayHaveUnreadCallers } from "./index.js";

type Fact = [string, ...string[]];

const SAVE = "store.ts:20-80";

/** A class with a method `save`, and one call of it on an instance. */
const STORE: readonly Fact[] = [
  ["objectValue", "store.ts:0-90"],
  ["func", SAVE],
  ["holdsProperty", "store.ts:0-90", "save", SAVE],
  ["call", "app.ts:0-10", "store.ts:0-90"],
  ["writtenValue", "app.ts:0-10"],
  ["readsProperty", "app.ts:0-15", "app.ts:0-10", "save"],
  ["call", "app.ts:0-20", "app.ts:0-15"],
  ["callOutsideTests", "app.ts:0-20"],
];

/** `box.<method>(key)` in another file, where `box` is the expression at 0-3. */
const calledOnBox = (method: string): readonly Fact[] => [
  ["readsProperty", "other.ts:0-8", "other.ts:0-3", method],
  ["call", "other.ts:0-20", "other.ts:0-8"],
];
const OUTSIDE_TESTS: Fact = ["callOutsideTests", "other.ts:0-20"];
const ON_BOX = [...calledOnBox("save"), OUTSIDE_TESTS];

/** The class again, where `save` is its own method and the call is `Store.save(key)`. */
const STORE_ITSELF: readonly Fact[] = [
  ["objectValue", "store.ts:0-90"],
  ["func", SAVE],
  ["holdsProperty", "store.ts:0-90", ".save", SAVE],
  ["classSpelling", ".save", "save"],
  ["binds", "app.ts:0-10", "store.ts:0-90"],
  ["readsProperty", "app.ts:0-15", "app.ts:0-10", ".save"],
  ["call", "app.ts:0-20", "app.ts:0-15"],
  ["callOutsideTests", "app.ts:0-20"],
];

function mayMiss(
  facts: readonly Fact[],
  counts?: (file: string) => boolean,
  store = STORE,
): boolean {
  const db = new Database();
  for (const [relation, ...row] of [...store, ...facts]) {
    db.add(relation, row);
  }
  const callers = callersOf(db, [SAVE]).get(SAVE) ?? [];
  expect(callers.map(({ call }) => call)).toContain("app.ts:0-20");
  return mayHaveUnreadCallers(db, SAVE, counts);
}

describe("whether a function may have unread callers", () => {
  it("doesn't when every call by its name is on an object the rules found", () => {
    const other: readonly Fact[] = [
      ["objectValue", "other.ts:30-60"],
      ["binds", "other.ts:0-3", "other.ts:30-60"],
    ];

    expect(mayMiss([])).toBe(false);
    expect(mayMiss([...ON_BOX, ...other])).toBe(false);
  });

  it("does when one is on something the rules know nothing of", () => {
    expect(mayMiss(ON_BOX)).toBe(true);
  });

  it("doesn't for a call by another name, or one in a test", () => {
    expect(mayMiss([...calledOnBox("load"), OUTSIDE_TESTS])).toBe(false);
    expect(mayMiss(calledOnBox("save"))).toBe(false);
  });

  it("does for a call by the name of a field it is stored in", () => {
    const called = [...calledOnBox("onSave"), OUTSIDE_TESTS];
    const stored: Fact = [
      "storesProperty",
      "wire.ts:0-9",
      "onSave",
      SAVE,
      "unplaced",
    ];

    expect(mayMiss(called)).toBe(false);
    expect(mayMiss([...called, stored])).toBe(true);
  });

  it("doesn't for a receiver that a library exports, and does for a module of the project", () => {
    const imported: Fact = ["imports", "other.ts:0-3", "boxes", "box"];
    const inProject: Fact = ["exportsAs", "boxes", "size", "boxes.ts:0-9"];

    expect(mayMiss([...ON_BOX, imported])).toBe(false);
    expect(mayMiss([...ON_BOX, imported, inProject])).toBe(true);
  });

  it("does for a class's own method when a call by its plain name may be on the class", () => {
    const missed = (facts: readonly Fact[]) =>
      mayMiss(facts, undefined, STORE_ITSELF);
    const isTheClass: Fact = ["binds", "other.ts:0-3", "store.ts:0-90"];
    const isAnother: readonly Fact[] = [
      ["objectValue", "other.ts:30-60"],
      ["binds", "other.ts:0-3", "other.ts:30-60"],
    ];
    // Ruby reads a bare call in a class body both ways.
    const alsoReads: Fact = [
      "readsProperty",
      "other.ts:0-8",
      "other.ts:0-3",
      ".save",
    ];

    expect(missed([])).toBe(false);
    expect(missed(ON_BOX)).toBe(true);
    expect(missed([...ON_BOX, isTheClass])).toBe(true);
    expect(missed([...ON_BOX, ...isAnother])).toBe(false);
    expect(missed([...ON_BOX, isTheClass, alsoReads])).toBe(false);
  });

  it("leaves out the files that weren't read for this function", () => {
    expect(mayMiss(ON_BOX, (file) => file !== "other.ts")).toBe(false);
    expect(mayMiss(ON_BOX, (file) => file === "other.ts")).toBe(true);
  });
});
