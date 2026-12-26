/**
 * Which macro a call goes to, so its tokens are read the way that macro
 * reads them.
 *
 * A name that a `macro_rules!` of the project defines in the call's crate
 * goes to the arms of every definition of that name there. A macro's
 * scope follows the order the crate's modules are read in, which the
 * adapter doesn't track, so a definition that disagrees with the others
 * leaves the argument read as a value. A path that leads out of the
 * project, into the standard library or a dependency, goes to the listed
 * macro of its last name, the same as a bare name does.
 */

import { listedMacro, macroPathOf } from "../macros/forms.js";
import { armsOf } from "../macros/rules.js";
import { pathSegments } from "../modules.js";
import { nodeKey } from "./keys.js";
import { emitMacroName, emitPathRead, importOutside } from "./names.js";

import type { MacroTarget } from "../macros/forms.js";
import type { MacroArm } from "../macros/rules.js";
import type { OneUseTarget, ProjectModules, RustModule } from "../modules.js";
import type { RustNode } from "../parser.js";
import type { CrateTarget } from "../project.js";
import type { RustFactContext } from "./names.js";

const OUTSIDE: ReadonlySet<string> = new Set(["standard", "external"]);

const NOTHING_KNOWN: MacroTarget = { standard: null, arms: null };

/** The arms of the project's own macros, by crate and then by name. */
export class ProjectMacros {
  private readonly byCrate = new Map<CrateTarget, Map<string, MacroArm[]>>();
  private readonly takenFrom = new Map<CrateTarget, readonly string[]>();

  constructor(modules: ProjectModules) {
    for (const crate of modules.crates) {
      const named = new Map<string, MacroArm[]>();
      for (const module of crate.modules) {
        for (const [name, definitions] of module.macros) {
          const arms = definitions.flatMap((one) => armsOf(one.node));
          named.set(name, [...(named.get(name) ?? []), ...arms]);
        }
      }
      this.byCrate.set(crate.target, named);
      this.takenFrom.set(crate.target, cratesTakenFrom(crate.modules));
    }
  }

  /** What the macro a call is written with goes to. */
  targetOf(ctx: RustFactContext, invocation: RustNode): MacroTarget {
    const segments = macroPathOf(invocation).split("::");
    const name = segments.at(-1) ?? "";
    if (segments.length === 1) {
      const crates = ctx.places
        .readersAt(invocation)
        .map((reader) => reader.module.crate);
      return (
        this.definedIn(crates, name) ?? {
          standard: listedMacro(name),
          arms: null,
        }
      );
    }
    const targets = targetsOf(ctx, invocation, segments);
    if (leadOutside(targets)) {
      return { standard: listedMacro(name), arms: null };
    }
    const crates = targets.flatMap((target) =>
      target.kind === "module" ? [target.module.crate] : [],
    );
    return this.definedIn(crates, name) ?? NOTHING_KNOWN;
  }

  /**
   * The outside crates a bare name no `use` brings in may come from: the
   * ones a glob reads, and the ones `#[macro_use]` takes every macro of.
   * The project's own macro and the standard library's come first.
   */
  mayComeFrom(ctx: RustFactContext, written: RustNode): string[] {
    const name = written.text;
    const readers = ctx.places.readersAt(written);
    const crates = readers.map(({ module }) => module.crate);
    const isKnown =
      listedMacro(name) !== null ||
      crates.some((crate) => this.byCrate.get(crate)?.has(name) === true);
    if (isKnown) {
      return [];
    }
    const opened = readers.flatMap((reader) =>
      ctx.paths
        .outsideGlobs(reader, reader.module, name)
        .flatMap((found) => (found.kind === "outside" ? [found.module] : [])),
    );
    const taken = crates.flatMap((crate) => this.takenFrom.get(crate) ?? []);
    return [...new Set([...opened, ...taken])];
  }

  private definedIn(
    crates: readonly CrateTarget[],
    name: string,
  ): MacroTarget | null {
    const arms = [...new Set(crates)].flatMap(
      (crate) => this.byCrate.get(crate)?.get(name) ?? [],
    );
    return arms.length > 0 ? { standard: null, arms } : null;
  }
}

/** The project's macros as the calls in one file see them. */
export class FileMacroTargets {
  constructor(
    private readonly macros: ProjectMacros,
    private readonly ctx: RustFactContext,
  ) {}

  targetOf(invocation: RustNode): MacroTarget {
    return this.macros.targetOf(this.ctx, invocation);
  }

  /** States which crate a macro call's macro comes from, or the ones it may come from. */
  emitCallOrigin(written: RustNode): void {
    if (this.emitOrigin(written) || written.type !== "identifier") {
      return;
    }
    for (const crate of this.macros.mayComeFrom(this.ctx, written)) {
      const key = nodeKey(this.ctx.file.path, written);
      importOutside(this.ctx, key, crate, written.text);
    }
  }

  /** States which crate the macro of a call or an attribute comes from, by the path it is written with, and says whether that says so. */
  emitOrigin(written: RustNode): boolean {
    if (written.type === "identifier") {
      return emitMacroName(this.ctx, written);
    }
    const { segments } = pathSegments(written);
    if (!leadOutside(targetsOf(this.ctx, written, segments))) {
      return false;
    }
    emitPathRead(this.ctx, written);
    return true;
  }
}

function cratesTakenFrom(modules: readonly RustModule[]): string[] {
  return modules.flatMap(({ externCrates }) =>
    [...externCrates.values()]
      .flat()
      .flatMap(({ crate, takesMacros }) => (takesMacros ? [crate] : [])),
  );
}

function targetsOf(
  ctx: RustFactContext,
  written: RustNode,
  segments: readonly string[],
): OneUseTarget[] {
  return ctx.places.readersAt(written).flatMap((reader) =>
    ctx.paths.resolve(
      {
        segments,
        absolute: false,
        cfgTest: reader.testOnly,
        predicates: reader.predicates,
      },
      reader.module,
    ),
  );
}

function leadOutside(targets: readonly OneUseTarget[]): boolean {
  return (
    targets.length > 0 && targets.every((target) => OUTSIDE.has(target.kind))
  );
}
