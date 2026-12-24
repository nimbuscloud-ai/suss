// predicates.ts: Predicate parsing from ts-morph Expression nodes (Task 2.2)

import { type Expression, Node, SyntaxKind } from "ts-morph";

import { replacePredicateRefs } from "@suss/behavioral-ir";

import { caseArmOf } from "./paths/caseArms.js";
import { resolveCallableBody } from "./resolve/astResolve.js";
import { resolveSubject, takenOff } from "./subjects.js";
import { writesUndefined } from "./walk/undefinedValue.js";
import { peelParens } from "./walk/unwrap.js";

import type {
  ComparisonOp,
  EmptyValue,
  Predicate,
  ValueRef,
} from "@suss/behavioral-ir";
import type { BindingElement, CallExpression, Identifier } from "ts-morph";
import type { ConditionNode, FunctionRoot } from "./conditions.js";

const MAX_INLINE_DEPTH = 4;

// Operators that check for null/undefined equality
const NULL_CHECK_OPS = new Set(["===", "!==", "==", "!="]);
const STRICT_OPS = new Set(["===", "!=="]);

function toComparisonOp(opText: string): ComparisonOp | null {
  switch (opText) {
    case "===":
    case "==":
      return "eq";
    case "!==":
    case "!=":
      return "neq";
    case ">":
      return "gt";
    case ">=":
      return "gte";
    case "<":
      return "lt";
    case "<=":
      return "lte";
    default:
      return null;
  }
}

/** The empty value `expr` writes, or null when it writes something else. */
function emptyValueWritten(expr: Expression): EmptyValue | null {
  if (Node.isNullLiteral(expr)) {
    return "null";
  }
  if (writesUndefined(expr)) {
    return "undefined";
  }
  return null;
}

function wrapOpaque(
  predicate: Predicate | null,
  sourceText: string,
): Predicate {
  if (predicate !== null) {
    return predicate;
  }
  return { type: "opaque", sourceText, reason: "complexExpression" };
}

/**
 * What a branch condition in `unit`'s body tests. A switch arm compares
 * the switch's subject with each of its labels, as `subject === label`
 * would.
 */
export function predicateOfCondition(
  node: ConditionNode,
  unit: Node,
): Predicate | null {
  if (!Node.isCaseClause(node)) {
    return parseConditionExpression(node, unit);
  }
  const arm = caseArmOf(node);
  if (arm === null) {
    return null;
  }
  const tests = arm.labels.map((label) =>
    comparisonOf(arm.subject, "===", "eq", label, unit),
  );
  const [only] = tests;
  return tests.length === 1 && only !== undefined
    ? only
    : { type: "compound", op: "or", operands: tests };
}

/** `left <op> right`, read as a null check or a typeof check when it is one. */
function comparisonOf(
  left: Expression,
  opText: string,
  op: ComparisonOp,
  right: Expression,
  unit: Node,
): Predicate {
  if (NULL_CHECK_OPS.has(opText)) {
    const leftEmpty = emptyValueWritten(left);
    const empty = leftEmpty ?? emptyValueWritten(right);

    if (empty !== null) {
      const subject = resolveSubject(leftEmpty === null ? left : right, unit);
      // negated: true means "is NOT null" (neq)
      const negated = op === "neq";
      return {
        type: "nullCheck",
        subject,
        negated,
        ...(STRICT_OPS.has(opText) ? { strictly: empty } : {}),
      };
    }
  }

  // typeof check: typeof x === "string"
  if (
    Node.isTypeOfExpression(left) &&
    Node.isStringLiteral(right) &&
    (opText === "===" || opText === "==")
  ) {
    const subject = resolveSubject(left.getExpression(), unit);
    return {
      type: "typeCheck",
      subject,
      expectedType: right.getLiteralValue(),
    };
  }
  if (
    Node.isTypeOfExpression(right) &&
    Node.isStringLiteral(left) &&
    (opText === "===" || opText === "==")
  ) {
    const subject = resolveSubject(right.getExpression(), unit);
    return {
      type: "typeCheck",
      subject,
      expectedType: left.getLiteralValue(),
    };
  }

  const leftRef: ValueRef = resolveSubject(left, unit);
  const rightRef: ValueRef = resolveSubject(right, unit);
  return { type: "comparison", left: leftRef, op, right: rightRef };
}

/**
 * Parse a ts-morph Expression into a structured Predicate.
 * Returns null when the expression can't be decomposed cleanly.
 * The caller wraps null into { type: "opaque", sourceText, reason: "complexExpression" }.
 *
 * Call expressions are resolved recursively: if the callee is a local
 * function with a single-expression body, the body is parsed as a
 * predicate and parameter references are substituted with the call-site
 * arguments. This reduces opaqueness for patterns like `if (isActive(user))`.
 *
 * `unit` is the function whose body the expression is read in.
 */
export function parseConditionExpression(
  expr: Expression,
  unit: Node,
  depth = 0,
): Predicate | null {
  {
    const bare = peelParens(expr);
    if (bare !== expr) {
      return parseConditionExpression(bare as Expression, unit, depth);
    }
  }

  // `!x` and `!!x`
  if (Node.isPrefixUnaryExpression(expr)) {
    if (expr.getOperatorToken() !== SyntaxKind.ExclamationToken) {
      return null;
    }
    const operand = expr.getOperand();
    const inner = parseConditionExpression(operand, unit, depth);

    if (inner === null) {
      return {
        type: "negation",
        operand: {
          type: "opaque",
          sourceText: operand.getText(),
          reason: "complexExpression",
        },
      };
    }

    if (inner.type === "truthinessCheck") {
      return { ...inner, negated: !inner.negated };
    }

    if (inner.type === "nullCheck") {
      return { ...inner, negated: !inner.negated };
    }

    return { type: "negation", operand: inner };
  }

  if (Node.isBinaryExpression(expr)) {
    const left = expr.getLeft();
    const right = expr.getRight();
    const opToken = expr.getOperatorToken();
    const opText = opToken.getText();

    // Logical AND
    if (opToken.getKind() === SyntaxKind.AmpersandAmpersandToken) {
      const leftPred = parseConditionExpression(left, unit, depth);
      const rightPred = parseConditionExpression(right, unit, depth);
      return {
        type: "compound",
        op: "and",
        operands: [
          wrapOpaque(leftPred, left.getText()),
          wrapOpaque(rightPred, right.getText()),
        ],
      };
    }

    // Logical OR
    if (opToken.getKind() === SyntaxKind.BarBarToken) {
      const leftPred = parseConditionExpression(left, unit, depth);
      const rightPred = parseConditionExpression(right, unit, depth);
      return {
        type: "compound",
        op: "or",
        operands: [
          wrapOpaque(leftPred, left.getText()),
          wrapOpaque(rightPred, right.getText()),
        ],
      };
    }

    // instanceof: error instanceof HttpError → typeCheck
    if (opToken.getKind() === SyntaxKind.InstanceOfKeyword) {
      const subject = resolveSubject(left, unit);
      return { type: "typeCheck", subject, expectedType: right.getText() };
    }

    // in: "email" in body → propertyExists
    if (opToken.getKind() === SyntaxKind.InKeyword) {
      if (Node.isStringLiteral(left)) {
        const subject = resolveSubject(right, unit);
        return {
          type: "propertyExists",
          subject,
          property: left.getLiteralValue(),
          negated: false,
        };
      }
    }

    const op = toComparisonOp(opText);
    if (op !== null) {
      return comparisonOf(left, opText, op, right, unit);
    }

    return null;
  }

  // CallExpression: isActive(user): try to inline, fall back to opaque
  if (Node.isCallExpression(expr)) {
    // Array.includes() expansion: [200, 201].includes(x) → x === 200 || x === 201
    const includesResult = tryExpandArrayIncludes(expr, unit);
    if (includesResult !== null) {
      return includesResult;
    }

    if (depth < MAX_INLINE_DEPTH) {
      const inlined = tryInlineCallPredicate(expr, unit, depth);
      if (inlined !== null) {
        return inlined;
      }
    }
    const args: ValueRef[] = expr
      .getArguments()
      .map((arg) => resolveSubject(arg as Expression, unit));
    return {
      type: "call",
      callee: expr.getExpression().getText(),
      args,
    };
  }

  if (Node.isIdentifier(expr)) {
    return {
      type: "truthinessCheck",
      subject: resolveSubject(expr, unit),
      negated: false,
    };
  }

  if (Node.isPropertyAccessExpression(expr)) {
    return {
      type: "truthinessCheck",
      subject: resolveSubject(expr, unit),
      negated: false,
    };
  }

  if (Node.isElementAccessExpression(expr)) {
    return {
      type: "truthinessCheck",
      subject: resolveSubject(expr, unit),
      negated: false,
    };
  }

  // TypeOfExpression on its own (not in a binary comparison): return null
  if (Node.isTypeOfExpression(expr)) {
    return null;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Array.includes() expansion
// ---------------------------------------------------------------------------

/**
 * Expand `[lit1, lit2, ...].includes(x)` into a compound OR of equalities.
 * Only works when the receiver is an array literal with all-literal elements.
 *
 * Example: `[200, 201, 204].includes(status)` →
 *   `status === 200 || status === 201 || status === 204`
 */
function tryExpandArrayIncludes(
  call: CallExpression,
  unit: Node,
): Predicate | null {
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) {
    return null;
  }
  if (callee.getName() !== "includes") {
    return null;
  }

  const receiver = callee.getExpression();
  if (!Node.isArrayLiteralExpression(receiver)) {
    return null;
  }

  const callArgs = call.getArguments();
  if (callArgs.length !== 1) {
    return null;
  }

  const elements = receiver.getElements();
  if (elements.length === 0) {
    return null;
  }

  const literalValues: ValueRef[] = [];
  for (const el of elements) {
    const ref = resolveSubject(el as Expression, unit);
    if (ref.type !== "literal") {
      return null;
    }
    literalValues.push(ref);
  }

  const subject = resolveSubject(callArgs[0] as Expression, unit);

  if (literalValues.length === 1) {
    return {
      type: "comparison",
      left: subject,
      op: "eq",
      right: literalValues[0],
    };
  }

  return {
    type: "compound",
    op: "or",
    operands: literalValues.map((lit) => ({
      type: "comparison" as const,
      left: subject,
      op: "eq" as const,
      right: lit,
    })),
  };
}

// ---------------------------------------------------------------------------
// Call predicate inlining
// ---------------------------------------------------------------------------

/**
 * Try to inline a call expression used as a condition.
 * If the callee is a local function with a single-expression body,
 * parse the body as a predicate and substitute parameter references
 * with the call-site argument values.
 *
 * Example: `isActive(user)` where `isActive = (u) => !u.deletedAt`
 * → `truthinessCheck(derived(resolveSubject(user), propertyAccess("deletedAt")), negated: true)`
 */
function tryInlineCallPredicate(
  call: CallExpression,
  unit: Node,
  depth: number,
): Predicate | null {
  const callee = call.getExpression();
  const resolved = resolveCallableBody(callee);
  if (resolved === null) {
    return null;
  }

  const { bodyExpr, func } = resolved;
  if (!Node.isExpression(bodyExpr)) {
    return null;
  }

  const bodyPred = parseConditionExpression(
    bodyExpr as Expression,
    func,
    depth + 1,
  );
  if (bodyPred === null) {
    return null;
  }

  return substitutePredicate(bodyPred, subjectsPassed(func, call, unit));
}

/**
 * What the call passes for each name the function's parameters set. A
 * name the call doesn't write a value for is unresolved, since it would
 * otherwise come out as an input of the unit.
 */
function subjectsPassed(
  func: FunctionRoot,
  call: CallExpression,
  unit: Node,
): Map<string, ValueRef> {
  const passed = argumentsInPlace(call).map((argument) =>
    resolveSubject(argument, unit),
  );
  const subjects = new Map<string, ValueRef>();
  func
    .getParameters()
    .filter((parameter) => parameter.getName() !== "this")
    .forEach((parameter, at) => {
      const value = parameter.isRestParameter() ? undefined : passed[at];
      const name = parameter.getNameNode();
      const elements = name.getDescendantsOfKind(SyntaxKind.BindingElement);
      if (Node.isIdentifier(name)) {
        subjects.set(name.getText(), value ?? unresolvedName(name));
      }
      for (const element of elements) {
        const taken = value === undefined ? null : takenOff(element, value);
        subjects.set(element.getName(), taken ?? unresolvedName(element));
      }
    });
  return subjects;
}

/** The arguments whose position is known, which a spread ends. */
export function argumentsInPlace(call: CallExpression): Expression[] {
  const written = call.getArguments();
  const spread = written.findIndex(Node.isSpreadElement);
  return (spread === -1 ? written : written.slice(0, spread)) as Expression[];
}

function unresolvedName(name: Identifier | BindingElement): ValueRef {
  const sourceText = Node.isIdentifier(name) ? name.getText() : name.getName();
  return { type: "unresolved", sourceText };
}

// ---------------------------------------------------------------------------
// Parameter substitution
// ---------------------------------------------------------------------------

/** The predicate with each parameter named in `subs` replaced by the value given for it. */
export function substitutePredicate(
  pred: Predicate,
  subs: Map<string, ValueRef>,
): Predicate {
  return replacePredicateRefs(pred, (ref) => substituteValueRef(ref, subs));
}

function substituteValueRef(
  ref: ValueRef,
  subs: Map<string, ValueRef>,
): ValueRef {
  const substitute = SUBSTITUTE_VALUE_REF[ref.type] as (
    r: ValueRef,
    s: Map<string, ValueRef>,
  ) => ValueRef;
  return substitute(ref, subs);
}

/**
 * One substituter per value-reference kind. Same reason as the
 * predicate table above: a new kind without an entry stops the build
 * rather than falling through a `default` that quietly returns the
 * reference unchanged.
 */
type ValueRefSubstituters = {
  [K in ValueRef["type"]]: (
    ref: Extract<ValueRef, { type: K }>,
    subs: Map<string, ValueRef>,
  ) => ValueRef;
};

const SUBSTITUTE_VALUE_REF: ValueRefSubstituters = {
  input: (ref, subs) => {
    const sub = subs.get(ref.inputRef);
    if (sub === undefined) {
      return ref;
    }
    // The input carried a path, so chain those property accesses onto
    // whatever it was substituted with.
    let result = sub;
    for (const segment of ref.path) {
      result = {
        type: "derived",
        from: result,
        derivation: { type: "propertyAccess", property: segment },
      };
    }
    return result;
  },
  derived: (ref, subs) => ({
    ...ref,
    from: substituteValueRef(ref.from, subs),
  }),
  // None of these name an input, so there is nothing to replace. `state`
  // was reached through a `default` before this table existed, which is
  // the kind of silent pass-through the table is here to stop.
  literal: (ref) => ref,
  dependency: (ref) => ref,
  state: (ref) => ref,
  unresolved: (ref) => ref,
};
