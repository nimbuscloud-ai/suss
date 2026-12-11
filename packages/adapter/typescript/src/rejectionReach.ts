/**
 * rejectionReach.ts, whether the framework hands an async unit's
 * rejected promise to the error handlers.
 *
 * A throw in an async function leaves it as a rejected promise. Express
 * 5 passes that to the error handlers as it does a throw. Express 4
 * drops it, so the request hangs and Node reports an unhandled
 * rejection. Projects on Express 4 often patch that: a side-effect
 * import of express-async-errors patches the router in the package
 * that makes the import, and a wrapper such
 * as express-async-handler's, or one the project writes, catches the
 * rejection and passes it to `next`. The pack says which version starts
 * passing rejections on, which modules patch it and which library
 * wrappers do it. A wrapper the project writes is read, and one suss
 * can't read may catch the rejection itself on any version.
 */

import path from "node:path";

import {
  type CallExpression,
  type FileSystemHost,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";

import {
  createVersionReader,
  type DeclaredVersion,
} from "./declaredVersion.js";
import { recordFileDependency } from "./depTracking.js";
import { functionNameOrAnon } from "./discovery/graphqlShared.js";
import { importDeclarationsOf } from "./discovery/importScan.js";
import { stringValueOf } from "./discovery/resolveValue.js";
import { findEnclosingFunction, isFunctionRoot } from "./discovery/shared.js";
import { parameterPositionOf } from "./terminals/shared.js";
import { climbSyntax, peelSyntax } from "./walk/unwrap.js";

import type { RejectionReach } from "@suss/behavioral-ir";
import type { AsyncRejections, PatternPack } from "@suss/extractor";
import type { FunctionRoot } from "./conditions.js";
import type { DiscoveredUnit } from "./discovery/shared.js";
import type { ResolutionStore } from "./facts/store.js";

export interface RejectionReader {
  /** Undefined where the framework surely hands the unit's rejections on, or the unit is not async. */
  reachOf(unit: DiscoveredUnit, pack: PatternPack): RejectionReach | undefined;
}

export function createRejectionReader(
  host: FileSystemHost,
  sourceFiles: readonly SourceFile[],
  resolution: ResolutionStore | undefined,
): RejectionReader {
  const versionOf = createVersionReader(host);
  const importers = new Map<string, string[]>();
  const importersOf = (modules: readonly string[]): string[] => {
    const key = modules.join("\u0000");
    const found =
      importers.get(key) ?? filesImportingAny(sourceFiles, modules, resolution);
    importers.set(key, found);
    return found;
  };

  // In a workspace, a patch changes only the process of the package whose code imports it.
  const patchedIn = (
    rule: AsyncRejections,
    declared: DeclaredVersion | null,
  ): string | null => {
    const files = importersOf(rule.patchedBy ?? []);
    if (declared === null) {
      return files[0] ?? null;
    }
    const inPackage = files.find(
      (file) =>
        versionOf(path.dirname(file), rule.package)?.packageDir ===
        declared.packageDir,
    );
    return inPackage ?? null;
  };
  return {
    reachOf(unit, pack) {
      const rule = pack.asyncRejections;
      const func = unit.func;
      if (rule === undefined || func === null || !isAsync(func)) {
        return undefined;
      }
      const wrapping = wrappingOf(unit, func, rule, resolution);
      if (wrapping === "handsOn") {
        return undefined;
      }

      // A wrapper may catch the rejection itself, whatever the router does with one.
      if (typeof wrapping === "object") {
        return { reachHandlers: "maybe", reason: wrapperMayCatch(wrapping) };
      }
      const fromDir = path.dirname(func.getSourceFile().getFilePath());
      const declared = versionOf(fromDir, rule.package);
      const patch = patchedIn(rule, declared);
      if (patch !== null) {
        recordFileDependency(patch);
        return undefined;
      }
      const major = declared?.major ?? null;
      if (major !== null && major >= rule.handledFrom) {
        return undefined;
      }
      if (declared === null || major === null) {
        return { reachHandlers: "maybe", reason: unknownVersion(rule) };
      }
      return droppedRejection(declared, rule, wrapping);
    },
  };
}

function wrapperMayCatch(wrapping: { unreadCall: string }): string {
  return `this async function is passed through ${wrapping.unreadCall} before it is registered, and suss couldn't tell whether that passes a rejection on to the error handlers or catches it`;
}

function unknownVersion(rule: AsyncRejections): string {
  return `suss couldn't read which version of ${rule.package} the project declares, and only ${rule.handledFrom} and later pass a rejected promise to the error handlers`;
}

/**
 * How the function was registered, where that decides whether its
 * rejection is passed on: as written, through a call that passes it on,
 * through a call suss saw and couldn't read, or in a way suss couldn't
 * tell.
 */
type Wrapping = "handsOn" | "direct" | "unknown" | { unreadCall: string };

function droppedRejection(
  declared: DeclaredVersion,
  rule: AsyncRejections,
  wrapping: "direct" | "unknown",
): RejectionReach {
  const dropped = `the project declares ${rule.package} ${declared.range}, which doesn't pass a rejected promise to the error handlers`;
  return wrapping === "direct"
    ? {
        reachHandlers: "no",
        reason: `${dropped}, so a throw in this async function reaches none of them`,
      }
    : {
        reachHandlers: "maybe",
        reason: `${dropped} unless something catches it, and suss couldn't tell what this async function is passed through before it is registered`,
      };
}

/**
 * Whether the function was passed through something that catches its
 * rejection and hands it on before it was registered, or registered as
 * written.
 */
function wrappingOf(
  unit: DiscoveredUnit,
  func: FunctionRoot,
  rule: AsyncRejections,
  resolution: ResolutionStore | undefined,
): Wrapping {
  const call = callPassedThrough(unit, func, resolution);
  if (call === "direct" || call === "unknown") {
    return call;
  }

  const callee = call.getExpression();
  if (handedOnByLibrary(callee, rule, resolution)) {
    return "handsOn";
  }
  const wrapper = resolution?.resolveCalledFunction(callee) ?? null;
  const returned =
    wrapper !== null && isFunctionRoot(wrapper)
      ? returnedFunctions(wrapper)
      : [];
  // A factory that builds the route function and returns it passes nothing through.
  if (returned.includes(func)) {
    return "direct";
  }
  if (returned.some((one) => handsRejectionOn(one, rule.continuationParam))) {
    return "handsOn";
  }
  return { unreadCall: callee.getText() };
}

/**
 * The call the function was passed to before it was registered, or
 * "direct" when it was registered as written, or "unknown".
 */
function callPassedThrough(
  unit: DiscoveredUnit,
  func: FunctionRoot,
  resolution: ResolutionStore | undefined,
): CallExpression | "direct" | "unknown" {
  const registered = registeredArgumentOf(unit);
  if (registered === undefined) {
    return wrapperFactoryAround(func, resolution) ?? "unknown";
  }
  if (Node.isCallExpression(registered)) {
    return registered;
  }
  if (registered === func) {
    return "direct";
  }
  const around = callAround(func);
  if (around !== undefined) {
    return around;
  }
  const written = Node.isPropertyAccessExpression(registered)
    ? registered.getName()
    : registered.getText();
  return written === functionNameOrAnon(func) ? "direct" : "unknown";
}

function registeredArgumentOf(unit: DiscoveredUnit): Node | undefined {
  const peeled = (node: Node | undefined) =>
    node === undefined ? undefined : peelSyntax(node);
  if (unit.registeredArgument !== undefined) {
    return peeled(unit.registeredArgument);
  }
  if (unit.registeredBy?.as !== "lastArgument") {
    return undefined;
  }
  return peeled(unit.registeredBy.call.getArguments().at(-1));
}

/**
 * The call around a unit whose registration suss read out of a helper:
 * one to a project function that gives back a function, which is what
 * the helper registers in its place. A call to the helper itself gives
 * back nothing.
 */
function wrapperFactoryAround(
  func: FunctionRoot,
  resolution: ResolutionStore | undefined,
): CallExpression | undefined {
  const around = callAround(func);
  const called =
    around === undefined
      ? null
      : (resolution?.resolveCalledFunction(around.getExpression()) ?? null);
  return called !== null &&
    isFunctionRoot(called) &&
    returnedFunctions(called).length > 0
    ? around
    : undefined;
}

/** `wrap(async (req, res) => ...)`: the call a function is written as an argument of. */
function callAround(func: FunctionRoot): CallExpression | undefined {
  const child = climbSyntax(func);
  const parent = child.getParent();
  return parent !== undefined &&
    Node.isCallExpression(parent) &&
    parent.getArguments().includes(child)
    ? parent
    : undefined;
}

function handedOnByLibrary(
  callee: Node,
  rule: AsyncRejections,
  resolution: ResolutionStore | undefined,
): boolean {
  return (rule.handedOnBy ?? []).some(
    ({ module, name }) =>
      resolution?.importedAsOf(callee, [module]).includes(name) === true,
  );
}

/** The functions a wrapper factory gives back. */
function returnedFunctions(factory: FunctionRoot): FunctionRoot[] {
  if (Node.isArrowFunction(factory)) {
    const body = peelSyntax(factory.getBody());
    if (isFunctionRoot(body)) {
      return [body];
    }
  }
  return factory
    .getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .filter((statement) => findEnclosingFunction(statement) === factory)
    .flatMap((statement) => {
      const value = statement.getExpression();
      const returned = value === undefined ? undefined : peelSyntax(value);
      return returned !== undefined && isFunctionRoot(returned)
        ? [returned]
        : [];
    });
}

/**
 * Whether the function passes a rejection to its continuation:
 * `.catch(next)`, `.then(ok, next)`, either with a callback that calls
 * `next(err)`, or a `catch` block that calls `next(err)`.
 */
function handsRejectionOn(fn: FunctionRoot, position: number): boolean {
  const isNext = (node: Node | undefined): boolean =>
    node !== undefined && parameterPositionOf(node, fn) === position;
  const callsNext = (scope: Node): boolean =>
    scope
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .some(
        (call) =>
          isNext(call.getExpression()) && call.getArguments().length > 0,
      );
  for (const call of fn.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const handler = rejectionCallbackOf(call);
    if (handler !== undefined && (isNext(handler) || callsNext(handler))) {
      return true;
    }
  }
  return fn
    .getDescendantsOfKind(SyntaxKind.CatchClause)
    .some((clause) => callsNext(clause.getBlock()));
}

/** The callback `.catch(cb)` or `.then(ok, cb)` runs with a rejection. */
function rejectionCallbackOf(call: Node): Node | undefined {
  if (!Node.isCallExpression(call)) {
    return undefined;
  }
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) {
    return undefined;
  }
  const position = REJECTION_CALLBACK_AT.get(callee.getName());
  return position === undefined ? undefined : call.getArguments()[position];
}

/** By promise method, the argument that runs on a rejection. */
const REJECTION_CALLBACK_AT: ReadonlyMap<string, number> = new Map([
  ["catch", 0],
  ["then", 1],
]);

function isAsync(func: FunctionRoot): boolean {
  return Node.isAsyncable(func) && func.isAsync();
}

/** The project files that import one of the modules, for its side effects or otherwise. */
function filesImportingAny(
  sourceFiles: readonly SourceFile[],
  modules: readonly string[],
  resolution: ResolutionStore | undefined,
): string[] {
  if (modules.length === 0) {
    return [];
  }
  const scan = resolution === undefined ? {} : { resolution };
  return sourceFiles
    .filter(
      (sourceFile) =>
        importDeclarationsOf(sourceFile, modules, scan).length > 0 ||
        requiresAny(sourceFile, modules, resolution),
    )
    .map((sourceFile) => sourceFile.getFilePath());
}

/** `require("express-async-errors")` as a statement of its own. */
function requiresAny(
  sourceFile: SourceFile,
  modules: readonly string[],
  resolution: ResolutionStore | undefined,
): boolean {
  return sourceFile.getStatements().some((statement) => {
    const call = Node.isExpressionStatement(statement)
      ? statement.getExpression()
      : undefined;
    if (call === undefined || !Node.isCallExpression(call)) {
      return false;
    }
    const [specifier] = call.getArguments();
    if (
      call.getExpression().getText() !== "require" ||
      specifier === undefined
    ) {
      return false;
    }
    const required = stringValueOf(specifier, resolution);
    return required !== null && modules.includes(required);
  });
}
