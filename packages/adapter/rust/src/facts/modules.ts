/**
 * Reads a Rust project's files through its crates' module trees and
 * states the facts about every name they declare and read, and about
 * their expressions, macro calls and attributes.
 *
 * Each file is parsed once, while the module trees are read, and the
 * facts are stated from those trees. A file that cannot be read or
 * parsed is listed as unread with the reason, and the rest are still
 * read. A file no `mod` reaches is not part of any crate, so it gets no
 * facts. A type's methods can be in any file of its crate, so they are
 * stated once every file is walked.
 */

import {
  identifierName,
  readModules,
  testCodeIn,
  usePathsOf,
} from "../modules.js";
import { parseRust } from "../parser.js";
import { emitCallbackElements, emitLoopElements } from "./elements.js";
import {
  emitAssignment,
  emitClosure,
  emitConstant,
  emitEnum,
  emitFunction,
  emitImpl,
  emitLet,
  emitLetCondition,
  emitMatch,
  emitMod,
  emitModuleItems,
  emitStruct,
  emitTrait,
  emitTypeAlias,
  emitUse,
  ImplBlocks,
} from "./items.js";
import { fileLine, nodeKey, valueKeyOf } from "./keys.js";
import { emitExpressionFacts } from "./macros.js";
import { FileMacroTargets, ProjectMacros } from "./macroTargets.js";
import {
  emitNameRead,
  emitPathRead,
  isPathSegment,
  LocalWrites,
  PathResolver,
  Places,
  readRole,
} from "./names.js";
import { emitStore, FieldWrites } from "./stores.js";

import type { Database } from "@suss/datalog";
import type { MacroDeclaration } from "../macros/forms.js";
import type { ProjectModules, UnreadFile } from "../modules.js";
import type { RustNode, RustTree } from "../parser.js";
import type { RustProject } from "../project.js";
import type {
  NameRead,
  ReadOutcome,
  RustFactContext,
  RustParsedFile,
} from "./names.js";
import type { MacroRead } from "./values.js";

export interface RustFilesRead {
  readonly modules: ProjectModules;
  readonly files: readonly RustParsedFile[];
  readonly unread: readonly UnreadFile[];
}

export type RustParse = (source: string, file: string) => Promise<RustTree>;

/**
 * Reads every crate's module tree and keeps each file's tree. `parse` is
 * for a test that needs a parse to fail.
 */
export async function readRustFiles(
  project: RustProject,
  parse: RustParse = parseRust,
): Promise<RustFilesRead> {
  const trees = new Map<string, RustTree>();
  const modules = await readModules(project, {
    parse: async (source, file) => {
      const tree = await parse(source, file);
      trees.set(file, tree);
      return tree;
    },
  });
  const testCode = testCodeIn(project, modules);
  const files = [...modules.modulesByFile].flatMap(([path, inFile]) => {
    const tree = trees.get(path);
    return tree === undefined
      ? []
      : [
          {
            path,
            root: tree.rootNode,
            testCode: testCode.get(path) ?? null,
            modules: inFile.filter((module) => !module.inline),
          },
        ];
  });
  return { modules, files, unread: modules.unread };
}

export type Visitor = (ctx: RustFactContext, node: RustNode) => void;

/** The node types a walk does not go into: attributes, a macro's tokens, and what a `use` or a comment spells. */
const SKIPPED: ReadonlySet<string> = new Set([
  "attribute_item",
  "inner_attribute_item",
  "token_tree",
  "macro_definition",
  "use_declaration",
  "visibility_modifier",
  "line_comment",
  "block_comment",
]);

const TYPE_READS: ReadonlySet<string> = new Set([
  "type_identifier",
  "scoped_type_identifier",
]);

function positionOf(node: RustNode, pattern: boolean): NameRead["position"] {
  if (TYPE_READS.has(node.type)) {
    return "type";
  }
  return pattern ? "pattern" : "expression";
}

function record(
  ctx: RustFactContext,
  node: RustNode,
  outcomes: readonly ReadOutcome[],
  pattern: boolean,
): void {
  ctx.reads?.push({
    key: nodeKey(ctx.file.path, node),
    file: ctx.file.path,
    line: fileLine(node),
    text: node.text,
    position: positionOf(node, pattern),
    outcomes,
    inTests: ctx.places.inTests(node),
  });
}

/** Parents whose name is always a binding, whatever an item of the name is. */
const BINDING_PARENTS: ReadonlySet<string> = new Set([
  "mut_pattern",
  "ref_pattern",
  "captured_pattern",
  "closure_parameters",
]);

/** A name on its own: a read, or in a pattern, a read of a constant or a variant. */
function visitName(ctx: RustFactContext, node: RustNode): void {
  // A `_` type, as in `Vec<_>`, is one the compiler works out, and names nothing.
  if (node.text === "_" || isPathSegment(node)) {
    return;
  }
  const role = readRole(node);
  if (role === "other") {
    return;
  }
  const pattern = role === "pattern";
  if (
    pattern &&
    (BINDING_PARENTS.has(node.parent?.type ?? "") ||
      !ctx.places.patternReads(ctx, node))
  ) {
    return;
  }
  const name = node.text.replace(/^r#/, "");
  record(ctx, node, emitNameRead(ctx, node, name), pattern);
}

/** A path at its top, such as `crate::db::find` or `Action::Run`. */
function visitPath(ctx: RustFactContext, node: RustNode): void {
  if (isPathSegment(node)) {
    return;
  }
  const role = readRole(node);
  if (role !== "other") {
    record(ctx, node, emitPathRead(ctx, node), role === "pattern");
  }
}

/** `x.f` reads f off whatever x is, so `self.find` reads the method off the type `self` is. */
function emitField(ctx: RustFactContext, node: RustNode): void {
  const value = node.childForFieldName("value");
  const field = node.childForFieldName("field");
  if (value !== null && field !== null) {
    ctx.db.add("readsProperty", [
      nodeKey(ctx.file.path, node),
      valueKeyOf(ctx.file.path, value),
      identifierName(field.text),
    ]);
  }
}

/** A closure's parameters, and the element it is given when an iterator calls it with each one. */
function visitClosure(ctx: RustFactContext, closure: RustNode): void {
  emitClosure(ctx, closure);
  emitCallbackElements(ctx, closure);
}

/** `x = v` writes the local x, and `x.f = v` and `xs[i] = v` write a field or an entry. */
function visitAssignment(ctx: RustFactContext, assignment: RustNode): void {
  emitAssignment(ctx, assignment);
  emitStore(ctx, assignment);
}

function emitUses(ctx: RustFactContext, declaration: RustNode): void {
  for (const use of usePathsOf(declaration)) {
    emitUse(ctx, declaration, use);
  }
}

/** What the walk of a file states at each kind of node. */
export const NAME_VISITORS: Readonly<Record<string, Visitor>> = {
  identifier: visitName,
  type_identifier: visitName,
  self: visitName,
  scoped_identifier: visitPath,
  scoped_type_identifier: visitPath,
  field_expression: emitField,
  use_declaration: emitUses,
  mod_item: emitMod,
  function_item: emitFunction,
  function_signature_item: emitFunction,
  closure_expression: visitClosure,
  for_expression: emitLoopElements,
  struct_item: emitStruct,
  union_item: emitStruct,
  enum_item: emitEnum,
  trait_item: emitTrait,
  impl_item: emitImpl,
  const_item: emitConstant,
  static_item: emitConstant,
  type_item: emitTypeAlias,
  let_declaration: emitLet,
  assignment_expression: visitAssignment,
  compound_assignment_expr: visitAssignment,
  match_expression: emitMatch,
  let_condition: emitLetCondition,
};

/**
 * States the facts about every name declared or read under `root`, in
 * source order. It is the walk of a whole file, and of a tree re-parsed
 * from a macro's tokens, whose reads climb out to the code around the
 * macro. A caller with more to state passes its own visitors.
 */
export function emitNameFactsIn(
  ctx: RustFactContext,
  root: RustNode,
  visitors: Readonly<Record<string, Visitor>> = NAME_VISITORS,
): void {
  const stack: RustNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    visitors[node.type]?.(ctx, node);
    if (SKIPPED.has(node.type)) {
      continue;
    }
    const children = node.namedChildren;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined) {
        stack.push(child);
      }
    }
  }
}

export interface RustFacts {
  /** Each read of a name, when the caller asked for them. */
  readonly reads: readonly NameRead[];
  /** The key of each impl block of a type, by the type's key. */
  readonly implBlocks: ReadonlyMap<string, readonly string[]>;
  /** Each macro call and attribute, and the form it was read in or why it was left unread. */
  readonly macros: readonly MacroRead[];
}

export interface RustFactOptions {
  /** Keep a record of each read and what it came to, for a measure or a report. */
  readonly recordReads?: boolean;
  /** The visitors of each file's walk, for a caller with more to state. */
  readonly visitors?: Readonly<Record<string, Visitor>>;
  /** The macros the packs say how to read. */
  readonly macros?: readonly MacroDeclaration[];
}

/**
 * States the facts about every file read: its names, then its expressions,
 * macro calls and attributes, then the names in each macro's tokens that
 * were parsed again. The writes to a local are settled once its file is
 * walked, and a type's methods once every file is.
 */
export function emitRustFacts(
  db: Database,
  project: RustProject,
  read: RustFilesRead,
  options: RustFactOptions = {},
): RustFacts {
  const paths = new PathResolver(project, read.modules);
  const impls = new ImplBlocks();
  const reads: NameRead[] | null = options.recordReads === true ? [] : null;
  const macros: MacroRead[] = [];
  const ownMacros = new ProjectMacros(read.modules);
  for (const file of read.files) {
    for (const module of read.modules.modulesByFile.get(file.path) ?? []) {
      emitModuleItems(db, module, file.testCode !== null);
    }
    const ctx: RustFactContext = {
      db,
      file,
      paths,
      writes: new LocalWrites(),
      stores: new FieldWrites(),
      places: new Places(file),
      impls,
      reads,
    };
    emitNameFactsIn(ctx, file.root, options.visitors);
    const expressions = emitExpressionFacts({
      db,
      path: file.path,
      root: file.root,
      inTests: file.testCode !== null,
      macros: options.macros ?? [],
      macroTargets: new FileMacroTargets(ownMacros, ctx),
    });
    for (const node of expressions.reparsed) {
      emitNameFactsIn(ctx, node, options.visitors);
    }
    macros.push(...expressions.macros);
    ctx.writes.emit(db);
    ctx.stores.emit(db);
  }
  impls.emit(db);
  return { reads: reads ?? [], implBlocks: impls.byType(), macros };
}
