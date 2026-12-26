/**
 * Where each variable a function declares is written, for the questions
 * the engine asks about writes: which variables a nested function
 * changes, whether a sound reader sees every write to a variable, and
 * whether two tests of a variable can see different values.
 */

import { enclosingFunction } from "../facts/names.js";
import {
  bindingNameOf,
  declaresType,
  localDeclarationFor,
} from "./bindings.js";
import { namedOf, peelParens } from "./nodes.js";

import type { GoNode } from "../parser.js";

export interface VariableWrites {
  /** Each identifier that declares or assigns the variable. */
  readonly writes: GoNode[];
  /** Whether `&x` takes its address anywhere in the function. */
  addressed: boolean;
  /** Whether a nested function assigns it, writes a field or an element of it, calls a method on it, or hands it to a call when it is a pointer. */
  changedInNested: boolean;
}

/** The statements whose left side assigns the variables written there. */
const LEFT_HOLDERS = new Set([
  "short_var_declaration",
  "assignment_statement",
  "range_clause",
  "receive_statement",
]);

const DECLARING = new Set([
  "var_spec",
  "const_spec",
  "parameter_declaration",
  "variadic_parameter_declaration",
]);

const STEPS = new Set(["inc_statement", "dec_statement"]);

const ACCESSES = new Set(["selector_expression", "index_expression"]);

type Use = "write" | "address" | "change" | "read";

function isLeftSide(list: GoNode): boolean {
  return (
    list.type === "expression_list" &&
    list.fieldName === "left" &&
    LEFT_HOLDERS.has(list.parent?.type ?? "")
  );
}

export function takesAddress(node: GoNode): boolean {
  return (
    node.type === "unary_expression" &&
    node.childForFieldName("operator")?.text === "&"
  );
}

/** The value a declaring identifier is given: the one at its position on the right, or in its spec. */
export function declaredValueOf(declaration: GoNode): GoNode | undefined {
  const parent = declaration.parent;
  if (parent === null) {
    return undefined;
  }
  if (parent.type === "expression_list") {
    const values = namedOf(parent.parent?.childForFieldName("right") ?? null);
    return values[namedOf(parent).indexOf(declaration)];
  }
  const values = namedOf(parent.childForFieldName("value"));
  return values[parent.childrenForFieldName("name").indexOf(declaration)];
}

/** Whether a local is declared as a pointer: with a pointer type, `&x` or `new(T)`. */
export function declaredAsPointer(identifier: GoNode): boolean {
  const name = localDeclarationFor(identifier)?.name;
  const type = name?.parent?.childForFieldName("type");
  if (type !== null && type !== undefined) {
    return peelParens(type).type === "pointer_type";
  }
  const value = name === undefined ? undefined : declaredValueOf(name);
  const bare = value === undefined ? null : peelParens(value);
  return (
    bare !== null &&
    (takesAddress(bare) ||
      (bare.type === "call_expression" &&
        bare.childForFieldName("function")?.text === "new"))
  );
}

/** Whether a field or element read is where the code writes, takes an address, or calls a method. */
function changedThrough(access: GoNode): boolean {
  const parent = access.parent;
  if (parent === null) {
    return false;
  }
  if (ACCESSES.has(parent.type) && access.fieldName === "operand") {
    return changedThrough(parent);
  }
  if (parent.type === "call_expression") {
    return access.fieldName === "function";
  }
  return STEPS.has(parent.type) || takesAddress(parent) || isLeftSide(parent);
}

/** What the code does with a variable where it writes its name. */
export function useOf(identifier: GoNode): Use {
  const parent = identifier.parent;
  if (parent === null) {
    return "read";
  }
  const declares =
    identifier.fieldName === "name" && DECLARING.has(parent.type);
  if (STEPS.has(parent.type) || isLeftSide(parent) || declares) {
    return "write";
  }
  if (parent.fieldName === "alias") {
    return "write";
  }
  if (takesAddress(parent)) {
    return "address";
  }
  // A call handed a pointer can write through it, as one handed `&x` can.
  if (parent.type === "argument_list" && declaredAsPointer(identifier)) {
    return "change";
  }
  const accessed =
    ACCESSES.has(parent.type) && identifier.fieldName === "operand";
  return accessed && changedThrough(parent) ? "change" : "read";
}

const writesByRoot = new WeakMap<GoNode, ReadonlyMap<string, VariableWrites>>();

/** Every variable `root` declares, by the name the engine binds it under, with how the code writes it. */
export function writesIn(root: GoNode): ReadonlyMap<string, VariableWrites> {
  const known = writesByRoot.get(root);
  if (known !== undefined) {
    return known;
  }
  const found = new Map<string, VariableWrites>();
  for (const identifier of root.descendantsOfType("identifier")) {
    const declaration = localDeclarationFor(identifier);
    if (
      declaration === null ||
      declaresType(declaration) ||
      enclosingFunction(declaration.name) !== root
    ) {
      continue;
    }
    const name = bindingNameOf(declaration.name);
    const entry = found.get(name) ?? {
      writes: [],
      addressed: false,
      changedInNested: false,
    };
    found.set(name, entry);
    const use = useOf(identifier);
    const nested = enclosingFunction(identifier) !== root;
    if (use === "write") {
      entry.writes.push(identifier);
    }
    entry.addressed ||= use === "address";
    entry.changedInNested ||= nested && use !== "read";
  }
  writesByRoot.set(root, found);
  return found;
}
