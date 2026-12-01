// astResolve.ts: Walk the AST to resolve terminal expressions to their
// defining value.
//
// The type checker is our fallback for identifiers, property access, and
// calls, but it widens literal types at reference sites (`declare const x:
// "ok"` becomes `string` when read). When the user wrote an actual literal
// somewhere, we'd rather preserve it. This module walks back from a
// reference to the declaration and re-enters `extractShape` on the value
// expression: which lets literal narrowness survive across variable
// bindings, property lookups, and single-return functions.
//
// Returning `null` means "I can't say anything useful": callers fall
// through to `shapeFromNodeType` for the type-checker view.

import { Node, SyntaxKind } from "ts-morph";

import { scalarShapeOf } from "@suss/values";

import {
  checkerMissesAWrite,
  declaresALocal,
  isWrittenAgain,
  onlyValueOf,
  refersToReassigned,
} from "../facts/assignments.js";
import { shapeFromNodeType } from "../shapes/typeShapes.js";
import { scalarValueOf } from "../values/evaluator.js";
import { bindingPathOf } from "../walk/bindingPattern.js";
import { positionKindKeyOf } from "../walk/nodeKeys.js";
import { peelSyntax } from "../walk/unwrap.js";
import { functionTargetOf } from "./functionBehind.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type {
  CallExpression,
  ElementAccessExpression,
  Identifier,
  PropertyAccessExpression,
} from "ts-morph";
import type { LocalDeclaration } from "../facts/assignments.js";
import type { BindingPath } from "../walk/bindingPattern.js";

/**
 * Maximum declaration hops to follow before giving up. Stops pathological
 * chains (`const a = b; const b = c; const c = ...`) from eating stack.
 */
const MAX_HOPS = 8;

/**
 * Shared seen-set scoped to one top-level `extractShape` call. Records node
 * positions (source path + start offset) to detect cycles like `const a = a`.
 */
interface ResolveContext {
  seen: Set<string>;
  hops: number;
}

export type ShapeExtractor = (node: Node) => TypeShape | null;

/**
 * Attempt to resolve `node` to a `TypeShape` by walking AST declarations.
 * Handles identifiers, property access chains, and calls. Returns `null`
 * when the AST alone can't decide: callers should fall back to the type
 * checker.
 */
export function resolveNodeFromAst(
  node: Node,
  extractShape: ShapeExtractor,
): TypeShape | null {
  return resolve(node, extractShape, { seen: new Set(), hops: 0 });
}

function resolve(
  node: Node,
  extractShape: ShapeExtractor,
  ctx: ResolveContext,
): TypeShape | null {
  if (ctx.hops >= MAX_HOPS) {
    return null;
  }
  const key = positionKindKeyOf(node);
  if (ctx.seen.has(key)) {
    return null;
  }

  const next: ResolveContext = {
    seen: new Set(ctx.seen).add(key),
    hops: ctx.hops + 1,
  };

  if (Node.isIdentifier(node)) {
    return resolveIdentifier(node, extractShape, next);
  }

  if (Node.isPropertyAccessExpression(node)) {
    return resolvePropertyAccess(node, extractShape, next);
  }

  if (Node.isElementAccessExpression(node)) {
    return resolveElementAccess(node, extractShape, next);
  }

  if (Node.isCallExpression(node)) {
    return resolveCall(node, extractShape, next);
  }

  // `await fn()`: the resolved value's shape equals the call's return
  // shape. AST-level resolution into the function's body preserves
  // literal narrowness that would otherwise widen through the type
  // checker. Only peel when the operand is a CallExpression: for
  // identifier / property-access operands the declaration-site type
  // (`Promise<T>`) differs from the resolved type (`T`), and the
  // type-checker fallback in `extractShape` handles those correctly on
  // the outer `await` node.
  if (Node.isAwaitExpression(node)) {
    const inner = node.getExpression();
    if (Node.isCallExpression(inner)) {
      return resolve(inner, extractShape, next);
    }
    return null;
  }

  return null;
}

function resolveIdentifier(
  id: Identifier,
  extractShape: ShapeExtractor,
  ctx: ResolveContext,
): TypeShape | null {
  // Walk to the defining declarations. For imports, ts-morph follows across
  // source files for free: that's what makes this pass worthwhile in a
  // monorepo.
  const definitions = safeGetDefinitions(id);
  for (const def of definitions) {
    const shape =
      declaresALocal(def) && isWrittenAgain(def)
        ? shapeOfReassigned(id, def)
        : shapeFromDeclaration(def, extractShape, ctx);
    if (shape !== null) {
      return shape;
    }
  }
  return null;
}

/**
 * What a local written more than once is where it is read, or null when
 * the checker's type at the read is the answer. A local with no value to
 * start from is left to the checker, which follows the writes to it.
 */
function shapeOfReassigned(
  read: Identifier,
  declaration: LocalDeclaration,
): TypeShape | null {
  const written =
    declaration.getInitializer() === undefined
      ? null
      : scalarShapeOf(scalarValueOf(read));
  if (written !== null) {
    return written;
  }
  return checkerMissesAWrite(declaration, read)
    ? (shapeFromNodeType(declaration.getNameNode()) ?? { type: "unknown" })
    : null;
}

function resolvePropertyAccess(
  pae: PropertyAccessExpression,
  extractShape: ShapeExtractor,
  ctx: ResolveContext,
): TypeShape | null {
  const objShape = resolve(pae.getExpression(), extractShape, ctx);
  if (objShape === null) {
    return null;
  }
  const name = pae.getName();
  return readProperty(objShape, name);
}

function resolveElementAccess(
  eae: ElementAccessExpression,
  extractShape: ShapeExtractor,
  ctx: ResolveContext,
): TypeShape | null {
  // Only constant string / numeric indices are resolvable at the AST level.
  const arg = eae.getArgumentExpression();
  if (!arg) {
    return null;
  }
  let key: string | null = null;
  if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) {
    key = arg.getLiteralValue();
  } else if (Node.isNumericLiteral(arg)) {
    key = String(arg.getLiteralValue());
  }
  if (key === null) {
    return null;
  }
  const objShape = resolve(eae.getExpression(), extractShape, ctx);
  if (objShape === null) {
    return null;
  }
  return readProperty(objShape, key);
}

function resolveCall(
  call: CallExpression,
  extractShape: ShapeExtractor,
  ctx: ResolveContext,
): TypeShape | null {
  // Only resolve calls whose callee is a local identifier we can walk to a
  // function declaration with a single return statement. Anything more
  // elaborate (overloads, method calls, conditional returns) is safer to
  // leave for the type checker.
  const callee = call.getExpression();
  if (!Node.isIdentifier(callee)) {
    return null;
  }
  const defs = safeGetDefinitions(callee);
  for (const def of defs) {
    const body = functionBodyOf(def);
    if (!body) {
      continue;
    }
    const returned = singleReturnExpression(body);
    if (!returned) {
      continue;
    }
    const shape = enterShape(returned, extractShape, ctx);
    if (shape !== null) {
      return shape;
    }
  }
  return null;
}

function shapeFromDeclaration(
  decl: Node,
  extractShape: ShapeExtractor,
  ctx: ResolveContext,
): TypeShape | null {
  if (Node.isVariableDeclaration(decl)) {
    const init = decl.getInitializer();
    if (!init) {
      return null;
    }
    // Only walk into initializers that are syntactically "informative" ,
    // i.e. something the AST can tell us that the type checker would widen.
    // For calls, awaits, and `new` expressions, the declaration-site type
    // is often *wider* than the use-site type (e.g. `const user = await
    // db.find()` returns `T | null`, but past a null guard the use site is
    // just `T`). Walking back to the declaration would drop that narrowing;
    // defer to the use-site type checker instead.
    if (!isInformativeInitializer(init)) {
      return null;
    }
    return enterShape(init, extractShape, ctx);
  }

  if (Node.isBindingElement(decl)) {
    const path = bindingPathOf(decl);
    const init =
      path !== null && Node.isVariableDeclaration(path.declaration)
        ? path.declaration.getInitializer()
        : undefined;
    if (
      path === null ||
      init === undefined ||
      !isInformativeInitializer(init)
    ) {
      return null;
    }
    return shapeAlong(path, enterShape(init, extractShape, ctx));
  }

  if (Node.isShorthandPropertyAssignment(decl)) {
    // Shouldn't normally be a *definition* site, but be robust.
    const init = decl.getNameNode();
    return enterShape(init, extractShape, ctx);
  }

  // Function / parameter / class declarations don't have a single-value
  // shape we can extract. Caller falls back to the type checker.
  return null;
}

function enterShape(
  node: Node,
  extractShape: ShapeExtractor,
  ctx: ResolveContext,
): TypeShape | null {
  const key = positionKindKeyOf(node);
  if (ctx.seen.has(key)) {
    return null;
  }
  ctx.seen.add(key);
  ctx.hops += 1;
  if (ctx.hops > MAX_HOPS) {
    return null;
  }
  return extractShape(node);
}

/**
 * The shape a pattern's name takes from the value taken apart. A property
 * that may be missing leaves a path with a default to the checker.
 */
function shapeAlong(
  path: BindingPath,
  takenApart: TypeShape | null,
): TypeShape | null {
  let shape = takenApart;
  for (const property of path.properties) {
    if (
      shape === null ||
      (path.hasDefault && !isCertainToHave(shape, property))
    ) {
      return null;
    }
    shape = readProperty(shape, property);
  }
  return shape;
}

function isCertainToHave(shape: TypeShape, name: string): boolean {
  if (shape.type === "union") {
    return shape.variants.every((variant) => isCertainToHave(variant, name));
  }
  const property = shape.type === "record" ? shape.properties[name] : undefined;
  return property !== undefined && !mayBeUndefined(property);
}

function mayBeUndefined(shape: TypeShape): boolean {
  if (shape.type === "union") {
    return shape.variants.some(mayBeUndefined);
  }
  return (
    shape.type === "undefined" ||
    shape.type === "unknown" ||
    shape.type === "ref"
  );
}

function readProperty(shape: TypeShape, name: string): TypeShape | null {
  if (shape.type === "record") {
    const prop = shape.properties[name];
    if (prop !== undefined) {
      return prop;
    }
    // Spreads might contribute: we can't read through them at the AST
    // level. Fall through.
    return null;
  }
  if (shape.type === "dictionary") {
    return shape.values;
  }
  if (shape.type === "union") {
    // Read the property from every variant; collapse the results. A variant
    // that lacks the property contributes nothing (we're optimistic: this
    // is the "reachable shapes" read, not a safety check).
    const picked: TypeShape[] = [];
    for (const variant of shape.variants) {
      const sub = readProperty(variant, name);
      if (sub !== null) {
        picked.push(sub);
      }
    }
    if (picked.length === 0) {
      return null;
    }
    if (picked.length === 1) {
      return picked[0];
    }
    return { type: "union", variants: dedupe(picked) };
  }
  return null;
}

function dedupe(shapes: TypeShape[]): TypeShape[] {
  const out: TypeShape[] = [];
  const seen = new Set<string>();
  for (const s of shapes) {
    const k = JSON.stringify(s);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(s);
    }
  }
  return out;
}

/**
 * Peek at an initializer to decide whether walking back to it gives us
 * information the type checker at the use site would have lost. "Informative"
 * here means the initializer is syntactically narrower than its
 * declared type would imply: literals, object/array literals, ternaries,
 * other identifiers we might be able to chase through, etc. Everything else
 * (calls, awaits, `new`) tends to bind wider types that use-site flow
 * narrowing would have tightened; we defer those to the type checker.
 */
function isInformativeInitializer(node: Node): boolean {
  const unwrapped = peelSyntax(node);

  if (
    Node.isStringLiteral(unwrapped) ||
    Node.isNoSubstitutionTemplateLiteral(unwrapped) ||
    Node.isNumericLiteral(unwrapped) ||
    Node.isBigIntLiteral(unwrapped) ||
    Node.isObjectLiteralExpression(unwrapped) ||
    Node.isArrayLiteralExpression(unwrapped) ||
    Node.isTemplateExpression(unwrapped) ||
    Node.isConditionalExpression(unwrapped) ||
    Node.isIdentifier(unwrapped) ||
    Node.isPropertyAccessExpression(unwrapped) ||
    Node.isElementAccessExpression(unwrapped)
  ) {
    return true;
  }

  if (Node.isPrefixUnaryExpression(unwrapped)) {
    return isInformativeInitializer(unwrapped.getOperand());
  }

  const kind = unwrapped.getKind();
  return (
    kind === SyntaxKind.TrueKeyword ||
    kind === SyntaxKind.FalseKeyword ||
    kind === SyntaxKind.NullKeyword
  );
}

/**
 * Resolve a callable expression (identifier or property access) to its
 * single-expression body and parameter names. Returns null when the
 * callee can't be resolved to a simple function.
 *
 * Used by both shape extraction (resolveCall) and predicate inlining.
 */
export function resolveCallableBody(
  callee: Node,
): { bodyExpr: Node; paramNames: string[] } | null {
  if (!Node.isIdentifier(callee) || refersToReassigned(callee)) {
    return null;
  }
  const target = functionTargetOf(callee);
  if (target === null) {
    return null;
  }
  const body = target.func.getBody();
  if (body === undefined) {
    return null;
  }
  const bodyExpr = singleReturnExpression(body);
  if (!bodyExpr) {
    return null;
  }
  const paramNames = target.func.getParameters().map((p) => p.getName());
  return { bodyExpr, paramNames };
}

function safeGetDefinitions(id: Node): Node[] {
  if (!Node.isIdentifier(id)) {
    return [];
  }
  try {
    return id.getDefinitionNodes();
  } catch {
    return [];
  }
}

function functionBodyOf(decl: Node): Node | null {
  if (
    Node.isFunctionDeclaration(decl) ||
    Node.isFunctionExpression(decl) ||
    Node.isArrowFunction(decl) ||
    Node.isMethodDeclaration(decl)
  ) {
    const body = decl.getBody();
    return body ?? null;
  }
  if (Node.isVariableDeclaration(decl)) {
    const init = onlyValueOf(decl);
    if (
      init &&
      (Node.isArrowFunction(init) || Node.isFunctionExpression(init))
    ) {
      return init.getBody();
    }
  }
  return null;
}

function singleReturnExpression(body: Node): Node | null {
  if (!Node.isBlock(body)) {
    // Arrow function with expression body: the body itself is the return.
    return body;
  }
  const statements = body.getStatements();
  if (statements.length !== 1) {
    return null;
  }
  const stmt = statements[0];
  if (!Node.isReturnStatement(stmt)) {
    return null;
  }
  return stmt.getExpression() ?? null;
}
