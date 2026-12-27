/**
 * Tells a variable declared inside a block from the others with the same
 * text around it.
 *
 * A run finds the value of a name by its text. In `const path = "/a"; if
 * (old) { const path = "/b"; }` the text is the same and the variables
 * are two, so the inner one goes by its text and where its block starts.
 * A callback in that block reads the inner one too.
 * The syntax says which block declares a name, so the checker isn't asked.
 */

import { ts } from "ts-morph";

import type { Identifier } from "ts-morph";

const declaredByScope = new WeakMap<ts.Node, ReadonlySet<string>>();

/** What a variable declared in an inner block goes by, or undefined for any other name. */
export function innerVariableOf(name: Identifier): string | undefined {
  const text = name.getText();
  const functions: ts.SignatureDeclaration[] = [];
  let scope: ts.Node | undefined = name.compilerNode.parent;
  while (scope !== undefined) {
    if (isInnerScope(scope) && namesDeclaredIn(scope).has(text)) {
      return functions.some((fn) => namesDeclaredIn(fn).has(text))
        ? undefined
        : `${text}@${scope.pos}`;
    }
    if (ts.isFunctionLike(scope)) {
      functions.push(scope);
    }
    scope = scope.parent;
  }
  return undefined;
}

/** Whether a node has names of its own and isn't a function's body or a file, whose names go by their text. */
function isInnerScope(node: ts.Node): boolean {
  return (
    (ts.isBlock(node) && !ts.isFunctionLike(node.parent)) ||
    ts.isModuleBlock(node) ||
    ts.isCaseBlock(node) ||
    ts.isCatchClause(node) ||
    ts.isForStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isForInStatement(node)
  );
}

function namesDeclaredIn(scope: ts.Node): ReadonlySet<string> {
  const known = declaredByScope.get(scope);
  if (known !== undefined) {
    return known;
  }
  const declared = ts.isFunctionLike(scope)
    ? declaredByFunction(scope)
    : declarationsIn(scope);
  const names = new Set(declared.flatMap(namesIn));
  declaredByScope.set(scope, names);
  return names;
}

function declarationsIn(scope: ts.Node): readonly ts.BindingName[] {
  if (ts.isBlock(scope) || ts.isModuleBlock(scope)) {
    return scope.statements.flatMap(declaredByStatement);
  }
  if (ts.isCaseBlock(scope)) {
    return scope.clauses.flatMap((clause) =>
      clause.statements.flatMap(declaredByStatement),
    );
  }
  if (ts.isCatchClause(scope)) {
    const caught = scope.variableDeclaration;
    return caught === undefined ? [] : [caught.name];
  }
  return ts.isForStatement(scope) ||
    ts.isForOfStatement(scope) ||
    ts.isForInStatement(scope)
    ? declaredByList(scope.initializer)
    : [];
}

/** The names that belong to one function: its parameters, its locals, each `var` in its blocks, and what an expression calls itself. */
function declaredByFunction(
  fn: ts.SignatureDeclaration,
): readonly ts.BindingName[] {
  const body = "body" in fn ? fn.body : undefined;
  return [
    ...(ts.isFunctionExpression(fn) && fn.name !== undefined ? [fn.name] : []),
    ...fn.parameters.map((parameter) => parameter.name),
    ...(body === undefined ? [] : [...declarationsIn(body), ...varsIn(body)]),
  ];
}

/** Each `var` under a node, which belongs to the function around it, however deep it is written. */
function varsIn(node: ts.Node): ts.BindingName[] {
  if (ts.isFunctionLike(node)) {
    return [];
  }
  const found =
    ts.isVariableDeclarationList(node) && !isBlockScoped(node)
      ? node.declarations.map((declaration) => declaration.name)
      : [];
  ts.forEachChild(node, (child) => {
    found.push(...varsIn(child));
  });
  return found;
}

function declaredByStatement(statement: ts.Statement): ts.BindingName[] {
  if (ts.isVariableStatement(statement)) {
    return declaredByList(statement.declarationList);
  }
  const isNamed =
    ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement);
  return isNamed && statement.name !== undefined ? [statement.name] : [];
}

/** The names a list declares for its own block. A `var` belongs to the function. */
function declaredByList(
  list: ts.VariableDeclarationList | ts.Expression | undefined,
): ts.BindingName[] {
  return list !== undefined &&
    ts.isVariableDeclarationList(list) &&
    isBlockScoped(list)
    ? list.declarations.map((declaration) => declaration.name)
    : [];
}

function isBlockScoped(list: ts.VariableDeclarationList): boolean {
  return (list.flags & ts.NodeFlags.BlockScoped) !== 0;
}

function namesIn(name: ts.BindingName): string[] {
  return ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isBindingElement(element) ? namesIn(element.name) : [],
      );
}
