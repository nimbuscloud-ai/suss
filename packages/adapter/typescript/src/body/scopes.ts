/**
 * Which variable each name of a file is, worked out from the syntax. The
 * type checker isn't asked.
 *
 * A name can be used before the source declares it, so what it refers to
 * is only known once the whole file is read. The pass that reads the file
 * opens the scopes here, and the steps of the bodies ask afterwards.
 */

import { ts } from "ts-morph";

import { CapturesInFile, MadeBody } from "@suss/resolution/body";

import { ARGUMENTS, hasModifier, isGenerator, RECEIVER } from "./syntax.js";

import type { BodyOptions, Captures, Variable } from "@suss/resolution/body";

const Kind = ts.SyntaxKind;

/**
 * A `var` belongs to the nearest `function` around it, which is also what
 * a file, a namespace and a `static { }` count as. Inside `with (row) { }`
 * any name can be a field of the `object`.
 */
type ScopeKind = "function" | "block" | "object";

export class Scope {
  /** What it declares itself, with `this` where a call gives it one. */
  readonly names = new Map<string, Variable>();
  /** Each `var` it has, under the first name that declares it. */
  readonly vars = new Map<Variable, ts.Identifier>();
  readonly read = new Set<string>();
  readonly written = new Set<string>();

  constructor(
    readonly kind: ScopeKind,
    readonly around: Scope | null,
    readonly body: MadeBody,
  ) {}
}

/** Reads the syntax of a function, a class or a file once somebody asks for its steps. */
export type ReadContents = (
  node: ts.Node,
  scope: Scope,
  file: FileScopes,
) => ReturnType<BodyOptions["contents"]>;

/** The scopes a class opens. */
export interface ClassScopes {
  /** For its static parts, where `this` is the class. */
  readonly ofClass: Scope;
  /** For the first values of its fields, which the constructor runs. */
  readonly ofFields: Scope;
  /** The constructor, which may be one that nobody wrote. */
  readonly ofConstructor: Scope;
}

const RUNS_AT_ONCE = {
  takesListApart: false,
  starts: "atTheCall",
  isAsync: false,
} as const;

export class FileScopes {
  readonly file: Scope;
  private readonly byNode = new Map<ts.Node, Scope>();
  private readonly classes = new Map<ts.Node, ClassScopes>();
  private readonly declared = new Map<ts.Node, Variable>();
  private readonly outside = new Map<string, Variable>();
  private readonly captures = new CapturesInFile();
  private readonly all: Scope[] = [];
  private readonly membersByBody = new Map<MadeBody, Map<string, Variable>>();
  private readonly readSomewhere = new Set<Variable>();

  constructor(
    path: string,
    readonly source: ts.SourceFile,
    private readonly read: ReadContents,
  ) {
    const body = new MadeBody({
      ...RUNS_AT_ONCE,
      kind: "file",
      startsAt: 0,
      around: path,
      contents: () => this.read(source, this.file, this),
    });
    this.file = this.scope("function", null, body);
    this.byNode.set(source, this.file);
  }

  // ---------------------------------------------------------------------------
  // What the steps ask
  // ---------------------------------------------------------------------------

  /** The scope that a function, a block, a loop or the file opens. */
  of(node: ts.Node): Scope {
    const scope = this.byNode.get(node);
    if (scope === undefined) {
      throw new Error(`The ${Kind[node.kind]} at ${node.pos} opens no scope`);
    }
    return scope;
  }

  ofClass(node: ts.ClassLikeDeclaration): ClassScopes {
    const scopes = this.classes.get(node);
    if (scopes === undefined) {
      throw new Error(`The class at ${node.pos} was never read`);
    }
    return scopes;
  }

  /** The variable that a name in a declaration, or a member of a class, declares. */
  declaredAt(name: ts.Node): Variable | null {
    return this.declared.get(name) ?? null;
  }

  /** Whether anything in the file reads the variable, as something in `function g() {}` may read `g`. */
  isRead(variable: Variable): boolean {
    return this.readSomewhere.has(variable);
  }

  /** Lets go of the steps of every body in the file. They're made again when somebody reads them. */
  dropSteps(): void {
    for (const { body } of this.all) {
      body.drop();
    }
  }

  /** The variables of the bodies around a body that it uses, or that something in it does. */
  capturesOf(body: MadeBody): Captures {
    return this.captures.of(body);
  }

  /** The variable a name read in `from` is. */
  variableOf(name: string, from: Scope): Variable {
    for (let at: Scope | null = from; at !== null; at = at.around) {
      const own = at.names.get(name);
      if (own !== undefined) {
        return own;
      }

      if (at.kind === "object" && name !== RECEIVER) {
        return { name, declaredBy: "unknown", nth: 0, isMember: false };
      }
    }
    return this.outsideVariable(name);
  }

  /** The same when a `with` around the name is taken for a block, as for a write that may go to the variable. */
  variableOutsideWith(name: string, from: Scope): Variable {
    let at: Scope | null = from;
    while (at !== null && !at.names.has(name)) {
      at = at.around;
    }
    return at?.names.get(name) ?? this.outsideVariable(name);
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
  // What the pass over the file adds
  // ---------------------------------------------------------------------------

  /** A scope in the body of the one around it, for a node that opens one. */
  open(node: ts.Node, kind: ScopeKind, around: Scope): Scope {
    const scope = this.scope(kind, around, around.body);
    this.byNode.set(node, scope);
    return scope;
  }

  /** The decorators of a parameter are part of its function's body, and their names are the ones around the function. */
  openForDecorators(
    parameter: ts.ParameterDeclaration,
    { body }: Scope,
    around: Scope,
  ): Scope {
    const scope = this.scope("block", around, body);
    this.byNode.set(parameter, scope);
    return scope;
  }

  /** The scope of a function, or of the constructor nobody wrote for a class. */
  openFunction(
    node: ts.FunctionLikeDeclaration | ts.ClassLikeDeclaration,
    around: Scope,
  ): Scope {
    const scope = this.ofNewBody(node, "function", around);
    if (!ts.isArrowFunction(node)) {
      scope.names.set(RECEIVER, scope.body.declare(RECEIVER));
    }

    if (!ts.isClassLike(node)) {
      this.byNode.set(node, scope);
    }
    return scope;
  }

  openClass(
    node: ts.ClassLikeDeclaration,
    written: ts.ConstructorDeclaration | undefined,
    around: Scope,
  ): ClassScopes {
    const ofClass = this.ofNewBody(node, "class", around);
    ofClass.names.set(RECEIVER, ofClass.body.declare(RECEIVER));
    const ofConstructor = this.openFunction(written ?? node, ofClass);
    const ofFields = this.scope("block", ofClass, ofConstructor.body);
    ofFields.names.set(RECEIVER, ofConstructor.names.get(RECEIVER) as Variable);
    const scopes = { ofClass, ofFields, ofConstructor };
    this.classes.set(node, scopes);
    return scopes;
  }

  /** `var url` a second time is the same variable, and so is a function with its name. */
  declare(name: ts.Identifier, scope: Scope): Variable {
    const variable =
      scope.names.get(name.text) ?? scope.body.declare(name.text);
    scope.names.set(name.text, variable);
    this.declared.set(name, variable);
    return variable;
  }

  declareVar(name: ts.Identifier, from: Scope): Variable {
    const scope = functionAround(from);
    const isNew = !scope.names.has(name.text);
    const variable = this.declare(name, scope);
    if (isNew) {
      scope.vars.set(variable, name);
    }
    return variable;
  }

  /** A member of a class, or what a file exports as `default`. A getter and a setter of one name are two values of one member. */
  declareMember(node: ts.Node, name: string, body: MadeBody): void {
    this.declared.set(node, this.memberOf(body, name));
  }

  memberOf(body: MadeBody, name: string): Variable {
    let members = this.membersByBody.get(body);
    if (members === undefined) {
      members = new Map();
      this.membersByBody.set(body, members);
    }
    const variable = members.get(name) ?? body.declare(name, true);
    members.set(name, variable);
    return variable;
  }

  /** `arguments` is a variable of the nearest function that isn't an arrow. */
  declareArguments(from: Scope): void {
    let at: Scope | null = from;
    while (at !== null && !at.names.has(RECEIVER)) {
      at = at.around;
    }
    if (at?.body.kind === "function" && !at.names.has(ARGUMENTS)) {
      at.names.set(ARGUMENTS, at.body.declare(ARGUMENTS));
    }
  }

  /** Works out what each body uses of the ones around it, once the pass is done. */
  findCaptures(): void {
    for (const scope of this.all) {
      for (const name of scope.read) {
        const variable = this.variableOutsideWith(name, scope);
        this.captures.readIn(scope.body, variable);
        this.readSomewhere.add(variable);
      }
      for (const name of scope.written) {
        this.captures.writtenIn(
          scope.body,
          this.variableOutsideWith(name, scope),
        );
      }
    }
  }

  private scope(kind: ScopeKind, around: Scope | null, body: MadeBody): Scope {
    const scope = new Scope(kind, around, body);
    this.all.push(scope);
    return scope;
  }

  private ofNewBody(
    node: ts.FunctionLikeDeclaration | ts.ClassLikeDeclaration,
    kind: "function" | "class",
    around: Scope,
  ): Scope {
    const body = new MadeBody({
      ...RUNS_AT_ONCE,
      kind,
      starts: isGenerator(node) ? "whenAskedForAValue" : "atTheCall",
      isAsync: hasModifier(node, Kind.AsyncKeyword),
      startsAt: node.getStart(this.source),
      around: around.body,
      contents: () => this.read(node, scope, this),
    });
    const scope = this.scope("function", around, body);
    return scope;
  }
}

function functionAround(scope: Scope): Scope {
  let at = scope;
  while (at.kind !== "function" && at.around !== null) {
    at = at.around;
  }
  return at;
}
