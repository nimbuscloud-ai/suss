// typeShapes.ts: Translate a ts-morph Type into a TypeShape.
//
// This is the type-checker fallback for `extractShape`: when a syntactic walk
// of an expression can't decompose it (e.g. a bare identifier, a call, a
// property chain), we ask the type checker what the expression's type is and
// convert that Type into our language-agnostic shape vocabulary.
//
// Two realities shape the design:
//
//   1. TypeScript types are recursive and can be unboundedly large (think
//      `Window`, `Array<T>`, mutually recursive interfaces). A naive walk will
//      never terminate or explode memory. We cap recursion by depth AND by
//      remembering types we're already expanding on the current path.
//
//   2. Not every type is worth expanding. `Date`, `Buffer`, `RegExp`, DOM
//      classes: their structural shape doesn't match how callers actually
//      use them. We keep those as `ref` with the declared type name and stop.
//      The same goes for every other type the project did not write: the
//      name is what a reader wants, and the fields belong to the library.
//
// The public entry point takes a `Node` so we can resolve types at a specific
// location (generic type params depend on use-site context) without forcing
// callers to plumb Types through themselves.

import { createHash } from "node:crypto";

import { ModuleDeclarationKind, Node, TypeFormatFlags } from "ts-morph";

import { MAX_SHAPE_DEPTH } from "@suss/behavioral-ir";
import { defaultProjectRoot, pathInProject } from "@suss/behavioral-ir/files";

import { recordFileDependency } from "../depTracking.js";
import { isFunctionValued, recordTypeOrigins } from "../resolve/typeOrigins.js";
import {
  definitionSource,
  definitionsInProgress,
  withMentionsHeld,
  writeNotedDefinitions,
} from "./definitions.js";
import { placeInNodeModules } from "./moduleName.js";
import { isOutsideProject } from "./outsideProject.js";
import {
  compareMembers,
  compareText,
  stablePropertyName,
  stableTypeText,
} from "./typeText.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { SourceFile, Symbol as TsSymbol, Type } from "ts-morph";

/**
 * Maximum recursion depth when expanding object properties. Beyond this we
 * collapse to an unnamed `ref`: the alternative is stack overflow on deep
 * nominal types (React's `HTMLElement`, etc.). Definitions are substituted
 * back in to the same depth.
 */
const MAX_DEPTH = MAX_SHAPE_DEPTH;

/**
 * Named types that we intentionally do NOT expand: their structural shape
 * doesn't help anyone reasoning about response bodies. Callers read them as
 * opaque references and trust the name.
 */
const OPAQUE_NAMED_TYPES = new Set([
  "Date",
  "RegExp",
  "Error",
  "Buffer",
  "ArrayBuffer",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Promise",
  "URL",
  "URLSearchParams",
  "FormData",
  "Blob",
  "File",
]);

interface ConvertContext {
  enclosing: Node;
  /** How many levels the walk has gone down, which is what the depth cap counts. */
  depth: number;
  /**
   * How many levels down the result will be in the shape the walk
   * returns. An intersection's parts merge into one shape at the
   * intersection's own level, so this is `depth` less one for each
   * intersection on the way.
   */
  level: number;
  seen: Set<string>;
}

/** A walk starting at the top, with nothing read yet. */
function atTop(enclosing: Node): ConvertContext {
  return { enclosing, depth: 0, level: 0, seen: new Set() };
}

/**
 * Convert the type of `node` (as inferred by the type checker at that
 * location) into a `TypeShape`. Returns `null` when the type is too
 * uninformative to bother representing (e.g. `any`).
 */
export function shapeFromNodeType(
  node: Node,
  options?: { unwrapPromise?: boolean },
): TypeShape | null {
  // The type of `basket.count` is a plain `number`, wherever it was declared.
  recordTypeOrigins(node);
  if (overloadIsAGuess(node)) {
    return { type: "unknown" };
  }
  const type = node.getType();
  const ctx = atTop(node);
  if (options?.unwrapPromise === true) {
    return type.isUnion()
      ? unionAwaitedShape(type, ctx)
      : typeToShape(unwrapPromiseType(type), ctx);
  }
  return typeToShape(type, ctx);
}

const PROMISE_NAMES = new Set(["Promise", "PromiseLike"]);

function unwrapPromiseType(type: Type): Type {
  let current = type;
  let depth = 0;
  while (depth < MAX_DEPTH) {
    const symbolName = current.getSymbol()?.getName();
    const [inner] =
      symbolName !== undefined && PROMISE_NAMES.has(symbolName)
        ? current.getTypeArguments()
        : [];
    if (inner === undefined) {
      break;
    }
    current = inner;
    depth += 1;
  }
  return current;
}

function unionAwaitedShape(type: Type, ctx: ConvertContext): TypeShape | null {
  const variants = type
    .getUnionTypes()
    .map((member) => typeToShape(unwrapPromiseType(member), ctx))
    .filter((shape): shape is TypeShape => shape !== null);
  return variants.length === 0 ? null : collapseVariants(variants);
}

/**
 * Whether the checker's type for a call comes from an overload it picked
 * without knowing the argument.
 *
 * The checker takes the first overload whose parameters accept the
 * arguments, and an argument typed `any` or `never` is accepted by every
 * one. That happens when a type the project imports could not be read,
 * so the first overload wins even where the code means another, and a
 * body built from that guess would be compared as though it were known.
 */
function overloadIsAGuess(node: Node): boolean {
  if (!Node.isCallExpression(node)) {
    return false;
  }
  const signatures = node.getExpression().getType().getCallSignatures();
  if (signatures.length < 2) {
    return false;
  }
  // Printing every overload's return type is the costly part, and an
  // argument the checker could not type is rare, so that comes first.
  const untypedArgument = node.getArguments().some((argument) => {
    const type = argument.getType();
    return type.isAny() || type.isNever();
  });
  if (!untypedArgument) {
    return false;
  }
  const returns = new Set(
    signatures.map((signature) => signature.getReturnType().getText(node)),
  );
  return returns.size >= 2;
}

/**
 * Convert an already-obtained `Type` at the given enclosing node into a
 * `TypeShape`. Exposed for callers that already have a Type: same semantics
 * as `shapeFromNodeType` otherwise.
 */
export function shapeFromType(type: Type, enclosing: Node): TypeShape | null {
  return typeToShape(type, atTop(enclosing));
}

function typeToShape(type: Type, ctx: ConvertContext): TypeShape | null {
  // `any` tells us nothing. Let callers decide what to do with null (usually
  // keep as source-text ref).
  if (type.isAny()) {
    return null;
  }

  if (type.isUnknown()) {
    return { type: "unknown" };
  }

  // `never` is a no-throughput type. We model it as unknown rather than
  // inventing a new variant: callers shouldn't be reasoning about
  // unreachable values.
  if (type.isNever()) {
    return { type: "unknown" };
  }

  if (type.isNull()) {
    return { type: "null" };
  }

  if (type.isUndefined() || type.isVoid()) {
    return { type: "undefined" };
  }

  // Literal types come through before `isString`/`isNumber`/`isBoolean`
  // (those also return true for literal types). Preserve the literal ,
  // consumers can widen to `text`/`number`/`boolean` by inspecting `value`.
  if (type.isStringLiteral()) {
    const v = type.getLiteralValue();
    if (typeof v === "string") {
      return { type: "literal", value: v };
    }
    return { type: "text" };
  }
  if (type.isNumberLiteral()) {
    const v = type.getLiteralValue();
    if (typeof v === "number") {
      // We only have the `number` form from the type checker; `String(v)`
      // is a faithful `raw` for values that fit in double precision.
      // Callers extracting from the AST populate `raw` from actual source
      // text to preserve hex / scientific / big-integer notations.
      return { type: "literal", value: v, raw: String(v) };
    }
    return { type: "number" };
  }
  if (type.isBooleanLiteral()) {
    const text = type.getText(ctx.enclosing);
    return { type: "literal", value: text === "true" };
  }

  if (type.isString()) {
    return { type: "text" };
  }
  if (type.isBoolean()) {
    return { type: "boolean" };
  }
  if (type.isNumber()) {
    // Plain `number` type: we can't tell integer vs float, so surface the
    // wider `number` variant.
    return { type: "number" };
  }

  // BigInt: no dedicated variant; surface as a named ref.
  if (type.isBigInt() || type.isBigIntLiteral()) {
    return { type: "ref", name: "bigint" };
  }

  // Past this point every branch may recurse into typeToShape. The original
  // MAX_DEPTH guard lived only inside objectToShape, so cycles that go through
  // unions or arrays: e.g. `type Json = string | number | Json[] | { [k: string]: Json }`
  //: bypassed it and blew the stack. Gate every compound expansion centrally.
  if (ctx.depth >= MAX_DEPTH) {
    return refFromType(type, ctx);
  }

  // Cycle: a compound type already on the current expansion path collapses to
  // a ref instead of recursing. objectToShape already records itself; doing
  // the same for unions and intersections lets recursive aliases short-circuit
  // before depth runs out.
  const compoundKey = typeKey(type);
  if ((type.isUnion() || type.isIntersection()) && ctx.seen.has(compoundKey)) {
    return refFromType(type, ctx);
  }

  recordDeclarationsOf(type.getAliasSymbol());
  if (type.isUnion()) {
    return unionToShape(type, withSeen(ctx, compoundKey));
  }

  if (type.isIntersection()) {
    // Intersections narrow a type: for records we want the merged property
    // set, so expand each operand and merge resulting records.
    return intersectionToShape(type, withSeen(ctx, compoundKey));
  }

  if (type.isArray() || type.isReadonlyArray()) {
    const elem = type.getArrayElementType();
    if (!elem) {
      return { type: "array", items: { type: "unknown" } };
    }
    const items: TypeShape = typeToShape(elem, descend(ctx)) ?? {
      type: "unknown",
    };
    return { type: "array", items };
  }

  if (type.isTuple()) {
    // Tuples have per-position types; we collapse to array<union<...>> so
    // downstream consumers see the element variety without tracking order.
    // Same-shape tuples (e.g. [string, string, string]) collapse to
    // array<text>.
    const elements = type.getTupleElements();
    if (elements.length === 0) {
      return { type: "array", items: { type: "unknown" } };
    }
    const items: TypeShape[] = elements.map(
      (e): TypeShape => typeToShape(e, descend(ctx)) ?? { type: "unknown" },
    );
    return { type: "array", items: collapseVariants(items) };
  }

  // Callable types (functions): we don't carry signatures into TypeShape.
  // Represent as a named ref so downstream can at least see "this is a
  // function type called X".
  if (type.getCallSignatures().length > 0) {
    return { type: "ref", name: "function" };
  }

  // Opaque named types: Date, Promise, Error, Map, etc. We don't expand
  // their properties; callers read them as refs.
  const namedRef = opaqueNamedRef(type, ctx);
  if (namedRef !== null) {
    return namedRef;
  }

  // A named type the project did not declare stops at its name. Its
  // property set describes the library rather than this codebase, and a
  // reader who sees `HTMLElement` already knows what came back. Expanding
  // one is also what produced gigabyte summaries: the DOM is a dense graph,
  // and `seen` only guards a single path, so the same type reached through
  // two properties expands twice all the way down to MAX_DEPTH.
  const outsideRef = outsideProjectRef(type, ctx);
  if (outsideRef !== null) {
    return outsideRef;
  }

  if (type.isObject() || type.isClassOrInterface()) {
    return namedOnce(type, ctx) ?? objectToShape(type, ctx);
  }

  // Enum types: each member is a string or number literal. Collect members
  // and surface as a union of primitives.
  if (type.isEnum() || type.isEnumLiteral()) {
    return enumToShape(type, ctx);
  }

  // Fallback: use the printed type text as a ref name.
  const text = printedTypeName(type, ctx);
  if (text && text.length > 0 && text !== "__type") {
    return { type: "ref", name: text };
  }

  return null;
}

function unionToShape(type: Type, ctx: ConvertContext): TypeShape | null {
  // `boolean` is a union of `true | false` at the type level. Normalize that
  // back to a single boolean variant instead of emitting a union.
  if (type.isBoolean()) {
    return { type: "boolean" };
  }

  const variants = type.getUnionTypes();
  const shapes: TypeShape[] = [];
  for (const variant of variants) {
    const shape = typeToShape(variant, descend(ctx));
    if (shape !== null) {
      shapes.push(shape);
    }
  }

  if (shapes.length === 0) {
    return { type: "unknown" };
  }
  return collapseVariants(inMemberOrder(shapes));
}

/**
 * The checker lists a union's members in the order it numbered their
 * types, which changes between runs, so the shapes are sorted instead.
 */
function inMemberOrder(shapes: TypeShape[]): TypeShape[] {
  return shapes
    .map((shape) => ({ shape, key: memberKey(shape) }))
    .sort((a, b) => compareMembers(a.key, b.key))
    .map(({ shape }) => shape);
}

function memberKey(shape: TypeShape): string {
  if (shape.type === "null" || shape.type === "undefined") {
    return shape.type;
  }
  return JSON.stringify(shape);
}

function intersectionToShape(
  type: Type,
  ctx: ConvertContext,
): TypeShape | null {
  // A part that is kept lands at the intersection's own level. The named
  // types the parts mention count only if the parts are kept.
  const partCtx: ConvertContext = { ...ctx, depth: ctx.depth + 1 };
  const { value: parts, held } = withMentionsHeld(() =>
    type.getIntersectionTypes().map((part) => typeToShape(part, partCtx)),
  );
  const kept = keptParts(parts);
  if (kept === null) {
    return { type: "ref", name: printedTypeName(type, ctx) };
  }
  writeNotedDefinitions(held);
  return kept;
}

/**
 * The one shape an intersection's parts make: their records merged when
 * every part is a record, or the only part when one part is not. Null
 * otherwise, since intersections between non-records have no TypeShape
 * equivalent.
 */
function keptParts(parts: ReadonlyArray<TypeShape | null>): TypeShape | null {
  const records: Array<Extract<TypeShape, { type: "record" }>> = [];
  const nonRecords: TypeShape[] = [];
  for (const shape of parts) {
    if (!shape) {
      continue;
    }
    if (shape.type === "record") {
      records.push(shape);
    } else {
      nonRecords.push(shape);
    }
  }

  if (records.length === parts.length && records.length > 0) {
    const merged: Record<string, TypeShape> = {};
    for (const r of records) {
      Object.assign(merged, r.properties);
    }
    return { type: "record", properties: merged };
  }

  if (nonRecords.length === 1 && records.length === 0) {
    return nonRecords[0];
  }
  return null;
}

function objectToShape(type: Type, ctx: ConvertContext): TypeShape {
  const key = typeKey(type);

  // Cycle: we're already expanding this type on the current path. Collapse
  // to a ref rather than recursing forever.
  if (ctx.seen.has(key)) {
    return refFromType(type, ctx);
  }

  if (ctx.depth >= MAX_DEPTH) {
    return refFromType(type, ctx);
  }

  const nextSeen = new Set(ctx.seen);
  nextSeen.add(key);
  const childCtx: ConvertContext = { ...descend(ctx), seen: nextSeen };

  for (const base of type.isClassOrInterface() ? type.getBaseTypes() : []) {
    recordDeclarationsOf(base.getAliasSymbol() ?? base.getSymbol());
  }
  const symbols = type.getProperties();

  // Dictionary types: an index signature (`{ [key: string]: T }`,
  // `Record<string, T>`) without named properties. The key set is open.
  // If both a string and number index are present (rare: e.g. `Array`-like
  // structural types), prefer the string index since JSON dictionaries are
  // string-keyed on the wire.
  const indexType = type.getStringIndexType() ?? type.getNumberIndexType();
  if (symbols.length === 0 && indexType) {
    const values: TypeShape = typeToShape(indexType, childCtx) ?? {
      type: "unknown",
    };
    return { type: "dictionary", values };
  }

  const properties: Record<string, TypeShape> = {};
  for (const { sym, name } of inStableOrder(symbols, ctx.enclosing)) {
    const propType = propertyTypeOf(sym, ctx.enclosing);
    if (!propType) {
      properties[name] = { type: "unknown" };
      continue;
    }
    const propShape: TypeShape = typeToShape(propType, childCtx) ?? {
      type: "unknown",
    };
    properties[name] = sym.isOptional()
      ? addUndefinedVariant(propShape)
      : propShape;
  }

  // Some "object" types have no enumerable properties AND no index signature
  // (e.g. empty object literal type `{}`, structural types we can't
  // introspect). Emitting an empty record is misleading: it asserts
  // "definitely no fields" when we really mean "we don't know." Surface as a
  // ref in that case.
  if (symbols.length === 0) {
    return refFromType(type, ctx);
  }

  return { type: "record", properties };
}

interface NamedProperty {
  sym: TsSymbol;
  name: string;
  declared: DeclaredAt | null;
}

/** Where a declaration is, spelled the same in every checkout of the project. */
interface DeclaredAt {
  /** The default library's or a dependency's, as opposed to the project's own. */
  library: boolean;
  file: string;
  start: number;
}

/**
 * Properties with their names, in the order they are declared, and by
 * name after those when they have no declaration. The checker's own order
 * is not used: `Pick<T, "b" | "a">`, and any spread or rest of one, lists
 * properties in the order of the key union, which changes between runs.
 */
function inStableOrder(symbols: TsSymbol[], reader: Node): NamedProperty[] {
  return symbols
    .map((sym) => ({
      sym,
      name: stablePropertyName(sym, reader),
      declared: earliestDeclaration(sym),
    }))
    .sort(compareDeclared);
}

/** The earliest, since merged declarations come in the order files were read. */
function earliestDeclaration(sym: TsSymbol): DeclaredAt | null {
  if (isOnlyOnSiblings(sym)) {
    return null;
  }
  let earliest: DeclaredAt | null = null;
  for (const declaration of sym.getDeclarations()) {
    recordWhatDecides(declaration);
    const at = placeOf(declaration);
    if (earliest === null || compareAt(at, earliest) < 0) {
      earliest = at;
    }
  }
  return earliest;
}

/**
 * Whether the checker gave an object literal's type this property because
 * another member of the union has it, as `text` in `{ hole } | { text }`.
 * It makes one such property for each name in the whole program, so the
 * declaration is in whichever file happened to need the name first.
 */
function isOnlyOnSiblings(sym: TsSymbol): boolean {
  const declaration = sym.getValueDeclaration();
  if (
    !sym.isOptional() ||
    declaration === undefined ||
    !Node.isObjectLiteralExpression(declaration.getParent())
  ) {
    return false;
  }
  const type = sym.getTypeAtLocation(declaration);
  return type.isUndefined() || type.isNever();
}

function placeOf(declaration: Node): DeclaredAt {
  return {
    ...declaringFilePlace(declaration.getSourceFile()),
    start: declaration.getStart(),
  };
}

/**
 * Reports the project file a declaration is in, so an edit to the file is
 * an edit to every shape read from it, however far it is by import.
 */
function recordDeclaration(declaration: Node): void {
  const file = declaration.getSourceFile();
  if (!isOutsideProject(file)) {
    recordFileDependency(file.getFilePath());
  }
}

function recordDeclarationsOf(symbol: TsSymbol | undefined): void {
  symbol?.getDeclarations().forEach(recordDeclaration);
}

/**
 * Reports every project file that decides the type of a property. A shape
 * says only that a function is one, so the file it is in is enough there.
 */
function recordWhatDecides(property: Node): void {
  if (isFunctionValued(property)) {
    recordDeclaration(property);
  } else if (!isOutsideProject(property.getSourceFile())) {
    recordTypeOrigins(property);
  }
}

/**
 * A file's place in the order, which has to be the same wherever the
 * checkout and suss's own install are: a `Window` the project augments
 * gets the same member order in a copy under the temp folder. A library
 * file is spelled from inside its package, or by its name when it is in
 * no package. A project file is spelled from its checkout's root, since the
 * copy `check --base` reads takes sibling packages from the working tree.
 */
function declaringFilePlace(file: SourceFile): FilePlace {
  const known = places.get(file.compilerNode);
  if (known !== undefined) {
    return known;
  }
  const full = file.getFilePath();
  const place = isOutsideProject(file)
    ? { library: true, file: placeInNodeModules(full) ?? file.getBaseName() }
    : { library: false, file: pathInProject(full, defaultProjectRoot(full)) };
  places.set(file.compilerNode, place);
  return place;
}

type FilePlace = Omit<DeclaredAt, "start">;

/** One place per file, since finding a checkout's root looks at the disk. */
const places = new WeakMap<object, FilePlace>();

/** The project's declarations come first, since in a library type it augments those are what a reader looks for. */
function compareAt(a: DeclaredAt, b: DeclaredAt): number {
  return (
    Number(a.library) - Number(b.library) ||
    compareText(a.file, b.file) ||
    a.start - b.start
  );
}

function compareDeclared(a: NamedProperty, b: NamedProperty): number {
  if (a.declared === null || b.declared === null) {
    return (
      Number(a.declared === null) - Number(b.declared === null) ||
      compareText(a.name, b.name)
    );
  }
  return compareAt(a.declared, b.declared) || compareText(a.name, b.name);
}

function enumToShape(type: Type, ctx: ConvertContext): TypeShape {
  // If the enum type is a union of its member literal types, unionToShape
  // will already have deduped them. For a single-value enum, walk via
  // unionToShape semantics.
  if (type.isUnion()) {
    return unionToShape(type, ctx) ?? { type: "unknown" };
  }
  // Non-union enum literal: just a literal, already handled above. Defensive.
  return (
    typeToShape(type.getBaseTypeOfLiteralType(), descend(ctx)) ?? {
      type: "unknown",
    }
  );
}

function opaqueNamedRef(type: Type, ctx: ConvertContext): TypeShape | null {
  const symbol = type.getSymbol() ?? type.getAliasSymbol();
  if (!symbol) {
    return null;
  }
  const name = symbol.getName();
  if (!OPAQUE_NAMED_TYPES.has(name)) {
    return null;
  }
  // Include type args for generic containers (Map<K, V>, Promise<T>) so the
  // ref retains the observable type text. Fall back to the bare name if
  // getText() produces noise.
  const text = printedTypeName(type, ctx);
  return { type: "ref", name: text && text.length > 0 ? text : name };
}

/**
 * A `ref` for a named type that every one of its declarations places
 * outside the project, or `null` when the type is one the project wrote and
 * is worth expanding.
 *
 * Anonymous types are expanded whatever file they were written in. The
 * compiler calls a type literal or a mapped type `__type`, so `Partial<T>`
 * and the object type behind a schema builder land here with no name to
 * report, and a `ref` would say less than their fields do.
 */
function outsideProjectRef(type: Type, ctx: ConvertContext): TypeShape | null {
  const symbol = type.getSymbol();
  if (!symbol) {
    return null;
  }
  const name = symbol.getName();
  if (!name || name === "__type" || name === "__object") {
    return null;
  }
  const declarations = symbol.getDeclarations();
  if (declarations.length === 0) {
    return null;
  }
  const outside = declarations.every((d) =>
    isOutsideProject(d.getSourceFile()),
  );
  return outside ? refFromType(type, ctx) : null;
}

/**
 * A name for a type we are not expanding, and where that name was
 * declared.
 *
 * Two modules each declaring a `User` used to produce the same ref, so
 * anything comparing them was comparing spellings. The declaring file
 * is what tells them apart, and it is left off for a name the language
 * or a dependency owns, since those do mean the same thing everywhere.
 */
/**
 * A named type written down once, and named here.
 *
 * A reader following the name finds it in the summary's table, and a
 * type mentioned twenty times costs one expansion rather than twenty.
 * Null when nothing is collecting definitions, or when the type
 * has no name to file it under, and the caller expands as before.
 */
function namedOnce(type: Type, ctx: ConvertContext): TypeShape | null {
  const table = definitionsInProgress();
  if (table === null) {
    return null;
  }
  const named = refFromType(type, ctx);
  if (named.type !== "ref") {
    return null;
  }
  const symbol = type.getAliasSymbol() ?? type.getSymbol();
  const name = symbol?.getName();
  if (name === undefined || name === "__type" || name === "__object") {
    return null;
  }

  const key = definitionKeyFor(type, named.name, ctx.enclosing);
  table.mention({
    key,
    depth: ctx.level,
    // Expanded as though nothing had been read yet, so the definition
    // does not depend on which mention the walk reached first.
    source: definitionSource(() => objectToShape(type, atTop(ctx.enclosing))),
  });
  return { ...named, def: key };
}

/**
 * What a type is, as a key.
 *
 * The name alone is not it. Every instantiation of one generic reports
 * the generic's own name, so `Omit<User, "secret">` and `Omit<Order,
 * "total">` are both `Omit`. The printed type says which is which, and
 * it is read from nowhere so two files spell the same type the same
 * way. The name stays on the front so a person reading the table can
 * still tell what they are looking at.
 */
function definitionKeyFor(type: Type, name: string, reader: Node): string {
  const written = stableTypeText(type, reader);
  return `${name}@${shortHash(written)}`;
}

function shortHash(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 12);
}

function refFromType(type: Type, ctx: ConvertContext): TypeShape {
  const symbol = type.getAliasSymbol() ?? type.getSymbol();
  if (symbol) {
    const written = symbol.getName();
    if (written && written !== "__type" && written !== "__object") {
      recordDeclarationsOf(symbol);
      const declaredIn = declaringFileOf(symbol);
      const name = isModule(symbol)
        ? stableTypeText(type, ctx.enclosing)
        : written;
      return declaredIn === null
        ? { type: "ref", name }
        : { type: "ref", name, from: declaredIn };
    }
  }
  // An anonymous type has no declaration to point at, so its text is
  // the name. That text is read without an enclosing node: what
  // `getText` prints for a name depends on what is in scope where you
  // are standing, and the same type reached from two files has to come
  // out the same.
  return { type: "ref", name: stableTypeText(type, ctx.enclosing) };
}

/**
 * The compiler's default printer expands an alias the enclosing file does
 * not import into its whole structure, so a ref over `Map<string, User>`
 * came out as a screenful of fields. These flags keep the alias name.
 */
const PRINTED_NAME_FLAGS =
  TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  TypeFormatFlags.UseTypeOfFunction |
  TypeFormatFlags.NoTruncation |
  TypeFormatFlags.WriteTypeArgumentsOfSignature;

function printedTypeName(type: Type, ctx: ConvertContext): string {
  return stableTypeText(type, ctx.enclosing, ctx.enclosing, PRINTED_NAME_FLAGS);
}

/** A whole module, whose name to the checker is its absolute path in quotes. */
const isModule = (symbol: TsSymbol): boolean =>
  symbol.getName().startsWith('"');

/**
 * The project file declaring this symbol, or null when nothing in the
 * project does. When several files add to one type, it is the file with the
 * type itself, before any that adds to it in a `declare module` block.
 */
function declaringFileOf(symbol: TsSymbol): string | null {
  const declarations = symbol
    .getDeclarations()
    .filter((declaration) => !isOutsideProject(declaration.getSourceFile()));
  const [first] =
    declarations.length < 2
      ? declarations
      : declarations.sort(
          (a, b) =>
            Number(isInDeclaredModule(a)) - Number(isInDeclaredModule(b)) ||
            compareAt(placeOf(a), placeOf(b)),
        );
  return first?.getSourceFile().getFilePath() ?? null;
}

function isInDeclaredModule(declaration: Node): boolean {
  return declaration
    .getAncestors()
    .some(
      (above) =>
        Node.isModuleDeclaration(above) &&
        above.getDeclarationKind() !== ModuleDeclarationKind.Namespace,
    );
}

function propertyTypeOf(sym: TsSymbol, enclosing: Node): Type | null {
  const decl = sym.getValueDeclaration() ?? sym.getDeclarations()[0];
  if (decl) {
    return sym.getTypeAtLocation(decl);
  }
  try {
    return sym.getTypeAtLocation(enclosing);
  } catch {
    return null;
  }
}

function addUndefinedVariant(shape: TypeShape): TypeShape {
  if (shape.type === "union") {
    if (shape.variants.some((v) => v.type === "undefined")) {
      return shape;
    }
    return {
      type: "union",
      variants: [...shape.variants, { type: "undefined" }],
    };
  }
  if (shape.type === "undefined") {
    return shape;
  }
  return { type: "union", variants: [shape, { type: "undefined" }] };
}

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
  if (deduped.length === 1) {
    return deduped[0];
  }
  return { type: "union", variants: deduped };
}

function descend(ctx: ConvertContext): ConvertContext {
  return { ...ctx, depth: ctx.depth + 1, level: ctx.level + 1 };
}

function withSeen(ctx: ConvertContext, key: string): ConvertContext {
  if (ctx.seen.has(key)) {
    return ctx;
  }
  const seen = new Set(ctx.seen);
  seen.add(key);
  return { ...ctx, seen };
}

/**
 * The key a type is remembered under while it is being expanded, so a
 * type met again further down the same path collapses to a ref.
 */
function typeKey(type: Type): string {
  const symbol = type.getAliasSymbol() ?? type.getSymbol();
  if (symbol) {
    const name = symbol.getName();
    const decls = symbol.getDeclarations();
    if (decls.length > 0) {
      const d = decls[0];
      return `${name}@${d.getSourceFile().getFilePath()}:${d.getStart()}`;
    }
    return `sym:${name}`;
  }
  return `id:${identityOf(type.compilerType)}`;
}

/**
 * The checker makes one object per type, so the object tells two types
 * apart without running the checker's type printer, which is slow.
 */
const typeIdentities = new WeakMap<object, number>();
let typesIdentified = 0;

function identityOf(compilerType: object): number {
  const known = typeIdentities.get(compilerType);
  if (known !== undefined) {
    return known;
  }
  typesIdentified += 1;
  typeIdentities.set(compilerType, typesIdentified);
  return typesIdentified;
}
