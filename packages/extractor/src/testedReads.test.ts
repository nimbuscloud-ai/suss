import { describe, expect, it } from "vitest";

import { type PassedTest, readsAfterTests } from "./testedReads.js";

import type {
  PresenceReading,
  RuledOut,
  TestedPlaces,
  WrittenReads,
} from "./testedReads.js";

/** What each word in front of a value rules out about it, in the small test language here. */
const RULES_OUT: Record<string, readonly RuledOut[]> = {
  truthy: ["missing", "null"],
  sent: ["missing"],
  notNull: ["null"],
  unread: [],
};

/** Splits `truthy json.error` into what it asks and the value it asks about. */
function asked(test: string): { word: string; value: string } {
  const [word = "", value = ""] = test.split(" ");
  return { word, value };
}

/** Where a value is: `json.error` at one place, and `json.data.id|json.id` at either of two. */
const placesIn = (expression: string): string[][] =>
  expression.startsWith("json")
    ? expression.split("|").map((place) => place.split("."))
    : [];

const places: TestedPlaces<string> = { placesOf: placesIn, bodyDepth: 1 };

const readAt = (node: string): WrittenReads<string> => ({
  node,
  of: node,
  atEach: placesIn(node).map((path) => [{ path }]),
});

/** `throwing` lists the tests whose statement throws for a missing value, and `askedBy` is the test that every read is made for. */
function presenceOf(
  before: readonly PassedTest<string>[],
  {
    askedBy = null,
    throwing = [],
  }: { askedBy?: string | null; throwing?: readonly string[] } = {},
): PresenceReading<string> {
  return {
    testsBefore: () => before,
    rulesOut: ({ test, outcome }, value, what) => {
      const { word, value: about } = asked(test);
      return (
        outcome &&
        RULES_OUT[word]?.includes(what) === true &&
        value.matches(about)
      );
    },
    isAbout: (test, value) => {
      const { word, value: about } = asked(test);
      return word !== "unread" && value.matches(about);
    },
    askedBy: () => askedBy,
    throwsWithout: (test) => throwing.includes(test),
    isInside: (node, other) => other.endsWith(node),
  };
}

/** What a read of `json.error.message` knows once these tests have come out true. */
function knownAfter(...tests: readonly (string | PassedTest<string>)[]) {
  const node = "json.error.message";
  const passed = tests.map((one) =>
    typeof one === "string" ? { test: one, outcome: true } : one,
  );
  const written = [node, "json.error"].map(readAt);
  const [read] = readsAfterTests(written, presenceOf(passed), places);
  const { shownAt, nullSafeAt, whenMissing } = read?.read ?? {};
  return { shownAt, nullSafeAt, whenMissing };
}

const steps = (...all: number[]) => new Set(all);

describe("readsAfterTests", () => {
  it("knows every member up to the tested one was sent, and no object on the way was null", () => {
    expect(knownAfter("truthy json.error")).toEqual({
      shownAt: steps(1),
      nullSafeAt: steps(1, 2),
      whenMissing: undefined,
    });
    expect(knownAfter("truthy json.error.message")).toEqual({
      shownAt: steps(1, 2),
      nullSafeAt: steps(1, 2, 3),
      whenMissing: { is: "tested" },
    });
  });

  it("keeps apart a test for a missing value and a test for null", () => {
    // `"error" in body` is also true for `{ error: null }`.
    expect(knownAfter("sent json.error")).toEqual({
      shownAt: steps(1),
      nullSafeAt: steps(1),
      whenMissing: undefined,
    });
    // `body.error !== null` is also true for `{}`.
    expect(knownAfter("notNull json.error")).toEqual({
      shownAt: steps(),
      nullSafeAt: steps(1, 2),
      whenMissing: undefined,
    });
  });

  it("knows nothing from a test that failed, or from one on another field", () => {
    const nothing = {
      shownAt: steps(),
      nullSafeAt: steps(),
      whenMissing: undefined,
    };
    expect(knownAfter()).toEqual(nothing);
    expect(knownAfter({ test: "truthy json.error", outcome: false })).toEqual(
      nothing,
    );
    expect(knownAfter("truthy json.data")).toEqual({
      ...nothing,
      nullSafeAt: steps(1),
    });
    expect(knownAfter("truthy order.error")).toEqual(nothing);
  });

  it("adds nothing to a read of the whole response, whatever was tested", () => {
    const whole = { node: "json", of: "json", atEach: [[{ path: [] }]] };
    const passed = [{ test: "truthy json.error", outcome: true }];
    expect(readsAfterTests([whole], presenceOf(passed), places)).toEqual([
      { node: "json", read: { path: [] } },
    ]);
  });

  it("says nothing about a field after a test of the body alone", () => {
    expect(knownAfter("truthy json").shownAt).toEqual(steps());
  });

  it("takes a test it can't read for one that asks, in an expression only", () => {
    const test = "unread json.error";
    expect(knownAfter({ test, outcome: true, inExpression: true })).toEqual({
      shownAt: steps(1),
      nullSafeAt: steps(1, 2),
      whenMissing: undefined,
    });
    expect(knownAfter({ test, outcome: true }).shownAt).toEqual(steps());
  });

  it("asks for the field where the read is only tested", () => {
    expect(askedFor(presenceOf([], { askedBy: "truthy json.error" }))).toEqual({
      path: ["json", "error"],
      whenMissing: { is: "tested" },
      shownAt: steps(),
      nullSafeAt: steps(),
    });
  });

  describe("of a value that can be at two places", () => {
    const either = "json.data.name|json.name";
    const placesAfter = (test: string) =>
      readsAfterTests(
        [readAt(either)],
        presenceOf([{ test, outcome: true }]),
        places,
      ).map(({ read }) => [read.path.join("."), read.whenMissing?.is]);

    it("needs the field at one of them", () => {
      expect(placesAfter("truthy order")).toEqual([
        ["json.data.name", "another"],
        ["json.name", "another"],
      ]);
    });

    it("covers both when the test is of the same value", () => {
      expect(placesAfter(`truthy ${either}`)).toEqual([
        ["json.data.name", "tested"],
        ["json.name", "tested"],
      ]);
    });

    it("covers the one place that is tested, and none for a value that can also be somewhere else", () => {
      expect(placesAfter("truthy json.name")).toEqual([
        ["json.data.name", "another"],
        ["json.name", "tested"],
      ]);
      expect(placesAfter("truthy json.name|json.id")).toEqual([
        ["json.data.name", "another"],
        ["json.name", "another"],
      ]);
    });
  });

  describe("where the program throws without the value", () => {
    it("says so for a read that the test is made for", () => {
      const askedBy = "truthy json.error";
      const presence = presenceOf([], { askedBy, throwing: [askedBy] });
      expect(askedFor(presence)).toEqual({
        path: ["json", "error"],
        shownAt: steps(),
        thrownWithoutAt: steps(1),
        nullSafeAt: steps(),
      });
    });

    it("says so for a read after the test, which still rules out a null", () => {
      const test = "truthy json.error";
      const passed = [{ test, outcome: true }];
      expect(askedFor(presenceOf(passed, { throwing: [test] }))).toEqual({
        path: ["json", "error"],
        shownAt: steps(),
        thrownWithoutAt: steps(1),
        nullSafeAt: steps(1, 2),
      });
    });

    it("goes by a test that doesn't throw when there is one", () => {
      const passed = ["truthy json.error", "sent json.error"].map((test) => ({
        test,
        outcome: true,
      }));
      const presence = presenceOf(passed, { throwing: ["truthy json.error"] });
      expect(askedFor(presence)).toEqual({
        path: ["json", "error"],
        whenMissing: { is: "tested" },
        shownAt: steps(1),
        thrownWithoutAt: steps(1),
        nullSafeAt: steps(1, 2),
      });
    });
  });
});

/** What a read of `json.error` says, given its tests. */
function askedFor(presence: PresenceReading<string>) {
  const [one] = readsAfterTests([readAt("json.error")], presence, places);
  return one?.read;
}
