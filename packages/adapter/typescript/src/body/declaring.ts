/**
 * The one pass over a file that opens its scopes and finds what each of
 * them declares, reads and writes. It runs before any steps are made.
 *
 * Types and `declare` statements don't run, and the pass leaves them out.
 */

import { ts } from "ts-morph";

import { runsNothing } from "../walk/rawDescent.js";
import {
  ARGUMENTS,
  baseOf,
  changesItsOperand,
  decoratorsOf,
  importedNames,
  isAssignment,
  isBuiltInElement,
  isPlainAssignment,
  isReceiverType,
  isStatic,
  isVarList,
  isWrittenConstructor,
  isWrittenMethod,
  nameOfMember,
  RECEIVER,
  withoutTypes,
} from "./syntax.js";

import type { ClassScopes, FileScopes, Scope } from "./scopes.js";

const Kind = ts.SyntaxKind;

/** What `export default` gives a value. */
export const DEFAULT = "default";

export function declareNames(file: FileScopes): void {
  new Pass(file).visitAll(file.source.statements, file.file);
  file.findCaptures();
}

type Visit = (node: ts.Node, scope: Scope) => void;

/** An entry for the nodes `visit` takes, which are all of the kind it's listed under. */
function visitOf<T extends ts.Node>(
  kind: ts.SyntaxKind,
  visit: (node: T, scope: Scope) => void,
): [ts.SyntaxKind, Visit] {
  return [kind, visit as Visit];
}

const readsNothing = (kind: ts.SyntaxKind): [ts.SyntaxKind, Visit] => [
  kind,
  () => {},
];

class Pass {
  constructor(private readonly file: FileScopes) {}

  visitAll(nodes: readonly ts.Node[], scope: Scope): void {
    for (const node of nodes) {
      this.visit(node, scope);
    }
  }

  private visit(node: ts.Node | undefined, scope: Scope): void {
    if (node === undefined || runsNothing(node)) {
      return;
    }
    const visit = this.visits.get(node.kind);
    if (visit === undefined) {
      this.visitChildren(node, scope);
      return;
    }
    visit(node, scope);
  }

  private visitChildren(node: ts.Node, scope: Scope): void {
    ts.forEachChild(node, (child) => {
      this.visit(child, scope);
    });
  }

  private readonly visits: ReadonlyMap<ts.SyntaxKind, Visit> = new Map([
    // Names.
    visitOf(Kind.Identifier, ({ text }: ts.Identifier, scope) => {
      if (text === ARGUMENTS) {
        this.file.declareArguments(scope);
      }
      scope.read.add(text);
    }),
    visitOf(Kind.ThisKeyword, (_node, scope) => scope.read.add(RECEIVER)),
    visitOf(Kind.SuperKeyword, (_node, scope) => scope.read.add(RECEIVER)),
    visitOf(
      Kind.PropertyAccessExpression,
      (node: ts.PropertyAccessExpression, scope) =>
        this.visit(node.expression, scope),
    ),
    visitOf(Kind.PropertyAssignment, (node: ts.PropertyAssignment, scope) => {
      this.computed(node.name, scope);
      this.visit(node.initializer, scope);
    }),
    visitOf(
      Kind.ShorthandPropertyAssignment,
      (node: ts.ShorthandPropertyAssignment, scope) =>
        this.visit(node.name, scope),
    ),
    visitOf(Kind.JsxOpeningElement, (node: ts.JsxOpeningElement, scope) =>
      this.element(node, scope),
    ),
    visitOf(
      Kind.JsxSelfClosingElement,
      (node: ts.JsxSelfClosingElement, scope) => this.element(node, scope),
    ),
    readsNothing(Kind.JsxClosingElement),
    visitOf(Kind.JsxAttribute, (node: ts.JsxAttribute, scope) =>
      this.visit(node.initializer, scope),
    ),
    readsNothing(Kind.MetaProperty),
    readsNothing(Kind.BreakStatement),
    readsNothing(Kind.ContinueStatement),
    visitOf(Kind.LabeledStatement, (node: ts.LabeledStatement, scope) =>
      this.visit(node.statement, scope),
    ),

    // Writes.
    visitOf(Kind.BinaryExpression, (node: ts.BinaryExpression, scope) =>
      this.binary(node, scope),
    ),
    visitOf(
      Kind.PrefixUnaryExpression,
      (node: ts.PrefixUnaryExpression, scope) => this.unary(node, scope),
    ),
    visitOf(
      Kind.PostfixUnaryExpression,
      (node: ts.PostfixUnaryExpression, scope) => this.unary(node, scope),
    ),
    visitOf(
      Kind.VariableDeclarationList,
      (list: ts.VariableDeclarationList, scope) => {
        for (const { name, initializer } of list.declarations) {
          this.visit(initializer, scope);
          this.bind(name, scope, isVarList(list));
        }
      },
    ),

    // Blocks.
    visitOf(Kind.Block, (node: ts.Block, scope) =>
      this.visitAll(node.statements, this.file.open(node, "block", scope)),
    ),
    visitOf(Kind.CaseBlock, (node: ts.CaseBlock, scope) =>
      this.visitAll(node.clauses, this.file.open(node, "block", scope)),
    ),
    visitOf(Kind.ForStatement, (node, scope) =>
      this.visitChildren(node, this.file.open(node, "block", scope)),
    ),
    visitOf(Kind.ForInStatement, (node: ts.ForInStatement, scope) =>
      this.itemLoop(node, scope),
    ),
    visitOf(Kind.ForOfStatement, (node: ts.ForOfStatement, scope) =>
      this.itemLoop(node, scope),
    ),
    visitOf(Kind.CatchClause, (node: ts.CatchClause, scope) => {
      const inner = this.file.open(node, "block", scope);
      if (node.variableDeclaration !== undefined) {
        this.bind(node.variableDeclaration.name, inner);
      }
      this.visit(node.block, inner);
    }),
    visitOf(Kind.WithStatement, (node: ts.WithStatement, scope) => {
      this.visit(node.expression, scope);
      this.visit(node.statement, this.file.open(node, "object", scope));
    }),

    // Functions and classes.
    visitOf(Kind.FunctionDeclaration, (node: ts.FunctionDeclaration, scope) => {
      if (node.body !== undefined) {
        this.definition(node, scope);
        this.functionIn(node, scope);
      }
    }),
    visitOf(Kind.FunctionExpression, (node: ts.FunctionExpression, scope) =>
      this.functionIn(node, this.scopeOfName(node, scope)),
    ),
    visitOf(Kind.ArrowFunction, (node: ts.ArrowFunction, scope) =>
      this.functionIn(node, scope),
    ),
    visitOf(Kind.MethodDeclaration, (node: ts.MethodDeclaration, scope) =>
      this.member(node, scope),
    ),
    visitOf(Kind.GetAccessor, (node: ts.GetAccessorDeclaration, scope) =>
      this.member(node, scope),
    ),
    visitOf(Kind.SetAccessor, (node: ts.SetAccessorDeclaration, scope) =>
      this.member(node, scope),
    ),
    visitOf(Kind.ClassDeclaration, (node: ts.ClassDeclaration, scope) => {
      this.definition(node, scope);
      this.classIn(node, scope);
    }),
    visitOf(Kind.ClassExpression, (node: ts.ClassExpression, scope) =>
      this.classIn(node, this.scopeOfName(node, scope)),
    ),

    // What a file gives and takes.
    visitOf(Kind.ImportDeclaration, (node: ts.ImportDeclaration, scope) => {
      for (const { local } of importedNames(node)) {
        this.bind(local, scope);
      }
    }),
    visitOf(
      Kind.ImportEqualsDeclaration,
      (node: ts.ImportEqualsDeclaration, scope) => {
        if (!node.isTypeOnly) {
          this.readFirstName(node.moduleReference, scope);
          this.bind(node.name, scope);
        }
      },
    ),
    // An `export { name }` gives other files the variable, whatever it has later.
    readsNothing(Kind.ExportDeclaration),
    visitOf(Kind.ExportAssignment, (node: ts.ExportAssignment, scope) => {
      this.visit(node.expression, scope);
      const name = node.isExportEquals === true ? "export=" : DEFAULT;
      this.file.declareMember(node, name, scope.body);
    }),
    visitOf(Kind.EnumDeclaration, (node: ts.EnumDeclaration, scope) =>
      this.enumIn(node, scope),
    ),
    visitOf(Kind.ModuleDeclaration, (node: ts.ModuleDeclaration, scope) =>
      this.namespaceIn(node, scope),
    ),
  ]);

  // ---------------------------------------------------------------------------
  // Names
  // ---------------------------------------------------------------------------

  /** Names that get a value where they're declared. */
  private bind(name: ts.BindingName, scope: Scope, isVar = false): void {
    if (ts.isIdentifier(name)) {
      if (isVar) {
        this.file.declareVar(name, scope);
      } else {
        this.file.declare(name, scope);
      }
      scope.written.add(name.text);
      return;
    }
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        this.computed(element.propertyName, scope);
        this.visit(element.initializer, scope);
        this.bind(element.name, scope, isVar);
      }
    }
  }

  /** `[key]` in an object, a class or a pattern. Any other name of a member runs nothing. */
  private computed(name: ts.Node | undefined, scope: Scope): void {
    if (name !== undefined && ts.isComputedPropertyName(name)) {
      this.visit(name.expression, scope);
    }
  }

  /** `<Row />` reads `Row`, and `<div />` is a text. */
  private element(
    node: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
    scope: Scope,
  ): void {
    if (!isBuiltInElement(node.tagName)) {
      this.visit(node.tagName, scope);
    }
    this.visit(node.attributes, scope);
  }

  /** `Orders` in `import create = Orders.create`. */
  private readFirstName(name: ts.ModuleReference, scope: Scope): void {
    if (ts.isExternalModuleReference(name)) {
      return;
    }
    let first: ts.EntityName = name;
    while (ts.isQualifiedName(first)) {
      first = first.left;
    }
    scope.read.add(first.text);
  }

  // ---------------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------------

  /** A sum of a hundred texts nests a hundred times on the left, so that side is gone through in a loop. */
  private binary(node: ts.BinaryExpression, scope: Scope): void {
    const rights: ts.Expression[] = [];
    let left: ts.Expression = node;
    while (ts.isBinaryExpression(left) && !isAssignment(left)) {
      rights.push(left.right);
      left = left.left;
    }
    if (ts.isBinaryExpression(left)) {
      this.assignment(left, scope);
    } else {
      this.visit(left, scope);
    }
    this.visitAll(rights.reverse(), scope);
  }

  private assignment(node: ts.BinaryExpression, scope: Scope): void {
    if (!isPlainAssignment(node)) {
      this.visit(node.left, scope);
    }
    this.target(node.left, scope);
    this.visit(node.right, scope);
  }

  private unary(
    node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
    scope: Scope,
  ): void {
    this.visit(node.operand, scope);
    if (changesItsOperand(node)) {
      this.target(node.operand, scope);
    }
  }

  /** Every name in a target gets a value, and `row.total` and `rows[at]` read theirs. */
  private target(written: ts.Expression, scope: Scope): void {
    const target = withoutTypes(written);
    if (ts.isIdentifier(target)) {
      scope.written.add(target.text);
      return;
    }
    if (ts.isArrayLiteralExpression(target)) {
      for (const element of target.elements) {
        this.partOfTarget(element, scope);
      }
      return;
    }
    if (ts.isObjectLiteralExpression(target)) {
      for (const property of target.properties) {
        this.fieldOfTarget(property, scope);
      }
      return;
    }
    this.visit(target, scope);
  }

  /** `[a, b = 1, ...rest] = row` */
  private partOfTarget(part: ts.Expression, scope: Scope): void {
    if (ts.isSpreadElement(part)) {
      this.target(part.expression, scope);
      return;
    }
    if (isPlainAssignment(part)) {
      this.visit(part.right, scope);
      this.target(part.left, scope);
      return;
    }
    if (!ts.isOmittedExpression(part)) {
      this.target(part, scope);
    }
  }

  /** `({ id, total: sum = 0, ...rest } = row)` */
  private fieldOfTarget(
    property: ts.ObjectLiteralElementLike,
    scope: Scope,
  ): void {
    if (ts.isShorthandPropertyAssignment(property)) {
      this.visit(property.objectAssignmentInitializer, scope);
      this.target(property.name, scope);
      return;
    }
    if (ts.isPropertyAssignment(property)) {
      this.computed(property.name, scope);
      this.partOfTarget(property.initializer, scope);
      return;
    }
    if (ts.isSpreadAssignment(property)) {
      this.target(property.expression, scope);
    }
  }

  private itemLoop(
    node: ts.ForInStatement | ts.ForOfStatement,
    scope: Scope,
  ): void {
    this.visit(node.expression, scope);
    const inner = this.file.open(node, "block", scope);
    if (ts.isVariableDeclarationList(node.initializer)) {
      this.visit(node.initializer, inner);
    } else {
      this.target(node.initializer, inner);
    }
    this.visit(node.statement, inner);
  }

  // ---------------------------------------------------------------------------
  // Functions and classes
  // ---------------------------------------------------------------------------

  /** The name of a `function` or a `class` statement, and `default` when the file exports it as that. */
  private definition(
    node: ts.FunctionDeclaration | ts.ClassDeclaration,
    scope: Scope,
  ): void {
    if (node.name !== undefined) {
      this.bind(node.name, scope);
    }

    if (node.modifiers?.some(({ kind }) => kind === Kind.DefaultKeyword)) {
      this.file.declareMember(node, DEFAULT, scope.body);
    }
  }

  /** Around a function or a class expression that has a name, which only code in it can use. */
  private scopeOfName(
    node: ts.FunctionExpression | ts.ClassExpression,
    scope: Scope,
  ): Scope {
    if (node.name === undefined) {
      return scope;
    }
    const inner = this.file.open(node.name, "block", scope);
    this.bind(node.name, inner);
    return inner;
  }

  private member(
    node: ts.MethodDeclaration | ts.AccessorDeclaration,
    scope: Scope,
  ): void {
    this.computed(node.name, scope);
    this.functionIn(node, scope);
  }

  private functionIn(node: ts.FunctionLikeDeclaration, scope: Scope): void {
    if (node.body !== undefined) {
      this.insideFunction(node, this.file.openFunction(node, scope), scope);
    }
  }

  private insideFunction(
    node: ts.FunctionLikeDeclaration,
    inner: Scope,
    outer: Scope,
  ): void {
    for (const parameter of node.parameters) {
      const decorators = decoratorsOf(parameter);
      if (decorators.length > 0) {
        this.visitAll(
          decorators,
          this.file.openForDecorators(parameter, inner, outer),
        );
      }
      this.visit(parameter.initializer, inner);
      if (!isReceiverType(parameter)) {
        this.bind(parameter.name, inner);
      }
    }
    if (node.body !== undefined && ts.isBlock(node.body)) {
      this.visitAll(node.body.statements, inner);
      return;
    }
    this.visit(node.body, inner);
  }

  /** The names of its members aren't in a scope, since only `this.name` reaches one. */
  private classIn(node: ts.ClassLikeDeclaration, scope: Scope): void {
    this.visitAll(decoratorsOf(node), scope);
    this.visit(baseOf(node)?.expression, scope);
    const scopes = this.file.openClass(
      node,
      node.members.find(isWrittenConstructor),
      scope,
    );
    for (const member of node.members) {
      if (!runsNothing(member)) {
        this.classMember(member, scopes);
      }
    }
  }

  private classMember(
    member: ts.ClassElement,
    { ofClass, ofFields, ofConstructor }: ClassScopes,
  ): void {
    this.visitAll(decoratorsOf(member), ofClass);
    this.computed(member.name, ofClass);
    if (ts.isClassStaticBlockDeclaration(member)) {
      const inner = this.file.open(member, "function", ofClass);
      this.visitAll(member.body.statements, inner);
      return;
    }
    if (ts.isPropertyDeclaration(member)) {
      this.visit(member.initializer, isStatic(member) ? ofClass : ofFields);
      return;
    }
    if (isWrittenConstructor(member)) {
      this.file.declareMember(member, "constructor", ofClass.body);
      this.insideFunction(member, ofConstructor, ofClass);
      return;
    }
    if (isWrittenMethod(member)) {
      const name = nameOfMember(member.name);
      if (name !== null && !isStatic(member)) {
        this.file.declareMember(member, name, ofClass.body);
      }
      this.functionIn(member, ofClass);
    }
  }

  // ---------------------------------------------------------------------------
  // Enums and namespaces
  // ---------------------------------------------------------------------------

  /** In `Paid = Open + 1` the name `Open` is a member of the enum, or a name from outside. */
  private enumIn(node: ts.EnumDeclaration, scope: Scope): void {
    this.bind(node.name, scope);
    const inner = this.file.open(node, "object", scope);
    for (const member of node.members) {
      this.visit(member.initializer, inner);
    }
  }

  private namespaceIn(node: ts.ModuleDeclaration, scope: Scope): void {
    if (!ts.isIdentifier(node.name) || node.body === undefined) {
      return;
    }
    this.bind(node.name, scope);
    const inner = this.file.open(node, "function", scope);
    if (ts.isModuleBlock(node.body)) {
      this.visitAll(node.body.statements, inner);
      return;
    }
    this.visit(node.body, inner);
  }
}
