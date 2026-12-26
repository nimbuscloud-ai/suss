/**
 * What a module binds as it loads, in the order it is written: the names,
 * the `from x import *` statements, and the writes of `__all__`.
 *
 * In Python the last binding of a name wins, so a reader that wants to
 * know whether a star or a definition decides a name needs the order, and
 * needs to know whether each one always runs. A write inside an `if`, a
 * `try`, a loop, a `match` or a `with` may be skipped, so it is marked as
 * one that doesn't always run. A `with` counts because
 * `with suppress(ImportError):` skips the rest of its body.
 */

import {
  bodyStatements,
  children,
  field,
  fields,
  nestedStatements,
  stringLiteralValue,
  stripDecorators,
} from "./ast.js";

import type { PyNode } from "./parser.js";

type Write =
  | { readonly kind: "binds" | "unbinds"; readonly name: string }
  /** `module` is as written, with its leading dots. */
  | { readonly kind: "star"; readonly module: string }
  /** A write of `__all__`, with null for names that can't be read from the source. */
  | {
      readonly kind: "lists";
      readonly names: readonly string[] | null;
      readonly adds: boolean;
    };

export type ModuleWrite = Write & { readonly always: boolean };

export function moduleWrites(root: PyNode): ModuleWrite[] {
  return writesIn(bodyStatements(root), true);
}

/** Each module a file imports `*` from, as written. */
export function starImportsIn(root: PyNode): string[] {
  return moduleWrites(root).flatMap((write) =>
    write.kind === "star" ? [write.module] : [],
  );
}

function writesIn(
  statements: readonly PyNode[],
  always: boolean,
): ModuleWrite[] {
  return statements.flatMap((stmt) => {
    const own = WRITES_OF[stmt.type]?.(stmt) ?? [];
    return [
      ...own.map((write) => ({
        ...write,
        always: always && stmt.type !== "for_statement",
      })),
      ...(DEFINITIONS.has(stmt.type)
        ? []
        : writesIn(nestedStatements(stmt), false)),
    ];
  });
}

/** A definition's body binds names in its own scope. */
const DEFINITIONS: ReadonlySet<string> = new Set([
  "function_definition",
  "class_definition",
  "decorated_definition",
]);

const WRITES_OF: Readonly<Record<string, (stmt: PyNode) => Write[]>> = {
  function_definition: definitionWrites,
  class_definition: definitionWrites,
  decorated_definition: definitionWrites,
  import_statement: (stmt) =>
    importedNames(stmt).map((name) => binds(name.split(".")[0] as string)),
  import_from_statement: importFromWrites,
  expression_statement: (stmt) => children(stmt).flatMap(expressionWrites),
  delete_statement: (stmt) =>
    children(stmt)
      .flatMap(targetNames)
      .map((name) => ({ kind: "unbinds", name })),
  for_statement: (stmt) => targetNames(field(stmt, "left")).map(binds),
  with_statement: (stmt) => openedNames(stmt).map(binds),
};

function binds(name: string): Write {
  return { kind: "binds", name };
}

function definitionWrites(stmt: PyNode): Write[] {
  const name = field(stripDecorators(stmt).definition, "name");
  return name === null ? [] : [binds(name.text)];
}

/** The names an import statement binds, with a dotted module whole. */
function importedNames(stmt: PyNode): string[] {
  return fields(stmt, "name").map((name) =>
    name.type === "aliased_import"
      ? (field(name, "alias")?.text ?? "")
      : name.text,
  );
}

function importFromWrites(stmt: PyNode): Write[] {
  const isStar = children(stmt).some((one) => one.type === "wildcard_import");
  const module = field(stmt, "module_name");
  if (isStar && module !== null) {
    return [{ kind: "star", module: module.text.replace(/\s/g, "") }];
  }
  return importedNames(stmt).map(binds);
}

const PATTERNS: ReadonlySet<string> = new Set([
  "pattern_list",
  "tuple_pattern",
  "list_pattern",
  "list_splat_pattern",
  "expression_list",
]);

/** The names a target writes. `a.b` and `a[0]` write into a value and bind no name. */
function targetNames(target: PyNode | null): string[] {
  if (target === null) {
    return [];
  }

  if (target.type === "identifier") {
    return [target.text];
  }
  return PATTERNS.has(target.type) ? children(target).flatMap(targetNames) : [];
}

function openedNames(node: PyNode): string[] {
  return children(node).flatMap((child) => {
    if (child.type === "block") {
      return [];
    }
    return child.type === "as_pattern_target"
      ? children(child).flatMap(targetNames)
      : openedNames(child);
  });
}

const ALL = "__all__";

function expressionWrites(node: PyNode): Write[] {
  if (node.type === "assignment") {
    return assignmentWrites(node);
  }

  if (node.type === "augmented_assignment") {
    return field(node, "left")?.text === ALL
      ? [
          {
            kind: "lists",
            names: listedNames(field(node, "right")),
            adds: true,
          },
        ]
      : [];
  }
  return node.type === "call" ? listCallWrites(node) : [];
}

/** `x: int` on its own declares a type and binds nothing. */
function assignmentWrites(node: PyNode): Write[] {
  const right = field(node, "right");
  if (right === null) {
    return [];
  }
  const own = targetNames(field(node, "left")).map(
    (name): Write =>
      name === ALL
        ? { kind: "lists", names: listedNames(right), adds: false }
        : binds(name),
  );
  return right.type === "assignment"
    ? [...own, ...assignmentWrites(right)]
    : own;
}

/** `__all__.extend([..])` and `__all__.append("..")`. Any other method leaves the list unread. */
function listCallWrites(call: PyNode): Write[] {
  const callee = field(call, "function");
  if (callee === null || !callee.text.startsWith(`${ALL}.`)) {
    return [];
  }
  const [only, ...rest] = written(field(call, "arguments"));
  const method = callee.text.slice(ALL.length + 1);
  if (only === undefined || rest.length > 0) {
    return [{ kind: "lists", names: null, adds: true }];
  }

  if (method === "append") {
    const name = stringLiteralValue(only);
    const names = name === null ? null : [name];
    return [{ kind: "lists", names, adds: true }];
  }
  const names = method === "extend" ? listedNames(only) : null;
  return [{ kind: "lists", names, adds: true }];
}

/** The elements of a list or a call's arguments, less any comments between them. */
function written(node: PyNode | null): PyNode[] {
  return children(node).filter((child) => child.type !== "comment");
}

function listedNames(value: PyNode | null): string[] | null {
  if (value === null || (value.type !== "list" && value.type !== "tuple")) {
    return null;
  }
  const names = written(value).map(stringLiteralValue);
  return names.every((name) => name !== null) ? names : null;
}
