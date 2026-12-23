/**
 * callersBesideFacts.ts: whose callers the cache says an edit changed,
 * and every fact a file states.
 *
 * Only a test uses this. The rules find callers from facts, and the cache
 * compares a hash of the statements instead, because that costs less. The
 * test edits a file and checks that the cache notices when the facts that
 * lead from an import change.
 */

import { Node } from "ts-morph";

import { Database } from "@suss/datalog";

import { programImportsOf } from "../bootstrap/programImports.js";
import {
  createNodeTable,
  emitAskedValue,
  emitClassFacts,
  extractCallFacts,
  extractFileFacts,
} from "../facts/extract.js";
import { stateElementsWritten } from "../facts/jsxWrites.js";
import {
  changedCallersOf,
  type StoredUses,
  usesToStore,
} from "./changedCallers.js";

import type { RootRecord } from "@suss/extractor";
import type { Project, SourceFile } from "ts-morph";

/** What the cache keeps about the imports of each file. */
export type StoredCallers = Map<string, RootRecord<StoredUses>>;

export function storedCallersOf(project: Project): StoredCallers {
  return new Map(
    project.getSourceFiles().map((sourceFile) => {
      const filePath: string = sourceFile.getFilePath();
      const imports = [...programImportsOf(project, filePath).files];
      const uses = usesToStore(project, filePath, imports, null);
      const record = {
        path: filePath,
        cacheable: true,
        deps: [],
        claims: [],
        packs: [],
        imports,
        meta: { uses },
      };
      return [filePath, record];
    }),
  );
}

/** The files whose callers changed, now that `filePath` has been edited in the project. */
export function callersChangedBy(
  project: Project,
  before: StoredCallers,
  filePath: string,
): ReadonlySet<string> {
  const edited = new Set([filePath]);
  return changedCallersOf(
    {
      added: new Set(),
      changed: edited,
      removed: new Set(),
      roots: before,
    },
    project,
    edited,
  );
}

export interface StatedFact {
  readonly relation: string;
  readonly row: readonly string[];
}

/**
 * Every fact a run could state about a file. Some are only stated when a
 * question asks for a value. Any value can be asked for, so they are all
 * stated here.
 */
export function factsStatedIn(sourceFile: SourceFile): StatedFact[] {
  const db = new Database();
  const table = createNodeTable();
  extractFileFacts(db, table, sourceFile);
  extractCallFacts(db, table, sourceFile);
  stateElementsWritten(db, table, sourceFile);
  sourceFile.forEachDescendant((node) => {
    if (Node.isClassDeclaration(node)) {
      emitClassFacts(db, table, node);
    }
    if (!isOnlyAName(node)) {
      emitAskedValue(db, table, node);
    }
  });
  return [...db.relations].flatMap(({ name }) =>
    db
      .facts(name)
      .map((row) => ({ relation: name, row: row.map((one) => `${one}`) })),
  );
}

/** The `path` in `options.path` or in `const path = 1`, where nothing reads a value. */
function isOnlyAName(node: Node): boolean {
  const parent = node.getParent();
  return (
    Node.isIdentifier(node) &&
    parent !== undefined &&
    Node.hasName(parent) &&
    !Node.isShorthandPropertyAssignment(parent) &&
    parent.getNameNode() === node
  );
}
