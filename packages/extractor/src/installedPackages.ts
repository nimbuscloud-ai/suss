/**
 * Which installed packages a run's imports lead to, for the cache.
 *
 * A type a run reads can come from an installed package, and an import of
 * a package that isn't installed has no type at all. Both change with an
 * install, which edits no file of the project. So the cache keeps the
 * package names a run looked for and the folders it looked from, with a
 * hash of what was there. The next run looks for the same names again.
 *
 * A package counts as changed when its package.json does, since that has
 * the version in it. An edit to another file inside an installed package
 * isn't noticed. Neither is the install of a package nobody asked for.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface PackageLookups {
  /** The folders of the project's files that import something. */
  readonly from: readonly string[];
  /** The packages looked for. `@types/*` asks for every package in that scope. */
  readonly names: readonly string[];
}

export interface PackagesFound {
  /** The same for two checkouts that find the same packages, wherever each is on disk. */
  readonly hash: string;
  /** When a folder or a package.json that was read last changed, in milliseconds. */
  readonly changedAt: number;
}

const NODE_MODULES = "node_modules";
const MANIFEST = "package.json";
const EVERY = "/*";

export function packagesFound(lookups: PackageLookups): PackagesFound {
  return new PackageWalk(lookups.names).from(lookups.from);
}

/** The package a module specifier or a path inside `node_modules` asks for. */
export function packageNameIn(specifier: string): string {
  const [first = "", second = ""] = specifier.split("/");
  return first.startsWith("@") ? `${first}/${second}` : first;
}

/**
 * Looks from each folder the way Node does, in the `node_modules` of the
 * folder and of every folder above it. A package it finds can import
 * others, so the walk goes on from where that package is on disk.
 */
class PackageWalk {
  private readonly names: ReadonlySet<string>;
  private readonly scopes: ReadonlySet<string>;
  private withPackages = 0;
  private readonly chains = new Map<string, string>();
  /** The hash of each package.json found, by the folder it's in. */
  private readonly manifests = new Map<string, string>();
  private readonly lines: string[] = [];
  private changedAt = 0;

  constructor(names: readonly string[]) {
    this.names = new Set(names.flatMap((name) => [name, typesOf(name)]));
    this.scopes = new Set(
      [...this.names]
        .filter((name) => name.startsWith("@"))
        .map((name) => path.posix.dirname(name)),
    );
  }

  from(folders: readonly string[]): PackagesFound {
    for (const folder of folders) {
      this.lines.push(this.chainFrom(folder));
    }
    // Grows while it's read, as packages lead to others.
    for (const packageDir of this.manifests.keys()) {
      this.lines.push(this.chainFrom(packageDir));
    }
    return {
      hash: hashOfText(this.lines.join("\n")),
      changedAt: this.changedAt,
    };
  }

  /** The numbers of the `node_modules` folders a file in this folder looks in, nearest first. */
  private chainFrom(folder: string): string {
    const known = this.chains.get(folder);
    if (known !== undefined) {
      return known;
    }
    const parent = path.dirname(folder);
    const above = parent === folder ? "" : this.chainFrom(parent);
    const own =
      path.basename(folder) === NODE_MODULES
        ? null
        : this.numberOf(path.join(folder, NODE_MODULES));
    const chain = own === null ? above : `${own} ${above}`;
    this.chains.set(folder, chain);
    return chain;
  }

  // Numbered as they are found, since a path would tell a worktree with no
  // packages of its own apart from the checkout it is in.
  private numberOf(folder: string): number | null {
    const found = this.packagesIn(folder);
    if (found.length === 0) {
      return null;
    }
    const number = this.withPackages;
    this.withPackages += 1;
    this.lines.push(`${number}: ${found.join(", ")}`);
    return number;
  }

  private packagesIn(folder: string): string[] {
    const entries = this.entriesOf(folder);
    const scoped = entries
      .filter((entry) => this.scopes.has(entry.name))
      .flatMap((scope) =>
        this.entriesOf(path.join(folder, scope.name)).map((entry) => ({
          name: `${scope.name}/${entry.name}`,
          linked: entry.isSymbolicLink(),
        })),
      );
    const plain = entries.map((entry) => ({
      name: entry.name,
      linked: entry.isSymbolicLink(),
    }));
    return [...plain, ...scoped]
      .filter(({ name }) => this.asksFor(name))
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map(({ name, linked }) => this.packageAt(folder, name, linked));
  }

  private asksFor(name: string): boolean {
    return (
      this.names.has(name) ||
      (name.startsWith("@") && this.names.has(path.posix.dirname(name) + EVERY))
    );
  }

  private packageAt(folder: string, name: string, linked: boolean): string {
    const link = path.join(folder, name);
    const at = linked ? targetOf(link) : link;
    if (!at.split(path.sep).includes(NODE_MODULES)) {
      // A package of the workspace, whose files the cache compares itself.
      return `${name} is linked`;
    }
    return `${name} ${this.manifestHash(at)}${linked ? ` ${storedIn(at)}` : ""}`;
  }

  private manifestHash(packageDir: string): string {
    const known = this.manifests.get(packageDir);
    if (known !== undefined) {
      return known;
    }
    const manifest = path.join(packageDir, MANIFEST);
    this.noteChange(manifest);
    const hash = hashOfText(textOf(manifest));
    this.manifests.set(packageDir, hash);
    return hash;
  }

  private entriesOf(folder: string): fs.Dirent[] {
    // Most folders asked for aren't there, and a failed listing costs an error.
    if (!this.noteChange(folder)) {
      return [];
    }
    try {
      return fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return [];
    }
  }

  private noteChange(at: string): boolean {
    const stat = fs.statSync(at, { throwIfNoEntry: false });
    this.changedAt = Math.max(this.changedAt, stat?.ctimeMs ?? 0);
    return stat !== undefined;
  }
}

/** Where the types of a package are published when it has none itself. */
function typesOf(name: string): string {
  return `@types/${name.replace("@", "").replace("/", "__")}`;
}

/** The store folder of a linked package, whose name changes when the package is patched. */
function storedIn(packageDir: string): string {
  const parts = packageDir.split(path.sep);
  return parts[parts.lastIndexOf(NODE_MODULES) - 1] ?? "";
}

function targetOf(link: string): string {
  try {
    return path.resolve(path.dirname(link), fs.readlinkSync(link));
  } catch {
    return link;
  }
}

function textOf(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function hashOfText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}
