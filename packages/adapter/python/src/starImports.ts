/**
 * What each `from x import *` brings into a module, stated for the shared
 * rules as `reExportsAll` and `exportsOver`.
 *
 * The last binding of a name wins, so a star loses a name to whatever
 * binds it afterwards and takes one from whatever bound it before. That is
 * stated only when the later binding always runs. Otherwise both stay.
 *
 * These rows depend on two files, so they are stated once every file's
 * own facts are in.
 */

import { resolveModule } from "./moduleResolver.js";
import { type ModuleWrite, moduleWrites } from "./moduleWrites.js";

import type { Database } from "@suss/datalog";
import type { ModuleResolverOptions } from "./moduleResolver.js";
import type { ModuleBinding } from "./scope.js";

export interface StarImporter {
  readonly file: string;
  readonly module: ModuleBinding;
}

/** Names a module has once it has loaded, or that a star of it brings in. */
interface Names {
  readonly possible: Set<string>;
  /** The ones it has however its conditions come out. */
  readonly always: Set<string>;
}

interface LoadedModule {
  readonly names: Names;
  /** What a star of the module brings in. */
  readonly brought: Names;
}

const NOTHING: LoadedModule = {
  names: { possible: new Set(), always: new Set() },
  brought: { possible: new Set(), always: new Set() },
};

/** The names `__all__` lists, `unread` when the source doesn't say, or null when a module has none. */
type Listed = ReadonlySet<string> | "unread" | null;

export function emitStarImportFacts(
  db: Database,
  modules: readonly StarImporter[],
  resolverOptions: ModuleResolverOptions,
): void {
  const stars = new StarImports(modules, resolverOptions);
  for (const { file, module } of modules) {
    if (module.openImports.length > 0) {
      emitStarsOf(db, file, stars);
    }
  }
}

function emitStarsOf(db: Database, file: string, stars: StarImports): void {
  const { leftOut, replaced } = settledNames(file, stars);
  for (const name of replaced) {
    db.add("exportsOver", [file, name, file]);
  }
  for (const [from, names] of leftOut) {
    for (const name of names) {
      db.add("exportsOver", [file, name, from]);
    }
    db.add("reExportsAll", [file, from]);
  }
}

/**
 * Reads the module's writes from the last to the first, so the names
 * already settled are the ones a later write always binds.
 */
function settledNames(
  file: string,
  stars: StarImports,
): { leftOut: Map<string, Set<string>>; replaced: Set<string> } {
  const settled = new Set<string>();
  const boundHere = new Set<string>();
  const replaced = new Set<string>();
  const leftOut = new Map<string, Set<string>>();

  for (const write of [...stars.writesOf(file)].reverse()) {
    if (write.kind === "star") {
      const from = stars.fileNamed(file, write.module);
      if (from === null || from === file) {
        continue;
      }
      const { names, brought } = stars.loaded(from);
      const out = [...names.possible].filter(
        (name) => settled.has(name) || !brought.possible.has(name),
      );
      // A module starred twice brings a name in when either star does.
      const before = leftOut.get(from);
      leftOut.set(
        from,
        new Set(before === undefined ? out : out.filter((n) => before.has(n))),
      );
      if (write.always) {
        addAll(settled, brought.always);
      }
      continue;
    }

    if (write.kind === "lists") {
      continue;
    }

    if (write.kind === "binds") {
      if (settled.has(write.name) && !boundHere.has(write.name)) {
        replaced.add(write.name);
      }
      boundHere.add(write.name);
    }

    if (write.always) {
      settled.add(write.name);
    }
  }
  return { leftOut, replaced };
}

function addAll(into: Set<string>, names: Iterable<string>): void {
  for (const name of names) {
    into.add(name);
  }
}

class StarImports {
  private readonly byFile: ReadonlyMap<string, ModuleBinding>;
  private readonly writes = new Map<string, readonly ModuleWrite[]>();
  private readonly loadedModules = new Map<string, LoadedModule>();

  constructor(
    modules: readonly StarImporter[],
    private readonly resolverOptions: ModuleResolverOptions,
  ) {
    this.byFile = new Map(modules.map(({ file, module }) => [file, module]));
  }

  writesOf(file: string): readonly ModuleWrite[] {
    let known = this.writes.get(file);
    if (known === undefined) {
      const module = this.byFile.get(file);
      known = module === undefined ? [] : moduleWrites(module.moduleScope.node);
      this.writes.set(file, known);
    }
    return known;
  }

  /** The project file a star written as `module` reads, or null. */
  fileNamed(from: string, module: string): string | null {
    const relativeLevel = module.length - module.replace(/^\.+/, "").length;
    const resolution = resolveModule(
      from,
      { module: module.slice(relativeLevel), relativeLevel },
      this.resolverOptions,
    );
    return resolution.status === "resolved" ? resolution.file : null;
  }

  loaded(file: string): LoadedModule {
    const known = this.loadedModules.get(file);
    if (known !== undefined) {
      return known;
    }
    // Two modules that star each other find nothing here the second time.
    this.loadedModules.set(file, NOTHING);
    const loaded = this.load(file);
    this.loadedModules.set(file, loaded);
    return loaded;
  }

  private load(file: string): LoadedModule {
    const names: Names = { possible: new Set(), always: new Set() };
    let listed: Listed = null;
    for (const write of this.writesOf(file)) {
      if (write.kind === "lists") {
        listed = listedAfter(listed, write);
        continue;
      }
      this.apply(file, write, names);
    }
    return { names, brought: broughtBy(names, listed) };
  }

  private apply(
    file: string,
    write: Exclude<ModuleWrite, { kind: "lists" }>,
    names: Names,
  ): void {
    if (write.kind === "star") {
      const from = this.fileNamed(file, write.module);
      const { brought } = from === null ? NOTHING : this.loaded(from);
      addAll(names.possible, brought.possible);
      if (write.always) {
        addAll(names.always, brought.always);
      }
      return;
    }

    if (write.kind === "binds") {
      names.possible.add(write.name);
      if (write.always) {
        names.always.add(write.name);
      }
      return;
    }
    names.always.delete(write.name);
    if (write.always) {
      names.possible.delete(write.name);
    }
  }
}

/** What `__all__` lists after one more write of it. */
function listedAfter(
  listed: Listed,
  write: Extract<ModuleWrite, { kind: "lists" }>,
): Listed {
  if (write.names === null || !write.always) {
    return "unread";
  }

  if (!write.adds) {
    return new Set(write.names);
  }
  return listed === "unread" || listed === null
    ? "unread"
    : new Set([...listed, ...write.names]);
}

/** A star takes what `__all__` lists, or without one each name with no leading underscore. */
function broughtBy(names: Names, listed: Listed): Names {
  if (listed === "unread") {
    return { possible: names.possible, always: new Set() };
  }
  const brings = (name: string): boolean =>
    listed === null ? !name.startsWith("_") : listed.has(name);
  return {
    possible: new Set([...names.possible].filter(brings)),
    always: new Set([...names.always].filter(brings)),
  };
}
