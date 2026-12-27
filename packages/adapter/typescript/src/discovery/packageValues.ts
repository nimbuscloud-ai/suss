/**
 * Which package a value comes from, however many calls and member reads
 * into the package it is made with, as `multer(options).none()` is.
 *
 * An import that doesn't resolve may be a package that isn't installed,
 * a path alias only the bundler knows, or a workspace package nobody
 * linked, and the last two are the project's own code. So a value counts
 * as a package's only when its import resolves into node_modules, or
 * when a package.json at or above the file lists the package and the
 * workspace doesn't have one of that name.
 */

import { isBuiltin } from "node:module";

import { Node, type SourceFile } from "ts-morph";

import { GLOBAL_MODULE } from "@suss/resolution";

import { createVersionReader, type VersionReader } from "../declaredVersion.js";
import { withReadsNoted } from "../depTracking.js";
import { runtimeLoadOf } from "../facts/commonJs.js";
import { packagePartOf, packagesDeclaring } from "../facts/extract.js";
import { aliasedInPaths, specifierTargets } from "../facts/specifierTargets.js";
import { peelValue } from "../walk/unwrap.js";
import { workspaceAt } from "../workspacePatterns.js";
import {
  functionValueOf,
  stringValueOf,
  writtenNodeOf,
} from "./resolveValue.js";

import type { ResolutionStore } from "../facts/store.js";

/** A package, and whether it is installed or listed in a package.json. */
export interface PackageValue {
  name: string;
  listed: boolean;
}

/** The package a value comes from, or null when it is likely the project's own. */
export type PackageOf = (value: Node) => PackageValue | null;

/** A version that points at the project's own code: `workspace:*`, `file:../routes`. */
const LOCAL_RANGE = /^(?:workspace|file|link|portal):/;

/** A name npm allows, which `@/routes`, `~/routes` and `#lib` aren't. */
const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

/**
 * `known` is each library a pack already found the project importing.
 * What comes back gives a reader that adds each manifest it reads to
 * `manifests`, since a change to one can change what it says.
 */
export function packageValuesIn(
  resolution: ResolutionStore,
  known: ReadonlySet<string>,
): (manifests: Set<string>) => PackageOf {
  const workspaceNames = new Map<string, ReadonlySet<string>>();
  let versionOf: VersionReader | undefined;

  const ownPackages = (dir: string): ReadonlySet<string> => {
    const names =
      workspaceNames.get(dir) ??
      new Set(workspaceAt(dir)?.packages.map((one) => one.name));
    workspaceNames.set(dir, names);
    return names;
  };

  const packageNamed = (
    specifier: string,
    file: SourceFile,
    manifests: Set<string>,
  ): PackageValue | null => {
    const name = packagePartOf(specifier);
    if (known.has(name)) {
      return { name, listed: true };
    }
    versionOf ??= createVersionReader(file.getProject());
    const read = versionOf;
    const { value: declared, reads } = withReadsNoted(() =>
      read(file.getDirectoryPath(), name),
    );
    for (const manifest of reads.files()) {
      manifests.add(manifest);
    }
    if (declared !== null) {
      const own =
        LOCAL_RANGE.test(declared.range) ||
        ownPackages(declared.packageDir).has(name);
      return own ? null : { name, listed: true };
    }

    const mayBePackage =
      PACKAGE_NAME.test(name) &&
      !isBuiltin(specifier) &&
      !aliasedInPaths(specifier, file.getProject().getCompilerOptions()) &&
      !ownPackages(file.getDirectoryPath()).has(name);
    return mayBePackage ? { name, listed: false } : null;
  };

  /** The package behind a module key, which is a path for an import that resolved. */
  const packageAt = (
    key: string,
    file: SourceFile,
    manifests: Set<string>,
  ): PackageValue | null => {
    const installed = packagesDeclaring(key).at(-1);
    if (installed !== undefined) {
      return { name: installed, listed: true };
    }
    return isPath(key) ? null : packageNamed(key, file, manifests);
  };

  return (manifests) => (value) => {
    const seen = new Set<Node>();
    let current = value;
    while (!seen.has(current)) {
      seen.add(current);
      const root = madeFrom(writtenNodeOf(current, resolution) ?? current);
      const required = requiredModule(root);
      if (required !== null) {
        return packageAt(required, root.getSourceFile(), manifests);
      }

      if (
        !Node.isIdentifier(root) ||
        functionValueOf(root, resolution) !== null
      ) {
        return null;
      }

      const modules = resolution.modulesBehind(root);
      const file = root.getSourceFile();
      const unlisted: (PackageValue | null)[] = [];
      for (const module of modules) {
        // `new RegExp(…)` comes from the language, which no package.json lists.
        if (module === GLOBAL_MODULE) {
          return null;
        }

        const found = packageAt(module, file, manifests);
        if (found?.listed === true) {
          return found;
        }

        if (!isPath(module)) {
          unlisted.push(foundInProject(module, modules, file) ? null : found);
        }
      }
      if (modules.length > 0) {
        return unlisted.includes(null) ? null : (unlisted[0] ?? null);
      }
      current = root;
    }
    return null;
  };
}

function isPath(module: string): boolean {
  return /^[./]/.test(module);
}

/**
 * Whether one of a value's modules is a file the bare specifier leads to
 * through `baseUrl`, as `src/config` does. The path of one that didn't
 * resolve has no extension, so it equals the target and doesn't count.
 */
function foundInProject(
  specifier: string,
  modules: readonly string[],
  file: SourceFile,
): boolean {
  const targets = specifierTargets(
    file.getFilePath(),
    specifier,
    file.getProject().getCompilerOptions(),
  );
  return targets.some((target) =>
    modules.some(
      (module) =>
        module.startsWith(`${target}.`) || module.startsWith(`${target}/`),
    ),
  );
}

/** What a chain of calls and member reads starts from, stopping at a `require` or an `import()`. */
function madeFrom(value: Node): Node {
  let current = peelValue(value);
  while (
    requiredModule(current) === null &&
    (Node.isCallExpression(current) ||
      Node.isNewExpression(current) ||
      Node.isPropertyAccessExpression(current) ||
      Node.isElementAccessExpression(current))
  ) {
    current = peelValue(current.getExpression());
  }
  return current;
}

/** The module a `require("cors")` or an `import("cors")` loads, or null for any other value. */
export function requiredModule(value: Node): string | null {
  return runtimeLoadOf(value)?.specifier ?? moduleOfTypedRequire(value);
}

/** The same for a file without Node's types, which writes `declare const require: any` itself. */
function moduleOfTypedRequire(value: Node): string | null {
  if (
    !Node.isCallExpression(value) ||
    value.getExpression().getText() !== "require"
  ) {
    return null;
  }
  const module = value.getArguments()[0];
  return module === undefined ? null : stringValueOf(module, undefined);
}
