/**
 * Where an imported name is defined, when the project defines it.
 *
 * The binder resolves a name inside one file only, so `item_in: ItemCreate`
 * with `ItemCreate` imported from a models module comes back as an import
 * binding and nothing more. This asks the resolution rules where the name
 * came from, through any re-exports on the way, and returns the class or
 * the assigned value the defining file binds it to, along with that file's
 * scopes so the definition can be read in the scope it is written in. For
 * a name the project only re-exports, it gives the module outside the
 * project that defines it.
 */

import { isObserved, noteKeyRead } from "@suss/resolution";

import { originsOf } from "./facts/resolve.js";
import { moduleScopeOf } from "./scope.js";

import type { Database } from "@suss/datalog";
import type { BoundPythonFile } from "./boundFiles.js";
import type { SubjectOrigin } from "./facts/resolve.js";
import type { PyNode } from "./parser.js";
import type { Binding, Scope } from "./scope.js";

export interface ImportedDefinition {
  /** The class_definition, or the value an assignment gave the name. */
  node: PyNode;
  /** The file the definition is written in. */
  file: string;
  /** The module scope of the file the definition is written in. */
  moduleScope: Scope;
  /** The scopes of that file, keyed by the node that opens each one. */
  scopeFor: Map<number, Scope>;
}

/** `scope` is where the name is read. The facts key an import on the file that reads it. */
export interface ImportedDefinitionLookup {
  (scope: Scope, name: string): ImportedDefinition | null;
  /**
   * Where an imported name comes from when no project file defines it,
   * past any project module that re-exports it, so a `StrEnum` imported
   * through a compatibility module is still `enum.StrEnum`. Null when the
   * project defines the name or the facts do not say.
   */
  outsideOrigin?: (scope: Scope, name: string) => SubjectOrigin | null;
}

export function importedDefinitionLookup(
  db: Database,
  files: readonly BoundPythonFile[],
): ImportedDefinitionLookup {
  const fileOfModuleScope = new Map<number, string>();
  const byFile = new Map<string, BoundPythonFile>();
  for (const file of files) {
    fileOfModuleScope.set(file.module.moduleScope.node.id, file.file);
    byFile.set(file.file, file);
  }
  const found = new Map<string, readonly SubjectOrigin[]>();
  const originsAt = (scope: Scope, name: string): SubjectOrigin[] | null => {
    const fromFile = fileOfModuleScope.get(moduleScopeOf(scope).node.id);
    if (fromFile === undefined) {
      return null;
    }
    const key = `${fromFile}#${name}`;
    const known = found.get(key);
    if (known === undefined || isObserved(db)) {
      // Asked again when observed, so whoever asks second is charged for the question too.
      const origins = originsOf(db, key);
      found.set(key, origins);
      return origins;
    }
    return [...known];
  };

  const lookup: ImportedDefinitionLookup = (scope, name) => {
    const origins = originsAt(scope, name);
    const definition =
      origins === null ? null : definitionAmong(origins, byFile);
    if (definition !== null) {
      // The caller reads the definition's syntax in the file that writes it.
      noteKeyRead(db, definition.file);
    }
    return definition;
  };
  lookup.outsideOrigin = (scope, name) => {
    const origins = originsAt(scope, name);
    if (origins === null || definitionAmong(origins, byFile) !== null) {
      return null;
    }
    // The origins run from the import outward, so the last is where the chain ends.
    const last = origins.at(-1);
    return last === undefined || byFile.has(last.module) ? null : last;
  };
  return lookup;
}

/** The first origin that is a project file binding the name to a class or a value of its own. */
function definitionAmong(
  origins: readonly { module: string; name: string }[],
  byFile: ReadonlyMap<string, BoundPythonFile>,
): ImportedDefinition | null {
  for (const origin of origins) {
    const file = byFile.get(origin.module);
    const binding = file?.module.moduleScope.bindings.get(origin.name);
    if (file === undefined || binding === undefined) {
      continue;
    }
    const node = definedNodeOf(binding);
    if (node !== null) {
      return {
        node,
        file: file.file,
        moduleScope: file.module.moduleScope,
        scopeFor: file.module.scopeFor,
      };
    }
  }
  return null;
}

function definedNodeOf(binding: Binding): PyNode | null {
  if (binding.kind === "classDef") {
    return binding.node;
  }
  if (binding.kind === "assignment") {
    return binding.value;
  }
  return null;
}
