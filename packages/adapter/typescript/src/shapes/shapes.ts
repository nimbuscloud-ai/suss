// shapes.ts: Extract structured TypeShape from expression nodes.
//
// Three-pass strategy, in order:
//
//   1. **Syntactic decomposition.** Walk the AST. Object / array / primitive
//      literals and wrapping expressions decompose directly: this preserves
//      literal narrowness (`"success"` → `{ literal, value: "success" }`,
//      not `text`).
//
//   2. **AST resolution.** For terminal nodes that aren't literals ,
//      bare identifiers, property access chains, call expressions: walk
//      back to the declaration and recurse on the initializer or return
//      expression. This lets us preserve literal narrowness even when the
//      type checker would widen (e.g. `const status = "ok"` at a use site
//      gives `string` from the checker, but `"ok"` from the AST).
//
//   3. **Type-checker fallback.** Anything the AST walk couldn't resolve is
//      handed to ts-morph's type checker via `shapeFromNodeType`, which
//      translates the inferred type into the same `TypeShape` vocabulary.
//      This picks up declared types for identifiers whose declaration we
//      can't statically expand (cross-module types, generics, etc.).
//
// Spreads inside object literals resolve through the same mechanism: when
// `{ ...user, admin: true }` is decomposed, the spread's expression goes
// through the full pipeline; a resolvable record is merged into the
// accumulator in source order (matching JS override semantics), and only
// unresolvable spreads fall through to the `spreads[]` escape hatch.

import {
  type Identifier,
  Node,
  type ObjectLiteralExpression,
  SyntaxKind,
} from "ts-morph";

import { passedFor } from "../helperArguments.js";
import { readUnderName } from "../readUnderName.js";
import { resolveNodeFromAst } from "../resolve/astResolve.js";
import { recordTypeOrigins } from "../resolve/typeOrigins.js";
import { propertyNameOf } from "../walk/propertyName.js";
import { writesUndefined } from "../walk/undefinedValue.js";
import { peelSyntax } from "../walk/unwrap.js";
import { LEADS_BACK, readFromTheTop, readOnTheWay } from "./circles.js";
import { shapeFromNodeType } from "./typeShapes.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { ArrayLiteralExpression, SpreadElement } from "ts-morph";
import type { Substitutions } from "../helperArguments.js";

// Module-local recursion guard. `extractShape` and `resolveNodeFromAst`
// can call each other transitively (extractShape → resolveNodeFromAst →
// extractShape), and each entry to `resolveNodeFromAst` resets its own
// cycle-detection context. That makes the cross-extractor path unbounded
// for self-referential call graphs (`function a() { return b(); }
// function b() { return a(); }`). Cap the call stack here as a safety
// net: past the limit, fall back to the type-checker path which has
// its own depth/seen tracking.
const MAX_EXTRACT_DEPTH = 64;
let extractShapeDepth = 0;

/**
 * Attempt to decompose `node` into a structured `TypeShape`. Returns `null`
 * only when the expression is syntactically unrecognized AND the type checker
 * cannot infer anything useful: callers then fall back to a source-text ref.
 */
export function extractShape(node: Node): TypeShape | null {
  return readFromTheTop(() => extractShapeWithin(node));
}

function hasPromiseRef(shape: TypeShape): boolean {
  if (shape.type === "ref") {
    return (
      shape.name === "Promise" ||
      shape.name.startsWith("Promise<") ||
      shape.name === "PromiseLike" ||
      shape.name.startsWith("PromiseLike<")
    );
  }
  return shape.type === "union" && shape.variants.some(hasPromiseRef);
}

/**
 * Like `extractShape`, but unwraps `Promise<T>` / `PromiseLike<T>` when the
 * returned value is a promise (such as `return this.orders.create()` without
 * `await` in a NestJS or Fastify route handler).
 */
export function extractAwaitedShape(node: Node): TypeShape | null {
  const shape = extractShape(node);
  if (shape !== null && !hasPromiseRef(shape)) {
    return shape;
  }
  return shapeFromNodeType(node, { unwrapPromise: true });
}

function extractShapeWithin(node: Node): TypeShape | null {
  if (extractShapeDepth >= MAX_EXTRACT_DEPTH) {
    // Defer to the type checker, which has its own seen-set / depth guard.
    return shapeFromNodeType(node);
  }
  extractShapeDepth += 1;
  try {
    return readOnTheWay(node, () =>
      readUnderName(peelSyntax(node), extractShapeInner(node)),
    );
  } finally {
    extractShapeDepth -= 1;
  }
}

/**
 * Parameter name to the argument bound to it, while reading a shape from
 * inside a helper. `{ error: payload }` in the helper is `{ error: "boom" }`
 * at a call site that passed "boom", and the shape should say so.
 *
 * Module-scoped for the same reason as the depth counter: the walk
 * recurses through a dozen shape functions, and threading a parameter
 * through all of them to serve one caller is worse than scoping it here.
 */
let boundArguments: Substitutions | undefined;

/** Extract a shape, resolving a helper's parameters to the caller's arguments. */
export function extractShapeWithArguments(
  node: Node,
  substitutions: Substitutions,
): TypeShape | null {
  const previous = boundArguments;
  boundArguments = substitutions;
  try {
    return extractShape(node);
  } finally {
    boundArguments = previous;
  }
}

function extractShapeInner(node: Node): TypeShape | null {
  const unwrapped = peelSyntax(node);

  const argument = passedFor(unwrapped, boundArguments);
  if (argument !== undefined && argument !== unwrapped) {
    return extractShape(argument);
  }

  // Object / array literals: syntactic decomposition preserves literal
  // narrowness that the type checker would widen.
  if (Node.isObjectLiteralExpression(unwrapped)) {
    return shapeFromObjectLiteral(unwrapped);
  }

  if (Node.isArrayLiteralExpression(unwrapped)) {
    return shapeFromArrayLiteral(unwrapped);
  }

  // Primitive literals: preserve the exact value.
  if (
    Node.isStringLiteral(unwrapped) ||
    Node.isNoSubstitutionTemplateLiteral(unwrapped)
  ) {
    return { type: "literal", value: unwrapped.getLiteralValue() };
  }

  // Template expressions with substitutions can't be reduced to a single
  // literal: surface as the widened primitive.
  if (Node.isTemplateExpression(unwrapped)) {
    return { type: "text" };
  }

  if (Node.isNumericLiteral(unwrapped)) {
    return numericLiteralShape(
      unwrapped.getLiteralValue(),
      unwrapped.getText(),
    );
  }

  // Negative numeric literal: `-3` parses as PrefixUnaryExpression(-,
  // NumericLiteral(3)). `+3` likewise. Fold the sign into the literal value
  // and its raw source text.
  if (Node.isPrefixUnaryExpression(unwrapped)) {
    const op = unwrapped.getOperatorToken();
    if (op === SyntaxKind.MinusToken || op === SyntaxKind.PlusToken) {
      const inner = unwrapped.getOperand();
      if (Node.isNumericLiteral(inner)) {
        const v = inner.getLiteralValue();
        const signed = op === SyntaxKind.MinusToken ? -v : v;
        const rawBody = inner.getText();
        const raw = op === SyntaxKind.MinusToken ? `-${rawBody}` : rawBody;
        return numericLiteralShape(signed, raw);
      }
    }
    // Any other prefix unary (!, ~, ++, --): fall through.
  }

  if (Node.isBigIntLiteral(unwrapped)) {
    return { type: "ref", name: "bigint" };
  }

  const kind = unwrapped.getKind();
  if (kind === SyntaxKind.TrueKeyword) {
    return { type: "literal", value: true };
  }
  if (kind === SyntaxKind.FalseKeyword) {
    return { type: "literal", value: false };
  }
  if (kind === SyntaxKind.NullKeyword) {
    return { type: "null" };
  }

  if (writesUndefined(unwrapped)) {
    return { type: "undefined" };
  }

  // Ternary: `cond ? a : b` → union of the two branches. The condition is
  // metadata about when each branch fires, not part of the shape.
  if (Node.isConditionalExpression(unwrapped)) {
    const whenTrue = extractShape(unwrapped.getWhenTrue());
    const whenFalse = extractShape(unwrapped.getWhenFalse());
    const variants: TypeShape[] = [];
    if (whenTrue) {
      variants.push(whenTrue);
    }
    if (whenFalse) {
      variants.push(whenFalse);
    }
    if (variants.length === 0) {
      return shapeFromNodeType(unwrapped);
    }
    return collapseVariants(variants);
  }

  // Everything else: identifiers, property access chains, call expressions,
  // `new` expressions, tagged templates: try AST resolution first (which
  // preserves literal narrowness that the type checker would widen), then
  // fall back to the type checker.
  const astShape = resolveNodeFromAst(unwrapped, extractShape);
  if (astShape === LEADS_BACK) {
    return shapeFromNodeType(unwrapped) ?? LEADS_BACK;
  }

  if (astShape !== null) {
    recordTypeOrigins(unwrapped);
    return astShape;
  }
  return shapeFromNodeType(unwrapped);
}

/**
 * Build a numeric-literal `TypeShape`, keeping the raw source text so
 * consumers needing exact wire-format precision aren't tripped up by JS
 * `number` coercion losses (see "Serialization semantics" in the IR
 * reference).
 */
function numericLiteralShape(value: number, raw: string): TypeShape {
  return { type: "literal", value, raw };
}

function shapeFromArrayLiteral(arr: ArrayLiteralExpression): TypeShape {
  const elements = arr.getElements();
  if (elements.length === 0) {
    return { type: "array", items: { type: "unknown" } };
  }

  const shapes: TypeShape[] = [];
  for (const el of elements) {
    if (Node.isSpreadElement(el)) {
      shapes.push(...spreadElementShapes(el));
      continue;
    }

    const shape = extractShape(el) ?? { type: "ref", name: el.getText() };
    shapes.push(shape);
  }

  return { type: "array", items: collapseVariants(shapes) };
}

/**
 * What a spread adds to an array. The checker types a spread as what
 * iterating its value gives, so a set, a map's values and a generator all
 * come out as their elements.
 */
function spreadElementShapes(spread: SpreadElement): TypeShape[] {
  return (
    writtenElementShapes(spread.getExpression()) ?? [
      shapeFromNodeType(spread) ?? { type: "unknown" },
    ]
  );
}

/**
 * The elements of a value the AST can read, which keeps the literals the
 * checker would widen. Null leaves the question to the checker.
 */
function writtenElementShapes(value: Node): TypeShape[] | null {
  const unwrapped = peelSyntax(value);
  if (Node.isConditionalExpression(unwrapped)) {
    const whenTrue = writtenElementShapes(unwrapped.getWhenTrue());
    const whenFalse = writtenElementShapes(unwrapped.getWhenFalse());
    return whenTrue === null || whenFalse === null
      ? null
      : [...whenTrue, ...whenFalse];
  }

  if (
    Node.isArrayLiteralExpression(unwrapped) &&
    unwrapped.getElements().length === 0
  ) {
    return [];
  }

  const shape = extractShape(unwrapped);
  if (shape?.type === "array") {
    return [shape.items];
  }

  // A call whose overload the checker guessed reads as unknown, and asking
  // about the spread around it would report the guess.
  return shape?.type === "unknown" ? [shape] : null;
}

function shapeFromObjectLiteral(obj: ObjectLiteralExpression): TypeShape {
  const properties: Record<string, TypeShape> = {};
  const unresolvedSpreads: Array<{ sourceText: string }> = [];

  // Walk in source order so later keys / spreads override earlier ones,
  // matching JS semantics (`{ a: 1, ...x, a: 2 }` has `a === 2`).
  for (const prop of obj.getProperties()) {
    if (Node.isPropertyAssignment(prop)) {
      const name = propertyNameOf(prop);
      if (name === null) {
        // Computed property key we can't resolve: nothing we can record on
        // the structured shape; skip rather than invent a name.
        continue;
      }
      const init = prop.getInitializer();
      if (init === undefined) {
        properties[name] = { type: "unknown" };
        continue;
      }
      properties[name] = extractShape(init) ?? {
        type: "ref",
        name: init.getText(),
      };
      continue;
    }

    if (Node.isShorthandPropertyAssignment(prop)) {
      const name = prop.getName();
      const valueExpr: Identifier = prop.getNameNode();
      properties[name] = extractShape(valueExpr) ?? {
        type: "ref",
        name,
      };
      continue;
    }

    if (Node.isSpreadAssignment(prop)) {
      const expr = prop.getExpression();
      const spreadShape = extractShape(expr);
      if (spreadShape?.type === "record") {
        // Inline the spread's properties at this position. Any own-key we
        // already recorded remains only if the spread doesn't override it;
        // later spreads / assignments still overwrite, matching source order.
        for (const [k, v] of Object.entries(spreadShape.properties)) {
          properties[k] = v;
        }
        // Carry nested unresolvable spreads upward: if `user` had its own
        // unresolved spreads, they still contribute unknown fields to us.
        if (spreadShape.spreads) {
          unresolvedSpreads.push(...spreadShape.spreads);
        }
        continue;
      }
      unresolvedSpreads.push({ sourceText: expr.getText() });
    }

    // Method / accessor members don't fit TypeShape cleanly: records in
    // this IR represent data, not behavior, so skip them.
  }

  return unresolvedSpreads.length > 0
    ? { type: "record", properties, spreads: unresolvedSpreads }
    : { type: "record", properties };
}

/**
 * Collapse a list of shapes to a single TypeShape: dedupe by structural
 * equality, return the single remaining shape if there's one, otherwise
 * a union.
 */
function collapseVariants(shapes: TypeShape[]): TypeShape {
  const deduped: TypeShape[] = [];
  const seen = new Set<string>();
  for (const shape of shapes) {
    const key = JSON.stringify(shape);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(shape);
  }
  if (deduped.length === 0) {
    return { type: "unknown" };
  }
  if (deduped.length === 1) {
    return deduped[0];
  }
  return { type: "union", variants: deduped };
}
