/**
 * Which declaration each read of a name in Go source refers to, and the
 * key the facts join that name on.
 *
 * A package-level name is keyed on its package and the name, so a read
 * in any file of the package is the same key. An import is keyed on its
 * file, since Go scopes an import to the file that writes it. A name
 * declared in a function is keyed on the block that declares it, and is
 * in scope from the end of the statement that declares it, so `x := x + 1`
 * in an inner block reads the outer `x`. Each write to a name is settled
 * with the policy in @suss/resolution, as the Python adapter settles one.
 * The README says how test code and build constraints change the keys.
 */

import {
  startsAtName,
  valueLeftByWrites,
  writesRunInOrder,
} from "@suss/resolution";

import type { Database } from "@suss/datalog";
import type { ChainReads, NameReads, NameWrite } from "@suss/resolution";
import type { MockReason } from "../mocks.js";
import type { GoNode } from "../parser.js";
import type { GoRelease } from "../standardLibrary.js";
import type { PropertyWrites } from "./stores.js";

/** A node's key: its file and byte span, the way every tree-sitter adapter keys one. */
export function nodeKey(file: string, node: GoNode): string {
  return `${file}:${node.startIndex}-${node.endIndex}`;
}

/** The key of a name declared in the scope keyed `scope`. */
export function nameKey(scope: string, name: string): string {
  return `${scope}#${name}`;
}

/** Go's blank identifier, which declares nothing and is never read. */
export const BLANK = "_";

/**
 * The names Go declares in its universe block. A package or a block can
 * declare one of them again, so they are looked up last.
 */
const UNIVERSE = new Set([
  "any",
  "append",
  "bool",
  "byte",
  "cap",
  "clear",
  "close",
  "comparable",
  "complex",
  "complex128",
  "complex64",
  "copy",
  "delete",
  "error",
  "false",
  "float32",
  "float64",
  "imag",
  "int",
  "int16",
  "int32",
  "int64",
  "int8",
  "iota",
  "len",
  "make",
  "max",
  "min",
  "new",
  "nil",
  "panic",
  "print",
  "println",
  "real",
  "recover",
  "rune",
  "string",
  "true",
  "uint",
  "uint16",
  "uint32",
  "uint64",
  "uint8",
  "uintptr",
]);

export function isUniverseName(name: string): boolean {
  return UNIVERSE.has(name);
}

/** Only a name starting with a capital letter can be read from another package. */
export function isExported(name: string): boolean {
  const first = name.codePointAt(0);
  if (first === undefined) {
    return false;
  }
  const letter = String.fromCodePoint(first);
  return letter !== letter.toLowerCase() && letter === letter.toUpperCase();
}

/** How a name declared inside a function came to be declared. */
export type LocalKind =
  | "parameter"
  | "receiver"
  | "result"
  | "typeParameter"
  | "variable"
  | "constant"
  | "type"
  | "caseVariable";

export interface LocalDeclaration {
  readonly kind: LocalKind;
  /** The identifier that declares the name. */
  readonly name: GoNode;
  /** The offset where the name comes into scope. */
  readonly from: number;
}

/**
 * The names one scope declares. A name a `:=` declares again in the
 * same block is the same variable, so the first declaration is kept.
 */
type ScopeTable = Map<string, LocalDeclaration>;

export const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  "function_declaration",
  "method_declaration",
  "func_literal",
]);

/** The statements and clauses that open an implicit block of their own. */
const STATEMENT_SCOPES = new Set([
  "if_statement",
  "for_statement",
  "expression_switch_statement",
  "type_switch_statement",
  "select_statement",
  "expression_case",
  "default_case",
  "type_case",
  "communication_case",
]);

/** A generic type declares its type parameters in a scope of its own. */
const TYPE_DECLARATIONS = new Set(["type_spec", "type_alias"]);

/** Whether a node opens a scope. A function's body block is the function's own scope. */
export function opensScope(node: GoNode): boolean {
  if (FUNCTION_TYPES.has(node.type) || STATEMENT_SCOPES.has(node.type)) {
    return true;
  }

  if (node.type === "block") {
    return !FUNCTION_TYPES.has(node.parent?.type ?? "");
  }
  return (
    TYPE_DECLARATIONS.has(node.type) &&
    node.childForFieldName("type_parameters") !== null
  );
}

/** The nearest node around `node` that opens a scope, or null at package level. */
export function enclosingScope(node: GoNode): GoNode | null {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (opensScope(at)) {
      return at;
    }
  }
  return null;
}

/** The nearest function around `node`, a function literal included. */
export function enclosingFunction(node: GoNode): GoNode | null {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (FUNCTION_TYPES.has(at.type)) {
      return at;
    }
  }
  return null;
}

function namedChildOfType(node: GoNode, type: string): GoNode | null {
  return node.namedChildren.find((child) => child.type === type) ?? null;
}

/** The statements a block, a case or a function body lists, in order. */
export function statementListOf(scope: GoNode): GoNode | null {
  const owner = FUNCTION_TYPES.has(scope.type)
    ? scope.childForFieldName("body")
    : scope;
  return owner === null ? null : namedChildOfType(owner, "statement_list");
}

/** Whether a statement, an assignment or a clause writes its left side with `:=`. */
export function declaresWithColon(node: GoNode): boolean {
  return node.children.some((child) => !child.isNamed && child.type === ":=");
}

/** The identifiers on the left of `a, b := ...`, `a, b = ...` or a range or receive clause. */
export function leftNames(node: GoNode): GoNode[] {
  const left = node.childForFieldName("left");
  return left === null
    ? []
    : left.namedChildren.filter((child) => child.type === "identifier");
}

/** Each `var_spec` or `const_spec` of a declaration, whether written alone or in a parenthesized list. */
export function specsOf(declaration: GoNode): GoNode[] {
  return declaration.namedChildren.flatMap((child) =>
    child.type.endsWith("_spec_list") ? [...child.namedChildren] : [child],
  );
}

/**
 * Each spec of a var or const declaration with its declared type and
 * its values. A const spec with neither a type nor a value repeats the
 * spec before it, so it takes that spec's type and expressions.
 */
export function typedSpecsOf(declaration: GoNode): SpecEntry[] {
  let carried: { type: GoNode | null; values: readonly GoNode[] } = {
    type: null,
    values: [],
  };
  const specs = specsOf(declaration).filter(
    (spec) => SPEC_KINDS[spec.type] !== undefined,
  );
  return specs.map((spec) => {
    const written = spec.childForFieldName("type");
    const values = spec.childForFieldName("value")?.namedChildren ?? [];
    const repeated =
      spec.type === "const_spec" && written === null && values.length === 0;
    if (!repeated) {
      carried = { type: written, values };
    }
    return { spec, ...carried, repeated };
  });
}

function declare(
  into: ScopeTable,
  kind: LocalKind,
  name: GoNode,
  from: number,
): void {
  if (name.text === BLANK || into.has(name.text)) {
    return;
  }
  into.set(name.text, { kind, name, from });
}

const SPEC_KINDS: Record<string, LocalKind> = {
  var_spec: "variable",
  const_spec: "constant",
};

/** What one statement of a scope's own list declares there. */
const STATEMENT_DECLARATIONS: Record<
  string,
  (statement: GoNode, into: ScopeTable) => void
> = {
  short_var_declaration: (statement, into) => {
    for (const name of leftNames(statement)) {
      declare(into, "variable", name, statement.endIndex);
    }
  },
  var_declaration: declareSpecs,
  const_declaration: declareSpecs,
  type_declaration: (statement, into) => {
    for (const spec of statement.namedChildren) {
      const name = spec.childForFieldName("name");
      if (name !== null) {
        declare(into, "type", name, name.startIndex);
      }
    }
  },
  labeled_statement: (statement, into) => {
    const inner = statement.namedChildren.at(-1);
    if (inner !== undefined) {
      declareStatement(inner, into);
    }
  },
};

function declareSpecs(statement: GoNode, into: ScopeTable): void {
  for (const spec of specsOf(statement)) {
    // A comment between the specs of a group is a named node too.
    const kind = SPEC_KINDS[spec.type];
    if (kind !== undefined) {
      for (const name of spec.childrenForFieldName("name")) {
        declare(into, kind, name, spec.endIndex);
      }
    }
  }
}

function declareStatement(statement: GoNode | null, into: ScopeTable): void {
  if (statement !== null) {
    STATEMENT_DECLARATIONS[statement.type]?.(statement, into);
  }
}

function declareStatementsOf(owner: GoNode, into: ScopeTable): void {
  for (const statement of statementListOf(owner)?.namedChildren ?? []) {
    declareStatement(statement, into);
  }
}

/** The names each parameter declaration of a list writes, unnamed ones left out. */
export function parameterNamesIn(list: GoNode | null): GoNode[] {
  return (list?.namedChildren ?? []).flatMap((parameter) =>
    parameter.childrenForFieldName("name"),
  );
}

/** A receiver's or a field's type with its pointer and parentheses taken off. */
export function baseOfType(type: GoNode): GoNode {
  const wrapped =
    type.type === "pointer_type" || type.type === "parenthesized_type"
      ? type.namedChildren[0]
      : undefined;
  return wrapped === undefined ? type : baseOfType(wrapped);
}

/** The type parameters a generic function or type declares, and the ones a method's receiver names. */
function typeParameterNames(owner: GoNode): GoNode[] {
  const list = owner.childForFieldName("type_parameters");
  const declared = (list?.namedChildren ?? []).flatMap((parameter) =>
    parameter.childrenForFieldName("name"),
  );
  const receiverType = owner
    .childForFieldName("receiver")
    ?.namedChildren[0]?.childForFieldName("type");
  const generic =
    receiverType === undefined || receiverType === null
      ? null
      : baseOfType(receiverType);
  const named =
    generic?.type === "generic_type"
      ? generic
          .descendantsOfType("type_identifier")
          .filter((name) => name.parent?.type === "type_elem")
      : [];
  return [...declared, ...named];
}

function readFunctionScope(fn: GoNode, into: ScopeTable): void {
  for (const name of typeParameterNames(fn)) {
    declare(into, "typeParameter", name, fn.startIndex);
  }

  // A parameter is in scope in the body alone, so the type of
  // `user user.User` is still read off the package.
  const from = fn.childForFieldName("body")?.startIndex ?? fn.endIndex;
  for (const name of parameterNamesIn(fn.childForFieldName("receiver"))) {
    declare(into, "receiver", name, from);
  }

  for (const name of parameterNamesIn(fn.childForFieldName("parameters"))) {
    declare(into, "parameter", name, from);
  }

  const result = fn.childForFieldName("result");
  if (result?.type === "parameter_list") {
    for (const name of parameterNamesIn(result)) {
      declare(into, "result", name, from);
    }
  }
  declareStatementsOf(fn, into);
}

function readForScope(loop: GoNode, into: ScopeTable): void {
  for (const clause of loop.namedChildren) {
    if (clause.type === "for_clause") {
      declareStatement(clause.childForFieldName("initializer"), into);
    }

    if (clause.type === "range_clause" && declaresWithColon(clause)) {
      for (const name of leftNames(clause)) {
        declare(into, "variable", name, clause.endIndex);
      }
    }
  }
}

/**
 * A clause of a type switch declares the switch's alias again, as one of
 * the clause's type. It is in scope after the types the clause lists.
 */
function readClauseScope(clause: GoNode, into: ScopeTable): void {
  const owner = clause.parent;
  const alias =
    owner?.type === "type_switch_statement"
      ? owner.childForFieldName("alias")
      : null;
  const from =
    clause.childrenForFieldName("type").at(-1)?.endIndex ?? clause.startIndex;
  for (const name of alias?.namedChildren ?? []) {
    declare(into, "caseVariable", name, from);
  }
  declareStatementsOf(clause, into);
}

function readCommunicationScope(clause: GoNode, into: ScopeTable): void {
  const received = clause.childForFieldName("communication");
  if (received?.type === "receive_statement" && declaresWithColon(received)) {
    for (const name of leftNames(received)) {
      declare(into, "variable", name, received.endIndex);
    }
  }
  declareStatementsOf(clause, into);
}

function readInitializerScope(statement: GoNode, into: ScopeTable): void {
  declareStatement(statement.childForFieldName("initializer"), into);
}

function readTypeScope(spec: GoNode, into: ScopeTable): void {
  for (const name of typeParameterNames(spec)) {
    declare(into, "typeParameter", name, spec.startIndex);
  }
}

const SCOPE_READERS: Record<string, (node: GoNode, into: ScopeTable) => void> =
  {
    function_declaration: readFunctionScope,
    method_declaration: readFunctionScope,
    func_literal: readFunctionScope,
    block: declareStatementsOf,
    if_statement: readInitializerScope,
    for_statement: readForScope,
    expression_switch_statement: readInitializerScope,
    type_switch_statement: readInitializerScope,
    expression_case: readClauseScope,
    default_case: readClauseScope,
    type_case: readClauseScope,
    communication_case: readCommunicationScope,
    type_spec: readTypeScope,
    type_alias: readTypeScope,
  };

const tables = new WeakMap<GoNode, ScopeTable>();

/** The names a scope declares itself, read once per scope. */
export function scopeTableOf(
  scope: GoNode,
): ReadonlyMap<string, LocalDeclaration> {
  const known = tables.get(scope);
  if (known !== undefined) {
    return known;
  }
  const table: ScopeTable = new Map();
  SCOPE_READERS[scope.type]?.(scope, table);
  tables.set(scope, table);
  return table;
}

/** The names a function's signature declares, in scope only in its body. */
const SIGNATURE_KINDS: ReadonlySet<LocalKind> = new Set([
  "parameter",
  "receiver",
  "result",
]);

/** Whether a declaration is in scope at `read`, or is the one `read` makes itself in a signature. */
function inScopeAt(declaration: LocalDeclaration, read: GoNode): boolean {
  return (
    declaration.from <= read.startIndex ||
    (SIGNATURE_KINDS.has(declaration.kind) &&
      declaration.name.startIndex === read.startIndex)
  );
}

/** The innermost scope around `read` that declares its name before it. */
export function localDeclarationOf(
  read: GoNode,
): { scope: GoNode; declaration: LocalDeclaration } | null {
  for (let at = read.parent; at !== null; at = at.parent) {
    if (!opensScope(at)) {
      continue;
    }

    const declaration = scopeTableOf(at).get(read.text);
    if (declaration !== undefined && inScopeAt(declaration, read)) {
      return { scope: at, declaration };
    }
  }
  return null;
}

/** Which sides of a package declare a name at package level. */
export interface DeclaringSides {
  readonly production: boolean;
  readonly tests: boolean;
}

/**
 * A package's own names, as a file of it reads them. `testView` keys the
 * names a test file reads when test code declares them too, and is null
 * when no test file of a package with production files declares any.
 */
export interface GoPackageNames {
  readonly key: string;
  readonly testView: string | null;
  readonly names: ReadonlyMap<string, DeclaringSides>;
  /** The names the package declares as a type or an alias, so `new(x)` can tell a type from a value. */
  readonly typeNames: ReadonlySet<string>;
  /** The ones among them that are a function's type, as `type Visitor func(n int)` is. */
  readonly functionTypes: ReadonlySet<string>;
  /** The names it declares with `var`, so `table[kind](x)` can tell an index from a generic type. */
  readonly variableNames: ReadonlySet<string>;
  /** Whether the package has production files, which read `key`. */
  readonly production: boolean;
}

/** What one import binds in its file. */
export interface GoImportBinding {
  /** The alias written, or the package name the import binds, `_` or `.`. */
  readonly name: string;
  readonly path: string;
  readonly spec: GoNode;
  /**
   * The package scope in this run whose exports a reader of the import
   * sees. Null for a package outside the run, and for test code that a
   * production file imports.
   */
  readonly scope: string | null;
  /** The names that package exports, for a dot import of one in the run. */
  readonly exported: ReadonlySet<string> | null;
  /** The names that package declares as a type or an alias. Null for a package outside the run. */
  readonly types: ReadonlySet<string> | null;
  /** The ones among them that are a function's type. */
  readonly functionTypes: ReadonlySet<string> | null;
}

/** What a file can read: its package's names and its own imports. */
export interface GoFileNames {
  readonly path: string;
  readonly inTests: boolean;
  /** Why a file whose name does not make it test code is a mock or a test helper. */
  readonly mock: MockReason | null;
  /** The Go release whose standard library the file's module asks for. */
  readonly goRelease: GoRelease;
  readonly package: GoPackageNames;
  /** Each named import, by the name it binds. */
  readonly imports: ReadonlyMap<string, GoImportBinding>;
  readonly dotImports: readonly GoImportBinding[];
}

/** The key a package-level name has when `file` reads it. */
export function packageNameKey(file: GoFileNames, name: string): string {
  const { testView, key, names } = file.package;
  const useView =
    file.inTests && testView !== null && names.get(name)?.tests === true;
  return nameKey(useView ? testView : key, name);
}

/** Whether a package-level declaration of `name` is in scope for `file`. */
function packageDeclares(file: GoFileNames, name: string): boolean {
  const sides = file.package.names.get(name);
  if (sides === undefined) {
    return false;
  }
  return sides.production || (file.inTests && sides.tests);
}

/**
 * What a read of a name refers to. `undeclared` is a name no scope the
 * run read declares, keyed on the package, where a file the run could
 * not read may declare it.
 */
export type NameRead =
  | {
      kind: "local";
      key: string;
      scope: GoNode;
      declaration: LocalDeclaration;
    }
  | { kind: "package"; key: string }
  | { kind: "import"; key: string; binding: GoImportBinding }
  | {
      kind: "dotImport";
      key: string;
      binding: GoImportBinding;
      name: string;
    }
  | { kind: "universe" }
  | { kind: "undeclared"; key: string };

/** What the name `read` spells refers to, in `file`. */
export function readName(file: GoFileNames, read: GoNode): NameRead {
  const name = read.text;
  const local = localDeclarationOf(read);
  if (local !== null) {
    return {
      kind: "local",
      key: nameKey(nodeKey(file.path, local.scope), name),
      ...local,
    };
  }

  if (packageDeclares(file, name)) {
    return { kind: "package", key: packageNameKey(file, name) };
  }

  const binding = file.imports.get(name);
  if (binding !== undefined) {
    return { kind: "import", key: nameKey(file.path, name), binding };
  }

  if (isUniverseName(name)) {
    return { kind: "universe" };
  }
  return (
    dotImportRead(file, name) ?? {
      kind: "undeclared",
      key: packageNameKey(file, name),
    }
  );
}

/**
 * A name a dot import brings in. A package in the run says which names it
 * exports. A package outside it cannot, so its names are taken only when
 * the file has one such import and nothing else declares the name.
 */
function dotImportRead(file: GoFileNames, name: string): NameRead | null {
  if (!isExported(name)) {
    return null;
  }
  const read = (binding: GoImportBinding): NameRead => ({
    kind: "dotImport",
    key: nameKey(file.path, name),
    binding,
    name,
  });
  const fromRun = file.dotImports.find(
    (binding) => binding.exported?.has(name) === true,
  );
  if (fromRun !== undefined) {
    return read(fromRun);
  }
  const outside = file.dotImports.filter(
    (binding) => binding.exported === null,
  );
  const [only] = outside;
  return outside.length === 1 && only !== undefined ? read(only) : null;
}

/**
 * The key a value written as `expression` joins on: a name's key, or the
 * node's own. The x of `new(x)` is a name the grammar parses as a type.
 */
export function valueKeyOf(file: GoFileNames, expression: GoNode): string {
  const value = peeledValue(file, expression);
  if (value.type === "identifier" || value.type === "type_identifier") {
    const read = readName(file, value);
    if (read.kind !== "universe") {
      return read.key;
    }
  }
  return nodeKey(file.path, value);
}

/**
 * The wrappers that leave a value the one inside them. A pointer is the
 * value it points to here, since Go reads a field or a method through
 * either one the same way.
 */
const PEELS: Record<
  string,
  (file: GoFileNames, node: GoNode) => GoNode | null
> = {
  parenthesized_expression: (_file, node) => node.namedChildren[0] ?? null,
  literal_element: (_file, node) => node.namedChildren[0] ?? null,
  unary_expression: (_file, node) => {
    const operator = node.childForFieldName("operator")?.text;
    return operator === "&" || operator === "*"
      ? node.childForFieldName("operand")
      : null;
  },
  call_expression: (file, node) => newOfValue(file, node),
  index_expression: (file, node) => genericFunctionOf(file, node),
};

/**
 * The `Map` of `Map[int]`, a generic function with its type written out.
 * The grammar parses `Map[int](xs, fn)` the way it parses a call of a
 * table's entry, `steps[kind](xs, fn)`, so what the index refers to
 * decides.
 */
export function genericFunctionOf(
  file: GoFileNames,
  expression: GoNode,
): GoNode | null {
  const index = expression.childForFieldName("index");
  return index !== null && indexesByType(file, index)
    ? expression.childForFieldName("operand")
    : null;
}

/** Whether an index is a type, `int` or `*Order`. One the file can't place is taken for a value. */
function indexesByType(file: GoFileNames, index: GoNode): boolean {
  if (index.type === "unary_expression") {
    const operand = index.childForFieldName("operand");
    return (
      index.childForFieldName("operator")?.text === "*" &&
      operand !== null &&
      indexesByType(file, operand)
    );
  }

  if (index.type !== "identifier") {
    return false;
  }
  const read = readName(file, index);
  const placed = read.kind !== "undeclared" && read.kind !== "dotImport";
  return placed && READS_A_TYPE[read.kind](read, index.text, file);
}

/** The expression a value is written as once the wrappers around it are taken off. */
export function peeledValue(file: GoFileNames, expression: GoNode): GoNode {
  const inner = PEELS[expression.type]?.(file, expression) ?? null;
  return inner === null ? expression : peeledValue(file, inner);
}

/**
 * The argument of `new(x)` when x is a value, which Go 1.26 allows. The
 * grammar parses the argument as a type either way, so what x is
 * declared as decides.
 */
export function newOfValue(file: GoFileNames, call: GoNode): GoNode | null {
  const argument = builtinArgument(file, call, "new");
  return argument !== null && !spellsType(file, argument) ? argument : null;
}

/** The one argument of a call of the builtin `name`, when the call is one. */
export function builtinArgument(
  file: GoFileNames,
  call: GoNode,
  name: string,
): GoNode | null {
  const callee = call.childForFieldName("function");
  if (callee?.type !== "identifier" || callee.text !== name) {
    return null;
  }

  if (readName(file, callee).kind !== "universe") {
    return null;
  }
  return call.childForFieldName("arguments")?.namedChildren[0] ?? null;
}

/** Whether the x of `new(x)` is a type, by the kind of declaration it refers to. */
const READS_A_TYPE: Record<
  NameRead["kind"],
  (read: NameRead, name: string, file: GoFileNames) => boolean
> = {
  local: (read) =>
    read.kind === "local" &&
    (read.declaration.kind === "type" ||
      read.declaration.kind === "typeParameter"),
  package: (_read, name, file) => file.package.typeNames.has(name),
  import: () => false,
  dotImport: () => true,
  universe: () => true,
  undeclared: () => true,
};

/**
 * Whether the argument of `new` spells a type. `cfg.Timeout` is a type
 * when `cfg` is an import and a field read when it is a value.
 */
function spellsType(file: GoFileNames, argument: GoNode): boolean {
  if (argument.type === "qualified_type") {
    return (
      importedPackageOf(file, argument.childForFieldName("package")) !== null
    );
  }

  if (argument.type !== "type_identifier") {
    return argument.type.endsWith("_type");
  }
  const read = readName(file, argument);
  return READS_A_TYPE[read.kind](read, argument.text, file);
}

/** The field a wrapping type keeps the type it wraps under, or null for its first child. */
const WRAPPING_TYPES: Record<string, string | null> = {
  pointer_type: null,
  parenthesized_type: null,
  generic_type: "type",
};

const TYPE_KEYS: Record<
  string,
  (file: GoFileNames, type: GoNode) => string | null
> = {
  type_identifier: (file, type) => {
    const read = readName(file, type);
    if (read.kind === "universe") {
      return null;
    }
    return read.kind === "local" && read.declaration.kind === "typeParameter"
      ? null
      : read.key;
  },
  qualified_type: (file, type) =>
    importedPackageOf(file, type.childForFieldName("package")) === null
      ? null
      : nodeKey(file.path, type),
  struct_type: typeObjectKeyOf,
  interface_type: typeObjectKeyOf,
  slice_type: typeObjectKeyOf,
  array_type: typeObjectKeyOf,
  implicit_length_array_type: typeObjectKeyOf,
  map_type: typeObjectKeyOf,
  channel_type: typeObjectKeyOf,
};

/**
 * The object a type written out in full is: its type spec when the spec
 * declares it, `type Rules []Rule`, else the type itself.
 */
export function typeObjectKeyOf(file: GoFileNames, type: GoNode): string {
  const spec = type.parent;
  return spec?.type === "type_spec" &&
    spec.childForFieldName("type")?.id === type.id
    ? nodeKey(file.path, spec)
    : nodeKey(file.path, type);
}

/**
 * The key of the type an `instanceOf` row points to, or null when the
 * type has no members a read could find: a function type, a universe
 * type or a type parameter. The members of a slice, a map or a channel
 * type are the elements a range clause or an index reads.
 */
export function typeKeyOf(file: GoFileNames, type: GoNode): string | null {
  const wraps = WRAPPING_TYPES[type.type];
  if (wraps !== undefined) {
    const inner =
      wraps === null ? type.namedChildren[0] : type.childForFieldName(wraps);
    return inner === undefined || inner === null
      ? null
      : typeKeyOf(file, inner);
  }
  return TYPE_KEYS[type.type]?.(file, type) ?? null;
}

/** The import a package name in a qualified type or a selector refers to, when it refers to one. */
export function importedPackageOf(
  file: GoFileNames,
  name: GoNode | null,
): { key: string; binding: GoImportBinding } | null {
  const read = name === null ? null : readName(file, name);
  return read?.kind === "import" ? read : null;
}

/** The statement types whose left side is written and not read. */
const WRITES_ITS_LEFT: Record<string, (statement: GoNode) => boolean> = {
  short_var_declaration: () => true,
  range_clause: () => true,
  receive_statement: () => true,
  // `x += 1` reads x before it writes it.
  assignment_statement: (statement) =>
    statement.childForFieldName("operator")?.text === "=",
};

/** The field of its parent that makes an identifier a declaration rather than a read. */
const DECLARING_FIELDS: Record<string, string> = {
  var_spec: "name",
  const_spec: "name",
  parameter_declaration: "name",
  variadic_parameter_declaration: "name",
  type_parameter_declaration: "name",
  function_declaration: "name",
};

/**
 * Whether an identifier reads its name, rather than declaring it,
 * writing it, or spelling a field of a struct literal.
 */
export function isNameRead(name: GoNode): boolean {
  const parent = name.parent;
  if (name.text === BLANK || parent === null) {
    return false;
  }

  if (DECLARING_FIELDS[parent.type] === name.fieldName) {
    return false;
  }

  if (parent.type === "expression_list" && parent.fieldName === "alias") {
    return false;
  }

  const statement = parent.parent;
  if (
    parent.type === "expression_list" &&
    parent.fieldName === "left" &&
    statement !== null
  ) {
    return !(WRITES_ITS_LEFT[statement.type]?.(statement) ?? false);
  }
  return !isFieldKey(name);
}

/**
 * A key of a struct literal, `Server{repo: r}`, spells a field. A key of
 * a map literal is an expression, so only a literal whose type is a map
 * reads its keys. A named type that is a map is taken for a struct.
 */
export function isFieldKey(name: GoNode): boolean {
  const element = name.parent;
  if (element?.type !== "literal_element" || element.fieldName !== "key") {
    return false;
  }
  const literal = element.parent?.parent;
  return (
    literal?.type === "literal_value" &&
    literalTypeOf(literal)?.type !== "map_type"
  );
}

/** Which field of a composite type gives the type of a literal written inside it. */
function elementField(outerType: GoNode, element: GoNode): string {
  if (outerType.type !== "map_type") {
    return "element";
  }
  return element.fieldName === "key" ? "key" : "value";
}

/** The type a literal value is written for, through the element types of the literals around it. */
export function literalTypeOf(literal: GoNode): GoNode | null {
  const parent = literal.parent;
  if (parent?.type === "composite_literal") {
    return parent.childForFieldName("type");
  }

  const keyed = parent?.parent;
  const outer = keyed?.type === "keyed_element" ? keyed.parent : keyed;
  if (parent?.type !== "literal_element" || outer?.type !== "literal_value") {
    return null;
  }
  const outerType = literalTypeOf(outer);
  if (outerType === null) {
    return null;
  }
  const inner = outerType.childForFieldName(elementField(outerType, parent));
  return inner === null ? null : baseOfType(inner);
}

/** The part of an expression read first, for the walk that asks whether a write narrows its own name. */
const READ_FIRST: Record<string, string> = {
  call_expression: "function",
  selector_expression: "operand",
  index_expression: "operand",
  slice_expression: "operand",
  type_assertion_expression: "operand",
};

function readFirst(node: GoNode): GoNode | null {
  if (node.type === "parenthesized_expression") {
    return node.namedChildren[0] ?? null;
  }
  const field = READ_FIRST[node.type];
  return field === undefined ? null : node.childForFieldName(field);
}

/** What the shared name walks need to know about Go's grammar. */
export const NAME_READS: NameReads<GoNode> & ChainReads<GoNode> = {
  nameTypes: new Set(["identifier"]),
  laterBodies: FUNCTION_TYPES,
  childrenOf: (node) => [...node.children],
  isRead: isNameRead,
  readFirst,
};

/** A value built where it is written, so two writes of different ones can be told apart. */
export function constructionText(value: GoNode): string | null {
  const built =
    value.type === "call_expression" ||
    value.type === "composite_literal" ||
    (value.type === "unary_expression" &&
      value.childForFieldName("operand")?.type === "composite_literal");
  return built ? value.text.replace(/\s+/g, " ").trim() : null;
}

/**
 * What one write gives a name. `key` is what the value joins on and
 * `node` the expression it comes from. `part` is the position the write
 * takes out of that expression's result, as each name of `a, b := f()`
 * does, so writes of one call at two positions are told apart.
 */
export interface WrittenValue {
  readonly key: string;
  readonly node: GoNode;
  readonly part: number | null;
}

/** An expression written whole for a name. */
export function wholeValue(file: GoFileNames, node: GoNode): WrittenValue {
  return { key: valueKeyOf(file, node), node, part: null };
}

/**
 * The value a name takes as the member `member` of the value keyed
 * `source`, read off the name's own identifier. Null for `_` and for a
 * target that is not a name.
 */
export function partRead(
  db: Database,
  file: GoFileNames,
  name: GoNode,
  source: { key: string; node: GoNode; member: string; part: number },
): WrittenValue | null {
  if (name.type !== "identifier" || name.text === BLANK) {
    return null;
  }
  const key = nodeKey(file.path, name);
  db.add("readsProperty", [key, source.key, source.member]);
  return { key, node: source.node, part: source.part };
}

/** `v, ok := m[k]`, `x.(T)` and `<-ch`, which give their first name the value and the second a flag. */
function isCommaOk(file: GoFileNames, value: GoNode): boolean {
  const inner = peeledValue(file, value);
  if (inner.type === "unary_expression") {
    return inner.childForFieldName("operator")?.text === "<-";
  }
  return (
    inner.type === "index_expression" ||
    inner.type === "type_assertion_expression"
  );
}

/**
 * What the write of the name at `index` of `names` gives it, from the
 * values on the right. With a value per name, each gets its own. One
 * call for several names gives each the call's result at its position.
 * `v, ok := m[k]` gives v the entry and ok a flag no expression states.
 */
export function valueForName(
  db: Database,
  file: GoFileNames,
  names: readonly GoNode[],
  values: readonly GoNode[],
  index: number,
): WrittenValue | null {
  const own = values.length === names.length ? values[index] : undefined;
  if (own !== undefined) {
    return wholeValue(file, own);
  }
  const [only] = values;
  const name = names[index];
  if (values.length !== 1 || only === undefined || name === undefined) {
    return null;
  }

  if (isCommaOk(file, only)) {
    return index === 0 ? wholeValue(file, only) : null;
  }
  return partRead(db, file, name, {
    key: valueKeyOf(file, only),
    node: only,
    member: String(index),
    part: index,
  });
}

/** A var or const spec with the type and the values its names are written with. */
export interface SpecEntry {
  readonly spec: GoNode;
  readonly type: GoNode | null;
  /** The expressions on the right, or for a const spec that writes none, those of the spec it repeats. */
  readonly values: readonly GoNode[];
  readonly repeated: boolean;
}

/**
 * What the name at `index` of a spec is given. A const spec that repeats
 * an expression using `iota` counts again, so the name's own identifier
 * is its value, a written value the value engine reads back with this
 * spec's count.
 */
export function specValueAt(
  db: Database,
  file: GoFileNames,
  entry: SpecEntry,
  index: number,
): WrittenValue | null {
  const names = entry.spec.childrenForFieldName("name");
  if (!entry.repeated) {
    return valueForName(db, file, names, entry.values, index);
  }
  const carried = entry.values[index];
  const name = names[index];
  if (carried === undefined || name === undefined) {
    return null;
  }

  if (
    carried.type !== "iota" &&
    carried.descendantsOfType("iota").length === 0
  ) {
    return wholeValue(file, carried);
  }
  const key = nodeKey(file.path, name);
  db.add("writtenValue", [key]);
  return { key, node: name, part: null };
}

/** The key of the nil a variable starts with, as in `var visit func(n int)`, or null for one declared with a value. */
export function startingNil(file: GoFileNames, spec: SpecEntry): string | null {
  return spec.values.length === 0 ? nilOfType(file, spec.type) : null;
}

/**
 * The key of the nil a variable of a function type starts with, or null
 * for a variable of any other type. The type's own node gives the key,
 * since nothing in the source spells this nil.
 */
export function nilOfType(
  file: GoFileNames,
  type: GoNode | null,
): string | null {
  return type !== null && isFunctionType(file, type)
    ? nodeKey(file.path, type)
    : null;
}

/** Whether a type is a function's, written out or declared as one in this run, `type Visitor func(n int)`. */
export function isFunctionType(file: GoFileNames, type: GoNode): boolean {
  const base =
    type.type === "parenthesized_type" ? type.namedChildren[0] : type;
  if (base?.type === "qualified_type") {
    const imported = importedPackageOf(file, base.childForFieldName("package"));
    const name = base.childForFieldName("name")?.text ?? "";
    return imported?.binding.functionTypes?.has(name) === true;
  }

  if (base?.type !== "type_identifier") {
    return base?.type === "function_type";
  }
  const read = readName(file, base);
  if (read.kind === "local") {
    const declared =
      read.declaration.name.parent?.childForFieldName("type") ?? null;
    return (
      read.declaration.kind === "type" &&
      declared !== null &&
      isFunctionType(file, declared)
    );
  }
  return read.kind === "package" && file.package.functionTypes.has(base.text);
}

/**
 * One write to a name. `value` is the key of what it writes, or null when
 * the write states no value of its own: a declaration with no value, the
 * flag of `v, ok := m[k]`, `x++` or `x += 1`. `startsNil` is the key of
 * the nil such a declaration leaves in a variable of a function type.
 * Calling nil panics, so a call runs what another write put there.
 * `given` marks a parameter's first value, which a caller passes.
 */
interface RawWrite {
  readonly value: string | null;
  readonly startsNil: string | null;
  readonly node: GoNode | null;
  readonly part: number | null;
  readonly narrows: boolean;
  readonly given: boolean;
  readonly at: GoNode;
  readonly direct: boolean;
}

/**
 * `q = q.Where(c)` and `xs = append(xs, x)`, which change what the name
 * already has rather than replace it.
 */
function narrowsName(file: GoFileNames, node: GoNode, name: string): boolean {
  if (node.type !== "call_expression") {
    return false;
  }

  if (startsAtName(node, name, NAME_READS)) {
    return true;
  }
  const appended = builtinArgument(file, node, "append");
  return appended !== null && startsAtName(appended, name, NAME_READS);
}

/** What a name has before the body writes it: a caller's argument, or a zero value, which `startsNil` keys for a function type. */
type NameStart = Pick<RawWrite, "given" | "startsNil">;

export const GIVEN_BY_CALLER: NameStart = { given: true, startsNil: null };

interface KeyWrites {
  readonly name: string;
  /** The statement list the writes are ordered in, or null for a package-level name. */
  readonly list: GoNode | null;
  readonly start: NameStart | null;
  readonly writes: RawWrite[];
}

/**
 * The writes to some names, collected and then settled. Any file that
 * imports a package can write its variables, so nothing about those is
 * settled before every package is read.
 */
export class NameWrites {
  private readonly byKey = new Map<string, KeyWrites>();

  /** A write `at` makes of `value`, in `file`, to the name keyed `key`. */
  write(
    file: GoFileNames,
    key: string,
    name: string,
    write: {
      value: WrittenValue | null;
      startsNil?: string | null;
      at: GoNode;
      scope: GoNode | null;
    },
  ): void {
    const list = write.scope === null ? null : statementListOf(write.scope);
    const value = write.value;
    this.entry(key, name, list).writes.push({
      value: value?.key ?? null,
      startsNil: write.startsNil ?? null,
      node: value?.node ?? null,
      part: value?.part ?? null,
      narrows: value !== null && narrowsName(file, value.node, name),
      given: false,
      at: write.at,
      direct: list !== null && write.at.parent === list,
    });
  }

  /** A declaration of a package-level name, which runs in no order with the others. */
  declare(
    key: string,
    name: string,
    given: { value: string | null; startsNil: string | null; at: GoNode },
  ): void {
    const { value, startsNil, at } = given;
    this.entry(key, name, null).writes.push({
      value,
      startsNil,
      node: null,
      part: null,
      narrows: false,
      given: false,
      at,
      direct: false,
    });
  }

  /**
   * A parameter, which starts with what its caller passed, or a named
   * result, which starts with its zero value.
   */
  starts(key: string, name: string, fn: GoNode, start: NameStart): void {
    const existing = this.byKey.get(key);
    this.byKey.set(key, {
      name,
      list: statementListOf(fn),
      start,
      writes: existing?.writes ?? [],
    });
  }

  private entry(key: string, name: string, list: GoNode | null): KeyWrites {
    const existing = this.byKey.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created: KeyWrites = { name, list, start: null, writes: [] };
    this.byKey.set(key, created);
    return created;
  }

  /** One fact per name, settled the way every adapter settles a name's writes. */
  emit(db: Database): void {
    for (const [key, entry] of this.byKey) {
      const writes = withStart(entry);
      if (writes.length > 0) {
        emitWrites(db, key, entry, writes);
      } else if (entry.start?.given === false) {
        // A named result the body never writes is only a declaration.
        db.add("noValue", [key]);
      }
    }
  }
}

/** The writes with the value the name starts with put first, when the body writes it at all. */
function withStart(entry: KeyWrites): readonly RawWrite[] {
  const first = entry.writes[0];
  if (entry.start === null || first === undefined) {
    return entry.writes;
  }
  const start: RawWrite = {
    ...entry.start,
    value: null,
    node: null,
    part: null,
    narrows: false,
    at: first.at,
    direct: false,
  };
  return [start, ...entry.writes];
}

function emitWrites(
  db: Database,
  key: string,
  entry: KeyWrites,
  writes: readonly RawWrite[],
): void {
  const settled = settledValue(entry, writes);
  if (settled === null) {
    emitCandidates(db, key, writes);
    return;
  }
  db.add(writes.length === 1 ? "binds" : "endsHolding", [key, settled]);
}

function describeWrite(write: RawWrite, name: string): NameWrite {
  const node = write.node;
  const built = node === null ? null : constructionText(node);
  return {
    value: write.given ? name : (write.value ?? write.startsNil),
    placeholder:
      write.startsNil !== null || (node?.type === "nil" && write.part === null),
    construction:
      built === null || write.part === null ? built : `${built}[${write.part}]`,
    narrowsName: write.narrows,
  };
}

function settledValue(
  entry: KeyWrites,
  writes: readonly RawWrite[],
): string | null {
  const [only] = writes;
  if (writes.length === 1 && only !== undefined) {
    return only.value;
  }
  const ordered =
    entry.list !== null &&
    writesRunInOrder(entry.list, entry.name, writes, NAME_READS);
  return valueLeftByWrites(
    writes.map((write) => describeWrite(write, entry.name)),
    ordered,
  );
}

/**
 * Each value a write put in a name the writes leave unsettled. A write
 * stating no value of its own is `writesUnstated`, and when every write
 * stated one, `writesAllStated` lets a reader take each of them. A
 * parameter's first value comes from its callers, so a parameter written
 * again gets neither.
 */
function emitCandidates(
  db: Database,
  key: string,
  writes: readonly RawWrite[],
): void {
  let unstated = false;
  let stated = 0;
  for (const write of writes) {
    if (write.startsNil !== null && writes.length > 1) {
      db.add("mayHold", [key, write.startsNil]);
      db.add("writtenValue", [write.startsNil]);
      db.add("placeholderValue", [write.startsNil]);
      continue;
    }

    if (write.value === null) {
      unstated = true;
      if (!write.given) {
        db.add("writesUnstated", [key]);
      }
      continue;
    }

    if (!write.narrows) {
      db.add("mayHold", [key, write.value]);
      stated += 1;
    }
  }

  if (!unstated && stated > 0) {
    db.add("writesAllStated", [key]);
  }
}

/** What emitting the facts of one file needs. */
export interface GoFactContext {
  readonly db: Database;
  readonly file: GoFileNames;
  /** The writes to names declared inside this package's functions. */
  readonly writes: NameWrites;
  /** The writes to package-level names, over every package. */
  readonly packageWrites: NameWrites;
  readonly stores: PropertyWrites;
}

function rightValues(statement: GoNode): readonly GoNode[] {
  return statement.childForFieldName("right")?.namedChildren ?? [];
}

/**
 * The key of `name` when `statement` declares it inside a function, as
 * `:=`, a local `var` or a range clause does, or null at package level.
 */
export function localNameKey(
  path: string,
  statement: GoNode,
  name: string,
): string | null {
  const scope = enclosingScope(statement);
  return scope === null ? null : nameKey(nodeKey(path, scope), name);
}

/** Write each name a statement declares, in the scope the statement is written in, with its value if it has one. */
function declareInScope(
  ctx: GoFactContext,
  statement: GoNode,
  names: readonly GoNode[],
  valueAt: (index: number) => WrittenValue | null,
): void {
  const scope = enclosingScope(statement);
  if (scope === null) {
    return;
  }
  names.forEach((name, index) => {
    const key = localNameKey(ctx.file.path, statement, name.text);
    if (key !== null && name.type === "identifier" && name.text !== BLANK) {
      ctx.writes.write(ctx.file, key, name.text, {
        value: valueAt(index),
        at: statement,
        scope,
      });
    }
  });
}

/** A write to a name declared before the statement, found the way a read of it is. */
function writeExisting(
  ctx: GoFactContext,
  statement: GoNode,
  name: GoNode,
  value: WrittenValue | null,
): void {
  const target = writeTargetOf(ctx.file, name);
  if (target !== null) {
    const writes = target.scope === null ? ctx.packageWrites : ctx.writes;
    writes.write(ctx.file, target.key, name.text, {
      value,
      at: statement,
      scope: target.scope,
    });
  }
}

/** The key of the variable `hooks.OnSave` writes in another package of the run. A test's write stays out of what production code reads. */
function importedVariable(
  file: GoFileNames,
  selector: GoNode,
): { key: string; scope: null } | null {
  const operand = selector.childForFieldName("operand");
  const field = selector.childForFieldName("field");
  const imported =
    operand?.type === "identifier" ? importedPackageOf(file, operand) : null;
  const scope = imported?.binding.scope ?? null;
  return scope === null || field === null || file.inTests
    ? null
    : { key: nameKey(scope, field.text), scope: null };
}

/**
 * The key a write to `name` lands on, and the scope that declares it, or
 * null when the write is to a field, an element, or a name suss keeps no
 * writes for.
 */
function writeTargetOf(
  file: GoFileNames,
  name: GoNode,
): { key: string; scope: GoNode | null } | null {
  if (name.type === "selector_expression") {
    return importedVariable(file, name);
  }

  if (name.type !== "identifier" || name.text === BLANK) {
    return null;
  }
  const read = readName(file, name);
  if (read.kind === "local") {
    return { key: read.key, scope: read.scope };
  }
  const packageLevel = read.kind === "package" || read.kind === "undeclared";
  return packageLevel && !testWriteSeenByProduction(file, read.key, name.text)
    ? { key: read.key, scope: null }
    : null;
}

/**
 * A test that sets a package variable, such as a clock it swaps out,
 * must not change what production code reads from it. Test code keeps
 * the writes to names in the test view, which production never reads.
 */
function testWriteSeenByProduction(
  file: GoFileNames,
  key: string,
  name: string,
): boolean {
  return (
    file.inTests &&
    file.package.production &&
    key === nameKey(file.package.key, name)
  );
}

/** `a, b := 1, 2` declares both, and `a, b := f()` gives each a position of the call's result. */
export function collectShortVar(ctx: GoFactContext, statement: GoNode): void {
  const names = leftNames(statement);
  const values = rightValues(statement);
  declareInScope(ctx, statement, names, (index) =>
    valueForName(ctx.db, ctx.file, names, values, index),
  );
}

/** `x = v` writes v. `x += v` writes a value no expression states. */
export function collectAssignment(ctx: GoFactContext, statement: GoNode): void {
  const targets = statement.childForFieldName("left")?.namedChildren ?? [];
  const values = rightValues(statement);
  const plain = statement.childForFieldName("operator")?.text === "=";
  targets.forEach((target, index) => {
    writeExisting(
      ctx,
      statement,
      target,
      plain ? valueForName(ctx.db, ctx.file, targets, values, index) : null,
    );
  });
}

/** `x++` and `x--`. */
export function collectStep(ctx: GoFactContext, statement: GoNode): void {
  const target = statement.namedChildren[0];
  if (target !== undefined) {
    writeExisting(ctx, statement, target, null);
  }
}

/** A var or const declaration inside a function. One at package level is a package item instead. */
export function collectLocalSpecs(
  ctx: GoFactContext,
  declaration: GoNode,
): void {
  const scope = enclosingScope(declaration);
  if (scope === null) {
    return;
  }
  const scopeKey = nodeKey(ctx.file.path, scope);
  for (const entry of typedSpecsOf(declaration)) {
    const names = entry.spec.childrenForFieldName("name");
    const typeKey =
      entry.type === null ? null : typeKeyOf(ctx.file, entry.type);
    names.forEach((name, index) => {
      if (name.text === BLANK) {
        return;
      }
      const key = nameKey(scopeKey, name.text);
      ctx.writes.write(ctx.file, key, name.text, {
        value: specValueAt(ctx.db, ctx.file, entry, index),
        startsNil: startingNil(ctx.file, entry),
        at: declaration,
        scope,
      });
      if (typeKey !== null) {
        ctx.db.add("instanceOf", [key, typeKey]);
      }
    });
  }
}

/**
 * The member a range clause's name at `index` reads off what it ranges
 * over. A slice's and a map's second name is its element, a map's first
 * name is its key, and a channel's one name is what it receives. An
 * index reads the second, and a receive the first.
 */
export function rangeMember(index: number): string {
  return `range ${index}`;
}

export const ELEMENT_MEMBER = rangeMember(1);

export const RECEIVED_MEMBER = rangeMember(0);

/**
 * A range clause gives each name the member of what it ranges over at
 * the name's position, so the name has the element type of the
 * collection's declared type.
 */
export function collectRange(ctx: GoFactContext, clause: GoNode): void {
  const targets = clause.childForFieldName("left")?.namedChildren ?? [];
  const over = clause.childForFieldName("right");
  if (over === null) {
    return;
  }
  const overKey = valueKeyOf(ctx.file, over);
  const values = targets.map((target, index) =>
    partRead(ctx.db, ctx.file, target, {
      key: overKey,
      node: over,
      member: rangeMember(index),
      part: index,
    }),
  );
  const declares = declaresWithColon(clause);
  if (declares) {
    declareInScope(ctx, clause, targets, (index) => values[index] ?? null);
  }

  if (!declares) {
    targets.forEach((target, index) => {
      writeExisting(ctx, clause, target, values[index] ?? null);
    });
  }
  emitRangeElements(ctx, clause, targets, { node: over, key: overKey });
}

type CollectionKind = "list" | "map" | "channel";

const COLLECTION_KINDS: Record<string, CollectionKind> = {
  slice_type: "list",
  array_type: "list",
  implicit_length_array_type: "list",
  map_type: "map",
  channel_type: "channel",
};

/**
 * The type a value is declared with next to it: a composite literal's
 * type, or the type a local name or a parameter is declared with.
 */
function declaredTypeOf(file: GoFileNames, value: GoNode): GoNode | null {
  if (value.type === "composite_literal") {
    return value.childForFieldName("type");
  }

  if (value.type !== "identifier") {
    return null;
  }
  const read = readName(file, value);
  return read.kind === "local"
    ? (read.declaration.name.parent?.childForFieldName("type") ?? null)
    : null;
}

/** What a value is declared as next to it, or null when it isn't declared as a collection there. */
export function collectionKindOf(
  file: GoFileNames,
  over: GoNode,
): CollectionKind | null {
  const type = declaredTypeOf(file, peeledValue(file, over));
  return type === null
    ? null
    : (COLLECTION_KINDS[baseOfType(type).type] ?? null);
}

/** The key a range clause's target is written under, or null for `_` and a target that is not a name. */
function rangeTargetKey(
  ctx: GoFactContext,
  clause: GoNode,
  target: GoNode,
): string | null {
  if (target.type !== "identifier" || target.text === BLANK) {
    return null;
  }

  if (!declaresWithColon(clause)) {
    return writeTargetOf(ctx.file, target)?.key ?? null;
  }
  const scope = enclosingScope(clause);
  return scope === null
    ? null
    : nameKey(nodeKey(ctx.file.path, scope), target.text);
}

/**
 * `elementOf` for the name a range clause gives each element, and
 * `positionOf` for the index beside it. A first name is a position only
 * over a slice or an array, and a lone name is an element only over a
 * channel, so each needs the declared type of what the clause ranges
 * over, where the source writes it next to the value.
 */
function emitRangeElements(
  ctx: GoFactContext,
  clause: GoNode,
  targets: readonly GoNode[],
  over: { node: GoNode; key: string },
): void {
  const [first = null, second = null] = targets.map((target) =>
    rangeTargetKey(ctx, clause, target),
  );
  const kind = collectionKindOf(ctx.file, over.node);
  if (targets.length === 2 && second !== null) {
    ctx.db.add("elementOf", [second, over.key]);
    if (kind === "list" && first !== null) {
      ctx.db.add("positionOf", [first, second]);
    }
  }

  if (targets.length === 1 && kind === "channel" && first !== null) {
    ctx.db.add("elementOf", [first, over.key]);
  }
}

/** `case v := <-ch:` gives v the received value, and `case v, ok := <-ch:` gives ok a flag no expression states. */
export function collectReceive(ctx: GoFactContext, statement: GoNode): void {
  const targets = statement.childForFieldName("left")?.namedChildren ?? [];
  const received = statement.childForFieldName("right");
  const valueAt = (index: number): WrittenValue | null =>
    index === 0 && received !== null ? wholeValue(ctx.file, received) : null;
  if (declaresWithColon(statement)) {
    declareInScope(ctx, statement, targets, valueAt);
    return;
  }
  targets.forEach((target, index) => {
    writeExisting(ctx, statement, target, valueAt(index));
  });
}

/**
 * In `case *NotFound:` of a type switch, the switch's alias is one of
 * that type. In a clause listing several types, `nil`, or none at all,
 * the alias is the value switched on, with its type.
 */
export function emitCaseVariable(ctx: GoFactContext, clause: GoNode): void {
  const owner = clause.parent;
  const alias = owner?.childForFieldName("alias")?.namedChildren ?? [];
  const switched = owner?.childForFieldName("value") ?? null;
  const types = clause.childrenForFieldName("type");
  const [only] = types;
  const keepsSwitched =
    only === undefined || types.length > 1 || only.text === "nil";
  const typeKey = keepsSwitched ? null : typeKeyOf(ctx.file, only);
  const clauseKey = nodeKey(ctx.file.path, clause);
  for (const name of alias) {
    if (name.text === BLANK) {
      continue;
    }

    const key = nameKey(clauseKey, name.text);
    if (typeKey !== null) {
      ctx.db.add("instanceOf", [key, typeKey]);
      continue;
    }

    if (keepsSwitched && switched !== null) {
      ctx.writes.write(ctx.file, key, name.text, {
        value: wholeValue(ctx.file, switched),
        at: clause,
        scope: clause,
      });
    }
  }
}

/** `x.f` reads f off whatever x is, and `pkg.Name` reads Name off the package an import binds. */
export function emitSelector(ctx: GoFactContext, selector: GoNode): void {
  const operand = selector.childForFieldName("operand");
  const field = selector.childForFieldName("field");
  if (operand !== null && field !== null) {
    ctx.db.add("readsProperty", [
      nodeKey(ctx.file.path, selector),
      valueKeyOf(ctx.file, operand),
      field.text,
    ]);
  }
}

/**
 * `pkg.Type` in a type reads Type off the package the import binds. The
 * grammar parses `new(cfg.Timeout)` the same way when `cfg` is a value,
 * and then it reads the field off that value.
 */
export function emitQualifiedType(ctx: GoFactContext, type: GoNode): void {
  const owner = type.childForFieldName("package");
  const name = type.childForFieldName("name");
  const read = owner === null ? null : readName(ctx.file, owner);
  if (name === null || read === null || read.kind === "universe") {
    return;
  }
  ctx.db.add("readsProperty", [
    nodeKey(ctx.file.path, type),
    read.key,
    name.text,
  ]);
}

/**
 * A read of a name a dot import brings in is an import of that name, so
 * a pack matching the package's name sees it. Only a file with a dot
 * import pays for asking.
 */
export function emitDotImportRead(ctx: GoFactContext, name: GoNode): void {
  if (ctx.file.dotImports.length === 0) {
    return;
  }

  if (name.type === "identifier" && !isNameRead(name)) {
    return;
  }
  const read = readName(ctx.file, name);
  if (read.kind !== "dotImport") {
    return;
  }
  ctx.db.add("imports", [read.key, read.binding.path, read.name]);
  if (read.binding.scope !== null) {
    ctx.db.add("imports", [read.key, read.binding.scope, read.name]);
  }
}
