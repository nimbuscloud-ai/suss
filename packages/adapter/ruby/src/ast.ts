import {
  EnclosingNodes,
  IdMap,
  IdSet,
  SKIP_CHILDREN,
  walkDescendants,
} from "@suss/extractor";

/**
 * Small helpers for reading a tree-sitter-ruby parse tree.
 *
 * The node type strings come from tree-sitter-ruby's grammar, at the
 * version the grammar README gives. Read nodes through these helpers
 * instead of calling `childForFieldName` or `.type` inline, so a grammar
 * upgrade that renames a field is fixed in one place.
 */

import { RUNS_BLOCK_IN_PLACE } from "./facts/languageWords.js";

import type { RbNode, RbTree } from "./parser.js";

export interface Range {
  start: number;
  end: number;
}

/** A node's lines, counting from one, since `location.range` is in lines throughout the IR. */
export function rangeOf(node: RbNode): Range {
  return {
    start: node.startPosition.row + 1,
    end: node.endPosition.row + 1,
  };
}

/** A node's byte offsets, which node keys are built from. */
export function spanOf(node: RbNode): Range {
  return { start: node.startIndex, end: node.endIndex };
}

export function field(node: RbNode, name: string): RbNode | null {
  return node.childForFieldName(name);
}

export function isType(node: RbNode, ...types: string[]): boolean {
  return types.includes(node.type);
}

/**
 * A node's named children, and nothing for an absent node. The list is
 * the caller's own, so changing it leaves the tree alone.
 */
export function children(node: RbNode | null | undefined): RbNode[] {
  if (node === null || node === undefined) {
    return [];
  }
  return [...node.namedChildren];
}

/** Every child, the unnamed ones such as an operator's token included. */
export function allChildren(node: RbNode): RbNode[] {
  return [...node.children];
}

export function bodyStatements(body: RbNode): RbNode[] {
  return children(body);
}

/** The fields of a branching statement that run when the branch is taken; the condition is left out. */
const BRANCH_FIELDS: Record<string, string[]> = {
  if: ["consequence", "alternative"],
  unless: ["consequence", "alternative"],
  elsif: ["consequence", "alternative"],
  if_modifier: ["body"],
  unless_modifier: ["body"],
  while: ["body"],
  until: ["body"],
  while_modifier: ["body"],
  until_modifier: ["body"],
  when: ["body"],
  rescue: ["body"],
};

/** Nodes whose named children are statements that run in order, except for any clause among them. */
const STATEMENT_LISTS = new Set(["then", "else", "do", "ensure", "begin"]);

/** Clauses belong to the statement around them, so the walk opens them up. */
const CLAUSE_TYPES = new Set(["elsif", "else", "when", "rescue", "ensure"]);

/**
 * Every statement written directly inside a branching statement's
 * branches, across its `elsif`, `else`, `when`, `rescue` and `ensure`
 * clauses. A statement inside a nested branching statement is not
 * included; the caller descends into that one itself.
 */
export function nestedStatements(stmt: RbNode): RbNode[] {
  const branchFields = BRANCH_FIELDS[stmt.type];
  if (branchFields !== undefined) {
    return branchFields.flatMap((name) => {
      const branch = field(stmt, name);
      return branch === null ? [] : statementsRunBy(branch);
    });
  }

  if (STATEMENT_LISTS.has(stmt.type)) {
    return bodyStatements(stmt).flatMap((child) =>
      CLAUSE_TYPES.has(child.type) ? nestedStatements(child) : [child],
    );
  }

  if (stmt.type === "case") {
    return bodyStatements(stmt)
      .filter((child) => CLAUSE_TYPES.has(child.type))
      .flatMap(nestedStatements);
  }
  return [];
}

/** A call written as a statement of a body, and whether it is written inside another of the body's statements. */
export interface StatementCall {
  readonly call: RbNode;
  readonly nested: boolean;
}

/**
 * The calls written as these statements of a body, in order, through the
 * branches of any `if`, `unless`, `case`, `begin` or loop among them and
 * not into a block or a definition. A call reached through one of those
 * is nested. A bare name is a call when `runsAsMethod` says Ruby runs it
 * as one, which only the scope around it can tell.
 */
export function callStatementsIn(
  statements: readonly RbNode[],
  runsAsMethod: (name: RbNode) => boolean,
): StatementCall[] {
  const inOrder = (run: readonly RbNode[], nested: boolean): StatementCall[] =>
    run.flatMap((statement) =>
      statement.type === "call" ||
      (statement.type === "identifier" && runsAsMethod(statement))
        ? [{ call: statement, nested }]
        : inOrder(nestedStatements(statement), true),
    );
  return inOrder(statements, false);
}

/** A branch is a statement list, a clause, or, after a modifier such as `x if y`, one statement. */
function statementsRunBy(branch: RbNode): RbNode[] {
  if (STATEMENT_LISTS.has(branch.type) || CLAUSE_TYPES.has(branch.type)) {
    return nestedStatements(branch);
  }
  return [branch];
}

/** `class << self`, whose body defines methods on the class itself. */
const SINGLETON_CLASS_TYPE = "singleton_class";

/**
 * The body of one of these belongs to the definition, so its statements
 * do not run when the enclosing body runs.
 */
export const OWN_BODY_TYPES = new Set([
  "method",
  "singleton_method",
  "lambda",
  "class",
  "module",
  SINGLETON_CLASS_TYPE,
]);

/** The parse tree's root. Its own statements run when the file loads. */
export const PROGRAM_TYPE = "program";

/**
 * The node types a read of a file's load-time statements does not
 * descend into. Blocks are included with the definitions because the
 * call a block is passed to decides whether it runs. Otherwise a Rake
 * task body would count as work the file does when it is required.
 * `runsInPlace` says which blocks are read anyway.
 */
export const MODULE_SCOPE_STOPS = new Set([
  ...OWN_BODY_TYPES,
  "block",
  "do_block",
]);

/**
 * Whether this node is a block handed to a method Ruby says runs it
 * before returning, as `accounts.each do ... end` does, so its
 * statements run where the method is called.
 */
export function runsInPlace(node: RbNode): boolean {
  const call = node.parent;
  return (
    BLOCK_TYPES.has(node.type) &&
    call?.type === "call" &&
    RUNS_BLOCK_IN_PLACE.has(field(call, "method")?.text ?? "")
  );
}

/** Classes and modules, whose bodies can contain definitions. */
export const NESTING_TYPES = new Set(["class", "module"]);

/** The two ways Ruby writes a method, `def x` and `def self.x`. */
export const METHOD_TYPES = new Set(["method", "singleton_method"]);

/** `->(x) { ... }`, a function that can be assigned to a name and called later. */
export const LAMBDA_TYPE = "lambda";

/**
 * A lambda handed to a call as an argument is part of the body that
 * writes it, as a block is, so its calls are that body's calls. One
 * assigned to a name keeps a body of its own.
 */
export function isLambdaArgument(node: RbNode): boolean {
  return node.type === LAMBDA_TYPE && node.parent?.type === "argument_list";
}

/** The statements a method, a block or a lambda runs. A lambda writes them in a block of its own. */
export function statementsOf(node: RbNode): RbNode | null {
  const body = field(node, "body");
  return node.type === LAMBDA_TYPE && body !== null
    ? field(body, "body")
    : body;
}

/** `raise` is an ordinary method call in Ruby, and not a keyword. */
const RAISING_METHODS = new Set(["raise", "fail"]);

/** `raise`, `raise "..."` or `fail Error`, called on `self`. */
export function isRaiseCall(node: RbNode): boolean {
  if (node.type === "identifier") {
    return RAISING_METHODS.has(node.text);
  }
  return (
    node.type === "call" &&
    field(node, "receiver") === null &&
    RAISING_METHODS.has(field(node, "method")?.text ?? "")
  );
}

/**
 * The nearest method or lambda a node is written inside, or null outside
 * both. Parameter reads are keyed under it, so this has to stop where the
 * fact emitter stops.
 */
export function enclosingDefinition(node: RbNode): RbNode | null {
  return definitionsAround.of(node);
}

const definitionsAround = new EnclosingNodes<RbNode>(
  new Set([...METHOD_TYPES, LAMBDA_TYPE]),
);

/**
 * The calls that mix a module into a class's instance methods. `extend`
 * is left out because it adds class methods, and a field resolves through
 * an instance method. The ancestry walk and the facts both read these two
 * calls, so they agree on which constant is mixed in.
 */
export const INCLUDE_CALL = "include";
export const PREPEND_CALL = "prepend";

/** The call that gives a class a module's methods as class methods. */
export const EXTEND_CALL = "extend";

/** A call's arguments are values passed in, so the statement walk skips them. */
const ARGUMENT_LIST_TYPE = "argument_list";

/** The two ways to write a block, `{ }` and `do ... end`. */
export const BLOCK_TYPES = new Set(["block", "do_block"]);

/** A pack's declaration of one body-block call, with its optional flags defaulted. */
export interface BodyBlockKind {
  /** Whether the library offers the call only to modules. In a class, a call of the same name is something else. */
  readonly moduleOnly: boolean;
  /** Whether a `def` in the block defines a method on the class itself instead of on an instance. */
  readonly definesClassMethods: boolean;
  /** Whether the block is the body of a module the call makes, so a module-only block counts inside it in a class too. */
  readonly moduleBody: boolean;
  /** Whether the call adds the options it's given to every call in its block. */
  readonly passesItsOptions: boolean;
}

/**
 * The calls whose block runs as part of the surrounding class or module
 * body, keyed by the call's name as a project writes it. Ruby has no such
 * call of its own, so this is empty unless a pack declares one.
 */
export type BodyBlocks = ReadonlyMap<string, BodyBlockKind>;

/** The body blocks for a reader that was given no packs. */
export const NO_BODY_BLOCKS: BodyBlocks = new Map();

/** Whether the class or module a body belongs to is a module. */
export function isModuleBody(body: RbNode): boolean {
  return body.parent?.type === "module";
}

/** The pack's declaration for this statement when it is a declared body-block call with a block, or null otherwise. */
function declaredBlockAt(
  statement: RbNode,
  isModule: boolean,
  blocks: BodyBlocks,
): BodyBlockKind | null {
  if (statement.type !== "call" || field(statement, "receiver") !== null) {
    return null;
  }
  const method = field(statement, "method");
  const kind = method === null ? undefined : blocks.get(method.text);
  if (kind === undefined || (kind.moduleOnly && !isModule)) {
    return null;
  }
  return field(statement, "block") === null ? null : kind;
}

/** Whether the statements inside a declared block are a module's: the body around it is one, or the block makes one. */
function insideIsModule(kind: BodyBlockKind, isModule: boolean): boolean {
  return isModule || kind.moduleBody;
}

/**
 * The statements a class or module body runs, with the statements of
 * every declared body block read in place of the call. Otherwise a method
 * or value that a concern declares inside such a block would belong to
 * the block, and nothing could read it off the module.
 */
export function bodyStatementsRun(
  body: RbNode,
  isModule: boolean,
  blocks: BodyBlocks,
): RbNode[] {
  return bodyStatements(body).flatMap((statement) => {
    const kind = declaredBlockAt(statement, isModule, blocks);
    if (kind === null) {
      return [statement];
    }
    const inner = blockBodyOf(statement);
    return inner === null
      ? []
      : bodyStatementsRun(inner, insideIsModule(kind, isModule), blocks);
  });
}

/**
 * The declared body-block calls a class or module body writes, such as
 * `included do`, outermost first: the calls `bodyStatementsRun` reads
 * the statements of in place of the call itself.
 */
export function bodyBlockCalls(
  body: RbNode,
  isModule: boolean,
  blocks: BodyBlocks,
): RbNode[] {
  return bodyStatements(body).flatMap((statement) => {
    const kind = declaredBlockAt(statement, isModule, blocks);
    if (kind === null) {
      return [];
    }
    const inner = blockBodyOf(statement);
    return [
      statement,
      ...(inner === null
        ? []
        : bodyBlockCalls(inner, insideIsModule(kind, isModule), blocks)),
    ];
  });
}

/** The statements of the block a call is written with, or null when it has none. */
function blockBodyOf(call: RbNode): RbNode | null {
  const block = field(call, "block");
  return block === null ? null : field(block, "body");
}

/** The statements written in a block, a lambda or a method, without the comments between them. */
export function statementsWritten(code: RbNode): RbNode[] {
  const body = field(code, "body");
  if (body === null) {
    return [];
  }
  // An endless method's body is its one expression.
  return code.type === "method" && body.type !== "body_statement"
    ? [body]
    : children(body).filter((child) => child.type !== "comment");
}

const AFTER_LAST_STATEMENT = new Set(["comment", "heredoc_body"]);

/**
 * The last of these that runs. A comment can come after it, and so can
 * the text of a heredoc it starts, which the tree lists as a statement.
 */
export function lastStatement(written: readonly RbNode[]): RbNode | undefined {
  return written.filter((one) => !AFTER_LAST_STATEMENT.has(one.type)).at(-1);
}

/**
 * Whether a definition inside `body` defines a class method, because it
 * is inside a declared body block that defines class methods.
 */
export function definedAtClassLevel(
  node: RbNode,
  body: RbNode,
  blocks: BodyBlocks,
): boolean {
  if (blocks.size === 0) {
    return false;
  }
  // Read outermost first, since a block that makes a module changes what
  // the blocks inside it are.
  const callsAround: RbNode[] = [];
  let current = node.parent;
  while (current !== null && current.id !== body.id) {
    const parent: RbNode | null = current.parent;
    if (BLOCK_TYPES.has(current.type) && parent !== null) {
      callsAround.unshift(parent);
    }
    current = parent;
  }
  let isModule = isModuleBody(body);
  for (const call of callsAround) {
    const kind = declaredBlockAt(call, isModule, blocks);
    if (kind?.definesClassMethods) {
      return true;
    }
    isModule = kind === null ? isModule : insideIsModule(kind, isModule);
  }
  return false;
}

/** Whether a call's block configures the call itself, so its statements are not part of the body. */
export type BlockConfigures = (call: RbNode) => boolean;

/**
 * Every statement a body runs, in source order. Ruby runs a class body
 * like any other code, so a declaration can be inside an `if`, an `.each`
 * block, a `begin` or a `class_eval`. Reading only the body's direct
 * children would miss those without any sign.
 *
 * `blockConfigures` picks out the calls whose block is not part of the
 * body. `field :x, String do argument :q, String end` declares an
 * argument on the field, so that block is skipped.
 */
export function runStatements(
  body: RbNode,
  blockConfigures: BlockConfigures = () => false,
): RbNode[] {
  const found: RbNode[] = [];
  const readsItsChildren = (node: RbNode): boolean => {
    if (OWN_BODY_TYPES.has(node.type) || node.type === ARGUMENT_LIST_TYPE) {
      return false;
    }
    return !(node.type === "call" && blockConfigures(node));
  };
  walkDescendants<RbNode, null>(body, null, children, {
    at: (node) => {
      found.push(node);
    },
    into: (node) => (readsItsChildren(node) ? null : SKIP_CHILDREN),
  });
  return found;
}

/** The text inside a plain string node, with the quotes removed. A string with interpolation returns null. */
export function stringLiteralValue(node: RbNode): string | null {
  if (node.type !== "string") {
    return null;
  }
  let content = "";
  for (const child of bodyStatements(node)) {
    if (child.type === "string_content") {
      content += child.text;
      continue;
    }
    if (child.type === "interpolation") {
      return null;
    }
  }
  return content;
}

/**
 * The number an `integer` or `float` node writes, or null when it is too
 * large for one. Ruby allows `7_500`, a `0d` prefix for decimal, and a
 * leading zero for octal, so `017` is 15.
 */
export function numberLiteralValue(node: RbNode): number | null {
  const text = node.text.replaceAll("_", "");
  const value = /^0[0-7]+$/.test(text)
    ? Number.parseInt(text, 8)
    : Number(text.replace(/^0[dD]/, ""));
  return Number.isFinite(value) ? value : null;
}

/** A `simple_symbol`'s name without its leading colon, or null for any other node. */
export function symbolValue(node: RbNode): string | null {
  return node.type === "simple_symbol" ? node.text.slice(1) : null;
}

/** The method tables already read off one parse with one set of body blocks, by class body. */
interface MethodTables {
  readonly instance: NodeMap<ReadonlyMap<string, RbNode>>;
  readonly singleton: NodeMap<ReadonlyMap<string, RbNode>>;
}

/**
 * The ancestry walk asks for a class body's table once for every name it
 * looks up, and reading the body again each time was most of what a
 * lookup cost. So each table is read once per parse and set of blocks.
 */
const tablesByTree = new WeakMap<RbTree, WeakMap<BodyBlocks, MethodTables>>();

function methodTablesFor(body: RbNode, blocks: BodyBlocks): MethodTables {
  let byBlocks = tablesByTree.get(body.tree);
  if (byBlocks === undefined) {
    byBlocks = new WeakMap();
    tablesByTree.set(body.tree, byBlocks);
  }
  let tables = byBlocks.get(blocks);
  if (tables === undefined) {
    tables = { instance: new NodeMap(), singleton: new NodeMap() };
    byBlocks.set(blocks, tables);
  }
  return tables;
}

/**
 * Every instance method a class body defines, keyed by name. A name
 * defined twice keeps the later definition, as Ruby does.
 *
 * Class methods are left out, since a field resolves through an instance
 * method. `definesClassMethod` says which those are.
 */
export function instanceMethodsByName(
  body: RbNode,
  blocks: BodyBlocks = NO_BODY_BLOCKS,
): ReadonlyMap<string, RbNode> {
  const read = methodTablesFor(body, blocks).instance;
  const known = read.get(body);
  if (known !== undefined) {
    return known;
  }
  const methods = readInstanceMethods(body, blocks);
  read.set(body, methods);
  return methods;
}

function readInstanceMethods(
  body: RbNode,
  blocks: BodyBlocks,
): Map<string, RbNode> {
  const methods = new Map<string, RbNode>();
  for (const method of methodsDefinedIn(body)) {
    if (method.type !== "method" || definesClassMethod(method, blocks)) {
      continue;
    }
    const name = field(method, "name")?.text;
    if (name !== undefined) {
      methods.set(name, method);
    }
  }
  return methods;
}

/**
 * The methods one statement of a class body defines: what
 * `definitionsWrittenAt` finds, and each `def` inside `class << self`.
 * `definesClassMethod` says which of them are class methods. The reach
 * walk and the value facts both read a class body through this, so they
 * agree on what it defines.
 */
export function methodsDefinedAt(stmt: RbNode): RbNode[] {
  const inner = selfSingletonBody(stmt);
  if (inner === null) {
    return definitionsWrittenAt(stmt);
  }
  return runStatements(inner)
    .flatMap(definitionsWrittenAt)
    .filter((node) => node.type === "method");
}

/**
 * The methods a statement of a class body defines under a condition, as
 * `if Rails.env.development?` with a `def` inside does, through any
 * number of branches. Ruby defines them when the branch runs, so they are
 * the class's methods as much as one written at the top of the body.
 */
export function methodsDefinedInBranches(stmt: RbNode): RbNode[] {
  return nestedStatements(stmt).flatMap((inner) => [
    ...methodsDefinedAt(inner),
    ...methodsDefinedInBranches(inner),
  ]);
}

/**
 * Every method one statement of a class body defines, wherever in it
 * Ruby defines one: the statement itself, a `def` it passes to a call,
 * or a `def` under its branches or in a block it runs, such as a
 * concern's `included do`. The reach walk finds a body's methods through
 * this, and the value facts state each one, so the two find the same
 * methods whatever blocks the run's packs declare.
 */
export function methodsDefinedUnder(stmt: RbNode): RbNode[] {
  const inner = OWN_BODY_TYPES.has(stmt.type) ? [] : runStatements(stmt);
  return [stmt, ...inner].flatMap(methodsDefinedAt);
}

/**
 * The `def`s a statement writes: the statement itself, or each `def` it
 * passes to a call, as in `private def name` or `private memoize def
 * name`. Ruby evaluates an argument before it runs the call, so the
 * `def` defines its method all the same and the call receives its name.
 */
export function definitionsWrittenAt(stmt: RbNode): RbNode[] {
  if (METHOD_TYPES.has(stmt.type)) {
    return [stmt];
  }
  const args = stmt.type === "call" ? field(stmt, "arguments") : null;
  return args === null
    ? []
    : bodyStatements(args).flatMap(definitionsWrittenAt);
}

/** Every method a class or module body defines, in source order. */
export function methodsDefinedIn(body: RbNode): RbNode[] {
  return bodyStatements(body).flatMap(methodsDefinedUnder);
}

export type MethodVisibility = "public" | "private" | "protected";

const VISIBILITY_KEYWORDS: ReadonlySet<string> = new Set([
  "private",
  "protected",
  "public",
]);

function visibilityKeyword(text: string): MethodVisibility | null {
  return VISIBILITY_KEYWORDS.has(text) ? (text as MethodVisibility) : null;
}

/** Public is recorded by removing the entry, so the result stays sparse and an explicit `public` clears an earlier `private`. */
function setVisibility(
  visibility: Map<string, MethodVisibility>,
  name: string,
  keyword: MethodVisibility,
): void {
  if (keyword === "public") {
    visibility.delete(name);
    return;
  }
  visibility.set(name, keyword);
}

/** Sets the visibility of each method passed to `private`, `protected` or `public`, as in `private def name; end` or `private :a, :b`. */
function markCalledOutMethods(
  call: RbNode,
  keyword: MethodVisibility,
  visibility: Map<string, MethodVisibility>,
): void {
  for (const name of calledOutNames(call)) {
    setVisibility(visibility, name, keyword);
  }
}

/** The methods a call like `private :a, :b` or `private def name; end` passes by name. */
function calledOutNames(call: RbNode): string[] {
  const argumentList = field(call, "arguments");
  if (argumentList === null) {
    return [];
  }
  return bodyStatements(argumentList).flatMap((arg) => {
    const symbol = symbolValue(arg);
    return symbol === null ? instanceMethodNamesAt(arg) : [symbol];
  });
}

/** The names of the instance methods a statement defines through `definitionsWrittenAt`. */
function instanceMethodNamesAt(stmt: RbNode): string[] {
  return definitionsWrittenAt(stmt).flatMap((method) => {
    const name =
      method.type === "method" ? field(method, "name")?.text : undefined;
    return name === undefined ? [] : [name];
  });
}

/**
 * The visibility of every instance method a class body defines directly,
 * keyed by name. The body is read top to bottom. A bare `private`,
 * `protected` or `public` applies to every later `def`. The call form,
 * `private def name; end`, marks that one definition, and
 * `private :a, :b` marks methods already defined. A method missing from
 * the result is public.
 */
export function instanceMethodVisibility(
  body: RbNode,
): Map<string, MethodVisibility> {
  const visibility = new Map<string, MethodVisibility>();
  let mode: MethodVisibility = "public";
  for (const stmt of bodyStatements(body)) {
    for (const name of instanceMethodNamesAt(stmt)) {
      setVisibility(visibility, name, mode);
    }
    if (stmt.type === "identifier") {
      mode = visibilityKeyword(stmt.text) ?? mode;
      continue;
    }
    if (stmt.type !== "call" || field(stmt, "receiver") !== null) {
      continue;
    }
    const keyword = visibilityKeyword(field(stmt, "method")?.text ?? "");
    if (keyword !== null) {
      markCalledOutMethods(stmt, keyword, visibility);
    }
  }
  return visibility;
}

/**
 * Every class method a class body defines, keyed by name: each
 * `def self.name`, each `def` inside `class << self`, each `def` inside
 * a body block the pack declares as defining class methods, and each
 * instance method a module also defines on itself. A call on the
 * constant itself, such as `OrderService.call`, is looked up here, since
 * it runs on the class. A name defined twice keeps the later definition.
 */
export function singletonMethodsByName(
  body: RbNode,
  blocks: BodyBlocks = NO_BODY_BLOCKS,
): ReadonlyMap<string, RbNode> {
  const read = methodTablesFor(body, blocks).singleton;
  const known = read.get(body);
  if (known !== undefined) {
    return known;
  }
  const methods = readSingletonMethods(body, blocks);
  read.set(body, methods);
  return methods;
}

function readSingletonMethods(
  body: RbNode,
  blocks: BodyBlocks,
): Map<string, RbNode> {
  const methods = new Map(moduleFunctionsOf(body, blocks));
  for (const method of methodsDefinedIn(body)) {
    if (!definesClassMethod(method, blocks)) {
      continue;
    }
    const name = field(method, "name")?.text;
    if (name !== undefined) {
      methods.set(name, method);
    }
  }
  return methods;
}

const MODULE_FUNCTION = "module_function";

/**
 * The instance methods a module also defines on itself, so that a call
 * on the module, or a bare call in one of its class methods, runs them.
 * `extend self` does that for every instance method, `module_function`
 * with no arguments for each `def` after it, and `module_function :a`
 * for `a`.
 */
function moduleFunctionsOf(
  body: RbNode,
  blocks: BodyBlocks,
): ReadonlyMap<string, RbNode> {
  const instance = instanceMethodsByName(body, blocks);
  const offered = new Map<string, RbNode>();
  let everyLaterDef = false;
  for (const stmt of bodyStatements(body)) {
    if (extendsItself(stmt)) {
      return instance;
    }
    if (stmt.type === "identifier" && stmt.text === MODULE_FUNCTION) {
      everyLaterDef = true;
      continue;
    }
    const written = everyLaterDef ? definitionsWrittenAt(stmt) : [];
    for (const method of written) {
      const name = field(method, "name")?.text;
      if (method.type === "method" && name !== undefined) {
        offered.set(name, method);
      }
    }
    for (const named of moduleFunctionCallNames(stmt)) {
      const method = instance.get(named);
      if (method !== undefined) {
        offered.set(named, method);
      }
    }
  }
  return offered;
}

/** Whether a statement is `extend self`. */
function extendsItself(stmt: RbNode): boolean {
  if (
    stmt.type !== "call" ||
    field(stmt, "receiver") !== null ||
    field(stmt, "method")?.text !== EXTEND_CALL
  ) {
    return false;
  }
  const args = field(stmt, "arguments");
  const passed = args === null ? [] : bodyStatements(args);
  return passed.length === 1 && passed[0]?.type === "self";
}

/** The methods a `module_function :a` or `module_function def a` call passes, or none for any other statement. */
function moduleFunctionCallNames(stmt: RbNode): string[] {
  if (
    stmt.type !== "call" ||
    field(stmt, "receiver") !== null ||
    field(stmt, "method")?.text !== MODULE_FUNCTION
  ) {
    return [];
  }
  return calledOutNames(stmt);
}

/**
 * The body of a `class << self` statement, whose `def`s define methods
 * on the class itself. Null for any other statement, `class << obj`
 * included, since that one defines methods on `obj`.
 */
export function selfSingletonBody(stmt: RbNode): RbNode | null {
  if (
    stmt.type !== SINGLETON_CLASS_TYPE ||
    field(stmt, "value")?.type !== "self"
  ) {
    return null;
  }
  return field(stmt, "body");
}

/**
 * Whether a method definition puts the method on the class itself, so
 * `self` in its body is the class and a bare call in it runs a class
 * method: `def self.x`, a `def` inside `class << self`, or a `def`
 * inside a body block the pack declares as defining class methods.
 */
export function definesClassMethod(
  method: RbNode,
  blocks: BodyBlocks = NO_BODY_BLOCKS,
): boolean {
  if (method.type === "singleton_method") {
    return true;
  }
  const scope = enclosingClassScope(method);
  if (scope === null) {
    return false;
  }
  if (scope.type === SINGLETON_CLASS_TYPE) {
    return selfSingletonBody(scope) !== null;
  }
  const body = field(scope, "body");
  return body !== null && definedAtClassLevel(method, body, blocks);
}

/** The nearest class, module or `class << x` a node is written in, or null. */
function enclosingClassScope(node: RbNode): RbNode | null {
  let current = node.parent;
  while (current !== null) {
    if (
      NESTING_TYPES.has(current.type) ||
      current.type === SINGLETON_CLASS_TYPE
    ) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

/**
 * The method a call on `self` runs, with or without the receiver
 * written, or null for any other node. A bare name counts, since Ruby
 * runs a method that way when no variable has the name.
 */
export function receiverlessCallName(node: RbNode): string | null {
  if (node.type === "identifier") {
    return node.text;
  }
  if (node.type !== "call") {
    return null;
  }
  const receiver = field(node, "receiver");
  if (receiver !== null && receiver.type !== "self") {
    return null;
  }
  return field(node, "method")?.text ?? null;
}

/**
 * Each receiverless call to `name` the body runs, in source order. A
 * caller asking about several names passes the body's `runStatements`,
 * so the body is walked once.
 */
export function bareCalls(
  body: RbNode,
  name: string,
  statements: readonly RbNode[] = runStatements(body),
): RbNode[] {
  return statements.filter(
    (stmt) =>
      stmt.type === "call" &&
      field(stmt, "receiver") === null &&
      field(stmt, "method")?.text === name,
  );
}

/**
 * The arguments of each receiverless call to `name` the body runs, one
 * group per call, in source order. They stay grouped because
 * `include A, B` orders its modules differently from `include A`
 * followed by `include B`.
 */
export function bareCallArgumentGroups(
  body: RbNode,
  name: string,
  statements: readonly RbNode[] = runStatements(body),
): RbNode[][] {
  return bareCalls(body, name, statements).map((call) => {
    const args = field(call, "arguments");
    return args === null ? [] : bodyStatements(args);
  });
}

/**
 * Whether a method has any statements. `def name; end` has no `body`
 * field. An endless `def name = expr` has the expression itself as its
 * body, which counts.
 */
export function methodHasStatements(method: RbNode): boolean {
  const body = field(method, "body");
  if (body === null) {
    return false;
  }
  if (body.type !== "body_statement") {
    return true;
  }
  return bodyStatements(body).length > 0;
}

/** A `pair` key's name when it is written as `key:`, or null for a key written as a string or an expression. */
export function hashKeySymbolName(node: RbNode): string | null {
  return node.type === "hash_key_symbol" ? node.text : null;
}

/** A hash key's name, `id` for each of `id:`, `:id =>` and `"id" =>`, or null for a key it computes. */
export function hashKeyName(key: RbNode): string | null {
  return hashKeySymbolName(key) ?? symbolValue(key) ?? stringLiteralValue(key);
}

/**
 * Whether this is the key of a pair written with no value. Ruby 3.1 reads
 * `f(a:)` as `f(a: a)` and `{ id: }` as `{ id: id }`, so the key is the
 * only node there is for the value: the local, method or constant it
 * spells.
 */
export function isShorthandKey(
  node: RbNode,
  parent: RbNode | null = node.parent,
): boolean {
  return (
    node.type === "hash_key_symbol" &&
    parent?.type === "pair" &&
    field(parent, "value") === null
  );
}

/** Nodes that match a value with a pattern, in their `pattern` field. */
export const MATCHES_A_PATTERN: ReadonlySet<string> = new Set([
  "in_clause",
  "match_pattern",
  "test_pattern",
]);

/** `^id` and `^(expr)`, which compare with a value that is there already. */
const PATTERN_READS = new Set([
  "variable_reference_pattern",
  "expression_reference_pattern",
]);

/** The names a pattern gives a value. In `{ id:, tags: [first, *] }` they are the key `id` and `first`. */
export function namesBoundBy(pattern: RbNode): RbNode[] {
  if (pattern.type === "identifier") {
    return [pattern];
  }
  if (PATTERN_READS.has(pattern.type)) {
    return [];
  }
  const key = field(pattern, "key");
  return pattern.type === "keyword_pattern" &&
    key?.type === "hash_key_symbol" &&
    field(pattern, "value") === null
    ? [key]
    : children(pattern).flatMap(namesBoundBy);
}

const NAMED_GROUP = /\(\?<([a-z_]\w*)>/g;

/**
 * The locals `/(?<year>\d+)/ =~ text` writes, one for each named group.
 * Ruby does that only for a regular expression written there in full.
 */
export function groupsWrittenBy(match: RbNode): string[] {
  const regex = field(match, "left");
  if (
    match.type !== "binary" ||
    regex?.type !== "regex" ||
    field(match, "operator")?.text !== "=~" ||
    children(regex).some((part) => part.type === "interpolation")
  ) {
    return [];
  }
  return [...regex.text.matchAll(NAMED_GROUP)].map(
    ([, name]) => name as string,
  );
}

/** The node for the value a pair passes, which for `a:` is its key. */
export function pairValue(pair: RbNode): RbNode | null {
  const value = field(pair, "value");
  if (value !== null) {
    return value;
  }
  const key = field(pair, "key");
  return key !== null && isShorthandKey(key, pair) ? key : null;
}

/** Each key a call is passed as a pair, with the value passed under it. */
export function namedPairs(
  call: RbNode,
): Array<{ name: string; value: RbNode }> {
  const args = field(call, "arguments");
  const found: Array<{ name: string; value: RbNode }> = [];
  for (const argument of args === null ? [] : children(args)) {
    if (argument.type !== "pair") {
      continue;
    }
    const key = field(argument, "key");
    const value = pairValue(argument);
    const name = key === null ? null : hashKeyName(key);
    if (name !== null && value !== null) {
      found.push({ name, value });
    }
  }
  return found;
}

/** A constant's name starts with a capital, `Foo:` passing the constant `Foo`. */
const CONSTANT_NAME = /^[A-Z]/;

/**
 * The type of node this is read as. A shorthand key reads the name it
 * spells, the way the identifier or constant written out in full would.
 */
export function readAsType(
  node: RbNode,
  parent: RbNode | null = node.parent,
): string {
  if (!isShorthandKey(node, parent)) {
    return node.type;
  }
  return CONSTANT_NAME.test(node.text) ? "constant" : "identifier";
}

export function booleanLiteralValue(node: RbNode): boolean | null {
  if (node.type === "true") {
    return true;
  }
  if (node.type === "false") {
    return false;
  }
  return null;
}

/**
 * A call's arguments, split into positional and keyword. tree-sitter puts
 * keyword arguments in the argument list as `pair` nodes, with no hash
 * node around them. Only keys written as `key:` are read.
 */
export interface CallArgs {
  positional: RbNode[];
  keyword: Record<string, RbNode>;
}

/** The argument at a place a pack declares. When a call passes it both ways, the keyword wins. */
export function argumentAt(
  args: CallArgs,
  place: { readonly at: number; readonly keyword?: string },
): RbNode | undefined {
  const keyword = place.keyword;
  return (
    (keyword === undefined ? undefined : args.keyword[keyword]) ??
    args.positional[place.at]
  );
}

export function readCallArgs(argumentList: RbNode | null): CallArgs {
  const positional: RbNode[] = [];
  const keyword: Record<string, RbNode> = {};
  if (argumentList === null) {
    return { positional, keyword };
  }
  for (const child of argumentsPassed(argumentList)) {
    if (child.type === "pair") {
      const keyNode = field(child, "key");
      const valueNode = pairValue(child);
      const name = keyNode !== null ? hashKeySymbolName(keyNode) : null;
      if (name !== null && valueNode !== null) {
        keyword[name] = valueNode;
      }
      continue;
    }
    positional.push(child);
  }
  return { positional, keyword };
}

/** The arguments a call writes, where the pairs of a `**{ url: url }` count like `url: url`. */
export function argumentsPassed(argumentList: RbNode | null): RbNode[] {
  const written = argumentList === null ? [] : bodyStatements(argumentList);
  return written.flatMap((argument) => pairsSpreadIn(argument) ?? [argument]);
}

/** Null for any other argument, and for a hash with a key that isn't written out. */
function pairsSpreadIn(argument: RbNode): RbNode[] | null {
  const [hash] =
    argument.type === "hash_splat_argument" ? children(argument) : [];
  const pairs = hash?.type === "hash" ? bodyStatements(hash) : null;
  return pairs?.every(isNamedPair) === true ? pairs : null;
}

function isNamedPair(entry: RbNode): boolean {
  const key = entry.type === "pair" ? field(entry, "key") : null;
  return key !== null && hashKeySymbolName(key) !== null;
}

/** Operators whose operands run like statements, as in `redirect_to path and return`. */
const CONTROL_OPERATORS: ReadonlySet<string> = new Set([
  "and",
  "or",
  "&&",
  "||",
]);

/** Keywords that hand their argument on instead of using it. */
const HANDS_ON: ReadonlySet<string> = new Set(["return", "next", "break"]);

const isChild =
  (fieldName: string) =>
  (parent: RbNode, child: RbNode): boolean =>
    field(parent, fieldName)?.id === child.id;

const always = (): boolean => true;
const asCondition = isChild("condition");

/**
 * For each kind of parent, whether a child in that place has its value
 * used. A parent missing from the table, such as a method body, uses
 * nothing its statements return.
 */
const VALUE_USED_UNDER: Record<
  string,
  (parent: RbNode, child: RbNode) => boolean
> = {
  assignment: isChild("right"),
  operator_assignment: isChild("right"),
  call: isChild("receiver"),
  element_reference: always,
  argument_list: (parent) => !HANDS_ON.has(parent.parent?.type ?? ""),
  pair: always,
  array: always,
  hash: always,
  interpolation: always,
  unary: always,
  binary: (parent) =>
    !CONTROL_OPERATORS.has(field(parent, "operator")?.text ?? ""),
  if: asCondition,
  unless: asCondition,
  while: asCondition,
  until: asCondition,
  if_modifier: asCondition,
  unless_modifier: asCondition,
  while_modifier: asCondition,
  until_modifier: asCondition,
  conditional: asCondition,
  case: isChild("value"),
};

/**
 * Whether the code uses what a call returns: assigns it, compares or
 * tests it, passes it, or calls a method on it. A call written as a
 * statement, returned, or used as an operand of `and` or `or` does not
 * count, since that is where a method can send its response.
 */
export function resultUsedAsValue(node: RbNode): boolean {
  let child = node;
  let parent = node.parent;
  while (
    parent !== null &&
    parent.type === "parenthesized_statements" &&
    parent.namedChildCount === 1
  ) {
    child = parent;
    parent = parent.parent;
  }
  if (parent === null) {
    return false;
  }
  return VALUE_USED_UNDER[parent.type]?.(parent, child) ?? false;
}

/** A set of nodes keyed on node id. */
export class NodeSet extends IdSet<RbNode> {}

/** A map keyed on node id. */
export class NodeMap<V> extends IdMap<RbNode, V> {}
