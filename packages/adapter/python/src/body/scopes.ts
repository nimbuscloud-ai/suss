/**
 * Who declares each name of a file, worked out in one pass before any
 * steps are made.
 *
 * Python has a scope for the file, for each function and for each class.
 * A comprehension has one as well, in the body it's written in. A name in
 * a class body is only visible to code directly in that body.
 */

import { MadeBody } from "@suss/resolution/body";

import { children, field, fields, isAsync } from "../ast.js";
import { namesBoundBy } from "./patterns.js";

import type { BodyOptions, Captures, Variable } from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

/**
 * `firstLine` is for the types in a function's first line, which can use
 * what's around the function and belong to its body all the same. `types`
 * is for the `T` of `def first[T]`.
 */
type ScopeKind =
  | "file"
  | "function"
  | "class"
  | "comprehension"
  | "firstLine"
  | "types";

export class Scope {
  /** What it declares itself. */
  readonly names = new Map<string, Variable>();
  /** Where the source first gives each of them a value. */
  readonly startsAt = new Map<string, number>();
  /** The names a `global` or a `nonlocal` sends to a scope further out. */
  readonly sentOut = new Map<string, "global" | "nonlocal">();
  readonly read = new Set<string>();
  readonly written = new Set<string>();
  /** The names a class body reads before it has given its own of that name a value. */
  readonly readsBeforeWrites = new Set<number>();
  /** For a function, the scope of the types in its first line. */
  firstLine: Scope | null = null;
  /** The variables with the defaults of a function, which its `def` works out. */
  readonly defaults = new Map<number, Variable>();

  constructor(
    readonly kind: ScopeKind,
    readonly around: Scope | null,
    readonly body: MadeBody,
  ) {}
}

/** Reads the syntax of one function, class, generator expression or file. */
export type ReadContents = (
  node: PyNode,
  scope: Scope,
  file: FileScopes,
) => ReturnType<BodyOptions["contents"]>;

export class FileScopes {
  readonly file: Scope;
  private readonly byNode = new Map<number, Scope>();
  private readonly outside = new Map<string, Variable>();
  private readonly captures = new Map<MadeBody, CapturesOf>();
  private readonly all: Scope[] = [];

  constructor(
    path: string,
    private readonly root: PyNode,
    private readonly read: ReadContents,
  ) {
    const body = new MadeBody({
      ...RUNS_AT_ONCE,
      kind: "file",
      startsAt: root.startIndex,
      around: path,
      contents: () => this.read(this.root, this.file, this),
    });
    this.file = this.scope("file", null, body);
    this.byNode.set(root.id, this.file);
    this.visitAll(children(root), this.file);
    this.findCaptures();
  }

  /** The scope that a function, a class, a comprehension or the file opens. */
  of(node: PyNode): Scope {
    const scope = this.byNode.get(node.id);
    if (scope === undefined) {
      throw new Error(`A ${node.type} at ${node.startIndex} opens no scope`);
    }
    return scope;
  }

  /** The variables of the bodies around a body that it uses, or that something in it does. */
  capturesOf(body: MadeBody): Captures {
    const { reads, writes } = this.captures.get(body) ?? NO_CAPTURES;
    return { reads: [...reads], writes: [...writes] };
  }

  /** The variable a name written in `from` is. */
  variableOf(name: string, from: Scope): Variable {
    let seesClass = true;
    for (let at: Scope | null = from; at !== null; at = at.around) {
      if (at.kind === "class" && !seesClass) {
        continue;
      }
      if (at.sentOut.get(name) === "global") {
        return this.declare(name, this.file, 0);
      }
      const own = at.names.get(name);
      if (own !== undefined) {
        return own;
      }
      seesClass &&= at.kind === "firstLine" || at.kind === "types";
    }
    return this.outsideVariable(name);
  }

  private outsideVariable(name: string): Variable {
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

  private scope(kind: ScopeKind, around: Scope | null, body: MadeBody): Scope {
    const scope = new Scope(kind, around, body);
    this.all.push(scope);
    return scope;
  }

  private declare(name: string, scope: Scope, at: number): Variable {
    const known = scope.names.get(name);
    if (known !== undefined) {
      return known;
    }
    const variable = scope.body.declare(name, scope.kind === "class");
    scope.names.set(name, variable);
    scope.startsAt.set(name, at);
    return variable;
  }

  /** A name that gets a value here. */
  private bind(name: PyNode, scope: Scope, declaredIn: Scope = scope): void {
    scope.written.add(name.text);
    if (!declaredIn.sentOut.has(name.text)) {
      this.declare(name.text, declaredIn, name.startIndex);
    }
  }

  private visitAll(nodes: readonly PyNode[], scope: Scope): void {
    for (const node of nodes) {
      this.visit(node, scope);
    }
  }

  private visit(node: PyNode | null, scope: Scope): void {
    if (node === null) {
      return;
    }
    const visit = this.visits[node.type];
    if (visit === undefined) {
      this.visitAll(children(node), scope);
      return;
    }
    visit(node, scope);
  }

  private readonly visits: Readonly<
    Record<string, (node: PyNode, scope: Scope) => void>
  > = {
    identifier: (node, scope) => {
      scope.read.add(node.text);
      if (scope.kind === "class" && !scope.names.has(node.text)) {
        scope.readsBeforeWrites.add(node.id);
      }
    },
    attribute: (node, scope) => this.visit(field(node, "object"), scope),
    keyword_argument: (node, scope) => this.visit(field(node, "value"), scope),
    member_type: (node, scope) => this.visit(children(node)[0] ?? null, scope),

    assignment: (node, scope) => {
      this.visit(field(node, "type"), scope);
      this.visit(field(node, "right"), scope);
      this.target(field(node, "left"), scope);
    },
    augmented_assignment: (node, scope) => {
      this.visit(field(node, "left"), scope);
      this.visit(field(node, "right"), scope);
      this.target(field(node, "left"), scope);
    },
    named_expression: (node, scope) => {
      this.visit(field(node, "value"), scope);
      const name = field(node, "name");
      if (name !== null) {
        this.bind(name, scope, outsideComprehensions(scope));
      }
    },
    for_statement: (node, scope) => {
      this.visit(field(node, "right"), scope);
      this.target(field(node, "left"), scope);
      this.visit(field(node, "body"), scope);
      this.visit(field(node, "alternative"), scope);
    },
    delete_statement: (node, scope) => this.target(node, scope),
    as_pattern: (node, scope) => {
      this.visit(children(node)[0] ?? null, scope);
      this.target(field(node, "alias"), scope);
    },
    type_alias_statement: (node, scope) => this.typeAlias(node, scope),

    import_statement: (node, scope) => this.imports(node, scope),
    import_from_statement: (node, scope) => this.imports(node, scope),
    global_statement: (node, scope) => this.sendsOut(node, "global", scope),
    nonlocal_statement: (node, scope) => this.sendsOut(node, "nonlocal", scope),

    case_pattern: (node, scope) => this.pattern(node, scope),

    function_definition: (node, scope) => {
      this.bindField(node, scope);
      this.functionIn(node, scope);
    },
    lambda: (node, scope) => this.functionIn(node, scope),
    class_definition: (node, scope) => this.classIn(node, scope),
    list_comprehension: (node, scope) => this.comprehension(node, scope),
    set_comprehension: (node, scope) => this.comprehension(node, scope),
    dictionary_comprehension: (node, scope) => this.comprehension(node, scope),
    generator_expression: (node, scope) => this.generator(node, scope),
  };

  private bindField(node: PyNode, scope: Scope): void {
    const name = field(node, "name");
    if (name !== null) {
      this.bind(name, scope);
    }
  }

  /** Every name in a target gets a value, and `row.total` and `rows[at]` read theirs. */
  private target(target: PyNode | null, scope: Scope): void {
    if (target === null) {
      return;
    }
    if (target.type === "identifier") {
      this.bind(target, scope);
      return;
    }
    if (target.type === "attribute" || target.type === "subscript") {
      this.visit(target, scope);
      return;
    }
    for (const part of children(target)) {
      this.target(part, scope);
    }
  }

  private imports(node: PyNode, scope: Scope): void {
    for (const one of fields(node, "name")) {
      const name = field(one, "alias") ?? children(one)[0];
      if (name !== undefined) {
        this.bind(name, scope);
      }
    }
  }

  private sendsOut(
    node: PyNode,
    to: "global" | "nonlocal",
    scope: Scope,
  ): void {
    for (const name of children(node)) {
      scope.sentOut.set(name.text, to);
      if (to === "global") {
        this.declare(name.text, this.file, name.startIndex);
      }
    }
  }

  /** What a pattern doesn't give a value, such as `Color` in `Color.RED`, is read. */
  private pattern(pattern: PyNode, scope: Scope): void {
    const bound = new Set(namesBoundBy(pattern).map(({ id }) => id));
    for (const name of pattern.descendantsOfType("identifier")) {
      if (bound.has(name.id)) {
        this.bind(name, scope);
        continue;
      }
      scope.read.add(name.text);
    }
  }

  private functionIn(node: PyNode, scope: Scope): void {
    const around = this.typeParameters(field(node, "type_parameters"), scope);
    const body = this.bodyFor(node, scope, {
      isAsync: isAsync(node),
      starts: startOf(node),
    });
    const firstLine = this.scope("firstLine", around, body);
    const inner = this.scope("function", around, body);
    inner.firstLine = firstLine;
    this.byNode.set(node.id, inner);

    for (const parameter of children(field(node, "parameters"))) {
      this.visit(field(parameter, "value"), around);
      this.visit(field(parameter, "type"), firstLine);
      const name = nameOfParameter(parameter);
      if (name !== null) {
        this.bind(name, inner);
      }
    }
    this.visit(field(node, "return_type"), firstLine);
    this.visit(field(node, "body"), inner);
  }

  private classIn(node: PyNode, scope: Scope): void {
    this.bindField(node, scope);
    const around = this.typeParameters(field(node, "type_parameters"), scope);
    this.visit(field(node, "superclasses"), around);
    const inner = this.scope(
      "class",
      around,
      this.bodyFor(node, scope, { kind: "class" }),
    );
    this.byNode.set(node.id, inner);
    this.visit(field(node, "body"), inner);
  }

  private bodyFor(
    node: PyNode,
    { body }: Scope,
    options: Partial<Pick<BodyOptions, "kind" | "isAsync" | "starts">> = {},
  ): MadeBody {
    return new MadeBody({
      ...RUNS_AT_ONCE,
      kind: "function",
      ...options,
      startsAt: node.startIndex,
      around: body,
      contents: () => this.read(node, this.of(node), this),
    });
  }

  /** `T` in `class Box[T]`. Nothing can be said about its value. */
  private typeParameters(parameters: PyNode | null, scope: Scope): Scope {
    if (parameters === null) {
      return scope;
    }
    const types = this.scope("types", scope, scope.body);
    for (const { text: name } of parameters.descendantsOfType("identifier")) {
      types.names.set(name, {
        name,
        declaredBy: "unknown",
        nth: 0,
        isMember: false,
      });
    }
    return types;
  }

  private typeAlias(node: PyNode, scope: Scope): void {
    const [name, parameters = null] = field(node, "left")?.descendantsOfType([
      "identifier",
      "type_parameter",
    ]) ?? [null];
    if (name !== null && name !== undefined) {
      this.bind(name, scope);
    }
    this.visit(field(node, "right"), this.typeParameters(parameters, scope));
  }

  /** The first collection is read outside the comprehension, and everything else in it. */
  private comprehension(node: PyNode, scope: Scope): void {
    this.clauses(node, scope, this.scope("comprehension", scope, scope.body));
  }

  private generator(node: PyNode, scope: Scope): void {
    const body = this.bodyFor(node, scope, { starts: "whenAskedForAValue" });
    this.clauses(node, scope, this.scope("comprehension", scope, body));
  }

  private clauses(node: PyNode, outer: Scope, inner: Scope): void {
    this.byNode.set(node.id, inner);
    let collectionIn = outer;
    for (const clause of children(node).slice(1)) {
      if (clause.type !== "for_in_clause") {
        this.visit(clause, inner);
        continue;
      }
      this.visit(field(clause, "right"), collectionIn);
      this.target(field(clause, "left"), inner);
      collectionIn = inner;
    }
    this.visit(field(node, "body"), inner);
  }

  // ---------------------------------------------------------------------------
  // What each body uses of the ones around it
  // ---------------------------------------------------------------------------

  private findCaptures(): void {
    for (const scope of this.all) {
      for (const name of scope.read) {
        this.uses("reads", this.variableOf(name, scope), scope);
        const { around } = scope;
        // A class body reads the one outside until it has given its own a value.
        if (scope.kind === "class" && scope.names.has(name) && around) {
          this.uses("reads", this.variableOf(name, around), scope);
        }
      }
      for (const name of scope.written) {
        this.uses("writes", this.variableOf(name, scope), scope);
      }
    }
  }

  private uses(
    how: keyof CapturesOf,
    variable: Variable,
    { body }: Scope,
  ): void {
    const { declaredBy } = variable;
    if (typeof declaredBy === "string") {
      return;
    }
    for (
      let at: MadeBody | null = body;
      at !== null && at !== declaredBy;
      at = at.around
    ) {
      let captures = this.captures.get(at);
      if (captures === undefined) {
        captures = { reads: new Set(), writes: new Set() };
        this.captures.set(at, captures);
      }
      captures[how].add(variable);
    }
  }
}

interface CapturesOf {
  readonly reads: Set<Variable>;
  readonly writes: Set<Variable>;
}

const NO_CAPTURES: Captures = { reads: [], writes: [] };

const RUNS_AT_ONCE = {
  takesListApart: false,
  starts: "atTheCall",
  isAsync: false,
} as const;

/** `:=` in a comprehension writes to a name of the function around it. */
function outsideComprehensions(scope: Scope): Scope {
  let at = scope;
  while (at.kind === "comprehension" && at.around !== null) {
    at = at.around;
  }
  return at;
}

function startOf(fn: PyNode): BodyOptions["starts"] {
  if (yieldsIn(field(fn, "body"))) {
    return "whenAskedForAValue";
  }
  return isAsync(fn) ? "whenWaitedFor" : "atTheCall";
}

const OWN_BODIES: ReadonlySet<string> = new Set([
  "function_definition",
  "lambda",
  "generator_expression",
]);

function yieldsIn(node: PyNode | null): boolean {
  if (node === null || OWN_BODIES.has(node.type)) {
    return false;
  }
  return node.type === "yield" || children(node).some(yieldsIn);
}

/** The name a parameter declares, also for `*args` and `**options: str`. */
export function nameOfParameter(parameter: PyNode): PyNode | null {
  if (parameter.type === "identifier") {
    return parameter;
  }
  const inside = field(parameter, "name") ?? children(parameter)[0];
  return inside === undefined ? null : nameOfParameter(inside);
}
