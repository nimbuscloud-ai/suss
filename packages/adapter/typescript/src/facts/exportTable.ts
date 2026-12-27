/**
 * What a file exports under each name, for a reader that finds a unit by
 * its file and export name. An ES module's names come from the rules as
 * they are. A CommonJS file can also hand out one object, so its table
 * has that object's members, and the object itself as `default`, which is
 * what `import x from` gives for it.
 *
 * A name leads to its declaration, through a `require` too, since that is
 * what `export { handler }` gives.
 */

import { Node } from "ts-morph";

import { WHOLE_EXPORT_NAME } from "@suss/resolution";

import { sourceFileFor } from "../bootstrap/sourceFileLookup.js";
import {
  objectLiteralOf,
  propertyNameOf,
  propertyValueOf,
} from "../discovery/resolveValue.js";
import { peelValue } from "../walk/unwrap.js";
import { isWrittenAgain } from "./assignments.js";
import {
  commonJsMergesOf,
  declarationsAt,
  isObjectAssign,
} from "./commonJs.js";
import { requiredProjectFile } from "./extract.js";
import { isModuleItself, loadedFileOf, loadsBehind } from "./moduleLoads.js";

import type { SourceFile } from "ts-morph";
import type { ResolutionStore } from "./store.js";

export type ExportTable = Map<string, Node[]>;

interface TableRun {
  readonly store: ResolutionStore;
  /** The names the rules find a file exports, `export=` among them. */
  readonly stated: (sourceFile: SourceFile) => ExportTable;
  /** A file's table goes in before it's filled, so two files that require each other end. */
  readonly tables: Map<string, ExportTable>;
}

export function exportTableOf(
  sourceFile: SourceFile,
  run: Omit<TableRun, "tables">,
): ExportTable {
  return tableOf(sourceFile, { ...run, tables: new Map() });
}

function tableOf(sourceFile: SourceFile, run: TableRun): ExportTable {
  const filePath = sourceFile.getFilePath();
  const known = run.tables.get(filePath);
  if (known !== undefined) {
    return known;
  }

  const table: ExportTable = new Map();
  run.tables.set(filePath, table);
  const stated = run.stated(sourceFile);
  const [whole, ...others] = stated.get(WHOLE_EXPORT_NAME) ?? [];
  const merges = commonJsMergesOf(sourceFile);
  for (const [name, values] of stated) {
    if (name !== WHOLE_EXPORT_NAME) {
      table.set(name, distinct(values.flatMap((one) => valuesAt(one, run))));
    }
  }
  const members = [
    ...(whole === undefined || others.length > 0 ? [] : membersOf(whole, run)),
    ...merges.flatMap((merged) => membersOf(merged, run)),
  ];
  for (const [name, values] of new Map(members)) {
    if (!stated.has(name)) {
      table.set(name, values);
    }
  }
  // `export *` passes on the members of a CommonJS file and not the file.
  if (
    whole !== undefined &&
    others.length === 0 &&
    !table.has("default") &&
    whole.getSourceFile() === sourceFile
  ) {
    table.set("default", valuesAt(whole, run));
  }
  return table;
}

/** The names an object hands out, in order, so a name written twice ends with the last. */
function membersOf(
  value: Node,
  run: TableRun,
  within: ReadonlySet<Node> = new Set(),
): [string, Node[]][] {
  const written = Node.isExpression(value) ? peelValue(value) : value;
  if (isObjectAssign(written)) {
    return written
      .getArguments()
      .flatMap((argument) => membersOf(argument, run, within));
  }
  const required = fileRequiredAs(written);
  if (required !== null) {
    return [...tableOf(required, run)];
  }
  const object = objectLiteralOf(written, run.store);
  if (object === null || within.has(object)) {
    return [];
  }

  const inside = new Set(within).add(object);
  return object.getProperties().flatMap((property): [string, Node[]][] => {
    if (Node.isSpreadAssignment(property)) {
      return membersOf(property.getExpression(), run, inside);
    }
    const name = propertyNameOf(property);
    return name === null
      ? []
      : [[name, valuesAt(propertyValueOf(property) ?? property, run)]];
  });
}

/** The project file a value is all of: `require("./lib")`, or a name for that. */
function fileRequiredAs(value: Node): SourceFile | null {
  const required = requiredProjectFile(value);
  if (required !== null) {
    return sourceFileFor(value.getProject(), required) ?? null;
  }
  const [bound] = declarationsOf(value).flatMap(loadsBehind);
  return bound !== undefined && isModuleItself(bound.name.canonical)
    ? (loadedFileOf(bound.load) ?? null)
    : null;
}

/** The declarations behind an exported value, or the value when it isn't a name for one. */
function valuesAt(value: Node, run: TableRun): Node[] {
  const written = Node.isExpression(value) ? peelValue(value) : value;
  const required = fileRequiredAs(written);
  if (required !== null) {
    return tableOf(required, run).get("default") ?? [value];
  }
  if (Node.isPropertyAccessExpression(written)) {
    const file = fileRequiredAs(written.getExpression());
    return file === null
      ? [value]
      : (tableOf(file, run).get(written.getName()) ?? [value]);
  }
  const behind = declarationsOf(written).flatMap((declaration) => {
    const [bound] = loadsBehind(declaration);
    const file = bound === undefined ? undefined : loadedFileOf(bound.load);
    if (bound !== undefined && file !== undefined) {
      return tableOf(file, run).get(bound.name.canonical) ?? [];
    }
    // The value a name has when the file is loaded depends on the write.
    return Node.isVariableDeclaration(declaration) &&
      isWrittenAgain(declaration)
      ? []
      : [declaration];
  });
  return behind.length > 0 ? behind : [value];
}

function declarationsOf(value: Node): readonly Node[] {
  if (!Node.isIdentifier(value)) {
    return [];
  }
  const parent = value.getParent();
  return Node.isShorthandPropertyAssignment(parent)
    ? (parent.getValueSymbol()?.getDeclarations() ?? [])
    : declarationsAt(value);
}

function distinct(values: readonly Node[]): Node[] {
  return [...new Set(values)];
}
