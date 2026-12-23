// resolveImport.ts: locate the local binding for a target import.
//
// Used by handlers that gate on a specific module + named export
// (resolverMap, graphqlImperativeCall) and need the local identifier
// the consumer actually wrote (which may be aliased).

import { Node, type SourceFile } from "ts-morph";

import { DEFAULT_IMPORT_NAME } from "@suss/resolution";

import {
  type ImportScanOptions,
  importedRootsOf,
  isWholeModule,
  loadsOfModules,
  namedImportsOf,
} from "./importScan.js";

import type { ModuleLoad } from "../facts/moduleLoads.js";

export interface ImportedLocalNameOptions extends ImportScanOptions {
  /**
   * Take a default or namespace import under whatever local spelling
   * the file gave it. A default export has no name of its own, so a
   * caller checking which file already-resolved instance was built in
   * accepts any spelling, while one matching a bare `axios.get(...)`
   * against the conventional name leaves this off.
   */
  anyRootSpelling?: boolean;
}

/**
 * Locate local identifiers bound to the imported symbol (named,
 * default, or namespace import). Returns null when the consumer
 * doesn't import the target. The queried name matches the canonical
 * export or the alias, since callers hold whichever the config wrote.
 */
export function resolveImportedLocalName(
  sourceFile: SourceFile,
  importModule: string,
  importName: string,
  options: ImportedLocalNameOptions = {},
): string | null {
  for (const one of namedImportsOf(sourceFile, [importModule], options)) {
    if (one.canonical === importName || one.local === importName) {
      return one.local;
    }
  }
  for (const root of importedRootsOf(sourceFile, [importModule], options)) {
    if (
      options.anyRootSpelling === true ||
      importName === DEFAULT_IMPORT_NAME ||
      root === importName
    ) {
      return root;
    }
  }
  return null;
}

/**
 * Every way this file can write a reference to `importName` from
 * `importModule`.
 *
 * A named import gives the local identifier. A default or namespace
 * import of the same module gives a second spelling, because the
 * module object also exposes the named export as a property:
 * `import express from "express"` then `express.Router()` is the same
 * call as `import { Router } from "express"` then `Router()`.
 *
 * A pack that asks for `default` gets every root, and one that asks for the
 * default by a conventional name gets the root of that name.
 */
export function importedReferenceSpellings(
  sourceFile: SourceFile,
  importModule: string,
  importName: string,
): string[] {
  const roots = loadsOfModules(sourceFile, [importModule]).flatMap(rootsOf);
  const localName = resolveImportedLocalName(
    sourceFile,
    importModule,
    importName,
  );
  const spellings = new Set(localName === null ? [] : [localName]);
  if (importName === DEFAULT_IMPORT_NAME) {
    for (const root of roots) {
      spellings.add(root);
    }
  }
  // Callers walk every descendant once per spelling, so a file that
  // never writes the property is left with the spellings it had before.
  if (sourceFile.getFullText().includes(`.${importName}`)) {
    for (const root of roots) {
      if (root !== importName) {
        spellings.add(`${root}.${importName}`);
      }
    }
  }
  return [...spellings];
}

/** How a file writes a module it loads, or the module's default: `lib` and `lib.default`, or the `require("p")` itself when it sets no variable. */
function rootsOf(load: ModuleLoad): string[] {
  const roots = load.names.filter(isWholeModule).map((name) => name.local);
  const written =
    load.names.length === 0 && !Node.isImportDeclaration(load.at)
      ? [load.at.getText()]
      : [];
  return [...new Set([...roots, ...written])].flatMap((root) => [
    root,
    `${root}.${DEFAULT_IMPORT_NAME}`,
  ]);
}

export { resolveImportedLocalName as importedLocalNameOf };
