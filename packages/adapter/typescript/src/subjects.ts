// subjects.ts: ValueRef resolution from ts-morph Expression nodes (Task 2.2)

import { Node } from "ts-morph";

import { symbolOf } from "./checkerMemo.js";
import {
  bodyOwning,
  declaresALocal,
  isWrittenAgain,
  valuesAssignedTo,
} from "./facts/assignments.js";
import { isReadBeforeWrites } from "./facts/readOrder.js";
import {
  callbackReturnExpression,
  thenLikeCall,
  thenParameterLink,
} from "./promiseThen.js";
import { readUnderName } from "./readUnderName.js";
import { mayBeWrittenIn } from "./resolve/runWrites.js";
import {
  bindingPathOf,
  bindingStepsOf,
  takenApartBy,
} from "./walk/bindingPattern.js";
import { peelValue } from "./walk/unwrap.js";

import type { Derivation, ValueRef } from "@suss/behavioral-ir";
import type {
  BindingElement,
  Expression,
  Identifier,
  ParameterDeclaration,
  VariableDeclaration,
} from "ts-morph";
import type { LocalDeclaration } from "./facts/assignments.js";
import type { BindingStep } from "./walk/bindingPattern.js";

/**
 * Unwrap an initializer expression (stripping await) to extract a dependency
 * ValueRef when the initializer is a call expression. Returns null otherwise.
 */
function resolveCallInitializer(init: Expression): ValueRef | null {
  const callExpr = Node.isAwaitExpression(init) ? init.getExpression() : init;
  if (Node.isCallExpression(callExpr)) {
    return {
      type: "dependency",
      name: callExpr.getExpression().getText(),
      accessChain: [],
    };
  }
  return null;
}

const MAX_RESOLVE_DEPTH = 8;

// ---------------------------------------------------------------------------
// Promise `.then` / `.catch` parameter binding
//
// This binding lives in the adapter. ECMAScript defines what
// `Promise.prototype.then` resolves to, and a pack adds only what a
// runtime or a framework defines. In `expr.then(cb)` the first
// parameter of `cb` is the resolved value of `expr`; resolving that
// parameter as a subject follows the chain back to the upstream
// expression's value rather than treating it as a unit input.
//
//   fetch(url).then(res => { if (!res.ok) ... })
//     → res resolves to the result of `fetch` (dependency)
//   fetch(url).then(res => res.json()).then(data => use(data))
//     → data resolves to the result of `res.json()` (dependency)
//
// The structural `derivedFrom` link (which parameter binds to which
// upstream expression) lives in `promiseThen.ts` and is shared with the
// client field-access collector. This module owns the value side:
// turning the upstream expression into a resolved `ValueRef`. `.catch`
// binds the parameter to the rejected value, which is opaque, so it
// degrades to `unresolved`.
// ---------------------------------------------------------------------------

/**
 * The resolved value of a promise-producing expression. A plain call
 * resolves to its result (a dependency); a chained `.then` resolves to
 * its callback's return value, recursively.
 */
function resolvePromiseValue(expr: Expression, place: Place): ValueRef {
  if (place.depth >= MAX_RESOLVE_DEPTH) {
    return { type: "unresolved", sourceText: expr.getText() };
  }
  const inner = peelValue(expr) as Expression;

  if (Node.isCallExpression(inner)) {
    const chained = thenLikeCall(inner);
    if (chained !== null && chained.method === "then") {
      const ret = callbackReturnExpression(
        inner.getArguments()[0] as Expression | undefined,
      );
      if (ret !== null) {
        return resolvePromiseValue(ret, deeper(place));
      }
      return { type: "unresolved", sourceText: inner.getText() };
    }
    return {
      type: "dependency",
      name: inner.getExpression().getText(),
      accessChain: [],
    };
  }
  return subjectAt(inner, deeper(place));
}

/**
 * When `decl` has a `.then` / `.catch` `derivedFrom` link, resolve it
 * to the upstream resolved value. Null when the parameter isn't such a
 * binding: the caller then treats it as an ordinary unit input.
 */
function resolveThenParameter(
  decl: ParameterDeclaration,
  place: Place,
): ValueRef | null {
  const link = thenParameterLink(decl);
  if (link === null) {
    return null;
  }
  // `.catch(err => ...)` binds to the rejected value: opaque.
  if (link.method === "catch") {
    return { type: "unresolved", sourceText: decl.getName() };
  }
  return resolvePromiseValue(link.upstream, deeper(place));
}

/**
 * Where a subject is read: the function whose body is being read, and
 * how many names have been followed to get here.
 */
interface Place {
  readonly unit: Node;
  readonly depth: number;
}

function deeper(place: Place): Place {
  return { ...place, depth: place.depth + 1 };
}

/**
 * Resolve a ts-morph Expression node to a structured ValueRef.
 * Uses only expr.getSymbol()?.getDeclarations()[0] for symbol lookup ,
 * never findReferencesAsNodes() which is project-wide and quadratic.
 *
 * Follows intermediate variable assignments (const data = result.body)
 * so that property chains through temporaries resolve to their origin.
 * Depth-bounded to prevent infinite recursion on cyclic references.
 *
 * `unit` is the function whose body the expression is read in.
 */
export function resolveSubject(expr: Expression, unit: Node): ValueRef {
  return subjectAt(expr, { unit, depth: 0 });
}

function subjectAt(expr: Expression, place: Place): ValueRef {
  if (place.depth >= MAX_RESOLVE_DEPTH) {
    return { type: "unresolved", sourceText: expr.getText() };
  }
  const sourceText = expr.getText();

  {
    const bare = peelValue(expr) as Expression;
    if (bare !== expr) {
      return subjectAt(bare, deeper(place));
    }
  }

  if (Node.isNullLiteral(expr)) {
    return { type: "literal", value: null };
  }

  if (Node.isTrueLiteral(expr)) {
    return { type: "literal", value: true };
  }

  if (Node.isFalseLiteral(expr)) {
    return { type: "literal", value: false };
  }

  if (Node.isNumericLiteral(expr)) {
    return { type: "literal", value: Number(expr.getLiteralValue()) };
  }

  if (Node.isStringLiteral(expr)) {
    return { type: "literal", value: expr.getLiteralValue() };
  }

  // PropertyAccessExpression: obj.prop → derived(subject(obj), propertyAccess(prop))
  if (Node.isPropertyAccessExpression(expr)) {
    return {
      type: "derived",
      from: subjectAt(expr.getExpression(), deeper(place)),
      derivation: { type: "propertyAccess", property: expr.getName() },
    };
  }

  // ElementAccessExpression: obj[key] → derived(subject(obj), indexAccess(key))
  // The index must be a *value*, not source text: `obj["role"]` and
  // `obj[roleVar]` would otherwise both encode as the same string and a
  // dynamic access would masquerade as a static property read: a
  // fabricated condition (extraction-algorithm.md, correctness
  // principle #2). Resolve the index expression; concretize only when
  // it lands on a string/number literal (directly or through a const
  // chain), and mark the whole access unresolved otherwise.
  if (Node.isElementAccessExpression(expr)) {
    const argExpr = expr.getArgumentExpression();
    const indexRef =
      argExpr !== undefined ? subjectAt(argExpr, deeper(place)) : null;
    if (
      indexRef !== null &&
      indexRef.type === "literal" &&
      (typeof indexRef.value === "string" || typeof indexRef.value === "number")
    ) {
      return {
        type: "derived",
        from: subjectAt(expr.getExpression(), deeper(place)),
        derivation: { type: "indexAccess", index: indexRef.value },
      };
    }
    return { type: "unresolved", sourceText };
  }

  // Identifier: the core case with symbol resolution
  if (Node.isIdentifier(expr)) {
    const name = expr.getText();

    // Treat `undefined` identifier as null-ish literal
    if (name === "undefined") {
      return { type: "literal", value: null };
    }

    const symbol = symbolOf(expr);
    if (symbol === undefined) {
      return { type: "unresolved", sourceText };
    }

    const decl = symbol.getDeclarations()[0];
    if (decl === undefined) {
      return { type: "unresolved", sourceText };
    }

    if (!declaresALocal(decl)) {
      return { type: "unresolved", sourceText };
    }
    const resolved = readUnderName(expr, resolveLocal(expr, decl, place));
    if (isCaptured(decl, place.unit)) {
      return capturedValue(expr, decl, resolved, place);
    }
    return resolved ?? { type: "unresolved", sourceText };
  }

  return (
    recasedText(expr, place) ??
    methodOnInput(expr, place) ?? { type: "unresolved", sourceText }
  );
}

/**
 * A method called on one of the unit's own inputs, such as
 * `await request.json()` or `request.headers.get("x-key")`.
 */
function methodOnInput(expr: Expression, place: Place): ValueRef | null {
  const inner = peelValue(expr);
  if (!Node.isCallExpression(inner)) {
    return null;
  }
  const callee = inner.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) {
    return null;
  }
  const from = subjectAt(callee.getExpression(), deeper(place));
  if (startOf(from).type !== "input") {
    return null;
  }
  const args = inner.getArguments();
  for (const arg of args) {
    if (!Node.isExpression(arg)) {
      return null;
    }
    const argRoot = startOf(subjectAt(arg, deeper(place)));
    if (argRoot.type !== "literal" && argRoot.type !== "input") {
      return null;
    }
  }
  return {
    type: "derived",
    from,
    derivation: {
      type: "methodCall",
      method: callee.getName(),
      args: args.map((arg) => arg.getText()),
    },
  };
}

const CASE_METHODS: ReadonlySet<string> = new Set([
  "toLowerCase",
  "toUpperCase",
]);

/**
 * `req.method.toUpperCase()` as the value it changes the case of, since
 * a test on it still tests that value. Null for any other expression.
 */
function recasedText(expr: Expression, place: Place): ValueRef | null {
  if (!Node.isCallExpression(expr) || expr.getArguments().length > 0) {
    return null;
  }
  const callee = expr.getExpression();
  if (
    !Node.isPropertyAccessExpression(callee) ||
    !CASE_METHODS.has(callee.getName())
  ) {
    return null;
  }
  const from = subjectAt(callee.getExpression(), deeper(place));
  return from.type === "unresolved"
    ? null
    : {
        type: "derived",
        from,
        derivation: { type: "methodCall", method: callee.getName(), args: [] },
      };
}

/** Whether a function around the unit declares the local. A local the module declares resolves the same in every unit. */
function isCaptured(decl: LocalDeclaration, unit: Node): boolean {
  return (
    !Node.isSourceFile(bodyOwning(decl)) && !decl.getAncestors().includes(unit)
  );
}

/**
 * What a name the unit captures is. A value that starts at a call, or
 * that nothing resolves, is whatever the enclosing function left it with
 * when the unit runs, which the IR calls `state`. A literal or an input
 * keeps resolving. A name the run itself writes, directly, through a
 * member, or through what it hands the value to, has no one value the
 * read can be said to see.
 */
function capturedValue(
  name: Identifier,
  decl: LocalDeclaration,
  resolved: ValueRef | null,
  place: Place,
): ValueRef {
  const startsAs = resolved ?? placeTakenBy(decl, place);
  if (startsAs !== null && keepsResolving(startsAs)) {
    return resolved ?? { type: "unresolved", sourceText: name.getText() };
  }
  return mayBeWrittenIn(decl, place.unit)
    ? { type: "unresolved", sourceText: name.getText() }
    : { type: "state", name: name.getText() };
}

/**
 * The element of a value that a name in an array pattern takes, used only
 * to tell what a captured name starts as. Everywhere else the name stays
 * unresolved: suss tells call results apart only by the function called,
 * so `const [a] = useState()` and `const [b] = useState()` would both read
 * as `useState()[0]`.
 */
function placeTakenBy(decl: LocalDeclaration, place: Place): ValueRef | null {
  if (!Node.isBindingElement(decl)) {
    return null;
  }
  const steps = bindingStepsOf(decl);
  const takenApart =
    steps === null ? null : resolveDeclared(takenApartBy(decl), place);
  return steps === null || takenApart === null
    ? null
    : steps.reduce<ValueRef>(
        (from, step) => ({ type: "derived", from, derivation: takes(step) }),
        takenApart,
      );
}

function keepsResolving(ref: ValueRef): boolean {
  const start = startOf(ref);
  return start.type === "input" || start.type === "literal";
}

function startOf(ref: ValueRef): ValueRef {
  return ref.type === "derived" ? startOf(ref.from) : ref;
}

function resolveLocal(
  name: Identifier,
  decl: LocalDeclaration,
  place: Place,
): ValueRef | null {
  return !isWrittenAgain(decl) || isStillItsStart(name, decl, place.unit)
    ? resolveStart(decl, place)
    : resolveReassigned(decl, place);
}

function isStillItsStart(
  name: Identifier,
  decl: LocalDeclaration,
  unit: Node,
): boolean {
  return !isPassedByAnother(decl, unit) && isReadBeforeWrites(name, decl);
}

/**
 * Whether a call the unit's own caller doesn't make decides what the name
 * starts as: it's in the parameters of a function other than the unit. The
 * callback of a `.then` is left out, since what it's passed is known.
 */
function isPassedByAnother(decl: LocalDeclaration, unit: Node): boolean {
  const declared = Node.isBindingElement(decl) ? takenApartBy(decl) : decl;
  return (
    Node.isParameterDeclaration(declared) &&
    declared.getParent() !== unit &&
    thenParameterLink(declared) === null
  );
}

/**
 * The reassigned locals being resolved. A write such as `row = row.next`
 * reads the name it writes, so it asks for the same local again.
 */
const underway = new Set<LocalDeclaration>();

/**
 * What a name written more than once is, when every write sets it to the
 * same thing: a call retried with other arguments is still that call.
 */
function resolveReassigned(
  decl: LocalDeclaration,
  place: Place,
): ValueRef | null {
  if (underway.has(decl)) {
    return null;
  }

  underway.add(decl);
  try {
    const start = resolveStart(decl, place);
    const spelled = JSON.stringify(start);
    const agree = valuesAssignedTo(decl).every(
      (value) =>
        value !== null &&
        JSON.stringify(resolveValue(value, place)) === spelled,
    );
    return agree ? start : null;
  } finally {
    underway.delete(decl);
  }
}

/**
 * What a declaration sets its name to. A parameter is an input, unless
 * it's the resolved-value parameter of a Promise `.then` or `.catch`
 * callback, which binds to the upstream expression's value.
 */
function resolveStart(decl: LocalDeclaration, place: Place): ValueRef | null {
  if (Node.isParameterDeclaration(decl)) {
    return (
      resolveThenParameter(decl, place) ?? {
        type: "input",
        inputRef: decl.getName(),
        path: [],
      }
    );
  }
  return Node.isBindingElement(decl)
    ? resolveBoundName(decl, place)
    : resolveDeclared(decl, place);
}

/** What a name in a destructuring pattern is set to, or null when nothing says. */
function resolveBoundName(
  element: BindingElement,
  place: Place,
): ValueRef | null {
  // An input mapping that destructures emits one input per name, so
  // `input(name)` is the reference the summary's inputs table has.
  if (isTakenOffAnInput(element)) {
    return { type: "input", inputRef: element.getName(), path: [] };
  }

  const takenApart = resolveDeclared(takenApartBy(element), place);
  return takenApart === null ? null : takenOff(element, takenApart);
}

/** What a name in an object pattern takes off the value the pattern takes apart, or null when the source doesn't write that out or a step is a place in an array. */
export function takenOff(
  element: BindingElement,
  value: ValueRef,
): ValueRef | null {
  const path = bindingPathOf(element);
  return path === null
    ? null
    : path.properties.reduce<ValueRef>(
        (from, field) => ({
          type: "derived",
          from,
          derivation: { type: "destructured", field },
        }),
        value,
      );
}

/** `{ id }` destructures `id`, and `[busy]` reads the first element. */
function takes(step: BindingStep): Derivation {
  return step.kind === "property"
    ? { type: "destructured", field: step.name }
    : { type: "indexAccess", index: step.index };
}

/** Whether the pattern is written as a parameter that a unit's caller supplies, which a promise callback's is not. */
function isTakenOffAnInput(element: BindingElement): boolean {
  const pattern = element.getParent();
  const declaration = pattern.getParent();
  return (
    Node.isObjectBindingPattern(pattern) &&
    Node.isParameterDeclaration(declaration) &&
    thenParameterLink(declaration) === null
  );
}

/**
 * What a declaration's value is, through any name in between. Null when
 * nothing says, and for a parameter that isn't a promise callback's.
 */
function resolveDeclared(
  declaration: VariableDeclaration | ParameterDeclaration,
  place: Place,
): ValueRef | null {
  const value = Node.isParameterDeclaration(declaration)
    ? resolveThenParameter(declaration, place)
    : resolveInitializer(declaration, place);
  return value?.type === "unresolved" ? null : value;
}

function resolveInitializer(
  declaration: VariableDeclaration,
  place: Place,
): ValueRef | null {
  const initializer = declaration.getInitializer();
  return initializer === undefined ? null : resolveValue(initializer, place);
}

function resolveValue(value: Expression, place: Place): ValueRef {
  return (
    recasedText(value, place) ??
    methodOnInput(value, place) ??
    resolveCallInitializer(value) ??
    subjectAt(value, deeper(place))
  );
}
