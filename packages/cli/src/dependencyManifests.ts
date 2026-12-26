/**
 * Reads the libraries a Python, Ruby, Go or Rust project declares, and
 * reports the manifests it could not read.
 *
 * For package.json this is one call to JSON.parse, and the adapters read
 * go.mod and Cargo.toml. Python and Ruby are harder. Requirements files have a
 * whole grammar, pyproject writes the same list three ways depending on
 * which tool wrote it, and setup.py and a Gemfile are programs that
 * compute their dependencies. The package's DESIGN.md has a table of
 * what each format takes to read.
 *
 * Each reader returns the names it read and the files it could not read.
 * Without the second list, a project whose manifest suss failed to read
 * would look the same as a project with nothing to suggest.
 */

import fs from "node:fs";
import path from "node:path";

import { parsePipRequirementsLine } from "pip-requirements-js";

import { discoverGoProject } from "@suss/adapter-go/project-files";
import { readTomlFile, tableAt } from "@suss/adapter-python/project-files";
import { readGemfileLock } from "@suss/adapter-ruby/project-files";
import { discoverRustProject } from "@suss/adapter-rust/project-files";
import {
  absentReading,
  unreadableReading,
  writtenReading,
} from "@suss/extractor";

import { hasManifest } from "./projectsBelow.js";

import type { Reading } from "@suss/extractor";
import type { Requirement } from "pip-requirements-js";

export interface DeclaredDependency {
  /** Lower case, with `_` and `.` written as `-`. */
  name: string;
  /** The manifest that listed it, relative to the project root. */
  where: string;
}

export interface UnreadDependencies {
  /** Relative to the project root, or to the repository root when `aboutRepository` is set. */
  where: string;
  /** Why the file could not be read, as a sentence that tells the user what to do. */
  reason: string;
  /**
   * Set for something every project in the repository shares, such as a
   * submodule nobody checked out, so a report over several projects says
   * it once.
   */
  aboutRepository?: boolean;
}

export interface DeclaredDependencies {
  named: DeclaredDependency[];
  unread: UnreadDependencies[];
}

/** Normalizes per PEP 503, so `Flask-RESTX` and `flask_restx` compare equal. */
export function normalizePythonName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

const empty = (): DeclaredDependencies => ({ named: [], unread: [] });

function merge(parts: DeclaredDependencies[]): DeclaredDependencies {
  return {
    named: parts.flatMap((part) => part.named),
    unread: parts.flatMap((part) => part.unread),
  };
}

const REQUIREMENTS_FILES = [
  "requirements.txt",
  "requirements.in",
  "requirements-dev.txt",
  "requirements-test.txt",
];

export function readPythonDependencies(root: string): DeclaredDependencies {
  const parts: DeclaredDependencies[] = [];

  for (const name of REQUIREMENTS_FILES) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) {
      parts.push(readRequirementsFile(root, file, new Set()));
    }
  }

  const pyproject = path.join(root, "pyproject.toml");
  if (fs.existsSync(pyproject)) {
    parts.push(readPyproject(root, pyproject));
  }

  const pipfile = path.join(root, "Pipfile");
  if (fs.existsSync(pipfile)) {
    parts.push(readPipfile(root, pipfile));
  }

  const setupCfg = path.join(root, "setup.cfg");
  if (fs.existsSync(setupCfg)) {
    parts.push(readSetupCfg(root, setupCfg));
  }

  const setupPy = path.join(root, "setup.py");
  if (fs.existsSync(setupPy)) {
    parts.push(readSetupPy(root, setupPy));
  }

  for (const name of ["environment.yml", "environment.yaml"]) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) {
      parts.push({
        named: [],
        unread: [
          {
            where: name,
            reason:
              "suss does not read a conda environment file, so any library named only here is invisible to it. Name the packs you want with -f.",
          },
        ],
      });
    }
  }

  return merge(parts);
}

/** Follows `-r` and `-c` includes. */
function readRequirementsFile(
  root: string,
  file: string,
  visited: Set<string>,
): DeclaredDependencies {
  const resolved = path.resolve(file);
  if (visited.has(resolved)) {
    return empty();
  }
  visited.add(resolved);

  const where = path.relative(root, resolved);
  let contents: string;
  try {
    contents = fs.readFileSync(resolved, "utf8");
  } catch {
    return {
      named: [],
      unread: [{ where, reason: "suss could not open this file." }],
    };
  }

  const lines = joinContinuations(contents);
  const parts: DeclaredDependencies[] = [];

  for (const line of lines) {
    parts.push(readRequirementLine(root, resolved, where, line, visited));
  }
  return merge(parts);
}

/** `fastapi` in `fastapi[standard]==0.110.0 --hash=sha256:0f1e`. */
const NAME_AT_START =
  /^([a-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*(?:[<>=!~;@]|\s-|$)/i;

/** `fastapi` in `git+https://example.com/fork.git@main#egg=fastapi[standard]`. */
const EGG_NAME = /[#&]egg=([a-z0-9][\w.-]*)/i;

/**
 * What one line asks for, or null for a comment. The parser refuses some
 * lines pip takes, such as one with `--hash` or `===` in it. Those lines
 * have the library's name too, which is all a pack suggestion needs.
 * Throws for a line without one.
 */
function parseRequirement(line: string): Requirement | null {
  const text = line
    .trim()
    .replace(/^--requirement[=\s]+/, "-r ")
    .replace(/^--constraint[=\s]+/, "-c ");
  try {
    return parsePipRequirementsLine(text);
  } catch (error) {
    const name = (NAME_AT_START.exec(text) ?? EGG_NAME.exec(text))?.[1];
    if (name === undefined) {
      throw error;
    }
    return { type: "ProjectName", name };
  }
}

function readRequirementLine(
  root: string,
  file: string,
  where: string,
  line: string,
  visited: Set<string>,
): DeclaredDependencies {
  const text = line.trim();
  if (text === "" || text.startsWith("#")) {
    return empty();
  }

  // An editable install points at a directory, and the line has a library name only after `#egg=`.
  if (/^(?:-e|--editable)[ =]/.test(text) && !EGG_NAME.test(text)) {
    return {
      named: [],
      unread: [
        {
          where,
          reason: `\`${text}\` installs from a path rather than naming a library, so suss doesn't read anything from it.`,
        },
      ],
    };
  }

  let requirement: Requirement | null;
  try {
    requirement = parseRequirement(text);
  } catch {
    // A pip setting such as `--index-url` declares no library, so skipping it loses nothing.
    if (text.startsWith("-")) {
      return empty();
    }
    return {
      named: [],
      unread: [
        {
          where,
          reason: `\`${text}\` doesn't state a library name suss can read. A URL or version-control install names its library inside the archive rather than on the line.`,
        },
      ],
    };
  }

  if (requirement === null) {
    return empty();
  }
  return READ_REQUIREMENT[requirement.type]({
    requirement,
    root,
    file,
    where,
    visited,
  });
}

interface RequirementContext<T extends Requirement = Requirement> {
  requirement: T;
  root: string;
  file: string;
  where: string;
  visited: Set<string>;
}

function followInclude(
  context: RequirementContext<
    Extract<Requirement, { type: "RequirementsFile" | "ConstraintsFile" }>
  >,
): DeclaredDependencies {
  const included = context.requirement.path;
  const target = path.resolve(path.dirname(context.file), included);
  if (!fs.existsSync(target)) {
    return {
      named: [],
      unread: [
        {
          where: context.where,
          reason: `it includes ${included}, and there is no such file here.`,
        },
      ],
    };
  }
  return readRequirementsFile(context.root, target, context.visited);
}

type ReadRequirementTable = {
  [K in Requirement["type"]]: (
    context: RequirementContext<Extract<Requirement, { type: K }>>,
  ) => DeclaredDependencies;
};

const READ_REQUIREMENT_TABLE: ReadRequirementTable = {
  ProjectName: ({ requirement, where }) => ({
    named: [{ name: normalizePythonName(requirement.name), where }],
    unread: [],
  }),
  // `name @ https://...` gives the library name before the URL.
  ProjectURL: ({ requirement, where }) => ({
    named: [{ name: normalizePythonName(requirement.name), where }],
    unread: [],
  }),
  RequirementsFile: followInclude,
  ConstraintsFile: followInclude,
};

const READ_REQUIREMENT = READ_REQUIREMENT_TABLE as Record<
  Requirement["type"],
  (context: RequirementContext) => DeclaredDependencies
>;

/** Requirements files let a line continue onto the next with a trailing `\`. */
function joinContinuations(contents: string): string[] {
  const joined: string[] = [];
  let carried = "";
  for (const raw of contents.split(/\r?\n/)) {
    const line = carried + raw;
    if (line.endsWith("\\")) {
      carried = line.slice(0, -1);
      continue;
    }
    carried = "";
    joined.push(line);
  }
  if (carried !== "") {
    joined.push(carried);
  }
  return joined;
}

/**
 * Reads the standard `project.dependencies` list, the optional extras,
 * the `[dependency-groups]` table that uv and pip read, and both of
 * Poetry's tables.
 */
function readPyproject(root: string, file: string): DeclaredDependencies {
  const where = path.relative(root, file);
  const read = readTomlFile(file);
  if (read.kind === "unreadable") {
    return { named: [], unread: [{ where, reason: read.reason }] };
  }
  const parsed = read.value;

  const named: DeclaredDependency[] = [];
  const unread: UnreadDependencies[] = [];
  const readList = (entries: unknown, table: string): void => {
    const listed = readRequirementList(entries, where, table);
    named.push(...listed.named);
    unread.push(...listed.unread);
  };

  const project = tableAt(parsed, "project");
  readList(project?.dependencies, "[project]");
  for (const [group, entries] of Object.entries(
    tableAt(parsed, "project", "optional-dependencies") ?? {},
  )) {
    readList(entries, `[project.optional-dependencies] ${group}`);
  }

  for (const [group, entries] of Object.entries(
    tableAt(parsed, "dependency-groups") ?? {},
  )) {
    readList(entries, `[dependency-groups] ${group}`);
  }

  // Dependencies marked dynamic are computed at build time, so suss
  // reports that it looked rather than that there were none.
  const dynamic = project?.dynamic;
  if (Array.isArray(dynamic) && dynamic.includes("dependencies")) {
    unread.push({
      where,
      reason:
        "it declares its dependencies dynamic, so the list is built by the build backend rather than written here.",
    });
  }

  for (const table of ["dependencies", "dev-dependencies"]) {
    const poetry = tableAt(parsed, "tool", "poetry", table);
    if (poetry === null) {
      continue;
    }
    for (const key of Object.keys(poetry)) {
      // Poetry lists the interpreter in the same table as the libraries.
      if (key === "python") {
        continue;
      }
      named.push({ name: normalizePythonName(key), where });
    }
  }

  return { named, unread };
}

/**
 * The libraries in one list of requirement strings. A dependency group
 * can also include another group by a table, and that group is read on
 * its own, so a table entry is skipped here.
 */
function readRequirementList(
  entries: unknown,
  where: string,
  table: string,
): DeclaredDependencies {
  const named: DeclaredDependency[] = [];
  const unread: UnreadDependencies[] = [];
  if (!Array.isArray(entries)) {
    return { named, unread };
  }

  for (const entry of entries) {
    if (typeof entry !== "string") {
      continue;
    }
    const name = nameOfRequirement(entry);
    if (name === null) {
      unread.push({
        where,
        reason: `\`${entry}\` under ${table} doesn't state a library name suss can read.`,
      });
      continue;
    }
    named.push({ name, where });
  }
  return { named, unread };
}

/** A Pipfile's `packages` and `dev-packages` tables are keyed by library name. */
function readPipfile(root: string, file: string): DeclaredDependencies {
  const where = path.relative(root, file);
  const read = readTomlFile(file);
  if (read.kind === "unreadable") {
    return { named: [], unread: [{ where, reason: read.reason }] };
  }
  const parsed = read.value;

  const named: DeclaredDependency[] = [];
  for (const table of ["packages", "dev-packages"]) {
    const packages = tableAt(parsed, table);
    if (packages === null) {
      continue;
    }
    for (const key of Object.keys(packages)) {
      named.push({ name: normalizePythonName(key), where });
    }
  }
  return { named, unread: [] };
}

/**
 * Reads `install_requires` from setup.cfg. It is usually requirement
 * lines, but it can point at a file or a package attribute instead, and
 * the reader cannot see the list in either case.
 */
function readSetupCfg(root: string, file: string): DeclaredDependencies {
  const where = path.relative(root, file);
  const contents = fs.readFileSync(file, "utf8");
  const match = contents.match(
    /^\s*install_requires\s*=([^\n]*)\n((?:[ \t]+\S[^\n]*\n?)*)/m,
  );
  if (match === null) {
    return empty();
  }

  const lines = [match[1] ?? "", ...(match[2] ?? "").split(/\r?\n/)];
  const named: DeclaredDependency[] = [];
  const unread: UnreadDependencies[] = [];
  for (const line of lines) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) {
      continue;
    }

    const directive = text.match(/^(file|attr):\s*(.*)$/);
    if (directive !== null) {
      unread.push({
        where,
        reason: `its install_requires reads \`${text}\`, so the libraries it names are ${directive[1] === "file" ? "in another file setuptools reads at build time" : "an attribute of the package, known only once Python has imported it"}. Name the packs you want with -f.`,
      });
      continue;
    }

    const name = nameOfRequirement(text);
    if (name === null) {
      unread.push({
        where,
        reason: `\`${text}\` under install_requires doesn't state a library name suss can read.`,
      });
      continue;
    }
    named.push({ name, where });
  }
  return { named, unread };
}

/** setup.py is a program, so only an `install_requires` list written out literally can be read. */
function readSetupPy(root: string, file: string): DeclaredDependencies {
  const where = path.relative(root, file);
  const reading = readInstallRequires(fs.readFileSync(file, "utf8"));

  type ReadingTable = {
    [K in Reading<string[]>["kind"]]: (
      reading: Extract<Reading<string[]>, { kind: K }>,
    ) => DeclaredDependencies;
  };

  const table: ReadingTable = {
    absent: () => empty(),
    written: (written) => ({
      named: written.value
        .map(nameOfRequirement)
        .filter((name): name is string => name !== null)
        .map((name) => ({ name, where })),
      unread: [],
    }),
    unreadable: (unreadable) => ({
      named: [],
      unread: [{ where, reason: unreadable.reason }],
    }),
    ambiguous: (ambiguous) => ({
      named: [],
      unread: [{ where, reason: ambiguous.reason }],
    }),
  };

  const read = table[reading.kind] as (
    reading: Reading<string[]>,
  ) => DeclaredDependencies;
  return read(reading);
}

export function readInstallRequires(source: string): Reading<string[]> {
  const keyword = source.match(/install_requires\s*=/);
  if (keyword?.index === undefined) {
    return absentReading;
  }

  const start = keyword.index;
  const after = source.slice(start + keyword[0].length);
  const openedAt = after.search(/\S/);
  const range = { start, end: start + keyword[0].length };

  if (openedAt === -1 || after[openedAt] !== "[") {
    return unreadableReading(
      "its install_requires is computed rather than written out, so the libraries it names exist only once Python has run it. Add a requirements.txt or a pyproject.toml, or name the packs you want with -f.",
      range,
    );
  }

  const close = after.indexOf("]", openedAt);
  if (close === -1) {
    return unreadableReading(
      "its install_requires opens a list that never closes, so suss could not read it.",
      range,
    );
  }

  const inside = after.slice(openedAt + 1, close);
  const strings = [...inside.matchAll(/["']([^"']*)["']/g)].map(
    (match) => match[1] ?? "",
  );
  // Anything left besides strings means part of the list is computed, so
  // the strings suss can see are not the whole list.
  const leftover = inside
    .replace(/["'][^"']*["']/g, "")
    .replace(/[\s,]/g, "")
    .replace(/#[^\n]*/g, "");
  if (leftover !== "") {
    return unreadableReading(
      "its install_requires list is partly built at run time, so suss cannot tell which libraries it ends up naming.",
      { start, end: start + keyword[0].length + close },
    );
  }

  return writtenReading(strings, {
    start,
    end: start + keyword[0].length + close,
  });
}

function nameOfRequirement(requirement: string): string | null {
  try {
    const parsed = parseRequirement(requirement);
    if (parsed === null || !("name" in parsed)) {
      return null;
    }
    return normalizePythonName(parsed.name);
  } catch {
    return null;
  }
}

/** Reads Gemfile.lock, because a Gemfile is a Ruby program and its gem list may be computed. */
export function readRubyDependencies(root: string): DeclaredDependencies {
  const lock = path.join(root, "Gemfile.lock");
  if (fs.existsSync(lock)) {
    return gemsAskedForIn(root, lock);
  }

  if (fs.existsSync(path.join(root, "Gemfile"))) {
    return {
      named: [],
      unread: [
        {
          where: "Gemfile",
          reason:
            "a Gemfile is a Ruby program, so the gems it ends up naming are known only once bundler has run it. suss reads Gemfile.lock instead, and there is none here. Commit the lock file, or name the packs you want with -f.",
        },
      ],
    };
  }

  return empty();
}

/**
 * Reads the go.mod of every module under a folder with a go.mod or a
 * go.work, because suss reads them all in one run. A requirement marked
 * `// indirect` is left out, since only another library imports it, and
 * so is a module that only has test code.
 */
export function readGoDependencies(root: string): DeclaredDependencies {
  if (!hasManifest(root, "go")) {
    return empty();
  }

  const project = discoverGoProject(root);
  return declaredByModules(project, project.modules, {
    moduleOf: (file) => file.module,
    manifestOf: (module) => path.join(module.root, "go.mod"),
    librariesOf: (module) =>
      [...module.requires.keys()].filter((name) => !module.indirect.has(name)),
  });
}

/**
 * Reads the Cargo.toml of every package under a folder with one. A
 * dependency that only the tests or the build script use is left out, and
 * so is one of the repository's own crates.
 */
export function readRustDependencies(root: string): DeclaredDependencies {
  if (!hasManifest(root, "rust")) {
    return empty();
  }

  const project = discoverRustProject(root);
  return declaredByModules(project, [...project.packages.values()], {
    moduleOf: (file) => file.package,
    manifestOf: ({ manifest }) => manifest,
    librariesOf: ({ dependencies }) => [
      ...new Set(
        dependencies
          .filter((one) => one.kind === "normal" && one.path === null)
          .map((one) => one.package),
      ),
    ],
  });
}

/** How to read what a module declares, in a language whose adapter finds the module of each file. */
interface ModuleReader<File, Module> {
  readonly moduleOf: (file: File) => Module | null;
  readonly manifestOf: (module: Module) => string;
  readonly librariesOf: (module: Module) => readonly string[];
}

/** What a project's modules declare, without the ones that only have test code. */
function declaredByModules<File extends { readonly testCode: unknown }, Module>(
  project: {
    readonly root: string;
    readonly files: readonly File[];
    readonly unread: ReadonlyArray<{ where: string; reason: string }>;
  },
  modules: readonly Module[],
  { moduleOf, manifestOf, librariesOf }: ModuleReader<File, Module>,
): DeclaredDependencies {
  const shipped = new Set(
    project.files.filter((file) => file.testCode === null).map(moduleOf),
  );
  return {
    named: modules
      .filter((module) => shipped.has(module))
      .flatMap((module) => {
        const where = path.relative(project.root, manifestOf(module));
        return librariesOf(module).map((name) => ({ name, where }));
      }),
    unread: project.unread.map(({ where, reason }) => ({
      where,
      reason: `suss couldn't read all of it, because ${reason}.`,
    })),
  };
}

/**
 * Reads only the gems the Gemfile asks for, because the lock also lists
 * the gems they pull in, which the project never asked for.
 */
function gemsAskedForIn(root: string, file: string): DeclaredDependencies {
  const where = path.relative(root, file);
  const { dependencies } = readGemfileLock(fs.readFileSync(file, "utf8"));
  return {
    named: dependencies.map((name) => ({ name, where })),
    unread: [],
  };
}
