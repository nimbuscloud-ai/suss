/**
 * The evaluator for code that lists a folder or a package and imports what
 * is in it. It reads the same syntax as the one every other value goes
 * through, with the rows of `folderRows` in front, and it knows where a file
 * and a module are on disk.
 *
 * Without a context it reads one file by its syntax. What a loop imports is
 * stated as a fact, so it's read before there is any fact to ask about. A
 * name from another file is then unread, unless it is a module.
 */

import fs from "node:fs";
import path from "node:path";

import { folderFilesFrom } from "@suss/recognize/ops";
import {
  Evaluator,
  type Expression,
  siteOfItsCalls,
  type Value,
} from "@suss/values";

import { children, field } from "../ast.js";
import { resolveModule } from "../moduleResolver.js";
import { resolveName, scopeAt } from "../scope.js";
import {
  folderRows,
  MODULE_WORDS,
  moduleText,
  OPERATOR_READS,
} from "./folderRows.js";
import {
  comprehensionAt,
  namesIn,
  partOfPatternAt,
  STARRED,
  sliceEnds,
  UNKNOWN_PART,
} from "./loopScopes.js";
import { peelValue, placeholderName, pythonLowering } from "./lowering.js";
import {
  COMPREHENSION,
  ITEM_AT,
  itemAt,
  SLICE,
  SLICE_FROM,
  SLICE_TO,
} from "./nameRows.js";
import { originOf } from "./origin.js";
import { pythonRows } from "./rows.js";

import type { FolderEntry } from "@suss/extractor";
import type { FolderFiles } from "@suss/recognize/ops";
import type {
  FunctionShape,
  GivenValues,
  Origin,
  Statement,
} from "@suss/values";
import type { PyNode } from "../parser.js";
import type { ModuleBinding } from "../scope.js";
import type { EvaluationContext } from "./lowering.js";

/** One file as the evaluator needs it. */
export interface FolderCode {
  readonly file: string;
  readonly root: PyNode;
  readonly module: ModuleBinding;
}

/** The Python files of a run, and the folders an import starts at. */
export interface RunFolders {
  readonly files: FolderFiles;
  readonly roots: readonly string[];
}

export type ValueReader = (node: PyNode, given: GivenValues<PyNode>) => Value;

/**
 * The folders of a run, read off the files the run has. An added file is a
 * change to the run by itself, so a listing leaves nothing to note for the
 * cache.
 */
export function runFoldersOf(
  runFiles: readonly string[],
  { root, roots }: { root: string; roots: readonly string[] },
): RunFolders {
  let byFolder: ReadonlyMap<string, FolderEntry[]> | undefined;
  const list = (glob: string): FolderEntry[] => {
    const folder = path.dirname(glob);
    if (path.basename(glob) === "**") {
      return runFiles
        .filter((file) => file.startsWith(folder + path.sep))
        .map((file) => ({ path: file, isDirectory: false }));
    }
    byFolder ??= entriesByFolder(runFiles);
    return byFolder.get(folder) ?? [];
  };
  const listUpTo = (glob: string, most: number): FolderEntry[] | null => {
    const entries = list(glob);
    return entries.length > most ? null : entries;
  };
  return { files: folderFilesFrom({ root, reads: { listUpTo } }), roots };
}

/** Each folder that has a file of the run in it or below it, with what is directly in it. */
function entriesByFolder(
  runFiles: readonly string[],
): ReadonlyMap<string, FolderEntry[]> {
  const byFolder = new Map<string, FolderEntry[]>();
  const add = (entry: FolderEntry): void => {
    const folder = path.dirname(entry.path);
    const known = byFolder.get(folder);
    if (known !== undefined) {
      known.push(entry);
      return;
    }

    byFolder.set(folder, [entry]);
    if (path.dirname(folder) !== folder) {
      add({ path: folder, isDirectory: true });
    }
  };
  for (const file of runFiles) {
    add({ path: file, isDirectory: false });
  }
  return byFolder;
}

/** The evaluator for one file. With a context it also follows a name into another file. */
export function folderReaderFor(
  code: FolderCode,
  { files, roots }: RunFolders,
  context: EvaluationContext | null,
): ValueReader {
  const rows = [
    ...folderRows({
      files,
      own: code.file,
      onDisk: (written) => onDisk(written, roots, code.file),
      fileOf: (dotted) =>
        projectFile(
          resolveModule(code.file, absolute(dotted), { roots: [...roots] }),
        ),
      nameOf: (file) => dottedNameOf(file, roots),
    }),
    ...pythonRows,
  ];
  const lowering = pythonLowering({
    context,
    originOf: (callee) => originOf(callee, code.module),
    rows,
  });
  const functionOf = (node: PyNode) =>
    partOfComprehension(node) ?? lowering.functionOf(node);
  const evaluator = new Evaluator({
    ...lowering,
    expression: (node) =>
      folderExpression(node, code, roots) ?? lowering.expression(node),
    statement: (node) => takingApart(node) ?? lowering.statement(node),
    callable: (node) => functionCalledIn(node, code) ?? lowering.callable(node),
    siteOf: (node) => {
      const site = lowering.siteOf(node);
      return site !== null && node.type === "function_definition"
        ? siteOfItsCalls(site, functionOf(site.root))
        : site;
    },
    functionOf,
  });
  // The evaluator remembers what it read only when nothing is given.
  return (node, given) =>
    evaluator.evaluate(
      node,
      given.size === 0 ? {} : { given, givenForOneRun: true },
    );
}

function absolute(dotted: string): { module: string; relativeLevel: number } {
  return { module: dotted, relativeLevel: 0 };
}

function projectFile(found: ReturnType<typeof resolveModule>): string | null {
  return found.status === "resolved" ? found.file : null;
}

/** A relative path starts where the program does, which is one of the folders an import starts at. */
function onDisk(
  written: string,
  roots: readonly string[],
  own: string,
): string {
  const places = [...roots, path.dirname(own)].map((from) =>
    path.resolve(from, written),
  );
  return places.find((one) => fs.existsSync(one)) ?? places[0] ?? written;
}

/** The dotted name of a project file, from the nearest folder that an import starts at. */
function dottedNameOf(file: string, roots: readonly string[]): string {
  const [nearest = path.dirname(file)] = roots
    .filter((root) => file.startsWith(root + path.sep))
    .sort((a, b) => b.length - a.length);
  return path
    .relative(nearest, file)
    .replace(/(?:^|\/)__init__\.py$|\.py$/, "")
    .replaceAll("/", ".");
}

type Lowered = Expression<PyNode> | null;

/** How an expression reads where code lists a folder, or null when it reads as it does anywhere. */
function folderExpression(
  node: PyNode,
  code: FolderCode,
  roots: readonly string[],
): Lowered {
  const written = peelValue(node);
  const file = importedModule(written, code, roots);
  if (file !== null) {
    return { kind: "literal", value: moduleText(file) };
  }
  return EXPRESSIONS[written.type]?.(written, code) ?? null;
}

/** The expressions these rows read in a way of their own, by the type of the node. */
const EXPRESSIONS: Readonly<
  Record<string, (node: PyNode, code: FolderCode) => Lowered>
> = {
  identifier: (node, code) => ownWord(node, code) ?? partOfPattern(node),
  attribute: attributeRead,
  subscript: partTaken,
  unary_operator: negativeNumber,
  comparison_operator: runAsProgram,
  for_in_clause: (node) => ({ kind: "function", node }),
  if_clause: (node) => ({ kind: "function", node }),
  list_comprehension: eachMade,
  set_comprehension: eachMade,
  generator_expression: eachMade,
};

/** `__path__` and the other names a module has without writing them. */
function ownWord(node: PyNode, { module }: FolderCode): Lowered {
  const isOwn =
    MODULE_WORDS.has(node.text) &&
    resolveName(scopeAt(node, module), node.text) === null;
  return isOwn ? { kind: "operator", operator: node.text, operands: [] } : null;
}

function attributeRead(node: PyNode, code: FolderCode): Lowered {
  const object = field(node, "object");
  const name = field(node, "attribute")?.text ?? "";
  if (object !== null && OPERATOR_READS.has(name)) {
    return { kind: "operator", operator: name, operands: [object] };
  }

  const origin = name === "sep" ? originOf(node, code.module) : null;
  return origin?.module === "os" || origin?.module === "os.path"
    ? { kind: "literal", value: path.sep }
    : null;
}

/** `name[0]` and `name[:-3]`. */
function partTaken(node: PyNode): Lowered {
  const of = field(node, "value");
  const position = field(node, "subscript");
  if (of === null || position === null) {
    return null;
  }

  if (position.type !== "slice") {
    return position.type === "integer" || position.type === "unary_operator"
      ? { kind: "operator", operator: ITEM_AT, operands: [of, position] }
      : null;
  }
  const ends = sliceEnds(position);
  return ends === null ? null : sliceTaken(of, ends);
}

function sliceTaken(
  of: PyNode,
  { start, end }: { start: PyNode | null; end: PyNode | null },
): Lowered {
  if (start !== null && end !== null) {
    return { kind: "operator", operator: SLICE, operands: [of, start, end] };
  }

  if (start !== null) {
    return { kind: "operator", operator: SLICE_FROM, operands: [of, start] };
  }

  return end === null
    ? null
    : { kind: "operator", operator: SLICE_TO, operands: [of, end] };
}

function negativeNumber(node: PyNode): Lowered {
  const value = Number(node.text.replace(/\s/g, ""));
  return node.text.startsWith("-") && Number.isFinite(value)
    ? { kind: "literal", value }
    : null;
}

/** `__name__ == "__main__"` is true for the file Python starts with, and only the deployment knows which file that is. */
function runAsProgram(node: PyNode): Lowered {
  return /["']__main__["']/.test(node.text) ? { kind: "opaque" } : null;
}

function eachMade(node: PyNode): Lowered {
  const comprehension = comprehensionAt(node);
  if (comprehension === null) {
    return null;
  }

  const { over, each, conditions } = comprehension;
  const origin: Origin = COMPREHENSION;
  return {
    kind: "call",
    callee: { receiver: null, name: origin.name, origin: () => origin },
    args: [over, each, ...conditions].map((one) => ({
      kind: "value",
      node: one,
    })),
    constructs: false,
  };
}

/** The item a comprehension makes, and each of its conditions, as a function of the names it loops with. */
function partOfComprehension(node: PyNode): FunctionShape<PyNode> | null {
  const { parent } = node;
  const comprehension =
    parent !== null && /^(?:for_in|if)_clause$/.test(node.type)
      ? comprehensionAt(parent)
      : null;
  const body =
    node.type === "for_in_clause" ? comprehension?.made : children(node)[0];
  const names = comprehension === null ? [] : namesIn(comprehension.names);
  return comprehension === null ||
    body === undefined ||
    names.some(({ path: at }) => at.includes(UNKNOWN_PART))
    ? null
    : {
        parameters: names.map(({ name, path: at }) => ({
          name: name.text,
          default: null,
          position: 0,
          ...(at.length === 0 ? {} : { path: at }),
        })),
        body: { expression: body },
      };
}

/** `name, ending = os.path.splitext(file)` gives each name the part it takes. */
function takingApart(node: PyNode): Statement<PyNode> | null {
  if (node.type === "with_statement") {
    const names = targetsOf(node);
    return {
      kind: "block",
      body: [...names, ...children(field(node, "body"))],
    };
  }

  if (node.type === "as_pattern") {
    const [value] = children(node);
    const name = asName(node);
    return value === undefined || name === null
      ? null
      : { kind: "declare", bindings: [{ name: name.text, value }] };
  }

  const [assignment] = children(node);
  const target =
    node.type === "expression_statement" && assignment?.type === "assignment"
      ? field(assignment, "left")
      : null;
  return target === null || target.type === "identifier"
    ? null
    : declaredParts(target);
}

function declaredParts(target: PyNode): Statement<PyNode> | null {
  const names = namesIn(target);
  return names.length === 0
    ? null
    : {
        kind: "declare",
        bindings: names.map(({ name }) => ({ name: name.text, value: name })),
      };
}

/** Each `open(path) as file` of a `with`. */
function targetsOf(statement: PyNode): PyNode[] {
  return children(statement)
    .filter((one) => one.type === "with_clause")
    .flatMap((clause) => children(clause))
    .flatMap((item) => children(item))
    .filter((one) => one.type === "as_pattern");
}

function asName(pattern: PyNode): PyNode | null {
  const target = children(pattern).at(-1);
  const name =
    target?.type === "as_pattern_target" ? children(target)[0] : null;
  return name?.type === "identifier" ? name : null;
}

/** The part of a value that a name in the target of an assignment takes. */
function partOfPattern(name: PyNode): Lowered {
  const part = name.parent?.type === STARRED ? name.parent : name;
  const pattern = part.parent;
  const assignment = pattern?.parent;
  if (
    pattern === null ||
    assignment?.type !== "assignment" ||
    field(assignment, "left")?.id !== pattern.id
  ) {
    return null;
  }

  const value = field(assignment, "right");
  const at = children(pattern).findIndex((one) => one.id === part.id);
  if (partOfPatternAt(pattern, at) === UNKNOWN_PART) {
    return { kind: "opaque" };
  }
  return value === null
    ? null
    : { kind: "operator", operator: itemAt(at), operands: [value] };
}

/** The project's module that an import gives a name, or null for any other expression. */
function importedModule(
  node: PyNode,
  { file, module }: FolderCode,
  roots: readonly string[],
): string | null {
  const names: string[] = [];
  let root = node;
  while (root.type === "attribute") {
    names.unshift(field(root, "attribute")?.text ?? "");
    root = peelValue(field(root, "object") ?? root);
  }
  const binding =
    root.type === "identifier"
      ? resolveName(scopeAt(root, module), root.text)
      : null;
  if (binding?.kind !== "import" && binding?.kind !== "importFrom") {
    return null;
  }

  const imported =
    binding.kind === "importFrom"
      ? [binding.module, binding.importedName]
      : [binding.bindsWholeModule ? binding.module : binding.localName];
  const dotted = [...imported, ...names].filter((one) => one !== "").join(".");
  return projectFile(
    resolveModule(
      file,
      { module: dotted, relativeLevel: binding.relativeLevel },
      { roots: [...roots] },
    ),
  );
}

/** The function of this file that a call calls, or null for any other. */
function functionCalledIn(node: PyNode, { module }: FolderCode): PyNode | null {
  const call = peelValue(node);
  const callee = call.type === "call" ? field(call, "function") : null;
  const binding =
    callee?.type === "identifier"
      ? resolveName(scopeAt(callee, module), placeholderName(callee))
      : null;
  return binding?.kind === "functionDef" ? binding.node : null;
}
