// decoratedMembers.ts: the decorated callables a class declares.
//
// A NestJS handler is usually a method. A class that wants `this` bound
// without writing a constructor writes the same handler as a property
// set to an arrow, and the framework calls it the same way. Reading
// only the methods loses the second spelling, so both discovery
// handlers ask this instead.

import { Node } from "ts-morph";

import { recordFileDependency } from "../depTracking.js";
import { memberNameOf } from "../walk/propertyName.js";
import { classChain } from "./classChain.js";
import { importedNamesOf } from "./importScan.js";
import { toFunctionRoot } from "./shared.js";

import type {
  ClassDeclaration,
  Decorator,
  MethodDeclaration,
  PropertyDeclaration,
  SourceFile,
} from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";

/** A class member with one of the decorators asked about. */
export interface DecoratedCallable {
  /**
   * The function the member is: the method itself, or the arrow a
   * property is set to. Everything downstream reads a body and
   * parameters off this, and both spellings give the same ones.
   */
  func: FunctionRoot;
  name: string;
  /** Which of the names asked about this member carries. */
  standsFor: string;
  decorator: Decorator;
}

/**
 * The members of `cls` decorated with one of `decoratorNames`, in
 * source order. The first name on a member wins, which is what a class
 * that spells two route verbs on one member means anyway.
 */
/**
 * The declared decorator names as this file spells them. An import
 * written `import { Get as HttpGet }` decorates members as `@HttpGet`,
 * so matching runs on the local spelling and the map gives back the
 * canonical name a pack's tables are keyed by.
 */
export function importedDecoratorLocals(
  sourceFile: SourceFile,
  acceptedModules: readonly string[],
  canonicalNames: readonly string[],
): Map<string, string> {
  const localToCanonical = new Map<string, string>();
  for (const [local, canonical] of importedNamesOf(
    sourceFile,
    acceptedModules,
  )) {
    if (canonicalNames.includes(canonical)) {
      localToCanonical.set(local, canonical);
    }
  }
  return localToCanonical;
}

export function decoratedCallablesOf(
  cls: ClassDeclaration,
  decoratorNames: string[],
): DecoratedCallable[] {
  const callables: DecoratedCallable[] = [];
  for (const member of cls.getMembers()) {
    if (
      !Node.isMethodDeclaration(member) &&
      !Node.isPropertyDeclaration(member)
    ) {
      continue;
    }
    const func = callableOf(member);
    if (func === null) {
      continue;
    }
    for (const candidate of decoratorNames) {
      const decorator = member.getDecorator(candidate);
      if (decorator === undefined) {
        continue;
      }
      callables.push({
        func,
        name: memberNameOf(member),
        standsFor: candidate,
        decorator,
      });
      break;
    }
  }
  return callables;
}

export interface InheritedDecoratedCallable extends DecoratedCallable {
  /** The framework's own name for the decorator, before any import alias. */
  canonicalName: string;
}

/**
 * The decorated callables `cls` serves, starting with its own members
 * and then each project base class it extends. A nearer class's member
 * under a name shadows any base member of that name.
 */
export function inheritedDecoratedCallablesOf(
  cls: ClassDeclaration,
  acceptedModules: readonly string[],
  canonicalNames: readonly string[],
  resolution: ResolutionStore | undefined,
  localsByFile: Map<SourceFile, Map<string, string>> = new Map(),
): InheritedDecoratedCallable[] {
  const chain = resolution === undefined ? [cls] : classChain(cls, resolution);
  const clsFile = cls.getSourceFile();
  const seenNames = new Set<string>();
  const callables: InheritedDecoratedCallable[] = [];

  for (const owner of chain) {
    const ownerFile = owner.getSourceFile();
    if (ownerFile !== clsFile) {
      recordFileDependency(ownerFile.getFilePath());
    }
    let locals = localsByFile.get(ownerFile);
    if (locals === undefined) {
      locals = importedDecoratorLocals(
        ownerFile,
        acceptedModules,
        canonicalNames,
      );
      localsByFile.set(ownerFile, locals);
    }

    for (const member of owner.getMembers()) {
      if (
        !Node.isMethodDeclaration(member) &&
        !Node.isPropertyDeclaration(member)
      ) {
        continue;
      }
      const name = memberNameOf(member);
      if (seenNames.has(name)) {
        continue;
      }
      seenNames.add(name);
      if (locals.size === 0) {
        continue;
      }
      const func = callableOf(member);
      if (func === null) {
        continue;
      }
      for (const [candidate, canonicalName] of locals) {
        const decorator = member.getDecorator(candidate);
        if (decorator === undefined) {
          continue;
        }
        callables.push({
          func,
          name,
          standsFor: candidate,
          canonicalName,
          decorator,
        });
        break;
      }
    }
  }
  return callables;
}

/**
 * The function a class member is, or null when the member is set to
 * something other than a function. A property initialised with a
 * config object is not a handler however it is decorated.
 */
function callableOf(
  member: MethodDeclaration | PropertyDeclaration,
): FunctionRoot | null {
  if (Node.isMethodDeclaration(member)) {
    return toFunctionRoot(member);
  }
  const held = member.getInitializer();
  return held === undefined ? null : toFunctionRoot(held);
}
