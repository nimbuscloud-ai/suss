/**
 * passedOn.ts: files that export what they import, and who gets it.
 *
 * A cached result lists the file each thing it used is declared in, and
 * the files its own file imports. A barrel behind another barrel is
 * neither, so an edit that points it at a different file has to be
 * followed back to everyone who imports through it. A barrel can be
 * written with `export`, with `module.exports`, or with a mix of them.
 */

import { ts } from "ts-morph";

import { namesForExportsIn } from "../facts/commonJs.js";
import { moduleLoadsOf } from "../facts/moduleLoads.js";

import type { SourceFile } from "ts-morph";

/**
 * How a file exports what it imports, as one text, or an empty text for
 * a file that doesn't. While the text stays the same, each name the file
 * passes on comes from where it did.
 */
export function importsPassedOn(sourceFile: SourceFile): string {
  const file = sourceFile.compilerNode;
  const imported = importedIn(sourceFile);
  const parts = statementsRunBy(file.statements).flatMap((statement) =>
    exportedParts(statement, imported),
  );
  if (parts.length === 0) {
    return "";
  }

  const origins = originsOf(
    parts.flatMap(({ names }) => names),
    imported,
  );
  // A name the file declares itself wins over the same name behind a star.
  const own = file.statements.some(isStarExport)
    ? file.statements.flatMap((statement) => namesDeclaredBy(statement, file))
    : [];
  return [...origins, ...parts.map(({ text }) => text), ...own].join("\n");
}

/** A name that stands for something imported, with the text that says where it comes from. */
interface ImportedName {
  readonly text: string;
  /** The imported names that text itself uses, as in `const book = inner.book`. */
  readonly names: readonly string[];
}

/** Part of an export that comes from an import, with the imported names in it. */
type PassedPart = ImportedName;

interface Imported {
  readonly byName: ReadonlyMap<string, ImportedName>;
  /** Every expression that loads a module, such as `require("./plain")`. */
  readonly loads: ReadonlySet<ts.Node>;
  /** What the file calls an object it may export, as in `const h = module.exports`. */
  readonly exportNames: ReadonlySet<string>;
}

function originsOf(
  names: readonly string[],
  { byName }: Imported,
): ReadonlySet<string> {
  const origins = new Set<string>();
  const pending = [...names];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const name = pending.pop() as string;
    const origin = byName.get(name);
    if (origin !== undefined && !seen.has(name)) {
      seen.add(name);
      origins.add(origin.text);
      pending.push(...origin.names);
    }
  }
  return origins;
}

/** The file's statements, with the ones inside an `if`, a block or a namespace in place of it. */
function statementsRunBy(statements: Iterable<ts.Statement>): ts.Statement[] {
  return [...statements].flatMap((statement) => {
    if (ts.isBlock(statement)) {
      return statementsRunBy(statement.statements);
    }
    if (ts.isIfStatement(statement)) {
      const { thenStatement, elseStatement } = statement;
      return statementsRunBy([
        thenStatement,
        ...(elseStatement === undefined ? [] : [elseStatement]),
      ]);
    }
    if (ts.isModuleDeclaration(statement)) {
      return statementsRunBy(statementsInNamespace(statement));
    }
    return [statement];
  });
}

/** For `namespace Shop.Orders`, the body is the inner namespace. */
function statementsInNamespace(
  namespace: ts.ModuleDeclaration,
): readonly ts.Statement[] {
  const { body } = namespace;
  if (body === undefined || ts.isIdentifier(body)) {
    return [];
  }
  return ts.isModuleBlock(body) ? body.statements : [body];
}

function importedIn(sourceFile: SourceFile): Imported {
  const file = sourceFile.compilerNode;
  const byName = new Map<string, ImportedName>();
  const loads = moduleLoadsOf(sourceFile).map(({ at }) => at.compilerNode);
  const imported = {
    byName,
    loads: new Set<ts.Node>(loads),
    exportNames: namesForExportsIn(sourceFile),
  };
  for (const statement of statementsRunBy(file.statements)) {
    const names = namesAliasedBy(statement);
    for (const name of namesImportedBy(statement)) {
      byName.set(name, { text: statement.getText(file), names });
    }
    for (const declaration of declarationsIn(statement)) {
      const parts = passedParts(declaration.initializer, imported);
      if (parts.length > 0) {
        const text = `${declaration.name.getText(file)} = ${textOf(parts)}`;
        const names = parts.flatMap((part) => part.names);
        for (const name of namesBoundBy(declaration.name)) {
          byName.set(name, { text, names });
        }
      }
    }
  }
  return imported;
}

function textOf(parts: readonly PassedPart[]): string {
  return parts.map(({ text }) => text).join(", ");
}

function exportedParts(
  statement: ts.Statement,
  imported: Imported,
): PassedPart[] {
  const file = statement.getSourceFile();
  const under = (
    name: string,
    value: ts.Expression | undefined,
  ): PassedPart[] =>
    passedParts(value, imported).map((part) => ({
      ...part,
      text: `${name} = ${part.text}`,
    }));
  if (ts.isExportDeclaration(statement)) {
    const names = localNamesExportedBy(statement).filter((one) =>
      imported.byName.has(one),
    );
    return statement.moduleSpecifier !== undefined || names.length > 0
      ? [{ text: statement.getText(file), names }]
      : [];
  }
  if (ts.isExportAssignment(statement)) {
    return under("export", statement.expression);
  }
  if (ts.isImportEqualsDeclaration(statement) && isExported(statement)) {
    return [{ text: statement.getText(file), names: [statement.name.text] }];
  }
  if (isExported(statement)) {
    return declarationsIn(statement).flatMap(({ name, initializer }) =>
      under(name.getText(file), initializer),
    );
  }
  const run = ts.isExpressionStatement(statement)
    ? [statement.expression]
    : declarationsIn(statement).flatMap(({ initializer }) => initializer ?? []);
  return run
    .flatMap((one) => [...assignmentsIn(one), ...copiesIn(one)])
    .filter(({ left }) => isOnExports(left, imported))
    .flatMap(({ left, value }) => under(left.getText(file), value));
}

const EXPORTS_OBJECT = /^(module\s*\.\s*)?exports\b/;

/** Whether `exports.get` or `h.get` is written on an object the file may export. */
function isOnExports(written: ts.Expression, imported: Imported): boolean {
  if (EXPORTS_OBJECT.test(written.getText())) {
    return true;
  }
  if (
    ts.isPropertyAccessExpression(written) ||
    ts.isElementAccessExpression(written)
  ) {
    return isOnExports(written.expression, imported);
  }
  return ts.isIdentifier(written) && imported.exportNames.has(written.text);
}

/** Each object in `Object.assign(exports, handlers)`, with what it's copied onto. */
function copiesIn(
  expression: ts.Expression,
): { left: ts.Expression; value: ts.Expression }[] {
  const [left, ...copied] =
    ts.isCallExpression(expression) &&
    expression.expression.getText() === "Object.assign"
      ? expression.arguments
      : [];
  return left === undefined ? [] : copied.map((value) => ({ left, value }));
}

/** Each target of `exports = module.exports = value`, with the value. */
function assignmentsIn(
  expression: ts.Expression,
): { left: ts.Expression; value: ts.Expression }[] {
  if (
    !ts.isBinaryExpression(expression) ||
    expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
  ) {
    return [];
  }
  const inner = assignmentsIn(expression.right);
  const value = inner.at(-1)?.value ?? expression.right;
  return [{ left: expression.left, value }, ...inner];
}

/** The parts of a value that come from an import. A value the file works out itself, such as a call's result, has none. */
function passedParts(
  value: ts.Expression | undefined,
  imported: Imported,
): PassedPart[] {
  if (value === undefined) {
    return [];
  }

  const text = value.getText();
  if (ts.isIdentifier(value)) {
    const isImported = imported.byName.has(value.text);
    return isImported ? [{ text, names: [value.text] }] : [];
  }
  if (imported.loads.has(value)) {
    return [{ text, names: [] }];
  }
  if (ts.isObjectLiteralExpression(value)) {
    return partsOfObject(value, imported);
  }
  const names = operandsOf(value).flatMap((operand) =>
    passedParts(operand, imported),
  );
  return names.length === 0
    ? []
    : [{ text, names: names.flatMap((part) => part.names) }];
}

/** What an expression may give back unchanged, or a member of. */
function operandsOf(value: ts.Expression): ts.Expression[] {
  if (ts.isConditionalExpression(value)) {
    return [value.whenTrue, value.whenFalse];
  }
  if (ts.isBinaryExpression(value)) {
    return EITHER_SIDE.has(value.operatorToken.kind)
      ? [value.left, value.right]
      : [];
  }
  return ts.isPropertyAccessExpression(value) ||
    ts.isElementAccessExpression(value) ||
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isAwaitExpression(value)
    ? [value.expression]
    : [];
}

const EITHER_SIDE: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
]);

function partsOfObject(
  object: ts.ObjectLiteralExpression,
  imported: Imported,
): PassedPart[] {
  const parts = object.properties.flatMap((property): PassedPart[] => {
    if (ts.isShorthandPropertyAssignment(property)) {
      return passedParts(property.name, imported);
    }
    if (ts.isSpreadAssignment(property)) {
      return passedParts(property.expression, imported).map((part) => ({
        ...part,
        text: `...${part.text}`,
      }));
    }
    return ts.isPropertyAssignment(property)
      ? passedParts(property.initializer, imported).map((part) => ({
          ...part,
          text: `${property.name.getText()}: ${part.text}`,
        }))
      : [];
  });
  // A property the file sets itself can win over the same one in a spread.
  const spreads = object.properties.some(ts.isSpreadAssignment);
  const own = object.properties.map((one) => one.name?.getText() ?? "...");
  return parts.length > 0 && spreads
    ? [...parts, { text: own.join(), names: [] }]
    : parts;
}

function isExported(statement: ts.Statement): boolean {
  return (
    (ts.isVariableStatement(statement) ||
      ts.isImportEqualsDeclaration(statement)) &&
    statement.modifiers?.some(
      ({ kind }) => kind === ts.SyntaxKind.ExportKeyword,
    ) === true
  );
}

function declarationsIn(
  statement: ts.Statement,
): readonly ts.VariableDeclaration[] {
  return ts.isVariableStatement(statement)
    ? statement.declarationList.declarations
    : [];
}

function namesBoundBy(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }
  return name.elements.flatMap((element) =>
    ts.isBindingElement(element) ? namesBoundBy(element.name) : [],
  );
}

function localNamesExportedBy(statement: ts.ExportDeclaration): string[] {
  const { exportClause, moduleSpecifier } = statement;
  return moduleSpecifier === undefined &&
    exportClause !== undefined &&
    ts.isNamedExports(exportClause)
    ? exportClause.elements.map(
        ({ name, propertyName }) => (propertyName ?? name).text,
      )
    : [];
}

function isStarExport(statement: ts.Statement): boolean {
  return (
    ts.isExportDeclaration(statement) && statement.exportClause === undefined
  );
}

function namesDeclaredBy(
  statement: ts.Statement,
  file: ts.SourceFile,
): string[] {
  if (ts.isVariableStatement(statement)) {
    return declarationsIn(statement).map((one) => one.name.getText(file));
  }
  const name = ts.getNameOfDeclaration(statement as ts.DeclarationStatement);
  return name === undefined ? [] : [name.getText(file)];
}

function namesImportedBy(statement: ts.Statement): string[] {
  if (ts.isImportEqualsDeclaration(statement)) {
    return [statement.name.text];
  }
  const clause = ts.isImportDeclaration(statement)
    ? statement.importClause
    : undefined;
  if (clause === undefined) {
    return [];
  }

  const own = clause.name === undefined ? [] : [clause.name.text];
  const bindings = clause.namedBindings;
  if (bindings === undefined) {
    return own;
  }
  return ts.isNamespaceImport(bindings)
    ? [...own, bindings.name.text]
    : [...own, ...bindings.elements.map((one) => one.name.text)];
}

/** `all` for `import book = all.book`, which gives a member of an import another name. */
function namesAliasedBy(statement: ts.Statement): string[] {
  if (
    !ts.isImportEqualsDeclaration(statement) ||
    ts.isExternalModuleReference(statement.moduleReference)
  ) {
    return [];
  }
  let from: ts.EntityName = statement.moduleReference;
  while (ts.isQualifiedName(from)) {
    from = from.left;
  }
  return [from.text];
}

/**
 * Every file that gets something through one of the `barrels`, at any
 * depth, following only files that pass on what they import.
 */
export function filesImportingThrough(
  barrels: readonly string[],
  {
    imports,
    passesOn,
  }: {
    /** What each file imports, now and in the stored run. */
    imports: Iterable<readonly [importer: string, files: readonly string[]]>;
    passesOn: (filePath: string) => boolean;
  },
): Set<string> {
  const found = new Set<string>();
  if (barrels.length === 0) {
    return found;
  }

  const importers = new Map<string, string[]>();
  for (const [importer, files] of imports) {
    for (const file of files) {
      const known = importers.get(file) ?? [];
      known.push(importer);
      importers.set(file, known);
    }
  }

  const pending = [...barrels];
  while (pending.length > 0) {
    for (const importer of importers.get(pending.pop() as string) ?? []) {
      if (!found.has(importer)) {
        found.add(importer);
        if (passesOn(importer)) {
          pending.push(importer);
        }
      }
    }
  }
  return found;
}
