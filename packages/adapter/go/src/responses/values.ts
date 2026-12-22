/**
 * The value a status or a body is read from. A value a function takes
 * from its caller, or from a builder it was given, stays open until the
 * reader is back at the call.
 */

import { IdSet } from "@suss/extractor";
import { isObserved } from "@suss/resolution";
import { scalarOf } from "@suss/values";

import { heldAt, keyOfLocal, ownerOf } from "../builders.js";
import { enclosingFunction, nodeKey, peeledValue } from "../facts/names.js";
import { ownNodesOfType } from "../paths/syntax.js";
import { bindingNameOf, localDeclarationFor } from "../values/bindings.js";
import {
  calledDefinition,
  evaluatedValue,
  soundValueOf,
} from "../values/evaluator.js";
import { declaredValueOf, writesIn } from "../values/writes.js";
import { variableAt, writesToName } from "./writes.js";

import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponseScope, WrittenStatusRule } from "../terminals.js";

/**
 * A value a status or a body is read from. A parameter is what the caller
 * passed, and a field is what the builder had when the function started.
 */
export type SentValue =
  | {
      readonly kind: "written";
      readonly node: GoNode;
      readonly file: GoFileNames;
    }
  | OpenValue
  | { readonly kind: "zero"; readonly text: string }
  | { readonly kind: "unsettled"; readonly text: string };

/** A field of a builder the function was given, as the builder came. */
export interface OpenField {
  readonly kind: "field";
  readonly id: string;
  readonly field: string;
  readonly text: string;
}

/** A value only the caller can say. It has no node in it, so a terminal can include one as text. */
export type OpenValue =
  | { readonly kind: "parameter"; readonly key: string; readonly text: string }
  | OpenField
  /** The status written before the function was called, and the one it sends when there was none. */
  | ({ readonly kind: "earlier" } & WrittenStatusRule);

const OPEN_MARK = "\u0001";

/** An open value as the text of a terminal's status or body, which the call that fills it reads back. */
export function openText(value: OpenValue): string {
  return `${OPEN_MARK}${JSON.stringify(value)}`;
}

export function openValueIn(text: string | null | undefined): OpenValue | null {
  return text?.startsWith(OPEN_MARK) === true
    ? (JSON.parse(text.slice(OPEN_MARK.length)) as OpenValue)
    : null;
}

/** Whether the function was passed an argument for the parameter keyed `key`, itself or as a literal in one that was. */
function isPassed(key: string, scope: GoResponseScope): boolean {
  return (
    scope.passed.has(key) ||
    (scope.outer !== undefined && isPassed(key, scope.outer))
  );
}

/**
 * The field a parameter the function writes again is followed under, as if
 * it were a builder with one field. No field of a struct has this name.
 */
export const OWN_VALUE = "";

/** The name of the parameter or variable with this key. */
export function variableNameIn(key: string): string {
  return key.slice(key.lastIndexOf("#") + 1);
}

/** The parameter a value is read from as the caller passed it, by its key, or null for any other value. */
export function parameterIn(value: SentValue): string | null {
  if (value.kind === "field" && value.field === OWN_VALUE) {
    return value.id;
  }
  return value.kind === "parameter" ? value.key : null;
}

/** The key of the parameter an identifier writes, or null for any other name. */
export function parameterKeyOf(
  identifier: GoNode,
  scope: GoResponseScope,
): string | null {
  const declaration = localDeclarationFor(identifier)?.name;
  const key =
    declaration === undefined ? null : keyOfLocal(declaration, scope.file);
  return key !== null && isPassed(key, scope) ? key : null;
}

/** The key of the parameter or status variable an identifier is, when paths are followed for what it has, or null. */
export function followedKeyOf(
  identifier: GoNode,
  scope: GoResponseScope,
): string | null {
  if (identifier.type !== "identifier") {
    return null;
  }
  const parameter = parameterKeyOf(identifier, scope);
  if (parameter !== null) {
    return parameter;
  }
  const declaration = localDeclarationFor(identifier)?.name;
  const key =
    declaration === undefined ? null : keyOfLocal(declaration, scope.file);
  return key !== null && statusVariablesOf(scope).has(key) ? key : null;
}

/** What a parameter gives where the function reads it: what the caller passed, what the path wrote to it, or no one value where a pointer or a function literal can write it. */
function parameterValue(
  identifier: GoNode,
  key: string,
  text: string,
): SentValue {
  const declaration = localDeclarationFor(identifier)?.name;
  const variable = declaration === undefined ? null : variableAt(declaration);
  if (variable?.addressed === true || variable?.changedInNested === true) {
    return { kind: "unsettled", text };
  }
  return declaration !== undefined && writesToName(declaration).length > 0
    ? { kind: "field", id: key, field: OWN_VALUE, text }
    : { kind: "parameter", key, text };
}

const statusVariables = new WeakMap<GoResponseScope, ReadonlySet<string>>();

/**
 * The keys of the function's local variables that a path decides the
 * status in, as `code` is in `code := 500; if missing { code = 404 }`.
 * They are followed the way a parameter the function writes is. Any other
 * variable is left alone, since following one more splits more paths.
 */
export function statusVariablesOf(scope: GoResponseScope): ReadonlySet<string> {
  const known = statusVariables.get(scope);
  if (known !== undefined) {
    return known;
  }
  const passed = ownNodesOfType(scope.fn, ARGUMENTS)
    .flatMap(({ namedChildren }) => namedChildren)
    .filter(({ type }) => type === "identifier")
    .flatMap((argument) => localDeclarationFor(argument)?.name ?? []);
  const keys = [...new IdSet(passed)]
    .filter((declaration) => decidesStatus(declaration, scope))
    .flatMap((declaration) => keyOfLocal(declaration, scope.file) ?? []);
  const found = new Set(keys);
  statusVariables.set(scope, found);
  return found;
}

const ARGUMENTS: ReadonlySet<string> = new Set(["argument_list"]);

/** Whether the function writes a variable of its own in several places, one of them a status, and nothing else can write it. */
function decidesStatus(declaration: GoNode, scope: GoResponseScope): boolean {
  const variable = variableAt(declaration);
  const writes = writesToName(declaration);
  return (
    enclosingFunction(declaration)?.id === scope.fn.id &&
    variable?.addressed === false &&
    !variable.changedInNested &&
    writes.length > 1 &&
    writes.some(({ target }) => target.id === declaration.id) &&
    writes.some(
      ({ value, taken }) =>
        value !== null &&
        taken === null &&
        !isMethodUnread(value, scope.run) &&
        isStatus(settledIn({ run: scope.run, known: new Map() }, value)),
    )
  );
}

/**
 * Whether a value comes from a method or a package function suss doesn't
 * read, as in `err = store.Save(order)`. Those are most of what a handler
 * writes to its variables, and evaluating one means evaluating the
 * handler up to it, for a value that is never settled.
 */
function isMethodUnread(value: GoNode, run: GoRun): boolean {
  return (
    value.type === "call_expression" &&
    value.childForFieldName("function")?.type === "selector_expression" &&
    calledDefinition(value, run.db) === null
  );
}

function isStatus(value: Scalar | null): boolean {
  return typeof value === "number" && value >= 100 && value < 600;
}

/** The value an expression gives, left open for a parameter, for a variable that decides the status and for a builder's field. */
export function valueAt(node: GoNode, scope: GoResponseScope): SentValue {
  if (isDereference(node)) {
    return { kind: "written", node, file: scope.names };
  }
  const value = peeledValue(scope.names, node);
  const key = value.type === "identifier" ? parameterKeyOf(value, scope) : null;
  if (key !== null) {
    return parameterValue(value, key, node.text);
  }
  const variable = followedKeyOf(value, scope);
  if (variable !== null) {
    return { kind: "field", id: variable, field: OWN_VALUE, text: node.text };
  }
  return (
    fieldRead(value, scope) ?? { kind: "written", node, file: scope.names }
  );
}

/** `*p`, which has whatever was last written through any pointer to the same variable. */
function isDereference(node: GoNode): boolean {
  return (
    node.type === "unary_expression" &&
    node.childForFieldName("operator")?.text === "*"
  );
}

/** The builder's field a selector reads, unsettled for one deeper than the builder's own fields. */
export function fieldRead(
  node: GoNode,
  scope: GoResponseScope,
): SentValue | null {
  const operand = node.childForFieldName("operand");
  if (node.type !== "selector_expression" || operand === null) {
    return null;
  }
  const from = heldAt(operand, scope);
  const field = node.childForFieldName("field")?.text ?? "";
  const owner = from?.kind === "builder" ? ownerOf(from, field) : null;
  if (owner !== null) {
    return { kind: "field", id: owner.id, field, text: node.text };
  }
  return (from !== null && from.kind !== "response") ||
    fieldRead(peeledValue(scope.names, operand), scope) !== null
    ? { kind: "unsettled", text: node.text }
    : null;
}

type WrittenValue = Extract<SentValue, { kind: "written" }>;

/** The number, string or bool an expression gives on every run, or null. The sound evaluator only reads locals, so what a package constant is part of is worked out here. */
export function settledScalar(
  { node }: WrittenValue,
  run: GoRun,
): Scalar | null {
  const kept = scalarsOf.get(run.db) ?? new Map<number, Scalar | null>();
  scalarsOf.set(run.db, kept);
  const before = kept.get(node.id);
  if (before !== undefined) {
    return before;
  }
  const settled = settledIn({ run, known: new Map() }, node);
  // An observer has to see what each unit asks, so nothing is kept for the next one.
  if (!isObserved(run.db)) {
    kept.set(node.id, settled);
  }
  return settled;
}

type Scalar = string | number | boolean;

/** What each expression of a run settled on. Every path to a call settles the same arguments again. */
const scalarsOf = new WeakMap<GoRun["db"], Map<number, Scalar | null>>();

interface Settling {
  readonly run: GoRun;
  /** What each expression settled on, and null for one still being settled. */
  readonly known: Map<number, Scalar | null>;
}

function settledIn(settling: Settling, node: GoNode): Scalar | null {
  const { run, known } = settling;
  const before = known.get(node.id);
  if (before !== undefined) {
    return before;
  }
  known.set(node.id, null);
  const settled =
    scalarOf(soundValueOf(node, run.db)) ??
    (SETTLED_BY[node.type] ?? fromParts)(node, settling);
  known.set(node.id, settled);
  return settled;
}

type SettledBy = (node: GoNode, settling: Settling) => Scalar | null;

/** The expressions that can have settled parts without a settled value, or the other way around. */
const SETTLED_BY: Record<string, SettledBy> = {
  identifier: (node, settling) => {
    const declaration = localDeclarationFor(node)?.name;
    if (declaration !== undefined) {
      return settledLocal(declaration, settling);
    }
    const file = fileNamesOf(node, settling.run);
    const dotted = (file?.dotImports ?? []).map(({ scope }) => scope);
    const scopes = file === null ? [] : [file.package.key, ...dotted];
    return file === null || mayBeVariable(node.text, scopes, settling.run)
      ? null
      : evaluated(node, settling);
  },
  // `http.StatusOK` and a field are written the same, and only the first starts at an import.
  selector_expression: (node, settling) => {
    const operand = node.childForFieldName("operand");
    const field = node.childForFieldName("field")?.text ?? "";
    const binding =
      operand?.type !== "identifier" || localDeclarationFor(operand) !== null
        ? undefined
        : fileNamesOf(node, settling.run)?.imports.get(operand.text);
    return binding === undefined ||
      mayBeVariable(field, [binding.scope], settling.run)
      ? null
      : evaluated(node, settling);
  },
  index_expression: () => null,
  func_literal: () => null,
  // What `*p`, `&v` and `<-codes` give isn't worked out from the operand's own value.
  unary_expression: (node, settling) =>
    ARITHMETIC.has(node.childForFieldName("operator")?.text ?? "")
      ? fromParts(node, settling)
      : null,
  call_expression: (node, settling) => {
    const called = calledDefinition(node, settling.run.db);
    return called === null
      ? fromParts(node, settling)
      : settledResult(called, settling);
  },
};

const ARITHMETIC: ReadonlySet<string> = new Set(["+", "-", "!", "^"]);

function evaluated(node: GoNode, { run }: Settling): Scalar | null {
  return scalarOf(evaluatedValue(node, run.db));
}

/** The value of an expression whose parts are all settled. A call's parts are its arguments, since its function's name has no value. */
function fromParts(node: GoNode, settling: Settling): Scalar | null {
  const parts =
    node.childForFieldName("arguments")?.namedChildren ?? node.namedChildren;
  return parts.every((part) => settledIn(settling, part) !== null)
    ? evaluated(node, settling)
    : null;
}

const RETURNS: ReadonlySet<string> = new Set(["return_statement"]);

/** The value a function gives back when every one of its returns gives the same one. */
function settledResult(fn: GoNode, settling: Settling): Scalar | null {
  const [first = null, ...others] = ownNodesOfType(fn, RETURNS).map(
    ({ namedChildren: [list] }) => {
      const [only, ...more] =
        list?.type === "expression_list" ? list.namedChildren : [list];
      return only === undefined || more.length > 0
        ? null
        : settledIn(settling, only);
    },
  );
  return others.every((other) => other === first) ? first : null;
}

/** The value of a local constant, or of a variable written once, where nothing else can write it through a pointer. */
function settledLocal(declaration: GoNode, settling: Settling): Scalar | null {
  if (declaration.parent?.type === "const_spec") {
    const value = declaredValueOf(declaration);
    return value === undefined ? null : settledIn(settling, value);
  }
  const fn = enclosingFunction(declaration);
  const [only, ...others] = writesToName(declaration);
  const isPointedTo =
    fn === null ||
    writesIn(fn).get(bindingNameOf(declaration))?.addressed !== false;
  return only === undefined ||
    others.length > 0 ||
    only.taken !== null ||
    only.value === null ||
    isPointedTo
    ? null
    : settledIn(settling, only.value);
}

/**
 * Whether a package's name may be one declared with `var`, which any
 * function of the run can write. The facts can't say, since they follow
 * `var limit = fallback` on to the constant `fallback`.
 */
function mayBeVariable(
  name: string,
  scopes: readonly (string | null)[],
  { facts }: GoRun,
): boolean {
  const byScope =
    variablesByScope.get(facts) ??
    new Map(
      [...facts.files.values()].flatMap(({ package: one }) =>
        [one.key, one.testView].map(
          (scope) => [scope, one.variableNames] as const,
        ),
      ),
    );
  variablesByScope.set(facts, byScope);
  return scopes.some(
    (scope) => scope !== null && byScope.get(scope)?.has(name) === true,
  );
}

const variablesByScope = new WeakMap<
  GoRun["facts"],
  Map<string | null, ReadonlySet<string>>
>();

const namesByRoot = new WeakMap<GoRun["read"], Map<number, GoFileNames>>();

/** What the file a node is in can see, or null for a file the run didn't read. */
function fileNamesOf(node: GoNode, { read, facts }: GoRun): GoFileNames | null {
  const byRoot =
    namesByRoot.get(read) ??
    new Map(
      read.files.flatMap(({ path, root }) => {
        const names = facts.files.get(path);
        return names === undefined ? [] : [[root.id, names] as const];
      }),
    );
  namesByRoot.set(read, byRoot);
  return byRoot.get(node.tree.rootNode.id) ?? null;
}

/** A text two values share when they send the same thing. */
export function valueKey(value: SentValue, run: GoRun): string {
  if (value.kind !== "written") {
    return JSON.stringify(value);
  }
  const settled = settledScalar(value, run);
  return settled === null
    ? nodeKey(value.file.path, value.node)
    : JSON.stringify(settled);
}
