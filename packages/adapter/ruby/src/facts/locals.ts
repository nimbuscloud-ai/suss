/**
 * Which scope a Ruby name belongs to, and every write each scope makes
 * to it.
 *
 * Ruby has no local declarations. Assigning a name anywhere in a method
 * body makes it a local of that method, inside a branch, a loop or a
 * block too, so `query` in two methods is two different names and the
 * facts key them apart. A block parameter belongs to its block.
 *
 * When a name is written more than once, `valueLeftByWrites` in the
 * shared rules decides which value a reader sees. This module supplies
 * the writes in source order and whether the scope's own statements put
 * them in order.
 */

import { writesRunInOrder } from "@suss/resolution";

import {
  BLOCK_TYPES,
  bodyStatements,
  enclosingDefinition,
  field,
  groupsWrittenBy,
  isShorthandKey,
  LAMBDA_TYPE,
  NodeMap,
  namesBoundBy,
  OWN_BODY_TYPES,
  readAsType,
} from "../ast.js";

import type { NameReads, OrderedWrite } from "@suss/resolution";
import type { RbNode, RbTree } from "../parser.js";

/** A block and a definition both open a body that runs later than the statements around it. */
const LATER_BODY_TYPES = new Set([...OWN_BODY_TYPES, ...BLOCK_TYPES]);

/** Ruby spells a name two ways: bare for a local, `@name` for one on the object. */
export const RUBY_NAME_TYPES: ReadonlySet<string> = new Set([
  "identifier",
  "instance_variable",
]);

/** The left sides of a multiple assignment that contain more targets. */
export const TARGET_LIST_TYPES: ReadonlySet<string> = new Set([
  "left_assignment_list",
  "destructured_left_assignment",
  "rest_assignment",
]);

/**
 * An operator assignment whose right side is the whole value it writes.
 * `x ||= build` and `x &&= build` write `build` when they run at all;
 * `x += 1` combines the right side with what is already there, and that
 * result is written nowhere.
 */
export const WHOLE_VALUE_OPERATORS: ReadonlySet<string> = new Set([
  "||=",
  "&&=",
]);

/** One write to a name, at the node it happens. */
export interface LocalWrite {
  name: string;
  /** The identifier written to, or the whole match for a named group of a regular expression. */
  target: RbNode;
  /** The expression written, or null when the write states no value of its own. */
  value: RbNode | null;
  /** The statement or parameter the write happens at. */
  at: RbNode;
  /** A parameter's value arrives before the body runs, so no statement of the body orders it. */
  fromParameter: boolean;
  /** The list a multiple assignment takes apart, and which entry of it the name gets. */
  taken?: { list: RbNode; entry: number };
  /** The arrow lambda the write is in, when the name belongs to a scope around it. */
  lambda?: RbNode;
}

/** Every write to one name in one scope, and whether the scope's own statements order them. */
export interface NameWrites {
  /** The node the name belongs to: a method, a block, or null for the file. */
  owner: RbNode | null;
  name: string;
  writes: LocalWrite[];
  ordered: boolean;
}

/** The identifier a parameter is declared with, `loader:` in `loader: ApplicationLoader` included. */
export function paramNameOf(param: RbNode): RbNode | null {
  return param.type === "identifier" ? param : (field(param, "name") ?? null);
}

/** Every name a parameter declares. `(name, (kind, *))` takes its argument apart into two. */
export function namesDeclaredBy(param: RbNode): RbNode[] {
  if (param.type === "destructured_parameter") {
    return bodyStatements(param).flatMap(namesDeclaredBy);
  }
  const name = paramNameOf(param);
  return name === null ? [] : [name];
}

export function parametersOf(owner: RbNode): RbNode[] {
  const params = field(owner, "parameters");
  return params === null ? [] : bodyStatements(params);
}

/** The names a method or a block declares as parameters. */
function parameterNames(owner: RbNode): ReadonlySet<string> {
  return new Set(
    parametersOf(owner)
      .flatMap(namesDeclaredBy)
      .map((name) => name.text),
  );
}

/** Every name an assignment's left side writes to. `a, (b, c) = pair` writes three. */
function targetsOf(left: RbNode): RbNode[] {
  if (left.type === "identifier" || left.type === "constant") {
    return [left];
  }
  if (TARGET_LIST_TYPES.has(left.type)) {
    return bodyStatements(left).flatMap(targetsOf);
  }
  return [];
}

function writeOf(
  target: RbNode,
  value: RbNode | null,
  at: RbNode,
  fromParameter: boolean,
): LocalWrite {
  return { name: target.text, target, value, at, fromParameter };
}

type WriteReader = (node: RbNode) => LocalWrite[];

function readAssignment(node: RbNode): LocalWrite[] {
  const left = field(node, "left");
  const right = field(node, "right");
  if (left === null || right === null) {
    return [];
  }
  if (left.type !== "left_assignment_list") {
    return targetsOf(left).map((target) => writeOf(target, right, node, false));
  }

  // `a, b = pair` gives each target a piece of the right side, and the source writes no expression for that piece.
  return targetsOf(left).map((target) => {
    const write = writeOf(target, null, node, false);
    const entry = entryTakenBy(target, left);
    return entry === null ? write : { ...write, taken: { list: right, entry } };
  });
}

/** Which entry `url` gets in `verb, url = args`. Null for a name after a starred one, whose entry can't be counted, and for a nested one. */
function entryTakenBy(target: RbNode, targets: RbNode): number | null {
  const parts = bodyStatements(targets);
  const starred = parts.findIndex((part) => part.type === "rest_assignment");
  const at = parts.findIndex((part) => part.id === target.id);
  return at === -1 || (starred !== -1 && at > starred) ? null : at;
}

function readOperatorAssignment(node: RbNode): LocalWrite[] {
  const left = field(node, "left");
  const right = field(node, "right");
  const operator = field(node, "operator");
  if (left === null || right === null || left.type !== "identifier") {
    return [];
  }
  const whole = operator !== null && WHOLE_VALUE_OPERATORS.has(operator.text);
  return [writeOf(left, whole ? right : null, node, false)];
}

/** `for i in list` writes `i` on every pass, and the name outlives the loop. */
function readForVariable(node: RbNode): LocalWrite[] {
  const pattern = field(node, "pattern");
  if (pattern === null) {
    return [];
  }
  return targetsOf(pattern).map((target) => writeOf(target, null, node, false));
}

/**
 * `rescue => e` puts the exception in a name, which outlives the rescue
 * body. The value written is the clause, so a name holding `e` later says
 * which rescue's exception it holds.
 */
function readRescueVariable(node: RbNode): LocalWrite[] {
  const variable = field(node, "variable");
  if (variable === null) {
    return [];
  }
  return bodyStatements(variable)
    .flatMap(targetsOf)
    .map((target) => writeOf(target, node, node, false));
}

function readBlockParameters(node: RbNode): LocalWrite[] {
  return parametersOf(node).flatMap((param) =>
    namesDeclaredBy(param).map((name) => writeOf(name, null, param, true)),
  );
}

/** `case row in { id: }` and `row => { id: }` write the names in the pattern, which outlive the match. */
function readPattern(node: RbNode): LocalWrite[] {
  const pattern = field(node, "pattern");
  return pattern === null
    ? []
    : namesBoundBy(pattern).map((name) => writeOf(name, null, node, false));
}

function readNamedGroups(node: RbNode): LocalWrite[] {
  return groupsWrittenBy(node).map((name) => ({
    ...writeOf(node, null, node, false),
    name,
  }));
}

const WRITE_READERS: Record<string, WriteReader> = {
  assignment: readAssignment,
  operator_assignment: readOperatorAssignment,
  for: readForVariable,
  rescue: readRescueVariable,
  block: readBlockParameters,
  do_block: readBlockParameters,
  in_clause: readPattern,
  match_pattern: readPattern,
  test_pattern: readPattern,
  binary: readNamedGroups,
};

/**
 * Every write under a body, in source order, stopping where a nested
 * definition starts a scope of its own. `ofLambda` picks which writes in a
 * lambda count too, given the writes found before it.
 */
function writesUnder(
  body: RbNode,
  ofLambda: (lambda: RbNode, before: readonly LocalWrite[]) => LocalWrite[],
): LocalWrite[] {
  const found: LocalWrite[] = [];
  const visit = (node: RbNode): void => {
    for (const child of bodyStatements(node)) {
      const type = child.type;
      if (type === LAMBDA_TYPE) {
        found.push(...ofLambda(child, found));
      }
      if (OWN_BODY_TYPES.has(type)) {
        continue;
      }
      found.push(...(WRITE_READERS[type]?.(child) ?? []));
      visit(child);
    }
  };
  visit(body);
  return found;
}

/**
 * Every write to a name of one scope. An arrow lambda shares the locals
 * that exist where it is written, so in `found = nil; run = ->(row) {
 * found = row }` the second write is one of the scope around the lambda.
 */
function writesOfScope(scope: RbNode | null, body: RbNode): LocalWrite[] {
  const parameters: ReadonlySet<string> =
    scope === null ? new Set() : parameterNames(scope);
  const found = writesUnder(body, (lambda, before) =>
    writesLeaving(lambda).filter(
      ({ name }) =>
        parameters.has(name) ||
        before.some(
          (write) => write.name === name && isSeenFrom(write, lambda),
        ),
    ),
  );
  if (scope === null || scope.type !== LAMBDA_TYPE) {
    return found;
  }
  const outside = scopesAround(enclosingDefinition(scope)).map(
    (around) => namesOfScope(around, scope).writtenByLambdas,
  );
  return found.filter(
    ({ target }) => !outside.some((targets) => targets.has(target.id)),
  );
}

/** The writes in a lambda to any name that neither it nor a block in it declares as a parameter. */
function writesLeaving(lambda: RbNode): LocalWrite[] {
  const body = field(lambda, "body");
  if (body === null) {
    return [];
  }
  const parameters = parameterNames(lambda);
  const found = writesUnder(body, (inner) =>
    writesLeaving(inner).filter(
      ({ name }) => blockDeclaring(inner, name) === null,
    ),
  );
  return found
    .filter(
      (write) =>
        !parameters.has(write.name) &&
        (write.lambda !== undefined || isLocalWrite(write)),
    )
    .map((write) => ({ lambda, ...write }));
}

/** Whether a write is to a local, and not to a constant or a parameter of a block around it. */
function isLocalWrite({ target, name, fromParameter }: LocalWrite): boolean {
  return (
    !fromParameter &&
    target.type !== "constant" &&
    blockDeclaring(target, name) === null
  );
}

/**
 * Whether the local this write starts is still there at a later node. Ruby
 * gives a local first written inside a block to that block, so two blocks
 * that both write `row_id` each have their own.
 */
function isSeenFrom({ target }: LocalWrite, later: RbNode): boolean {
  if (target.startIndex >= later.startIndex) {
    return false;
  }
  const body = bodyAround(target);
  return body === null || contains(body, later);
}

/** The nearest block or definition a node is in. A lambda's statements are in a block of its own, which counts as the lambda. */
function bodyAround(node: RbNode): RbNode | null {
  let around = node.parent;
  while (around !== null && !LATER_BODY_TYPES.has(around.type)) {
    around = around.parent;
  }
  return around?.parent?.type === LAMBDA_TYPE ? around.parent : around;
}

/** The names one scope has, computed once because every key needs them. */
interface ScopeNames {
  /** Its parameters and every name its body writes to. */
  locals: ReadonlySet<string>;
  /** Every name a block inside it declares as a parameter. */
  blockParams: ReadonlySet<string>;
  /** The one write to each local that a single statement sets, where it states a value. */
  soleWrites: ReadonlyMap<string, LocalWrite>;
  /** The ids of the targets that arrow lambdas in it write, where the name is one of its own. */
  writtenByLambdas: ReadonlySet<number>;
}

interface TreeCache {
  file: ScopeNames | null;
  byMethod: NodeMap<ScopeNames>;
  /** What `collectWrites` found in each body, which the walk of rewritten names asks for again. */
  writesByBody: NodeMap<readonly NameWrites[]>;
}

const namesByTree = new WeakMap<RbTree, TreeCache>();

function cacheFor(tree: RbTree): TreeCache {
  const known = namesByTree.get(tree);
  if (known !== undefined) {
    return known;
  }
  const fresh: TreeCache = {
    file: null,
    byMethod: new NodeMap<ScopeNames>(),
    writesByBody: new NodeMap<readonly NameWrites[]>(),
  };
  namesByTree.set(tree, fresh);
  return fresh;
}

/** The names of a scope, or of the file for null, whose body makes these writes. */
function scopeNames(
  scope: RbNode | null,
  bodyWrites: readonly LocalWrite[],
): ScopeNames {
  const parameters: ReadonlySet<string> =
    scope === null ? new Set() : parameterNames(scope);
  const locals = new Set<string>(parameters);
  const blockParams = new Set<string>();
  for (const write of bodyWrites) {
    if (write.fromParameter) {
      blockParams.add(write.name);
      continue;
    }
    if (!blockParams.has(write.name) || !isOfBlock(write, scope)) {
      locals.add(write.name);
    }
  }
  return {
    locals,
    blockParams,
    soleWrites: soleWritesIn(parameters, bodyWrites),
    writtenByLambdas: new Set(
      bodyWrites.flatMap(({ lambda, target }) =>
        lambda === undefined ? [] : [target.id],
      ),
    ),
  };
}

/**
 * Whether a block inside the scope declares the name as a parameter, so
 * the write is the block's. A lambda in the block can write it as well.
 */
function isOfBlock(
  { target, name }: LocalWrite,
  scope: RbNode | null,
): boolean {
  let from: RbNode | null = target;
  while (from !== null && from.id !== scope?.id) {
    if (blockDeclaring(from, name) !== null) {
      return true;
    }
    from = enclosingDefinition(from);
  }
  return false;
}

function soleWritesIn(
  parameters: ReadonlySet<string>,
  bodyWrites: readonly LocalWrite[],
): Map<string, LocalWrite> {
  const written = new Set<string>(parameters);
  const sole = new Map<string, LocalWrite>();
  for (const write of bodyWrites) {
    if (written.has(write.name) || write.value === null) {
      sole.delete(write.name);
    } else {
      sole.set(write.name, write);
    }
    written.add(write.name);
  }
  return sole;
}

/**
 * What a local read here was set to, when one statement of its method
 * sets it. Null when that statement may be skipped on the way to the
 * read, because Ruby then reads the local as nil.
 */
export function soleValueOf(name: RbNode): RbNode | null {
  const method = enclosingDefinition(name);
  const write =
    method === null
      ? undefined
      : namesOfMethod(method).soleWrites.get(name.text);
  return write === undefined || maySkip(write.at, name) ? null : write.value;
}

/** Whether code can reach `read` without running `statement`: a branch, a block or a rescue around one and not the other. */
export function maySkip(statement: RbNode, read: RbNode): boolean {
  let node = statement;
  let parent = node.parent;
  while (parent !== null && !contains(parent, read)) {
    if (runsSometimes(node, parent)) {
      return true;
    }
    node = parent;
    parent = node.parent;
  }
  return false;
}

export function contains(node: RbNode, inner: RbNode): boolean {
  return node.startIndex <= inner.startIndex && node.endIndex >= inner.endIndex;
}

/** The part of a branching statement that runs when its test passes. */
const ARM_TYPES = new Set([
  ...BLOCK_TYPES,
  "then",
  "else",
  "elsif",
  "when",
  "in_clause",
  "rescue",
  "do",
]);

/** The expressions that run one operand first, and the rest only sometimes, with the field of the first. */
const FIRST_OPERAND: Record<string, string> = {
  if_modifier: "condition",
  unless_modifier: "condition",
  while_modifier: "condition",
  until_modifier: "condition",
  conditional: "condition",
  rescue_modifier: "body",
  binary: "left",
};

/** Whether `parent` runs only some of its parts, and `node` is one it may leave out. */
export function runsSometimes(node: RbNode, parent: RbNode): boolean {
  const first = FIRST_OPERAND[parent.type];
  return (
    ARM_TYPES.has(node.type) ||
    (first !== undefined && field(parent, first)?.id !== node.id)
  );
}

/**
 * The names a method owns. A block parameter is kept apart, because the block
 * owns it and Ruby does not let it outlive the block.
 */
function namesOfMethod(method: RbNode): ScopeNames {
  const cache = cacheFor(method.tree);
  const remembered = cache.byMethod.get(method);
  if (remembered !== undefined) {
    return remembered;
  }
  const body = field(method, "body");
  const names = scopeNames(
    method,
    body === null ? [] : writesOfScope(method, body),
  );
  cache.byMethod.set(method, names);
  return names;
}

/** The names a file has outside any definition, which is a scope with no parameters. */
function namesOfFile(tree: RbTree): ScopeNames {
  const cache = cacheFor(tree);
  cache.file ??= scopeNames(null, writesOfScope(null, tree.rootNode));
  return cache.file;
}

/**
 * Remembers a scope's names from the writes `collectWrites` already read
 * off its body, so the first `ownerOfName` in that scope does not walk the
 * body again. A lambda's facts read the block inside its body, which is
 * not the body `namesOfMethod` reads, so a lambda is left to be read there.
 */
function rememberScopeNames(
  method: RbNode | null,
  body: RbNode,
  bodyWrites: readonly LocalWrite[],
): void {
  const cache = cacheFor(body.tree);
  if (method === null) {
    if (cache.file === null && body.id === body.tree.rootNode.id) {
      cache.file = scopeNames(null, bodyWrites);
    }
    return;
  }
  if (
    cache.byMethod.get(method) === undefined &&
    field(method, "body")?.id === body.id
  ) {
    cache.byMethod.set(method, scopeNames(method, bodyWrites));
  }
}

/**
 * Every scope a name read here could be a local of, innermost first. A
 * lambda runs inside the scope it is written in and keeps that scope's
 * locals alive, so a name it never declared itself can still be one.
 * Anything else owns its names outright, and the file closes the list.
 */
function scopesAround(enclosing: RbNode | null): (RbNode | null)[] {
  const chain: (RbNode | null)[] = [];
  let current = enclosing;
  while (current !== null && current.type === LAMBDA_TYPE) {
    chain.push(current);
    current = enclosingDefinition(current);
  }
  chain.push(current);
  return chain;
}

const namesOfScope = (scope: RbNode | null, node: RbNode): ScopeNames =>
  scope === null ? namesOfFile(node.tree) : namesOfMethod(scope);

/**
 * The node a name written or read at this point belongs to: the nearest block
 * that declares it as a parameter, else the method whose local it is, else
 * null for the file.
 */
export function ownerOfName(
  node: RbNode,
  name: string,
  enclosing: RbNode | null,
): RbNode | null {
  // Ruby refuses a constant assignment inside a method, so a constant is never a local.
  if (readAsType(node) === "constant") {
    return null;
  }
  // A lambda also sees the parameters of the blocks it is written in, so
  // the search in the scope around it goes on from the lambda.
  let from = node;
  for (const scope of scopesAround(enclosing)) {
    const names = namesOfScope(scope, node);
    // Walking up the parents allocates a wrapper per step, so the scope's
    // own names rule out every name no block declares before that walk.
    if (names.blockParams.has(name)) {
      const block = blockDeclaring(from, name);
      if (block !== null) {
        return block;
      }
    }
    if (scope !== null && names.locals.has(name)) {
      return scope;
    }
    from = scope ?? from;
  }
  return null;
}

/**
 * Whether a bare name here is a local. Ruby writes a local read and a
 * call of a method on `self` the same way, so a name that no surrounding
 * scope wrote to is a call.
 */
export function isLocalName(
  node: RbNode,
  name: string,
  enclosing: RbNode | null,
): boolean {
  let from = node;
  for (const scope of scopesAround(enclosing)) {
    const names = namesOfScope(scope, node);
    if (names.blockParams.has(name) && blockDeclaring(from, name) !== null) {
      return true;
    }
    if (names.locals.has(name)) {
      return true;
    }
    from = scope ?? from;
  }
  return false;
}

/** The nearest block around a node that declares the name as a parameter. */
function blockDeclaring(node: RbNode, name: string): RbNode | null {
  let current = node.parent;
  while (current !== null) {
    if (BLOCK_TYPES.has(current.type) && parameterNames(current).has(name)) {
      return current;
    }
    if (OWN_BODY_TYPES.has(current.type)) {
      return null;
    }
    current = current.parent;
  }
  return null;
}

function parameterWrites(method: RbNode | null): LocalWrite[] {
  return (method === null ? [] : parametersOf(method)).flatMap((param) =>
    namesDeclaredBy(param).map((name) => writeOf(name, name, param, true)),
  );
}

/**
 * Every name one scope writes, grouped. `method` is the method being walked,
 * or null for the file, and `body` is the statements it runs. A write inside
 * a block the body contains is grouped here too, since the name it writes
 * belongs to the enclosing scope unless the block declares it as a parameter.
 */
export function collectWrites(
  method: RbNode | null,
  body: RbNode,
): readonly NameWrites[] {
  const { writesByBody } = cacheFor(body.tree);
  let found = writesByBody.get(body);
  if (found === undefined) {
    found = groupedWrites(method, body);
    writesByBody.set(body, found);
  }
  return found;
}

function groupedWrites(method: RbNode | null, body: RbNode): NameWrites[] {
  const bodyWrites = writesOfScope(method, body);
  rememberScopeNames(method, body, bodyWrites);
  const writes = [...parameterWrites(method), ...bodyWrites].sort(
    (left, right) => left.target.startIndex - right.target.startIndex,
  );
  const targetIds = new Set(writes.map((write) => write.target.id));

  const groups = new Map<string, NameWrites>();
  for (const write of writes) {
    const owner = ownerOfName(write.target, write.name, write.lambda ?? method);
    const key = `${owner === null ? "" : owner.id} ${write.name}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, {
        owner,
        name: write.name,
        writes: [write],
        ordered: false,
      });
      continue;
    }
    group.writes.push(write);
  }

  const rules = nameReads(targetIds);
  for (const group of groups.values()) {
    const scope = group.owner === null ? body : field(group.owner, "body");
    if (scope === null) {
      continue;
    }
    group.ordered = writesRunInOrder(
      scope,
      group.name,
      group.writes.map((write) => orderedWrite(write, scope)),
      rules,
    );
  }
  return [...groups.values()];
}

/**
 * Whether one body's writes to an instance variable run once each, in the
 * order they are written. The writes come from the expression walk instead
 * of from `collectWrites`, so each arrives as the target node it writes to.
 */
export function instanceWritesRunInOrder(
  body: RbNode,
  name: string,
  targets: readonly RbNode[],
): boolean {
  return writesRunInOrder(
    body,
    name,
    targets.map((target) => targetWrite(body, target)),
    nameReads(new Set(targets.map((target) => target.id))),
  );
}

/**
 * The same for one body's writes to a property through a name,
 * `job.retries = 3`, whose reads are calls written the same way.
 */
export function propertyWritesRunInOrder(
  body: RbNode,
  spelling: string,
  targets: readonly RbNode[],
): boolean {
  return writesRunInOrder(
    body,
    spelling,
    targets.map((target) => targetWrite(body, target)),
    {
      ...nameReads(new Set(targets.map((target) => target.id))),
      nameTypes: CALL_TYPES,
    },
  );
}

const CALL_TYPES: ReadonlySet<string> = new Set(["call"]);

/** A write is a statement of the body's own list when its assignment is. */
function targetWrite(body: RbNode, target: RbNode): OrderedWrite<RbNode> {
  return { at: target, direct: target.parent?.parent?.id === body.id };
}

/**
 * A write is a statement of the scope's own list when the scope is its
 * parent. A parameter arrives before the body runs, so no statement of the
 * body orders it.
 */
function orderedWrite(write: LocalWrite, scope: RbNode): OrderedWrite<RbNode> {
  return {
    at: write.at,
    direct: !write.fromParameter && write.at.parent?.id === scope.id,
  };
}

/**
 * What the shared read walk needs to know about Ruby. The targets it has
 * to leave out are the ones this scope writes, so each reading of a scope
 * builds its own.
 */
function nameReads(targetIds: ReadonlySet<number>): NameReads<RbNode> {
  return {
    nameTypes: READ_NAME_TYPES,
    laterBodies: LATER_BODY_TYPES,
    childrenOf: bodyStatements,
    isRead: (node) => isNameRead(node, targetIds),
  };
}

/** A key written with no value, the `a` in `f(a:)`, reads the local it spells too. */
const READ_NAME_TYPES: ReadonlySet<string> = new Set([
  ...RUBY_NAME_TYPES,
  "hash_key_symbol",
]);

function isNameRead(node: RbNode, targetIds: ReadonlySet<number>): boolean {
  if (targetIds.has(node.id)) {
    return false;
  }
  if (node.type === "hash_key_symbol") {
    return isShorthandKey(node);
  }
  // In `query.where`, `where` is a method called on the receiver, even when a local has that name.
  const parent = node.parent;
  return !(
    parent !== null &&
    parent.type === "call" &&
    field(parent, "method")?.id === node.id &&
    field(parent, "receiver") !== null
  );
}
