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
import type { GoNode } from "../parser.js";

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
 * Each spec of a var or const declaration with its declared type. A
 * const spec with neither a type nor a value repeats the spec before
 * it, so it takes that spec's type.
 */
export function typedSpecsOf(
  declaration: GoNode,
): { spec: GoNode; type: GoNode | null }[] {
  let carried: GoNode | null = null;
  return specsOf(declaration).map((spec) => {
    const written = spec.childForFieldName("type");
    const repeats =
      spec.type === "const_spec" &&
      written === null &&
      spec.childForFieldName("value") === null;
    const type: GoNode | null = repeats ? carried : written;
    carried = type;
    return { spec, type };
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
  const from = fn.startIndex;
  for (const name of typeParameterNames(fn)) {
    declare(into, "typeParameter", name, from);
  }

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

/** A clause of a type switch declares the switch's alias again, as one of the clause's type. */
function readClauseScope(clause: GoNode, into: ScopeTable): void {
  const owner = clause.parent;
  const alias =
    owner?.type === "type_switch_statement"
      ? owner.childForFieldName("alias")
      : null;
  for (const name of alias?.namedChildren ?? []) {
    declare(into, "caseVariable", name, clause.startIndex);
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

/** The innermost scope around `read` that declares its name before it. */
export function localDeclarationOf(
  read: GoNode,
): { scope: GoNode; declaration: LocalDeclaration } | null {
  for (let at = read.parent; at !== null; at = at.parent) {
    if (!opensScope(at)) {
      continue;
    }

    const declaration = scopeTableOf(at).get(read.text);
    if (declaration !== undefined && declaration.from <= read.startIndex) {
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
}

/** What a file can read: its package's names and its own imports. */
export interface GoFileNames {
  readonly path: string;
  readonly inTests: boolean;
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

/** The key a value written as `expression` joins on: a name's key, or the node's own. */
export function valueKeyOf(file: GoFileNames, expression: GoNode): string {
  if (expression.type === "identifier") {
    const read = readName(file, expression);
    if (read.kind !== "universe") {
      return read.key;
    }
  }
  return nodeKey(file.path, expression);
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
  struct_type: (file, type) => nodeKey(file.path, type),
  interface_type: (file, type) => nodeKey(file.path, type),
};

/**
 * The key of the type an `instanceOf` row names, or null when the type
 * has no members a read could find: a slice, a map, a function type, a
 * universe type or a type parameter.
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
function literalTypeOf(literal: GoNode): GoNode | null {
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
function constructionText(value: GoNode): string | null {
  const built =
    value.type === "call_expression" ||
    value.type === "composite_literal" ||
    (value.type === "unary_expression" &&
      value.childForFieldName("operand")?.type === "composite_literal");
  return built ? value.text.replace(/\s+/g, " ").trim() : null;
}

/**
 * One write to a name. `value` is the key of what it writes, or null when
 * the write states no value of its own: a declaration with no value, an
 * element of a several-value assignment, `x++` or `x += 1`. `given` marks
 * a parameter's first value, which a caller passes.
 */
interface RawWrite {
  readonly value: string | null;
  readonly node: GoNode | null;
  readonly given: boolean;
  readonly at: GoNode;
  readonly direct: boolean;
}

interface KeyWrites {
  readonly name: string;
  /** The statement list the writes are ordered in, or null for a package-level name. */
  readonly list: GoNode | null;
  /** What the name starts with before the body writes it: a caller's argument, a zero value, or nothing. */
  readonly start: "given" | "zero" | null;
  readonly writes: RawWrite[];
}

/**
 * Every write to every name of one package, collected over all of its
 * files and then settled. A package-level name can be written from any
 * file, so nothing is settled before the whole package is read.
 */
export class NameWrites {
  private readonly byKey = new Map<string, KeyWrites>();

  /** A write `at` makes of `value`, in `file`, to the name keyed `key`. */
  write(
    file: GoFileNames,
    key: string,
    name: string,
    write: { value: GoNode | null; at: GoNode; scope: GoNode | null },
  ): void {
    const list = write.scope === null ? null : statementListOf(write.scope);
    this.entry(key, name, list).writes.push({
      value: write.value === null ? null : valueKeyOf(file, write.value),
      node: write.value,
      given: false,
      at: write.at,
      direct: list !== null && write.at.parent === list,
    });
  }

  /** A declaration of a package-level name, which runs in no order with the others. */
  declare(key: string, name: string, value: string | null, at: GoNode): void {
    this.entry(key, name, null).writes.push({
      value,
      node: null,
      given: false,
      at,
      direct: false,
    });
  }

  /**
   * A parameter, which starts with what its caller passed, or a named
   * result, which starts with its zero value. Neither needs a fact until
   * the body writes it.
   */
  starts(key: string, name: string, fn: GoNode, start: "given" | "zero"): void {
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
    value: null,
    node: null,
    given: entry.start === "given",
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
    emitCandidates(db, key, entry.name, writes);
    return;
  }
  db.add(writes.length === 1 ? "binds" : "endsHolding", [key, settled]);
}

function describeWrite(write: RawWrite, name: string): NameWrite {
  const node = write.node;
  return {
    value: write.given ? name : write.value,
    placeholder: node?.type === "nil",
    construction: node === null ? null : constructionText(node),
    narrowsName:
      node?.type === "call_expression" && startsAtName(node, name, NAME_READS),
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
  name: string,
  writes: readonly RawWrite[],
): void {
  let unstated = false;
  let stated = 0;
  for (const write of writes) {
    if (write.value === null) {
      unstated = true;
      if (!write.given) {
        db.add("writesUnstated", [key]);
      }
      continue;
    }

    if (!describeWrite(write, name).narrowsName) {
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
  readonly writes: NameWrites;
}

/** The value written for the name at `index` of `count`, when each name has a value of its own. */
function positional(
  values: readonly GoNode[],
  count: number,
  index: number,
): GoNode | null {
  return values.length === count ? (values[index] ?? null) : null;
}

function rightValues(statement: GoNode): readonly GoNode[] {
  return statement.childForFieldName("right")?.namedChildren ?? [];
}

/** Write each name a statement declares, in the scope the statement is written in, with its value if it has one. */
function declareInScope(
  ctx: GoFactContext,
  statement: GoNode,
  names: readonly GoNode[],
  valueAt: (index: number) => GoNode | null,
): void {
  const scope = enclosingScope(statement);
  if (scope === null) {
    return;
  }
  const scopeKey = nodeKey(ctx.file.path, scope);
  names.forEach((name, index) => {
    if (name.text !== BLANK) {
      ctx.writes.write(ctx.file, nameKey(scopeKey, name.text), name.text, {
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
  value: GoNode | null,
): void {
  const target = writeTargetOf(ctx.file, name);
  if (target !== null) {
    ctx.writes.write(ctx.file, target.key, name.text, {
      value,
      at: statement,
      scope: target.scope,
    });
  }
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

/** `a, b := 1, 2` declares both, and `a, b := f()` declares both with no value of their own. */
export function collectShortVar(ctx: GoFactContext, statement: GoNode): void {
  const names = leftNames(statement);
  const values = rightValues(statement);
  declareInScope(ctx, statement, names, (index) =>
    positional(values, names.length, index),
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
      plain ? positional(values, targets.length, index) : null,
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
  for (const { spec, type } of typedSpecsOf(declaration)) {
    const names = spec.childrenForFieldName("name");
    const values = spec.childForFieldName("value")?.namedChildren ?? [];
    names.forEach((name, index) => {
      if (name.text === BLANK) {
        return;
      }
      const key = nameKey(scopeKey, name.text);
      ctx.writes.write(ctx.file, key, name.text, {
        value: positional(values, names.length, index),
        at: declaration,
        scope,
      });
      const typeKey = type === null ? null : typeKeyOf(ctx.file, type);
      if (typeKey !== null) {
        ctx.db.add("instanceOf", [key, typeKey]);
      }
    });
  }
}

/** A range clause gives its names an element of what it ranges over, which no expression states. */
export function collectRange(ctx: GoFactContext, clause: GoNode): void {
  const names = leftNames(clause);
  if (declaresWithColon(clause)) {
    declareInScope(ctx, clause, names, () => null);
    return;
  }
  for (const name of names) {
    writeExisting(ctx, clause, name, null);
  }
}

/** `case v := <-ch:` gives v the received value, and `case v, ok := <-ch:` gives each a part of it. */
export function collectReceive(ctx: GoFactContext, statement: GoNode): void {
  const names = leftNames(statement);
  const received = statement.childForFieldName("right");
  const valueAt = (): GoNode | null => (names.length === 1 ? received : null);
  if (declaresWithColon(statement)) {
    declareInScope(ctx, statement, names, valueAt);
    return;
  }
  for (const name of names) {
    writeExisting(ctx, statement, name, valueAt());
  }
}

/** In `case *NotFound:` of a type switch, the switch's alias is one of that type. */
export function emitCaseVariable(ctx: GoFactContext, clause: GoNode): void {
  const alias = clause.parent?.childForFieldName("alias")?.namedChildren ?? [];
  const types = clause.childrenForFieldName("type");
  const [only] = types;
  // In `case *A, *B:` the alias keeps the type of what was switched on.
  const typeKey =
    types.length === 1 && only !== undefined ? typeKeyOf(ctx.file, only) : null;
  const clauseKey = nodeKey(ctx.file.path, clause);
  for (const name of alias) {
    if (typeKey !== null && name.text !== BLANK) {
      ctx.db.add("instanceOf", [nameKey(clauseKey, name.text), typeKey]);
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

/** `pkg.Type` in a type reads Type off the package the import binds. */
export function emitQualifiedType(ctx: GoFactContext, type: GoNode): void {
  const imported = importedPackageOf(
    ctx.file,
    type.childForFieldName("package"),
  );
  const name = type.childForFieldName("name");
  if (imported !== null && name !== null) {
    ctx.db.add("readsProperty", [
      nodeKey(ctx.file.path, type),
      imported.key,
      name.text,
    ]);
  }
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
