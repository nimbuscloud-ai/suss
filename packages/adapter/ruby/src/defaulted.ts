/**
 * Decides whether a read is defaulted, meaning the program still works
 * when the value is missing. Either an `||` supplies a fallback, or the
 * program tests the value for presence and uses it only where the test
 * passed, and the path a missing value takes does not end in a raise.
 *
 * The test can be on the read itself or on a local the read initializes
 * inside a method, in any of the forms the presence reader knows. A read
 * that raises when the value is missing, `ENV.fetch("X")`, is defaulted
 * only by a test that runs before it. The TypeScript and Python adapters
 * apply the same rule to their own syntax.
 */

import { absentPathRaises, continuationRaises } from "./absentPath.js";
import {
  children,
  enclosingDefinition,
  field,
  readAsType,
  stringLiteralValue,
} from "./ast.js";
import { ownerOfName } from "./facts/locals.js";
import { sharedNameKey } from "./facts/values.js";
import {
  CASE_TYPES,
  climbParens,
  conditionOf,
  isAnd,
  isLogical,
  isNegation,
  isShownBy,
  NO_PRESENCE_METHODS,
  type PresenceMethods,
  peelParens,
  STATEMENT_LIST_TYPES,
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
import type { RubyFactSource } from "./factSource.js";
import type { RbNode } from "./parser.js";
import type { AskedAt } from "./presence.js";

/**
 * An environment read as the environment chain reads it, and the facts
 * to ask the chain about another expression, so a test that writes the
 * read another way still counts.
 */
export interface VariableRead {
  readonly site: SiteRead;
  readonly source: RubyFactSource;
}

/**
 * Whether `test` comes out as `outcome` whenever the expression has a
 * value. A presence test of it does, and so does `x && !x.nil?`, but
 * `x && ready?` also asks something else.
 */
export function decidesPresence(
  test: RbNode,
  outcome: boolean,
  matches: (expression: RbNode) => boolean,
  methods: PresenceMethods = NO_PRESENCE_METHODS,
): boolean {
  const expression = peelParens(test);
  if (isNegation(expression)) {
    const operand = field(expression, "operand");
    return (
      operand !== null && decidesPresence(operand, !outcome, matches, methods)
    );
  }
  if (!isLogical(expression)) {
    return isShownBy(expression, outcome, {
      is: matches,
      isKeyOf: () => false,
      methods,
      leavesOut: "typeTests",
    });
  }
  const operands = [field(expression, "left"), field(expression, "right")];
  const decides = (operand: RbNode | null) =>
    operand !== null && decidesPresence(operand, outcome, matches, methods);
  // `a && b` comes out true only when both do, and `a || b` false only when both do.
  return isAnd(expression) === outcome
    ? operands.every(decides)
    : operands.some(decides);
}

/**
 * Whether the program still works when this read comes back empty. Pass
 * `variable` for an environment read, so a test that spells the read
 * another way still counts.
 */
export function isDefaultedAt(
  read: RbNode,
  variable?: VariableRead,
  /** Methods a pack says give back nil for a blank value, as ActiveSupport's `presence`. */
  blankToNil: ReadonlySet<string> = new Set(),
  methods: PresenceMethods = NO_PRESENCE_METHODS,
): boolean {
  const tested =
    variable === undefined
      ? sameText(read, methods)
      : sameVariable(variable, methods);
  if (
    hasFallbackOperand(pastNilPreservingCalls(read, blankToNil)) ||
    isPresentAt(read, tested)
  ) {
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
    methods,
  };
  return usesOf(local).every((use) => isSafeUse(use, throughLocal));
}

/** A test is about a read when it writes the same source text. */
function sameText(read: RbNode, methods: PresenceMethods): Tested {
  return {
    is: (expression) => expression.text === read.text,
    isKeyOf: () => false,
    methods,
  };
}

/** A test is about an environment variable however it writes its own read of it, and in `ENV.key?("X")`. */
function sameVariable(
  { site, source }: VariableRead,
  methods: PresenceMethods,
): Tested {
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
    methods,
  };
}

/** Two reads of one written-out entry, or of one computed key written the same way. */
function isSameKey(one: SiteRead, other: SiteRead): boolean {
  return one.entry === null
    ? other.entry === null && one.keySource === other.keySource
    : one.entry === other.entry;
}

/** Whether a missing value never reaches this use. */
function isSafeUse(use: RbNode, tested: Tested): boolean {
  return (
    hasFallbackOperand(use) ||
    isPresenceTest(use, tested) ||
    isPresentAt(use, tested)
  );
}

/**
 * The last of the calls on a read that give back nil whenever the read
 * is nil: `&.strip`, or a method a pack declares such as `.presence`. An
 * `||` after them falls back from the read. Any other call on a nil
 * read raises before the `||` runs, so the climb stops there.
 */
function pastNilPreservingCalls(
  read: RbNode,
  blankToNil: ReadonlySet<string>,
): RbNode {
  let child = read;
  let parent = read.parent;
  while (
    parent !== null &&
    parent.type === "call" &&
    field(parent, "receiver")?.id === child.id &&
    keepsNil(parent, blankToNil)
  ) {
    child = parent;
    parent = parent.parent;
  }
  return child;
}

function keepsNil(call: RbNode, blankToNil: ReadonlySet<string>): boolean {
  if (field(call, "operator")?.text === "&.") {
    return true;
  }
  const method = field(call, "method")?.text;
  return method !== undefined && blankToNil.has(method);
}

/**
 * Whether an `||` supplies a value when this read comes back nil. The
 * climb continues up a chain, so B in `A || B || "d"` counts. A read that
 * is the last operand is itself the fallback, so it does not count.
 */
function hasFallbackOperand(node: RbNode): boolean {
  return orFallbackOf(node) !== null;
}

/**
 * The right side of the `||` this read falls back through, past the
 * calls that keep a nil read nil, or null when nothing falls back.
 */
export function fallbackOperandOf(
  read: RbNode,
  blankToNil: ReadonlySet<string> = new Set(),
): RbNode | null {
  return orFallbackOf(pastNilPreservingCalls(read, blankToNil));
}

function orFallbackOf(node: RbNode): RbNode | null {
  let child = node;
  let parent = node.parent;
  while (parent !== null) {
    if (parent.type === "parenthesized_statements") {
      child = parent;
      parent = parent.parent;
      continue;
    }
    const operator = field(parent, "operator")?.text;
    const isFallback =
      (parent.type === "binary" && operator === "||") ||
      (parent.type === "operator_assignment" && operator === "||=");
    if (!isFallback) {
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
 * Whether the value is only tested here and never passed on: `if x`,
 * `!x`, `x.nil?`, a pack's `x.present?`, `x == nil`, or a ternary's
 * condition. An `&&` or `||` operand counts when the whole expression is
 * tested the same way or its result is discarded. A test that branches
 * counts only when the path a missing value takes does not raise, so
 * `raise "..." unless x` leaves the read required.
 */
function isPresenceTest(node: RbNode, tested: Tested): boolean {
  const asked = testAround(node, { methods: tested.methods });
  return asked !== null && isTestedAt(asked, tested);
}

/** Whether the test counts, given where its value ends up: the condition of a branch, a statement of its own, or a boolean kept for later. */
function isTestedAt(
  { parent, child, compared, negated, throughLogical, guardsAnd }: AskedAt,
  tested: Tested,
): boolean {
  if (CASE_TYPES.has(child.type)) {
    return !absentPathRaises(child, tested);
  }
  if (conditionOf(parent)?.id === child.id) {
    return !absentPathRaises(parent, tested);
  }
  if (throughLogical && STATEMENT_LIST_TYPES.has(parent.type)) {
    return !continuationRaises(child);
  }
  return compared || negated || guardsAnd;
}

const RUBY_FUNCTION_TYPES = new Set([
  "method",
  "singleton_method",
  "block",
  "do_block",
  "lambda",
]);

/**
 * Whether an enclosing test has already passed by the time `node` runs.
 * Either `node` is in the branch a present value takes, or it comes after
 * a statement that returns when the value is absent. Raising there does
 * not count, because a program that raises has not handled the missing
 * value.
 */
function isPresentAt(node: RbNode, tested: Tested): boolean {
  let child = node;
  let parent = node.parent;
  let crossedFunction = false;
  while (parent !== null) {
    if (RUBY_FUNCTION_TYPES.has(child.type)) {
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
 * Whether an earlier statement in the same block or file populated this
 * target via `ENV["X"] ||= ...` or `ENV["X"] = ...`.
 */
function assignedBefore(
  parent: RbNode,
  child: RbNode,
  tested: Tested,
): boolean {
  if (!STATEMENT_LIST_TYPES.has(parent.type)) {
    return false;
  }
  const statements = children(parent);
  const at = statements.findIndex(({ id }) => id === child.id);
  return statements.slice(0, Math.max(at, 0)).some((stmt) => {
    const isOrAssign =
      stmt.type === "operator_assignment" &&
      field(stmt, "operator")?.text === "||=";
    if (stmt.type !== "assignment" && !isOrAssign) {
      return false;
    }
    const left = field(stmt, "left");
    const right = field(stmt, "right");
    if (left === null || right === null || peelParens(right).type === "nil") {
      return false;
    }
    const target = peelParens(left);
    return assignsKeyIn(target, tested) || (isOrAssign && tested.is(target));
  });
}

/** Whether `target` is `container[key]` for the environment entry `tested` tracks. */
function assignsKeyIn(target: RbNode, tested: Tested): boolean {
  if (target.type !== "element_reference") {
    return false;
  }
  const container = field(target, "object");
  const key = target.namedChild(1);
  return (
    container !== null &&
    key !== null &&
    tested.isKeyOf(peelParens(key), peelParens(container))
  );
}

/** A local the read initializes, the method or block it belongs to, and the key all its uses share. */
interface Local {
  name: RbNode;
  owner: RbNode;
  key: string;
}

/**
 * The local that `x = <read>` assigns, when `x` belongs to a method or a
 * block. A name in the file body is visible to everything the file runs,
 * so its uses cannot all be found this way.
 */
function localNamedBy(read: RbNode): Local | null {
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
  if (name === null || name.type !== "identifier") {
    return null;
  }
  const owner = ownerOfName(name, name.text, enclosingDefinition(name));
  return owner === null ? null : { name, owner, key: bindingKeyOf(name) };
}

/**
 * The key the value facts give a name where it is written. The file path
 * is only a prefix, and every key compared here comes from one file, so
 * an empty path is enough.
 */
function bindingKeyOf(name: RbNode): string {
  return sharedNameKey("", name, enclosingDefinition(name));
}

function refersTo(identifier: RbNode, local: Local): boolean {
  return (
    readAsType(identifier) === "identifier" &&
    identifier.text === local.name.text &&
    bindingKeyOf(identifier) === local.key
  );
}

/** The node types a use of a local is written with, `f(a:)` passing `a` too. */
const USE_TYPES = ["identifier", "hash_key_symbol"];

/** Every read or write of the local, apart from the assignment the read is in. */
function usesOf(local: Local): RbNode[] {
  return local.owner
    .descendantsOfType(USE_TYPES)
    .filter(
      (identifier): identifier is RbNode =>
        identifier !== null &&
        identifier.id !== local.name.id &&
        refersTo(identifier, local),
    );
}
