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

import {
  BLANK,
  baseOfType,
  enclosingFunction,
  enclosingScope,
  nameKey,
  nodeKey,
  typedSpecsOf,
  typeKeyOf,
  valueKeyOf,
} from "./names.js";

import type { Database } from "@suss/datalog";
import type { GoNode } from "../parser.js";
import type {
  DeclaringSides,
  GoFactContext,
  GoFileNames,
  GoPackageNames,
  NameWrites,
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
  /** For a var or a const, the expression written for this name, or null when the spec writes none for it. */
  readonly value: GoNode | null;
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

interface ItemSink {
  readonly file: ItemFile;
  readonly declare: (declaration: PackageDeclaration) => void;
  readonly method: (method: PackageMethod) => void;
}

/** `init` can be declared in every file and is never read by name. */
const NEVER_READ = new Set(["init", BLANK]);

const TOP_LEVEL_READERS: Record<
  string,
  (node: GoNode, sink: ItemSink) => void
> = {
  function_declaration: (fn, sink) => {
    const name = fn.childForFieldName("name");
    if (name !== null) {
      sink.declare(declarationOf(sink.file, name.text, "function", fn));
    }
  },
  method_declaration: (method, sink) => {
    sink.method({
      node: method,
      file: sink.file.path,
      inTests: sink.file.inTests,
    });
  },
  type_declaration: (declaration, sink) => {
    for (const spec of declaration.namedChildren) {
      const name = spec.childForFieldName("name");
      const alias = spec.type === "type_alias";
      if (name !== null) {
        sink.declare({
          ...declarationOf(
            sink.file,
            name.text,
            alias ? "alias" : "type",
            spec,
          ),
          type: alias ? spec.childForFieldName("type") : null,
        });
      }
    }
  },
  var_declaration: (declaration, sink) => {
    readSpecs(declaration, "variable", sink);
  },
  const_declaration: (declaration, sink) => {
    readSpecs(declaration, "constant", sink);
  },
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
    value: null,
    type: null,
  };
}

/** The names a group of var or const specs declares, with the value and the type each is written with. */
function readSpecs(
  declaration: GoNode,
  kind: "variable" | "constant",
  sink: ItemSink,
): void {
  for (const { spec, type } of typedSpecsOf(declaration)) {
    const names = spec.childrenForFieldName("name");
    const values = spec.childForFieldName("value")?.namedChildren ?? [];
    names.forEach((name, index) => {
      sink.declare({
        ...declarationOf(sink.file, name.text, kind, name),
        value: values.length === names.length ? (values[index] ?? null) : null,
        type,
      });
    });
  }
}

/** Every top-level declaration of a package's files, by name, in the order the files are read. */
export function packageItemsOf(files: readonly ItemFile[]): PackageItems {
  const declarations = new Map<string, PackageDeclaration[]>();
  const methods: PackageMethod[] = [];
  for (const file of files) {
    const sink: ItemSink = {
      file,
      declare: (declaration) => {
        if (NEVER_READ.has(declaration.name)) {
          return;
        }
        const named = declarations.get(declaration.name) ?? [];
        named.push(declaration);
        declarations.set(declaration.name, named);
      },
      method: (method) => {
        methods.push(method);
      },
    };
    for (const node of file.root.namedChildren) {
      TOP_LEVEL_READERS[node.type]?.(node, sink);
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
  const value = declaredValueOf(file, declaration);
  writes.declare(key, declaration.name, value, declaration.node);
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

const DECLARED_VALUES: Record<
  PackageItemKind,
  (file: GoFileNames, declaration: PackageDeclaration) => string | null
> = {
  function: (file, declaration) => nodeKey(file.path, declaration.node),
  type: (file, declaration) => nodeKey(file.path, declaration.node),
  alias: (file, declaration) =>
    declaration.type === null ? null : typeKeyOf(file, declaration.type),
  variable: valueOfSpec,
  constant: valueOfSpec,
};

function valueOfSpec(
  file: GoFileNames,
  declaration: PackageDeclaration,
): string | null {
  return declaration.value === null
    ? null
    : valueKeyOf(file, declaration.value);
}

/** The key of what a declaration gives its name, or null when it writes no value of its own. */
function declaredValueOf(
  file: GoFileNames,
  declaration: PackageDeclaration,
): string | null {
  return DECLARED_VALUES[declaration.kind](file, declaration);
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
  }

  emitReceiver(ctx, fn, fnKey);
  const parameters = fn.childForFieldName("parameters")?.namedChildren ?? [];
  let position = 0;
  for (const parameter of parameters) {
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
  emitNamedResults(ctx, fn, fnKey);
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
  ctx.writes.starts(key, name.text, fn, "given");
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
  ctx.writes.starts(key, name.text, fn, "given");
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
      emitDeclaredType(ctx, key, parameter.childForFieldName("type"));
      ctx.writes.starts(key, name.text, fn, "zero");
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

/** The object a struct or an interface type is: its type spec when it has one, else the type itself. */
function objectKeyOf(file: GoFileNames, type: GoNode): string {
  const spec = type.parent;
  return spec?.type === "type_spec" &&
    spec.childForFieldName("type")?.id === type.id
    ? nodeKey(file.path, spec)
    : nodeKey(file.path, type);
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
  const object = objectKeyOf(file, type);
  db.add("objectValue", [object]);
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
    if (name !== null) {
      ctx.db.add("holdsProperty", [
        object,
        name.text,
        nodeKey(ctx.file.path, method),
      ]);
    }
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
    emitDeclaredType(ctx, key, type);
  }

  const embedded =
    names.length === 0 && type !== null ? embeddedNameOf(type) : null;
  if (embedded !== null && type !== null) {
    const key = nodeKey(file.path, type);
    db.add("holdsProperty", [object, embedded, key]);
    emitDeclaredType(ctx, key, type);
    emitBase(ctx, object, type);
  }
}

function emitBase(ctx: GoFactContext, object: string, type: GoNode): void {
  const typeKey = typeKeyOf(ctx.file, type);
  if (typeKey !== null) {
    ctx.db.add("extends", [object, typeKey]);
  }
  ctx.db.add("extendsNamed", [object, writtenBaseOf(type)]);
}

/**
 * A type spec is an object whatever kind of type it names, since a named
 * type can have methods. One declared in a function is a local name too.
 */
export function emitTypeSpec(ctx: GoFactContext, spec: GoNode): void {
  const { db, file } = ctx;
  const specKey = nodeKey(file.path, spec);
  db.add("objectValue", [specKey]);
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
      value: spec,
      at: spec.parent ?? spec,
      scope,
    },
  );
}
