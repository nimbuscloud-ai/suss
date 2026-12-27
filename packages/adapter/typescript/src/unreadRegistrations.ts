/**
 * The calls on an app or a router that may register a route, a mount or
 * middleware, and that suss read none of those from:
 *
 *   const method = options.method;
 *   app[method]("/notes", handler);
 *
 * Discovery reads one file at a time, and leaves a call out when it
 * can't tell what the receiver, the method or the handler is. The rules
 * that follow each app list every call on it, wherever the app goes. So
 * a call that they list and discovery has no note of gets an entry, with
 * its path and methods when those read. A test's calls get none, since
 * nothing serves what they register.
 */

import { Node } from "ts-morph";

import {
  pathsEndingIn,
  pathsForAnyValueOf,
  pathsUnder,
} from "@suss/behavioral-ir";
import { joinMountedPath } from "@suss/resolution";

import { type ArgumentReader, mountReadersOf } from "./discovery/mountLoop.js";
import {
  appStaysInItsFunction,
  extractRouteInfoFromBinding,
  methodsRegisteredOn,
  passesMoreThanAPath,
  pathsWrittenIn,
  type RouterMounts,
  registrationMethodsOf,
} from "./discovery/registrationCall.js";
import { substitutePath } from "./discovery/registrationTemplate.js";
import { functionValueOf } from "./discovery/resolveValue.js";
import { routerKey } from "./discovery/routerCalls.js";
import { nodeId } from "./facts/extract.js";
import { routePatternFromArgument } from "./resolve/routePath.js";
import { firstLine } from "./servedPatterns.js";
import { inTestFile } from "./testCode.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { BindingExtraction, PatternPack } from "@suss/extractor";
import type { HeldUses } from "@suss/resolution";
import type { CallExpression } from "ts-morph";
import type { ProjectHelperIndex } from "./discovery/helperIndex.js";
import type {
  MiddlewareMounted,
  MountBeside,
} from "./discovery/mountBeside.js";
import type { MountPrefixIndex } from "./discovery/registrationCall.js";
import type { LeftOutRoute, RouteCallsRead } from "./discovery/routeCalls.js";
import type { ResolutionStore } from "./facts/store.js";

/** What the rest of the run read of the calls that register something. */
export interface RegistrationsRead {
  store: ResolutionStore;
  mountIndex: MountPrefixIndex;
  routeCalls: RouteCallsRead;
  helpers: Pick<ProjectHelperIndex, "expandedBy" | "templatesOf">;
}

export interface UnreadRegistrations {
  routes: ServedBesideEntry[];
  mounts: MountBeside[];
  middleware: MiddlewareMounted[];
}

/** How a pack reads the route a call registers. */
interface RoutePattern {
  methods: ReadonlySet<string>;
  binding: BindingExtraction;
}

/** One app or router, and where it goes. */
interface AppUses {
  id: string;
  uses: HeldUses;
  mounts: RouterMounts;
}

interface PackRun extends RegistrationsRead {
  pack: PatternPack;
  patterns: readonly RoutePattern[];
  mountMethods: ReadonlySet<string>;
  /** Each method that registers something, mounts included. */
  registering: ReadonlySet<string>;
  known: ReadonlySet<string>;
}

const NOT_MOUNTED: RouterMounts = { paths: [""], unread: false };

/**
 * `held` says where each app and router the pack builds goes, by the key
 * of the expression that builds it. `known` has every method the pack
 * says something about.
 */
export function unreadRegistrationsOf(
  pack: PatternPack,
  held: ReadonlyMap<string, HeldUses>,
  known: ReadonlySet<string>,
  read: RegistrationsRead,
): UnreadRegistrations {
  const run: PackRun = {
    ...read,
    pack,
    known,
    registering: methodsRegisteredOn(pack.discovery),
    patterns: pack.discovery.flatMap(({ match, bindingExtraction }) =>
      match.type === "registrationCall" && bindingExtraction !== undefined
        ? [
            {
              methods: new Set(registrationMethodsOf(match)),
              binding: bindingExtraction,
            },
          ]
        : [],
    ),
    mountMethods: new Set(
      pack.discovery.flatMap(({ mount }) =>
        mount === undefined ? [] : [mount.method],
      ),
    ),
  };
  const found: UnreadRegistrations = { routes: [], mounts: [], middleware: [] };
  for (const [id, uses] of held) {
    const app: AppUses = {
      id,
      uses,
      mounts: read.mountIndex.mountsForId?.(routerKey(id, null)) ?? NOT_MOUNTED,
    };
    for (const { call, method } of uses.calls) {
      if (run.mountMethods.has(method) || isRouteMethod(method, run)) {
        noteCall(callAt(call, run), method, app, run, found);
      }
    }
    for (const call of uses.keyedCalls) {
      noteKeyedCall(callAt(call, run), app, run, found);
    }
    for (const call of uses.into) {
      found.routes.push(...helperRoutes(callAt(call, run), app, run));
    }
  }
  return found;
}

/** The call at a key, or null for one in a test. */
function callAt(key: string, { store }: PackRun): CallExpression | null {
  const node = store.factAccess().nodeOf(key);
  return Node.isCallExpression(node) && !inTestFile(node) ? node : null;
}

function isRouteMethod(method: string, { patterns }: PackRun): boolean {
  return patterns.some(({ methods }) => methods.has(method));
}

function noteCall(
  call: CallExpression | null,
  method: string,
  app: AppUses,
  run: PackRun,
  found: UnreadRegistrations,
): void {
  if (call === null) {
    return;
  }

  if (run.mountMethods.has(method)) {
    noteMount(call, method, app, run, found);
    return;
  }

  const settled = routesSettled(call, app, run);
  if (settled !== null) {
    found.routes.push(...settled);
    return;
  }

  const { readers } = mountReadersOf(call, run.store);
  found.routes.push(
    ...readers.flatMap((reader) => routesOf(call, method, reader, app, run)),
  );
}

/** `app[method](path, handler)`, whose method may still read, such as when a loop takes it from a list. */
function noteKeyedCall(
  call: CallExpression | null,
  app: AppUses,
  run: PackRun,
  found: UnreadRegistrations,
): void {
  const callee = call?.getExpression();
  const key = Node.isElementAccessExpression(callee)
    ? callee.getArgumentExpression()
    : undefined;
  if (call === null || key === undefined) {
    return;
  }

  const settled = routesSettled(call, app, run);
  if (settled !== null) {
    found.routes.push(...settled);
    return;
  }

  const { readers } = mountReadersOf(call, run.store, [
    key,
    ...call.getArguments(),
  ]);
  for (const reader of readers) {
    const { text, defaulted } = reader.text(key);
    if (text === null || defaulted) {
      found.routes.push(...anyMethodAt(call, reader, app, run));
    } else if (run.mountMethods.has(text)) {
      noteMount(call, text, app, run, found);
    } else if (isRouteMethod(text, run)) {
      found.routes.push(...routesOf(call, text, reader, app, run));
    } else if (!run.known.has(text)) {
      found.routes.push(entryFor(call, null, undefined));
    }
  }
}

/** What the call mounts and runs, unless the mount index found its app. */
function noteMount(
  call: CallExpression,
  method: string,
  app: AppUses,
  run: PackRun,
  found: UnreadRegistrations,
): void {
  const notRead =
    run.mountIndex.mountNotRead?.(run.pack.name, call, method, app.id) ?? null;
  if (notRead === null || isDropped(call, app, run)) {
    return;
  }

  // A router's routes are listed with the paths they're written with, which a mount with no prefix doesn't change.
  found.mounts.push(
    ...notRead.beside.filter(
      (one) => one.routerUnread !== true || one.prefix !== "",
    ),
  );
  found.middleware.push(...notRead.middleware);
}

/**
 * The entries for a call whose routes are settled somewhere else, or null
 * for a call nothing read. Discovery's note has the routes it left out.
 * The calls of a helper have the routes of a call inside it.
 */
function routesSettled(
  call: CallExpression,
  app: AppUses,
  run: PackRun,
): ServedBesideEntry[] | null {
  const leftOut = run.routeCalls.get(nodeId(call));
  if (leftOut !== undefined) {
    return leftOut.flatMap((route) => entriesFor(call, route, app));
  }

  const helper = run.helpers.expandedBy(call);
  if (helper !== null && isCalled(helper, app, run)) {
    return [];
  }

  return isDropped(call, app, run) ? [] : null;
}

function isCalled(helper: string, { uses }: AppUses, run: PackRun): boolean {
  return [...uses.into].some((call) => {
    const func = functionCalledAt(run.store.factAccess().nodeOf(call), run);
    return func !== null && nodeId(func) === helper;
  });
}

function functionCalledAt(call: Node | undefined, { store }: PackRun) {
  return Node.isCallExpression(call)
    ? functionValueOf(call.getExpression(), store)
    : null;
}

/** Whether the call is on an app its function drops, which no request reaches. */
function isDropped(
  call: CallExpression,
  app: AppUses,
  { store, registering }: PackRun,
): boolean {
  const callee = call.getExpression();
  const construction = store.factAccess().nodeOf(app.id);
  return (
    construction !== undefined &&
    (Node.isPropertyAccessExpression(callee) ||
      Node.isElementAccessExpression(callee)) &&
    appStaysInItsFunction(
      callee.getExpression(),
      construction,
      registering,
      store,
    )
  );
}

/** The routes a call to a project helper registers and discovery didn't list. */
function helperRoutes(
  call: CallExpression | null,
  app: AppUses,
  run: PackRun,
): ServedBesideEntry[] {
  if (call === null) {
    return [];
  }

  const leftOut = run.routeCalls.get(nodeId(call));
  const func = leftOut === undefined ? functionCalledAt(call, run) : null;
  const templates = func === null ? [] : run.helpers.templatesOf(func);
  const routes =
    leftOut ??
    templates.map(({ method, pathTemplate }) => ({
      method: method.toUpperCase(),
      path: substitutePath(pathTemplate, call.getArguments(), run.store),
    }));
  return routes.flatMap((route) => entriesFor(call, route, app));
}

/** The routes a call registers with a method the pack knows, or none when it only reads a setting, `app.get("env")`. */
function routesOf(
  call: CallExpression,
  method: string,
  reader: ArgumentReader,
  app: AppUses,
  { patterns, store }: PackRun,
): ServedBesideEntry[] {
  const args = call.getArguments();
  const binding = patterns.find(({ methods }) => methods.has(method))?.binding;
  if (
    binding === undefined ||
    !(passesMoreThanAPath(args, binding) || args.some(Node.isSpreadElement))
  ) {
    return [];
  }

  const written = extractRouteInfoFromBinding(call, method, binding, store);
  return pathsRead(call, binding, reader, store).flatMap((path) =>
    entriesFor(call, { method: written?.method ?? null, path }, app),
  );
}

/** What a call may serve with a method suss couldn't read. It may be a mount, which takes every path below its own. */
function anyMethodAt(
  call: CallExpression,
  reader: ArgumentReader,
  app: AppUses,
  { patterns, store }: PackRun,
): ServedBesideEntry[] {
  const args = call.getArguments();
  const binding = patterns.find(
    ({ binding: { path } }) => path.type === "fromArgument",
  )?.binding;
  if (args.length === 0 || binding === undefined) {
    return [];
  }

  const paths = passesMoreThanAPath(args, binding)
    ? pathsRead(call, binding, reader, store)
    : [null];
  return paths.flatMap((path) =>
    entriesFor(
      call,
      { method: null, path: path === null ? null : pathsUnder(path) },
      app,
    ),
  );
}

/** Each path the call writes, with null for one suss couldn't read. */
function pathsRead(
  call: CallExpression,
  { path: from }: BindingExtraction,
  reader: ArgumentReader,
  store: ResolutionStore,
): (string | null)[] {
  const args = call.getArguments();
  const position = from.type === "fromArgument" ? from.position : -1;
  const argument = args[position];
  if (
    argument === undefined ||
    args.slice(0, position + 1).some(Node.isSpreadElement)
  ) {
    return [null];
  }

  const { path, unreadParts = [] } = routePatternFromArgument(
    reader.value(argument),
    store,
  );
  if (path !== null && unreadParts.length === 0) {
    return [path];
  }

  const { texts, defaulted } = pathsWrittenIn(argument, reader, store);
  if (texts !== null && !defaulted) {
    return [...texts];
  }
  return path === null ? [null] : pathsForAnyValueOf(unreadParts, path);
}

/** One entry for each path that the app's mounts serve the route at. */
function entriesFor(
  call: CallExpression,
  { method, path }: LeftOutRoute,
  { mounts }: AppUses,
): ServedBesideEntry[] {
  const methods = method === null || method === "*" ? null : method;
  return pathsServed(path, mounts).map((one) => entryFor(call, methods, one));
}

/** Undefined stands for a route that may be at any path. */
function pathsServed(
  path: string | null,
  { paths, unread, slashBefore, doubts }: RouterMounts,
): (string | undefined)[] {
  const served = paths.map((prefix) => {
    const prefixMissing = doubts?.get(prefix)?.missingPrefix === true;
    if (path === null) {
      return prefix === "" || prefixMissing ? undefined : pathsUnder(prefix);
    }

    const joined = joinMountedPath(prefix, path, slashBefore);
    return prefixMissing ? pathsEndingIn(joined) : joined;
  });
  return unread
    ? [...served, path === null ? undefined : pathsEndingIn(path)]
    : served;
}

function entryFor(
  call: CallExpression,
  method: string | null,
  path: string | undefined,
): ServedBesideEntry {
  return {
    by: "unread",
    ...(path === undefined ? {} : { path }),
    ...(method === null ? {} : { methods: [method] }),
    file: call.getSourceFile().getFilePath(),
    line: call.getStartLineNumber(),
    written: firstLine(call.getText()),
  };
}
