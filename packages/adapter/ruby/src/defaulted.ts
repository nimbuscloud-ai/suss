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

import { isPresentAt, isSafeUse } from "@suss/extractor";

import { absentPathRaises, continuationRaises } from "./absentPath.js";
import {
  children,
  enclosingDefinition,
  field,
  readAsType,
  readCallArgs,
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
  LEAVING_TYPES,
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

import type { AskedAt, KeptOutcome, UseReading } from "@suss/extractor";
import type { SiteRead } from "@suss/recognize";
import type { RubyFactSource } from "./factSource.js";
import type { RbNode } from "./parser.js";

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
  const raises = variable?.site.raises === true;
  if (fallbackOperandOf(read, blankToNil, raises) !== null) {
    return true;
  }
  if (raises) {
    return isPresentAt(read, tested, USES);
  }
  if (isSafeUse(read, tested, USES)) {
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
  return usesOf(local).every((use) => isSafeUse(use, throughLocal, USES));
}

/** How Ruby writes the uses of a value, for the rule every adapter shares. */
const USES: UseReading<RbNode, Tested> = {
  parentOf: (node) => node.parent,
  isFunction: ({ type }) => RUBY_FUNCTION_TYPES.has(type),
  fallbackOf: orFallbackOf,
  askedAround: (use, tested) =>
    testAround(use, { methods: tested.methods, compares: tested }),
  throwsAfter: raisesAfter,
  failingExits,
  keptOutcome,
  testsInto,
  testsLeftBefore,
  isShownBy,
  missingThrowsAt: absentPathRaises,
  assignedBefore,
};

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

/**
 * The last of the calls on a read that give back nil whenever the read
 * is nil: `&.strip`, or a method a pack declares such as `.presence`. An
 * `||` after them falls back from the read. Any other call on a nil
 * read raises before the `||` runs, so the climb stops there.
 */
function pastNilPreservingCalls(
  read: RbNode,
  blankToNil: ReadonlySet<string>,
  raises: boolean,
): RbNode {
  let child = read;
  let parent = read.parent;
  while (
    parent !== null &&
    parent.type === "call" &&
    field(parent, "receiver")?.id === child.id &&
    (keepsNil(parent, blankToNil) || (!raises && isPartOfNonzero(parent)))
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
  return blankToNil.has(methodOf(call));
}

/**
 * Whether the call is part of `to_i.nonzero?`. `nil.to_i` is 0, and
 * `nonzero?` makes nil of it again.
 */
function isPartOfNonzero(call: RbNode): boolean {
  return (
    (givesZeroForNil(call) && methodOf(call.parent) === "nonzero?") ||
    (methodOf(call) === "nonzero?" && givesZeroForNil(field(call, "receiver")))
  );
}

/** nil raises for `to_i(16)`, and `&.to_i` leaves it nil, which has no `nonzero?`. */
function givesZeroForNil(call: RbNode | null): boolean {
  return (
    call !== null &&
    TO_NUMBER.has(methodOf(call)) &&
    field(call, "arguments") === null &&
    field(call, "operator")?.text !== "&."
  );
}

const TO_NUMBER = new Set(["to_i", "to_f"]);

const methodOf = (call: RbNode | null): string =>
  call === null ? "" : (field(call, "method")?.text ?? "");

/**
 * The right side of the `||` this read falls back through, past the
 * calls that keep a nil read nil, or null when nothing falls back. A read
 * that raises without its variable never gets to a conversion.
 */
export function fallbackOperandOf(
  read: RbNode,
  blankToNil: ReadonlySet<string>,
  raises: boolean,
): RbNode | null {
  return orFallbackOf(pastNilPreservingCalls(read, blankToNil, raises));
}

/**
 * The value an `||` supplies when this read comes back nil. The climb
 * continues up a chain, so B in `A || B || "d"` counts. A read that is
 * the last operand is itself the fallback, so it does not count.
 */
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

/** Where a test's value ends up: the condition of a branch, a statement of its own, or a boolean kept for later. */
function raisesAfter(
  { parent, child, throughLogical }: AskedAt<RbNode>,
  tested: Tested,
): boolean | null {
  if (CASE_TYPES.has(child.type)) {
    return absentPathRaises(child, tested);
  }
  if (conditionOf(parent)?.id === child.id) {
    return absentPathRaises(parent, tested);
  }
  return throughLogical && STATEMENT_LIST_TYPES.has(parent.type)
    ? continuationRaises(child)
    : null;
}

/** The code each exit gives when it's called with none. */
const EXIT_CODES: Readonly<Record<string, string>> = {
  exit: "0",
  "exit!": "1",
  abort: "1",
};

/** The codes that say the program went well. */
const WENT_WELL = new Set(["0", "true"]);

/** `exit` and `abort` are names of their own when they're called with nothing. */
const CALL_TYPES = ["call", "identifier"];

function failingExits({ parent, child }: AskedAt<RbNode>): RbNode[] {
  const branch =
    CASE_TYPES.has(child.type) || STATEMENT_LIST_TYPES.has(parent.type)
      ? child
      : parent;
  const after = children(branch.parent ?? branch).filter(
    ({ type, startIndex }) =>
      CALL_TYPES.includes(type) && startIndex >= branch.endIndex,
  );
  const inside = branch.descendantsOfType(CALL_TYPES).filter(isExit);
  // When neither side leaves, the exits after the test end the program either way.
  const leaves =
    inside.length > 0 ||
    branch.descendantsOfType([...LEAVING_TYPES]).length > 0;
  return [...inside, ...(leaves ? after.filter(isExit) : [])].filter((exit) => {
    const method = exitMethod(exit);
    const [code] = readCallArgs(field(exit, "arguments")).positional;
    return (
      method === "abort" || !WENT_WELL.has(code?.text ?? EXIT_CODES[method])
    );
  });
}

const exitMethod = (call: RbNode): string =>
  field(call, "method")?.text ?? call.text;

function isExit(node: RbNode): boolean {
  const receiver = field(node, "receiver")?.text ?? "Kernel";
  const isCalled = node.type === "call" || node.parent?.type !== "call";
  return isCalled && receiver === "Kernel" && exitMethod(node) in EXIT_CODES;
}

const RUBY_FUNCTION_TYPES = new Set([
  "method",
  "singleton_method",
  "block",
  "do_block",
  "lambda",
]);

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

const KEPT_BY = new Set(["assignment", "operator_assignment"]);

/** The name a test's outcome is assigned to: a local, a constant or `@on`, at the top of the file too. */
function keptOutcome(
  outcome: RbNode,
  tested: Tested,
): KeptOutcome<RbNode, Tested> | null {
  const value = climbParens(outcome);
  const { parent } = value;
  const name =
    parent !== null &&
    KEPT_BY.has(parent.type) &&
    field(parent, "right")?.id === value.id
      ? field(parent, "left")
      : null;
  const isKept = name === null ? undefined : SAME_NAME[name.type]?.(name);
  if (name === null || isKept === undefined) {
    return null;
  }
  const scope =
    name.type === "instance_variable" ? classAround(name) : name.tree.rootNode;
  return {
    uses: scope
      .descendantsOfType([...USE_TYPES, name.type])
      .filter(
        (use): use is RbNode =>
          use !== null && use.id !== name.id && isKept(use),
      ),
    tested: {
      ...tested,
      followsNames: true,
      outcomeIn: (use) =>
        isKept(use) ? outcome : (tested.outcomeIn?.(use) ?? null),
    },
  };
}

/** Whether another node is the same name, by the kind of name. */
const SAME_NAME: Readonly<
  Record<string, (name: RbNode) => (use: RbNode) => boolean>
> = {
  identifier: sameBinding,
  constant: sameBinding,
  instance_variable: (name) => (use) =>
    use.type === name.type && use.text === name.text,
};

function sameBinding(name: RbNode): (use: RbNode) => boolean {
  const key = bindingKeyOf(name);
  const type = readAsType(name);
  return (use) =>
    readAsType(use) === type &&
    use.text === name.text &&
    bindingKeyOf(use) === key;
}

/** The class or module whose methods share an instance variable, or the file. */
function classAround(node: RbNode): RbNode {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.type === "class" || at.type === "module") {
      return at;
    }
  }
  return node.tree.rootNode;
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
