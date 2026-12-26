/**
 * Which things a call hands over as a `context.Context`. A router's
 * response object is often a context too, and a handler passes it to its
 * services. A function can't respond through a parameter of that type
 * unless it turns the context back into what it was, so where suss has no
 * body to read, the type its parameter is declared with decides. A
 * function suss can read is read instead. A method of the context itself,
 * such as `ctx.Err()`, can't respond either.
 *
 * The declaration comes from an interface's method, or from the function
 * type of a field or a local name. A library suss didn't read has none.
 */

import { nameOriginsOf, typeKeysOf } from "@suss/recognize/ops";
import {
  declaredTypesOf,
  memberOf,
  resolutionProgram,
  spanOfKey,
} from "@suss/resolution";

import { joined, typeMadeBy } from "../builders.js";
import { goNodeAt } from "../factSource.js";
import { baseOfType, readName, typeKeyOf, valueKeyOf } from "../facts/names.js";
import { parameterKey, parameterSlots } from "../terminals.js";
import { localDeclarationFor } from "../values/bindings.js";
import { peelParens } from "../values/nodes.js";
import { writtenAs } from "../values/resolve.js";
import { readsVariable, writesToName } from "./writes.js";

import type { Closure, Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponseScope } from "../terminals.js";
import type { Handed } from "./handing.js";

export interface HandedAsContexts {
  readonly contexts: readonly Handed[];
  /** What each of the call's results may be, since a function can give back the context it was given. */
  readonly givenBack: readonly (Held | null)[];
}

/** A type or a declaration, and the file its names are read in. */
export interface Written {
  readonly node: GoNode;
  readonly file: string;
}

/** How many names a type is followed through, `type Request = web.Context` being one. */
const MAX_NAMES = 8;

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "type_spec",
  "type_alias",
]);

export function handedAsContexts(
  call: GoNode,
  handed: readonly Handed[],
  scope: GoResponseScope,
): HandedAsContexts {
  const signature = signatureOf(call, scope);
  const taken = declaredIn(signature, "parameters");
  const calledOn =
    call.childForFieldName("function")?.childForFieldName("operand") ?? null;
  const externalContext =
    signature === null && scope.functionsOf(call).length === 0
      ? externalContextRoleOf(call, scope)
      : null;
  const contexts = handed.filter(({ position, held }) => {
    if (position === "receiver") {
      return calledOn !== null && isContext(typeOf(calledOn, scope), scope);
    }
    if (typeof position !== "number") {
      return false;
    }
    if (isContext(taken[position], scope)) {
      return true;
    }
    return (
      externalContext !== null &&
      held.kind === "response" &&
      held.through === undefined &&
      held.addresses.includes(externalContext)
    );
  });
  const given = joined(contexts.map(({ held }) => held));
  const givenBack = declaredIn(signature, "result").map((type) =>
    isContext(type, scope) ? given : null,
  );
  return { contexts, givenBack };
}

/**
 * The address key (`role:context`) of a library's own context parameter when
 * `call` goes to an external package that isn't part of that library or its
 * add-ons, or null otherwise.
 */
function externalContextRoleOf(
  call: GoNode,
  scope: GoResponseScope,
): string | null {
  const { contextRole } = scope.patterns;
  if (contextRole === undefined) {
    return null;
  }
  const external = externalPackageOfCall(call, scope.file, scope, MAX_NAMES);
  if (external === null || isKnownToLibrary(external, contextRole.knownTo)) {
    return null;
  }
  return `role:${contextRole.role}`;
}

function isKnownToLibrary(
  importPath: string,
  knownTo: readonly string[],
): boolean {
  const tokens = importPath.toLowerCase().split(/[/._-]+/);
  return knownTo.some((word) => tokens.includes(word.toLowerCase()));
}

function externalPackageOfCall(
  call: GoNode,
  file: string,
  scope: GoResponseScope,
  hops: number,
): string | null {
  if (hops <= 0 || scope.functionsOf(call).length > 0) {
    return null;
  }
  const names = scope.run.facts.files.get(file);
  const raw = call.childForFieldName("function");
  const callee = raw === null ? null : peelParens(raw);
  if (names === undefined || callee === null) {
    return null;
  }
  if (callee.type === "identifier") {
    const read = readName(names, callee);
    return read.kind === "dotImport" && read.binding.scope === null
      ? read.binding.path
      : null;
  }
  if (callee.type !== "selector_expression") {
    return null;
  }
  const operand = callee.childForFieldName("operand");
  if (operand === null) {
    return null;
  }
  const bare = peelParens(operand);
  if (bare.type === "identifier") {
    const read = readName(names, bare);
    if (read.kind === "import") {
      return read.binding.scope === null ? read.binding.path : null;
    }
  }
  return externalPackageOfValue(bare, file, scope, hops - 1);
}

function externalPackageOfValue(
  node: GoNode,
  file: string,
  scope: GoResponseScope,
  hops: number,
): string | null {
  if (hops <= 0) {
    return null;
  }
  const bare = peelParens(node);
  const typed = externalPackageOfTypedValue(bare, file, scope);
  if (typed !== null) {
    return typed;
  }
  if (bare.type === "unary_expression") {
    const operand = bare.childForFieldName("operand");
    return operand === null
      ? null
      : externalPackageOfValue(operand, file, scope, hops - 1);
  }
  const made = typeMadeBy(bare);
  if (made !== null) {
    return externalPackageOfTypeNode(made, file, scope);
  }
  if (bare.type === "call_expression") {
    const [result = null] = resultTypesOf(bare, scope);
    return result === null
      ? externalPackageOfCall(bare, file, scope, hops - 1)
      : externalPackageOfTypeNode(result.node, result.file, scope);
  }
  if (bare.type !== "identifier") {
    return null;
  }
  const declared = localDeclarationFor(bare)?.name;
  if (declared !== undefined) {
    return externalPackageOfLocal(declared, file, scope, hops - 1);
  }
  const names = scope.run.facts.files.get(file);
  if (names === undefined) {
    return null;
  }
  const written = scope.source.writtenAsEach?.(valueKeyOf(names, bare)) ?? [];
  const [only] = written;
  if (written.length !== 1 || only === undefined) {
    return null;
  }
  const target = nodeAt(only, scope.run);
  return target === null
    ? null
    : externalPackageOfValue(target.node, target.file, scope, hops - 1);
}

function externalPackageOfLocal(
  declaration: GoNode,
  file: string,
  scope: GoResponseScope,
  hops: number,
): string | null {
  const writes = writesToName(declaration).filter(
    ({ value }) => value !== null && value.type !== "nil",
  );
  const seeds = writes.filter(
    ({ value }) => value !== null && !readsVariable(value, declaration),
  );
  const updates = writes.filter(
    ({ value }) => value !== null && readsVariable(value, declaration),
  );
  if (
    seeds.length === 0 ||
    !updates.every(({ value }) => isMethodChainOn(value, declaration))
  ) {
    return null;
  }
  const packages = seeds.map(({ value }) =>
    value === null
      ? null
      : externalPackageOfValue(value, file, scope, hops - 1),
  );
  const [first = null] = packages;
  return first !== null && packages.every((one) => one === first)
    ? first
    : null;
}

function isMethodChainOn(node: GoNode | null, declaration: GoNode): boolean {
  const bare = node === null ? null : peelParens(node);
  if (bare?.type !== "call_expression") {
    return false;
  }
  const operand = bare
    .childForFieldName("function")
    ?.childForFieldName("operand");
  if (operand === null || operand === undefined) {
    return false;
  }
  const inner = peelParens(operand);
  return inner.type === "identifier"
    ? localDeclarationFor(inner)?.name.id === declaration.id
    : isMethodChainOn(inner, declaration);
}

function externalPackageOfTypedValue(
  node: GoNode,
  file: string,
  scope: GoResponseScope,
): string | null {
  const { db, facts } = scope.run;
  const names = facts.files.get(file);
  if (names === undefined) {
    return null;
  }
  const modules = new Set(
    typeKeysOf(db, valueKeyOf(names, node))
      .flatMap((type) => nameOriginsOf(db, type))
      .map(({ module }) => module),
  );
  const [only, ...others] = modules;
  const isOfRun =
    only !== undefined && db.lookup("exportsAs", 0, only).length > 0;
  return only === undefined || others.length > 0 || isOfRun ? null : only;
}

function externalPackageOfTypeNode(
  type: GoNode | null,
  file: string,
  scope: GoResponseScope,
): string | null {
  const names = type === null ? undefined : scope.run.facts.files.get(file);
  if (type === null || names === undefined) {
    return null;
  }
  const base = baseOfType(type);
  if (base.type !== "qualified_type") {
    return null;
  }
  const pkg = base.childForFieldName("package");
  if (pkg === null) {
    return null;
  }
  const read = readName(names, pkg);
  return read.kind === "import" && read.binding.scope === null
    ? read.binding.path
    : null;
}

/** The context for each parameter of a function literal declared as one, since whatever runs the literal may pass on the context it was given. */
export function contextsGiven(
  { literal, scope }: Closure,
  context: Held,
): Map<string, Held> {
  const { file } = scope;
  const types = declaredIn({ node: literal, file }, "parameters");
  const keys = parameterSlots(literal)
    .filter((_, position) => isContext(types[position], scope))
    .map((name) => parameterKey(file, literal, name));
  return new Map(
    keys.flatMap((key) => (key === null ? [] : [[key, context] as const])),
  );
}

/** The type of each parameter or result a signature declares, in order. */
export function declaredIn(
  signature: Written | null,
  part: "parameters" | "result",
): Written[] {
  const list = signature?.node.childForFieldName(part) ?? null;
  if (signature === null || list === null) {
    return [];
  }
  const { file } = signature;
  if (list.type !== "parameter_list") {
    return [{ node: list, file }];
  }
  return list.namedChildren.flatMap((declaration) => {
    const type = declaration.childForFieldName("type");
    const names = declaration.childrenForFieldName("name");
    return type === null
      ? []
      : Array.from({ length: Math.max(names.length, 1) }, () => ({
          node: type,
          file,
        }));
  });
}

export function isContext(
  type: Written | null | undefined,
  scope: GoResponseScope,
): boolean {
  return typesBehind(type ?? null, scope.run).some((one) => {
    const key = keyOfType(one, scope.run);
    return (
      key !== null &&
      scope.source.importedAs(key, "context").includes("Context")
    );
  });
}

/** What declares the parameters and the results of the function a call goes to, or null when suss doesn't know. */
function signatureOf(call: GoNode, scope: GoResponseScope): Written | null {
  const written = call.childForFieldName("function");
  const callee = written === null ? null : peelParens(written);
  const declared = callee === null ? null : declarationRead(callee, scope);
  if (declared === null || declared.node.type === "method_elem") {
    return declared;
  }
  const behind = typesBehind(typeBeside(declared), scope.run);
  return behind.find(({ node }) => node.type === "function_type") ?? null;
}

/** The type written beside a name where it is declared. A name declared with `:=` has none. */
function typeBeside(declared: Written): Written | null {
  const type = declared.node.parent?.childForFieldName("type") ?? null;
  return type === null ? null : { ...declared, node: type };
}

/** The method of an interface, the field or the local name that a callee reads. */
function declarationRead(
  callee: GoNode,
  scope: GoResponseScope,
): Written | null {
  if (callee.type === "identifier") {
    const name = localDeclarationFor(callee)?.name;
    return name === undefined ? null : { node: name, file: scope.file };
  }
  const operand = callee.childForFieldName("operand");
  const member = callee.childForFieldName("field");
  const { run } = scope;
  if (operand === null || member === null) {
    return null;
  }

  for (const type of typesBehind(typeOf(operand, scope), run)) {
    const key = keyOfType(type, run);
    const found =
      key === null
        ? null
        : memberOf(run.db, key, member.text, resolutionProgram());
    if (found !== null) {
      return nodeAt(found, run);
    }
  }
  return null;
}

/** The type of each result a call gives back, or none when it can go to several functions. */
function resultTypesOf(call: GoNode, scope: GoResponseScope): Written[] {
  const [only, ...more] = scope.functionsOf(call);
  if (more.length > 0) {
    return [];
  }
  return declaredIn(
    only === undefined
      ? signatureOf(call, scope)
      : { node: only.fn, file: only.names.path },
    "result",
  );
}

/** The type of a name declared without one, as in `user, err := users.Find(id)`, from the call that gives it its value. */
function typeGivenBack(node: GoNode, scope: GoResponseScope): Written | null {
  const declared =
    node.type === "identifier" ? localDeclarationFor(node)?.name : undefined;
  if (declared === undefined) {
    return null;
  }
  const first = writesToName(declared).find(
    ({ target }) => target.id === declared.id,
  );
  if (first?.value?.type !== "call_expression") {
    return null;
  }
  const { taken } = first;
  const position = taken?.from === "results" ? taken.position : 0;
  return resultTypesOf(first.value, scope)[position] ?? null;
}

/** The type an expression is declared with, or null when it has none or several. */
function typeOf(node: GoNode, scope: GoResponseScope): Written | null {
  const { run, names } = scope;
  if (node.type === "call_expression") {
    return resultTypesOf(node, scope)[0] ?? null;
  }
  const declared =
    node.type === "identifier" ? declarationRead(node, scope) : null;
  const beside = declared === null ? null : typeBeside(declared);
  if (beside !== null) {
    return beside;
  }
  // The rules leave a parameter's type out when an argument passed to it has none, so they come second.
  const key = valueKeyOf(names, node);
  const own = run.db.lookup("instanceOf", 0, key).map((row) => String(row[1]));
  const [type, ...others] = new Set(
    own.length > 0 ? own : declaredTypesOf(run.db, key),
  );
  return type === undefined || others.length > 0
    ? typeGivenBack(node, scope)
    : declaredAs(type, run);
}

/** The type, and each one it is declared as in turn. */
function typesBehind(type: Written | null, run: GoRun): Written[] {
  const all: Written[] = [];
  let at = type;
  while (at !== null && all.length < MAX_NAMES) {
    all.push(at);
    const key = keyOfType(at, run);
    const next = key === null ? null : declaredAs(key, run);
    at = next?.node.id === at.node.id ? null : next;
  }
  return all;
}

/** The type written after the name in a type's declaration, or the type itself where it is written in place. */
function declaredAs(
  typeKey: string,
  run: GoRun,
  names = MAX_NAMES,
): Written | null {
  const key = writtenAs(run.db, typeKey, () => true) ?? aliasedAs(typeKey, run);
  const found = key === null ? null : nodeAt(key, run);
  if (key === null || names === 0) {
    return null;
  }

  if (found === null) {
    return declaredAs(key, run, names - 1);
  }

  if (!TYPE_DECLARATIONS.has(found.node.type)) {
    return found;
  }
  const node = found.node.childForFieldName("type");
  return node === null ? null : { ...found, node };
}

/** What an alias is another name for, in this package or in one of the run it imports. The rules find a declared type and stop at a library's. */
function aliasedAs(typeKey: string, { db }: GoRun): string | null {
  const exported = db
    .lookup("readsProperty", 0, typeKey)
    .flatMap(([, from, name]) =>
      db
        .lookup("imports", 0, String(from))
        .flatMap(([, module]) => db.lookup("exportsAs", 0, String(module)))
        .filter((row) => row[1] === name)
        .map((row) => String(row[2])),
    );
  const bound = db.lookup("binds", 0, typeKey).map((row) => String(row[1]));
  return [...bound, ...exported][0] ?? null;
}

function keyOfType({ node, file }: Written, run: GoRun): string | null {
  const names = run.facts.files.get(file);
  return names === undefined ? null : typeKeyOf(names, node);
}

function nodeAt(key: string, run: GoRun): Written | null {
  const file = spanOfKey(key)?.file;
  const node = goNodeAt(run.db, key);
  return file === undefined || node === null ? null : { node, file };
}
