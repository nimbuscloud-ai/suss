/**
 * Finds a Rust project's Cargo packages, the crates each one builds, and
 * its source files, from every Cargo.toml under the project root.
 *
 * A package belongs to a workspace the way Cargo decides: the workspace
 * root `package.workspace` gives, or else the nearest one above it that
 * does not exclude it, has to list it in `members` or reach it through a
 * member's path dependency. Any other package isn't in a workspace.
 *
 * Each crate a package builds is a target, from Cargo.toml and from
 * Cargo's default places. Which files a crate reads comes from its `mod`
 * tree, which needs a parse, so `modules.ts` works that out. DESIGN.md
 * has the rules and the reasons for them.
 */

import fs from "node:fs";
import path from "node:path";

import { isTestFile } from "@suss/behavioral-ir";

import { lockedVersion, readLockFile, readManifest } from "./manifest.js";

import type {
  AutoTarget,
  CargoManifest,
  DependencyKind,
  DependencySpec,
  Inheritable,
  LockedPackage,
  TargetSpec,
} from "./manifest.js";

export type TargetKind = "lib" | "bin" | "test" | "bench" | "example";

export interface CrateTarget {
  readonly kind: TargetKind;
  /** As Cargo.toml or the file's place gives it. A binary's is the executable's name, which can have a `-`. */
  readonly name: string;
  /** The crate's name in Rust code, with `-` written `_`. */
  readonly crateName: string;
  /** The crate root file, absolute. */
  readonly root: string;
  readonly procMacro: boolean;
  /** Whether Cargo.toml lists the target, rather than Cargo finding it in its default place. */
  readonly declared: boolean;
  readonly package: CargoPackage;
}

export interface Dependency {
  /** The crate's name in Rust code: the table key, with `-` written `_`. */
  readonly name: string;
  /** The package's own name, which differs from the key when Cargo.toml renames it. */
  readonly package: string;
  readonly kind: DependencyKind;
  /** The `[target.<platform>]` table it is in, such as `cfg(unix)`, or null. */
  readonly platform: string | null;
  readonly requirement: string | null;
  /** A path dependency's folder, absolute. */
  readonly path: string | null;
  readonly git: string | null;
  /** The version in the lock file of the package's workspace, or of the package when it isn't in a workspace. */
  readonly locked: string | null;
}

export interface CargoPackage {
  readonly name: string;
  readonly version: string | null;
  /**
   * Cargo's default is 2015 when the package leaves it out. Null when the
   * package takes it from a workspace out of reach, in which case a `use`
   * path is read with the rules of 2018 and later.
   */
  readonly edition: string | null;
  /** Absolute. */
  readonly dir: string;
  readonly manifest: string;
  readonly workspace: CargoWorkspace | null;
  readonly targets: readonly CrateTarget[];
  readonly dependencies: readonly Dependency[];
  /** Absolute. suss does not read a build script, and pack health lists it. */
  readonly buildScript: string | null;
}

export interface CargoWorkspace {
  /** Absolute. */
  readonly root: string;
  readonly manifest: string;
  readonly members: readonly CargoPackage[];
  readonly lockFile: string | null;
}

/**
 * Why a file is test code. `testTarget` is a file in a package's
 * `tests`, `benches` or `examples` folder, or the root of a target of
 * one of those kinds. `testName` is a folder suss counts as test code in
 * every language, such as `testing`. `cfgTest` is a file that only
 * modules under `#[cfg(test)]` reach, which `testCodeIn` adds after the
 * module trees are read.
 */
export type TestCodeReason = "testTarget" | "testName" | "cfgTest";

export interface RustSourceFile {
  /** Absolute. */
  readonly path: string;
  /** The package whose folder is nearest above the file, or null when the file is outside every package. */
  readonly package: CargoPackage | null;
  readonly testCode: Exclude<TestCodeReason, "cfgTest"> | null;
}

/**
 * Another project's crate that the repository keeps a copy of, which is
 * not read as the project's own code. `patch` is a crate only a
 * `[patch]` entry reaches, and `vendored` is a `cargo vendor` copy.
 */
export interface CarriedCrate {
  /** Absolute. */
  readonly dir: string;
  readonly reason: "patch" | "vendored";
}

/** A Cargo.toml or Cargo.lock that could not be read, or an entry in one that doesn't lead anywhere. */
export interface UnreadManifest {
  /** Relative to the project root. */
  where: string;
  reason: string;
}

export interface RustProject {
  /** Absolute. */
  readonly root: string;
  readonly workspaces: readonly CargoWorkspace[];
  /** By folder, in the order the walk finds their manifests. */
  readonly packages: ReadonlyMap<string, CargoPackage>;
  /** Every `.rs` file of the project except build scripts, in walk order. */
  readonly files: readonly RustSourceFile[];
  readonly buildScripts: readonly string[];
  /** Absolute. Each Cargo.toml in the project, and each Cargo.lock its packages are locked by. */
  readonly manifests: readonly string[];
  readonly carried: readonly CarriedCrate[];
  readonly unread: readonly UnreadManifest[];
}

export function discoverRustProject(projectRoot: string): RustProject {
  const root = path.resolve(projectRoot);
  const unread: UnreadManifest[] = [];
  const walked = walk(root);
  const manifests = readManifests(root, walked.manifests, unread);

  const workspaceRoots = new Map(
    manifests
      .filter((read) => read.manifest.workspace !== null)
      .map((read) => [read.dir, read]),
  );
  const packageReads = manifests.filter(
    (read) => read.manifest.package !== null,
  );
  const packageDirs = new Set(packageReads.map((read) => read.dir));

  const settled = new Map(
    packageReads.map((read) => {
      const workspace = workspaceRootOf(read, workspaceRoots, root);
      return [read.dir, settle(root, read, workspace, packageDirs, unread)];
    }),
  );

  const workspaceOfPackage = new Map<string, string>();
  for (const workspace of workspaceRoots.values()) {
    for (const member of membersOf(
      root,
      workspace,
      settled,
      packageDirs,
      unread,
    )) {
      if (settled.get(member)?.workspaceDir === workspace.dir) {
        workspaceOfPackage.set(member, workspace.dir);
      }
    }
  }

  const carried = [
    ...patchedOnly(manifests, settled, workspaceOfPackage),
    ...walked.vendored.map((dir) => ({ dir, reason: "vendored" as const })),
  ];
  const carriedDirs = new Set(carried.map((crate) => crate.dir));

  const locks = new LockFiles(root, unread);
  const workspaces = new Map<string, OpenWorkspace>();
  const packages = new Map<string, CargoPackage>();
  for (const read of packageReads) {
    const draft = settled.get(read.dir);
    if (draft === undefined || carriedDirs.has(read.dir)) {
      continue;
    }

    const workspaceDir = workspaceOfPackage.get(read.dir) ?? null;
    const workspace =
      workspaceDir === null
        ? null
        : workspaceFor(workspaceDir, workspaceRoots, workspaces, locks);
    const pkg = packageOf(read, draft, workspace, locks);
    packages.set(read.dir, pkg);
    workspace?.members.push(pkg);
  }

  const buildScripts = [...packages.values()].flatMap((pkg) =>
    pkg.buildScript === null ? [] : [pkg.buildScript],
  );
  const testRoots = new Set(
    [...packages.values()].flatMap((pkg) =>
      pkg.targets.filter(isTestTarget).map((target) => target.root),
    ),
  );
  const skipped = new Set(buildScripts);
  const files = walked.sources
    .filter((file) => !skipped.has(file) && !isUnder(file, carriedDirs))
    .map((file) => sourceFile(root, file, packages, testRoots));

  return {
    root,
    workspaces: [...workspaces.values()],
    packages,
    files,
    buildScripts,
    manifests: [...walked.manifests, ...locks.files],
    carried,
    unread,
  };
}

/** The project with only the files `keeps` allows. The modules of a crate are all still read, since a path in one file can lead into any other. */
export function withFiles(
  project: RustProject,
  keeps: (file: RustSourceFile) => boolean,
): RustProject {
  return { ...project, files: project.files.filter(keeps) };
}

/**
 * The project without its test, bench and example crates. A file in a
 * folder such as `testing` stays, since other modules can use it.
 */
export function withoutTestFiles(project: RustProject): RustProject {
  return withFiles(project, (file) => file.testCode !== "testTarget");
}

export function isTestTarget(target: CrateTarget): boolean {
  return (
    target.kind === "test" ||
    target.kind === "bench" ||
    target.kind === "example"
  );
}

interface Walked {
  manifests: string[];
  sources: string[];
  vendored: string[];
}

/** Symbolic links are not followed. */
function walk(root: string): Walked {
  const walked: Walked = { manifests: [], sources: [], vendored: [] };
  const visit = (dir: string): void => {
    const entries = sortedEntries(dir);
    const names = new Set(entries.map((entry) => entry.name));
    if (dir !== root && names.has(".cargo-checksum.json")) {
      walked.vendored.push(dir);
      return;
    }

    const besideManifest = names.has("Cargo.toml");
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!isSkippedFolder(entry.name, full, besideManifest)) {
          visit(full);
        }
        continue;
      }

      if (entry.isFile() && entry.name === "Cargo.toml") {
        walked.manifests.push(full);
      }

      if (entry.isFile() && entry.name.endsWith(".rs")) {
        walked.sources.push(full);
      }
    }
  };
  visit(root);
  return walked;
}

function sortedEntries(dir: string): fs.Dirent[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * A `target` folder is Cargo's output when it is beside a Cargo.toml or
 * Cargo marked it with `CACHEDIR.TAG`. Any other `target` folder can be
 * a module's, as in `src/target/mod.rs`.
 */
function isSkippedFolder(
  name: string,
  full: string,
  besideManifest: boolean,
): boolean {
  if (name.startsWith(".") || name === "node_modules") {
    return true;
  }
  return (
    name === "target" &&
    (besideManifest || fs.existsSync(path.join(full, "CACHEDIR.TAG")))
  );
}

interface ManifestFile {
  file: string;
  dir: string;
  manifest: CargoManifest;
}

function readManifests(
  root: string,
  files: readonly string[],
  unread: UnreadManifest[],
): ManifestFile[] {
  return files.flatMap((file) => {
    const read = readManifest(file);
    if (read.kind === "unreadable") {
      unread.push({ where: path.relative(root, file), reason: read.reason });
      return [];
    }
    return [{ file, dir: path.dirname(file), manifest: read.manifest }];
  });
}

/**
 * Cargo looks for the workspace in the folder `package.workspace` gives,
 * or else in each folder from the package's own upward, passing over a
 * workspace that excludes the package.
 */
function workspaceRootOf(
  read: ManifestFile,
  workspaceRoots: ReadonlyMap<string, ManifestFile>,
  root: string,
): ManifestFile | null {
  const written = read.manifest.package?.workspace ?? null;
  if (written !== null) {
    return workspaceRoots.get(path.resolve(read.dir, written)) ?? null;
  }

  for (let dir = read.dir; isInside(root, dir); dir = path.dirname(dir)) {
    const workspace = workspaceRoots.get(dir);
    if (workspace !== undefined && !isExcluded(workspace, read.dir)) {
      return workspace;
    }

    if (dir === root) {
      break;
    }
  }
  return null;
}

/**
 * A package under an `exclude` path is left out, unless a `members`
 * entry written without a wildcard is that path or a folder above it.
 */
function isExcluded(workspace: ManifestFile, dir: string): boolean {
  const spec = workspace.manifest.workspace;
  if (spec === null) {
    return false;
  }
  const under = (entry: string): boolean =>
    isInside(path.resolve(workspace.dir, entry), dir);
  const excluded = spec.exclude.some(under);
  const listed = spec.members
    .filter((entry) => !hasWildcard(entry))
    .some(under);
  return excluded && !listed;
}

/** A package's fields with its workspace's values filled in, before membership and the lock are known. */
interface SettledPackage {
  workspaceDir: string | null;
  version: string | null;
  edition: string | null;
  dependencies: Omit<Dependency, "locked">[];
}

/**
 * A value the package takes from a workspace the project does not
 * include, or that the workspace does not have, is reported in `unread`.
 * suss reads only inside the project root, so pointing it at one crate
 * of a larger workspace leaves the workspace's values out of reach.
 */
function settle(
  root: string,
  read: ManifestFile,
  workspace: ManifestFile | null,
  packageDirs: ReadonlySet<string>,
  unread: UnreadManifest[],
): SettledPackage {
  const spec = read.manifest.package;
  const shared = workspace?.manifest.workspace ?? null;
  const where = path.relative(root, read.file);
  const unsettled: string[] = [];
  const dependencies = read.manifest.dependencies.map((dependency) => {
    const entry = dependency.inherited
      ? shared?.dependencies.find(
          (candidate) => candidate.key === dependency.key,
        )
      : dependency;
    if (entry === undefined) {
      unsettled.push(dependency.key);
    }

    const resolved = resolveDependency(
      dependency,
      entry ?? null,
      read.dir,
      workspace,
    );
    if (resolved.path !== null && !packageDirs.has(resolved.path)) {
      unread.push({
        where,
        reason: `the path dependency ${dependency.key} points at ${path.relative(root, resolved.path) || "."}, where the project has no package`,
      });
    }
    return resolved;
  });

  const version = inherited(spec?.version ?? null, shared?.version ?? null);
  const edition = editionOf(spec?.edition ?? null, shared?.edition ?? null);
  if (isInherited(spec?.version) && version === null) {
    unsettled.unshift("package.version");
  }

  if (isInherited(spec?.edition) && edition === null) {
    unsettled.unshift("package.edition");
  }

  if (unsettled.length > 0) {
    unread.push({ where, reason: unsettledReason(unsettled, workspace) });
  }
  return {
    workspaceDir: workspace?.dir ?? null,
    version,
    edition,
    dependencies,
  };
}

function unsettledReason(
  names: readonly string[],
  workspace: ManifestFile | null,
): string {
  const list = names.join(", ");
  if (workspace === null) {
    return `it takes ${list} from a workspace, and the project has no workspace root at or above it`;
  }
  return `it takes ${list} from its workspace, which has no value for them`;
}

function isInherited(written: Inheritable | null | undefined): boolean {
  return typeof written === "object" && written !== null;
}

function inherited(
  written: Inheritable | null,
  fromWorkspace: string | null,
): string | null {
  if (typeof written === "string") {
    return written;
  }
  return written === null ? null : fromWorkspace;
}

/** Cargo's default is 2015 when the package leaves the edition out. An edition taken from a workspace out of reach is unknown. */
function editionOf(
  written: Inheritable | null,
  fromWorkspace: string | null,
): string | null {
  if (written === null) {
    return "2015";
  }
  return inherited(written, fromWorkspace);
}

/**
 * A dependency `{ workspace = true }` takes its package, version and path
 * from `[workspace.dependencies]`, whose paths start at the workspace
 * root. One whose workspace entry is out of reach keeps its name alone.
 */
function resolveDependency(
  spec: DependencySpec,
  source: DependencySpec | null,
  dir: string,
  workspace: ManifestFile | null,
): Omit<Dependency, "locked"> {
  const base = spec.inherited && workspace !== null ? workspace.dir : dir;
  const written = source?.path ?? null;
  return {
    name: crateNameOf(spec.key),
    package: source?.package ?? spec.key,
    kind: spec.kind,
    platform: spec.platform,
    requirement: source?.requirement ?? null,
    path: written === null ? null : path.resolve(base, written),
    git: source?.git ?? null,
  };
}

/**
 * The workspace's members: its own package, the packages its `members`
 * entries match, and every package inside the workspace folder that a
 * member reaches through path dependencies, less the excluded ones.
 */
function membersOf(
  root: string,
  workspace: ManifestFile,
  settled: ReadonlyMap<string, SettledPackage>,
  packageDirs: ReadonlySet<string>,
  unread: UnreadManifest[],
): Set<string> {
  const pending: string[] = [];
  if (workspace.manifest.package !== null) {
    pending.push(workspace.dir);
  }

  for (const entry of workspace.manifest.workspace?.members ?? []) {
    const matched = matchMembers(workspace.dir, entry, packageDirs);
    if (matched.length === 0) {
      unread.push({
        where: path.relative(root, workspace.file),
        reason: `its members entry "${entry}" doesn't match a package`,
      });
    }
    pending.push(...matched);
  }

  const members = new Set<string>();
  for (let dir = pending.shift(); dir !== undefined; dir = pending.shift()) {
    const pkg = settled.get(dir);
    if (pkg === undefined || members.has(dir) || isExcluded(workspace, dir)) {
      continue;
    }

    members.add(dir);
    for (const dependency of pkg.dependencies) {
      if (
        dependency.path !== null &&
        isInside(workspace.dir, dependency.path)
      ) {
        pending.push(dependency.path);
      }
    }
  }
  return members;
}

function matchMembers(
  workspaceDir: string,
  entry: string,
  packageDirs: ReadonlySet<string>,
): string[] {
  if (!hasWildcard(entry)) {
    const dir = path.resolve(workspaceDir, entry);
    return packageDirs.has(dir) ? [dir] : [];
  }

  const pattern = globPattern(path.posix.normalize(entry.replace(/\\/g, "/")));
  return [...packageDirs].filter((dir) =>
    pattern.test(path.relative(workspaceDir, dir).split(path.sep).join("/")),
  );
}

function hasWildcard(entry: string): boolean {
  return /[*?[]/.test(entry);
}

const GLOB_CHARACTERS: Readonly<Record<string, string>> = {
  "*": "[^/]*",
  "?": "[^/]",
};

/** Cargo expands `members` with the glob crate: `*` and `?` within a folder name, `**` across folders, and `[..]` classes. */
function globPattern(entry: string): RegExp {
  const glob = entry.replace(/\/$/, "");
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith("**/", i)) {
      source += "(?:.*/)?";
      i += 2;
      continue;
    }

    if (glob.startsWith("**", i)) {
      source += ".*";
      i += 1;
      continue;
    }

    const char = glob[i] ?? "";
    const close = char === "[" ? glob.indexOf("]", i + 2) : -1;
    if (close !== -1) {
      const inside = glob.slice(i + 1, close);
      source += `[${inside.startsWith("!") ? `^${inside.slice(1)}` : inside}]`;
      i = close;
      continue;
    }
    source += GLOB_CHARACTERS[char] ?? char.replace(/[.+^${}()|\\\]]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

/**
 * A crate that a `[patch]` entry points at, when it isn't a workspace
 * member or a path dependency. The repository keeps it as a replacement
 * for a published crate, so it is another project's code.
 */
function patchedOnly(
  manifests: readonly ManifestFile[],
  settled: ReadonlyMap<string, SettledPackage>,
  workspaceOfPackage: ReadonlyMap<string, string>,
): CarriedCrate[] {
  const pathDependencies = new Set(
    [...settled.values()].flatMap((pkg) =>
      pkg.dependencies.flatMap((dep) => (dep.path === null ? [] : [dep.path])),
    ),
  );
  const patched = new Set(
    manifests.flatMap((read) =>
      read.manifest.patches.map((patch) => path.resolve(read.dir, patch.path)),
    ),
  );
  return [...patched]
    .filter(
      (dir) =>
        settled.has(dir) &&
        !workspaceOfPackage.has(dir) &&
        !pathDependencies.has(dir),
    )
    .map((dir) => ({ dir, reason: "patch" as const }));
}

/** Each lock file read once, by the folder it is in. */
class LockFiles {
  readonly files: string[] = [];
  private readonly read = new Map<string, readonly LockedPackage[] | null>();

  constructor(
    private readonly root: string,
    private readonly unread: UnreadManifest[],
  ) {}

  fileIn(dir: string): string | null {
    const file = path.join(dir, "Cargo.lock");
    return fs.existsSync(file) ? file : null;
  }

  packagesIn(dir: string): readonly LockedPackage[] | null {
    const known = this.read.get(dir);
    if (known !== undefined) {
      return known;
    }

    const file = this.fileIn(dir);
    const packages = file === null ? null : this.packagesOf(file);
    this.read.set(dir, packages);
    return packages;
  }

  private packagesOf(file: string): readonly LockedPackage[] | null {
    this.files.push(file);
    const lock = readLockFile(file);
    if (lock.kind === "read") {
      return lock.packages;
    }

    this.unread.push({
      where: path.relative(this.root, file),
      reason: lock.reason,
    });
    return null;
  }
}

/** A workspace whose members are still being added. */
type OpenWorkspace = CargoWorkspace & { members: CargoPackage[] };

function workspaceFor(
  dir: string,
  workspaceRoots: ReadonlyMap<string, ManifestFile>,
  workspaces: Map<string, OpenWorkspace>,
  locks: LockFiles,
): OpenWorkspace {
  const known = workspaces.get(dir);
  if (known !== undefined) {
    return known;
  }

  const workspace: OpenWorkspace = {
    root: dir,
    manifest: workspaceRoots.get(dir)?.file ?? path.join(dir, "Cargo.toml"),
    members: [],
    lockFile: locks.fileIn(dir),
  };
  workspaces.set(dir, workspace);
  return workspace;
}

function packageOf(
  read: ManifestFile,
  draft: SettledPackage,
  workspace: CargoWorkspace | null,
  locks: LockFiles,
): CargoPackage {
  const name = read.manifest.package?.name ?? path.basename(read.dir);
  const lock = locks.packagesIn(workspace?.root ?? read.dir);
  const owner = { name, version: draft.version };
  const targets: CrateTarget[] = [];
  const pkg: CargoPackage = {
    name,
    version: draft.version,
    edition: draft.edition,
    dir: read.dir,
    manifest: read.file,
    workspace,
    targets,
    dependencies: draft.dependencies.map((dependency) => ({
      ...dependency,
      locked: lock === null ? null : lockedVersion(lock, owner, dependency),
    })),
    buildScript: buildScriptOf(read),
  };
  targets.push(...targetsOf(pkg, read.manifest));
  return pkg;
}

function buildScriptOf(read: ManifestFile): string | null {
  const written = read.manifest.package?.build ?? null;
  if (typeof written === "string") {
    return path.resolve(read.dir, written);
  }

  const fallback = path.join(read.dir, "build.rs");
  return written === null && fs.existsSync(fallback) ? fallback : null;
}

type FoundTargetKind = Exclude<TargetKind, "lib">;

/** Where Cargo looks for each kind of target it finds without being told, and the `auto` key that turns that off. */
const TARGET_FOLDERS: Readonly<
  Record<
    FoundTargetKind,
    { folder: string; auto: "bins" | "tests" | "benches" | "examples" }
  >
> = {
  bin: { folder: "src/bin", auto: "bins" },
  test: { folder: "tests", auto: "tests" },
  bench: { folder: "benches", auto: "benches" },
  example: { folder: "examples", auto: "examples" },
};

const FOUND_TARGET_KINDS: readonly FoundTargetKind[] = [
  "bin",
  "test",
  "bench",
  "example",
];

/**
 * In the 2015 edition, listing a target of one kind turns off finding the
 * others of that kind, unless `auto<kind> = true` is written.
 */
function findsByPlace(
  pkg: CargoPackage,
  manifest: CargoManifest,
  auto: AutoTarget,
): boolean {
  const written = manifest.package?.autodiscover[auto] ?? null;
  return written ?? !(pkg.edition === "2015" && manifest.listed.has(auto));
}

function targetsOf(pkg: CargoPackage, manifest: CargoManifest): CrateTarget[] {
  const make = (
    kind: TargetKind,
    name: string,
    root: string,
    declared: boolean,
    procMacro = false,
  ): CrateTarget => ({
    kind,
    name,
    crateName: crateNameOf(name),
    root,
    procMacro,
    declared,
    package: pkg,
  });

  const targets: CrateTarget[] = [];
  const { lib } = manifest;
  if (lib !== null) {
    const name = lib.name ?? pkg.name;
    const root = declaredLibrary(pkg, name, lib);
    targets.push(make("lib", name, root, true, lib.procMacro));
  }

  const libFile = path.join(pkg.dir, "src", "lib.rs");
  const findsLib = lib === null && findsByPlace(pkg, manifest, "lib");
  if (findsLib && fs.existsSync(libFile)) {
    targets.push(make("lib", pkg.name, libFile, false));
  }
  const hasLibrary = targets.length > 0;

  const written: Readonly<Record<FoundTargetKind, readonly TargetSpec[]>> = {
    bin: manifest.bins,
    test: manifest.tests,
    bench: manifest.benches,
    example: manifest.examples,
  };
  for (const kind of FOUND_TARGET_KINDS) {
    const { folder, auto: autoKey } = TARGET_FOLDERS[kind];
    const declared = written[kind].map((target) => {
      const name = target.name ?? pkg.name;
      const root =
        target.path === null
          ? defaultPlace(pkg, kind, folder, name, hasLibrary)
          : path.resolve(pkg.dir, target.path);
      return make(kind, name, root, true);
    });
    targets.push(...declared);
    if (!findsByPlace(pkg, manifest, autoKey)) {
      continue;
    }

    for (const [name, root] of defaultTargets(pkg, kind, folder)) {
      const listed = declared.some(
        (target) => target.name === name || target.root === root,
      );
      if (!listed) {
        targets.push(make(kind, name, root, false));
      }
    }
  }
  return targets;
}

/** A `[lib]` without a `path` is at `src/lib.rs`, or in the 2015 edition at `src/<name>.rs` when there is no `src/lib.rs`. */
function declaredLibrary(
  pkg: CargoPackage,
  name: string,
  lib: TargetSpec,
): string {
  const place = path.resolve(pkg.dir, lib.path ?? "src/lib.rs");
  const named = path.join(pkg.dir, "src", `${name}.rs`);
  return lib.path === null &&
    pkg.edition === "2015" &&
    !fs.existsSync(place) &&
    fs.existsSync(named)
    ? named
    : place;
}

/** A listed target without a `path` is at `<folder>/<name>.rs` or `<folder>/<name>/main.rs`, and a binary named after its package at `src/main.rs`. */
function defaultPlace(
  pkg: CargoPackage,
  kind: FoundTargetKind,
  folder: string,
  name: string,
  hasLibrary: boolean,
): string {
  const src = path.join(pkg.dir, "src");
  const main = path.join(src, "main.rs");
  const single = path.join(pkg.dir, folder, `${name}.rs`);
  const places = [
    ...(kind === "bin" && name === pkg.name ? [main] : []),
    single,
    path.join(pkg.dir, folder, name, "main.rs"),
  ];

  // Where the 2015 edition looks for a binary last.
  if (kind === "bin" && pkg.edition === "2015") {
    places.push(
      ...(hasLibrary ? [] : [path.join(src, `${name}.rs`)]),
      main,
      path.join(src, "bin", "main.rs"),
    );
  }
  return places.find((place) => fs.existsSync(place)) ?? single;
}

/** Cargo's default places: `src/main.rs` for a binary named after the package, then each `<folder>/x.rs` and `<folder>/x/main.rs` that is not hidden. */
function defaultTargets(
  pkg: CargoPackage,
  kind: FoundTargetKind,
  folder: string,
): [string, string][] {
  const found: [string, string][] = [];
  const main = path.join(pkg.dir, "src", "main.rs");
  if (kind === "bin" && fs.existsSync(main)) {
    found.push([pkg.name, main]);
  }

  const dir = path.join(pkg.dir, folder);
  if (!fs.existsSync(dir)) {
    return found;
  }

  for (const entry of sortedEntries(dir)) {
    if (entry.name.startsWith(".")) {
      continue;
    }

    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(".rs")) {
      found.push([entry.name.slice(0, -3), full]);
    }

    if (entry.isDirectory() && fs.existsSync(path.join(full, "main.rs"))) {
      found.push([entry.name, path.join(full, "main.rs")]);
    }
  }
  return found;
}

const TEST_TARGET_FOLDERS = new Set(["tests", "benches", "examples"]);

/**
 * A file is measured from each package folder above it, so a fixture
 * crate inside another package's `tests` folder is test code too.
 * `isTestFile` counts a `tests` folder only at the top of a project, so
 * it is measured from the project root and from each package folder.
 */
function sourceFile(
  root: string,
  file: string,
  packages: ReadonlyMap<string, CargoPackage>,
  testRoots: ReadonlySet<string>,
): RustSourceFile {
  const above: CargoPackage[] = [];
  for (
    let dir = path.dirname(file);
    isInside(root, dir);
    dir = path.dirname(dir)
  ) {
    const pkg = packages.get(dir);
    if (pkg !== undefined) {
      above.push(pkg);
    }

    if (dir === root) {
      break;
    }
  }
  return {
    path: file,
    package: above[0] ?? null,
    testCode: testCodeByPath(root, file, above, testRoots),
  };
}

function testCodeByPath(
  root: string,
  file: string,
  above: readonly CargoPackage[],
  testRoots: ReadonlySet<string>,
): RustSourceFile["testCode"] {
  const inTestFolder = above.some((pkg) => {
    const segments = path.relative(pkg.dir, file).split(path.sep);
    return segments.length > 1 && TEST_TARGET_FOLDERS.has(segments[0] ?? "");
  });
  if (inTestFolder || testRoots.has(file)) {
    return "testTarget";
  }
  const tops = [root, ...above.map((pkg) => pkg.dir)];
  return tops.some((top) => isTestFile(path.relative(top, file)))
    ? "testName"
    : null;
}

/** Cargo writes a crate's name in code with `_` where its package or target name has `-`. */
export function crateNameOf(name: string): string {
  return name.replace(/-/g, "_");
}

function isInside(dir: string, candidate: string): boolean {
  const relative = path.relative(dir, candidate);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function isUnder(file: string, dirs: ReadonlySet<string>): boolean {
  if (dirs.size === 0) {
    return false;
  }

  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (dirs.has(dir)) {
      return true;
    }

    if (path.dirname(dir) === dir) {
      return false;
    }
  }
}
