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

import {
  children,
  enclosingDefinition,
  field,
  readAsType,
  stringLiteralValue,
} from "./ast.js";
import { ownerOfName } from "./facts/locals.js";
import { readKey } from "./facts/values.js";
import {
  BRANCHES,
  climbParens,
  conditionOf,
  exitOf,
  firstExit,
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
    if (parent.type !== "binary" || field(parent, "operator")?.text !== "||") {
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
  { parent, child, compared, negated, throughLogical }: AskedAt,
  tested: Tested,
): boolean {
  if (conditionOf(parent)?.id === child.id) {
    return !absentPathRaises(parent, tested);
  }
  if (throughLogical && STATEMENT_LIST_TYPES.has(parent.type)) {
    return !continuationRaises(child);
  }
  return compared || negated;
}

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
  while (parent !== null) {
    const inBranch = testsInto(parent, child).some((passed) =>
      isShownBy(passed.test, passed.outcome, tested),
    );
    const pastExit = testsLeftBefore(
      parent,
      child,
      (exit) => exit === "leave",
    ).some((passed) => isShownBy(passed.test, passed.outcome, tested));
    if ((inBranch && !absentPathRaises(parent, tested)) || pastExit) {
      return true;
    }
    child = parent;
    parent = parent.parent;
  }
  return false;
}

/**
 * Whether a missing value can end in a raise from this branch point:
 * some branch a missing value can take raises, or falls through to a
 * raise after the conditional. For a loop or `&&`, only what runs after
 * the whole expression is checked.
 */
function absentPathRaises(owner: RbNode, tested: Tested): boolean {
  const branches = BRANCHES[owner.type];
  const test = field(owner, "condition");
  if (branches === undefined || test === null || LOOP_TYPES.has(owner.type)) {
    return continuationRaises(owner);
  }
  const arms: (RbNode | null)[] = [];
  if (!isShownBy(test, true, tested)) {
    arms.push(armOf(owner, branches.whenTrue));
  }
  if (!isShownBy(test, false, tested)) {
    arms.push(armOf(owner, branches.whenFalse));
  }
  return arms.some((arm) => armRaises(arm, owner, tested));
}

const LOOP_TYPES = new Set([
  "while",
  "while_modifier",
  "until",
  "until_modifier",
]);

function armOf(owner: RbNode, name: string | undefined): RbNode | null {
  return name === undefined ? null : field(owner, name);
}

/** Whether one branch of a conditional raises, either in the branch or in what runs after the conditional. */
function armRaises(arm: RbNode | null, owner: RbNode, tested: Tested): boolean {
  if (arm?.type === "elsif") {
    return absentPathRaises(arm, tested);
  }
  const exit = arm === null ? null : exitOf(arm);
  return exit === "raise" || (exit === null && continuationRaises(owner));
}

/**
 * Whether the statements after this node, up to the end of the method,
 * reach a `raise` before a `return`, `next` or `break`. A loop or block
 * body that reaches its end returns control to its caller, so the climb
 * stops there, as it does at a method.
 */
function continuationRaises(from: RbNode): boolean {
  let current = from;
  let parent = current.parent;
  while (parent !== null) {
    if (STATEMENT_LIST_TYPES.has(parent.type)) {
      const statements = children(parent);
      const at = statements.findIndex((one) => one.id === current.id);
      const exit = firstExit(statements.slice(at + 1));
      if (exit !== null) {
        return exit === "raise";
      }
    }
    if (PATH_END_TYPES.has(parent.type)) {
      return false;
    }
    current = parent;
    parent = current.parent;
  }
  return false;
}

const PATH_END_TYPES = new Set([
  "method",
  "singleton_method",
  "lambda",
  "block",
  "do_block",
  "return",
  ...LOOP_TYPES,
]);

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
  return readKey("", name, enclosingDefinition(name));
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
