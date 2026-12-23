/**
 * Which declarations add to a type or a module that another file wrote.
 *
 *     declare module "./order" {
 *       interface Order { note: number }
 *     }
 *
 * After this, `Order` has a `note` in every file, and neither `order.ts`
 * nor any file using it says so. A shape records the files its type was
 * declared in, which covers an edit to one of these or its removal. The
 * first one a project gains is in no record, so the cache keeps this list
 * with each run and compares the next run's with it.
 */

import { createHash } from "node:crypto";

import { ts } from "ts-morph";

import type { Project } from "ts-morph";

/** Stands in for a file where the declaration is seen by the whole project. */
export const EVERY_FILE = "every file";

const NODE_MODULES = "/node_modules/";

/** What the compiler keeps on every parsed file and leaves out of its type. */
type ParsedFile = ts.SourceFile & {
  /** The name in each `declare module` that adds to one, and in `declare global`. */
  moduleAugmentations?: readonly ts.ModuleName[];
};

/**
 * For each project file something is added to, a hash of what is added
 * and from where. What goes to a library's types or to the global scope
 * is under `EVERY_FILE`.
 */
export function addedDeclarationsIn(project: Project): Map<string, string> {
  const added = new Map<string, string[]>();
  const checker = project.getTypeChecker().compilerObject;
  for (const file of project.getSourceFiles()) {
    if (file.isInNodeModules()) {
      continue;
    }
    const parsed: ParsedFile = file.compilerNode;
    for (const { name, targets } of [
      ...augmentationsIn(parsed, checker),
      ...globalsIn(parsed),
    ]) {
      for (const target of targets) {
        const found = added.get(target) ?? [];
        found.push(`${parsed.fileName} ${name}`);
        added.set(target, found);
      }
    }
  }
  return new Map(
    [...added].map(([target, names]) => [target, hashOf(names.sort())]),
  );
}

interface Added {
  name: string;
  targets: ReadonlySet<string>;
}

function augmentationsIn(file: ParsedFile, checker: ts.TypeChecker): Added[] {
  return (file.moduleAugmentations ?? []).flatMap((moduleName) => {
    const block = moduleName.parent;
    if (!ts.isModuleDeclaration(block)) {
      return [];
    }
    return namesIn(block).map((name) => ({
      name: `${moduleName.text}.${name.text}`,
      targets: otherFilesDeclaring([name, moduleName], file, checker),
    }));
  });
}

/** The names a declaration file without an import or an export adds to the global scope. */
function globalsIn(file: ParsedFile): Added[] {
  if (!file.isDeclarationFile || ts.isExternalModule(file)) {
    return [];
  }
  return file.statements.flatMap((statement) =>
    namesOf(statement).map((name) => ({
      name: name.text,
      targets: new Set([EVERY_FILE]),
    })),
  );
}

function otherFilesDeclaring(
  names: readonly ts.Node[],
  file: ts.SourceFile,
  checker: ts.TypeChecker,
): Set<string> {
  const others = names
    .flatMap((name) => checker.getSymbolAtLocation(name)?.declarations ?? [])
    .map((declaration) => declaration.getSourceFile().fileName)
    .filter((other) => other !== file.fileName);
  const written = others.filter((other) => !other.includes(NODE_MODULES));
  return new Set(
    written.length === 0 || written.length < others.length
      ? [...written, EVERY_FILE]
      : written,
  );
}

type Name = ts.Identifier | ts.StringLiteral;

function namesIn(block: ts.ModuleDeclaration): Name[] {
  const body = block.body;
  return body !== undefined && ts.isModuleBlock(body)
    ? body.statements.flatMap(namesOf)
    : [];
}

function namesOf(statement: ts.Statement): Name[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(({ name }) =>
      ts.isIdentifier(name) ? [name] : [],
    );
  }

  if (ts.isModuleDeclaration(statement)) {
    const inside = namesIn(statement);
    return inside.length > 0 ? inside : [statement.name];
  }
  const { name } = statement as ts.Statement & { name?: ts.Node };
  return name !== undefined && ts.isIdentifier(name) ? [name] : [];
}

function hashOf(names: readonly string[]): string {
  return createHash("sha256")
    .update(names.join("\n"))
    .digest("hex")
    .slice(0, 16);
}
