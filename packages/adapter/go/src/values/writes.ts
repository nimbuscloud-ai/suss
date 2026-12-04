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

import type { GoNode } from "../parser.js";

export interface VariableWrites {
  /** Each identifier that declares or assigns the variable. */
  readonly writes: GoNode[];
  /** Whether `&x` takes its address anywhere in the function. */
  addressed: boolean;
  /** Whether a nested function assigns it, writes a field or an element of it, or calls a method on it. */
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

function useOf(identifier: GoNode): Use {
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
