/**
 * Reads the parts of a Cargo.toml and a Cargo.lock that say where a
 * package's code is: its name and edition, the workspace it declares, its
 * targets, and its dependencies with their versions and paths.
 *
 * A value a package takes from its workspace, such as
 * `edition.workspace = true` or `serde = { workspace = true }`, is kept
 * here as written. `project.ts` settles it against the workspace's own
 * manifest, which a single file cannot see.
 */

import fs from "node:fs";

import { parse as parseToml } from "smol-toml";

import { requirementAdmits } from "./versionReq.js";

export type DependencyKind = "normal" | "dev" | "build";

/** A field a package can take from `[workspace.package]` by writing `field.workspace = true`. */
export type Inheritable = string | { readonly workspace: true };

export interface DependencySpec {
  /** The key in the dependency table, which is the crate's name in code once `-` is written `_`. */
  readonly key: string;
  /** The package's own name, which `package = ".."` gives when the key renames it. */
  readonly package: string;
  readonly kind: DependencyKind;
  /** The key of the `[target.<platform>.dependencies]` table it is in, such as `cfg(unix)`. */
  readonly platform: string | null;
  readonly requirement: string | null;
  /** As written, relative to the folder of the manifest that writes it. */
  readonly path: string | null;
  readonly git: string | null;
  /** `{ workspace = true }`: the rest comes from `[workspace.dependencies]` under the same key. */
  readonly inherited: boolean;
}

export interface TargetSpec {
  readonly name: string | null;
  /** As written, relative to the package's folder. */
  readonly path: string | null;
  readonly procMacro: boolean;
}

/** The targets Cargo finds by their default place unless `auto<kind> = false` says not to. */
export type AutoTarget = "lib" | "bins" | "tests" | "benches" | "examples";

export interface PackageSpec {
  readonly name: string;
  readonly version: Inheritable | null;
  readonly edition: Inheritable | null;
  /** `package.workspace`: the folder of the workspace root, when the package says which it is. */
  readonly workspace: string | null;
  /** A path, `false` to turn the build script off, or null when unwritten, where Cargo runs `build.rs` if there is one. */
  readonly build: string | false | null;
  /** Null when unwritten, where the edition and what is listed decide. */
  readonly autodiscover: Readonly<Record<AutoTarget, boolean | null>>;
}

export interface WorkspaceSpec {
  readonly members: readonly string[];
  readonly exclude: readonly string[];
  readonly version: string | null;
  readonly edition: string | null;
  /** `[workspace.dependencies]`, whose paths are relative to the workspace root. */
  readonly dependencies: readonly DependencySpec[];
}

/** A `[patch.<registry>]` entry that swaps in a folder for a published crate. */
export interface PathPatch {
  readonly registry: string;
  readonly package: string;
  /** As written, relative to the manifest's folder. */
  readonly path: string;
}

export interface CargoManifest {
  readonly package: PackageSpec | null;
  readonly workspace: WorkspaceSpec | null;
  readonly lib: TargetSpec | null;
  readonly bins: readonly TargetSpec[];
  readonly tests: readonly TargetSpec[];
  readonly benches: readonly TargetSpec[];
  readonly examples: readonly TargetSpec[];
  /** The kinds Cargo.toml has an entry for. `bin = []` is an entry too, which the empty `bins` cannot show. */
  readonly listed: ReadonlySet<AutoTarget>;
  readonly dependencies: readonly DependencySpec[];
  readonly patches: readonly PathPatch[];
}

export type ManifestRead =
  | { kind: "read"; manifest: CargoManifest }
  | { kind: "unreadable"; reason: string };

type Table = Record<string, unknown>;

export function readManifest(file: string): ManifestRead {
  const parsed = readToml(file);
  if (parsed.kind === "unreadable") {
    return parsed;
  }
  return { kind: "read", manifest: manifestOf(parsed.table) };
}

export function parseManifest(text: string): CargoManifest {
  return manifestOf(parseToml(text));
}

type TomlRead =
  | { kind: "parsed"; table: Table }
  | { kind: "unreadable"; reason: string };

function readToml(file: string): TomlRead {
  try {
    return { kind: "parsed", table: parseToml(fs.readFileSync(file, "utf8")) };
  } catch (err) {
    return { kind: "unreadable", reason: tomlErrorReason(err) };
  }
}

/** The parser follows its first line with an excerpt of the file, which is more than a one-line reason needs. */
function tomlErrorReason(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const first = message.split("\n")[0] ?? message;
  const line = (err as { line?: unknown }).line;
  const at = typeof line === "number" ? ` (line ${line})` : "";
  return `it is not valid TOML: ${first}${at}`;
}

function manifestOf(table: Table): CargoManifest {
  return {
    package: packageOf(tableAt(table, "package")),
    workspace: workspaceOf(tableAt(table, "workspace")),
    lib: targetOf(tableAt(table, "lib")),
    bins: targetsAt(table, TARGET_KEYS.bins),
    tests: targetsAt(table, TARGET_KEYS.tests),
    benches: targetsAt(table, TARGET_KEYS.benches),
    examples: targetsAt(table, TARGET_KEYS.examples),
    listed: new Set(
      AUTO_TARGETS.filter((auto) => table[TARGET_KEYS[auto]] !== undefined),
    ),
    dependencies: dependenciesOf(table),
    patches: patchesOf(tableAt(table, "patch")),
  };
}

const TARGET_KEYS: Readonly<Record<AutoTarget, string>> = {
  lib: "lib",
  bins: "bin",
  tests: "test",
  benches: "bench",
  examples: "example",
};

const AUTO_TARGETS: readonly AutoTarget[] = [
  "lib",
  "bins",
  "tests",
  "benches",
  "examples",
];

function packageOf(table: Table | null): PackageSpec | null {
  const name = stringAt(table, "name");
  if (table === null || name === null) {
    return null;
  }

  return {
    name,
    version: inheritableAt(table, "version"),
    edition: inheritableAt(table, "edition"),
    workspace: stringAt(table, "workspace"),
    build: buildScriptOf(table.build),
    autodiscover: {
      lib: booleanAt(table, "autolib"),
      bins: booleanAt(table, "autobins"),
      tests: booleanAt(table, "autotests"),
      benches: booleanAt(table, "autobenches"),
      examples: booleanAt(table, "autoexamples"),
    },
  };
}

function buildScriptOf(value: unknown): string | false | null {
  if (typeof value === "string") {
    return value;
  }
  return value === false ? false : null;
}

function workspaceOf(table: Table | null): WorkspaceSpec | null {
  if (table === null) {
    return null;
  }

  const shared = tableAt(table, "package");
  return {
    members: stringsAt(table, "members"),
    exclude: stringsAt(table, "exclude"),
    version: stringAt(shared, "version"),
    edition: stringAt(shared, "edition"),
    dependencies: dependencyTable(
      tableAt(table, "dependencies"),
      "normal",
      null,
    ),
  };
}

function targetsAt(table: Table, key: string): TargetSpec[] {
  const entries = table[key];
  if (!Array.isArray(entries)) {
    return [];
  }
  return entries.flatMap((entry) => {
    const target = targetOf(isTable(entry) ? entry : null);
    return target === null ? [] : [target];
  });
}

function targetOf(table: Table | null): TargetSpec | null {
  if (table === null) {
    return null;
  }

  const crateTypes = stringsAt(table, "crate-type");
  return {
    name: stringAt(table, "name"),
    path: stringAt(table, "path"),
    procMacro:
      table["proc-macro"] === true ||
      table.proc_macro === true ||
      crateTypes.includes("proc-macro"),
  };
}

/** Cargo still accepts the underscore spellings, which the 2024 edition drops. */
const DEPENDENCY_TABLES: Readonly<Record<string, DependencyKind>> = {
  dependencies: "normal",
  "dev-dependencies": "dev",
  dev_dependencies: "dev",
  "build-dependencies": "build",
  build_dependencies: "build",
};

function dependenciesOf(table: Table): DependencySpec[] {
  const found = dependencyTables(table, null);
  const platforms = tableAt(table, "target");
  for (const [platform, inner] of Object.entries(platforms ?? {})) {
    if (isTable(inner)) {
      found.push(...dependencyTables(inner, platform));
    }
  }
  return found;
}

function dependencyTables(
  table: Table,
  platform: string | null,
): DependencySpec[] {
  return Object.entries(DEPENDENCY_TABLES).flatMap(([key, kind]) =>
    dependencyTable(tableAt(table, key), kind, platform),
  );
}

function dependencyTable(
  table: Table | null,
  kind: DependencyKind,
  platform: string | null,
): DependencySpec[] {
  return Object.entries(table ?? {}).flatMap(([key, value]) => {
    if (typeof value === "string") {
      return [
        {
          key,
          package: key,
          kind,
          platform,
          requirement: value,
          path: null,
          git: null,
          inherited: false,
        },
      ];
    }

    if (!isTable(value)) {
      return [];
    }
    return [
      {
        key,
        package: stringAt(value, "package") ?? key,
        kind,
        platform,
        requirement: stringAt(value, "version"),
        path: stringAt(value, "path"),
        git: stringAt(value, "git"),
        inherited: value.workspace === true,
      },
    ];
  });
}

function patchesOf(table: Table | null): PathPatch[] {
  return Object.entries(table ?? {}).flatMap(([registry, entries]) =>
    Object.entries(isTable(entries) ? entries : {}).flatMap(([key, value]) => {
      const entry = isTable(value) ? value : null;
      const patchPath = stringAt(entry, "path");
      if (patchPath === null) {
        return [];
      }
      return [
        {
          registry,
          package: stringAt(entry, "package") ?? key,
          path: patchPath,
        },
      ];
    }),
  );
}

/** One `[[package]]` of a Cargo.lock. */
export interface LockedPackage {
  readonly name: string;
  readonly version: string;
  /** Null for a package in the repository, which a path reaches. */
  readonly source: string | null;
  /** Each written `name`, `name version` or `name version (source)`, with the version only when the lock has several. */
  readonly dependencies: readonly string[];
}

export type LockRead =
  | { kind: "read"; packages: LockedPackage[] }
  | { kind: "unreadable"; reason: string };

export function readLockFile(file: string): LockRead {
  const parsed = readToml(file);
  if (parsed.kind === "unreadable") {
    return parsed;
  }
  return { kind: "read", packages: lockedPackagesOf(parsed.table) };
}

export function parseLockFile(text: string): LockedPackage[] {
  return lockedPackagesOf(parseToml(text));
}

function lockedPackagesOf(table: Table): LockedPackage[] {
  const entries = table.package;
  if (!Array.isArray(entries)) {
    return [];
  }
  return entries.flatMap((value) => {
    const entry = isTable(value) ? value : null;
    const name = stringAt(entry, "name");
    const version = stringAt(entry, "version");
    if (name === null || version === null) {
      return [];
    }
    return [
      {
        name,
        version,
        source: stringAt(entry, "source"),
        dependencies: stringsAt(entry, "dependencies"),
      },
    ];
  });
}

/**
 * The version a lock file gives a package's dependency. The package's
 * own entry lists the dependency with a version when the lock has more
 * than one version of it, and by name alone when it has one.
 *
 * A package that depends on two versions of one crate under two keys has
 * both in its entry, and the requirement says which is which. When that
 * does not leave one version, the answer is null.
 */
export function lockedVersion(
  lock: readonly LockedPackage[],
  owner: { readonly name: string; readonly version: string | null },
  dependency: {
    readonly package: string;
    readonly requirement: string | null;
  },
): string | null {
  const entry = onlyOne(
    lock.filter(
      (locked) =>
        locked.name === owner.name &&
        locked.source === null &&
        (owner.version === null || locked.version === owner.version),
    ),
  );
  const listed = (entry?.dependencies ?? [])
    .map((written) => written.split(" "))
    .filter(([name]) => name === dependency.package)
    .map(([name, version]) => version ?? onlyVersionOf(lock, name ?? ""));
  const versions = [...new Set(listed)];
  if (versions.length === 1) {
    return versions[0] ?? null;
  }

  const { requirement } = dependency;
  return onlyOne(
    versions.filter(
      (version) =>
        version === null ||
        requirement === null ||
        requirementAdmits(requirement, version),
    ),
  );
}

function onlyVersionOf(
  lock: readonly LockedPackage[],
  name: string,
): string | null {
  return (
    onlyOne(lock.filter((locked) => locked.name === name))?.version ?? null
  );
}

function onlyOne<T>(candidates: readonly T[]): T | null {
  return candidates.length === 1 ? (candidates[0] ?? null) : null;
}

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tableAt(table: Table | null, key: string): Table | null {
  const value = table?.[key];
  return isTable(value) ? value : null;
}

function stringAt(table: Table | null, key: string): string | null {
  const value = table?.[key];
  return typeof value === "string" ? value : null;
}

function booleanAt(table: Table, key: string): boolean | null {
  const value = table[key];
  return typeof value === "boolean" ? value : null;
}

function stringsAt(table: Table | null, key: string): string[] {
  const value = table?.[key];
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function inheritableAt(table: Table, key: string): Inheritable | null {
  const value = table[key];
  if (typeof value === "string") {
    return value;
  }
  return isTable(value) && value.workspace === true
    ? { workspace: true }
    : null;
}
