/**
 * statements.ts: a file as a list of statements, with the names each one
 * uses and the names it gives a value to.
 *
 * It reads the compiler's syntax tree and asks the type checker nothing,
 * since it runs over every file a run writes to the cache. A function's
 * body, a branch and a class member are statements of their own, so an
 * edit inside one leaves the text of the statement around it alone.
 */

import { ts } from "ts-morph";

import { OBJECT_ASSIGN, RECEIVER_WRITES } from "../facts/languageWords.js";
import { isAssignmentOperator } from "../walk/nameWrites.js";
import { peelCompilerValue } from "../walk/unwrap.js";

/** A name in the scope that declares it, or a member's name, which is one name in the whole file. */
export interface Name {
  readonly isMember: boolean;
  isParameter: boolean;
  /** For an imported name, the module and how the import is written, such as `find as load`. */
  imported: { readonly specifier: string; readonly written: string } | null;
  readonly declaredBy: Set<Statement>;
  /** The statements that assign it, or something inside it, after it is declared. */
  readonly writtenBy: Set<Statement>;
  readonly uses: Use[];
  /** The uses that are written in its type. */
  readonly typedBy: Use[];
  /** What its type is called, or else what the call that makes its value starts at: `express` for `express.Router()`. */
  readonly madeFrom: Name[];
  /** Other names for its value or for a part of it, such as `same` after `const same = options`. */
  readonly aliases: Name[];
  /** The functions and classes it is a name for. */
  readonly functions: WrittenFunction[];
  readonly classes: WrittenClass[];
  /** For a parameter, the function it belongs to. */
  parameterOf: WrittenFunction | null;
}

export interface Statement {
  /** Its place in the order the file is written in. */
  readonly at: number;
  readonly depth: number;
  readonly parent: Statement | null;
  readonly children: Statement[];
  /**
   * What it adds, compares or puts in a string. Each is a statement with
   * the same parent, since `"/orders/" + trim(id)` is a string whatever
   * `trim` gives back, and nothing can call anything through it.
   */
  readonly operands: Statement[];
  /** Which part of the parent it is in, such as an `else`. */
  readonly part: string;
  readonly uses: Use[];
  /** The names it gives a value to. */
  readonly sets: Set<Name>;
  readonly inlineFunctions: WrittenFunction[];
  /** The function this statement gives the result of, for a `return`. */
  resultOf: WrittenFunction | null;
  /** Whether all it does is export what is declared somewhere else. */
  readonly onlyExports: boolean;
  /** Whether another file can import what it declares, or what the statement around it does. */
  readonly isExported: boolean;
  /** Its text, without the statements inside it. */
  text(): string;
}

/** Where an expression is written. */
export interface Place {
  readonly statement: Statement;
  /** The calls around it in the statement, the innermost first. */
  readonly calls: CallAround | null;
  /** The parameters or the members whose type or default it is part of. */
  readonly gives: readonly Name[];
}

export interface Use extends Place {
  readonly name: Name;
  /** Whether it only says what type something has. */
  readonly isType: boolean;
  /** Whether it is what a call calls, or the last name in that. */
  readonly isCalled: boolean;
  readonly isDecorator: boolean;
  /** The class that extends it. */
  readonly extendedBy: WrittenClass | null;
}

export interface CallAround {
  readonly call: WrittenCall;
  readonly within: "callee" | "arguments";
  readonly outer: CallAround | null;
}

export interface WrittenCall {
  /** The function's own name, or the method's. */
  readonly called: Name[];
  /** The name at the start of the callee, such as `app` in `app.get("/")`. */
  readonly startsAt: Name[];
  /** Whether the callee starts at a name, which is a global one when `startsAt` is empty. */
  readonly startsAtName: boolean;
  /** The parameters of the functions written among its arguments. */
  readonly inlineParameters: Name[];
  /** The arguments that are a name and nothing else. */
  readonly passedNames: Name[];
  /** What `handlers.set("a", run)` or `list.push(run)` puts something into. */
  readonly writesInto: Name[];
  /** Whether nothing but a condition, or nothing at all, uses its result. */
  readonly mayNarrow: boolean;
}

export interface WrittenFunction {
  readonly names: readonly Name[];
  readonly parameters: readonly Name[];
  readonly place: Place;
  readonly body: Statement[];
}

export interface WrittenClass {
  readonly names: readonly Name[];
  readonly members: Statement[];
  /** Where its code says `this` or `super`. */
  readonly ownUses: Place[];
}

export interface FileStatements {
  readonly all: readonly Statement[];
  readonly names: readonly Name[];
  /** The names imported from a module, and a name for the module itself where the code loads it. */
  readonly byModule: ReadonlyMap<string, readonly Name[]>;
  /** The uses of a member whose name is computed, which can be any member. */
  readonly computedMembers: readonly Use[];
  /** Text that can change what any statement means, such as `declare global`. */
  readonly ambient: string;
}

interface Scope {
  readonly outer: Scope | null;
  readonly names: Map<string, Name>;
  /** Whether a `var` inside it belongs to it. */
  readonly holdsVars: boolean;
  /** Whether its names are members of something, as a namespace's are. */
  readonly isNamespace: boolean;
}

/** What the walk knows on the way down. */
interface Around extends Place {
  readonly scope: Scope;
  readonly isType: boolean;
  readonly isDecorator: boolean;
  readonly inTest: boolean;
  readonly function: WrittenFunction | null;
  readonly class: ClassAround | null;
}

interface ClassAround extends WrittenClass {
  readonly extended: ts.Expression[];
  readonly scope: Scope;
  readonly isDecorated: boolean;
}

/** A name found in the walk, looked up once every declaration is known. */
interface Mention {
  readonly text: string;
  readonly scope: Scope | null;
  found(name: Name): void;
}

/** Stands for a member whose name the code computes. */
const COMPUTED = "[computed]";

const { SyntaxKind } = ts;

export function statementsIn(file: ts.SourceFile): FileStatements {
  return new StatementReader(file).read();
}

class StatementReader {
  private readonly all: Statement[] = [];
  private readonly names: Name[] = [];
  private readonly members = new Map<string, Name>();
  private readonly byModule = new Map<string, Name[]>();
  private readonly loadedModules = new Map<string, Name>();
  private readonly mentions: Mention[] = [];
  private readonly ambient: string[] = [];
  private readonly cuts = new Map<Statement, [number, number][]>();
  private readonly isJavaScript: boolean;

  constructor(private readonly file: ts.SourceFile) {
    this.isJavaScript = (file.flags & ts.NodeFlags.JavaScriptFile) !== 0;
  }

  read(): FileStatements {
    const scope = scopeIn(null, { holdsVars: true });
    for (const statement of this.file.statements) {
      this.statement(statement, {
        parent: null,
        part: "",
        scope,
        function: null,
        class: null,
      });
    }
    for (const mention of this.mentions) {
      const name =
        mention.scope === null
          ? this.member(mention.text)
          : nameIn(mention.scope, mention.text);
      if (name !== undefined) {
        mention.found(name);
      }
    }
    return {
      all: this.all,
      names: this.names,
      byModule: this.byModule,
      computedMembers: this.members.get(COMPUTED)?.uses ?? [],
      ambient: this.ambient.join("\n"),
    };
  }

  // Statements

  private statement(
    node: ts.Node,
    at: {
      parent: Statement | null;
      part: string;
      scope: Scope;
      function: WrittenFunction | null;
      class: ClassAround | null;
    },
  ): void {
    if (ts.isBlock(node)) {
      this.statements(node.statements, { ...at, scope: scopeIn(at.scope) });
      return;
    }
    if (ts.isImportDeclaration(node)) {
      this.importDeclaration(node, at.scope);
      return;
    }

    const statement = this.addStatement(node, at.parent, at.part);
    const around: Around = {
      statement,
      calls: null,
      gives: [],
      scope: at.scope,
      isType: false,
      isDecorator: false,
      inTest: false,
      function: at.function,
      class: at.class,
    };
    this.visit(node, around);
  }

  private statements(
    nodes: readonly ts.Node[],
    at: Parameters<StatementReader["statement"]>[1],
  ): void {
    for (const node of nodes) {
      this.statement(node, at);
    }
  }

  private addStatement(
    node: ts.Node,
    parent: Statement | null,
    part: string,
  ): Statement {
    let text: string | null = null;
    const cuts: [number, number][] = [];
    const statement: Statement = {
      at: this.all.length,
      depth: parent === null ? 0 : parent.depth + 1,
      parent,
      children: [],
      operands: [],
      part,
      uses: [],
      sets: new Set(),
      inlineFunctions: [],
      resultOf: null,
      onlyExports:
        ts.isExportDeclaration(node) ||
        (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)),
      isExported: parent?.isExported === true || exportsSomething(node),
      text: () => {
        text ??= this.textOf(node, cuts);
        return text;
      },
    };
    this.cuts.set(statement, cuts);
    this.all.push(statement);
    parent?.children.push(statement);
    return statement;
  }

  /** In JavaScript a comment above a statement can say what type it has. */
  private textOf(node: ts.Node, cuts: readonly [number, number][]): string {
    const { text } = this.file;
    let from = node.getStart(this.file, this.isJavaScript);
    let written = "";
    for (const [start, end] of cuts) {
      if (start >= from) {
        written += `${text.slice(from, start)}{}`;
        from = end;
      }
    }
    return `${written}${text.slice(from, node.end)}${exitsOf(node)}`;
  }

  /** Reads what is inside a statement as statements of their own. */
  private inside(
    nodes: ts.Node | readonly ts.Node[],
    around: Around,
    part: string,
    changes: Partial<Pick<Around, "scope" | "function" | "class">> = {},
  ): void {
    const list = "kind" in nodes ? [nodes] : nodes;
    const [first] = list;
    const last = list.at(-1);
    if (first === undefined || last === undefined) {
      return;
    }
    this.cuts
      .get(around.statement)
      ?.push([first.getStart(this.file, this.isJavaScript), last.end]);
    this.statements(list, {
      parent: around.statement,
      part,
      scope: around.scope,
      function: around.function,
      class: around.class,
      ...changes,
    });
  }

  // Names

  private newName(isMember = false): Name {
    const name: Name = {
      isMember,
      isParameter: false,
      imported: null,
      declaredBy: new Set(),
      writtenBy: new Set(),
      uses: [],
      typedBy: [],
      functions: [],
      classes: [],
      madeFrom: [],
      aliases: [],
      parameterOf: null,
    };
    this.names.push(name);
    return name;
  }

  private member(text: string): Name {
    const known = this.members.get(text) ?? this.newName(true);
    this.members.set(text, known);
    return known;
  }

  private declare(text: string, scope: Scope, by: Statement | null): Name {
    const name =
      scope.names.get(text) ??
      (scope.isNamespace ? this.member(text) : this.newName());
    scope.names.set(text, name);
    if (by !== null) {
      name.declaredBy.add(by);
    }
    return name;
  }

  /** Declares every name in a pattern, and reads the members it takes. */
  private declarePattern(
    pattern: ts.BindingName,
    scope: Scope,
    around: Around,
  ): Name[] {
    if (ts.isIdentifier(pattern)) {
      return [this.declare(pattern.text, scope, around.statement)];
    }
    return pattern.elements.flatMap((element) => {
      if (ts.isOmittedExpression(element)) {
        return [];
      }
      const names = this.declarePattern(element.name, scope, around);
      const taken = element.propertyName ?? element.name;
      if (ts.isObjectBindingPattern(pattern) && !element.dotDotDotToken) {
        this.memberNamed(taken, around);
      }
      if (element.initializer !== undefined) {
        this.visit(element.initializer, { ...around, gives: names });
      }
      return names;
    });
  }

  private importDeclaration(node: ts.ImportDeclaration, scope: Scope): void {
    if (!ts.isStringLiteral(node.moduleSpecifier)) {
      return;
    }
    const specifier = node.moduleSpecifier.text;
    this.byModule.set(specifier, this.byModule.get(specifier) ?? []);
    const clause = node.importClause;
    const add = (local: ts.Identifier, exported: string): void =>
      this.imports(
        this.declare(local.text, scope, null),
        specifier,
        `${exported} as ${local.text}`,
      );
    if (clause?.name !== undefined) {
      add(clause.name, "default");
    }
    const bindings = clause?.namedBindings;
    if (bindings === undefined) {
      return;
    }
    if (ts.isNamespaceImport(bindings)) {
      add(bindings.name, "*");
      return;
    }
    for (const { name, propertyName } of bindings.elements) {
      add(name, (propertyName ?? name).text);
    }
  }

  private imports(name: Name, specifier: string, written: string): void {
    name.imported = { specifier, written };
    this.byModule.set(specifier, [
      ...(this.byModule.get(specifier) ?? []),
      name,
    ]);
  }

  /** The module a `require("./a")`, an `import("./a")` or an `export ... from "./a"` loads, as a name for all of it. */
  private useModule(specifier: string, around: Around): void {
    let name = this.loadedModules.get(specifier);
    if (name === undefined) {
      name = this.newName();
      this.loadedModules.set(specifier, name);
      this.imports(name, specifier, "*");
    }
    this.addUse(name, around);
  }

  private use(
    text: string,
    around: Around,
    more: { isCalled?: boolean; extendedBy?: WrittenClass } = {},
  ): void {
    this.mentions.push({
      text,
      scope: around.scope,
      found: (name) => this.addUse(name, around, more),
    });
  }

  private useMember(text: string, around: Around, isCalled = false): void {
    this.addUse(this.member(text), around, { isCalled });
  }

  private addUse(
    name: Name,
    { statement, calls, gives, isType, isDecorator }: Around,
    {
      isCalled = false,
      extendedBy = null,
    }: { isCalled?: boolean; extendedBy?: WrittenClass | null } = {},
  ): void {
    const use: Use = {
      name,
      statement,
      calls,
      gives,
      isType,
      isDecorator,
      isCalled,
      extendedBy,
    };
    name.uses.push(use);
    statement.uses.push(use);
    if (isType) {
      for (const typed of gives) {
        typed.typedBy.push(use);
      }
    }
  }

  /** The member a property name takes or declares, when the source spells it out. */
  private memberNamed(node: ts.Node, around: Around, isCalled = false): void {
    const text = spelledName(node);
    if (text !== null) {
      this.useMember(text, around, isCalled);
      return;
    }
    if (ts.isComputedPropertyName(node)) {
      this.useMember(COMPUTED, around, isCalled);
      this.visit(node.expression, around);
    }
  }

  private declareMember(node: ts.Node, around: Around): Name[] {
    const text = spelledName(node);
    if (text === null) {
      if (ts.isComputedPropertyName(node)) {
        this.visit(node.expression, around);
      }
      return [];
    }
    const name = this.member(text);
    name.declaredBy.add(around.statement);
    return [name];
  }

  /** Every name an assignment's left side writes, with what it is inside of and the member it writes. */
  private write(target: ts.Expression, around: Around): void {
    const { statement } = around;
    const written = (name: Name): void => {
      name.writtenBy.add(statement);
      statement.sets.add(name);
    };
    const peeled = peelCompilerValue(target);
    if (ts.isIdentifier(peeled)) {
      this.mentions.push({
        text: peeled.text,
        scope: around.scope,
        found: written,
      });
      return;
    }
    if (
      ts.isPropertyAccessExpression(peeled) ||
      ts.isElementAccessExpression(peeled)
    ) {
      this.everyNameIn(peeled, around.scope, written);
      return;
    }
    // `[a, b.c] = both`, `({ a } = one)`
    ts.forEachChild(peeled, (child) => {
      if (ts.isShorthandPropertyAssignment(child)) {
        this.write(child.name, around);
        return;
      }
      if (ts.isPropertyAssignment(child)) {
        this.write(child.initializer, around);
        return;
      }
      if (ts.isSpreadElement(child) || ts.isSpreadAssignment(child)) {
        this.write(child.expression, around);
        return;
      }
      if (ts.isExpression(child)) {
        this.write(child, around);
      }
    });
  }

  /** The name a chain such as `shop.orders.table[id]` starts at, and each member it goes through. */
  private everyNameIn(
    chain: ts.Node,
    scope: Scope,
    found: (name: Name) => void,
  ): void {
    let at = peelCompilerValue(chain);
    while (
      ts.isPropertyAccessExpression(at) ||
      ts.isElementAccessExpression(at) ||
      ts.isCallExpression(at)
    ) {
      const member = memberTakenBy(at);
      if (member !== null) {
        found(this.member(member));
      }
      at = peelCompilerValue(at.expression);
    }
    if (ts.isIdentifier(at)) {
      this.mentions.push({ text: at.text, scope, found });
    }
  }

  // Expressions

  private visit(node: ts.Node, around: Around): void {
    const read = READERS.get(node.kind);
    if (read !== undefined) {
      read.call(this, node as never, around);
      return;
    }
    this.children(node, around);
  }

  private children(node: ts.Node, around: Around): void {
    ts.forEachChild(node, (child) => this.visit(child, around));
  }

  /** What a declaration says the type of some names is, or what a type is made of. */
  private annotation(
    node: ts.Node | undefined,
    around: Around,
    gives: readonly Name[],
  ): void {
    if (node === undefined) {
      return;
    }
    if (ts.isTypeReferenceNode(node)) {
      this.madeFrom(node.typeName, gives, around.scope);
    }
    this.visit(node, { ...around, gives, isType: gives.length > 0 });
  }

  private madeFrom(node: ts.Node, names: readonly Name[], scope: Scope): void {
    const start = startOf(node);
    if (start !== null) {
      this.mentions.push({
        text: start.text,
        scope,
        found: (from) => {
          for (const name of names) {
            name.madeFrom.push(from);
          }
        },
      });
    }
  }

  readIdentifier(node: ts.Identifier, around: Around): void {
    this.use(node.text, around);
  }

  readPropertyAccess(
    node: ts.PropertyAccessExpression,
    around: Around,
    isCalled = false,
  ): void {
    this.visit(node.expression, around);
    this.useMember(node.name.text, around, isCalled);
  }

  readElementAccess(
    node: ts.ElementAccessExpression,
    around: Around,
    isCalled = false,
  ): void {
    this.visit(node.expression, around);
    this.visit(node.argumentExpression, around);
    if (!ts.isNumericLiteral(node.argumentExpression)) {
      this.useMember(memberTakenBy(node) ?? COMPUTED, around, isCalled);
    }
  }

  readQualifiedName(node: ts.QualifiedName, around: Around): void {
    this.visit(node.left, around);
  }

  readPropertyAssignment(node: ts.PropertyAssignment, around: Around): void {
    const names = this.declareMember(node.name, around);
    this.valueNamed(node.initializer, names, around);
  }

  readShorthandProperty(
    node: ts.ShorthandPropertyAssignment,
    around: Around,
  ): void {
    this.declareMember(node.name, around);
    this.use(node.name.text, around);
    if (node.objectAssignmentInitializer !== undefined) {
      this.visit(node.objectAssignmentInitializer, around);
    }
  }

  /** A value that a name is given, which names the function or the class when it is one. */
  private valueNamed(
    value: ts.Expression,
    names: readonly Name[],
    around: Around,
  ): void {
    const peeled = peelCompilerValue(value);
    if (ts.isArrowFunction(peeled) || ts.isFunctionExpression(peeled)) {
      this.functionWritten(peeled, names, around);
      return;
    }
    if (ts.isClassExpression(peeled)) {
      this.classWritten(peeled, names, around);
      return;
    }
    if (ts.isCallExpression(peeled) || ts.isNewExpression(peeled)) {
      this.madeFrom(peeled.expression, names, around.scope);
    }
    const start = startOf(peeled);
    if (start !== null) {
      this.mentions.push({
        text: start.text,
        scope: around.scope,
        found: (name) => {
          name.aliases.push(...names.filter((one) => !one.isMember));
        },
      });
    }
    this.visit(value, around);
  }

  readVariableDeclaration(node: ts.VariableDeclaration, around: Around): void {
    const isVar =
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.BlockScoped) === 0;
    const scope = isVar ? scopeForVars(around.scope) : around.scope;
    const names = this.declarePattern(node.name, scope, around);
    for (const name of names) {
      around.statement.sets.add(name);
      if (isVar && name.declaredBy.size > 1) {
        name.writtenBy.add(around.statement);
      }
    }
    this.annotation(node.type, around, names);
    if (node.initializer !== undefined) {
      this.valueNamed(node.initializer, names, around);
    }
  }

  readBinary(node: ts.BinaryExpression, around: Around): void {
    const operator = node.operatorToken.kind;
    if (operator === SyntaxKind.InstanceOfKeyword) {
      this.instanceOf(node, around);
      return;
    }
    if (makesPlainValue(node)) {
      this.operand(node.left, around);
      this.operand(node.right, around);
      return;
    }
    if (!isAssignmentOperator(operator)) {
      this.visit(node.left, {
        ...around,
        inTest: around.inTest || SHORT_CIRCUITS.has(operator),
      });
      this.visit(node.right, around);
      return;
    }
    this.write(node.left, around);
    this.visit(node.left, around);
    const left = peelCompilerValue(node.left);
    const names = ts.isPropertyAccessExpression(left)
      ? [this.member(left.name.text)]
      : [];
    this.valueNamed(node.right, names, around);
  }

  /** Says what the left side is, as a call to a type guard does. */
  private instanceOf(node: ts.BinaryExpression, around: Around): void {
    const call = this.newCall(node.right, [node.left], around, {
      mayNarrow: true,
    });
    this.visit(node.right, {
      ...around,
      calls: aroundCall(call, "callee", around),
    });
    this.visit(node.left, around);
  }

  /** Reads what goes into a string, a number or a boolean. See `Statement.operands`. */
  private operand(node: ts.Expression, around: Around): void {
    if (ts.isLiteralExpression(node)) {
      return;
    }
    const peeled = peelCompilerValue(node);
    if (makesPlainValue(peeled)) {
      this.visit(peeled, around);
      return;
    }
    const { statement } = around;
    this.cuts
      .get(statement)
      ?.push([node.getStart(this.file, this.isJavaScript), node.end]);
    const own = this.addStatement(node, statement.parent, statement.part);
    statement.operands.push(own);
    this.visit(node, { ...around, statement: own, calls: null, gives: [] });
  }

  readTemplate(node: ts.TemplateExpression, around: Around): void {
    for (const { expression } of node.templateSpans) {
      this.operand(expression, around);
    }
  }

  readTypeOf(node: ts.TypeOfExpression, around: Around): void {
    this.operand(node.expression, around);
  }

  readPrefix(node: ts.PrefixUnaryExpression, around: Around): void {
    if (makesPlainValue(node)) {
      this.operand(node.operand, around);
      return;
    }
    this.readIncrement(node, around);
  }

  readIncrement(
    node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
    around: Around,
  ): void {
    if (
      node.operator === SyntaxKind.PlusPlusToken ||
      node.operator === SyntaxKind.MinusMinusToken
    ) {
      this.write(node.operand, around);
    }
    this.visit(node.operand, around);
  }

  readDelete(node: ts.DeleteExpression, around: Around): void {
    this.write(node.expression, around);
    this.visit(node.expression, around);
  }

  readConditional(node: ts.ConditionalExpression, around: Around): void {
    this.visit(node.condition, { ...around, inTest: true });
    this.visit(node.whenTrue, around);
    this.visit(node.whenFalse, around);
  }

  readThis(_node: ts.Node, around: Around): void {
    around.class?.ownUses.push(around);
  }

  readSuper(_node: ts.Node, around: Around): void {
    around.class?.ownUses.push(around);
    for (const extended of around.class?.extended ?? []) {
      const start = startOf(extended);
      if (start !== null) {
        this.use(start.text, {
          ...around,
          scope: around.class?.scope ?? around.scope,
        });
      }
    }
  }

  readYield(node: ts.YieldExpression, around: Around): void {
    around.statement.resultOf = around.function;
    this.children(node, around);
  }

  // Calls

  readCall(
    node: ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression,
    around: Around,
  ): void {
    if (ts.isCallExpression(node)) {
      const loaded = moduleLoadedBy(node);
      if (loaded !== null) {
        this.useModule(loaded, around);
        return;
      }
    }
    const callee = ts.isTaggedTemplateExpression(node)
      ? node.tag
      : node.expression;
    const given = ts.isTaggedTemplateExpression(node)
      ? valuesIn(node.template)
      : (node.arguments ?? []);
    const call = this.newCall(callee, given, around, {
      mayNarrow: around.inTest || isWholeStatement(node),
    });
    this.callee(callee, {
      ...around,
      calls: aroundCall(call, "callee", around),
    });
    const inside: Around = {
      ...around,
      inTest: false,
      calls: aroundCall(call, "arguments", around),
    };
    for (const typeArgument of node.typeArguments ?? []) {
      this.visit(typeArgument, {
        ...around,
        calls: aroundCall(call, "callee", around),
      });
    }
    for (const argument of given) {
      this.visit(argument, inside);
    }
  }

  private newCall(
    callee: ts.Node,
    given: readonly ts.Node[],
    { scope, statement }: Around,
    { mayNarrow }: { mayNarrow: boolean },
  ): WrittenCall {
    const call: WrittenCall = {
      called: [],
      startsAt: [],
      startsAtName: startOf(callee) !== null,
      inlineParameters: [],
      passedNames: [],
      writesInto: [],
      mayNarrow,
    };
    const lookUp = (node: ts.Identifier, found: (name: Name) => void): void => {
      this.mentions.push({ text: node.text, scope, found });
    };
    const peeled = peelCompilerValue(callee);
    if (ts.isPropertyAccessExpression(peeled)) {
      call.called.push(this.member(peeled.name.text));
    }
    if (ts.isIdentifier(peeled)) {
      lookUp(peeled, (name) => call.called.push(name));
    }
    const start = startOf(peeled);
    if (start !== null) {
      lookUp(start, (name) => call.startsAt.push(name));
    }
    const target = writtenInto(peeled, given);
    if (target !== undefined) {
      this.everyNameIn(target, scope, (name) => {
        name.writtenBy.add(statement);
        call.writesInto.push(name);
      });
    }
    for (const argument of given) {
      const passed = peelCompilerValue(argument);
      if (ts.isIdentifier(passed)) {
        lookUp(passed, (name) => call.passedNames.push(name));
      }
    }
    return call;
  }

  /** Reads what a call calls, and marks the name or the method that runs. */
  private callee(node: ts.Node, around: Around): void {
    const peeled = peelCompilerValue(node);
    if (ts.isIdentifier(peeled)) {
      this.use(peeled.text, around, { isCalled: true });
      return;
    }
    if (ts.isPropertyAccessExpression(peeled)) {
      this.readPropertyAccess(peeled, around, true);
      return;
    }
    if (ts.isElementAccessExpression(peeled)) {
      this.readElementAccess(peeled, around, true);
      return;
    }
    this.visit(node, around);
  }

  readElement(
    node: ts.JsxElement | ts.JsxSelfClosingElement,
    around: Around,
  ): void {
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    const { tagName } = opening;
    const call = this.newCall(tagName, [], around, { mayNarrow: false });
    if (!ts.isIdentifier(tagName) || !/^[a-z]/.test(tagName.text)) {
      this.visit(tagName, {
        ...around,
        calls: aroundCall(call, "callee", around),
      });
    }
    const inside: Around = {
      ...around,
      calls: aroundCall(call, "arguments", around),
    };
    for (const typeArgument of opening.typeArguments ?? []) {
      this.visit(typeArgument, inside);
    }
    this.children(opening.attributes, inside);
    for (const child of ts.isJsxElement(node) ? node.children : []) {
      this.visit(child, inside);
    }
  }

  readJsxAttribute(node: ts.JsxAttribute, around: Around): void {
    if (node.initializer !== undefined) {
      this.visit(node.initializer, around);
    }
  }

  // Functions and classes

  /** A function's parameters and body. The statement it is in, or its own, has the text of everything before the body. */
  private functionWritten(
    node: ts.SignatureDeclaration & { readonly body?: ts.Node | undefined },
    names: readonly Name[],
    around: Around,
  ): void {
    const scope = scopeIn(around.scope, { holdsVars: true });
    const parameters: Name[] = [];
    const written: WrittenFunction = {
      names,
      parameters,
      place: around,
      body: [],
    };
    if (names.length === 0 || !isDeclaredFunction(node)) {
      around.statement.inlineFunctions.push(written);
    }
    for (const name of names) {
      name.functions.push(written);
    }
    if (ts.isFunctionExpression(node) && node.name !== undefined) {
      this.declare(node.name.text, scope, around.statement).functions.push(
        written,
      );
    }
    const signature: Around = { ...around, scope };
    this.modifiers(node, signature);
    this.typeParameters(node, signature);
    for (const parameter of node.parameters) {
      this.modifiers(parameter, signature);
      const own = this.declarePattern(parameter.name, scope, signature);
      for (const name of own) {
        name.isParameter = true;
        name.parameterOf = written;
      }
      const all = ts.isParameterPropertyDeclaration(parameter, node)
        ? [...own, ...this.declareMember(parameter.name, signature)]
        : own;
      parameters.push(...all);
      // A framework that builds a decorated class reads these types to
      // decide what to pass in.
      const readsTypes =
        ts.isConstructorDeclaration(node) && around.class?.isDecorated === true;
      if (parameter.type !== undefined) {
        this.annotation(parameter.type, signature, all);
        if (readsTypes) {
          this.visit(parameter.type, signature);
        }
      }
      if (parameter.initializer !== undefined) {
        this.visit(parameter.initializer, { ...signature, gives: all });
      }
    }
    for (let at = around.calls; at !== null; at = at.outer) {
      at.call.inlineParameters.push(...parameters);
    }
    this.annotation(node.type, signature, names);
    this.functionBody(node.body, written, signature);
  }

  private functionBody(
    body: ts.Node | undefined,
    written: WrittenFunction,
    around: Around,
  ): void {
    if (body === undefined) {
      return;
    }
    const { statement } = around;
    const before = statement.children.length;
    if (ts.isBlock(body)) {
      this.inside(body, around, "body", { function: written });
    } else {
      this.cuts
        .get(statement)
        ?.push([body.getStart(this.file, this.isJavaScript), body.end]);
      const result = this.addStatement(body, statement, "result");
      result.resultOf = written;
      this.visit(body, {
        ...around,
        statement: result,
        calls: null,
        gives: [],
        inTest: false,
        function: written,
      });
    }
    written.body.push(...statement.children.slice(before));
  }

  private modifiers(node: ts.Node, around: Around): void {
    for (const decorator of ts.canHaveDecorators(node)
      ? (ts.getDecorators(node) ?? [])
      : []) {
      this.visit(decorator.expression, { ...around, isDecorator: true });
    }
  }

  private typeParameters(
    node: {
      typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> | undefined;
    },
    around: Around,
  ): void {
    for (const { name, constraint, default: usual } of node.typeParameters ??
      []) {
      const own = [this.declare(name.text, around.scope, around.statement)];
      this.annotation(constraint, around, own);
      this.annotation(usual, around, own);
    }
  }

  readFunctionDeclaration(node: ts.FunctionDeclaration, around: Around): void {
    const names =
      node.name === undefined
        ? []
        : [this.declare(node.name.text, around.scope, around.statement)];
    this.functionWritten(node, names, around);
  }

  readInlineFunction(
    node: ts.ArrowFunction | ts.FunctionExpression,
    around: Around,
  ): void {
    this.functionWritten(node, [], around);
  }

  /** A method, an accessor or a constructor, on a class or in an object. */
  readMethod(
    node: ts.MethodDeclaration | ts.AccessorDeclaration,
    around: Around,
  ): void {
    this.functionWritten(node, this.declareMember(node.name, around), around);
  }

  readConstructor(node: ts.ConstructorDeclaration, around: Around): void {
    this.functionWritten(node, around.class?.names ?? [], around);
  }

  readProperty(node: ts.PropertyDeclaration, around: Around): void {
    this.modifiers(node, around);
    const names = this.declareMember(node.name, around);
    for (const name of names) {
      around.statement.sets.add(name);
    }
    this.annotation(node.type, around, names);
    if (node.initializer !== undefined) {
      this.valueNamed(node.initializer, names, around);
    }
  }

  readStaticBlock(node: ts.ClassStaticBlockDeclaration, around: Around): void {
    this.inside(node.body, around, "static", { function: null });
  }

  readClassDeclaration(node: ts.ClassDeclaration, around: Around): void {
    const names =
      node.name === undefined
        ? []
        : [this.declare(node.name.text, around.scope, around.statement)];
    this.classWritten(node, names, around);
  }

  readClassExpression(node: ts.ClassExpression, around: Around): void {
    this.classWritten(node, [], around);
  }

  private classWritten(
    node: ts.ClassLikeDeclaration,
    names: readonly Name[],
    around: Around,
  ): void {
    const scope = scopeIn(around.scope);
    const extended = (node.heritageClauses ?? [])
      .filter(({ token }) => token === SyntaxKind.ExtendsKeyword)
      .flatMap(({ types }) => types.map(({ expression }) => expression));
    const written: ClassAround = {
      names:
        node.name === undefined || names.length > 0
          ? names
          : [this.declare(node.name.text, scope, around.statement)],
      members: [],
      ownUses: [],
      extended,
      scope,
      isDecorated: ts.canHaveDecorators(node)
        ? ts.getDecorators(node) !== undefined
        : false,
    };
    for (const name of written.names) {
      name.classes.push(written);
    }
    const inside: Around = { ...around, scope, class: written };
    this.modifiers(node, around);
    this.typeParameters(node, inside);
    for (const clause of node.heritageClauses ?? []) {
      for (const { expression, typeArguments } of clause.types) {
        const start = startOf(expression);
        if (start !== null) {
          this.use(start.text, inside, { extendedBy: written });
        }
        if (start !== peelCompilerValue(expression)) {
          this.visit(expression, inside);
        }
        for (const typeArgument of typeArguments ?? []) {
          this.annotation(typeArgument, inside, written.names);
        }
      }
    }
    const before = around.statement.children.length;
    this.inside(node.members, inside, "member");
    written.members.push(...around.statement.children.slice(before));
  }

  // Types

  readTypeDeclaration(
    node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
    around: Around,
  ): void {
    const name = this.declare(node.name.text, around.scope, around.statement);
    const inside: Around = { ...around, scope: scopeIn(around.scope) };
    this.typeParameters(node, inside);
    ts.forEachChild(node, (child) => {
      if (child !== node.name && !ts.isTypeParameterDeclaration(child)) {
        this.annotation(child, inside, [name]);
      }
    });
  }

  /** A type's own parameter and member names say nothing about the names in scope. */
  readSignature(node: ts.Node, around: Around): void {
    ts.forEachChild(node, (child) => {
      if (!ts.isPropertyName(child)) {
        this.visit(child, around);
      }
    });
  }

  readTypeOnlyParameter(
    node: ts.ParameterDeclaration | ts.TypeParameterDeclaration,
    around: Around,
  ): void {
    ts.forEachChild(node, (child) => {
      if (child !== node.name) {
        this.visit(child, around);
      }
    });
  }

  readImportType(node: ts.ImportTypeNode, around: Around): void {
    if (
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      this.useModule(node.argument.literal.text, around);
    }
    for (const typeArgument of node.typeArguments ?? []) {
      this.visit(typeArgument, around);
    }
  }

  // Modules

  readExport(node: ts.ExportDeclaration, around: Around): void {
    if (
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      this.useModule(node.moduleSpecifier.text, around);
      return;
    }
    if (
      node.exportClause !== undefined &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const { name, propertyName } of node.exportClause.elements) {
        this.use((propertyName ?? name).text, around);
      }
    }
  }

  readImportEquals(node: ts.ImportEqualsDeclaration, around: Around): void {
    const name = this.declare(node.name.text, around.scope, around.statement);
    around.statement.sets.add(name);
    const from = node.moduleReference;
    if (
      ts.isExternalModuleReference(from) &&
      ts.isStringLiteral(from.expression)
    ) {
      this.useModule(from.expression.text, around);
      return;
    }
    this.visit(from, around);
  }

  readEnum(node: ts.EnumDeclaration, around: Around): void {
    around.statement.sets.add(
      this.declare(node.name.text, around.scope, around.statement),
    );
    for (const { name, initializer } of node.members) {
      this.declareMember(name, around);
      if (initializer !== undefined) {
        this.visit(initializer, around);
      }
    }
  }

  readNamespace(node: ts.ModuleDeclaration, around: Around): void {
    if (
      !ts.isIdentifier(node.name) ||
      (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0
    ) {
      this.ambient.push(node.getText(this.file));
      return;
    }
    const name = this.declare(node.name.text, around.scope, around.statement);
    around.statement.sets.add(name);
    if (node.body !== undefined && ts.isModuleBlock(node.body)) {
      const from = around.statement.children.length;
      this.inside(node.body.statements, around, "namespace", {
        scope: scopeIn(around.scope, { holdsVars: true, isNamespace: true }),
      });
      name.classes.push({
        names: [name],
        members: around.statement.children.slice(from),
        ownUses: [],
      });
      return;
    }
    if (node.body !== undefined) {
      this.children(node.body, around);
    }
  }

  // Statements that have others inside

  readExpressionStatement(node: ts.ExpressionStatement, around: Around): void {
    if (
      around.statement.parent === null &&
      ts.isStringLiteral(node.expression)
    ) {
      this.ambient.push(node.getText(this.file));
    }
    this.visit(node.expression, around);
  }

  readReturn(node: ts.ReturnStatement, around: Around): void {
    around.statement.resultOf = around.function;
    this.children(node, around);
  }

  readIf(node: ts.IfStatement, around: Around): void {
    this.visit(node.expression, { ...around, inTest: true });
    this.inside(node.thenStatement, around, "then");
    if (node.elseStatement !== undefined) {
      this.inside(node.elseStatement, around, "else");
    }
  }

  readLoop(node: ts.IterationStatement, around: Around): void {
    const inside: Around = { ...around, scope: scopeIn(around.scope) };
    ts.forEachChild(node, (child) => {
      if (child !== node.statement) {
        this.visit(child, { ...inside, inTest: true });
      }
    });
    if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const { initializer } = node;
      if (!ts.isVariableDeclarationList(initializer)) {
        this.write(initializer, inside);
      }
    }
    this.inside(node.statement, inside, "each");
  }

  readSwitch(node: ts.SwitchStatement, around: Around): void {
    this.visit(node.expression, { ...around, inTest: true });
    const inside: Around = { ...around, scope: scopeIn(around.scope) };
    node.caseBlock.clauses.forEach((clause, i) => {
      if (ts.isCaseClause(clause)) {
        this.visit(clause.expression, { ...inside, inTest: true });
      }
      this.inside(clause.statements, inside, `case ${i}`);
    });
  }

  readTry(node: ts.TryStatement, around: Around): void {
    this.inside(node.tryBlock, around, "try");
    if (node.catchClause !== undefined) {
      const { variableDeclaration, block } = node.catchClause;
      const scope = scopeIn(around.scope);
      if (variableDeclaration !== undefined) {
        this.declarePattern(variableDeclaration.name, scope, around);
      }
      this.inside(block, { ...around, scope }, "catch");
    }
    if (node.finallyBlock !== undefined) {
      this.inside(node.finallyBlock, around, "finally");
    }
  }

  readLabeled(node: ts.LabeledStatement, around: Around): void {
    this.inside(node.statement, around, "labelled");
  }

  readNothing(): void {}
}

type Reader = (this: StatementReader, node: never, around: Around) => void;

const reader = StatementReader.prototype;

/** How each kind of node is read. Any other kind is read through its children. */
const READERS: ReadonlyMap<ts.SyntaxKind, Reader> = new Map<
  ts.SyntaxKind,
  Reader
>([
  [SyntaxKind.Identifier, reader.readIdentifier],
  [SyntaxKind.PropertyAccessExpression, reader.readPropertyAccess],
  [SyntaxKind.ElementAccessExpression, reader.readElementAccess],
  [SyntaxKind.QualifiedName, reader.readQualifiedName],
  [SyntaxKind.PropertyAssignment, reader.readPropertyAssignment],
  [SyntaxKind.ShorthandPropertyAssignment, reader.readShorthandProperty],
  [SyntaxKind.VariableDeclaration, reader.readVariableDeclaration],
  [SyntaxKind.BinaryExpression, reader.readBinary],
  [SyntaxKind.TemplateExpression, reader.readTemplate],
  [SyntaxKind.TypeOfExpression, reader.readTypeOf],
  [SyntaxKind.PrefixUnaryExpression, reader.readPrefix],
  [SyntaxKind.PostfixUnaryExpression, reader.readIncrement],
  [SyntaxKind.DeleteExpression, reader.readDelete],
  [SyntaxKind.ConditionalExpression, reader.readConditional],
  [SyntaxKind.ThisKeyword, reader.readThis],
  [SyntaxKind.SuperKeyword, reader.readSuper],
  [SyntaxKind.YieldExpression, reader.readYield],
  [SyntaxKind.CallExpression, reader.readCall],
  [SyntaxKind.NewExpression, reader.readCall],
  [SyntaxKind.TaggedTemplateExpression, reader.readCall],
  [SyntaxKind.JsxElement, reader.readElement],
  [SyntaxKind.JsxSelfClosingElement, reader.readElement],
  [SyntaxKind.JsxAttribute, reader.readJsxAttribute],
  [SyntaxKind.FunctionDeclaration, reader.readFunctionDeclaration],
  [SyntaxKind.ArrowFunction, reader.readInlineFunction],
  [SyntaxKind.FunctionExpression, reader.readInlineFunction],
  [SyntaxKind.MethodDeclaration, reader.readMethod],
  [SyntaxKind.GetAccessor, reader.readMethod],
  [SyntaxKind.SetAccessor, reader.readMethod],
  [SyntaxKind.Constructor, reader.readConstructor],
  [SyntaxKind.PropertyDeclaration, reader.readProperty],
  [SyntaxKind.ClassStaticBlockDeclaration, reader.readStaticBlock],
  [SyntaxKind.ClassDeclaration, reader.readClassDeclaration],
  [SyntaxKind.ClassExpression, reader.readClassExpression],
  [SyntaxKind.InterfaceDeclaration, reader.readTypeDeclaration],
  [SyntaxKind.TypeAliasDeclaration, reader.readTypeDeclaration],
  [SyntaxKind.PropertySignature, reader.readSignature],
  [SyntaxKind.MethodSignature, reader.readSignature],
  [SyntaxKind.NamedTupleMember, reader.readSignature],
  [SyntaxKind.Parameter, reader.readTypeOnlyParameter],
  [SyntaxKind.TypeParameter, reader.readTypeOnlyParameter],
  [SyntaxKind.ImportType, reader.readImportType],
  [SyntaxKind.ExportDeclaration, reader.readExport],
  [SyntaxKind.ImportEqualsDeclaration, reader.readImportEquals],
  [SyntaxKind.EnumDeclaration, reader.readEnum],
  [SyntaxKind.ModuleDeclaration, reader.readNamespace],
  [SyntaxKind.ExpressionStatement, reader.readExpressionStatement],
  [SyntaxKind.ReturnStatement, reader.readReturn],
  [SyntaxKind.IfStatement, reader.readIf],
  [SyntaxKind.ForStatement, reader.readLoop],
  [SyntaxKind.ForOfStatement, reader.readLoop],
  [SyntaxKind.ForInStatement, reader.readLoop],
  [SyntaxKind.WhileStatement, reader.readLoop],
  [SyntaxKind.DoStatement, reader.readLoop],
  [SyntaxKind.SwitchStatement, reader.readSwitch],
  [SyntaxKind.TryStatement, reader.readTry],
  [SyntaxKind.LabeledStatement, reader.readLabeled],
  [SyntaxKind.BreakStatement, reader.readNothing],
  [SyntaxKind.ContinueStatement, reader.readNothing],
  [SyntaxKind.MetaProperty, reader.readNothing],
]);

const SHORT_CIRCUITS: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
]);

/** The operators that always give a string, a number or a boolean. */
const PLAIN_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.SlashToken,
  SyntaxKind.PercentToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.GreaterThanEqualsToken,
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
]);

function makesPlainValue(node: ts.Node): boolean {
  if (ts.isBinaryExpression(node)) {
    return PLAIN_OPERATORS.has(node.operatorToken.kind);
  }
  return (
    ts.isTemplateExpression(node) ||
    ts.isTypeOfExpression(node) ||
    (ts.isPrefixUnaryExpression(node) && PLAIN_OPERATORS.has(node.operator))
  );
}

function valuesIn(template: ts.TemplateLiteral): ts.Expression[] {
  return ts.isTemplateExpression(template)
    ? template.templateSpans.map(({ expression }) => expression)
    : [];
}

function exportsSomething(node: ts.Node): boolean {
  return (
    ts.isExportDeclaration(node) ||
    ts.isExportAssignment(node) ||
    (ts.canHaveModifiers(node) &&
      ts
        .getModifiers(node)
        ?.some(({ kind }) => kind === SyntaxKind.ExportKeyword) === true)
  );
}

function scopeIn(
  outer: Scope | null,
  { holdsVars = false, isNamespace = false } = {},
): Scope {
  return { outer, names: new Map(), holdsVars, isNamespace };
}

function scopeForVars(scope: Scope): Scope {
  let at = scope;
  while (!at.holdsVars && at.outer !== null) {
    at = at.outer;
  }
  return at;
}

function nameIn(scope: Scope, text: string): Name | undefined {
  for (let at: Scope | null = scope; at !== null; at = at.outer) {
    const found = at.names.get(text);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function aroundCall(
  call: WrittenCall,
  within: CallAround["within"],
  { calls }: Around,
): CallAround {
  return { call, within, outer: calls };
}

/** What a call of the language's own library writes into, such as `ids` in `ids.push("1")` and in `Object.assign(ids, more)`. */
function writtenInto(
  callee: ts.Node,
  given: readonly ts.Node[],
): ts.Node | undefined {
  if (!ts.isPropertyAccessExpression(callee)) {
    return undefined;
  }
  const { expression, name } = callee;
  if (
    ts.isIdentifier(expression) &&
    `${expression.text}.${name.text}` === OBJECT_ASSIGN.name
  ) {
    return given[OBJECT_ASSIGN.argument];
  }
  return RECEIVER_WRITES.has(name.text) ? expression : undefined;
}

/** The name a chain of members and calls starts at, such as `app` in `app.route("/a").get`. */
function startOf(node: ts.Node): ts.Identifier | null {
  let at = peelCompilerValue(node);
  while (
    ts.isPropertyAccessExpression(at) ||
    ts.isElementAccessExpression(at) ||
    ts.isCallExpression(at) ||
    ts.isQualifiedName(at)
  ) {
    at = ts.isQualifiedName(at) ? at.left : peelCompilerValue(at.expression);
  }
  return ts.isIdentifier(at) ? at : null;
}

/** The member an access takes, or null for a call and for a key the code computes. */
function memberTakenBy(
  node:
    | ts.PropertyAccessExpression
    | ts.ElementAccessExpression
    | ts.CallExpression,
): string | null {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }
  return ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression)
    ? node.argumentExpression.text
    : null;
}

/** A property's name when the source spells it out. */
function spelledName(node: ts.Node): string | null {
  if (ts.isComputedPropertyName(node)) {
    return spelledName(node.expression);
  }
  return ts.isIdentifier(node) && !ts.isComputedPropertyName(node.parent)
    ? node.text
    : ts.isStringLiteralLike(node) ||
        ts.isNumericLiteral(node) ||
        ts.isPrivateIdentifier(node)
      ? node.text
      : null;
}

function moduleLoadedBy({
  expression,
  arguments: given,
}: ts.CallExpression): string | null {
  const [first] = given;
  const loads =
    expression.kind === SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(expression) && expression.text === "require");
  return loads && first !== undefined && ts.isStringLiteralLike(first)
    ? first.text
    : null;
}

/** Whether a call is a statement with nothing done to its result. */
function isWholeStatement(node: ts.Node): boolean {
  let at = node.parent;
  while (ts.isAwaitExpression(at) || ts.isVoidExpression(at)) {
    at = at.parent;
  }
  return ts.isExpressionStatement(at);
}

/** Whether a function is a statement or a class member, and not part of an expression. */
function isDeclaredFunction(node: ts.Node): boolean {
  return ts.isFunctionDeclaration(node) || ts.isClassLike(node.parent);
}

const JUMPS: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.ReturnStatement,
  SyntaxKind.ThrowStatement,
  SyntaxKind.BreakStatement,
  SyntaxKind.ContinueStatement,
]);

/** Which branches of an `if` leave, since the code after it then runs under the opposite condition. */
function exitsOf(node: ts.Node): string {
  if (!ts.isIfStatement(node)) {
    return "";
  }
  return ` ${leaves(node.thenStatement)} ${leaves(node.elseStatement)}`;
}

function leaves(statement: ts.Statement | undefined): boolean {
  if (statement === undefined) {
    return false;
  }
  if (ts.isBlock(statement)) {
    return leaves(statement.statements.at(-1));
  }
  return ts.isIfStatement(statement)
    ? leaves(statement.thenStatement) && leaves(statement.elseStatement)
    : JUMPS.has(statement.kind);
}
