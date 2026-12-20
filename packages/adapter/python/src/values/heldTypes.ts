/**
 * Which builtin type a name's value has, as the source states it: the
 * annotation on a parameter or an assignment, or else every value the
 * function sets the name to, when each is a literal or a call of a
 * builtin that makes one. A name the source says nothing about has no
 * type here, and nothing is inferred from how the value is used.
 *
 * Whether a run writes through a value reads this, to tell a value no
 * call can change, and which builtin's methods a call on a value runs.
 */

import { genericFormOf, genericName, TYPING_MODULES } from "../annotations.js";
import { children, field } from "../ast.js";
import {
  BUILTIN_TYPES,
  BUILTINS_RETURNING_TYPE,
  IMMUTABLE_TYPES,
  TYPING_BUILTIN_TYPES,
} from "../facts/languageWords.js";
import { functionBinding, valuesSetTo } from "../facts/values.js";
import { statedTypeNodeIn } from "../receiverTypes.js";
import { moduleOf } from "./evaluator.js";
import { originOf } from "./origin.js";

import type { Origin } from "@suss/values";
import type { GenericForm } from "../annotations.js";
import type { PyNode } from "../parser.js";

/** The builtin types a value may have, and whether no call can change it. */
export interface HeldType {
  readonly types: ReadonlySet<string>;
  readonly immutable: boolean;
}

/** What the value at a node is: a name's, as the function that binds it states, or a literal's own. */
export function heldTypeAt(node: PyNode): HeldType | null {
  if (node.type !== "identifier") {
    return typeOfValue(node);
  }

  const binding = functionBinding(node);
  return binding === null ? null : heldTypeOf(binding, node.text);
}

/** What a function states for a name it binds. */
export function heldTypeOf(fn: PyNode, name: string): HeldType | null {
  const stated = statedTypeNodeIn(fn, name);
  if (stated !== null) {
    return typeOfAnnotation(stated);
  }

  const values = valuesSetTo(fn, name);
  return values.length === 0
    ? null
    : joined(
        values.map((value) => (value === null ? null : typeOfValue(value))),
      );
}

function single(type: string): HeldType {
  return { types: new Set([type]), immutable: IMMUTABLE_TYPES.has(type) };
}

/** A value that may be any of these, known only when each is. */
function joined(held: readonly (HeldType | null)[]): HeldType | null {
  const known = held.filter((one): one is HeldType => one !== null);
  if (known.length === 0 || known.length < held.length) {
    return null;
  }

  return {
    types: new Set(known.flatMap((one) => [...one.types])),
    immutable: known.every((one) => one.immutable),
  };
}

/** A tuple no call can change when none of its elements can be changed. */
function tupleOf(elements: readonly (HeldType | null)[]): HeldType {
  return {
    types: new Set(["tuple"]),
    immutable: elements.every((element) => element?.immutable === true),
  };
}

const LITERAL_TYPES: Readonly<Partial<Record<string, string>>> = {
  integer: "int",
  float: "float",
  true: "bool",
  false: "bool",
  not_operator: "bool",
  none: "None",
  list: "list",
  list_comprehension: "list",
  dictionary: "dict",
  dictionary_comprehension: "dict",
  set: "set",
  set_comprehension: "set",
};

/** What a value's own syntax says it is. */
function typeOfValue(node: PyNode): HeldType | null {
  if (node.type === "string" || node.type === "concatenated_string") {
    return single(isBytes(node) ? "bytes" : "str");
  }

  if (node.type === "parenthesized_expression") {
    const inner = node.namedChild(0);
    return inner === null ? null : typeOfValue(inner);
  }

  if (node.type === "unary_operator") {
    const operand = field(node, "argument");
    return operand === null ? null : typeOfValue(operand);
  }

  if (node.type === "tuple") {
    return tupleOf(children(node).map(typeOfValue));
  }

  if (node.type === "call") {
    return typeOfCall(node);
  }

  const type = LITERAL_TYPES[node.type];
  return type === undefined ? null : single(type);
}

/** `b"..."`, whose prefix says it is bytes. A joined string is what its first piece is. */
function isBytes(node: PyNode): boolean {
  const first = node.type === "concatenated_string" ? node.namedChild(0) : node;
  const prefix = /^[A-Za-z]*/.exec(first?.text ?? "")?.[0] ?? "";
  return prefix.toLowerCase().includes("b");
}

/** A call of the builtin that makes a value of one type, as `str(x)` or `len(x)`. */
function typeOfCall(call: PyNode): HeldType | null {
  const callee = field(call, "function");
  const origin = callee === null ? null : originOf(callee, moduleOf(callee));
  if (origin?.module !== "builtins") {
    return null;
  }

  if (origin.name === "tuple") {
    return tupleOf([null]);
  }

  const type = BUILTINS_RETURNING_TYPE.get(origin.name) ?? origin.name;
  return BUILTIN_TYPES.has(type) ? single(type) : null;
}

/** What an annotation says, read through `Optional`, `Union`, `X | Y` and the wrappers that keep the type. */
function typeOfAnnotation(node: PyNode): HeldType | null {
  if (node.type === "type") {
    const inner = node.namedChild(0);
    return inner === null ? null : typeOfAnnotation(inner);
  }

  if (node.type === "none") {
    return single("None");
  }

  if (node.type === "identifier" || node.type === "attribute") {
    return namedType(node);
  }

  if (node.type === "binary_operator" || node.type === "union_type") {
    return joined(unionMembers(node).map(typeOfAnnotation));
  }

  const generic = genericFormOf(node);
  return generic === null ? null : typeOfGeneric(generic);
}

function unionMembers(node: PyNode): PyNode[] {
  if (node.type === "union_type") {
    return children(node);
  }

  const left = field(node, "left");
  const right = field(node, "right");
  return field(node, "operator")?.text === "|" &&
    left !== null &&
    right !== null
    ? [left, right]
    : [node];
}

/** A builtin type written by name, as `str` or `typing.List`. */
function namedType(node: PyNode): HeldType | null {
  const builtin = builtinNamed(originOf(node, moduleOf(node)));
  if (builtin === "tuple") {
    return tupleOf([null]);
  }

  return builtin !== undefined && BUILTIN_TYPES.has(builtin)
    ? single(builtin)
    : null;
}

function builtinNamed(origin: Origin | null): string | undefined {
  if (origin?.module === "builtins") {
    return origin.name;
  }

  return origin !== null && TYPING_MODULES.has(origin.module)
    ? TYPING_BUILTIN_TYPES.get(origin.name)
    : undefined;
}

const firstArgument = ([first]: readonly PyNode[]): HeldType | null =>
  first === undefined ? null : typeOfAnnotation(first);

/** The generics that wrap the type a value has, each read off its arguments. */
const WRAPPING_GENERICS: Readonly<
  Partial<Record<string, (args: readonly PyNode[]) => HeldType | null>>
> = {
  Optional: (args) => joined([...args.map(typeOfAnnotation), single("None")]),
  Union: (args) => joined(args.map(typeOfAnnotation)),
  Literal: (args) => joined(args.map(typeOfValue)),
  Annotated: firstArgument,
  Final: firstArgument,
};

function typeOfGeneric(form: GenericForm): HeldType | null {
  const name = genericName(form.base);
  if (name === null) {
    return null;
  }

  const read = WRAPPING_GENERICS[name];
  if (read !== undefined) {
    return read(form.args);
  }

  const builtin = TYPING_BUILTIN_TYPES.get(name) ?? name;
  if (builtin === "tuple") {
    return tupleOf(
      form.args.filter((arg) => arg.type !== "ellipsis").map(typeOfAnnotation),
    );
  }

  return BUILTIN_TYPES.has(builtin) ? single(builtin) : null;
}
