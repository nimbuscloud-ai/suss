/**
 * What an application or one of its modules puts around routes, in files
 * with no route in them.
 *
 * NestJS takes a guard for every route from `app.useGlobalGuards(...)` or
 * a module's `{ provide: APP_GUARD, useClass }`, and middleware from
 * `app.use(...)` and `consumer.apply(...).forRoutes(...)`. In a run with
 * several applications, a registration counts for a controller only when
 * one bootstrap imports both of their files, or none imports one of them.
 *
 * Middleware from a package is left out, as it is for Express. Most of it
 * parses, logs or sets headers, and a gap for it on every route would hide
 * the project's own.
 */

import { Node, type SourceFile } from "ts-morph";

import { fieldValueOf, literalOf, type Value } from "@suss/values";

import { recordMountPrefix } from "../depTracking.js";
import { compareText } from "../shapes/typeText.js";
import { inTestFile } from "../testCode.js";
import { evaluatedValue } from "../values/evaluator.js";
import {
  applicationsMadeIn,
  isApplication,
  isFactoryCall,
  routeListed,
} from "./globalPrefix.js";
import { importedFromPackage } from "./importScan.js";
import {
  entriesOf,
  type ListedForm,
  type ListedWrapper,
  type WrapperReading,
  wrapperListed,
} from "./listedWrappers.js";
import {
  couldNameAValue,
  functionValueOf,
  propertyOf,
  writtenNodeOf,
} from "./resolveValue.js";
import { leftmostName } from "./wrappedExport.js";
import { factoryStopOf } from "./wrapperFactory.js";

import type { RouteMiddlewareForm, RouteWrapperForms } from "@suss/extractor";
import type { CallExpression, ObjectLiteralExpression } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";
import type { BoundExpression } from "./boundExpression.js";
import type { MountPrefixIndex } from "./registrationCall.js";

/** A route in a middleware's registration. Null for a path or a method suss couldn't read. */
export interface CoveredRoute {
  path: string | null;
  /** The verb, with `*` for every verb. */
  method: string | null;
  /** It also covers every path under this one. */
  andBelow?: true;
  /** It gives a version, which suss doesn't read. */
  versioned?: true;
}

/** Which routes a middleware runs for. */
export interface MiddlewareRoutes {
  /** Set for one the application takes itself. Its paths include the global prefix, and it runs before what a module registers. */
  onApplication?: true;
  controllers: { file: string; name: string }[];
  covers: CoveredRoute[];
  leavesOut: CoveredRoute[];
}

export interface RegisteredWrapper extends ListedWrapper {
  /** Set for a middleware. Anything else registered away from a route runs for every route. */
  routes?: MiddlewareRoutes;
}

/** What a run's files register, by the controller file it is asked about. */
export interface WrapperRegistrations {
  appliedTo(filePath: string): readonly RegisteredWrapper[];
}

const KEY_START = "around:";

/** What the run's registrations for one pattern are keyed by. */
export function wrapperRegistrationsKey(forms: RouteWrapperForms): string {
  const { importModule, importName, factory } = forms.application;
  return `${KEY_START}${importModule}:${importName}.${factory}()`;
}

/**
 * What is registered around the routes of one file, recorded as an
 * assumption of that file. It comes from other files, so a cached walk is
 * redone when one of them changes it.
 */
export function registeredAround(
  index: MountPrefixIndex | undefined,
  forms: RouteWrapperForms,
  sourceFile: SourceFile,
): readonly RegisteredWrapper[] {
  const key = wrapperRegistrationsKey(forms);
  const file = sourceFile.getFilePath();
  const found = index?.wrapperRegistrations?.get(key)?.appliedTo(file) ?? [];
  recordMountPrefix(`${key}|${file}`, describeRegistered(found));
  return found;
}

/** Whether a recorded assumption is about registrations rather than a mount. */
export function isWrapperRegistrationsKey(id: string): boolean {
  return id.startsWith(KEY_START);
}

/** What a recorded assumption about one file's registrations would say now. */
export function describeRegistrationsFor(
  id: string,
  registrations: ReadonlyMap<string, WrapperRegistrations>,
): string {
  const end = id.indexOf("|");
  const found = registrations.get(id.slice(0, end));
  return describeRegistered(found?.appliedTo(id.slice(end + 1)) ?? []);
}

function describeRegistered(found: readonly RegisteredWrapper[]): string {
  return found.length === 0 ? "" : JSON.stringify(found);
}

/** Every registration these files make, or null when they make none. */
export function wrapperRegistrationsIn(
  files: readonly SourceFile[],
  reading: WrapperReading,
): WrapperRegistrations | null {
  const { forms, resolution } = reading;
  const production = files
    .filter((file) => !inTestFile(file))
    .sort((a, b) => compareText(a.getFilePath(), b.getFilePath()));
  const registered = production.flatMap((file) => {
    const wrappers = registeredIn(file, reading);
    return wrappers.length === 0 ? [] : [{ file, wrappers }];
  });
  if (registered.length === 0) {
    return null;
  }

  const bootstraps = new Set(
    production.filter(
      (file) => applicationsMadeIn(file, forms, resolution) > 0,
    ),
  );
  const bootstrapsOf = (file: SourceFile): readonly SourceFile[] =>
    bootstraps.has(file) ? [file] : resolution.filesReaching(bootstraps, file);
  const byPath = new Map<string, SourceFile>(
    files.map((file) => [file.getFilePath(), file]),
  );
  const appliedByPath = new Map<string, readonly RegisteredWrapper[]>();

  const appliedIn = (filePath: string): RegisteredWrapper[] => {
    const target = byPath.get(filePath);
    const serving =
      bootstraps.size < 2 || target === undefined ? [] : bootstrapsOf(target);
    return registered.flatMap(({ file, wrappers }) => {
      const own = serving.length === 0 ? [] : bootstrapsOf(file);
      const shared = own.some((one) => serving.includes(one));
      return own.length === 0 || shared ? wrappers : [];
    });
  };

  return {
    appliedTo(filePath) {
      const applied = appliedByPath.get(filePath) ?? appliedIn(filePath);
      appliedByPath.set(filePath, applied);
      return applied;
    },
  };
}

function registeredIn(
  sourceFile: SourceFile,
  reading: WrapperReading,
): RegisteredWrapper[] {
  const { forms, middleware } = reading.forms;
  const text = sourceFile.getFullText();
  const mentioned = [
    middleware.covers,
    `.${middleware.onApplication.method}(`,
    ...forms.flatMap((form) => [form.applicationMethod, form.token]),
  ].some((name) => text.includes(name));
  if (!mentioned) {
    return [];
  }

  const found: { at: number; wrappers: RegisteredWrapper[] }[] = [];
  sourceFile.forEachDescendant((node) => {
    if (Node.isCallExpression(node)) {
      const callee = node.getExpression();
      // The last call of a chain is the outermost, so a call's start gives no order.
      const at = Node.isPropertyAccessExpression(callee)
        ? callee.getNameNode().getStart()
        : node.getStart();
      found.push({ at, wrappers: registeredByCall(node, reading) });
    }

    if (Node.isObjectLiteralExpression(node)) {
      const wrappers = registeredByProvider(node, reading);
      found.push({ at: node.getStart(), wrappers });
    }
  });
  return found
    .filter(({ wrappers }) => wrappers.length > 0)
    .sort((a, b) => a.at - b.at)
    .flatMap(({ wrappers }) => wrappers);
}

/** What `app.useGlobalGuards(...)` or a middleware chain registers. */
function registeredByCall(
  call: CallExpression,
  reading: WrapperReading,
): RegisteredWrapper[] {
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) {
    return [];
  }
  const { middleware } = reading.forms;
  if (callee.getName() === middleware.covers) {
    return registeredMiddleware(call, reading);
  }

  if (callee.getName() === middleware.onApplication.method) {
    return isOnApplication(call, reading)
      ? registeredOnApplication(call, reading)
      : [];
  }

  const form = reading.forms.forms.find(
    (one) => one.applicationMethod === callee.getName(),
  );
  return form === undefined || servesNoRoute(callee.getExpression(), reading)
    ? []
    : wrappersIn(call.getArguments(), form, reading);
}

/**
 * Whether the receiver is something else the framework made, as
 * `NestFactory.createMicroservice()` and `app.connectMicroservice()` do.
 * A receiver suss can't follow counts as the application, since only the
 * framework has these methods.
 */
function servesNoRoute(
  receiver: Node,
  { forms, resolution }: WrapperReading,
): boolean {
  const made = writtenNodeOf(receiver, resolution) ?? undefined;
  if (!Node.isCallExpression(made) || isFactoryCall(made, forms, resolution)) {
    return false;
  }
  const callee = made.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) {
    return false;
  }
  const { importModule, importName } = forms.application;
  const on = callee.getExpression();
  return (
    resolution.importedNamesOf(on, [importModule]).includes(importName) ||
    isApplication(on, forms, resolution)
  );
}

function wrappersIn(
  nodes: readonly Node[],
  form: ListedForm,
  reading: WrapperReading,
): ListedWrapper[] {
  return entriesOf(unbound(nodes), reading.resolution).flatMap(
    (entry) => wrapperListed(entry, form, reading) ?? [],
  );
}

function unbound(nodes: readonly Node[]): BoundExpression[] {
  return nodes.map((node) => ({ node, calls: [] }));
}

/** What `{ provide: APP_GUARD, useClass: RolesGuard }` registers. */
function registeredByProvider(
  object: ObjectLiteralExpression,
  reading: WrapperReading,
): RegisteredWrapper[] {
  const { resolution } = reading;
  const { forms, provider } = reading.forms;
  const token = propertyOf(object, provider.tokenKey, undefined);
  const names =
    token === null
      ? []
      : resolution.importedAsOf(token, [provider.importModule]);
  const form = forms.find((one) => names.includes(one.token));
  if (token === null || form === undefined) {
    return [];
  }

  const value = provider.valueKeys
    .map((key) => propertyOf(object, key, resolution))
    .find((one) => one !== null);
  const registered =
    value === undefined || value === null
      ? token
      : builtByFactory(value, resolution);
  return wrappersIn([registered], form, reading);
}

/** What a provider's `useFactory` returns, when it returns one thing. Any other value comes back as it is. */
function builtByFactory(value: Node, resolution: ResolutionStore): Node {
  const factory = functionValueOf(value, resolution);
  const returned = factory === null ? [] : resolution.returnedValuesOf(factory);
  const [only] = returned;
  return only !== undefined && returned.length === 1 ? only : value;
}

/** What `consumer.apply(A, B).exclude("health").forRoutes(CatsController)` puts in front of which routes. */
function registeredMiddleware(
  covers: CallExpression,
  reading: WrapperReading,
): RegisteredWrapper[] {
  const { resolution } = reading;
  const { middleware } = reading.forms;
  const [registers, ...between] = middlewareChain(covers, reading).reverse();
  if (
    registers === undefined ||
    between.some((call) => methodOf(call) !== middleware.leavesOut)
  ) {
    return [];
  }

  const routes = middlewareRoutes(
    covers.getArguments(),
    between.flatMap((call) => call.getArguments()),
    reading,
  );
  return ownMiddleware(
    entriesOf(unbound(registers.getArguments()), resolution),
    routes,
    reading,
  );
}

/** The entries that aren't a package's, each in front of these routes. */
function ownMiddleware(
  entries: readonly BoundExpression[],
  routes: MiddlewareRoutes,
  reading: WrapperReading,
): RegisteredWrapper[] {
  const form: ListedForm = {
    what: reading.forms.middleware.what,
    runs: "before",
  };
  return entries
    .filter(({ node }) => !fromPackage(node, reading.resolution))
    .flatMap((entry) => {
      const listed = wrapperListed(entry, form, reading);
      return listed === null ? [] : [{ ...listed, routes }];
    });
}

/**
 * Whether the call is on the application or on the server under it. A
 * parameter or a property counts by the type the code declares for it,
 * since a test may pass the same function an application of its own.
 */
function isOnApplication(
  call: CallExpression,
  { forms, resolution }: WrapperReading,
): boolean {
  const { passedOnBy, types } = forms.middleware.onApplication;
  const seen: CallExpression[] = [];
  let link: CallExpression | null = call;
  while (link !== null && !seen.includes(link)) {
    seen.push(link);
    const callee = link.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
      return false;
    }
    const receiver = callee.getExpression();
    const declared = declaredTypeOf(receiver);
    if (
      isApplication(receiver, forms, resolution) ||
      (declared !== null &&
        resolution
          .importedAsOf(declared, types.importModules)
          .some((name) => types.names.includes(name)))
    ) {
      return true;
    }
    const before = callOnReceiver(link, resolution);
    link =
      before !== null && passedOnBy.includes(methodOf(before) ?? "")
        ? before
        : null;
  }
  return false;
}

/** The name of the type the code declares for a parameter, a property or a variable, or null when it declares none. */
function declaredTypeOf(value: Node): Node | null {
  const declaration = value.getSymbol()?.getValueDeclaration();
  const type = Node.isTyped(declaration)
    ? declaration.getTypeNode()
    : undefined;
  return Node.isTypeReference(type) ? type.getTypeName() : null;
}

/**
 * What `app.use(path?, ...middleware)` puts in front of every route, or
 * of the ones under its path. A first argument that isn't a function is
 * the path when more follow, and one that doesn't read may cover any.
 */
function registeredOnApplication(
  call: CallExpression,
  reading: WrapperReading,
): RegisteredWrapper[] {
  const { forms, resolution } = reading;
  const { middleware } = forms;
  const [first, ...rest] = call
    .getArguments()
    .map((argument) => entriesOf(unbound([argument]), resolution));
  if (first === undefined) {
    return [];
  }
  const scoped =
    rest.length > 0 &&
    !first.some(({ node }) => givesMiddleware(node, resolution));
  const covers = scoped
    ? first.map(
        ({ node }): CoveredRoute => ({
          ...coveredBy(evaluatedValue(node, resolution), middleware),
          andBelow: true,
        }),
      )
    : [EVERY_ROUTE];
  const entries = (scoped ? rest : [first, ...rest]).flat();
  return ownMiddleware(
    entries.filter(
      ({ node }) =>
        functionValueOf(node, resolution)?.getParameters().length !==
        middleware.onApplication.errorHandlerParameters,
    ),
    { onApplication: true, controllers: [], covers, leavesOut: [] },
    reading,
  );
}

const EVERY_ROUTE: CoveredRoute = { path: "/", method: "*", andBelow: true };

function givesMiddleware(node: Node, resolution: ResolutionStore): boolean {
  return (
    functionValueOf(node, resolution) !== null ||
    factoryStopOf(node) !== null ||
    fromPackage(node, resolution)
  );
}

/** The calls from the one before `covers` down to the one that lists the middleware, or none when that one isn't there. */
function middlewareChain(
  covers: CallExpression,
  { forms, resolution }: WrapperReading,
): CallExpression[] {
  const chain: CallExpression[] = [];
  let call = callOnReceiver(covers, resolution);
  while (call !== null && !chain.includes(call)) {
    chain.push(call);
    if (methodOf(call) === forms.middleware.registers) {
      return chain;
    }
    call = callOnReceiver(call, resolution);
  }
  return [];
}

function methodOf(call: CallExpression): string | null {
  const callee = call.getExpression();
  return Node.isPropertyAccessExpression(callee) ? callee.getName() : null;
}

/** The call whose result this one is a method of, written there or kept in a variable first. */
function callOnReceiver(
  call: CallExpression,
  resolution: ResolutionStore,
): CallExpression | null {
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) {
    return null;
  }
  const receiver = callee.getExpression();
  const made = Node.isCallExpression(receiver)
    ? receiver
    : (writtenNodeOf(receiver, resolution) ?? undefined);
  return Node.isCallExpression(made) ? made : null;
}

/** Whether a package gives it, written there as `helmet()` or kept in a constant first. */
function fromPackage(entry: Node, resolution: ResolutionStore): boolean {
  const written = [entry, writtenNodeOf(entry, resolution)];
  return written.some((value) => {
    if (value === null) {
      return false;
    }
    const made =
      Node.isCallExpression(value) || Node.isNewExpression(value)
        ? value.getExpression()
        : value;
    return importedFromPackage(value.getSourceFile(), leftmostName(made));
  });
}

function middlewareRoutes(
  covers: readonly Node[],
  leavesOut: readonly Node[],
  { forms, resolution }: WrapperReading,
): MiddlewareRoutes {
  const controllers: MiddlewareRoutes["controllers"] = [];
  const paths: CoveredRoute[] = [];
  for (const { node } of entriesOf(unbound(covers), resolution)) {
    const cls = couldNameAValue(node)
      ? (resolution.resolveWrittenClass(node) ?? undefined)
      : undefined;
    const name = Node.isClassDeclaration(cls) ? cls.getName() : undefined;
    if (cls !== undefined && name !== undefined) {
      controllers.push({ file: cls.getSourceFile().getFilePath(), name });
      continue;
    }

    const value = evaluatedValue(node, resolution);
    // A path in a string covers what is under it. An object is one route.
    paths.push({
      ...coveredBy(value, forms.middleware),
      ...(literalOf(value) === null ? {} : { andBelow: true }),
    });
  }
  return {
    controllers,
    covers: paths,
    leavesOut: entriesOf(unbound(leavesOut), resolution).map(({ node }) =>
      coveredBy(evaluatedValue(node, resolution), forms.middleware),
    ),
  };
}

function coveredBy(entry: Value, keys: RouteMiddlewareForm): CoveredRoute {
  const listed = routeListed(entry, keys);
  if (listed === null) {
    return { path: null, method: null };
  }
  const versioned =
    literalOf(entry) === null &&
    fieldValueOf(entry, keys.versionKey).kind !== "absent";
  return { ...listed, ...(versioned ? { versioned } : {}) };
}
