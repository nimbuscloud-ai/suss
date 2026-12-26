/**
 * How Ruby reads a key off a value, and what the code around the read
 * does when the key is missing, for the rules every adapter shares.
 *
 *   data["error"]                  # gives nil
 *   data.dig("error", "message")   # gives nil, also without an error
 *   data.fetch("error")            # raises
 *   data.fetch("error", {})        # gives the default
 */

import { valuesInTrees, writtenValues } from "@suss/extractor";
import { TestedValues } from "@suss/resolution";

import { raisesWithout } from "./absentPath.js";
import {
  children,
  field,
  LAMBDA_TYPE,
  METHOD_TYPES,
  readAsType,
  readCallArgs,
} from "./ast.js";
import { bodiesOf } from "./body/index.js";
import { KNOWN_CALLS } from "./body/knownCalls.js";
import { maySkip, soleValueOf } from "./facts/locals.js";
import { rescuesAround } from "./handlers.js";
import { classesListedIn } from "./listedClasses.js";
import {
  asksOnlyPresence,
  conditionOf,
  isAnd,
  isLogical,
  isShownBy,
  type PresenceMethods,
  presenceMethodsIn,
  type Tested,
  testAround,
  testsBefore,
} from "./presence.js";
import { nestingAt } from "./scope.js";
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
import type { RbNode } from "./parser.js";

/** The methods that read a hash at keys, and how many leading arguments are keys. */
const KEY_METHODS: Record<string, number> = {
  fetch: 1,
  dig: Number.POSITIVE_INFINITY,
};

/** `value[key]`, `value.fetch(key)` or `value.dig(*keys)`: what is read, and the keys. */
export function keyRead(
  node: RbNode,
  facts: Database,
): { from: RbNode; keys: string[] } | null {
  if (node.type === "element_reference") {
    const [from, index, ...rest] = children(node);
    const key =
      index === undefined || rest.length > 0
        ? null
        : stringValueOf(index, facts);
    return from === undefined || key === null ? null : { from, keys: [key] };
  }
  const method = methodOf(node);
  const keyCount = method === undefined ? undefined : KEY_METHODS[method];
  const from = field(node, "receiver");
  if (keyCount === undefined || from === null) {
    return null;
  }
  const { positional } = readCallArgs(field(node, "arguments"));
  const written = positional.slice(0, keyCount);
  const keys = written.flatMap((one) => stringValueOf(one, facts) ?? []);
  return keys.length === 0 || keys.length !== written.length
    ? null
    : { from, keys };
}

/** The `b` of `value.fetch(:a, b)` or `value.fetch(:a) { b }`. A default of `nil` is what `[]` gives back without one. */
function defaultGivenTo(read: RbNode): Fallback<RbNode> | null {
  if (methodOf(read) !== "fetch") {
    return null;
  }
  const block = field(read, "block");
  if (block !== null) {
    return { first: null, otherwise: block };
  }
  const given = readCallArgs(field(read, "arguments")).positional[1];
  return given === undefined || given.type === "nil"
    ? null
    : { first: null, otherwise: given, alwaysRuns: true };
}

export function methodOf(node: RbNode): string | undefined {
  return node.type === "call" ? field(node, "method")?.text : undefined;
}

/**
 * `fieldReads` says which calls read a field of the response, since
 * `client.fetch(url, body["id"])` gives no default.
 */
export function keyedReading(
  fieldReads: NodeSet,
  facts: Database,
  childrenOf: (node: RbNode) => readonly RbNode[],
): KeyedReading<RbNode> {
  const methods = presenceMethodsIn(facts);
  const testedAs = (value: TestedValue<RbNode>, what: RuledOut): Tested => ({
    is: (expression) => value.matches(expression),
    isKeyOf: (key, container) => {
      const written = stringValueOf(key, facts);
      return written !== null && value.isKeyOf(written, container);
    },
    methods,
    what,
    followsNames: true,
  });
  return {
    childrenOf,
    isName: isNameRead,
    readOff: (node) =>
      fieldReads.has(node) ? (keyRead(node, facts)?.from ?? null) : null,
    idOf: (node) => node.id,
    around: ({ parent }) =>
      parent?.type === "argument_list" ? parent.parent : parent,
    peeled,
    fallbackAt: (node) => {
      if (fieldReads.has(node)) {
        return defaultGivenTo(node);
      }
      const left = field(node, "left");
      const right = field(node, "right");
      return !isLogical(node) || isAnd(node) || left === null || right === null
        ? null
        : { first: left, otherwise: right };
    },
    testedBy: (node) => {
      if (node.type === "conditional") {
        return field(node, "condition");
      }
      return isAnd(node) ? field(node, "left") : null;
    },
    throwsWhenMissing: raises,
    valuesOf: (name) => {
      const only = soleValueOf(name);
      return only === null
        ? writtenValues(testedValuesOf(name)).map((value) =>
            value === null || maySkip(value, name) ? null : value,
          )
        : [only];
    },
    nameKey: resolutionKeyOf,
    membersRead: (read) => keyRead(read, facts)?.keys.length ?? 0,
    nullSafeSteps: (read, path) => nullSafeSteps(read, path, facts),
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
    askedBy: (read) => (raises(read) ? null : askedBy(read, methods)),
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

/** Whether a read raises for a missing key, as `body.fetch("a")` does and `body["a"]` doesn't. */
function raises(read: RbNode): boolean {
  return (
    methodOf(read) === "fetch" &&
    field(read, "block") === null &&
    readCallArgs(field(read, "arguments")).positional.length < 2
  );
}

/** The value inside parentheses, or the one an assignment passes on. */
function peeled(node: RbNode): RbNode {
  const inner = peelValue(node);
  const value = inner.type === "assignment" ? field(inner, "right") : null;
  return value === null ? inner : peeled(value);
}

/** The part of each of these that is an identifier without reading a value. */
const NAMED_PARTS: Readonly<Record<string, string>> = {
  // In `body.fetch("id")` the parser calls `fetch` an identifier too.
  call: "method",
  assignment: "left",
  operator_assignment: "left",
};

/** Whether a node is a local whose value is read here. */
function isNameRead(node: RbNode): boolean {
  const { parent } = node;
  const part = parent === null ? undefined : NAMED_PARTS[parent.type];
  return (
    readAsType(node) === "identifier" &&
    (parent === null ||
      part === undefined ||
      field(parent, part)?.id !== node.id)
  );
}

/** The steps a `dig` takes after its first key, which it stops at when one gives nil, and the first step of a read after `&.`. */
function nullSafeSteps(
  read: RbNode,
  path: readonly string[],
  facts: Database,
): ReadonlySet<number> {
  const first = path.length - (keyRead(read, facts)?.keys.length ?? 0);
  const steps = [...path.keys()].filter((step) => step > first);
  return new Set(
    field(read, "operator")?.text === "&." ? [first, ...steps] : steps,
  );
}

/** The test a read is only made for: in a branch, of its class, or in a comparison with `nil`. */
function askedBy(read: RbNode, methods: PresenceMethods): RbNode | null {
  const asked = testAround(read, { methods, namesCount: true });
  return asked !== null &&
    (asked.compared || conditionOf(asked.parent)?.id === asked.child.id)
    ? asked.child
    : null;
}

const MISSING_KEY_ERRORS = new Set(["KeyError", "IndexError"]);

const RUNS_ON_ITS_OWN: ReadonlySet<string> = new Set([
  ...METHOD_TYPES,
  LAMBDA_TYPE,
]);

/** Whether a `rescue` around a read lists the error a missing key raises. `rescue StandardError` catches every bug as well, so it says nothing about the key. */
function catchesMissingKey(read: RbNode, facts: Database): boolean {
  const nesting = nestingAt(read);
  return rescuesAround(read, (node) => RUNS_ON_ITS_OWN.has(node.type)).some(
    ({ clauses }) =>
      clauses.some((clause) => {
        const listed = children(field(clause, "exceptions"));
        return classesListedIn(listed, nesting, facts).refs.some(({ text }) =>
          MISSING_KEY_ERRORS.has(text.replace(/^::/, "")),
        );
      }),
  );
}

/** How many keys in a row the read raises for: two for `data.fetch("error").fetch("message")`. */
function membersRaisedFor(read: RbNode, facts: Database): number {
  let count = 0;
  let node: RbNode | null = read;
  while (node !== null && raises(node)) {
    const from: RbNode | null = keyRead(node, facts)?.from ?? null;
    count += from === null ? 0 : 1;
    node = from === null ? null : peelValue(from);
  }
  return count;
}
