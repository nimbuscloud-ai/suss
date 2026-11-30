/**
 * A class from the stdlib `enum` family, read as the values its members
 * serialize to. Pydantic, FastAPI and `json.dumps` all write a member as
 * its value, so a field typed by the enum is always one of those values,
 * as with a TypeScript `enum` in the TypeScript adapter.
 *
 * The rules are Python's: which bases make an enum, which names in the
 * body are members, what `auto()` gives, and how a mixin such as `str`
 * converts each value. The adapter README lists them. When a value does
 * not settle, the enum reads as its mixin's type, or as `unknown` without
 * one, which is wider than the members. A `Flag` value can combine
 * members, so it reads as `integer`.
 */

import { takenOverUnread, writtenLiteralOf } from "@suss/values";

import { children, field } from "./ast.js";
import { evaluatedValue, moduleOf } from "./values/evaluator.js";
import { originOf } from "./values/origin.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { Origin } from "@suss/values";
import type { ClassLineage } from "./annotations.js";
import type { PyNode } from "./parser.js";

/** What an enum class reads as, and what each of its members does. */
export interface EnumReading {
  shape: TypeShape;
  /** What `Kind.name` serializes to, by member name. Null when the body does not settle which names are members. */
  members: ReadonlyMap<string, TypeShape> | null;
  /** What a member reads as when the members or its value do not settle. */
  fallback: TypeShape;
}

type Scalar = string | number | boolean | null;

interface EnumBase {
  /** The mixin the base brings, as `StrEnum` brings `str`. */
  dataType?: string;
  /** `auto()` gives the member's name lower-cased instead of a count. */
  autoNames?: boolean;
  /** A value can be several members combined. */
  combines?: boolean;
}

const ENUM_BASES: Record<string, EnumBase> = {
  Enum: {},
  ReprEnum: {},
  StrEnum: { dataType: "str", autoNames: true },
  IntEnum: { dataType: "int" },
  Flag: { combines: true },
  IntFlag: { dataType: "int", combines: true },
};

/** The builtin mixins whose values this reads, and what a value of each is. */
const DATA_TYPE_SHAPES: Record<string, TypeShape> = {
  str: { type: "text" },
  int: { type: "integer" },
  float: { type: "number" },
};

const isInteger = (value: Scalar): value is number =>
  typeof value === "number" && Number.isInteger(value);

/** The value Python's constructor for the mixin makes of a member's value, or undefined when this does not settle it. */
const CONVERSIONS: Record<string, (value: Scalar) => Scalar | undefined> = {
  // `str(1)` is "1" in both languages; a float or a bool prints differently.
  str: (value) => {
    if (typeof value === "string") {
      return value;
    }
    return isInteger(value) ? String(value) : undefined;
  },
  int: (value) => (isInteger(value) ? value : undefined),
  float: (value) => (typeof value === "number" ? value : undefined),
};

/** What the class's bases say about it, read before its members. */
interface EnumKind {
  /** The builtin mixin by name, as `DATA_TYPE_SHAPES` keys it. */
  dataType: string | null;
  autoNames: boolean;
  combines: boolean;
  /** A base or a `__new__` may change every value, so none of them settles. */
  valuesUnread: boolean;
  /** A `_generate_next_value_` of the project's own decides what `auto()` gives. */
  ownAuto: boolean;
}

/** The enum reading of a class, or null when its bases do not reach the `enum` module. */
export function enumReadingOf(
  lineage: ClassLineage,
  facts: Database | undefined,
): EnumReading | null {
  const kind = enumKindOf(lineage);
  const [cls] = lineage.classes;
  if (kind === null || cls === undefined) {
    return null;
  }
  const members = membersOf(cls, kind, facts);
  const fallback = (kind.dataType === null
    ? undefined
    : DATA_TYPE_SHAPES[kind.dataType]) ?? { type: "unknown" };
  const shapes =
    members === null ? null : members.map((each) => valueShape(kind, each.raw));

  return {
    shape: kind.combines
      ? { type: "integer" }
      : (distinctUnion(shapes) ?? fallback),
    members:
      members === null
        ? null
        : new Map(
            members.map((each) => [
              each.name,
              valueShape(kind, each.raw) ?? fallback,
            ]),
          ),
    fallback,
  };
}

/** The literal a member serializes to, or null when its value does not settle. */
function valueShape(kind: EnumKind, raw: Scalar | undefined): TypeShape | null {
  const value =
    raw === undefined || kind.valuesUnread ? undefined : convertedBy(kind, raw);
  return value === undefined ? null : literalShape(value);
}

function enumKindOf(lineage: ClassLineage): EnumKind | null {
  let isEnum = false;
  let dataType: string | null = null;
  let autoNames = false;
  let combines = false;
  let unseenBase = false;
  for (const origin of lineage.outside) {
    const base =
      origin?.module === "enum" ? ENUM_BASES[origin.name] : undefined;
    const mixin = base?.dataType ?? builtinName(origin);
    const known =
      mixin !== null && DATA_TYPE_SHAPES[mixin] !== undefined ? mixin : null;
    isEnum ||= base !== undefined;
    autoNames ||= base?.autoNames === true;
    combines ||= base?.combines === true;
    // The first data type Python finds through the bases is the one it uses.
    dataType ??= known;
    unseenBase ||=
      base === undefined && known === null && !isPlainObject(origin);
  }
  if (!isEnum) {
    return null;
  }
  return {
    dataType,
    autoNames,
    combines,
    // A base suss cannot see into may define its own `__new__` and become
    // the data type, which converts every value.
    valuesUnread:
      unseenBase ||
      lineage.classes.some((each) => bodyDefines(each, "__new__")),
    ownAuto: lineage.classes.some((each) =>
      bodyDefines(each, "_generate_next_value_"),
    ),
  };
}

function builtinName(origin: Origin | null): string | null {
  return origin?.module === "builtins" ? origin.name : null;
}

function isPlainObject(origin: Origin | null): boolean {
  return origin?.module === "builtins" && origin.name === "object";
}

function convertedBy(kind: EnumKind, raw: Scalar): Scalar | undefined {
  const convert =
    kind.dataType === null ? undefined : CONVERSIONS[kind.dataType];
  return convert === undefined ? raw : convert(raw);
}

function literalShape(value: Scalar): TypeShape {
  return value === null ? { type: "null" } : { type: "literal", value };
}

/** One variant per value, since two members with one value are one member and its alias. Null when a value did not settle or there are none. */
function distinctUnion(shapes: (TypeShape | null)[] | null): TypeShape | null {
  if (shapes === null || shapes.length === 0 || shapes.includes(null)) {
    return null;
  }
  const distinct = new Map<string, TypeShape>();
  for (const shape of shapes as TypeShape[]) {
    distinct.set(JSON.stringify(shape), shape);
  }
  const variants = [...distinct.values()];
  return variants.length === 1
    ? (variants[0] as TypeShape)
    : { type: "union", variants };
}

interface Member {
  name: string;
  /** The value as written, before the mixin converts it; undefined when it does not settle. */
  raw: Scalar | undefined;
}

/** What a statement in the class body does to the members. */
type BodyStatement = "none" | "unread" | "assignment";

/**
 * A statement that can bind a name the body never shows, such as an `if`
 * whose branches assign members, leaves the members unread. A definition
 * binds a function or a class, which is not a member.
 */
const BODY_STATEMENTS: Record<string, BodyStatement> = {
  expression_statement: "assignment",
  function_definition: "none",
  decorated_definition: "none",
  class_definition: "none",
  pass_statement: "none",
  comment: "none",
};

/** Each member in the order the body assigns it, or null when the body does not settle which names are members. */
function membersOf(
  cls: PyNode,
  kind: EnumKind,
  facts: Database | undefined,
): Member[] | null {
  const statements = children(field(cls, "body"));
  const ignored = ignoredNames(statements, facts);
  if (ignored === null) {
    return null;
  }
  const members: Member[] = [];
  // Every value assigned so far, aliases included, which is what `auto()` counts from.
  const assigned: (Scalar | undefined)[] = [];
  for (const statement of statements) {
    const what = BODY_STATEMENTS[statement.type] ?? "unread";
    if (what === "unread") {
      return null;
    }
    const inner = children(statement)[0];
    if (what === "none" || inner === undefined) {
      continue;
    }
    if (inner.type === "augmented_assignment") {
      return null;
    }
    if (inner.type !== "assignment") {
      continue;
    }
    const read = memberAssigned(inner, { members, assigned, kind, facts });
    if (read === null) {
      return null;
    }
    if (read === "notMember" || ignored.has(read.name)) {
      continue;
    }
    members.push(read);
    assigned.push(read.raw);
  }
  return members;
}

interface BodySoFar {
  members: readonly Member[];
  assigned: readonly (Scalar | undefined)[];
  kind: EnumKind;
  facts: Database | undefined;
}

/** The member an assignment makes, "notMember" when the name or the value keeps it from being one, or null when the target is more than one name. */
function memberAssigned(
  assignment: PyNode,
  body: BodySoFar,
): Member | "notMember" | null {
  const left = field(assignment, "left");
  const right = field(assignment, "right");
  if (right === null) {
    return "notMember";
  }
  if (left?.type !== "identifier" || right.type === "assignment") {
    return null;
  }
  const name = left.text;
  if (isSunder(name) || isDunder(name) || isPrivate(name)) {
    return "notMember";
  }
  const value = memberValue(name, right, body);
  return value === "notMember" ? value : { name, raw: value };
}

/** What a member is set to, undefined when it does not settle. */
function memberValue(
  name: string,
  right: PyNode,
  body: BodySoFar,
): Scalar | undefined | "notMember" {
  if (right.type === "lambda") {
    return "notMember";
  }
  // In the class body an earlier member's name is bound to its value.
  const alias =
    right.type === "identifier"
      ? body.members.find((each) => each.name === right.text)
      : undefined;
  if (alias !== undefined) {
    return alias.raw;
  }
  const call = right.type === "call" ? calledFromEnum(right) : null;
  if (call === null) {
    return settledScalar(right, body.facts);
  }
  return CALL_VALUES[call.called](name, call.node, body);
}

type CallValue = (
  name: string,
  call: PyNode,
  body: BodySoFar,
) => Scalar | undefined | "notMember";

const notMember: CallValue = () => "notMember";

/** The calls whose result the enum treats specially. A descriptor is never a member. */
const CALL_VALUES: Record<string, CallValue> = {
  auto: (name, _call, body) => autoValue(name, body),
  member: (_name, call, body) => {
    const [argument] = children(field(call, "arguments"));
    return argument === undefined
      ? undefined
      : settledScalar(argument, body.facts);
  },
  nonmember: notMember,
  descriptor: notMember,
};

const ENUM_CALLS = new Set(["auto", "member", "nonmember"]);

/** Descriptors by the module that defines them; a value Python finds a `__get__` on is not a member. */
const DESCRIPTORS = new Set([
  "builtins.property",
  "builtins.staticmethod",
  "builtins.classmethod",
  "functools.cached_property",
  "enum.property",
  "types.DynamicClassAttribute",
]);

function calledFromEnum(call: PyNode): { called: string; node: PyNode } | null {
  const callee = field(call, "function");
  const origin = callee === null ? null : originOf(callee, moduleOf(callee));
  if (origin === null) {
    return null;
  }
  if (DESCRIPTORS.has(`${origin.module}.${origin.name}`)) {
    return { called: "descriptor", node: call };
  }
  return origin.module === "enum" && ENUM_CALLS.has(origin.name)
    ? { called: origin.name, node: call }
    : null;
}

/**
 * What `auto()` gives, by the enum's `_generate_next_value_`. Python 3.13
 * counts from the largest value so far and earlier versions from the last
 * one, so a count is read only where the two agree.
 */
function autoValue(name: string, body: BodySoFar): Scalar | undefined {
  const { kind, assigned } = body;
  if (kind.ownAuto) {
    return undefined;
  }
  if (kind.autoNames) {
    return name.toLowerCase();
  }
  if (assigned.length === 0) {
    return 1;
  }
  const counted = assigned.filter(
    (value): value is number => value !== undefined && isInteger(value),
  );
  if (counted.length !== assigned.length) {
    return undefined;
  }
  const highest = Math.max(...counted);
  if (kind.combines) {
    return highest < 0 ? undefined : 2 ** bitLength(highest);
  }
  return counted.at(-1) === highest ? highest + 1 : undefined;
}

/** Python's `int.bit_length()`, for a value that is not negative. */
function bitLength(value: number): number {
  return value === 0 ? 0 : Math.floor(Math.log2(value)) + 1;
}

/** The one string, number, bool or None a value settles on through the evaluator. */
function settledScalar(
  node: PyNode,
  facts: Database | undefined,
): Scalar | undefined {
  const value = evaluatedValue(node, facts);
  return takenOverUnread(value) ? undefined : writtenLiteralOf(value);
}

/**
 * The names `_ignore_` keeps from becoming members, as a list of names or
 * one string of them separated by spaces. Null when the body sets it to
 * something that does not settle.
 */
function ignoredNames(
  statements: readonly PyNode[],
  facts: Database | undefined,
): Set<string> | null {
  const ignored = new Set<string>();
  for (const statement of statements) {
    const assignment = children(statement)[0];
    const left =
      assignment?.type === "assignment" ? field(assignment, "left") : null;
    const right =
      assignment?.type === "assignment" ? field(assignment, "right") : null;
    if (left?.text !== "_ignore_" || right === null) {
      continue;
    }
    const names = ignoreListOf(right, facts);
    if (names === null) {
      return null;
    }
    for (const each of names) {
      ignored.add(each);
    }
  }
  return ignored;
}

function ignoreListOf(
  node: PyNode,
  facts: Database | undefined,
): string[] | null {
  const items =
    node.type === "list" || node.type === "tuple" ? children(node) : [node];
  const names: string[] = [];
  for (const item of items) {
    const text = settledScalar(item, facts);
    if (typeof text !== "string") {
      return null;
    }
    names.push(...text.split(/\s+/).filter((each) => each !== ""));
  }
  return names;
}

/** Whether the class body defines a name, by a def or an assignment. */
function bodyDefines(cls: PyNode, name: string): boolean {
  return children(field(cls, "body")).some((statement) => {
    const declared =
      statement.type === "decorated_definition"
        ? field(statement, "definition")
        : statement;
    if (declared?.type === "function_definition") {
      return field(declared, "name")?.text === name;
    }
    const assignment = children(statement)[0];
    return (
      assignment?.type === "assignment" &&
      field(assignment, "left")?.text === name
    );
  });
}

/** `_name_`, which the enum keeps for its own settings. */
function isSunder(name: string): boolean {
  return (
    name.length > 2 &&
    name.startsWith("_") &&
    name.endsWith("_") &&
    name[1] !== "_" &&
    name.at(-2) !== "_"
  );
}

function isDunder(name: string): boolean {
  return (
    name.length > 4 &&
    name.startsWith("__") &&
    name.endsWith("__") &&
    name[2] !== "_" &&
    name.at(-3) !== "_"
  );
}

/** `__name`, which Python mangles and, since 3.11, does not make a member. */
function isPrivate(name: string): boolean {
  return name.startsWith("__") && !name.endsWith("__");
}
