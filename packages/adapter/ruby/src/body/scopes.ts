/**
 * Who declares each name of a file, worked out in one pass before any
 * steps are made.
 *
 * A file, a method and a class have locals of their own. A block and a
 * lambda also see the locals around them, those that the source wrote
 * before them. A name without a local is a call of a method on `self`, so
 * the same name can be a call first and a local later in the same method.
 */

import { CapturesInFile, MadeBody } from "@suss/resolution/body";

import {
  allChildren,
  children,
  field,
  groupsWrittenBy,
  statementsOf,
} from "../ast.js";
import { heredocOf } from "./heredocs.js";

import type {
  Block,
  BodyOptions,
  Captures,
  Parameter,
  Variable,
} from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

type ScopeKind = "file" | "class" | "method" | "block";

/** What a `break` in a block does to the call that got the block. */
export interface AfterBreak {
  readonly block: Block;
  /** What gets the value of `break value`, or null when nobody uses the value of the call. */
  readonly result: Variable | null;
}

/** A parameter with a name that the caller fills. */
export interface Passed {
  readonly variable: Variable;
  readonly takes: Parameter["takes"];
}

interface Local {
  readonly variable: Variable;
  /** Where the source first writes it. Before that the name is a call. */
  readonly from: number;
}

export class Scope {
  readonly locals = new Map<string, Local>();
  /** The constants and the methods a class body or a file defines. */
  readonly members = new Map<string, Variable>();
  /** What the caller passes, without the names that take a value apart and without the block. */
  readonly passed: Passed[] = [];
  /** `self`, in the scopes that have one of their own. */
  readonly self: Variable | null;
  /** The block a method gets, once something in the method uses it. */
  blockPassed: Variable | null = null;
  /** Whether the source has parameters. A block without them can use `it` and `_1`. */
  namesItsParameters = false;
  /** The loops around the line the pass is at. */
  loops = 0;
  /** For a block that has a `break`. */
  hasBreak = false;
  /** Set each time the steps of the body around are made. */
  afterBreak: AfterBreak | null = null;

  constructor(
    readonly kind: ScopeKind,
    readonly around: Scope | null,
    readonly body: MadeBody,
    /** Whether `return` ends this body. In a block it ends the method around it. */
    readonly endsOnReturn: boolean,
    /** For a method, what `super` calls. */
    readonly methodName: string | null = null,
  ) {
    this.self = kind === "block" ? null : body.declare("self");
  }
}

/** Reads the syntax of one method, block, class or file. */
export type ReadContents = (
  node: RbNode,
  scope: Scope,
  file: FileScopes,
) => ReturnType<BodyOptions["contents"]>;

/** How a scope is opened. */
interface Opening {
  readonly kind: ScopeKind;
  readonly endsOnReturn?: boolean;
  readonly takesListApart?: boolean;
  readonly methodName?: string;
}

/** The names a method uses to pass on what it doesn't name itself, as in `find(*, **, &)`. */
export const UNNAMED = { list: "*", names: "**", block: "&" } as const;

export class FileScopes {
  readonly file: Scope;
  private readonly byNode = new Map<number, Scope>();
  private readonly outside = new Map<string, Variable>();
  private readonly captures = new CapturesInFile();
  /** The pieces the parser couldn't place that this has been to. */
  private readonly unplaced = new Set<number>();
  /** The constants read so far. Who declares one is only known at the end, because a class can come later. */
  private constants: [name: string, scope: Scope][] = [];

  constructor(
    path: string,
    private readonly root: RbNode,
    private readonly read: ReadContents,
  ) {
    const body = new MadeBody({
      ...RUNS_AT_ONCE,
      kind: "file",
      startsAt: root.startIndex,
      around: path,
      contents: () => this.read(this.root, this.file, this),
    });
    this.file = new Scope("file", null, body, true);
    this.byNode.set(root.id, this.file);
    this.visitAll(children(root), this.file);
    for (const [name, scope] of this.constants) {
      this.captures.readIn(scope.body, this.constant(name, scope));
    }
    this.constants = [];
  }

  /** The scope that a method, a block, a lambda, a class or the file opens. */
  of(node: RbNode): Scope {
    const scope = this.byNode.get(node.id);
    if (scope === undefined) {
      throw new Error(`A ${node.type} at ${node.startIndex} opens no scope`);
    }
    return scope;
  }

  /** The scope a node is written in. */
  around(node: RbNode): Scope {
    for (let at = node.parent; at !== null; at = at.parent) {
      const scope = this.byNode.get(at.id);
      if (scope !== undefined) {
        return scope;
      }
    }
    return this.file;
  }

  /** The variables of the bodies around a body that it uses, or that something in it does. */
  capturesOf(body: MadeBody): Captures {
    return this.captures.of(body);
  }

  /** The local a name is at a place in the source, or null when it's a call there. */
  local(name: string, from: Scope, at: number): Variable | null {
    for (let scope: Scope | null = from; scope !== null; scope = scope.around) {
      const own = scope.locals.get(name);
      if (own !== undefined && own.from <= at) {
        return own.variable;
      }
      if (scope.kind !== "block") {
        return null;
      }
    }
    return null;
  }

  /** The constant a name is. One that the classes around it don't write can be from anywhere. */
  constant(name: string, from: Scope): Variable {
    for (let scope: Scope | null = from; scope !== null; scope = scope.around) {
      const own = scope.members.get(name);
      if (own !== undefined) {
        return own;
      }
    }
    return this.fromOutside(name);
  }

  /** A global, or a constant that the file doesn't write. */
  fromOutside(name: string): Variable {
    let variable = this.outside.get(name);
    if (variable === undefined) {
      variable = { name, declaredBy: "outside", nth: 0, isMember: false };
      this.outside.set(name, variable);
    }
    return variable;
  }

  // ---------------------------------------------------------------------------
  // The pass over the file
  // ---------------------------------------------------------------------------

  private visitAll(nodes: readonly RbNode[], scope: Scope): void {
    for (const node of nodes) {
      this.visit(node, scope);
    }
  }

  private visit(node: RbNode | null, scope: Scope): void {
    if (node === null) {
      return;
    }
    const visit = this.visits[node.type];
    if (visit === undefined) {
      this.visitAll(children(node), scope);
      return;
    }
    visit(node, scope);
    // The parser puts what it couldn't place anywhere, and the visits only go to the parts they know.
    for (const child of node.children) {
      if (child.type === "ERROR" && !this.unplaced.has(child.id)) {
        this.visit(child, scope);
      }
    }
  }

  private readonly visits: Readonly<
    Record<string, (node: RbNode, scope: Scope) => void>
  > = {
    identifier: (node, scope) => this.reads(node, scope),
    self: (_, scope) => this.usesSelf(scope),
    instance_variable: (_, scope) => this.usesSelf(scope),
    class_variable: (_, scope) => this.usesSelf(scope),
    constant: (node, scope) => this.constants.push([node.text, scope]),
    scope_resolution: (node, scope) => {
      const outer = field(node, "scope");
      const name = field(node, "name")?.text;
      if (outer === null && name !== undefined) {
        this.constants.push([name, scope]);
      }
      this.visit(outer, scope);
    },
    pair: (node, scope) => this.pair(node, scope),

    assignment: (node, scope) => {
      this.target(field(node, "left"), scope);
      this.visit(field(node, "right"), scope);
    },
    operator_assignment: (node, scope) => {
      const left = field(node, "left");
      this.target(left, scope);
      if (left?.type === "identifier" || left?.type === "constant") {
        this.visit(left, scope);
      }
      this.visit(field(node, "right"), scope);
    },
    exception_variable: (node, scope) => this.targets(node, scope),
    in_clause: (node, scope) => {
      this.pattern(field(node, "pattern"), scope);
      this.visit(field(node, "guard"), scope);
      this.visit(field(node, "body"), scope);
    },
    match_pattern: (node, scope) => this.matches(node, scope),
    test_pattern: (node, scope) => this.matches(node, scope),
    binary: (node, scope) => {
      this.visitAll(children(node), scope);
      for (const name of groupsWrittenBy(node)) {
        this.bind(name, scope, node.endIndex);
      }
    },

    call: (node, scope) => this.call(node, scope),
    ERROR: (node, scope) => {
      this.unplaced.add(node.id);
      this.visitAll(children(node), scope);
    },
    // `rows[1] { }` also calls a method.
    block: (node, scope) => this.blockIn(node, scope, BLOCK),
    do_block: (node, scope) => this.blockIn(node, scope, BLOCK),
    super: (_, scope) => this.passesOn(scope),
    yield: (node, scope) => {
      this.usesBlock(scope);
      this.visitAll(children(node), scope);
    },
    splat_argument: (node, scope) => this.spread(node, UNNAMED.list, scope),
    hash_splat_argument: (node, scope) =>
      this.spread(node, UNNAMED.names, scope),
    block_argument: (node, scope) => this.spread(node, UNNAMED.block, scope),
    forward_argument: (node, scope) => {
      for (const name of Object.values(UNNAMED)) {
        this.readsLocal(name, node, scope);
      }
    },

    while: (node, scope) => this.loop(node, scope),
    until: (node, scope) => this.loop(node, scope),
    while_modifier: (node, scope) => this.loop(node, scope),
    until_modifier: (node, scope) => this.loop(node, scope),
    for: (node, scope) => {
      this.target(field(node, "pattern"), scope);
      this.visit(field(node, "value"), scope);
      scope.loops += 1;
      this.visit(field(node, "body"), scope);
      scope.loops -= 1;
    },
    break: (node, scope) => {
      scope.hasBreak ||= scope.loops === 0;
      this.visitAll(children(node), scope);
    },

    method: (node, scope) => {
      const name = field(node, "name")?.text ?? "";
      this.define(name, scope);
      this.methodIn(node, name, scope);
    },
    singleton_method: (node, scope) => {
      this.visit(field(node, "object"), scope);
      this.methodIn(node, field(node, "name")?.text ?? "", scope);
    },
    lambda: (node, scope) => this.blockIn(node, scope, LAMBDA),
    class: (node, scope) => this.classIn(node, scope),
    module: (node, scope) => this.classIn(node, scope),
    singleton_class: (node, scope) => {
      this.visit(field(node, "value"), scope);
      this.open(node, scope, { kind: "class" });
    },

    heredoc_beginning: (node, scope) => this.visitAll(heredocOf(node), scope),
    heredoc_body: () => {},
    alias: (node, scope) => {
      const name = field(node, "name");
      if (name !== null && name.type !== "global_variable") {
        this.define(name.text, scope);
      }
    },
    undef: () => {},
    // It runs after everything else, and sees the locals around it as a block does.
    end_block: (node, scope) => this.blockIn(node, scope, BLOCK),
  };

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  private reads(node: RbNode, scope: Scope): void {
    const name = node.text;
    if (this.readsLocal(name, node, scope)) {
      return;
    }
    if (IMPLICIT.test(name) && takesImplicit(scope)) {
      const variable = this.declare(name, scope, 0);
      scope.passed.push({ variable, takes: "position" });
      return;
    }
    this.usesSelf(scope);
  }

  private readsLocal(name: string, node: RbNode, scope: Scope): boolean {
    const variable = this.local(name, scope, node.startIndex);
    if (variable !== null) {
      this.captures.readIn(scope.body, variable);
    }
    return variable !== null;
  }

  private usesSelf(scope: Scope): void {
    const { self } = ownerOf(scope);
    if (self !== null) {
      this.captures.readIn(scope.body, self);
    }
  }

  private usesBlock(scope: Scope): void {
    const method = ownerOf(scope);
    if (method.kind === "method") {
      method.blockPassed ??= method.body.declare(UNNAMED.block);
      this.captures.readIn(scope.body, method.blockPassed);
    }
  }

  /** A bare `super` passes what the parameters are at that moment, and the block. */
  private passesOn(scope: Scope): void {
    this.usesSelf(scope);
    this.usesBlock(scope);
    for (const { variable } of ownerOf(scope).passed) {
      this.captures.readIn(scope.body, variable);
    }
  }

  /** `{ status: }` reads the local or calls the method it's named after. */
  private pair(node: RbNode, scope: Scope): void {
    const key = field(node, "key");
    const value = field(node, "value");
    if (key !== null && value === null) {
      if (isConstantName(key.text)) {
        this.constants.push([key.text, scope]);
        return;
      }
      this.reads(key, scope);
      return;
    }
    if (key?.type !== "hash_key_symbol") {
      this.visit(key, scope);
    }
    this.visit(value, scope);
  }

  private spread(node: RbNode, unnamed: string, scope: Scope): void {
    const parts = children(node);
    if (parts.length === 0) {
      this.readsLocal(unnamed, node, scope);
      return;
    }
    this.visitAll(parts, scope);
  }

  private call(node: RbNode, scope: Scope): void {
    const receiver = field(node, "receiver");
    const method = field(node, "method");
    const block = field(node, "block");
    if (receiver === null) {
      this.usesSelf(scope);
    }
    if (method?.type === "super" || method?.text === BLOCK_GIVEN) {
      this.usesBlock(scope);
    }
    this.visit(receiver, scope);
    this.visit(field(node, "arguments"), scope);
    if (block !== null) {
      const isLambda =
        receiver === null && ENDS_ITS_BLOCK.has(method?.text ?? "");
      this.blockIn(block, scope, isLambda ? LAMBDA : BLOCK);
    }
  }

  private loop(node: RbNode, scope: Scope): void {
    scope.loops += 1;
    this.visitAll(children(node), scope);
    scope.loops -= 1;
  }

  // ---------------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------------

  private bind(name: string, scope: Scope, from: number): void {
    const variable =
      this.local(name, scope, from) ?? this.declare(name, scope, from);
    this.captures.writtenIn(scope.body, variable);
  }

  private declare(name: string, scope: Scope, from: number): Variable {
    // `|(id, _), _|` has the name twice, and the first one is where it starts.
    const known = scope.locals.get(name);
    const variable = known?.variable ?? scope.body.declare(name);
    scope.locals.set(name, {
      variable,
      from: Math.min(known?.from ?? from, from),
    });
    return variable;
  }

  /** A constant or a method belongs to the class whose body is around it. */
  private define(name: string, scope: Scope): void {
    const owner = definesIn(scope);
    let variable = owner.members.get(name);
    if (variable === undefined) {
      variable = owner.body.declare(name, true);
      owner.members.set(name, variable);
    }
    this.captures.writtenIn(scope.body, variable);
  }

  private target(target: RbNode | null, scope: Scope): void {
    if (target === null) {
      return;
    }
    if (target.type === "identifier") {
      this.bind(target.text, scope, target.startIndex);
      return;
    }
    if (target.type === "constant") {
      this.define(target.text, scope);
      return;
    }
    if (TARGET_LISTS.has(target.type)) {
      this.targets(target, scope);
      return;
    }
    // `row.total` and `rows[at]` read the object and the key.
    this.visit(target, scope);
  }

  private targets(list: RbNode, scope: Scope): void {
    for (const part of children(list)) {
      this.target(part, scope);
    }
  }

  private matches(node: RbNode, scope: Scope): void {
    this.visit(field(node, "value"), scope);
    this.pattern(field(node, "pattern"), scope);
  }

  private pattern(pattern: RbNode | null, scope: Scope): void {
    if (pattern === null) {
      return;
    }
    if (pattern.type === "identifier") {
      this.bind(pattern.text, scope, pattern.startIndex);
      return;
    }
    if (!PATTERNS.has(pattern.type)) {
      this.visit(pattern, scope);
      return;
    }
    const key =
      pattern.type === "keyword_pattern" ? field(pattern, "key") : null;
    if (key?.type === "hash_key_symbol" && field(pattern, "value") === null) {
      this.bind(key.text, scope, key.startIndex);
      return;
    }
    for (const part of children(pattern)) {
      if (part.id !== key?.id) {
        this.pattern(part, scope);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // What opens a scope
  // ---------------------------------------------------------------------------

  private open(node: RbNode, around: Scope, opening: Opening): Scope {
    const { kind, endsOnReturn = true, takesListApart = false } = opening;
    const body = new MadeBody({
      ...RUNS_AT_ONCE,
      kind: kind === "class" ? "class" : "function",
      takesListApart,
      startsAt: node.startIndex,
      around: around.body,
      contents: () => this.read(node, this.of(node), this),
    });
    const scope = new Scope(
      kind,
      around,
      body,
      endsOnReturn,
      opening.methodName,
    );
    this.byNode.set(node.id, scope);
    const parameters = field(node, "parameters");
    scope.namesItsParameters = parameters !== null;
    this.parameters(parameters, scope);
    this.visitAll(statementsIn(node), scope);
    return scope;
  }

  private methodIn(node: RbNode, methodName: string, scope: Scope): void {
    this.open(node, scope, { kind: "method", methodName });
  }

  private blockIn(node: RbNode, scope: Scope, opening: Opening): void {
    this.open(
      node,
      scope,
      opening === BLOCK
        ? { ...BLOCK, takesListApart: takesListApart(node) }
        : opening,
    );
  }

  private classIn(node: RbNode, scope: Scope): void {
    const name = field(node, "name");
    if (name?.type === "constant") {
      this.define(name.text, scope);
      this.constants.push([name.text, scope]);
    } else {
      this.visit(name, scope);
    }
    this.visit(field(node, "superclass"), scope);
    this.open(node, scope, { kind: "class" });
  }

  private parameters(parameters: RbNode | null, scope: Scope): void {
    const { given, others } = parametersIn(parameters);
    for (const parameter of given) {
      this.parameter(parameter, scope, true);
    }
    // `|row; found|` starts a new `found` for the block.
    for (const { text, startIndex } of others) {
      this.declare(text, scope, startIndex);
    }
  }

  private parameter(parameter: RbNode, scope: Scope, isPassed: boolean): void {
    if (parameter.type === "destructured_parameter") {
      for (const part of children(parameter)) {
        this.parameter(part, scope, false);
      }
      return;
    }
    for (const { name, takes } of takenBy(parameter)) {
      const variable = this.declare(name, scope, parameter.startIndex);
      if (takes === "block") {
        scope.blockPassed = variable;
      } else if (isPassed) {
        scope.passed.push({ variable, takes });
      }
    }
    this.visit(field(parameter, "value"), scope);
  }
}

/** Asks whether the method around it got a block. */
export const BLOCK_GIVEN = "block_given?";

/** The parameters of `rows.map { it.id }` and `pairs.map { _2 }`. */
const IMPLICIT = /^(?:it|_[1-9])$/;

const takesImplicit = (scope: Scope): boolean =>
  scope.kind === "block" && !scope.namesItsParameters;

/** The place of `_2` in a call, and 0 for `it`. */
export const placeOfImplicit = (name: string): number =>
  name === "it" ? 0 : Number(name.slice(1)) - 1;

const LAMBDA: Opening = { kind: "block", endsOnReturn: true };
const BLOCK: Opening = { kind: "block", endsOnReturn: false };

/** The methods that make a method or a lambda of their block, so `return` ends only the block. */
const ENDS_ITS_BLOCK: ReadonlySet<string> = new Set([
  "lambda",
  "define_method",
  "define_singleton_method",
]);

export const TARGET_LISTS: ReadonlySet<string> = new Set([
  "left_assignment_list",
  "destructured_left_assignment",
  "rest_assignment",
]);

/** The parts of a pattern that can have a name in them. */
const PATTERNS: ReadonlySet<string> = new Set([
  "alternative_pattern",
  "array_pattern",
  "as_pattern",
  "find_pattern",
  "hash_pattern",
  "hash_splat_parameter",
  "keyword_pattern",
  "parenthesized_pattern",
  "splat_parameter",
]);

const RUNS_AT_ONCE = {
  takesListApart: false,
  starts: "atTheCall",
  isAsync: false,
} as const;

export const isConstantName = (name: string): boolean => /^\p{Lu}/u.test(name);

/** The method, the class or the file whose `self` and whose block a scope uses. */
export function ownerOf(scope: Scope): Scope {
  let owner = scope;
  while (owner.kind === "block" && owner.around !== null) {
    owner = owner.around;
  }
  return owner;
}

/** Where a `return` in a scope goes: out of the lambda or the method around it. */
export function endedByReturn(scope: Scope): Scope {
  let ended = scope;
  while (!ended.endsOnReturn && ended.around !== null) {
    ended = ended.around;
  }
  return ended;
}

/** The class or the file that gets what a `def` or `LIMIT = 3` defines. */
export function definesIn(scope: Scope): Scope {
  let owner = scope;
  while (
    (owner.kind === "method" || owner.kind === "block") &&
    owner.around !== null
  ) {
    owner = owner.around;
  }
  return owner;
}

/** The parameters between the bars or the brackets, and the names after a `;`. */
export function parametersIn(parameters: RbNode | null): {
  readonly given: readonly RbNode[];
  readonly others: readonly RbNode[];
} {
  if (parameters === null) {
    return { given: [], others: [] };
  }
  const all = allChildren(parameters);
  const semicolon = all.findIndex(({ type }) => type === ";");
  const named = (nodes: readonly RbNode[]): RbNode[] => {
    const ids = new Set(nodes.map(({ id }) => id));
    return children(parameters).filter(
      ({ id, type }) => ids.has(id) && type !== "comment",
    );
  };
  return semicolon === -1
    ? { given: named(all), others: [] }
    : {
        given: named(all.slice(0, semicolon)),
        others: named(all.slice(semicolon)),
      };
}

/** What runs in a method, a block or a class, and the statements of `END { }`. */
export function statementsIn(node: RbNode): readonly RbNode[] {
  if (node.type === "end_block") {
    return children(node);
  }
  const body = statementsOf(node);
  return body === null ? [] : [body];
}

/** A block with several parameters, or with a comma after the only one, takes a list apart. */
function takesListApart(block: RbNode): boolean {
  const parameters = field(block, "parameters");
  if (parameters === null) {
    return /\b_[2-9]\b/.test(block.text);
  }
  const { given, others } = parametersIn(parameters);
  return (
    given.length > 1 ||
    (given.length === 1 &&
      others.length === 0 &&
      allChildren(parameters).some(({ type }) => type === ","))
  );
}

interface Taken {
  readonly name: string;
  readonly takes: Parameter["takes"];
}

const REST: readonly Taken[] = [
  { name: UNNAMED.list, takes: "otherPositions" },
  { name: UNNAMED.names, takes: "otherNames" },
  { name: UNNAMED.block, takes: "block" },
];

const TAKES: Readonly<Record<string, Parameter["takes"]>> = {
  identifier: "position",
  optional_parameter: "position",
  keyword_parameter: "name",
  splat_parameter: "otherPositions",
  hash_splat_parameter: "otherNames",
  block_parameter: "block",
};

/** What a parameter gets from the caller, which is everything for `...` and nothing for `**nil`. */
export function takenBy(parameter: RbNode): readonly Taken[] {
  if (parameter.type === "forward_parameter") {
    return REST;
  }
  const takes = TAKES[parameter.type];
  if (takes === undefined) {
    return [];
  }
  const name =
    parameter.type === "identifier"
      ? parameter.text
      : (field(parameter, "name")?.text ??
        REST.find((one) => one.takes === takes)?.name);
  return name === undefined ? [] : [{ name, takes }];
}
