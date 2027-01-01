/**
 * Decides whether a read is defaulted, meaning the program still works
 * when the value is missing. Either an `or` supplies a fallback, or the
 * program tests the value for presence and uses it only where the test
 * passed, and the path a missing value takes does not end in a raise.
 *
 * The test can be on the read itself or on a local the read initializes
 * inside a function, in any of the forms the presence reader knows. The
 * TypeScript and Ruby adapters apply the same rule to their own syntax. A
 * read that raises when the value is missing, `os.environ["X"]`, is
 * defaulted only by a test that runs before it.
 */

import { absentPathRaises, continuationRaises } from "./absentPath.js";
import {
  children,
  enclosingFunction,
  field,
  stringLiteralValue,
} from "./ast.js";
import { functionBinding, sharedNameKey } from "./facts/values.js";
import {
  climbParens,
  conditionOf,
  isShownBy,
  peelParens,
  type Tested,
  testAround,
  testsInto,
  testsLeftBefore,
} from "./presence.js";
import {
  environmentReadAt,
  spellsEnvironment,
} from "./stdlib/environmentRead.js";

import type { SiteRead } from "@suss/recognize";
import type { PythonFactSource } from "./factSource.js";
import type { PyNode } from "./parser.js";
import type { AskedAt } from "./presence.js";

/**
 * An environment read as the environment chain reads it, and the facts
 * to ask the chain about another expression, so a test that writes the
 * read another way still counts.
 */
export interface VariableRead {
  readonly site: SiteRead;
  readonly source: PythonFactSource;
}

/**
 * Whether `test` comes out as `outcome` whenever the expression has a
 * value. A presence test of it does, and so does `x and x is not None`,
 * but `x and ready` also asks something else.
 */
export function decidesPresence(
  test: PyNode,
  outcome: boolean,
  matches: (expression: PyNode) => boolean,
): boolean {
  const expression = peelParens(test);
  if (expression.type === "not_operator") {
    const operand = field(expression, "argument");
    return operand !== null && decidesPresence(operand, !outcome, matches);
  }
  if (expression.type !== "boolean_operator") {
    return isShownBy(expression, outcome, {
      is: matches,
      isKeyOf: () => false,
      leavesOut: "typeTests",
    });
  }
  const operands = [field(expression, "left"), field(expression, "right")];
  const decides = (operand: PyNode | null) =>
    operand !== null && decidesPresence(operand, outcome, matches);
  // `a and b` comes out true only when both do, and `a or b` false only when both do.
  return (field(expression, "operator")?.text === "and") === outcome
    ? operands.every(decides)
    : operands.some(decides);
}

/**
 * Whether the program copes with this read coming back empty. Pass
 * `variable` for a read of the environment, so a test that writes the
 * read another way still counts.
 */
export function isDefaultedAt(read: PyNode, variable?: VariableRead): boolean {
  const tested =
    variable === undefined ? sameText(read) : sameVariable(variable);
  if (hasFallbackOperand(read) || isPresentAt(read, tested)) {
    return true;
  }
  if (variable?.site.raises === true) {
    return false;
  }
  if (isPresenceTest(read, tested)) {
    return true;
  }
  const local = localNamedBy(read);
  if (local === null) {
    return false;
  }
  const throughLocal: Tested = {
    is: (expression) => refersTo(expression, local),
    isKeyOf: () => false,
  };
  return usesOf(local).every((use) => isSafeUse(use, throughLocal));
}

/** A test is about a read when it writes the same source text. */
function sameText(read: PyNode): Tested {
  return {
    is: (expression) => expression.text === read.text,
    isKeyOf: () => false,
  };
}

/** A test is about an environment variable however it writes its own read of it, and in `"X" in os.environ`. */
function sameVariable({ site, source }: VariableRead): Tested {
  return {
    is: (expression) => {
      const other = environmentReadAt(expression, source);
      return other !== null && isSameKey(other, site);
    },
    isKeyOf: (key, container) => {
      if (!spellsEnvironment(container, source)) {
        return false;
      }
      const written = stringLiteralValue(key);
      return written === null
        ? site.entry === null && key.text === site.keySource
        : written === site.entry;
    },
  };
}

/** Two reads of one written-out entry, or of one computed key written the same way. */
function isSameKey(one: SiteRead, other: SiteRead): boolean {
  return one.entry === null
    ? other.entry === null && one.keySource === other.keySource
    : one.entry === other.entry;
}

/** Whether a missing value never reaches this use. */
function isSafeUse(use: PyNode, tested: Tested): boolean {
  return (
    hasFallbackOperand(use) ||
    isPresenceTest(use, tested) ||
    isPresentAt(use, tested)
  );
}

/**
 * Whether an `or` supplies a value when this read comes back empty. The
 * climb continues through a chain, so B in `A or B or "d"` counts, and
 * stops where the read is the final operand and is itself the fallback.
 */
function hasFallbackOperand(node: PyNode): boolean {
  return fallbackOperandOf(node) !== null;
}

/** The right side of the `or` this read falls back through, or null when nothing falls back from it. */
export function fallbackOperandOf(node: PyNode): PyNode | null {
  let child = node;
  let parent = node.parent;
  while (parent !== null) {
    if (parent.type === "parenthesized_expression") {
      child = parent;
      parent = parent.parent;
      continue;
    }
    if (
      parent.type !== "boolean_operator" ||
      field(parent, "operator")?.text !== "or"
    ) {
      return null;
    }
    if (field(parent, "left")?.id === child.id) {
      return field(parent, "right");
    }
    child = parent;
    parent = parent.parent;
  }
  return null;
}

/**
 * Whether the value is only tested here and never passed on: `if x:`,
 * `not x`, `x is None`, or a conditional expression's condition. An
 * `and` or `or` operand counts when the whole expression is tested the
 * same way or its result is thrown away. A test that branches counts
 * only when the path a missing value takes does not raise, so
 * `if not x: raise ...` leaves the read required.
 */
function isPresenceTest(node: PyNode, tested: Tested): boolean {
  const asked = testAround(node);
  return asked !== null && isTestedAt(asked, tested);
}

/** Where a test's value ends up: the condition of a branch, a statement of its own, or a boolean kept for later. */
function isTestedAt(
  { parent, child, compared, negated, throughLogical, guardsAnd }: AskedAt,
  tested: Tested,
): boolean {
  if (child.type === "match_statement") {
    return !absentPathRaises(child, tested);
  }
  if (conditionOf(parent)?.id === child.id) {
    return !absentPathRaises(parent, tested);
  }
  if (throughLogical && parent.type === "expression_statement") {
    return !continuationRaises(parent);
  }
  return compared || negated || guardsAnd;
}

/**
 * Whether some enclosing test has already passed by the time `node`
 * runs: `node` is in the branch a present value takes, or it follows an
 * `if` that leaves on the absent branch. Raising there does not count: a
 * program that raises has not coped with the missing value.
 */
function isPresentAt(node: PyNode, tested: Tested): boolean {
  let child = node;
  let parent = node.parent;
  let crossedFunction = false;
  while (parent !== null) {
    if (child.type === "function_definition" || child.type === "lambda") {
      crossedFunction = true;
    }
    const inBranch = testsInto(parent, child).some((passed) =>
      isShownBy(passed.test, passed.outcome, tested),
    );
    const pastExit = testsLeftBefore(
      parent,
      child,
      (exit) => exit === "leave",
    ).some((passed) => isShownBy(passed.test, passed.outcome, tested));
    if (
      (inBranch && !absentPathRaises(parent, tested)) ||
      pastExit ||
      (!crossedFunction && assignedBefore(parent, child, tested))
    ) {
      return true;
    }
    child = parent;
    parent = parent.parent;
  }
  return false;
}

/**
 * Whether an earlier statement in the same block or module populated
 * this target via `os.environ.setdefault("X", ...)` or `os.environ["X"] = ...`.
 */
function assignedBefore(
  parent: PyNode,
  child: PyNode,
  tested: Tested,
): boolean {
  if (parent.type !== "block" && parent.type !== "module") {
    return false;
  }
  const statements = children(parent);
  const at = statements.findIndex(({ id }) => id === child.id);
  return statements.slice(0, Math.max(at, 0)).some((statement) => {
    const inner =
      statement.type === "expression_statement"
        ? statement.namedChild(0)
        : null;
    if (inner === null) {
      return false;
    }
    if (inner.type !== "assignment") {
      return setsDefaultIn(peelParens(inner), tested);
    }
    const left = field(inner, "left");
    const right = field(inner, "right");
    return (
      right !== null &&
      ((left !== null &&
        peelParens(right).type !== "none" &&
        assignsKeyIn(peelParens(left), tested)) ||
        setsDefaultIn(peelParens(right), tested))
    );
  });
}

/** Whether `target` is `container[key]` for the environment entry `tested` tracks. */
function assignsKeyIn(target: PyNode, tested: Tested): boolean {
  if (target.type !== "subscript") {
    return false;
  }
  const container = field(target, "value");
  const key = field(target, "subscript");
  return (
    container !== null &&
    key !== null &&
    tested.isKeyOf(peelParens(key), peelParens(container))
  );
}

/** Whether `call` is `container.setdefault(key, default)` with a non-None default for `tested`. */
function setsDefaultIn(call: PyNode, tested: Tested): boolean {
  if (call.type !== "call") {
    return false;
  }
  const fn = field(call, "function");
  if (
    fn === null ||
    fn.type !== "attribute" ||
    field(fn, "attribute")?.text !== "setdefault"
  ) {
    return false;
  }
  const receiver = field(fn, "object");
  const [key, fallback] = children(field(call, "arguments"));
  if (receiver === null || key === undefined || fallback === undefined) {
    return false;
  }
  const fallbackValue =
    fallback.type === "keyword_argument" ? field(fallback, "value") : fallback;
  return (
    fallbackValue !== null &&
    peelParens(fallbackValue).type !== "none" &&
    tested.isKeyOf(peelParens(key), peelParens(receiver))
  );
}

/** A local the read initializes, the function it belongs to, and the key its uses share. */
interface Local {
  name: PyNode;
  scope: PyNode;
  key: string;
}

/**
 * The local `x = <read>` writes, when `x` belongs to the function the
 * assignment is in. A name at module level can be imported elsewhere,
 * where its uses are out of sight.
 */
function localNamedBy(read: PyNode): Local | null {
  const value = climbParens(read);
  const assignment = value.parent;
  if (
    assignment === null ||
    assignment.type !== "assignment" ||
    field(assignment, "right")?.id !== value.id
  ) {
    return null;
  }
  const name = field(assignment, "left");
  const scope = enclosingFunction(assignment);
  if (name === null || name.type !== "identifier" || scope === null) {
    return null;
  }
  return functionBinding(name) === null
    ? null
    : { name, scope, key: bindingKeyOf(name) };
}

/**
 * The key the value facts give a name where it is written. The file path
 * only prefixes the key, and every key compared here comes from one file.
 */
function bindingKeyOf(name: PyNode): string {
  return sharedNameKey("", name);
}

function refersTo(identifier: PyNode, local: Local): boolean {
  return (
    identifier.type === "identifier" &&
    identifier.text === local.name.text &&
    bindingKeyOf(identifier) === local.key
  );
}

/** Every place the function reads or writes the local, other than the assignment the read is in. */
function usesOf(local: Local): PyNode[] {
  return local.scope
    .descendantsOfType("identifier")
    .filter(
      (identifier): identifier is PyNode =>
        identifier !== null &&
        identifier.id !== local.name.id &&
        !isMemberName(identifier) &&
        refersTo(identifier, local),
    );
}

/** `obj.x` and `f(x=1)` contain the name `x` without reading a local called `x`. */
function isMemberName(identifier: PyNode): boolean {
  return memberNameIn(identifier.parent)?.id === identifier.id;
}

function memberNameIn(parent: PyNode | null): PyNode | null {
  if (parent?.type === "attribute") {
    return field(parent, "attribute");
  }
  return parent?.type === "keyword_argument" ? field(parent, "name") : null;
}
