/**
 * What one program does with net/http's default ServeMux by name: whether
 * it puts another router in `http.DefaultServeMux`, and whether it hands
 * the ServeMux to something suss can't follow, which may serve it.
 *
 *     http.HandleFunc("/old", list)
 *     http.DefaultServeMux = http.NewServeMux()
 *     http.HandleFunc("/x", show)
 *
 * `/old` is on the first ServeMux and `/x` on the second. A server with
 * no handler reads the variable at each request, so it serves `/x`. suss
 * can order two places only in one function, or when one of them runs
 * before `main` does.
 */

import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
  statementListOf,
} from "./facts/names.js";
import { valueAssigned } from "./fieldSets.js";
import { parametersWritten } from "./handlerTypes.js";
import { importsOf } from "./nameUses.js";
import { functionRun } from "./routerTypes.js";
import { argumentsOf } from "./values/expressions.js";

import type { Database } from "@suss/datalog";
import type { SharedRouter } from "./libraryRouters.js";
import type { NameUses, Written } from "./nameUses.js";
import type { GoNode } from "./parser.js";

/** Which of a program's ServeMuxes a place in the source uses: the one before every assignment, the one after, or either. */
export type Phase = "before" | "after" | "unsettled";

export interface SharedUses {
  /** The statements that put another router in the variable, with the router, in the order they were read. */
  readonly replacedBy: readonly Replacement[];
  /** Which ServeMux a registration is on. */
  readonly phaseOf: (registration: GoNode | null, file: string) => Phase;
  /** Which ServeMux an imported package registers on, which it does before any `init` of the program's own. */
  readonly phaseOfImport: (spec: GoNode, file: string) => Phase;
  /** Which ServeMux the program hands on wherever it names the variable as a value. */
  readonly handedOn: Phase;
  /** Whether the ServeMux of a phase, or the only one for null, goes somewhere suss can't follow. */
  readonly escapes: (phase: Phase | null) => boolean;
}

export interface Replacement extends Written {
  readonly value: GoNode | null;
}

/** How many names and parameters the ServeMux is followed through. */
const DEPTH = 8;

/** What the production files `isIn` picks do with the library's own router. */
export function sharedUses(
  shared: SharedRouter,
  isIn: (file: string) => boolean,
  uses: () => NameUses,
  db: Database,
): SharedUses {
  const named = shared.named.filter(({ file }) => isIn(file.path));
  const replacedBy = named.flatMap(({ node, file }): Replacement[] => {
    const value = valueAssigned(node);
    const statement = node.parent?.parent ?? null;
    return value === undefined || statement === null
      ? []
      : [{ node: statement, file, value }];
  });
  const isRegistering = ({ node }: Written): boolean => {
    const member = node.parent;
    return (
      member?.type === "selector_expression" &&
      member.childForFieldName("operand")?.id === node.id &&
      shared.roles.has(member.childForFieldName("field")?.text ?? "")
    );
  };
  const values = named.filter(
    (one) => valueAssigned(one.node) === undefined && !isRegistering(one),
  );
  const phaseAt = (node: GoNode, file: string): Phase =>
    agreed(replacedBy.map((one) => phaseBeside(node, file, one)));
  const handedOn = agreed(
    values.map(({ node, file }) => phaseAt(node, file.path)),
  );

  /** Whether a value is in the arguments of a registration on the ServeMux itself, which opens no way in to it from outside. */
  const isMountedOnIt = (value: GoNode, file: string): boolean => {
    for (let at = value; at.parent?.type === "argument_list"; ) {
      const call = at.parent.parent;
      const role = call
        ?.childForFieldName("function")
        ?.childForFieldName("field");
      if (call === null) {
        return false;
      }
      if (shared.roles.has(role?.text ?? "") && isDirect(call, file, db)) {
        return true;
      }
      at = call;
    }
    return false;
  };

  /** Whether every use of a value is a registration on it, or a name or a parameter it goes into whose uses are. */
  const onlyRegisters = (use: Written, depth: number): boolean => {
    if (depth > DEPTH) {
      return false;
    }
    const { node, file } = use;
    if (isRegistering(use) || isMountedOnIt(node, file.path)) {
      return true;
    }
    const list = node.parent;
    const around = list?.parent ?? null;
    if (list?.type === "argument_list" && around !== null) {
      const run = functionRun(nodeKey(file.path, around), db);
      const at = argumentsOf(around).findIndex((one) => one.id === node.id);
      const name = run === null ? null : parametersWritten(run.node)[at]?.name;
      return name === null || name === undefined || run === null
        ? false
        : usesInside(run.node, name).every((one) =>
            onlyRegisters(one, depth + 1),
          );
    }
    const declared = nameGiven(node);
    return (
      declared !== null &&
      usesOf(declared, file).every((one) => onlyRegisters(one, depth + 1))
    );
  };

  const usesOf = (declared: GoNode, file: Written["file"]): Written[] => {
    const written = uses().names.get(declared.text) ?? [];
    const isLocal = enclosingFunction(declared) !== null;
    const here = written.filter(
      (one) =>
        one.node.id !== declared.id &&
        one.file.packageDir === file.packageDir &&
        (isLocal
          ? localDeclarationOf(one.node)?.declaration.name.id === declared.id
          : localDeclarationOf(one.node) === null),
    );
    const elsewhere = (uses().members.get(declared.text) ?? []).filter(
      ({ node, file: from }) =>
        importsOf(node.childForFieldName("operand"), from.path, db).length > 0,
    );
    return isLocal ? here : [...here, ...elsewhere];
  };

  const usesInside = (fn: GoNode, name: string): Written[] =>
    (uses().names.get(name) ?? []).filter(({ node }) => {
      const declared = localDeclarationOf(node);
      return (
        declared?.scope.id === fn.id && declared.declaration.name.id !== node.id
      );
    });

  return {
    replacedBy,
    handedOn,
    phaseOfImport: phaseAt,
    phaseOf: (registration, file) =>
      registration !== null && isDirect(registration, file, db)
        ? phaseAt(registration, file)
        : handedOn,
    escapes: (phase) =>
      values.some((one) => {
        const at = phaseAt(one.node, one.file.path);
        const mayBeIt = phase === null || at === phase || at === "unsettled";
        return mayBeIt && !onlyRegisters(one, 0);
      }),
  };
}

/** Whether a call registers through the package, as `http.HandleFunc` and `http.DefaultServeMux.Handle` do, and so reads the variable there. */
function isDirect(call: GoNode, file: string, db: Database): boolean {
  const on =
    call.childForFieldName("function")?.childForFieldName("operand") ?? null;
  return (
    importsOf(on, file, db).length > 0 ||
    importsOf(on?.childForFieldName("operand") ?? null, file, db).length > 0
  );
}

function agreed(phases: readonly Phase[]): Phase {
  const [first = "unsettled", ...rest] = phases;
  return rest.every((one) => one === first) ? first : "unsettled";
}

/** Whether a place in the source always runs before a statement, always after it, or neither. */
function phaseBeside(
  node: GoNode,
  file: string,
  { node: statement, file: from }: Replacement,
): Phase {
  const fn = enclosingFunction(statement);
  const own = enclosingFunction(node);
  if (fn === null) {
    return "unsettled";
  }
  // An assignment in a branch may not run, and then what comes before it is still on the ServeMux that is served.
  const always = statement.parent?.id === statementListOf(fn)?.id;
  if (file === from.path && own?.id === fn.id) {
    if (isRepeated(statement, fn)) {
      return "unsettled";
    }
    if (node.startIndex >= statement.endIndex) {
      return "after";
    }
    return always ? "before" : "unsettled";
  }
  const [runs, sets] = [orderOf(own), orderOf(fn)];
  if (runs === null || sets === null || runs === sets) {
    return "unsettled";
  }
  if (runs > sets) {
    return "after";
  }
  return always ? "before" : "unsettled";
}

/** When a function's body runs: 0 for a variable's value, 1 for `init`, 2 for `main`, and null for any other. */
function orderOf(fn: GoNode | null): number | null {
  if (fn === null) {
    return 0;
  }
  const name = fn.childForFieldName("name")?.text;
  const at = ["init", "main"].indexOf(name ?? "");
  return fn.type === "function_declaration" && at >= 0 ? at + 1 : null;
}

function isRepeated(node: GoNode, within: GoNode): boolean {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.id === within.id) {
      return false;
    }
    if (at.type === "for_statement") {
      return true;
    }
  }
  return false;
}

/** The name a value is declared as, in `mux := http.DefaultServeMux` or a `var`, or null when it goes anywhere else. */
function nameGiven(value: GoNode): GoNode | null {
  const list = value.parent;
  const statement = list?.type === "expression_list" ? list.parent : null;
  if (list === null || statement === null || list.namedChildren.length !== 1) {
    return null;
  }
  if (statement.type === "short_var_declaration") {
    const left = statement.childForFieldName("left")?.namedChildren ?? [];
    return left.length === 1 ? (left[0] ?? null) : null;
  }
  const names = statement.childrenForFieldName("name");
  return statement.type === "var_spec" && names.length === 1
    ? (names[0] ?? null)
    : null;
}
