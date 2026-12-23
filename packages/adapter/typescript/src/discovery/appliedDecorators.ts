/**
 * The framework decorators in effect on a class, a method or a
 * parameter: the ones written there, and the ones a project's own
 * decorator applies.
 *
 * A codebase that puts the same guard and status on many routes writes
 * `Auth = () => applyDecorators(UseGuards(AuthGuard), HttpCode(204))`
 * and applies `@Auth()`. A decorator from a package is left alone, since
 * the run has no source for it.
 */

import { loadedFileOf, moduleLoadsOf } from "../facts/moduleLoads.js";
import { isInExternalCode } from "../resolve/unfollowedCall.js";
import { importedDecoratorLocals } from "./decoratedMembers.js";
import {
  type AppliedDecorator,
  decoratorsAppliedBy,
} from "./decoratorComposition.js";

import type { Decorator, SourceFile } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

/** Anything a decorator can be on. */
interface Decorated {
  getDecorators(): Decorator[];
}

/** One file's decorators, asked about by the framework's names for them. */
export class AppliedDecorators {
  /** The framework's own, by the name this file imports each as. */
  private readonly imported: ReadonlyMap<string, string>;
  private readonly byText = new Map<string, AppliedDecorator[]>();

  constructor(
    private readonly sourceFile: SourceFile,
    private readonly names: readonly string[],
    private readonly modules: string[],
    private readonly resolution: ResolutionStore | undefined,
  ) {
    this.imported = importedDecoratorLocals(sourceFile, modules, names);
  }

  /** In the order they run, which is from the declaration up. */
  on(decorated: Decorated): AppliedDecorator[] {
    return decorated
      .getDecorators()
      .reverse()
      .flatMap((decorator) => this.appliedBy(decorator));
  }

  /** The framework decorators that applying this one applies. */
  appliedBy(decorator: Decorator): AppliedDecorator[] {
    const name = this.imported.get(decorator.getName());
    if (name !== undefined) {
      const args = decorator
        .getArguments()
        .map((node) => ({ node, calls: [] }));
      return [{ name, args, from: decorator }];
    }

    const text = decorator.getText();
    const known = this.byText.get(text);
    if (known !== undefined) {
      return known;
    }
    const applied =
      this.resolution === undefined || this.isFromPackage(decorator)
        ? []
        : decoratorsAppliedBy(
            decorator,
            this.names,
            this.modules,
            this.resolution,
          );
    this.byText.set(text, applied);
    return applied;
  }

  /** Whether a package other than the framework exports the decorator. */
  private isFromPackage(decorator: Decorator): boolean {
    const [root] = decorator.getFullName().split(".");
    const load = moduleLoadsOf(this.sourceFile).find((one) =>
      one.names.some((name) => name.local === root),
    );
    if (load === undefined || this.modules.includes(load.specifier)) {
      return false;
    }
    const file = loadedFileOf(load);
    return file === undefined || isInExternalCode(file);
  }
}
