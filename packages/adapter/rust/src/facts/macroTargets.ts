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

import type { MacroTarget } from "../macros/forms.js";
import type { MacroArm } from "../macros/rules.js";
import type { ProjectModules } from "../modules.js";
import type { RustNode } from "../parser.js";
import type { CrateTarget } from "../project.js";
import type { RustFactContext } from "./names.js";

const OUTSIDE: ReadonlySet<string> = new Set(["standard", "external"]);

const NOTHING_KNOWN: MacroTarget = { standard: null, arms: null };

/** The arms of the project's own macros, by crate and then by name. */
export class ProjectMacros {
  private readonly byCrate = new Map<CrateTarget, Map<string, MacroArm[]>>();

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
    }
  }

  /** What the macro a call is written with goes to. */
  targetOf(ctx: RustFactContext, invocation: RustNode): MacroTarget {
    const segments = macroPathOf(invocation).split("::");
    const name = segments.at(-1) ?? "";
    const readers = ctx.places.readersAt(invocation);
    if (segments.length === 1) {
      const crates = readers.map((reader) => reader.module.crate);
      return (
        this.definedIn(crates, name) ?? {
          standard: listedMacro(name),
          arms: null,
        }
      );
    }
    const targets = readers.flatMap((reader) =>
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
    if (
      targets.length > 0 &&
      targets.every((target) => OUTSIDE.has(target.kind))
    ) {
      return { standard: listedMacro(name), arms: null };
    }
    const crates = targets.flatMap((target) =>
      target.kind === "module" ? [target.module.crate] : [],
    );
    return this.definedIn(crates, name) ?? NOTHING_KNOWN;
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
}
