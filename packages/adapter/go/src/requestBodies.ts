/**
 * The request bodies a Go handler decodes, and the JSON shape each one
 * takes from the type it is decoded into. A decode counts when what it
 * reads comes from the request, as `r.Body` does, or `io.ReadAll(r.Body)`,
 * or a router's context that a pack's binder method decodes from. A
 * project function the handler passes the request to is read too, up to
 * four calls deep, and a decode there into one of its parameters fills
 * the argument the handler passed.
 *
 * `encoding/json` matches a key to an untagged field in any case, and the
 * checker compares names exactly, so the shape leaves untagged fields out
 * and lists them apart.
 */

import { nodeOfKey } from "@suss/resolution";

import { factSourceOf } from "./factSource.js";
import { nodeKey, valueKeyOf } from "./facts/names.js";
import { bodyReadingIn } from "./paths/bodyPaths.js";
import { jsonFieldsOf } from "./tags.js";
import {
  askAboutCallsOf,
  linesOf,
  ownCalls,
  parameterKey,
  parameterSlots,
} from "./terminals.js";
import { argumentsOf } from "./values/expressions.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { RawParameter } from "@suss/extractor";
import type { FillingMethod, GoFactSource } from "./factSource.js";
import type { GoFileNames } from "./facts/names.js";
import type { GoNode } from "./parser.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { CalledFunction } from "./paths/deferred.js";
import type { ResolveType } from "./tags.js";

/** How many helpers deep a request is followed, as for responses. */
const MAX_HELPER_DEPTH = 4;

/** How many hops a decoded value is followed back toward the request. */
const MAX_HOPS = 8;

/** How deep the shape's records are filtered to their tagged fields. */
const MAX_RECORD_DEPTH = 8;

export interface GoRequestBodyReading {
  readonly run: GoRun;
  readonly file: string;
  /** The handler's parameters, with the roles its route gave them. */
  readonly parameters: readonly RawParameter[];
  /** The roles of the parameters a body is read from, such as `request` for `r` or `context` for a router's `c`. */
  readonly from: readonly string[];
  /** Library methods that decode the request into an argument, such as a router's `c.BindJSON(&req)`. */
  readonly binders?: readonly FillingMethod[];
}

export interface GoRequestBody {
  /** The handler's call that decodes, itself or through a helper. */
  readonly call: GoNode;
  readonly codec: string;
  /** The type the body is decoded into, as written, or null when suss can't name one. */
  readonly typeText: string | null;
  readonly shape: TypeShape | null;
  /** Fields left out of the shape because no tag wrote their key, by their Go names. */
  readonly untagged: readonly string[];
  readonly location: { start: number; end: number };
}

interface Scope {
  readonly run: GoRun;
  readonly fn: GoNode;
  readonly file: string;
  readonly names: GoFileNames;
  readonly source: GoFactSource;
  readonly functionsOf: (call: GoNode) => readonly CalledFunction[];
  /** The keys of the names the request is in here. */
  readonly requests: ReadonlySet<string>;
  /** For a helper, the argument its caller passed for each parameter, by the parameter's key. */
  readonly passed: ReadonlyMap<string, { node: GoNode; scope: Scope }>;
  readonly binders: readonly FillingMethod[];
}

/** A decode found in a scope, with the key it fills, read back to the scope that declares that key. */
interface Decode {
  readonly codec: string;
  readonly into: string;
  readonly scope: Scope;
}

/** Each request body the handler decodes, in the order its calls are written. */
export function goRequestBodies(
  fn: GoNode,
  reading: GoRequestBodyReading,
): GoRequestBody[] {
  const body = bodyReadingIn(reading.run, reading.file);
  if (body?.functionsOf === undefined) {
    return [];
  }
  const slots = parameterSlots(fn);
  const requests = new Set(
    reading.parameters.flatMap((parameter) => {
      const key =
        parameter.role !== null && reading.from.includes(parameter.role)
          ? parameterKey(reading.file, fn, slots[parameter.position] ?? null)
          : null;
      return key === null ? [] : [key];
    }),
  );
  const scope: Scope = {
    run: reading.run,
    fn,
    file: reading.file,
    names: body.names,
    source: factSourceOf(reading.run.db),
    functionsOf: body.functionsOf,
    requests,
    passed: new Map(),
    binders: reading.binders ?? [],
  };
  askAboutCallsOf(reading.run, reading.file, fn);
  return ownCalls(fn).flatMap((call) =>
    decodesAt(call, scope, [fn.id], 0).map((decode) =>
      requestBodyOf(call, decode),
    ),
  );
}

function decodesAt(
  call: GoNode,
  scope: Scope,
  open: readonly number[],
  depth: number,
): Decode[] {
  const found = scope.source.decodedInto(
    nodeKey(scope.file, call),
    scope.binders,
  );
  if (found !== null) {
    return fromRequest(found.value, scope)
      ? [filledIn(found.codec, found.into, scope)]
      : [];
  }
  const helper = depth < MAX_HELPER_DEPTH ? helperScope(call, scope) : null;
  if (helper === null || open.includes(helper.fn.id)) {
    return [];
  }
  askAboutCallsOf(helper.run, helper.file, helper.fn);
  return ownCalls(helper.fn).flatMap((inner) =>
    decodesAt(inner, helper, [...open, helper.fn.id], depth + 1),
  );
}

/** The decode with the key it fills read in the scope that wrote it, through each helper's caller. */
function filledIn(codec: string, into: string, scope: Scope): Decode {
  const passed = scope.passed.get(into);
  if (passed === undefined) {
    return { codec, into, scope };
  }
  return filledIn(
    codec,
    valueKeyOf(passed.scope.names, passed.node),
    passed.scope,
  );
}

/**
 * Whether the value at the key is the request's body: the request object
 * itself, as a binder's receiver is, or a value the facts trace back to
 * `Body` read off the request, through names, reads and call arguments.
 * A value that only reads something else off the request, such as a cache
 * entry looked up by `r.URL.Path`, is not the body.
 */
function fromRequest(key: string, scope: Scope): boolean {
  if (scope.requests.has(key)) {
    return true;
  }
  const { db } = scope.run;
  return reachedFrom(key, (one) => [
    ...db.lookup("binds", 0, one).map((row) => String(row[1])),
    ...db.lookup("readsProperty", 0, one).map((row) => String(row[1])),
    ...db.lookup("callArg", 0, one).map((row) => String(row[2])),
  ]).some((one) =>
    db
      .lookup("readsProperty", 0, one)
      .some((row) => row[2] === "Body" && isRequest(String(row[1]), scope)),
  );
}

/** Whether the key is the request, or a property read off it, as gin's `c.Request` is. */
function isRequest(key: string, scope: Scope): boolean {
  const { db } = scope.run;
  return reachedFrom(key, (one) => [
    ...db.lookup("binds", 0, one).map((row) => String(row[1])),
    ...db.lookup("readsProperty", 0, one).map((row) => String(row[1])),
  ]).some((one) => scope.requests.has(one));
}

/** Every key the steps reach from `key`, `key` included, up to a few hops. */
function reachedFrom(
  key: string,
  steps: (key: string) => readonly string[],
): string[] {
  const seen = new Set<string>([key]);
  let next = [key];
  for (let hop = 0; hop < MAX_HOPS && next.length > 0; hop += 1) {
    next = next.flatMap(steps).filter((one) => !seen.has(one));
    for (const one of next) {
      seen.add(one);
    }
  }
  return [...seen];
}

/**
 * The scope a project function is read in when the call passes it the
 * request: the one function of the run the call goes to, with each
 * parameter given something from the request counted as the request.
 */
function helperScope(call: GoNode, scope: Scope): Scope | null {
  const [only, ...more] = scope.functionsOf(call);
  const file = only?.names.path;
  const reading = file === undefined ? null : bodyReadingIn(scope.run, file);
  if (
    only === undefined ||
    more.length > 0 ||
    file === undefined ||
    reading?.functionsOf === undefined
  ) {
    return null;
  }
  const passedArguments = argumentsOf(call);
  const passed = new Map<string, { node: GoNode; scope: Scope }>();
  const requests = new Set<string>();
  parameterSlots(only.fn).forEach((name, position) => {
    const key = parameterKey(file, only.fn, name);
    const node = passedArguments[position];
    if (key === null || node === undefined) {
      return;
    }

    passed.set(key, { node, scope });
    if (fromRequest(valueKeyOf(scope.names, node), scope)) {
      requests.add(key);
    }
  });
  return requests.size === 0
    ? null
    : {
        ...scope,
        fn: only.fn,
        file,
        names: reading.names,
        functionsOf: reading.functionsOf,
        requests,
        passed,
      };
}

function requestBodyOf(call: GoNode, decode: Decode): GoRequestBody {
  const { source } = decode.scope;
  const struct = structOf(decode);
  const full = source.typeShapeOf?.(decode.into) ?? null;
  const tagged =
    full === null || struct === null
      ? { shape: full, untagged: [] }
      : taggedOnly(full, struct, source.resolveType, 0);
  return {
    call,
    codec: decode.codec,
    typeText: typeTextOf(decode),
    shape: tagged.shape,
    untagged: tagged.untagged,
    location: linesOf(call),
  };
}

/** The struct the key is decoded into: its declared type, or the type of the literal it is written as. */
function structOf(decode: Decode): GoNode | null {
  const { source } = decode.scope;
  const declared = source.declaredTypeOf(decode.into);
  if (declared !== null) {
    return structBehind(declared, source.resolveType);
  }
  const written = writtenNode(decode);
  const type =
    written?.type === "composite_literal"
      ? written.childForFieldName("type")
      : null;
  return type === null ? null : structBehind(type, source.resolveType);
}

function writtenNode(decode: Decode): GoNode | null {
  const written = decode.scope.source.writtenAs(decode.into);
  return written === null ? null : nodeOfKey(rootsOf(decode.scope), written);
}

/** The type as written where the name is declared or first written, `Order` for `var req Order` and for `req := &Order{}`. */
function typeTextOf(decode: Decode): string | null {
  const [row, ...more] = decode.scope.run.db.lookup(
    "instanceOf",
    0,
    decode.into,
  );
  const type = row === undefined || more.length > 0 ? null : String(row[1]);
  if (type !== null) {
    const node = nodeOfKey(rootsOf(decode.scope), type);
    return node?.text ?? type.slice(type.lastIndexOf("#") + 1);
  }
  const written = writtenNode(decode);
  return written?.type === "composite_literal"
    ? (written.childForFieldName("type")?.text ?? null)
    : null;
}

const rootsByRun = new WeakMap<GoRun["read"], Map<string, GoNode>>();

function rootsOf(scope: Scope): Map<string, GoNode> {
  const known = rootsByRun.get(scope.run.read);
  if (known !== undefined) {
    return known;
  }
  const roots = new Map(
    scope.run.read.files.map((file) => [file.path, file.root]),
  );
  rootsByRun.set(scope.run.read, roots);
  return roots;
}

/** The types a JSON value of this type reads its records from, through pointers, lists and maps. */
const ELEMENT_FIELDS: Record<string, string> = {
  pointer_type: "",
  parenthesized_type: "",
  slice_type: "element",
  array_type: "element",
  map_type: "value",
};

const NAMED_TYPES: ReadonlySet<string> = new Set([
  "type_identifier",
  "qualified_type",
  "generic_type",
]);

/** The struct a type's JSON records come from, or null for a type with none. */
function structBehind(type: GoNode, resolve: ResolveType): GoNode | null {
  let at: GoNode | null = type;
  for (let hop = 0; at !== null && hop < MAX_HOPS; hop += 1) {
    if (at.type === "struct_type") {
      return at;
    }
    const element: string | undefined = ELEMENT_FIELDS[at.type];
    if (element !== undefined) {
      at =
        element === ""
          ? (at.namedChildren[0] ?? null)
          : at.childForFieldName(element);
      continue;
    }

    at = NAMED_TYPES.has(at.type) ? resolve(at) : null;
  }
  return null;
}

interface Tagged {
  readonly shape: TypeShape;
  readonly untagged: string[];
}

/**
 * The shape with each record's untagged fields left out, read against
 * the struct each record comes from, and those fields' Go names.
 */
function taggedOnly(
  shape: TypeShape,
  struct: GoNode,
  resolve: ResolveType,
  depth: number,
): Tagged {
  const inner = (one: TypeShape): Tagged =>
    taggedOnly(one, struct, resolve, depth);
  if (shape.type === "union") {
    const variants = shape.variants.map(inner);
    return {
      shape: { ...shape, variants: variants.map((one) => one.shape) },
      untagged: variants.flatMap((one) => one.untagged),
    };
  }
  if (shape.type === "array") {
    const items = inner(shape.items);
    return {
      shape: { ...shape, items: items.shape },
      untagged: items.untagged,
    };
  }
  if (shape.type === "dictionary") {
    const values = inner(shape.values);
    return {
      shape: { ...shape, values: values.shape },
      untagged: values.untagged,
    };
  }
  if (shape.type !== "record" || depth >= MAX_RECORD_DEPTH) {
    return { shape, untagged: [] };
  }
  const fields = new Map(
    jsonFieldsOf(struct, resolve).fields.map((field) => [field.name, field]),
  );
  const untagged: string[] = [];
  const properties: Record<string, TypeShape> = {};
  for (const [name, property] of Object.entries(shape.properties)) {
    const field = fields.get(name);
    if (field !== undefined && !field.tagged) {
      untagged.push(field.path.join("."));
      continue;
    }

    const type = field?.declaration.childForFieldName("type");
    const nested = type == null ? null : structBehind(type, resolve);
    const kept =
      nested === null
        ? { shape: property, untagged: [] }
        : taggedOnly(property, nested, resolve, depth + 1);
    properties[name] = kept.shape;
    untagged.push(
      ...kept.untagged.map((one) => `${field?.path.join(".")}.${one}`),
    );
  }
  return { shape: { ...shape, properties }, untagged };
}
