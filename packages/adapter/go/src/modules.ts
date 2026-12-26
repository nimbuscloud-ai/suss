/**
 * Reads `go.mod` and `go.work`, and resolves an import path to where its
 * code is: a folder of a module in the project, or a module that go.mod
 * requires, with the version it requires.
 *
 * Nothing here runs the go command or reads the module cache, so a
 * package from outside the project is known by its module path and
 * version alone. DESIGN.md gives the order the resolver tries each
 * source in, and where that order differs from the go command's.
 */

import fs from "node:fs";
import path from "node:path";

import type { MirroredNode } from "@suss/extractor";

/** What a go.mod or go.work file says, with every directory made absolute. */
export interface ModFile {
  /** The `module` line. A go.work file has none. */
  module: string | null;
  /** The `go` line, such as `1.26` or `1.27.0`. */
  go: string | null;
  /** The `toolchain` line, such as `go1.27.1`. */
  toolchain: string | null;
  /** Each required module path and the version required. */
  requires: Map<string, string>;
  /** The required modules marked `// indirect`, which no package here imports. */
  indirect: Set<string>;
  replaces: Replacement[];
  /** The `ignore` lines, as written: `./web` is under the module root, `web` is a folder of that name anywhere in it. */
  ignores: string[];
  /** The `use` lines of a go.work file, absolute. */
  uses: string[];
}

export interface Replacement {
  /** The module path on the left of `=>`. */
  module: string;
  /** The version on the left, when the replacement applies to that version alone. */
  version: string | null;
  to: ReplacementTarget;
}

export type ReplacementTarget =
  | { kind: "directory"; dir: string }
  | { kind: "module"; module: string; version: string };

/** A go.mod file with a `module` line. */
export interface GoModule {
  /** The directory the go.mod file is in. */
  readonly root: string;
  /** The module path, such as `example.com/shop`. */
  readonly path: string;
  readonly goVersion: string | null;
  readonly toolchain: string | null;
  readonly requires: ReadonlyMap<string, string>;
  readonly indirect: ReadonlySet<string>;
  readonly replaces: readonly Replacement[];
  readonly ignores: readonly string[];
}

export interface GoWorkspace {
  /** The go.work file. */
  readonly file: string;
  readonly goVersion: string | null;
  readonly toolchain: string | null;
  /** The modules its `use` lines list that the project has a go.mod for. */
  readonly members: readonly GoModule[];
  readonly replaces: readonly Replacement[];
}

/** Every module in the project, and the go.work file that groups some of them. */
export interface ModuleGraph {
  readonly modules: readonly GoModule[];
  readonly workspace: GoWorkspace | null;
}

/**
 * Where an import's code is.
 *
 * `local` is a folder in the project: in the importing file's own module
 * (`module`), in another member of its go.work (`workspace`), in a
 * folder a `replace` line points to (`replace`), or in another module
 * of the repository whose path the importing go.mod requires
 * (`repository`). `version` is the version go.mod requires, when it
 * requires one.
 */
export type ImportTarget =
  | {
      kind: "local";
      dir: string;
      /** The module that folder belongs to, when the project has its go.mod. */
      module: GoModule | null;
      via: "module" | "workspace" | "replace" | "repository";
      version: string | null;
    }
  | {
      kind: "external";
      /** The module path go.mod requires, such as `github.com/go-chi/chi/v5`. */
      module: string;
      version: string | null;
      /** The package's folder below the module, empty for the module's root package. */
      subpath: string;
      /** The module a `replace` line swaps in for it, if any. */
      replacedBy: { module: string; version: string } | null;
    }
  | { kind: "standard" }
  | { kind: "cgo" }
  /** A path with a domain that no go.mod in reach requires. */
  | { kind: "unlisted" };

export type ModFileRead =
  | { kind: "read"; file: ModFile }
  | { kind: "unreadable"; reason: string };

export function readModFile(file: string): ModFileRead {
  try {
    const text = fs.readFileSync(file, "utf8");
    return { kind: "read", file: parseModFile(text, path.dirname(file)) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { kind: "unreadable", reason: message.split("\n")[0] ?? message };
  }
}

interface Token {
  text: string;
  /** False for a quoted string, so a quoted "(" is never read as a block. */
  bare: boolean;
}

interface Statement {
  verb: string;
  args: Token[];
  /** The text after `//` on the line, or an empty string. */
  comment: string;
}

/**
 * Parses the text of a go.mod or go.work file. `dir` is the folder the
 * file is in, which a local `replace` or `use` path is relative to. A
 * line this does not understand is skipped, as the go command would
 * refuse the file and nothing here can do better.
 */
export function parseModFile(text: string, dir: string): ModFile {
  const into: ModFile = {
    module: null,
    go: null,
    toolchain: null,
    requires: new Map(),
    indirect: new Set(),
    replaces: [],
    ignores: [],
    uses: [],
  };
  for (const statement of statementsIn(text)) {
    DIRECTIVES[statement.verb]?.(
      statement.args.map((token) => token.text),
      into,
      dir,
      statement.comment,
    );
  }
  return into;
}

type Directive = (
  args: string[],
  into: ModFile,
  dir: string,
  comment: string,
) => void;

/** The go command writes `// indirect`, or `// indirect; ` in front of a comment that was there. */
const MARKED_INDIRECT = /^\s*indirect(?:\s*$|;\s)/;

const DIRECTIVES: Record<string, Directive> = {
  module: ([modulePath], into) => {
    into.module ??= modulePath ?? null;
  },
  go: ([version], into) => {
    into.go ??= version ?? null;
  },
  toolchain: ([name], into) => {
    into.toolchain ??= name ?? null;
  },
  require: ([modulePath, version], into, _dir, comment) => {
    if (modulePath === undefined || version === undefined) {
      return;
    }

    into.requires.set(modulePath, version);
    if (MARKED_INDIRECT.test(comment)) {
      into.indirect.add(modulePath);
    }
  },
  replace: (args, into, dir) => {
    const replacement = replacementIn(args, dir);
    if (replacement !== null) {
      into.replaces.push(replacement);
    }
  },
  ignore: ([ignored], into) => {
    if (ignored !== undefined) {
      into.ignores.push(ignored);
    }
  },
  use: ([used], into, dir) => {
    if (used !== undefined) {
      into.uses.push(path.resolve(dir, used));
    }
  },
};

/** `old [version] => new [version]`, where a `new` with no version is a folder. */
function replacementIn(args: string[], dir: string): Replacement | null {
  const arrow = args.indexOf("=>");
  const [module, version] = args.slice(0, arrow);
  const [target, targetVersion] = args.slice(arrow + 1);
  if (arrow === -1 || module === undefined || target === undefined) {
    return null;
  }

  const from = { module, version: version ?? null };
  if (targetVersion !== undefined) {
    return {
      ...from,
      to: { kind: "module", module: target, version: targetVersion },
    };
  }

  if (!isFolderPath(target)) {
    return null;
  }
  return {
    ...from,
    to: { kind: "directory", dir: path.resolve(dir, target) },
  };
}

/** The go command reads a replacement as a folder only when it is written as a path. */
function isFolderPath(target: string): boolean {
  return (
    target.startsWith("./") ||
    target.startsWith("../") ||
    target === "." ||
    target === ".." ||
    path.isAbsolute(target)
  );
}

/** Each directive with its arguments, with a block's lines read as that directive. */
function statementsIn(text: string): Statement[] {
  const statements: Statement[] = [];
  let block: string | null = null;
  for (const line of text.split("\n")) {
    const { tokens, comment } = tokensIn(line);
    const [first, ...rest] = tokens;
    if (first === undefined) {
      continue;
    }

    if (block !== null) {
      if (isBare(first, ")")) {
        block = null;
        continue;
      }
      statements.push({ verb: block, args: tokens, comment });
      continue;
    }

    if (rest.length === 1 && isBare(rest[0], "(")) {
      block = first.text;
      continue;
    }

    const emptyBlock = isBare(rest[0], "(") && isBare(rest[1], ")");
    if (!emptyBlock) {
      statements.push({ verb: first.text, args: rest, comment });
    }
  }
  return statements;
}

function isBare(token: Token | undefined, text: string): boolean {
  return token?.bare === true && token.text === text;
}

const SPACE = /[ \t\r]/;
const ENDS_A_BARE_TOKEN = /[ \t\r()"`]/;

function tokensIn(line: string): { tokens: Token[]; comment: string } {
  const tokens: Token[] = [];
  let at = 0;
  while (at < line.length) {
    const char = line[at] ?? "";
    if (SPACE.test(char)) {
      at += 1;
      continue;
    }

    if (line.startsWith("//", at)) {
      return { tokens, comment: line.slice(at + 2) };
    }

    const read = tokenAt(line, at, char);
    tokens.push(read.token);
    at = read.end;
  }
  return { tokens, comment: "" };
}

function tokenAt(
  line: string,
  at: number,
  char: string,
): { token: Token; end: number } {
  if (char === "(" || char === ")") {
    return { token: { text: char, bare: true }, end: at + 1 };
  }

  if (char === '"') {
    const end = closingQuote(line, at);
    return {
      token: { text: unquoteGoString(line.slice(at, end)), bare: false },
      end,
    };
  }

  if (char === "`") {
    const close = line.indexOf("`", at + 1);
    const end = close === -1 ? line.length : close + 1;
    return {
      token: { text: unquoteGoString(line.slice(at, end)), bare: false },
      end,
    };
  }

  let end = at;
  while (
    end < line.length &&
    !ENDS_A_BARE_TOKEN.test(line[end] ?? "") &&
    !line.startsWith("//", end)
  ) {
    end += 1;
  }
  return { token: { text: line.slice(at, end), bare: true }, end };
}

/** The index after the quote that closes the string opened at `at`. */
function closingQuote(line: string, at: number): number {
  for (let index = at + 1; index < line.length; index += 1) {
    if (line[index] === "\\") {
      index += 1;
      continue;
    }

    if (line[index] === '"') {
      return index + 1;
    }
  }
  return line.length;
}

/**
 * A Go string literal's value. A raw string is its text between the
 * backquotes. An interpreted one is read as JSON, whose escapes cover
 * the ones a path is written with, and otherwise as its text.
 */
export function unquoteGoString(literal: string): string {
  if (literal.startsWith("`")) {
    return literal.slice(1, literal.endsWith("`") ? -1 : undefined);
  }
  try {
    const value: unknown = JSON.parse(literal);
    if (typeof value === "string") {
      return value;
    }
  } catch {
    // An escape JSON lacks, such as \x41, or an unclosed string.
  }
  return literal.slice(1, literal.endsWith('"') ? -1 : undefined);
}

export interface GoImport {
  /** The import path, unquoted. */
  readonly path: string;
  /** The name written before the path, such as an alias, `_` or `.`. */
  readonly name: string | null;
  /** The `import_spec` node. */
  readonly node: MirroredNode;
}

/** Each import a parsed file declares, in the order written. */
export function importsIn(root: MirroredNode): GoImport[] {
  return root.namedChildren
    .filter((child) => child.type === "import_declaration")
    .flatMap(importSpecsIn)
    .flatMap((spec) => {
      const literal = spec.childForFieldName("path");
      if (literal === null) {
        return [];
      }
      const name = spec.childForFieldName("name");
      return [
        {
          path: unquoteGoString(literal.text),
          name: name?.text ?? null,
          node: spec,
        },
      ];
    });
}

/** `import "a"` has one spec, and `import ( "a"; "b" )` has a list of them. */
function importSpecsIn(declaration: MirroredNode): MirroredNode[] {
  return declaration.namedChildren.flatMap((child) => {
    if (child.type === "import_spec_list") {
      return child.namedChildren.filter((spec) => spec.type === "import_spec");
    }
    return child.type === "import_spec" ? [child] : [];
  });
}

/**
 * Where `importPath`, imported from a file in `from`, finds its code.
 * `from` is null for a file in no module, which can import only the
 * standard library.
 */
export function resolveImport(
  importPath: string,
  from: GoModule | null,
  graph: ModuleGraph,
): ImportTarget {
  const mains = mainModules(from, graph);
  const replaces = replacementsSeenBy(mains, graph.workspace);
  const owner = longestModulePrefix(importPath, [
    ...mains.map((main) => main.path),
    ...replaces.map((replacement) => replacement.module),
    ...mains.flatMap((main) => [...main.requires.keys()]),
  ]);
  if (owner === null) {
    return outsideEveryModule(importPath);
  }

  const subpath = importPath.slice(owner.length + 1);
  const main = mains.find((candidate) => candidate.path === owner);
  if (main !== undefined) {
    return {
      kind: "local",
      dir: folderBelow(main.root, subpath),
      module: main,
      via: main === from ? "module" : "workspace",
      version: null,
    };
  }

  const version = selectedVersion(owner, mains);
  const replacement = replaces.find(
    (candidate) =>
      candidate.module === owner &&
      (candidate.version === null || candidate.version === version),
  );
  if (replacement?.to.kind === "directory") {
    const root = replacement.to.dir;
    return {
      kind: "local",
      dir: folderBelow(root, subpath),
      module: graph.modules.find((module) => module.root === root) ?? null,
      via: "replace",
      version,
    };
  }

  const inRepository = graph.modules.filter(
    (module) => module.path === owner && !mains.includes(module),
  );
  if (replacement === undefined && inRepository.length === 1) {
    const [module] = inRepository as [GoModule];
    return {
      kind: "local",
      dir: folderBelow(module.root, subpath),
      module,
      via: "repository",
      version,
    };
  }

  return {
    kind: "external",
    module: owner,
    version,
    subpath,
    replacedBy:
      replacement?.to.kind === "module"
        ? { module: replacement.to.module, version: replacement.to.version }
        : null,
  };
}

/**
 * The modules a build from `from` treats as its own: every member of
 * the go.work that lists it, or `from` alone.
 */
function mainModules(from: GoModule | null, graph: ModuleGraph): GoModule[] {
  if (from === null) {
    return [];
  }
  const members = graph.workspace?.members ?? [];
  return members.includes(from) ? [...members] : [from];
}

/** go.work's replacements come first, since they win over a member's. */
function replacementsSeenBy(
  mains: readonly GoModule[],
  workspace: GoWorkspace | null,
): Replacement[] {
  const inWorkspace =
    workspace !== null && mains.some((main) => workspace.members.includes(main))
      ? workspace.replaces
      : [];
  return [...inWorkspace, ...mains.flatMap((main) => main.replaces)];
}

function longestModulePrefix(
  importPath: string,
  modulePaths: readonly string[],
): string | null {
  let longest: string | null = null;
  for (const modulePath of modulePaths) {
    const provides =
      importPath === modulePath || importPath.startsWith(`${modulePath}/`);
    if (provides && modulePath.length > (longest?.length ?? -1)) {
      longest = modulePath;
    }
  }
  return longest;
}

/** The go command keeps a path with no dot in its first element for the standard library. */
function outsideEveryModule(importPath: string): ImportTarget {
  if (importPath === "C") {
    return { kind: "cgo" };
  }
  const first = importPath.split("/")[0] ?? "";
  return first.includes(".") ? { kind: "unlisted" } : { kind: "standard" };
}

function folderBelow(root: string, subpath: string): string {
  return subpath === "" ? root : path.join(root, ...subpath.split("/"));
}

/** Minimal version selection: the highest version any main module requires. */
function selectedVersion(
  modulePath: string,
  mains: readonly GoModule[],
): string | null {
  let selected: string | null = null;
  for (const main of mains) {
    const version = main.requires.get(modulePath);
    if (
      version !== undefined &&
      (selected === null || compareModuleVersions(version, selected) > 0)
    ) {
      selected = version;
    }
  }
  return selected;
}

/**
 * Compares two module versions by semantic version precedence, which is
 * how the go command orders them. A pseudo-version such as
 * `v0.0.0-20250101000000-abcdef012345` is a prerelease of its base.
 */
export function compareModuleVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left.core[index] ?? 0) - (right.core[index] ?? 0);
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }
  return comparePrereleases(left.prerelease, right.prerelease);
}

function versionParts(version: string): {
  core: number[];
  prerelease: string[];
} {
  const bare = version.replace(/^v/, "").replace(/\+.*$/, "");
  const dash = bare.indexOf("-");
  const core = dash === -1 ? bare : bare.slice(0, dash);
  return {
    core: core.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease: dash === -1 ? [] : bare.slice(dash + 1).split("."),
  };
}

/** A release comes after every prerelease of it. */
function comparePrereleases(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) {
    return Math.sign(right.length - left.length);
  }

  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const order = compareIdentifiers(left[index] ?? "", right[index] ?? "");
    if (order !== 0) {
      return order;
    }
  }
  return Math.sign(left.length - right.length);
}

const NUMERIC = /^\d+$/;

/** Numbers compare as numbers and come before words. */
function compareIdentifiers(left: string, right: string): number {
  const leftNumeric = NUMERIC.test(left);
  const rightNumeric = NUMERIC.test(right);
  if (leftNumeric && rightNumeric) {
    return Math.sign(Number(left) - Number(right));
  }

  if (leftNumeric !== rightNumeric) {
    return leftNumeric ? -1 : 1;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}
