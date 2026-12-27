/**
 * The type an expression has, read far enough to tell a library's router
 * from anything else with a method of the same name. `s.r.Get("/users", h)`
 * registers a route when `r` is declared as a `chi.Router`, and
 * `s.cache.Get("users", h)` doesn't.
 *
 * It follows declared types, fields, the results of project functions and
 * the calls that build a router. Anything else has no type here.
 */

import { fileOfKey } from "@suss/resolution";

import { conversionsIn } from "./conversions.js";
import { factSourceOf, goNodeAt } from "./factSource.js";
import {
  baseOfType,
  isUniverseName,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import { parametersWritten, SERVE_HTTP } from "./handlerTypes.js";
import { importsOf } from "./nameUses.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { calledFunctionKey } from "./values/resolve.js";
import { declaredValueOf } from "./values/writes.js";

import type { Database } from "@suss/datalog";
import type { RouteTableDeclaration } from "@suss/extractor";
import type { ConvertedTo } from "./conversions.js";
import type { GoParsedFile } from "./facts/modules.js";
import type { GoHandlerType } from "./handlerTypes.js";
import type { PackageVariables } from "./namesSetAgain.js";
import type { GoNode } from "./parser.js";

/** What an expression is: a router the library gives back, or a value of a type the source writes. */
export type ExpressionType = "router" | GoNode;

/** What a table says about its library that a type is read by. */
export interface RouterWords
  extends Pick<RouteTableDeclaration, "from" | "roles"> {
  readonly roots: Pick<RouteTableDeclaration["roots"], "kinds">;
}

export interface GoRouterTypes {
  readonly typeOf: (node: GoNode, file: string) => ExpressionType | null;
  readonly convertedTo: ConvertedTo;
  /** Whether a type is one of the library's other than those its handlers take. */
  readonly isRouter: (type: ExpressionType) => boolean;
  /** Whether a type is written as some other library's, or as the library's own request type. */
  readonly isLibrarys: (type: ExpressionType) => boolean;
  /** Whether a value of a type can be a router, or hand its requests to one: a type that serves, or an interface a router may be behind. */
  readonly canBeRouter: (type: ExpressionType) => boolean;
  /** Whether a type is one Go declares itself, such as `int64`, that never keeps a router. */
  readonly isBasic: (type: ExpressionType) => boolean;
  /** Whether a type serves requests: a router, an `http.Handler`, or a type with a `ServeHTTP` written on it or embedded in it. */
  readonly serves: (type: ExpressionType) => boolean;
  /** Whether a type is an interface with a method that takes a handler, or one that embeds a router's. */
  readonly takesHandlerIn: (type: ExpressionType, method: string) => boolean;
  readonly isInterface: (type: ExpressionType) => boolean;
  /** The struct a type is, or null for any other type. */
  readonly structOf: (type: ExpressionType) => GoNode | null;
  /** The name of each field a struct embeds a router in. */
  readonly routersEmbedded: (struct: GoNode) => readonly string[];
}

/** The types a router is usually passed around as, by itself or inside middleware. */
const SERVERS: ReadonlySet<string> = new Set([
  "http.Handler",
  "http.HandlerFunc",
]);

/** What net/http calls a handler, whichever library's router takes it. */
const HANDLERS = ["Handler", "HandlerFunc"];

/** `rs ...*gin.Engine`, whose name is a slice of the type it is written with. */
const VARIADIC = "variadic_parameter_declaration";

/** How many names, fields and calls one type is followed through. */
const DEPTH = 12;

/** The types written as a name, which the project may declare. The text of any other can be a whole struct, too long to look anything up by. */
const TYPE_NAMES: ReadonlySet<string> = new Set([
  "type_identifier",
  "qualified_type",
  "generic_type",
]);

/** What each type name in a file is declared as, by the file and the name. A program writes the same few names over and over. */
const declaredTypes = new WeakMap<Database, Map<string, GoNode | null>>();

function declaredFor(
  type: GoNode,
  resolveType: (type: GoNode) => GoNode | null,
  db: Database,
): GoNode | null {
  if (!TYPE_NAMES.has(type.type)) {
    return null;
  }

  // Two functions in one file may each declare a type of the same name.
  if (localDeclarationOf(type) !== null) {
    return resolveType(type);
  }
  const known = declaredTypes.get(db) ?? new Map<string, GoNode | null>();
  declaredTypes.set(db, known);
  const key = `${type.tree.rootNode.id}#${type.text}`;
  const declared = known.has(key)
    ? (known.get(key) ?? null)
    : resolveType(type);
  known.set(key, declared);
  return declared;
}

export function goRouterTypes(
  files: readonly GoParsedFile[],
  db: Database,
  table: RouterWords,
  handlerType: GoHandlerType | undefined,
  variables: () => PackageVariables,
): GoRouterTypes {
  const fileByRoot = new Map(files.map((file) => [file.root.id, file]));
  const source = factSourceOf(db);
  const convertedTo = conversionsIn(files, db);
  const modules = table.from ?? [];
  const requested = new Set([
    "ResponseWriter",
    "Request",
    ...(handlerType?.takes ?? []),
  ]);
  const handlers = new Set([...HANDLERS, ...(handlerType?.named ?? [])]);

  const isFromLibrary = (type: GoNode): boolean => {
    const file = fileByRoot.get(type.tree.rootNode.id)?.path;
    const from = type.childForFieldName("package")?.text;
    return db
      .lookup("imports", 0, `${file}#${from}`)
      .some((row) => modules.includes(String(row[1])));
  };

  /** A type with its pointers taken off, and each name the project declares for it followed. */
  const settled = (type: GoNode): GoNode => {
    let at = baseOfType(type);
    for (let depth = 0; depth < DEPTH; depth += 1) {
      const behind = declaredFor(at, source.resolveType, db);
      if (behind === null) {
        return at;
      }
      at = baseOfType(behind);
    }
    return at;
  };

  const isRouter = (type: ExpressionType): boolean => {
    if (type === "router") {
      return true;
    }
    const at = settled(type);
    const name = at.childForFieldName("name")?.text ?? "";
    return (
      at.type === "qualified_type" &&
      isFromLibrary(at) &&
      !requested.has(name) &&
      !handlers.has(name)
    );
  };

  const structOf = (type: ExpressionType): GoNode | null => {
    const at = type === "router" ? null : settled(type);
    return at?.type === "struct_type" ? at : null;
  };

  const routersEmbedded = (struct: GoNode): string[] =>
    fieldsOf(struct).flatMap(({ name, type, embedded }) =>
      embedded && isRouter(type) ? [name] : [],
    );

  const isHandlerWritten = (type: GoNode): boolean => {
    const at = settled(type);
    if (at.type === "function_type") {
      return at
        .descendantsOfType("type_identifier")
        .some(
          (name) =>
            name !== null &&
            (requested.has(name.text) || handlers.has(name.text)),
        );
    }
    const name = at.childForFieldName("name")?.text ?? "";
    return at.type === "qualified_type" && handlers.has(name);
  };

  const takesHandlerIn = (
    type: ExpressionType,
    method: string,
    depth = 0,
  ): boolean => {
    const at = type === "router" ? null : settled(type);
    if (at?.type !== "interface_type" || depth > DEPTH) {
      return false;
    }
    return at.namedChildren.some((member) => {
      if (member.type !== "method_elem") {
        return member.namedChildren.some(
          (one) => isRouter(one) || takesHandlerIn(one, method, depth + 1),
        );
      }
      return (
        member.childForFieldName("name")?.text === method &&
        parametersWritten(member).some(
          ({ type: taken }) => taken !== null && isHandlerWritten(taken),
        )
      );
    });
  };

  /** Whether an interface has a method spelled like a router's that takes no handler, as a cache's `Get(key string)` is. */
  const isOtherwise = (written: GoNode): boolean =>
    written.namedChildren.some((member) => {
      const name = member.childForFieldName("name")?.text ?? "";
      const role = Object.hasOwn(table.roles, name)
        ? table.roles[name]?.role
        : undefined;
      return (
        member.type === "method_elem" &&
        (role === "serves" ||
          role === "wraps" ||
          buildsTakesHandler(table.roles, name)) &&
        !parametersWritten(member).some(
          ({ type }) => type !== null && isHandlerWritten(type),
        )
      );
    });

  let servers: ReadonlySet<string> | null = null;
  /** Whether a type the project declares has a `ServeHTTP` of its own. */
  const hasServe = (declared: GoNode): boolean => {
    servers ??= typesWithServe(files);
    const name = declared.parent?.childForFieldName("name")?.text;
    const file = fileByRoot.get(declared.tree.rootNode.id);
    return servers.has(`${file?.packageDir}#${name}`);
  };

  const serves = (type: ExpressionType, depth = 0): boolean => {
    if (isRouter(type) || type === "router") {
      return true;
    }
    const at = settled(type);
    if (depth > DEPTH || SERVERS.has(at.text) || hasServe(at)) {
      return true;
    }
    if (at.type === "interface_type") {
      return at.namedChildren.some((member) =>
        member.type === "method_elem"
          ? member.childForFieldName("name")?.text === SERVE_HTTP
          : member.namedChildren.some((one) => serves(one, depth + 1)),
      );
    }
    return (
      at.type === "struct_type" &&
      fieldsOf(at).some((one) => one.embedded && serves(one.type, depth + 1))
    );
  };

  const fieldType = (
    struct: GoNode,
    field: string,
    depth: number,
  ): GoNode | null => {
    const fields = fieldsOf(struct);
    const own = fields.find(({ name }) => name === field);
    if (own !== undefined || depth > DEPTH) {
      return own?.type ?? null;
    }
    for (const { type, embedded } of fields) {
      const inner = embedded ? structOf(type) : null;
      const found = inner === null ? null : fieldType(inner, field, depth + 1);
      if (found !== null) {
        return found;
      }
    }
    return null;
  };

  const typeOf = (
    written: GoNode,
    file: string,
    depth = 0,
    result = 0,
  ): ExpressionType | null => {
    if (depth > DEPTH) {
      return null;
    }
    const node = peelParens(written);
    const next = (one: GoNode | null | undefined, at = 0) =>
      one === null || one === undefined
        ? null
        : typeOf(one, file, depth + 1, at);
    const readers: Record<string, () => ExpressionType | null> = {
      identifier: () => typeOfName(node, file, depth),
      unary_expression: () => next(node.childForFieldName("operand")),
      composite_literal: () => node.childForFieldName("type"),
      type_assertion_expression: () => node.childForFieldName("type"),
      index_expression: () =>
        elementOf(next(node.childForFieldName("operand"))),
      selector_expression: () => {
        const operand = node.childForFieldName("operand");
        const field = node.childForFieldName("field")?.text ?? "";
        const on = next(operand);
        const struct = on === null ? null : structOf(on);
        return struct === null
          ? (source.declaredTypeOf(nodeKey(file, node)) ??
              typeElsewhere(node, file, depth))
          : fieldType(struct, field, 0);
      },
      call_expression: () => typeOfCall(node, file, depth, result),
    };
    return readers[node.type]?.() ?? null;
  };

  const elementOf = (type: ExpressionType | null): GoNode | null => {
    const list = type === null || type === "router" ? null : settled(type);
    if (list?.type === VARIADIC) {
      return list.childForFieldName("type");
    }
    return (
      list?.childForFieldName("element") ??
      list?.childForFieldName("value") ??
      null
    );
  };

  const typeOfName = (
    node: GoNode,
    file: string,
    depth: number,
  ): ExpressionType | null => {
    const local = localDeclarationOf(node)?.declaration.name;
    if (local === undefined) {
      const key = `${fileByRoot.get(node.tree.rootNode.id)?.packageDir}#${node.text}`;
      return source.declaredTypeOf(key) ?? typeSetTo(key, depth);
    }
    if (local.parent?.type === VARIADIC) {
      return local.parent;
    }
    const declared = local.parent?.childForFieldName("type") ?? null;
    if (declared !== null && local.parent?.type !== "type_switch_statement") {
      return declared;
    }
    const range = local.parent?.parent;
    if (range?.type === "range_clause") {
      const over = range.childForFieldName("right");
      const isElement = local.parent?.namedChildren[1]?.id === local.id;
      return over === null || !isElement
        ? null
        : elementOf(typeOf(over, file, depth + 1));
    }
    const { value, result } = valueGiven(local);
    return value === null ? null : typeOf(value, file, depth + 1, result);
  };

  /** The type of another project package's variable that is declared without one, by a value it is set to. */
  const typeElsewhere = (
    read: GoNode,
    file: string,
    depth: number,
  ): ExpressionType | null => {
    const from = importsOf(read.childForFieldName("operand"), file, db);
    if (!from.some((module) => source.importsProjectFile?.(module) === true)) {
      return null;
    }
    for (const key of source.writtenAsEach?.(nodeKey(file, read)) ?? []) {
      const value = goNodeAt(db, key);
      const type =
        value === null ? null : typeOf(value, fileOfKey(key), depth + 1);
      if (type !== null) {
        return type;
      }
    }
    return null;
  };

  /** The type of what a package's variable is set to, for one declared without a type. */
  const typeSetTo = (key: string, depth: number): ExpressionType | null => {
    for (const { value, file } of variables().get(key) ?? []) {
      const type = value === null ? null : typeOf(value, file, depth + 1);
      if (type !== null) {
        return type;
      }
    }
    return null;
  };

  const typeOfCall = (
    call: GoNode,
    file: string,
    depth: number,
    result: number,
  ): ExpressionType | null => {
    const fn = functionRun(nodeKey(file, call), db);
    if (fn !== null) {
      return resultTypes(fn.node)[result] ?? null;
    }
    const converted = convertedTo(call, file);
    if (converted !== null) {
      return converted;
    }
    const written = call.childForFieldName("function");
    const callee = written === null ? null : peelParens(written);
    const operand = callee?.childForFieldName("operand") ?? null;
    const name = callee?.childForFieldName("field")?.text ?? "";
    if (operand === null) {
      const isNew =
        callee?.text === "new" && localDeclarationOf(callee) === null;
      return isNew ? (argumentsOf(call)[0] ?? null) : null;
    }
    const isBuilt =
      Object.hasOwn(table.roots.kinds, name) &&
      isFromLibraryName(operand, file);
    if (isBuilt || isGivenRouter(call, operand, file, depth)) {
      return "router";
    }
    const isRouterMethod =
      Object.hasOwn(table.roles, name) || isBuildsLink(table.roles, name);
    const on = isRouterMethod ? typeOf(operand, file, depth + 1) : null;
    const struct = on === null ? null : structOf(on);
    const embeds = struct !== null && routersEmbedded(struct).length > 0;
    return on !== null && (embeds || isRouter(on)) ? "router" : null;
  };

  /** Whether the library is given a router and nothing else, as `chi.Router(r)` is. Without its source suss can't tell a type there from a function, and either gives a router back. */
  const isGivenRouter = (
    call: GoNode,
    operand: GoNode,
    file: string,
    depth: number,
  ): boolean => {
    const [given, ...others] = argumentsOf(call);
    if (
      given === undefined ||
      others.length > 0 ||
      !isFromLibraryName(operand, file)
    ) {
      return false;
    }
    const type = typeOf(given, file, depth + 1);
    return type !== null && isRouter(type);
  };

  const isFromLibraryName = (operand: GoNode, file: string): boolean =>
    localDeclarationOf(operand) === null &&
    db
      .lookup("imports", 0, `${file}#${operand.text}`)
      .some((row) => modules.includes(String(row[1])));

  return {
    typeOf: (node, file) => typeOf(node, file),
    convertedTo,
    isRouter,
    canBeRouter: (type) => {
      const at = type === "router" ? null : settled(type);
      const mayHoldOne = at?.type === "interface_type" && !isOtherwise(at);
      return mayHoldOne || serves(type);
    },
    isBasic: (type) => {
      const name = type === "router" ? "any" : settled(type).text;
      return name !== "any" && isUniverseName(name);
    },
    serves: (type) => serves(type),
    isLibrarys: (type) => {
      const at = type === "router" ? null : settled(type);
      return at?.type === "qualified_type" && !isRouter(at);
    },
    isInterface: (type) =>
      type !== "router" && settled(type).type === "interface_type",
    takesHandlerIn: (type, method) => takesHandlerIn(type, method),
    structOf,
    routersEmbedded,
  };
}

function isBuildsLink(
  roles: RouteTableDeclaration["roles"],
  name: string,
): boolean {
  return (
    name !== "" &&
    Object.values(roles).some(
      (role) => role.role === "builds" && Object.hasOwn(role.links, name),
    )
  );
}

function buildsTakesHandler(
  roles: RouteTableDeclaration["roles"],
  name: string,
): boolean {
  return (
    name !== "" &&
    Object.values(roles).some(
      (role) =>
        role.role === "builds" &&
        Object.hasOwn(role.links, name) &&
        role.links[name]?.handler !== undefined,
    )
  );
}

/** Each type the files write a `ServeHTTP` on, by its package's directory and its name. */
function typesWithServe(files: readonly GoParsedFile[]): ReadonlySet<string> {
  return new Set(
    files.flatMap(({ root, packageDir }) =>
      root.namedChildren
        .filter(
          (one) =>
            one.type === "method_declaration" &&
            one.childForFieldName("name")?.text === SERVE_HTTP,
        )
        .flatMap((method) => {
          const [receiver] =
            method.childForFieldName("receiver")?.namedChildren ?? [];
          const type = receiver?.childForFieldName("type") ?? null;
          return type === null
            ? []
            : [`${packageDir}#${baseOfType(type).text}`];
        }),
    ),
  );
}

/** The key of what a call calls, by the call's key. */
export function calleeKeyOf(call: string, db: Database): string | null {
  const callee = db.lookup("call", 0, call)[0]?.[1];
  return callee === undefined ? null : String(callee);
}

/** The project function a call runs, by the call's key, or null for a library's and for one suss can't follow. */
export function functionRun(
  call: string,
  db: Database,
): { site: string; node: GoNode } | null {
  const callee = calleeKeyOf(call, db);
  return callee === null ? null : functionAtKey(callee, db);
}

/** The project function a name or a member comes to, by its key. */
export function functionAtKey(
  key: string,
  db: Database,
): { site: string; node: GoNode } | null {
  const site = calledFunctionKey(db, key);
  const node = site === null ? null : goNodeAt(db, site);
  return site === null || node === null ? null : { site, node };
}

/** The value a declared name is given, and which of its results when one call gives several names. */
export function valueGiven(name: GoNode): {
  value: GoNode | null;
  result: number;
} {
  const value = declaredValueOf(name);
  if (value !== undefined) {
    return { value, result: 0 };
  }
  const list = name.parent;
  const statement = list?.type === "expression_list" ? list.parent : list;
  const names =
    list?.type === "expression_list"
      ? list.namedChildren
      : (list?.childrenForFieldName("name") ?? []);
  const given =
    statement?.childForFieldName("right") ??
    statement?.childForFieldName("value");
  const values = given?.namedChildren ?? [];
  const [only = null] = values;
  return {
    value: values.length === 1 ? only : null,
    result: names.findIndex((one) => one.id === name.id),
  };
}

/** The type of each result a function gives back, in order. */
function resultTypes(fn: GoNode): (GoNode | null)[] {
  const result = fn.childForFieldName("result");
  if (result?.type !== "parameter_list") {
    return [result];
  }
  return result.namedChildren.flatMap((one) => {
    const type = one.childForFieldName("type");
    return Array.from(
      { length: Math.max(1, one.childrenForFieldName("name").length) },
      () => type,
    );
  });
}

export interface StructField {
  readonly name: string;
  readonly type: GoNode;
  readonly embedded: boolean;
}

/** The fields a struct declares, with an embedded one under its type's name. */
export function fieldsOf(struct: GoNode): StructField[] {
  const declarations = struct.namedChildren.flatMap((list) =>
    list.namedChildren.filter((child) => child.type === "field_declaration"),
  );
  return declarations.flatMap((declaration): StructField[] => {
    const type = declaration.childForFieldName("type");
    if (type === null) {
      return [];
    }
    const names = declaration.childrenForFieldName("name");
    const base = baseOfType(type);
    return names.length === 0
      ? [
          {
            name: base.childForFieldName("name")?.text ?? base.text,
            type,
            embedded: true,
          },
        ]
      : names.map((name) => ({ name: name.text, type, embedded: false }));
  });
}
