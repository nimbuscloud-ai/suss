/**
 * Finds a Go project's modules, packages and source files, from the
 * go.mod files under its root and the go.work file at its root.
 *
 * A package is a folder, and each `.go` file belongs to the module whose
 * go.mod is nearest above it. The walk leaves out what the go command
 * leaves out of `./...`, and `node_modules` as well. It keeps `testdata`,
 * which the go command never builds, and marks its files as test code.
 *
 * Discovery reads test code from names and folders. `testCodeIn` then
 * reads what needs a parse, and adds the files only a test build compiles
 * and the `fixtures` packages only test code imports. DESIGN.md has
 * the rules and the reasons for them.
 */

import fs from "node:fs";
import path from "node:path";

import { isTestFile } from "@suss/behavioral-ir";

import { readModFile, resolveImport } from "./modules.js";

import type { GoModule, GoWorkspace, ModuleGraph } from "./modules.js";

/**
 * Why a file is test code. `testName` is a `_test.go` file or a folder
 * suss counts as test code in every language, such as `testing`.
 * `testdata` is a file under a `testdata` folder, and `buildTag` one
 * that only a test build compiles. `fixtures` is a package under a
 * `fixtures` folder that no production file imports.
 */
export type TestCodeReason = "testName" | "testdata" | "buildTag" | "fixtures";

export interface GoSourceFile {
  /** Absolute. */
  readonly path: string;
  /** The folder, which is the package. */
  readonly packageDir: string;
  /** The module whose go.mod is nearest above the file, or null when none is, or it could not be read. */
  readonly module: GoModule | null;
  /** Why the file's name or folder makes it test code. `testCodeIn` adds the reasons that need the file parsed. */
  readonly testCode: Exclude<TestCodeReason, "buildTag" | "fixtures"> | null;
}

export interface GoPackage {
  /** Absolute. */
  readonly dir: string;
  readonly module: GoModule | null;
  /** The module path and the folder below the module root, or null outside a module. */
  readonly importPath: string | null;
  readonly files: readonly GoSourceFile[];
}

/** A go.mod or go.work file that could not be read, or a `use` line with nothing to use. */
export interface UnreadManifest {
  /** Relative to the project root. */
  where: string;
  reason: string;
}

export interface GoProject extends ModuleGraph {
  /** Absolute. */
  readonly root: string;
  /** By folder. */
  readonly packages: ReadonlyMap<string, GoPackage>;
  /** In the order a depth-first walk finds them, with each folder's entries sorted by name. */
  readonly files: readonly GoSourceFile[];
  readonly unread: readonly UnreadManifest[];
}

/** The go command skips these, and so does `node_modules`, where a frontend's packages may ship Go files. */
function isSkippedFolder(name: string): boolean {
  return (
    name.startsWith(".") ||
    name.startsWith("_") ||
    name === "vendor" ||
    name === "node_modules"
  );
}

function isGoSource(name: string): boolean {
  return name.endsWith(".go") && !name.startsWith(".") && !name.startsWith("_");
}

export function discoverGoProject(projectRoot: string): GoProject {
  const root = path.resolve(projectRoot);
  const unread: UnreadManifest[] = [];
  const modules: GoModule[] = [];
  const files: GoSourceFile[] = [];

  const moduleAt = (dir: string, inTestdata: boolean): GoModule | null => {
    // A test can keep a go.mod that doesn't parse in testdata on purpose.
    const module = readGoModule(dir, root, inTestdata ? [] : unread);
    if (module !== null) {
      modules.push(module);
    }
    return module;
  };

  const visit = (
    dir: string,
    above: GoModule | null,
    inTestdata: boolean,
  ): void => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const module = entries.some(
      (entry) => entry.isFile() && entry.name === "go.mod",
    )
      ? moduleAt(dir, inTestdata)
      : above;

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!isSkippedFolder(entry.name) && !isIgnoredBy(module, full)) {
          visit(full, module, inTestdata || entry.name === "testdata");
        }
        continue;
      }

      if (entry.isFile() && isGoSource(entry.name)) {
        files.push({
          path: full,
          packageDir: dir,
          module,
          testCode: testCodeByName(root, module, full, inTestdata),
        });
      }
    }
  };
  visit(root, null, false);

  const workspace = readWorkspace(root, modules, unread);
  return {
    root,
    modules,
    workspace,
    packages: packagesOf(files),
    files,
    unread,
  };
}

/** The project with only the files `keeps` accepts, and the packages that still have one. */
export function withFiles(
  project: GoProject,
  keeps: (file: GoSourceFile) => boolean,
): GoProject {
  const files = project.files.filter(keeps);
  return { ...project, files, packages: packagesOf(files) };
}

/**
 * The project without the files that only `go test` reads: `_test.go`
 * files and everything under `testdata`. A file in a folder such as
 * `testing` stays, since other packages can import that folder.
 */
export function withoutTestFiles(project: GoProject): GoProject {
  return withFiles(
    project,
    (file) => file.testCode !== "testdata" && !file.path.endsWith("_test.go"),
  );
}

function readGoModule(
  dir: string,
  root: string,
  unread: UnreadManifest[],
): GoModule | null {
  const where = path.relative(root, path.join(dir, "go.mod"));
  const read = readModFile(path.join(dir, "go.mod"));
  if (read.kind === "unreadable") {
    unread.push({ where, reason: read.reason });
    return null;
  }

  const { file } = read;
  if (file.module === null) {
    unread.push({ where, reason: "it has no module line" });
    return null;
  }
  return {
    root: dir,
    path: file.module,
    goVersion: file.go,
    toolchain: file.toolchain,
    requires: file.requires,
    indirect: file.indirect,
    replaces: file.replaces,
    ignores: file.ignores,
  };
}

function readWorkspace(
  root: string,
  modules: readonly GoModule[],
  unread: UnreadManifest[],
): GoWorkspace | null {
  const file = path.join(root, "go.work");
  if (!fs.existsSync(file)) {
    return null;
  }

  const read = readModFile(file);
  if (read.kind === "unreadable") {
    unread.push({ where: "go.work", reason: read.reason });
    return null;
  }

  const members: GoModule[] = [];
  for (const used of read.file.uses) {
    const member = modules.find((module) => module.root === used);
    if (member === undefined) {
      unread.push({
        where: "go.work",
        reason: `it uses ${path.relative(root, used) || "."}, where the project has no go.mod`,
      });
      continue;
    }
    members.push(member);
  }
  return {
    file,
    goVersion: read.file.go,
    toolchain: read.file.toolchain,
    members,
    replaces: read.file.replaces,
  };
}

/**
 * An `ignore` line written `./web` is the folder below the module root,
 * and one written `web` or `web/dist` is a folder with that path at any
 * depth in the module.
 */
function isIgnoredBy(module: GoModule | null, dir: string): boolean {
  if (module === null || module.ignores.length === 0) {
    return false;
  }
  const below = path.relative(module.root, dir).split(path.sep).join("/");
  return module.ignores.some((ignored) => {
    const trimmed = ignored.replace(/\/+$/, "");
    if (trimmed.startsWith("./")) {
      return below === trimmed.slice(2);
    }
    return below === trimmed || below.endsWith(`/${trimmed}`);
  });
}

/**
 * `isTestFile` counts a `test` folder only at the top of a project, so a
 * file's path is measured from the project root and from its module's
 * root.
 */
function testCodeByName(
  root: string,
  module: GoModule | null,
  file: string,
  inTestdata: boolean,
): GoSourceFile["testCode"] {
  if (inTestdata) {
    return "testdata";
  }
  const tops = module === null ? [root] : [root, module.root];
  return tops.some((top) => isTestFile(path.relative(top, file)))
    ? "testName"
    : null;
}

function packagesOf(files: readonly GoSourceFile[]): Map<string, GoPackage> {
  const byDir = new Map<string, GoSourceFile[]>();
  for (const file of files) {
    const inDir = byDir.get(file.packageDir) ?? [];
    inDir.push(file);
    byDir.set(file.packageDir, inDir);
  }

  const packages = new Map<string, GoPackage>();
  for (const [dir, inDir] of byDir) {
    const module = inDir[0]?.module ?? null;
    packages.set(dir, {
      dir,
      module,
      importPath: module === null ? null : importPathOf(module, dir),
      files: inDir,
    });
  }
  return packages;
}

function importPathOf(module: GoModule, dir: string): string {
  const below = path.relative(module.root, dir).split(path.sep).join("/");
  return below === "" ? module.path : `${module.path}/${below}`;
}

const FIXTURE_FOLDERS = new Set(["fixtures"]);

/** Each file's import paths by its absolute path, as `importsIn` reads them from its tree. */
export type ImportsByFile = ReadonlyMap<string, readonly string[]>;

/**
 * Every test file in the project, and why it is one.
 *
 * A package under a `fixtures` folder is test code when no production
 * file imports it. Each fixture package starts out as test code, and
 * one that a production file imports stops being test code, until
 * nothing changes. So a fixture that only another test fixture imports
 * stays test code, and so does one nothing imports. `inTestBuilds` has
 * the files whose build constraint only a test build meets.
 */
export function testCodeIn(
  project: GoProject,
  imports: ImportsByFile,
  inTestBuilds: ReadonlySet<string>,
): Map<string, TestCodeReason> {
  const reasons = new Map<string, TestCodeReason>();
  for (const file of project.files) {
    const tagged = inTestBuilds.has(file.path) ? "buildTag" : null;
    const reason = file.testCode ?? tagged;
    if (reason !== null) {
      reasons.set(file.path, reason);
    }
  }

  const testOnly = new Set(
    [...project.packages.values()]
      .filter(
        (pkg) =>
          isUnderFixtures(project.root, pkg.dir) &&
          pkg.files.some((file) => !reasons.has(file.path)),
      )
      .map((pkg) => pkg.dir),
  );
  if (testOnly.size === 0) {
    return reasons;
  }

  const importers = importersOf(project, testOnly, imports);
  const isTestCode = (file: GoSourceFile): boolean =>
    reasons.has(file.path) || testOnly.has(file.packageDir);
  let changed = true;
  while (changed) {
    changed = false;
    for (const dir of testOnly) {
      if ((importers.get(dir) ?? []).some((file) => !isTestCode(file))) {
        testOnly.delete(dir);
        changed = true;
      }
    }
  }

  for (const dir of testOnly) {
    for (const file of project.packages.get(dir)?.files ?? []) {
      if (!reasons.has(file.path)) {
        reasons.set(file.path, "fixtures");
      }
    }
  }
  return reasons;
}

function isUnderFixtures(root: string, dir: string): boolean {
  return path
    .relative(root, dir)
    .split(path.sep)
    .some((segment) => FIXTURE_FOLDERS.has(segment));
}

/** The files that import each of `dirs`, by the folder their imports resolve to. */
function importersOf(
  project: GoProject,
  dirs: ReadonlySet<string>,
  imports: ImportsByFile,
): Map<string, GoSourceFile[]> {
  const importers = new Map<string, GoSourceFile[]>();
  for (const file of project.files) {
    for (const importPath of imports.get(file.path) ?? []) {
      const target = resolveImport(importPath, file.module, project);
      if (target.kind !== "local" || !dirs.has(target.dir)) {
        continue;
      }
      const into = importers.get(target.dir) ?? [];
      into.push(file);
      importers.set(target.dir, into);
    }
  }
  return importers;
}
