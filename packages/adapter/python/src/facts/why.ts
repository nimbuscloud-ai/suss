/**
 * The session behind `suss ask why` on a Python project. It finds the
 * expression a question points at by file, line and text, and renders the
 * witness proof of what that expression resolved to through the phrases
 * in `@suss/resolution`.
 *
 * It parses every file under the root and records the same value facts
 * and pack words `extractPythonProject` does, along with a location for
 * every fact key, so each step of a proof can point back at the source. A
 * handle pairs a tree-sitter node with its file, because a node alone
 * does not say which file it was parsed from.
 */

import fs from "node:fs";
import path from "node:path";

import { readTestFilesFrom } from "@suss/behavioral-ir/files";
import { Database } from "@suss/datalog";
import {
  addPackWords,
  explainResolvedKey,
  RESOLUTION_RULES,
} from "@suss/resolution";

import {
  children,
  enclosingFunction,
  field,
  fields,
  isFunction,
  parameterIdentifier,
} from "../ast.js";
import { emitModuleImportFacts } from "../facts.js";
import { parsePythonSync } from "../parser.js";
import { findPythonFiles, packWordsOf } from "../project.js";
import { bindModule } from "../scope.js";
import { pythonSourceRoots } from "../sourceRoots.js";
import { emitStarImportFacts, type StarImporter } from "../starImports.js";
import { runFoldersOf } from "../values/folderEvaluator.js";
import { emitFolderLoadFacts } from "./folderLoads.js";
import { emitValueFacts, keepEveryName, nodeId, readKey } from "./values.js";

import type { ValueLocation, WhyExplained } from "@suss/resolution";
import type { PythonPack } from "../pack.js";
import type { PyNode } from "../parser.js";

export interface PythonWhySessionOptions {
  /** The project root, which paths in every answer come out relative to. */
  dir: string;
  /** Directories an absolute import is resolved against. Read from `dir` when absent, the way `extractPythonProject` reads them. */
  roots?: string[];
  /** Roots the project directory does not show, such as a checked-out submodule. Added after the others. */
  additionalRoots?: string[];
  /** The packs the extraction ran with. A hop only a pack declares, such as `session.get(User, id)` giving back a User, is explained only when that pack is here. */
  packs?: readonly PythonPack[];
}

/** A found node, paired with the file it was parsed from. */
export interface PythonValueHandle {
  file: string;
  node: PyNode;
}

interface Located {
  file: string;
  node: PyNode;
}

const IMPORT_TYPES = new Set(["import_statement", "import_from_statement"]);

/**
 * The local name an import statement binds, and where it is written: the
 * alias in `import x as y`, the bare name otherwise. This follows the
 * binder only as far as locating the name, and skips the module path and
 * relative level the binder also records.
 */
function indexImportNames(
  file: string,
  stmt: PyNode,
  locations: Map<string, Located>,
): void {
  for (const nameNode of fields(stmt, "name")) {
    if (nameNode.type === "aliased_import") {
      const alias = field(nameNode, "alias");
      if (alias !== null) {
        locations.set(`${file}#${alias.text}`, { file, node: alias });
      }
      continue;
    }
    const local =
      nameNode.type === "dotted_name" ? nameNode.namedChild(0) : nameNode;
    if (local !== null) {
      locations.set(`${file}#${local.text}`, { file, node: local });
    }
  }
}

/** The statements that write a local, `x = ...` and `x += ...`. */
const ASSIGNMENT_TYPES = new Set(["assignment", "augmented_assignment"]);

/**
 * Every declaration site in a file, indexed under the key `emitValueFacts`
 * gave it. A function or class is indexed by its node, and a name it
 * declares by that name's identifier, so a proof step that is a bare name
 * can still be located. An assigned name and a parameter are keyed on the
 * function they belong to, the same way the facts key them.
 */
function indexFile(
  file: string,
  root: PyNode,
  locations: Map<string, Located>,
): void {
  const writesName = (name: PyNode): void => {
    locations.set(readKey(file, name, enclosingFunction(name)), {
      file,
      node: name,
    });
  };
  const walk = (node: PyNode): void => {
    locations.set(nodeId(file, node), { file, node });

    if (IMPORT_TYPES.has(node.type)) {
      indexImportNames(file, node, locations);
    }
    if (isFunction(node) || node.type === "class_definition") {
      const name = field(node, "name");
      if (name !== null) {
        locations.set(`${file}#${name.text}`, { file, node: name });
      }
    }
    if (ASSIGNMENT_TYPES.has(node.type)) {
      const left = field(node, "left");
      if (left !== null && left.type === "identifier") {
        writesName(left);
      }
    }
    if (isFunction(node)) {
      const parameters = field(node, "parameters");
      for (const parameter of parameters === null ? [] : children(parameters)) {
        const name = parameterIdentifier(parameter);
        if (name !== null) {
          writesName(name);
        }
      }
    }

    for (const child of children(node)) {
      walk(child);
    }
  };
  walk(root);
}

/** What to call a node in a sentence. */
function displayNameOf(node: PyNode): string {
  if (node.type === "identifier") {
    return node.text;
  }
  if (node.type === "call") {
    const callee = field(node, "function");
    return `${callee?.text ?? "call"}(...)`;
  }
  if (node.type === "function_definition" || node.type === "class_definition") {
    return field(node, "name")?.text ?? node.text;
  }
  const text = node.text.split("\n")[0].trim();
  return text.length > 40 ? `${text.slice(0, 40)}...` : text;
}

function width(node: PyNode): number {
  return node.endIndex - node.startIndex;
}

export class PythonWhySession {
  private readonly root: string;
  private readonly db = new Database();
  private readonly locations = new Map<string, Located>();
  private readonly trees = new Map<string, PyNode>();

  constructor(options: PythonWhySessionOptions) {
    this.root = path.resolve(options.dir);
    // An extract measures from this root too, so both read the same files as tests.
    readTestFilesFrom(this.db, this.root);
    const roots = [
      ...(options.roots ?? pythonSourceRoots(this.root).roots),
      ...(options.additionalRoots ?? []),
    ];

    const modules: StarImporter[] = [];
    const files = findPythonFiles(this.root);
    const folders = runFoldersOf(files, { root: this.root, roots });
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const tree = parsePythonSync(source);
      const root = tree.rootNode;
      keepEveryName(tree);
      this.trees.set(file, root);
      const module = bindModule(root);
      modules.push({ file, module });
      emitModuleImportFacts(this.db, file, module, { roots });
      emitValueFacts(this.db, file, root);
      emitFolderLoadFacts(this.db, { file, root, module }, folders);
      indexFile(file, root, this.locations);
    }
    emitStarImportFacts(this.db, modules, { roots });
    addPackWords(this.db, packWordsOf(options.packs ?? []));
  }

  /**
   * The smallest expression on `line` of `file` whose text is exactly
   * `text`, or null.
   */
  findExpression(
    file: string,
    line: number,
    text: string,
  ): PythonValueHandle | null {
    const root = this.rootOf(file);
    if (root === null) {
      return null;
    }
    let found: PyNode | null = null;
    const visit = (node: PyNode): void => {
      if (node.startPosition.row + 1 === line && node.text === text) {
        if (found === null || width(node) <= width(found)) {
          found = node;
        }
      }
      for (const child of children(node)) {
        visit(child);
      }
    };
    visit(root);
    return found === null ? null : { file: this.pathOf(file), node: found };
  }

  /**
   * The callee of the call written as `calleeText` between `startLine`
   * and `endLine` of `file`, or null.
   */
  findCallee(
    file: string,
    startLine: number,
    endLine: number,
    calleeText: string,
  ): PythonValueHandle | null {
    const root = this.rootOf(file);
    if (root === null) {
      return null;
    }
    let found: PyNode | null = null;
    const visit = (node: PyNode): void => {
      if (node.type === "call") {
        const line = node.startPosition.row + 1;
        const callee = field(node, "function");
        if (
          line >= startLine &&
          line <= endLine &&
          callee !== null &&
          callee.text === calleeText
        ) {
          found = callee;
        }
      }
      for (const child of children(node)) {
        visit(child);
      }
    };
    visit(root);
    return found === null ? null : { file: this.pathOf(file), node: found };
  }

  /**
   * Why `value` resolves to what it does: the witness proof, flattened
   * to the chain and rendered. Null when the value does not resolve, and
   * the caller then writes its own message.
   */
  explain(
    value: PythonValueHandle,
    options: { maxDepth?: number } = {},
  ): WhyExplained | null {
    return explainResolvedKey({
      db: this.db,
      rules: RESOLUTION_RULES,
      key: readKey(value.file, value.node, enclosingFunction(value.node)),
      locate: (key) => this.locate(key),
      displayPath: (key) => this.displayPath(key),
      ...options,
    });
  }

  private locate(key: string): ValueLocation | null {
    const located = this.locations.get(key);
    if (located === undefined) {
      return null;
    }
    return {
      name: displayNameOf(located.node),
      file: this.displayPath(located.file),
      line: located.node.startPosition.row + 1,
    };
  }

  private rootOf(file: string): PyNode | null {
    return this.trees.get(this.pathOf(file)) ?? null;
  }

  private pathOf(file: string): string {
    return path.isAbsolute(file) ? file : path.resolve(this.root, file);
  }

  /** A file path relative to the root, or unchanged when it is outside the root. */
  private displayPath(key: string): string {
    if (key.startsWith(this.root)) {
      return path.relative(this.root, key);
    }
    return key;
  }
}
