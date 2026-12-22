/**
 * Whether a function can panic once it has sent something. A deferred
 * function that recovers then responds too late. Go keeps running after
 * a response, so this looks at everything the function can still get to
 * after the call that sends, up to the `return` that leaves.
 */

import { FUNCTION_TYPES, importedPackageOf } from "../facts/names.js";
import { isRecovering } from "./bodySteps.js";
import { canSend, runsWhen } from "./placing.js";

import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";
import type { PlacedStep } from "./builderSteps.js";
import type { Step } from "./state.js";

/** Whether a function with these steps can panic after one of them sent a status. */
export function canPanicAfterSending(
  written: readonly PlacedStep<Step>[],
  names: GoFileNames,
): boolean {
  return written.some(
    ({ node, step }) =>
      panicsLate(step) ||
      (mayHaveSent(step) &&
        (runsWhen(node) !== "always" || canPanicAfter(node, names))),
  );
}

function mayHaveSent(step: Step): boolean {
  if (step.kind === "called") {
    return !isRecovering(step.followed) && canSend(step.followed);
  }
  return step.kind === "responded" || (step.kind === "status" && step.sends);
}

/** Whether one call can both send and panic after. Code suss didn't read can do anything. */
function panicsLate(step: Step): boolean {
  return (
    step.kind === "unread" ||
    (step.kind === "called" && step.followed.read.canPanicLate)
  );
}

/** A `break` or a `continue` goes on after the statement around it, which the walk gets to next. */
const ENDS_ITS_LIST: ReadonlySet<string> = new Set([
  "break_statement",
  "continue_statement",
]);

/** The parts of a statement of which a path runs one at most. */
const ONE_OF: ReadonlySet<string> = new Set([
  "consequence",
  "alternative",
  "expression_case",
  "type_case",
  "default_case",
  "communication_case",
]);

/** Whether anything that can still run once the call has come back can panic. */
function canPanicAfter(call: GoNode, names: GoFileNames): boolean {
  for (
    let at = call;
    at.parent !== null &&
    at.type !== "return_statement" &&
    !FUNCTION_TYPES.has(at.type);
    at = at.parent
  ) {
    if (RUNS_MORE.has(at.parent.type)) {
      return true;
    }
    const isOneOf = ONE_OF.has(at.fieldName ?? "") || ONE_OF.has(at.type);
    const rest = isOneOf ? [] : after(at);
    const ends = rest.findIndex(({ type }) => ENDS_ITS_LIST.has(type));
    const reached = ends === -1 ? rest : rest.slice(0, ends);
    const returns = reached.findIndex(
      ({ type }) => type === "return_statement",
    );
    const run = returns === -1 ? reached : reached.slice(0, returns + 1);
    if (run.some((next) => canPanic(next, names))) {
      return true;
    }

    if (returns !== -1) {
      return false;
    }
  }
  return false;
}

/** What runs the call again, or runs something with what it gave back. */
const RUNS_MORE: ReadonlySet<string> = new Set([
  "for_statement",
  "call_expression",
]);

function after(node: GoNode): GoNode[] {
  return (node.parent?.namedChildren ?? []).filter(
    ({ startIndex }) => startIndex >= node.endIndex,
  );
}

const PANICKING: readonly string[] = [
  "call_expression",
  "index_expression",
  "slice_expression",
  "type_assertion_expression",
  "selector_expression",
  "unary_expression",
  "binary_expression",
];

/** The operators that panic on some values, a nil pointer for `*` and a zero for the others. */
const PANICKING_OPERATORS: ReadonlySet<string> = new Set(["*", "/", "%"]);

/** Whether Go can panic while it runs a node. Only what always comes back without a panic is left out. */
function canPanic(node: GoNode, names: GoFileNames): boolean {
  if (node.descendantsOfType(["goto_statement"]).length > 0) {
    return true;
  }
  return node.descendantsOfType([...PANICKING]).some((one) => {
    if (one.type === "selector_expression") {
      const operand = one.childForFieldName("operand");
      return operand !== null && importedPackageOf(names, operand) === null;
    }
    const operator = one.childForFieldName("operator");
    return operator === null || PANICKING_OPERATORS.has(operator.text);
  });
}
