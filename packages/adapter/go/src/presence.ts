/**
 * What a Go test says about whether the server sent a field.
 *
 *   if reply.Message == "" {          // asks if there's a message
 *     return errors.New(reply.Error)
 *   }
 *   return errors.New(reply.Message)  // runs only when there is one
 *
 * `encoding/json` leaves a field that isn't in the body at its zero value,
 * so a comparison with that value is how Go code asks. A field that was
 * sent as `""` looks the same, and the code treats both alike.
 *
 * The rule in `@suss/extractor` works out what the tests have shown at a
 * read. This gives it the tests, and the rule for reads that come back
 * empty says whether the program fails without the value.
 */

import {
  climbParens,
  copingAt,
  emptyGoes,
  isBranchedOn,
  isJoinedTest,
} from "./defaulted.js";
import { FUNCTION_TYPES } from "./facts/names.js";

import type {
  PassedTest,
  PresenceReading,
  StatementSites,
} from "@suss/extractor";
import type { CopingReading } from "./defaulted.js";
import type { GoNode } from "./parser.js";

type PathsTo = StatementSites<GoNode, GoNode>["pathsTo"];

const VALUE_TYPES: ReadonlySet<string> = new Set([
  "identifier",
  "selector_expression",
]);

/** `pathsTo` gives the tests on each path to the statement a node is in. */
export function presenceIn(
  reading: CopingReading,
  pathsTo: PathsTo,
): PresenceReading<GoNode> {
  return {
    testsBefore: (node) => [
      ...testsOnEveryPath(node, pathsTo),
      ...testsInFrontOf(node),
    ],
    rulesOut: ({ test, outcome }, value) =>
      emptyGoes(test, value.matches, reading) === !outcome,
    isAbout: (test, value) => emptyGoes(test, value.matches, reading) !== null,
    askedBy: (read) => askedBy(read, reading),
    // An error the path reader can't settle, such as `return ErrMissing`,
    // leaves the read unsettled, and it's nearly always a failure.
    throwsWithout: (test, value) => {
      const [first] = test
        .descendantsOfType(VALUE_TYPES)
        .filter((node) => value.matches(node));
      return (
        first !== undefined && copingAt(first, reading).coping !== "defaulted"
      );
    },
    isInside: (node, other) =>
      node.startIndex >= other.startIndex && node.endIndex <= other.endIndex,
  };
}

function testsOnEveryPath(
  node: GoNode,
  pathsTo: PathsTo,
): PassedTest<GoNode>[] {
  const [first = [], ...others] = pathsTo(node) ?? [];
  return first.flatMap(({ expression, polarity }) => {
    const isShared = others.every((path) =>
      path.some(
        (one) =>
          one.expression?.id === expression?.id && one.polarity === polarity,
      ),
    );
    return expression !== null && isShared
      ? [{ test: expression, outcome: polarity === "positive" }]
      : [];
  });
}

/** What an `&&` or an `||` has found on its left by the time it goes on to its right. */
const GOES_ON_AFTER: Record<string, boolean> = { "&&": true, "||": false };

/** The tests a read inside an expression runs after: the status in `res.StatusCode != 200 || reply.Title == ""`. */
export function testsInFrontOf(read: GoNode): PassedTest<GoNode>[] {
  const { parent } = read;
  if (parent === null || FUNCTION_TYPES.has(parent.type)) {
    return [];
  }
  const test = parent.childForFieldName("left");
  const outcome =
    GOES_ON_AFTER[parent.childForFieldName("operator")?.text ?? ""];
  const isAfter =
    parent.type === "binary_expression" && read.fieldName === "right";
  return [
    ...testsInFrontOf(parent),
    ...(isAfter && test !== null && outcome !== undefined
      ? [{ test, outcome, inExpression: true as const }]
      : []),
  ];
}

const ZERO_VALUES: ReadonlySet<string> = new Set(['""', "``", "0", "nil"]);

/** The test that only asks if the read is empty: `v != ""`, `len(v) == 0`, `v == nil`, or a bool the code branches on. */
function askedBy(read: GoNode, reading: CopingReading): GoNode | null {
  // `cmp.Or(v, "failed")` asks about its own argument.
  if (copingAt(read, reading).fallback !== null) {
    return read;
  }

  let test = climbParens(read);
  const compared =
    test.parent?.type === "argument_list" ? test.parent.parent : test;
  const comparison = compared === null ? null : climbParens(compared).parent;
  const isComparison =
    comparison?.type === "binary_expression" &&
    emptyGoes(comparison, (node) => node.id === read.id, reading) !== null;
  if (
    isComparison &&
    comparison.namedChildren.some(({ text }) => ZERO_VALUES.has(text))
  ) {
    return comparison;
  }

  while (test.parent !== null && isJoinedTest(test.parent)) {
    test = climbParens(test.parent);
  }
  return isBranchedOn(test) ? test : null;
}
