/**
 * How Python reads a key off a value, and what the code around the read
 * does when the key is missing, for the rules every adapter shares.
 *
 *   data["error"]            # raises
 *   data.get("error")        # gives None
 *   data.get("error", {})    # gives the default
 */

import { valuesInTrees, writtenValues } from "@suss/extractor";
import { TestedValues } from "@suss/resolution";

import { raisesWithout } from "./absentPath.js";
import { children, field, isFunction } from "./ast.js";
import { bodiesOf } from "./body/index.js";
import { KNOWN_CALLS } from "./body/knownCalls.js";
import { classesListed } from "./exceptionClasses.js";
import { callArguments, onlyValueSetTo } from "./facts/values.js";
import { exceptParts, exceptsAround } from "./handlers.js";
import {
  asksOnlyPresence,
  conditionOf,
  isShownBy,
  peelParens,
  type Tested,
  testAround,
  testsBefore,
} from "./presence.js";
import { resolutionKeyOf, stringValueOf } from "./values/evaluator.js";
import { peelValue } from "./values/lowering.js";

import type { Database } from "@suss/datalog";
import type {
  Fallback,
  KeyedReading,
  RuledOut,
  TestedValue,
} from "@suss/extractor";
import type { NodeSet } from "./ast.js";
import type { PyNode } from "./parser.js";

/** `value["key"]` or `value.get("key")`: what is read, and the key. */
export function keyRead(
  node: PyNode,
  facts: Database,
): { from: PyNode; key: string } | null {
  if (node.type === "subscript") {
    const from = field(node, "value");
    const index = field(node, "subscript");
    const key = index === null ? null : stringValueOf(index, facts);
    return from === null || key === null ? null : { from, key };
  }
  const callee = node.type === "call" ? field(node, "function") : null;
  if (
    callee?.type !== "attribute" ||
    field(callee, "attribute")?.text !== "get"
  ) {
    return null;
  }
  const from = field(callee, "object");
  const [first] = callArguments(node);
  const key =
    first?.kind === "positional" ? stringValueOf(first.node, facts) : null;
  return from === null || key === null ? null : { from, key };
}

/** The `b` of `value.get("a", b)`. A default of `None` is what `get` gives back without one. */
export function defaultGivenTo(read: PyNode): Fallback<PyNode> | null {
  const given = read.type === "call" ? callArguments(read)[1] : undefined;
  return given?.kind !== "positional" || given.node.type === "none"
    ? null
    : { first: null, otherwise: given.node, alwaysRuns: true };
}

/**
 * `fieldReads` says which calls read a field of the response, since
 * `client.get(url, body["id"])` gives no default.
 */
export function keyedReading(
  fieldReads: NodeSet,
  facts: Database,
): KeyedReading<PyNode> {
  const testedAs = (value: TestedValue<PyNode>, what: RuledOut): Tested => ({
    is: (expression) => value.matches(expression),
    isKeyOf: (key, container) => {
      const written = stringValueOf(key, facts);
      return written !== null && value.isKeyOf(written, keysOf(container));
    },
    what,
    followsNames: true,
  });
  return {
    childrenOf: (node) => children(node).filter((child) => !isFunction(child)),
    isName: isNameRead,
    readOff: (node) =>
      fieldReads.has(node) ? (keyRead(node, facts)?.from ?? null) : null,
    idOf: (node) => node.id,
    around: ({ parent }) => {
      const around = parent?.type === "argument_list" ? parent.parent : parent;
      return around?.type === "block" ? null : around;
    },
    peeled,
    fallbackAt: (node) => {
      if (fieldReads.has(node)) {
        return defaultGivenTo(node);
      }
      const sides = operandsOf(node, "or");
      return sides === null
        ? null
        : { first: sides.left, otherwise: sides.right };
    },
    testedBy: (node) =>
      node.type === "conditional_expression"
        ? node.namedChild(1)
        : (operandsOf(node, "and")?.left ?? null),
    throwsWhenMissing: raises,
    valuesOf: (name) => {
      const only = onlyValueSetTo(name);
      return only === null ? writtenValues(testedValuesOf(name)) : [only];
    },
    nameKey: (name) => resolutionKeyOf(name, facts),
    membersRead: () => 1,
    nullSafeSteps: () => new Set(),
    membersCaught: (read) =>
      raises(read) && catchesMissingKey(read, facts)
        ? membersRaisedFor(read, facts)
        : 0,
    testsBefore,
    rulesOut: ({ test, outcome }, value, what) =>
      isShownBy(test, outcome, testedAs(value, what)),
    isAbout: (test, value, what) =>
      [true, false].some((outcome) =>
        isShownBy(test, outcome, {
          ...testedAs(value, what),
          leavesOut: "valueTests",
        }),
      ),
    asksOnly: (test, value) =>
      asksOnlyPresence(test, testedAs(value, "missing")),
    askedBy: (read) => (raises(read) ? null : askedBy(read)),
    throwsWithout: (test, value) =>
      raisesWithout(test, testedAs(value, "missing")),
    isInside: (node, other) =>
      node.startIndex >= other.startIndex && node.endIndex <= other.endIndex,
    textOf: (node) => node.text,
  };
}

const testedValuesOf = valuesInTrees(
  (root) => new TestedValues(() => bodiesOf(root).file.body, KNOWN_CALLS),
);

/** Whether a read raises for a missing key, as `body["a"]` does and `body.get("a")` doesn't. */
const raises = (read: PyNode): boolean => read.type === "subscript";

/** The value inside parentheses, an `await` or a walrus. */
function peeled(node: PyNode): PyNode {
  const inner = peelValue(node);
  const value =
    inner.type === "named_expression" ? field(inner, "value") : null;
  return value === null ? inner : peeled(value);
}

/** The mapping whose keys `"a" in data` and `"a" in data.keys()` both look through. */
function keysOf(container: PyNode): PyNode {
  const callee =
    container.type === "call" ? field(container, "function") : null;
  const from =
    callee?.type === "attribute" && field(callee, "attribute")?.text === "keys"
      ? field(callee, "object")
      : null;
  return peelParens(from ?? container);
}

/** The part of each of these that is an identifier without reading a value. */
const NAMED_PARTS: Readonly<Record<string, string>> = {
  // In `body.get("id")` the parser calls `get` an identifier too.
  attribute: "attribute",
  keyword_argument: "name",
  assignment: "left",
  named_expression: "name",
};

/** Whether a node is a name whose value is read here. */
function isNameRead(node: PyNode): boolean {
  const { parent } = node;
  const part = parent === null ? undefined : NAMED_PARTS[parent.type];
  return (
    node.type === "identifier" &&
    (parent === null ||
      part === undefined ||
      field(parent, part)?.id !== node.id)
  );
}

function operandsOf(
  node: PyNode,
  operator: "and" | "or",
): { left: PyNode; right: PyNode } | null {
  if (
    node.type !== "boolean_operator" ||
    field(node, "operator")?.text !== operator
  ) {
    return null;
  }
  const left = field(node, "left");
  const right = field(node, "right");
  return left === null || right === null ? null : { left, right };
}

/** The test a read is only made for: in a branch, in an `assert`, or in a comparison with `None`. */
function askedBy(read: PyNode): PyNode | null {
  const asked = testAround(read, { namesCount: true });
  return asked !== null &&
    (asked.compared ||
      asked.parent.type === "assert_statement" ||
      conditionOf(asked.parent)?.id === asked.child.id)
    ? asked.child
    : null;
}

const MISSING_KEY_ERRORS = new Set([
  "builtins.KeyError",
  "builtins.LookupError",
]);

/** Whether an `except` around a read lists the error a missing key raises. `except Exception` catches every bug as well, so it says nothing about the key. */
function catchesMissingKey(read: PyNode, facts: Database): boolean {
  return exceptsAround(read, isFunction).some(({ clauses }) =>
    clauses.some((clause) =>
      classesListed(exceptParts(clause).listed, facts).catches?.some((name) =>
        MISSING_KEY_ERRORS.has(name),
      ),
    ),
  );
}

/** How many keys in a row the read raises for: two for `data["error"]["message"]`. */
function membersRaisedFor(read: PyNode, facts: Database): number {
  let count = 0;
  let node: PyNode | null = read;
  while (node !== null && raises(node)) {
    const from: PyNode | null = keyRead(node, facts)?.from ?? null;
    count += from === null ? 0 : 1;
    node = from === null ? null : peelValue(from);
  }
  return count;
}
