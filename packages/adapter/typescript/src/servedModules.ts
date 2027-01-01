/**
 * What a decorator-wired framework such as NestJS brings in from other
 * packages through its module declarations, such as `@Module({ imports:
 * [ExternalModule.forRoot()] })` or a static factory method on a module
 * class returning `{ module: LocalModule, imports: [...] }`.
 *
 * Modules and controllers declared in the project itself are read by
 * route discovery and add no entry here. Packages the pack lists as
 * adding no route are skipped; packages with a known prefix add that
 * path; any other installed or listed package leaves a package entry
 * with `mayNotServe` so missing-route and unimplemented-contract
 * findings lower to low confidence naming the module.
 */

import { Node, SyntaxKind } from "ts-morph";

import { pathsUnder } from "@suss/behavioral-ir";

import { importedDecoratorLocals } from "./discovery/decoratedMembers.js";
import { listedValuesOf } from "./discovery/mountLoop.js";
import { type PackageOf, packageValuesIn } from "./discovery/packageValues.js";
import {
  arrayElementsOf,
  objectLiteralOf,
  propertyOf,
  stringValueOf,
} from "./discovery/resolveValue.js";
import { firstLine } from "./servedPatterns.js";
import { inTestFile } from "./testCode.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type {
  PackageAdds,
  RunReads,
  ServedBesideDeclaration,
  ServedModules,
} from "@suss/extractor";
import type {
  ClassDeclaration,
  ObjectLiteralExpression,
  SourceFile,
} from "ts-morph";
import type { ResolutionStore } from "./facts/store.js";

export interface ModuleScanRun {
  sourceFiles: readonly SourceFile[];
  store: ResolutionStore;
  reads: RunReads;
}

export function moduleEntries(
  declared: ServedBesideDeclaration,
  run: ModuleScanRun,
): ServedBesideEntry[] {
  if (declared.modules === undefined) {
    return [];
  }
  const spec = declared.modules;
  const acceptedModules = [spec.importModule].flat();
  const manifests = new Set<string>();
  const packageOf = packageValuesIn(
    run.store,
    new Set(acceptedModules),
  )(manifests);
  const found: ServedBesideEntry[] = [];
  for (const sourceFile of run.sourceFiles) {
    if (inTestFile(sourceFile) || sourceFile.getClasses().length === 0) {
      continue;
    }
    const locals = importedDecoratorLocals(sourceFile, acceptedModules, [
      spec.decorator,
    ]);
    if (locals.size === 0) {
      continue;
    }
    run.reads.file(sourceFile.getFilePath());
    const forwards = importedDecoratorLocals(
      sourceFile,
      acceptedModules,
      spec.forwardWrappers ?? [],
    );
    for (const cls of sourceFile.getClasses()) {
      for (const object of moduleObjectsOf(cls, locals, run.store)) {
        found.push(
          ...entriesInModuleObject(
            object,
            spec,
            declared.packages ?? {},
            forwards,
            packageOf,
            run.store,
          ),
        );
      }
    }
  }
  for (const manifest of manifests) {
    run.reads.file(manifest);
  }
  return [
    ...new Map(found.map((entry) => [JSON.stringify(entry), entry])).values(),
  ];
}

function moduleObjectsOf(
  cls: ClassDeclaration,
  locals: ReadonlyMap<string, string>,
  resolution: ResolutionStore,
): ObjectLiteralExpression[] {
  const decorators = cls
    .getDecorators()
    .filter((decorator) => locals.has(decorator.getName()));
  if (decorators.length === 0) {
    return [];
  }
  const fromDecorators = decorators.flatMap((decorator) => {
    const [first] = decorator.getArguments();
    const object =
      first === undefined ? null : objectLiteralOf(first, resolution);
    return object === null ? [] : [object];
  });
  const fromFactories = cls
    .getMethods()
    .filter((method) => method.isStatic())
    .flatMap((method) =>
      method
        .getDescendantsOfKind(SyntaxKind.ReturnStatement)
        .filter(
          (statement) =>
            statement.getFirstAncestor(Node.isFunctionLikeDeclaration) ===
            method,
        )
        .flatMap((statement) => {
          const expression = statement.getExpression();
          const object =
            expression === undefined
              ? null
              : objectLiteralOf(expression, resolution);
          return object === null ? [] : [object];
        }),
    );
  return [...fromDecorators, ...fromFactories];
}

function entriesInModuleObject(
  object: ObjectLiteralExpression,
  spec: ServedModules,
  packages: Readonly<Record<string, PackageAdds>>,
  forwards: ReadonlyMap<string, string>,
  packageOf: PackageOf,
  resolution: ResolutionStore,
): ServedBesideEntry[] {
  return spec.keys.flatMap((key) => {
    const prop = propertyOf(object, key, resolution);
    return prop === null
      ? []
      : itemsOf(prop, resolution).flatMap((item) => {
          const target = unwrapForward(item, forwards);
          const entry = entryFromItem(target, packages, packageOf, resolution);
          return entry === null ? [] : [entry];
        });
  });
}

function itemsOf(
  value: Node,
  resolution: ResolutionStore,
  seen = new Set<Node>(),
): Node[] {
  if (seen.has(value)) {
    return [];
  }
  seen.add(value);
  const listed = listedValuesOf(value, resolution);
  if (listed !== null) {
    return listed.values;
  }
  const elements = arrayElementsOf(value, resolution);
  if (elements === null) {
    return [value];
  }
  return elements.flatMap((element) =>
    Node.isSpreadElement(element)
      ? itemsOf(element.getExpression(), resolution, seen)
      : [element],
  );
}

function unwrapForward(
  item: Node,
  forwards: ReadonlyMap<string, string>,
): Node {
  if (!Node.isCallExpression(item)) {
    return item;
  }
  const callee = item.getExpression();
  if (!Node.isIdentifier(callee) || !forwards.has(callee.getText())) {
    return item;
  }
  const [callback] = item.getArguments();
  if (callback === undefined || !Node.isArrowFunction(callback)) {
    return item;
  }
  const body = callback.getBody();
  return Node.isBlock(body) ? item : body;
}

function entryFromItem(
  target: Node,
  packages: Readonly<Record<string, PackageAdds>>,
  packageOf: PackageOf,
  resolution: ResolutionStore,
): ServedBesideEntry | null {
  const from = packageOf(target);
  if (from?.listed !== true) {
    return null;
  }
  const adds = packages[from.name];
  const base: ServedBesideEntry = {
    by: "package",
    file: target.getSourceFile().getFilePath(),
    line: target.getStartLineNumber(),
    written: firstLine(target.getText()),
  };
  if (adds === undefined) {
    return {
      ...base,
      mayNotServe: `suss doesn't know whether the package ${from.name} serves routes`,
    };
  }
  if (typeof adds === "string") {
    return adds === "routes" ? base : null;
  }
  const set =
    adds.option === undefined
      ? undefined
      : optionValueOf(target, adds.option, resolution);
  const under = set === undefined ? adds.under : set;
  if (under === null) {
    return {
      ...base,
      mayNotServe: `suss couldn't read the path that the package ${from.name} serves`,
    };
  }
  return under === undefined ? null : { ...base, path: pathsUnder(under) };
}

function optionValueOf(
  target: Node,
  key: string,
  resolution: ResolutionStore,
): string | null | undefined {
  if (!Node.isCallExpression(target)) {
    return undefined;
  }
  const [first] = target.getArguments();
  const object =
    first === undefined ? null : objectLiteralOf(first, resolution);
  const prop = object === null ? null : propertyOf(object, key, resolution);
  return prop === null ? undefined : stringValueOf(prop, resolution);
}
