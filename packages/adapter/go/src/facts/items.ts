/**
 * The items a Go package declares, and the facts about each: functions
 * and methods with their parameters, named types with their fields and
 * methods, and the variables and constants written at package level.
 *
 * Files with different build constraints, such as `open_unix.go` and
 * `open_windows.go`, can each declare a name. Every declaration stays a
 * candidate, so a read of the name reaches each of them. A struct field
 * states its declared type as `instanceOf`, so a method read off the
 * field finds the type's method, and an embedded type is a base the
 * struct `extends`, since Go promotes its fields and methods.
 */

import { SELF_AS_INSTANCE_NAME } from "@suss/resolution";

import { standardLibraryMethodsOf } from "../standardLibrary.js";
import { runsWhereWritten } from "./functionLiterals.js";
import {
  BLANK,
  baseOfType,
  enclosingFunction,
  enclosingScope,
  GIVEN_BY_CALLER,
  importedPackageOf,
  nameKey,
  nilOfType,
  nodeKey,
  specValueAt,
  startingNil,
  typedSpecsOf,
  typeKeyOf,
  typeObjectKeyOf,
} from "./names.js";

import type { Database } from "@suss/datalog";
import type { GoNode } from "../parser.js";
import type {
  DeclaringSides,
  GoFactContext,
  GoFileNames,
  GoPackageNames,
  NameWrites,
  SpecEntry,
} from "./names.js";

export type PackageItemKind =
  | "function"
  | "type"
  | "alias"
  | "variable"
  | "constant";

export interface PackageDeclaration {
  readonly name: string;
  readonly kind: PackageItemKind;
  /** The function, the type spec or alias, or the identifier a var or const spec declares. */
  readonly node: GoNode;
  /** The file it is written in. */
  readonly file: string;
  readonly inTests: boolean;
  /** For a var or a const, the spec that declares it and the name's position there. */
  readonly spec: { readonly entry: SpecEntry; readonly index: number } | null;
  /**
   * For a var or a const, its declared type, which a const without one
   * takes from the spec before it. For an alias, the type it is another
   * name for.
   */
  readonly type: GoNode | null;
}

export interface PackageMethod {
  readonly node: GoNode;
  readonly file: string;
  readonly inTests: boolean;
}

/** What a package declares at its top level, over all of its files. */
export interface PackageItems {
  readonly declarations: ReadonlyMap<string, readonly PackageDeclaration[]>;
  readonly methods: readonly PackageMethod[];
}

/** One file, as the item reader needs it. */
export interface ItemFile {
  readonly path: string;
  readonly root: GoNode;
  readonly inTests: boolean;
}

/** `init` can be declared in every file and is never read by name. */
const NEVER_READ = new Set(["init", BLANK]);

/** What each kind of top-level declaration declares. A method is left out, since it is a member of its receiver's type. */
const DECLARATION_READERS: Record<
  string,
  (node: GoNode, file: ItemFile) => PackageDeclaration[]
> = {
  function_declaration: (fn, file) => {
    const name = fn.childForFieldName("name");
    return name === null
      ? []
      : [declarationOf(file, name.text, "function", fn)];
  },
  type_declaration: (declaration, file) =>
    declaration.namedChildren.flatMap((spec) => {
      const name = spec.childForFieldName("name");
      const alias = spec.type === "type_alias";
      if (name === null) {
        return [];
      }
      return [
        {
          ...declarationOf(file, name.text, alias ? "alias" : "type", spec),
          type: alias ? spec.childForFieldName("type") : null,
        },
      ];
    }),
  var_declaration: (declaration, file) =>
    specDeclarations(declaration, "variable", file),
  const_declaration: (declaration, file) =>
    specDeclarations(declaration, "constant", file),
};

function declarationOf(
  file: ItemFile,
  name: string,
  kind: PackageItemKind,
  node: GoNode,
): PackageDeclaration {
  return {
    name,
    kind,
    node,
    file: file.path,
    inTests: file.inTests,
    spec: null,
    type: null,
  };
}

/** The names a group of var or const specs declares, with the spec and the type each is written with. */
function specDeclarations(
  declaration: GoNode,
  kind: "variable" | "constant",
  file: ItemFile,
): PackageDeclaration[] {
  return typedSpecsOf(declaration).flatMap((entry) =>
    entry.spec.childrenForFieldName("name").map((name, index) => ({
      ...declarationOf(file, name.text, kind, name),
      spec: { entry, index },
      type: entry.type,
    })),
  );
}

/** Every top-level declaration of a package's files, by name, in the order the files are read. */
export function packageItemsOf(files: readonly ItemFile[]): PackageItems {
  const declarations = new Map<string, PackageDeclaration[]>();
  const methods: PackageMethod[] = [];
  for (const file of files) {
    for (const node of file.root.namedChildren) {
      if (node.type === "method_declaration") {
        methods.push({ node, file: file.path, inTests: file.inTests });
        continue;
      }

      const declared = DECLARATION_READERS[node.type]?.(node, file) ?? [];
      for (const declaration of declared) {
        if (NEVER_READ.has(declaration.name)) {
          continue;
        }
        const named = declarations.get(declaration.name) ?? [];
        named.push(declaration);
        declarations.set(declaration.name, named);
      }
    }
  }
  return { declarations, methods };
}

/** Which sides declare each name, for the scope a file reads names from. */
export function declaringSidesOf(
  items: PackageItems,
): Map<string, DeclaringSides> {
  const sides = new Map<string, DeclaringSides>();
  for (const [name, declared] of items.declarations) {
    sides.set(name, {
      production: declared.some((one) => !one.inTests),
      tests: declared.some((one) => one.inTests),
    });
  }
  return sides;
}

/** Each name a package declares as one of `kinds`. */
export function declaredAsOneOf(
  items: PackageItems,
  kinds: readonly PackageItemKind[],
): Set<string> {
  const found = new Set<string>();
  for (const [name, declared] of items.declarations) {
    if (declared.some((one) => kinds.includes(one.kind))) {
      found.add(name);
    }
  }
  return found;
}

/** The types a package declares as a function's, and the ones it declares as one of those. */
export function functionTypesOf(items: PackageItems): Set<string> {
  const writtenAs = [...items.declarations].flatMap(([name, declared]) =>
    declared
      .filter(({ kind }) => kind === "type" || kind === "alias")
      .map(({ node }) => ({ name, type: node.childForFieldName("type") })),
  );
  const found = new Set<string>();
  for (let known = -1; known !== found.size; ) {
    known = found.size;
    for (const { name, type } of writtenAs) {
      const isFunction =
        type?.type === "function_type" ||
        (type?.type === "type_identifier" && found.has(type.text));
      if (isFunction) {
        found.add(name);
      }
    }
  }
  return found;
}

/** A package with its items, as the emitter reads it. */
export interface ItemScope extends GoPackageNames {
  readonly items: PackageItems;
}

/** The kinds whose export is the declaration itself, so a reader of the export finds the function or the type. */
const EXPORTED_AS_DECLARED: ReadonlySet<PackageItemKind> = new Set([
  "function",
  "type",
]);

/**
 * The facts about a package's own names. Each declaration writes the
 * name's package key, and its key in the test view as well when test
 * code declares the name too, so a test file sees every declaration and
 * production code sees none from test code. A function or a type is
 * exported as itself, and any other name as its key, whose writes say
 * what it has.
 */
export function emitPackageItems(
  db: Database,
  scope: ItemScope,
  files: ReadonlyMap<string, GoFileNames>,
  writes: NameWrites,
): void {
  if (scope.testView !== null) {
    db.add("reExportsAll", [scope.testView, scope.key]);
  }

  for (const declared of scope.items.declarations.values()) {
    const viewed =
      scope.testView !== null && declared.some((one) => one.inTests);
    for (const declaration of declared) {
      const file = files.get(declaration.file);
      const own = declaration.inTests && viewed ? scope.testView : scope.key;
      const modules =
        own === scope.key && viewed ? [own, scope.testView] : [own];
      for (const module of modules) {
        if (module !== null && file !== undefined) {
          emitDeclaration(db, file, module, declaration, writes);
        }
      }
    }
  }
  emitMethodOwners(db, scope, files);
}

function emitDeclaration(
  db: Database,
  file: GoFileNames,
  module: string,
  declaration: PackageDeclaration,
  writes: NameWrites,
): void {
  const key = nameKey(module, declaration.name);
  const value = DECLARED_VALUES[declaration.kind](db, file, declaration);
  const spec = declaration.spec?.entry ?? null;
  writes.declare(key, declaration.name, {
    value,
    startsNil: spec === null ? null : startingNil(file, spec),
    at: declaration.node,
  });
  const exported = EXPORTED_AS_DECLARED.has(declaration.kind) ? value : key;
  db.add("exportsAs", [module, declaration.name, exported ?? key]);
  const typeKey =
    declaration.kind === "alias" || declaration.type === null
      ? null
      : typeKeyOf(file, declaration.type);
  if (typeKey !== null) {
    db.add("instanceOf", [key, typeKey]);
  }
}

/** The key of what a declaration gives its name, or null when it writes no value of its own. */
const DECLARED_VALUES: Record<
  PackageItemKind,
  (
    db: Database,
    file: GoFileNames,
    declaration: PackageDeclaration,
  ) => string | null
> = {
  function: (_db, file, declaration) => nodeKey(file.path, declaration.node),
  type: (_db, file, declaration) => nodeKey(file.path, declaration.node),
  alias: (_db, file, declaration) =>
    declaration.type === null ? null : typeKeyOf(file, declaration.type),
  variable: valueOfSpec,
  constant: valueOfSpec,
};

function valueOfSpec(
  db: Database,
  file: GoFileNames,
  declaration: PackageDeclaration,
): string | null {
  const spec = declaration.spec;
  return spec === null
    ? null
    : (specValueAt(db, file, spec.entry, spec.index)?.key ?? null);
}

/** The name a receiver's type is written with, `Server` in `(s *Server)` and in `(l List[T])`. */
export function receiverTypeName(method: GoNode): string | null {
  const type =
    method
      .childForFieldName("receiver")
      ?.namedChildren[0]?.childForFieldName("type") ?? null;
  const base = type === null ? null : baseOfType(type);
  const named =
    base?.type === "generic_type" ? base.childForFieldName("type") : base;
  return named?.type === "type_identifier" ? named.text : null;
}

/**
 * Each method is a member of every type spec its receiver's name has,
 * whichever file of the package declares the type. A method in test code
 * is a member too, since Go lets only test code call it.
 */
function emitMethodOwners(
  db: Database,
  scope: ItemScope,
  files: ReadonlyMap<string, GoFileNames>,
): void {
  for (const method of scope.items.methods) {
    const typeName = receiverTypeName(method.node) ?? "";
    const name = method.node.childForFieldName("name")?.text ?? "";
    const methodKey = nodeKey(method.file, method.node);
    const owners = (scope.items.declarations.get(typeName) ?? []).filter(
      (declaration) =>
        declaration.kind === "type" && (method.inTests || !declaration.inTests),
    );
    for (const owner of owners) {
      if (files.has(owner.file)) {
        db.add("holdsProperty", [
          nodeKey(owner.file, owner.node),
          name,
          methodKey,
        ]);
      }
    }
  }
}

/**
 * A function's own facts: what it is, its receiver, its parameters by
 * position and by name with their declared types, and the function it is
 * written in, for a function literal. A parameter is keyed on the function.
 */
export function emitFunctionFacts(ctx: GoFactContext, fn: GoNode): void {
  const { db, file } = ctx;
  const fnKey = nodeKey(file.path, fn);
  db.add("func", [fnKey]);
  const outer = enclosingFunction(fn);
  if (outer !== null) {
    db.add("containsFn", [nodeKey(file.path, outer), fnKey]);
    if (runsWhereWritten(file, fn)) {
      db.add("inlineFn", [fnKey]);
    }
  }

  // `func Sum(xs []byte) uint32`, written in assembly or linked in.
  if (fn.childForFieldName("body") === null) {
    db.add("noBody", [fnKey]);
  }

  emitReceiver(ctx, fn, fnKey);
  const list = fn.childForFieldName("parameters");
  let position = 0;
  for (const parameter of parameterDeclarations(list)) {
    const names = parameter.childrenForFieldName("name");
    const variadic = parameter.type === "variadic_parameter_declaration";
    for (const name of names) {
      emitParameter(
        ctx,
        fn,
        fnKey,
        parameter,
        name,
        variadic ? null : position,
      );
      position += 1;
    }
    position += names.length === 0 ? 1 : 0;
  }

  if (file.inTests && position > 0) {
    db.add("functionInTests", [fnKey]);
  }
  if (fn.type === "method_declaration") {
    emitParameterCount(ctx, fnKey, list);
  }
  emitNamedResults(ctx, fn, fnKey);
  emitDeclaredResults(ctx, fn, fnKey, fnKey);
}

/** The node types a parameter list declares parameters with. A comment between them declares none. */
const PARAMETER_DECLARATIONS: ReadonlySet<string> = new Set([
  "parameter_declaration",
  "variadic_parameter_declaration",
]);

export function parameterDeclarations(list: GoNode | null): GoNode[] {
  return (list?.namedChildren ?? []).filter((one) =>
    PARAMETER_DECLARATIONS.has(one.type),
  );
}

/**
 * How many parameters a method takes, for telling which interfaces a
 * type's methods satisfy: one per name, and one for a type written
 * with no name, `Find(int)`, or a variadic one.
 */
function emitParameterCount(
  ctx: GoFactContext,
  methodKey: string,
  list: GoNode | null,
): void {
  const count = parameterDeclarations(list).reduce(
    (sum, declaration) =>
      sum + Math.max(1, declaration.childrenForFieldName("name").length),
    0,
  );
  ctx.db.add("paramCount", [methodKey, String(count)]);
}

/**
 * What a function's or an interface method's result types say a call to
 * it gives back, whatever its body returns. One result is the type. Two
 * or more are an object that has each result's declaration under its
 * position, with the result's type, so `u, err := f()` reads position 0
 * off it. A named result is keyed the way the body reads it, under
 * `bodyKey`; an interface method has no body and passes null.
 */
function emitDeclaredResults(
  ctx: GoFactContext,
  fn: GoNode,
  fnKey: string,
  bodyKey: string | null,
): void {
  const { db, file } = ctx;
  const result = fn.childForFieldName("result");
  if (result === null) {
    return;
  }
  const positions =
    result.type === "parameter_list"
      ? resultPositions(file, result, bodyKey)
      : [{ key: null, type: result, isVariable: false }];
  const [only] = positions;
  if (positions.length === 1 && only !== undefined) {
    const typeKey = typeKeyOf(file, only.type);
    if (typeKey !== null) {
      db.add("returnsClass", [fnKey, typeKey]);
    }
    return;
  }

  const resultsKey = nodeKey(file.path, result);
  db.add("objectValue", [resultsKey]);
  db.add("returnsClass", [fnKey, resultsKey]);
  positions.forEach((position, index) => {
    if (position.key !== null) {
      db.add("holdsProperty", [resultsKey, String(index), position.key]);
      emitDeclaredType(ctx, position.key, position.type);
      // A named result is a variable the body writes.
      if (!position.isVariable) {
        db.add("noValue", [position.key]);
      }
    }
  });
}

/** Each result a parenthesized result list declares, `(a, b int)` two of them, with its key and type. */
function resultPositions(
  file: GoFileNames,
  list: GoNode,
  bodyKey: string | null,
): { key: string | null; type: GoNode; isVariable: boolean }[] {
  return list.namedChildren.flatMap((declaration) => {
    const type = declaration.childForFieldName("type");
    if (type === null) {
      return [];
    }
    const names = declaration.childrenForFieldName("name");
    if (names.length === 0) {
      return [
        { key: nodeKey(file.path, declaration), type, isVariable: false },
      ];
    }
    return names.map((name) => {
      const isVariable = name.text !== BLANK && bodyKey !== null;
      return {
        key: isVariable
          ? nameKey(bodyKey, name.text)
          : nodeKey(file.path, name),
        type,
        isVariable,
      };
    });
  });
}

function emitParameter(
  ctx: GoFactContext,
  fn: GoNode,
  fnKey: string,
  parameter: GoNode,
  name: GoNode,
  position: number | null,
): void {
  if (name.text === BLANK) {
    return;
  }
  const { db } = ctx;
  const key = nameKey(fnKey, name.text);
  if (position !== null) {
    db.add("paramOf", [fnKey, String(position), key]);
  }
  db.add("paramNamed", [fnKey, name.text, key]);
  emitDeclaredType(ctx, key, parameter.childForFieldName("type"));
  ctx.writes.starts(key, name.text, fn, GIVEN_BY_CALLER);
}

/** A method's receiver is one of the receiver's type, whether it is written as a pointer or a value. */
function emitReceiver(ctx: GoFactContext, fn: GoNode, fnKey: string): void {
  const receiver = fn.childForFieldName("receiver")?.namedChildren[0];
  const name = receiver?.childForFieldName("name");
  if (receiver === undefined || name === null || name === undefined) {
    return;
  }

  if (name.text === BLANK) {
    return;
  }
  const key = nameKey(fnKey, name.text);
  ctx.db.add("selfReceiver", [fnKey, key, SELF_AS_INSTANCE_NAME]);
  ctx.db.add("paramNamed", [fnKey, name.text, key]);
  emitDeclaredType(ctx, key, receiver.childForFieldName("type"));
  ctx.writes.starts(key, name.text, fn, GIVEN_BY_CALLER);
}

function emitNamedResults(ctx: GoFactContext, fn: GoNode, fnKey: string): void {
  const result = fn.childForFieldName("result");
  if (result?.type !== "parameter_list") {
    return;
  }
  for (const parameter of result.namedChildren) {
    for (const name of parameter.childrenForFieldName("name")) {
      if (name.text === BLANK) {
        continue;
      }

      const key = nameKey(fnKey, name.text);
      const type = parameter.childForFieldName("type");
      emitDeclaredType(ctx, key, type);
      ctx.writes.starts(key, name.text, fn, {
        given: false,
        startsNil: nilOfType(ctx.file, type),
      });
    }
  }
}

/** `instanceOf` for a name whose declared type has members a read can find. */
export function emitDeclaredType(
  ctx: GoFactContext,
  key: string,
  type: GoNode | null,
): void {
  const typeKey = type === null ? null : typeKeyOf(ctx.file, type);
  if (typeKey !== null) {
    ctx.db.add("instanceOf", [key, typeKey]);
  }
}

/** The name an embedded field is read under: the type's own name, without its package or type arguments. */
function embeddedNameOf(type: GoNode): string | null {
  const base = baseOfType(type);
  const named =
    base.type === "generic_type" ? base.childForFieldName("type") : base;
  if (named?.type === "qualified_type") {
    return named.childForFieldName("name")?.text ?? null;
  }
  return named?.type === "type_identifier" ? named.text : null;
}

/** The text a base is written with, without a pointer or type arguments, for a pack matching a library base. */
function writtenBaseOf(type: GoNode): string {
  const base = baseOfType(type);
  const named =
    base.type === "generic_type" ? base.childForFieldName("type") : base;
  return (named ?? base).text;
}

/**
 * A struct's fields and an interface's methods, wherever the type is
 * written. An embedded type is a field under its own name and a base
 * the type extends.
 */
export function emitTypeMembers(ctx: GoFactContext, type: GoNode): void {
  const { db, file } = ctx;
  const object = typeObjectKeyOf(file, type);
  db.add("objectValue", [object]);
  if (type.type === "interface_type") {
    db.add("interfaceType", [object]);
  }
  const members =
    type.type === "struct_type"
      ? (type.namedChildren[0]?.namedChildren ?? [])
      : type.namedChildren;
  for (const member of members) {
    MEMBER_READERS[member.type]?.(ctx, object, member);
  }
}

const MEMBER_READERS: Record<
  string,
  (ctx: GoFactContext, object: string, member: GoNode) => void
> = {
  field_declaration: emitField,
  method_elem: (ctx, object, method) => {
    const name = method.childForFieldName("name");
    const methodKey = nodeKey(ctx.file.path, method);
    if (name !== null) {
      ctx.db.add("holdsProperty", [object, name.text, methodKey]);
    }
    ctx.db.add("noBody", [methodKey]);
    emitParameterCount(ctx, methodKey, method.childForFieldName("parameters"));
    emitDeclaredResults(ctx, method, methodKey, null);
  },
  type_elem: (ctx, object, element) => {
    const [only, ...rest] = element.namedChildren;
    if (only !== undefined && rest.length === 0) {
      emitBase(ctx, object, only);
    }
  },
};

function emitField(ctx: GoFactContext, object: string, field: GoNode): void {
  const { db, file } = ctx;
  const type = field.childForFieldName("type");
  const names = field.childrenForFieldName("name");
  for (const name of names) {
    const key = nodeKey(file.path, name);
    db.add("holdsProperty", [object, name.text, key]);
    db.add("noValue", [key]);
    emitDeclaredType(ctx, key, type);
  }

  const embedded =
    names.length === 0 && type !== null ? embeddedNameOf(type) : null;
  if (embedded !== null && type !== null) {
    const key = nodeKey(file.path, type);
    db.add("holdsProperty", [object, embedded, key]);
    db.add("noValue", [key]);
    emitDeclaredType(ctx, key, type);
    emitBase(ctx, object, type);
    const typeKey = typeKeyOf(file, type);
    if (typeKey !== null) {
      db.add("embeds", [object, typeKey]);
    }
  }
}

function emitBase(ctx: GoFactContext, object: string, type: GoNode): void {
  const typeKey = typeKeyOf(ctx.file, type);
  if (typeKey !== null) {
    ctx.db.add("extends", [object, typeKey]);
    emitLibraryMethods(ctx, typeKey, type);
  }
  ctx.db.add("extendsNamed", [object, writtenBaseOf(type)]);
}

/**
 * `libraryType` and `libraryMethod` for a base that is a standard library
 * type in the release the file's module asks for.
 */
function emitLibraryMethods(
  ctx: GoFactContext,
  typeKey: string,
  type: GoNode,
): void {
  const base = baseOfType(type);
  const named =
    base.type === "generic_type" ? base.childForFieldName("type") : base;
  if (named?.type !== "qualified_type") {
    return;
  }
  const imported = importedPackageOf(
    ctx.file,
    named.childForFieldName("package"),
  );
  const name = named.childForFieldName("name")?.text;
  const methods =
    imported === null || name === undefined
      ? null
      : standardLibraryMethodsOf(
          imported.binding.path,
          name,
          ctx.file.goRelease,
        );
  if (methods === null) {
    return;
  }

  ctx.db.add("libraryType", [typeKey]);
  for (const [method, count] of methods) {
    ctx.db.add("libraryMethod", [typeKey, method, String(count)]);
  }
}

/**
 * A type spec is an object whatever kind of type it names, since a named
 * type can have methods. One declared in a function is a local name too.
 * One in test code or a mock is marked, since production code never
 * calls through an interface into it.
 */
export function emitTypeSpec(ctx: GoFactContext, spec: GoNode): void {
  const { db, file } = ctx;
  const specKey = nodeKey(file.path, spec);
  db.add("objectValue", [specKey]);
  if (file.inTests || file.mock !== null) {
    db.add("typeInTests", [specKey]);
  }
  const scope = enclosingFunction(spec) === null ? null : enclosingScope(spec);
  const name = spec.childForFieldName("name");
  if (scope === null || name === null) {
    return;
  }
  ctx.writes.write(
    file,
    nameKey(nodeKey(file.path, scope), name.text),
    name.text,
    {
      value: { key: specKey, node: spec, part: null },
      at: spec.parent ?? spec,
      scope,
    },
  );
}
