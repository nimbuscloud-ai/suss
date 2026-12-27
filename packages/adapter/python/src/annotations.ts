/**
 * Turns a Python annotation into an IR type shape.
 *
 * Nothing here infers anything. A value nobody annotated has no shape at all,
 * and an annotation this module does not recognize comes back as a `ref` by
 * name, which says only what the source called it.
 */

import { createHash } from "node:crypto";

import { truthOf } from "@suss/values";

import {
  children,
  classBases,
  field,
  fields,
  stringLiteralValue,
} from "./ast.js";
import { enumReadingOf } from "./enumMembers.js";
import {
  forItems,
  REQUEST,
  readingSuffix,
  requestRecord,
  responseRecord,
} from "./modelKeys.js";
import { isFromLibrary, modelMemo, readModel } from "./models.js";
import { resolveName, scopeAt } from "./scope.js";
import { kept, oncePerTree } from "./syntaxOnce.js";
import { mayBeAbsent, unionOf } from "./unions.js";
import { evaluatedValue, moduleOf } from "./values/evaluator.js";
import { literalArguments } from "./values/literalType.js";
import { originOf } from "./values/origin.js";

import type { TypeShape, UnsettledKey } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { Origin } from "@suss/values";
import type { ImportedDefinitionLookup } from "./importedDefinitions.js";
import type {
  KeyedRecord,
  ModelReading,
  UnsettledInRecord,
} from "./modelKeys.js";
import type {
  DeclaredField,
  ModelClass,
  ModelMemo,
  ModelSource,
} from "./models.js";
import type { PyModelLibrary } from "./pack.js";
import type { PyNode } from "./parser.js";
import type { Scope } from "./scope.js";
import type { LiteralArgument } from "./values/literalType.js";

/**
 * `definitions` stores each converted class shape once, however many
 * annotations mention it. `scopeMaps` lets a name written inside a
 * referenced class's body resolve as well as one at the annotation, and a
 * class read from another file adds that file's scopes. `importedDefinition`
 * is null when a caller reads one file on its own, and an imported name is
 * then a ref by name and nothing more. Without `facts`, a value written in
 * a class body, such as an enum member's, is read within its own file.
 */
export interface AnnotationContext {
  scopeMaps: Map<number, Scope>[];
  definitions: Map<string, TypeShape | null>;
  importedDefinition: ImportedDefinitionLookup | null;
  facts: Database | undefined;
  /** The alias values being expanded, so `A = B` and `B = A` end rather than recurse. */
  expanding: Set<number>;
  /** The library whose models the types are. Null reads every class as its annotated attributes. */
  models: PyModelLibrary | null;
  /** Which way a model is read, or null outside a route's request and response. */
  reading: ModelReading | null;
  /** The keys that didn't settle, by the definition they're in. */
  unsettled: Map<string, readonly UnsettledInRecord[]>;
  /** The definitions that are one of the library's models. */
  modelDefinitions: Set<string>;
  memo: ReadMemo;
}

/**
 * What reading one class worked out, for the other classes of the same
 * context, which share its bases. It is dropped with the context: a file
 * is charged only for what reading it asks, and an answer taken from
 * another file's reading would go uncharged.
 */
interface ReadMemo {
  bases: Map<number, ClassBase[]>;
  lineages: Map<number, ClassLineage>;
  /** Whether each class is an enum, which reads the same in both directions. */
  enums: Map<number, boolean>;
  /** Where each name in a model comes from. */
  origins: Map<number, Origin | null>;
  models: ModelMemo;
  relationshipMakers: readonly string[] | null;
}

function readMemo(): ReadMemo {
  return {
    bases: new Map(),
    lineages: new Map(),
    enums: new Map(),
    origins: new Map(),
    models: modelMemo(),
    relationshipMakers: null,
  };
}

export function createAnnotationContext(
  scopeFor: Map<number, Scope>,
  importedDefinition: ImportedDefinitionLookup | null = null,
  facts?: Database,
  models: PyModelLibrary | null = null,
): AnnotationContext {
  return {
    scopeMaps: [scopeFor],
    definitions: new Map(),
    importedDefinition,
    facts,
    expanding: new Set(),
    models,
    reading: null,
    unsettled: new Map(),
    modelDefinitions: new Set(),
    memo: readMemo(),
  };
}

/** The same context, reading each model for a request or for a response. */
export function readAs(
  ctx: AnnotationContext,
  reading: ModelReading,
): AnnotationContext {
  return ctx.models === null ? ctx : { ...ctx, reading };
}

/** The same context for the items of a list or the values of a dictionary. */
function readItems(ctx: AnnotationContext): AnnotationContext {
  return ctx.reading === null
    ? ctx
    : { ...ctx, reading: forItems(ctx.reading) };
}

function scopeOfNode(ctx: AnnotationContext, node: PyNode): Scope | undefined {
  for (const scopeFor of ctx.scopeMaps) {
    const scope = scopeFor.get(node.id);
    if (scope !== undefined) {
      return scope;
    }
  }
  // A class that an alias in another file refers to comes without its file's scopes.
  return moduleOf(node).scopeFor.get(node.id);
}

/** The value assigned to a name, in this file or an imported one. */
export interface AliasValue {
  node: PyNode;
  /** Where the value is written, which is where the identifiers inside it resolve. */
  scope: Scope;
  /** The file the value is written in, when the name is imported from another one. */
  file?: string;
}

/**
 * The value behind an annotation written as a bare name that is neither a
 * builtin nor a class: `db: SessionDep` with `SessionDep = Annotated[...]`
 * assigned in this file or imported from another. Null for a class, for a
 * name outside the project, and for one the binder could not resolve.
 */
export function aliasValueOf(
  name: string,
  scope: Scope,
  ctx: Pick<AnnotationContext, "importedDefinition">,
): AliasValue | null {
  const binding = resolveName(scope, name);
  if (binding?.kind === "assignment") {
    return binding.value === null ? null : { node: binding.value, scope };
  }
  if (binding?.kind !== "import" && binding?.kind !== "importFrom") {
    return null;
  }
  const imported = ctx.importedDefinition?.(scope, name) ?? null;
  if (imported === null || imported.node.type === "class_definition") {
    return null;
  }
  return {
    node: imported.node,
    scope: imported.moduleScope,
    file: imported.file,
  };
}

export function collectedDefinitions(
  ctx: AnnotationContext,
): Record<string, TypeShape> | null {
  const out: Record<string, TypeShape> = {};
  let any = false;
  for (const [key, shape] of ctx.definitions) {
    if (shape !== null) {
      out[key] = shape;
      any = true;
    }
  }
  return any ? out : null;
}

const BUILTIN_SCALARS: Record<string, TypeShape> = {
  int: { type: "integer" },
  float: { type: "number" },
  str: { type: "text" },
  bytes: { type: "text" },
  bool: { type: "boolean" },
  Any: { type: "unknown" },
  object: { type: "unknown" },
};

const LIST_NAMES = new Set(["list", "List", "Sequence", "Iterable"]);
const DICT_NAMES = new Set(["dict", "Dict", "Mapping"]);
const TUPLE_NAMES = new Set(["tuple", "Tuple"]);
const SET_NAMES = new Set(["set", "Set", "frozenset", "FrozenSet"]);

/** `scope` is where the annotation is written. Resolving the name there tells a project class apart from an external name. */
export function annotationToShape(
  typeNode: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const inner = typeNode.namedChild(0);
  if (inner === null) {
    return { type: "unknown" };
  }
  return shapeFromExpression(inner, scope, ctx);
}

type ExpressionShaper = (
  node: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
) => TypeShape;

const EXPRESSION_SHAPERS: Record<string, ExpressionShaper> = {
  identifier: (node, scope, ctx) => shapeFromName(node.text, scope, ctx),
  none: () => ({ type: "null" }),
  generic_type: shapeFromGenericNode,
  subscript: shapeFromGenericNode,
  binary_operator: shapeFromBinaryOperator,
  union_type: shapeFromUnionType,
  call: shapeFromCall,
};

/** A type written as a value, as a decorator's keyword writes it. The grammar has no `type` node around it there. */
export function shapeFromExpression(
  node: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const handler = EXPRESSION_SHAPERS[node.type];
  return handler !== undefined
    ? handler(node, scope, ctx)
    : { type: "unknown" };
}

/** What a name written in annotation position reads as. */
export function shapeFromName(
  name: string,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const scalar = BUILTIN_SCALARS[name];
  if (scalar !== undefined) {
    return scalar;
  }
  if (LIST_NAMES.has(name)) {
    return { type: "array", items: { type: "unknown" } };
  }
  if (DICT_NAMES.has(name)) {
    return { type: "dictionary", values: { type: "unknown" } };
  }
  const classNode = projectClassNamed(name, scope, ctx);
  if (classNode !== null) {
    return recordShapeRef(name, classNode, ctx);
  }
  const alias = aliasValueOf(name, scope, ctx);
  if (alias !== null) {
    return shapeFromAliasValue(name, alias, ctx);
  }
  return { type: "ref", name };
}

/**
 * The class a name is bound to when the project defines it, in this file
 * or an imported one. An imported class's file adds its scopes, so names
 * inside its body resolve too.
 */
export function projectClassNamed(
  name: string,
  scope: Scope,
  ctx: Pick<AnnotationContext, "importedDefinition" | "scopeMaps">,
): PyNode | null {
  const binding = resolveName(scope, name);
  if (binding?.kind === "classDef") {
    return binding.node;
  }
  if (binding?.kind !== "import" && binding?.kind !== "importFrom") {
    return null;
  }
  const imported = ctx.importedDefinition?.(scope, name) ?? null;
  if (imported?.node.type !== "class_definition") {
    return null;
  }
  if (!ctx.scopeMaps.includes(imported.scopeFor)) {
    ctx.scopeMaps.push(imported.scopeFor);
  }
  return imported.node;
}

/** `SessionDep = Annotated[Session, ...]` gives a parameter the shape `Session` has; any other value is read as an expression. */
function shapeFromAliasValue(
  name: string,
  alias: AliasValue,
  ctx: AnnotationContext,
): TypeShape {
  if (ctx.expanding.has(alias.node.id)) {
    return { type: "ref", name };
  }
  ctx.expanding.add(alias.node.id);
  try {
    return shapeFromExpression(alias.node, alias.scope, ctx);
  } finally {
    ctx.expanding.delete(alias.node.id);
  }
}

/**
 * The node an annotation writes its class at, past the wrappers that
 * do not change which class it is: the grammar's `type` node, the first
 * argument of an `Annotated` or an `Optional`, the named side of
 * `X | None`, and the outer name of any other generic.
 */
export function annotationTarget(annotation: PyNode): PyNode | null {
  const inner = annotation.type === "type" ? annotation.namedChild(0) : null;
  if (inner !== null) {
    return annotationTarget(inner);
  }
  if (annotation.type === "binary_operator") {
    const named = [field(annotation, "left"), field(annotation, "right")].find(
      (side) => side !== null && side.type !== "none",
    );
    return named === undefined || named === null
      ? null
      : annotationTarget(named);
  }
  if (annotation.type === "generic_type") {
    const outer = annotation.namedChild(0);
    const first = genericTypeArgs(annotation)[0];
    if (
      (outer?.text === "Annotated" || outer?.text === "Optional") &&
      first !== undefined
    ) {
      return annotationTarget(first);
    }
    return outer ?? null;
  }
  return annotation;
}

/** The class an annotation refers to, by the name it is written under, read through a forward reference's quotes. */
export function typeNameOf(annotation: PyNode): string | null {
  const target = annotationTarget(annotation);
  if (target === null) {
    return null;
  }
  return target.type === "identifier"
    ? target.text
    : stringLiteralValue(target);
}

/** The `type` nodes inside the brackets of `Outer[A, B]`. */
export function genericTypeArgs(node: PyNode): PyNode[] {
  const typeParameter = children(node).find(
    (child) => child.type === "type_parameter",
  );
  return children(typeParameter).filter((child) => child.type === "type");
}

/** `Outer[A, B]`, however the grammar parsed the brackets. */
export interface GenericForm {
  node: PyNode;
  base: PyNode | null;
  /** The expressions inside the brackets, with the grammar's `type` wrapper taken off each. */
  args: PyNode[];
}

/**
 * The grammar writes `list[Item]` as a generic type in annotation
 * position, and as a subscript when it is written as a value or through
 * a module, as in `typing.Optional[int]`. Null for any other node.
 */
export function genericFormOf(node: PyNode): GenericForm | null {
  if (node.type === "subscript") {
    return {
      node,
      base: field(node, "value"),
      args: fields(node, "subscript"),
    };
  }
  if (node.type !== "generic_type") {
    return null;
  }
  const args = genericTypeArgs(node).flatMap((arg) => {
    const inner = arg.namedChild(0);
    return inner === null ? [] : [inner];
  });
  return { node, base: node.namedChild(0), args };
}

function shapeFromGenericNode(
  node: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const form = genericFormOf(node);
  return form === null
    ? { type: "unknown" }
    : shapeFromGeneric(form, scope, ctx);
}

type GenericShaper = (
  form: GenericForm,
  scope: Scope,
  ctx: AnnotationContext,
) => TypeShape;

function argumentShape(
  form: GenericForm,
  index: number,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const arg = form.args[index];
  return arg === undefined
    ? { type: "unknown" }
    : shapeFromExpression(arg, scope, ctx);
}

const firstArgument: GenericShaper = (form, scope, ctx) =>
  argumentShape(form, 0, scope, ctx);

const arrayOfFirst: GenericShaper = (form, scope, ctx) => ({
  type: "array",
  items: argumentShape(form, 0, scope, readItems(ctx)),
});

// The key type is dropped here, because the IR's dictionary shape only
// records the value type: `dict[str, int]` and `dict[int, int]` come out
// the same.
const dictionaryOfValues: GenericShaper = (form, scope, ctx) => ({
  type: "dictionary",
  values: argumentShape(
    form,
    form.args.length > 1 ? 1 : 0,
    scope,
    readItems(ctx),
  ),
});

function sharedBy(
  names: ReadonlySet<string>,
  shaper: GenericShaper,
): Record<string, GenericShaper> {
  return Object.fromEntries([...names].map((name) => [name, shaper]));
}

const GENERIC_SHAPERS: Record<string, GenericShaper> = {
  Optional: (form, scope, ctx) => ({
    type: "union",
    variants: [argumentShape(form, 0, scope, ctx), { type: "null" }],
  }),
  Union: (form, scope, ctx) => ({
    type: "union",
    variants: form.args.map((arg) => shapeFromExpression(arg, scope, ctx)),
  }),
  Annotated: firstArgument,
  Literal: literalTypeShape,
  // A TypedDict key's qualifiers; whether the key may be left out is read apart.
  Required: firstArgument,
  NotRequired: firstArgument,
  ReadOnly: firstArgument,
  ...sharedBy(LIST_NAMES, arrayOfFirst),
  ...sharedBy(DICT_NAMES, dictionaryOfValues),
  ...sharedBy(TUPLE_NAMES, tupleShape),
  ...sharedBy(SET_NAMES, arrayOfFirst),
};

/** A generic the table does not know stays a ref by the name the source wrote. */
function shapeFromGeneric(
  form: GenericForm,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const name = genericName(form.base);
  const shaper = name === null ? undefined : GENERIC_SHAPERS[name];
  if (shaper !== undefined) {
    return shaper(form, scope, ctx);
  }
  const written =
    form.base?.type === "identifier" ? form.base.text : form.node.text;
  return { type: "ref", name: written };
}

/**
 * `tuple[int, str]` is an int followed by a str, which JSON writes as an
 * array of either, and `tuple[int, ...]` is any number of ints.
 */
function tupleShape(
  form: GenericForm,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const [, second] = form.args;
  const items =
    form.args.length === 2 && second?.type === "ellipsis"
      ? form.args.slice(0, 1)
      : form.args;
  const itemContext = readItems(ctx);
  return {
    type: "array",
    items: unionOf(
      items.map((arg) => shapeFromExpression(arg, scope, itemContext)),
    ),
  };
}

/** `UserId = NewType("UserId", int)` makes a type that is `int` at run time. */
function shapeFromCall(
  node: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const positional = children(field(node, "arguments")).filter(
    (argument) => argument.type !== "keyword_argument",
  );
  const wrapped = positional[1];
  return genericName(field(node, "function")) === "NewType" &&
    wrapped !== undefined
    ? shapeFromExpression(wrapped, scope, ctx)
    : { type: "unknown" };
}

/** `Literal["a", 1]` is the union of the values it lists. */
function literalTypeShape(
  form: GenericForm,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const listed = literalArguments(form.node);
  return listed === null
    ? { type: "unknown" }
    : unionOf(listed.map((each) => literalArgumentShape(each, scope, ctx)));
}

function literalArgumentShape(
  argument: LiteralArgument,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  if (argument.kind === "written") {
    return argument.value === null
      ? { type: "null" }
      : { type: "literal", value: argument.value };
  }
  return argument.node.type === "attribute"
    ? enumMemberShape(argument.node, scope, ctx)
    : shapeFromExpression(argument.node, scope, ctx);
}

/** `ParcelStatus.sent` inside a `Literal`, read as the value that member serializes to. */
function enumMemberShape(
  node: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const owner = field(node, "object");
  const member = field(node, "attribute");
  const cls =
    owner?.type === "identifier"
      ? projectClassNamed(owner.text, scope, ctx)
      : null;
  const reading =
    cls === null ? null : enumReadingOf(lineageOf(cls, ctx), ctx.facts);
  if (reading === null || member === null) {
    return { type: "unknown" };
  }
  if (reading.members === null) {
    return reading.fallback;
  }
  return reading.members.get(member.text) ?? { type: "unknown" };
}

/** The modules whose generics the table reads when an annotation writes one through the module. */
export const TYPING_MODULES: ReadonlySet<string> = new Set([
  "typing",
  "typing_extensions",
  "collections.abc",
]);

/** The outer name of a generic, through `typing.` or whatever name the file imported the module as. */
export function genericName(base: PyNode | null): string | null {
  if (base?.type === "identifier") {
    return base.text;
  }
  if (base?.type !== "attribute") {
    return null;
  }
  const origin = originOf(base, moduleOf(base));
  return origin !== null && TYPING_MODULES.has(origin.module)
    ? origin.name
    : null;
}

/** PEP 604 `X | Y` written directly in an annotation, e.g. `int | None`. */
function shapeFromBinaryOperator(
  node: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const operator = field(node, "operator");
  const left = field(node, "left");
  const right = field(node, "right");
  if (operator?.text !== "|" || left === null || right === null) {
    return { type: "unknown" };
  }
  return {
    type: "union",
    variants: [
      shapeFromExpression(left, scope, ctx),
      shapeFromExpression(right, scope, ctx),
    ],
  };
}

/**
 * `list[int] | None`. The grammar parses a union with a generic on either
 * side as a union of two types rather than as an operator, since a
 * generic is a type and not an expression.
 */
function shapeFromUnionType(
  node: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  return {
    type: "union",
    variants: children(node)
      .filter((side) => side.type === "type")
      .map((side) => annotationToShape(side, scope, ctx)),
  };
}

/**
 * Keyed `${name}@${hash}`, following the TypeScript adapter, so two classes
 * with the same name don't collide. A class read for a request or a
 * response is keyed by which, since a model in it differs between them. An
 * enum reads the same both ways.
 */
function definitionKey(
  name: string,
  classNode: PyNode,
  ctx: AnnotationContext,
): string {
  const key = `${name}@${hashOf(classNode)}`;
  if (ctx.reading === null) {
    return key;
  }
  const isEnum = kept(
    ctx.memo.enums,
    classNode.id,
    () => enumReadingOf(lineageOf(classNode, ctx), ctx.facts) !== null,
  );
  return isEnum ? key : `${key}${readingSuffix(ctx.reading)}`;
}

function recordShapeRef(
  name: string,
  classNode: PyNode,
  ctx: AnnotationContext,
): TypeShape {
  const key = definitionKey(name, classNode, ctx);
  const ref: TypeShape = { type: "ref", name, def: key };
  if (ctx.definitions.has(key)) {
    return ref;
  }
  // The key is reserved before expanding the body, so a model that refers to
  // itself finds its own key already there and stops instead of recursing
  // forever.
  ctx.definitions.set(key, null);
  ctx.definitions.set(key, classDefinition(classNode, key, ctx));
  return ref;
}

/** An enum class is the values its members serialize to, a library's model is what it says it is, and any other class is a record of its fields. */
function classDefinition(
  classNode: PyNode,
  key: string,
  ctx: AnnotationContext,
): TypeShape {
  const lineage = lineageOf(classNode, ctx);
  const isEnum = ctx.memo.enums.get(classNode.id) !== false;
  const enumReading = isEnum ? enumReadingOf(lineage, ctx.facts) : null;
  if (enumReading !== null) {
    return enumReading.shape;
  }
  const source = modelSource(ctx);
  const model = source === null ? null : readModel(classNode, source);
  if (model !== null && ctx.reading !== null) {
    ctx.modelDefinitions.add(key);
    const { shape, unsettled } = modelDefinition(model, ctx.reading, ctx);
    if (unsettled.length > 0) {
      ctx.unsettled.set(key, unsettled);
    }
    return shape;
  }
  const fields: FieldReading = lineage.outside.some(isTypedDict)
    ? "typedDict"
    : "annotated";
  return {
    type: "record",
    properties: classFields(classNode, ctx, new Set(), fields),
  };
}

/** A model in one direction. One whose body is a single value is that value. */
function modelDefinition(
  model: ModelClass,
  reading: ModelReading,
  ctx: AnnotationContext,
): KeyedRecord {
  const read = (type: PyNode, as: ModelReading): TypeShape => {
    const scope = scopeAt(type, moduleOf(type));
    const directed = { ...ctx, reading: as };
    return type.type === "type"
      ? annotationToShape(type, scope, directed)
      : shapeFromExpression(type, scope, directed);
  };
  if (model.root !== null) {
    return { shape: read(model.root, reading), unsettled: [] };
  }
  return reading.direction === "accepted"
    ? requestRecord(model, read)
    : responseRecord(model, reading, read, ctx.facts);
}

/** What reading a model asks of this module, or null where a class is only its attributes. */
function modelSource(ctx: AnnotationContext): ModelSource | null {
  const { memo, models } = ctx;
  if (models === null || ctx.reading === null) {
    return null;
  }
  const scopeOf = (node: PyNode): Scope => scopeAt(node, moduleOf(node));
  memo.relationshipMakers ??= (
    ctx.facts?.facts("associationConstructor") ?? []
  ).map(([module, name]) => `${module}.${name}`);
  return {
    library: models,
    facts: ctx.facts,
    memo: memo.models,
    relationshipMakers: memo.relationshipMakers,
    lineageOf: (cls) => lineageOf(cls, ctx),
    projectBases: (cls) =>
      basesOf(cls, ctx).flatMap((base) =>
        "project" in base ? [base.project] : [],
      ),
    classNamed: (name) => projectClassNamed(name.text, scopeOf(name), ctx),
    originOf: (node) =>
      kept(memo.origins, node.id, () => {
        const written = originOf(node, moduleOf(node));
        return written !== null && isFromLibrary(written, models)
          ? written
          : outsideOrigin(node, scopeOf(node), ctx);
      }),
    declaredFields: (cls) => {
      const body = field(cls, "body");
      return body === null ? [] : declaredFields(body);
    },
    annotatedWith: (annotation) =>
      annotatedWith(annotation, scopeOf(annotation), ctx),
  };
}

/** `Field(...)` in `Annotated[str, Field(...)]`, written in place or behind an alias of it. */
function annotatedWith(
  annotation: PyNode,
  scope: Scope,
  ctx: AnnotationContext,
): PyNode[] {
  const written =
    annotation.type === "type" ? annotation.namedChild(0) : annotation;
  if (written?.type === "identifier") {
    const alias = aliasValueOf(written.text, scope, ctx);
    return alias === null || alias.node.type === "identifier"
      ? []
      : annotatedWith(alias.node, alias.scope, ctx);
  }
  const form = written === null ? null : genericFormOf(written);
  return form !== null && genericName(form.base) === "Annotated"
    ? form.args.slice(1)
    : [];
}

/** How far into an annotation the search for a call goes. `Optional[Annotated[T, Query()]]` needs seven, and the rest is headroom. */
const MAX_ANNOTATION_DEPTH = 12;

/**
 * The first call in an annotation that `isOne` accepts, `Depends(f)` in
 * `Annotated[User, Depends(f)]`. A name for an annotation written
 * elsewhere, `db: SessionDep`, is read in the scope it's written in.
 */
export function callInAnnotation(
  annotation: PyNode | null,
  isOne: (call: PyNode) => boolean,
  where: {
    scope: Scope;
    ctx: Pick<AnnotationContext, "importedDefinition">;
  },
): PyNode | null {
  const followed = new Set<number>();
  const inside = (
    node: PyNode | null,
    scope: Scope,
    depth: number,
  ): PyNode | null => {
    if (node === null || depth > MAX_ANNOTATION_DEPTH) {
      return null;
    }
    if (node.type === "call" && isOne(node)) {
      return node;
    }
    if (node.type === "identifier" && !followed.has(node.id)) {
      followed.add(node.id);
      const alias = aliasValueOf(node.text, scope, where.ctx);
      const found = alias === null ? null : inside(alias.node, alias.scope, 0);
      if (found !== null) {
        return found;
      }
    }
    for (const child of children(node)) {
      const found = inside(child, scope, depth + 1);
      if (found !== null) {
        return found;
      }
    }
    return null;
  };
  return inside(annotation, where.scope, 0);
}

/** The same context reading a request, with the definitions it collects apart from the summary's own. */
export function requestContextApart(ctx: AnnotationContext): AnnotationContext {
  return {
    ...ctx,
    reading: REQUEST,
    definitions: new Map(),
    unsettled: new Map(),
    modelDefinitions: new Set(),
  };
}

/** A type read as what a request is validated against, with the definitions apart from the summary's own. */
export function readForValidation(
  ctx: AnnotationContext,
  read: (ctx: AnnotationContext) => TypeShape | null,
): { shape: TypeShape; definitions: Record<string, TypeShape> } {
  const apart = requestContextApart(ctx);
  const shape = read(apart) ?? { type: "unknown" };
  return { shape, definitions: collectedDefinitions(apart) ?? {} };
}

/** Whether a type is one of the library's models, or a list, a union or a dictionary of one. */
export function reachesModel(
  shape: TypeShape,
  ctx: AnnotationContext,
): boolean {
  if (shape.type === "ref") {
    return shape.def !== undefined && ctx.modelDefinitions.has(shape.def);
  }
  if (shape.type === "array") {
    return reachesModel(shape.items, ctx);
  }
  if (shape.type === "dictionary") {
    return reachesModel(shape.values, ctx);
  }
  return (
    shape.type === "union" &&
    shape.variants.some((variant) => reachesModel(variant, ctx))
  );
}

/** Every key the reading could not settle, with the definition each is in. */
export function collectedUnsettled(ctx: AnnotationContext): UnsettledKey[] {
  return [...ctx.unsettled].flatMap(([definition, keys]) =>
    keys.map((each) => ({ definition, ...each })),
  );
}

const TYPING_SOURCES = new Set(["typing", "typing_extensions"]);

function isTypedDict(origin: Origin | null): boolean {
  return (
    origin !== null &&
    TYPING_SOURCES.has(origin.module) &&
    origin.name === "TypedDict"
  );
}

/**
 * A class and the project classes it extends, depth first and each once,
 * with each base outside the project that any of them lists, in the order
 * Python looks through them. A base outside the project is known by where
 * the file imported it from, so a project class that happens to be called
 * `Enum` is not the stdlib one.
 */
export interface ClassLineage {
  classes: PyNode[];
  /** Null for a base the file's imports do not account for. */
  outside: (Origin | null)[];
}

/** What a class statement lists beside its bases, which makes none of them. */
const NOT_A_BASE = new Set(["keyword_argument", "dictionary_splat", "comment"]);

function lineageOf(classNode: PyNode, ctx: AnnotationContext): ClassLineage {
  return kept(ctx.memo.lineages, classNode.id, () =>
    readLineage(classNode, ctx),
  );
}

function readLineage(classNode: PyNode, ctx: AnnotationContext): ClassLineage {
  const lineage: ClassLineage = { classes: [], outside: [] };
  const visited = new Set<number>();
  const visit = (cls: PyNode): void => {
    if (visited.has(cls.id)) {
      return;
    }
    visited.add(cls.id);
    lineage.classes.push(cls);
    for (const base of basesOf(cls, ctx)) {
      if ("project" in base) {
        visit(base.project);
        continue;
      }
      lineage.outside.push(base.outside);
    }
  };
  visit(classNode);
  return lineage;
}

/** One base a class lists: a class of the project's, or where one outside it comes from. */
type ClassBase = { project: PyNode } | { outside: Origin | null };

function basesOf(cls: PyNode, ctx: AnnotationContext): ClassBase[] {
  return kept(ctx.memo.bases, cls.id, () => {
    const classScope = scopeOfNode(ctx, cls);
    return listedBases(cls).map((base): ClassBase => {
      const project =
        base.type === "identifier" && classScope !== undefined
          ? projectClassNamed(base.text, classScope, ctx)
          : null;
      return project === null
        ? { outside: outsideOrigin(base, classScope, ctx) }
        : { project };
    });
  });
}

const listedBases = oncePerTree((cls) =>
  classBases(cls).filter((base) => !NOT_A_BASE.has(base.type)),
);

/** Where a base the project does not define comes from, past a project module that only re-exports it. */
function outsideOrigin(
  base: PyNode,
  classScope: Scope | undefined,
  ctx: AnnotationContext,
): Origin | null {
  const followed =
    base.type === "identifier" && classScope !== undefined
      ? ctx.importedDefinition?.outsideOrigin?.(classScope, base.text)
      : null;
  return followed ?? originOf(base, moduleOf(base));
}

/**
 * The fields a class declares, after the ones each project base class
 * declares, since a Pydantic model or a dataclass has its bases' fields
 * too. A later declaration of a name wins, as it does at runtime.
 */
function classFields(
  classNode: PyNode,
  ctx: AnnotationContext,
  visiting: Set<number>,
  fields: FieldReading,
): Record<string, TypeShape> {
  const bodyNode = field(classNode, "body");
  const classScope = scopeOfNode(ctx, classNode);
  if (
    bodyNode === null ||
    classScope === undefined ||
    visiting.has(classNode.id)
  ) {
    return {};
  }
  visiting.add(classNode.id);
  const inherited = baseClassNames(classNode).flatMap((name) => {
    const base = projectClassNamed(name, classScope, ctx);
    return base === null ? [] : [classFields(base, ctx, visiting, fields)];
  });
  const ownFields = OWN_FIELDS[fields];
  return Object.assign(
    {},
    ...inherited.reverse(),
    ownFields(classNode, bodyNode, classScope, ctx),
  );
}

/** How a class's own body gives its fields: as annotated assignments, or as TypedDict keys that may be left out. */
type FieldReading = "annotated" | "typedDict";

/** The fields one class's own body declares, before its bases' are added. */
type OwnFields = (
  classNode: PyNode,
  bodyNode: PyNode,
  classScope: Scope,
  ctx: AnnotationContext,
) => Record<string, TypeShape>;

const OWN_FIELDS: Record<FieldReading, OwnFields> = {
  annotated: annotatedFields,
  typedDict: typedDictKeys,
};

function annotatedFields(
  _classNode: PyNode,
  bodyNode: PyNode,
  classScope: Scope,
  ctx: AnnotationContext,
): Record<string, TypeShape> {
  const own = recordShapeOf(bodyNode, classScope, ctx);
  return own.type === "record" ? own.properties : {};
}

/**
 * A TypedDict key may be left out when its class says `total=False`, and
 * `Required[...]` or `NotRequired[...]` on the key overrides that. Each
 * class applies its own `total` to the keys it declares, so a base's keys
 * keep the base's.
 */
function typedDictKeys(
  classNode: PyNode,
  bodyNode: PyNode,
  classScope: Scope,
  ctx: AnnotationContext,
): Record<string, TypeShape> {
  const total = isTotal(classNode, ctx.facts);
  const keys: Record<string, TypeShape> = {};
  for (const { name, typeNode } of declaredFields(bodyNode)) {
    const shape = annotationToShape(typeNode, classScope, ctx);
    keys[name] =
      (statedRequired(typeNode) ?? total) ? shape : mayBeAbsent(shape);
  }
  return keys;
}

/** `total` is true unless the class statement sets it; a value that does not settle may be false. */
function isTotal(classNode: PyNode, facts: Database | undefined): boolean {
  const keyword = classBases(classNode).find(
    (base) =>
      base.type === "keyword_argument" && field(base, "name")?.text === "total",
  );
  const value = keyword === undefined ? null : field(keyword, "value");
  return value === null || truthOf(evaluatedValue(value, facts)) === true;
}

/** What `Required[...]` or `NotRequired[...]` says about a key, past `Annotated` and `ReadOnly`; null when the key says neither. */
function statedRequired(annotation: PyNode): boolean | null {
  const expression =
    annotation.type === "type" ? annotation.namedChild(0) : annotation;
  const form = expression === null ? null : genericFormOf(expression);
  const name = form === null ? null : genericName(form.base);
  const [first] = form?.args ?? [];
  if (name === "Required" || name === "NotRequired") {
    return name === "Required";
  }
  const wraps = name === "Annotated" || name === "ReadOnly";
  return wraps && first !== undefined ? statedRequired(first) : null;
}

/**
 * The bases a class statement lists by a plain name, first to last. A
 * keyword such as `metaclass=` gives no fields, and neither does
 * `Generic[T]`, since `Generic` is not a class of the project's own.
 */
function baseClassNames(classNode: PyNode): string[] {
  return classBases(classNode).flatMap((child) =>
    child.type === "identifier" ? [child.text] : [],
  );
}

/** Only annotated assignments become fields, which is also all Pydantic counts as model fields. */
export function recordShapeOf(
  bodyNode: PyNode,
  classScope: Scope,
  ctx: AnnotationContext,
): TypeShape {
  const properties: Record<string, TypeShape> = {};
  for (const { name, typeNode } of declaredFields(bodyNode)) {
    properties[name] = annotationToShape(typeNode, classScope, ctx);
  }
  return { type: "record", properties };
}

/** Each annotated assignment in a class body, with its annotation and what it assigns. */
const declaredFields = oncePerTree(readDeclaredFields);

function readDeclaredFields(bodyNode: PyNode): DeclaredField[] {
  const found: DeclaredField[] = [];
  for (const stmt of children(bodyNode)) {
    if (stmt === null || stmt.type !== "expression_statement") {
      continue;
    }
    const assignment = children(stmt).find(
      (child) => child.type === "assignment",
    );
    if (assignment === undefined || assignment === null) {
      continue;
    }
    const left = field(assignment, "left");
    const typeNode = field(assignment, "type");
    if (left === null || left.type !== "identifier" || typeNode === null) {
      continue;
    }
    // A `ClassVar` belongs to the class, and no instance serializes it.
    if (typeNameOf(typeNode) === "ClassVar") {
      continue;
    }
    found.push({
      name: left.text,
      typeNode,
      value: field(assignment, "right"),
    });
  }
  return found;
}

const hashOf = oncePerTree((node) =>
  createHash("sha1").update(node.text).digest("hex").slice(0, 12),
);
