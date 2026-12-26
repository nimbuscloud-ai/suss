/**
 * Gives each file that loads modules only with `require` or `import()`
 * a scope to itself, the way Node runs it.
 *
 * TypeScript takes a file with no import or export statement for a browser
 * script, and scripts all share one scope. Two `.ts` files that both say
 * `const express = require("express")` would then declare one variable
 * between them, and nothing follows a name that two files declare. The
 * README in this folder has the details.
 */

import { type Project, type SourceFile, ts } from "ts-morph";

const prepared = new WeakSet<Project>();

/** Call before anything asks the checker a question, since that settles the scope of every file loaded so far. */
export function scopeFilesAsModules(project: Project): void {
  if (prepared.has(project)) {
    return;
  }
  prepared.add(project);

  for (const sourceFile of project.getSourceFiles()) {
    markAsModule(sourceFile.compilerNode);
  }
  const registry = (project as unknown as ParsesFiles)._context.compilerFactory
    .documentRegistry;
  const parse = registry.createOrUpdateSourceFile.bind(registry);
  registry.createOrUpdateSourceFile = (...args) => {
    const file = parse(...args);
    markAsModule(file);
    return file;
  };
}

const COMMON_JS =
  /\brequire\s*\(|\bmodule\.exports\b|\bexports\.\w|=\s*exports\s*(?:[;,=]|$)/m;
const LOADS_WITHOUT_REQUIRE = /\bimport\s*\(|\bcreateRequire\b/;

function markAsModule(file: ts.SourceFile): void {
  const marks = file as unknown as ModuleMarks;
  if (
    !file.isDeclarationFile &&
    marks.externalModuleIndicator === undefined &&
    marks.locals === undefined &&
    isNodeModule(file)
  ) {
    marks.externalModuleIndicator = true;
  }
}

/**
 * Whether Node would run the file as a module though the compiler won't
 * see it. In JavaScript the compiler knows `require` and `module.exports`,
 * and it stops reading the exports of a file marked as anything else.
 */
function isNodeModule(file: ts.SourceFile): boolean {
  const commonJs = COMMON_JS.test(file.text);
  return /\.[cm]?jsx?$/.test(file.fileName)
    ? !commonJs && LOADS_WITHOUT_REQUIRE.test(file.text)
    : commonJs || LOADS_WITHOUT_REQUIRE.test(file.text);
}

/** Whether the file is a browser script, where `var orders` can be read as `window.orders`. */
export function declaresGlobals(file: SourceFile): boolean {
  const { compilerNode } = file;
  return (
    !compilerNode.isDeclarationFile &&
    !ts.isExternalModule(compilerNode) &&
    !COMMON_JS.test(compilerNode.text)
  );
}

/** The fields the compiler tells a module from a script by, and says a file's scope is settled with. */
interface ModuleMarks {
  externalModuleIndicator?: ts.Node | true;
  locals?: unknown;
}

/** The part of a ts-morph project that every file it parses goes through. */
interface ParsesFiles {
  _context: {
    compilerFactory: {
      documentRegistry: {
        createOrUpdateSourceFile(...args: unknown[]): ts.SourceFile;
      };
    };
  };
}
