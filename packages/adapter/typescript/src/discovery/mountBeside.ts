/**
 * What a mount call serves besides the routers suss mounted: a static
 * file server or a proxy the pack lists, something else from a package,
 * or a value suss could not follow, which may be a router whose routes
 * then sit at the wrong paths. The mount scan asks this about each `use`
 * call it reads, so nothing walks the file a second time. A plugin suss
 * couldn't follow is sorted the same way. A function written in the
 * project is middleware, which its own summary says more about, so it's
 * passed on with the paths it runs for.
 */

import { Node } from "ts-morph";

import { nodeId } from "../facts/extract.js";
import {
  type ChangePlace,
  changesInItsFile,
  type ListChange,
  placeOf,
} from "./listChanges.js";
import { listedValuesOf } from "./mountLoop.js";
import { registeredBy } from "./registeredFunctions.js";
import { functionValueOf, writtenNodeOf } from "./resolveValue.js";
import { oneLineOf } from "./shared.js";

import type { ServedBesideDeclaration, ServingCall } from "@suss/extractor";
import type { CallExpression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { PackageOf, PackageValue } from "./packageValues.js";
import type { RouterMounts } from "./registrationCall.js";

/** What the values in a mount call are read with. */
export interface MountReading {
  resolution: ResolutionStore | undefined;
  packageOf: PackageOf;
}

/** A mount call that serves requests beside the routes suss read. */
export interface MountBeside {
  by: ServingCall["by"] | "mount" | "package";
  /** The methods it responds to itself, when the pack lists them. */
  methods?: readonly string[];
  /** The prefix it is mounted at, or null when that did not read. */
  prefix: string | null;
  /** The app or router it is mounted on, by node id. */
  on?: string;
  /** Why it may not serve anything. */
  mayNotServe?: string;
  file: string;
  line: number;
  written: string;
  /** Set when what is mounted wasn't followed, so it may be any router. */
  routerUnread?: boolean;
  /** What may change the list the mount takes its routers from, when that is why. */
  changedAt?: ChangePlace;
}

/** What a pack says about the libraries an app is handed something from. */
export type KnownPackages = Pick<
  ServedBesideDeclaration,
  "servingCalls" | "packages"
>;

/** A function of the project's own that a mount call runs, whose summary says whether it serves anything. */
export interface MiddlewareMounted {
  func: FunctionRoot;
  /** Where it runs. */
  at: MountBeside;
}

export interface BesideMounts {
  known: KnownPackages;
  found: (mount: MountBeside) => void;
  middleware: (one: MiddlewareMounted) => void;
  /** Called for each call on an app or a router suss followed, by node id. */
  read: (call: string) => void;
  /** The literals of a list whose every router was mounted by a loop over it, by node id. */
  listed: (literals: readonly string[]) => void;
}

/** What the mount scan knows of a call whose prefix did not read. */
export interface UnprefixedMount {
  /** The routers suss mounted from it. */
  routers: readonly Node[];
  /** Whether the call writes a default for the prefix, which its routers' routes were given. */
  defaulted: boolean;
  /** Whether suss only took the value in the prefix's place for middleware. */
  underAGuess: boolean;
}

/**
 * A mount call whose prefix did not read, or read only as a default the
 * deployment may replace. `path` is the value in the prefix's place, or
 * null when that is a router or surely middleware. One written as a
 * string covers every path, and so does any other value when a router,
 * or a value that may be one, comes after it. A call with no path is
 * middleware, which serves something only when it is a serving call.
 *
 * A router suss mounted says on its own routes that their prefix is
 * missing, so only what the call mounts besides it is left to list.
 */
export function noteUnprefixedMount(
  call: CallExpression,
  path: Node | null,
  args: readonly Node[],
  mounts: UnprefixedMount,
  beside: BesideMounts,
  reading: MountReading,
): void {
  const router = mounts.routers.length > 0;
  if (path !== null && router && !mounts.defaulted && writtenAsString(path)) {
    noteMountedBeside(
      call,
      args,
      args.indexOf(path) + 1,
      mounts.routers,
      null,
      beside,
      reading,
    );
    return;
  }

  const mayMount =
    path !== null && !router && mayMountAfter(call, path, args, reading);
  if (path !== null && (writtenAsString(path) || router || mayMount)) {
    beside.found({
      ...besideAt(call, "mount", null),
      // Under middleware a router's routes keep the paths they are written with.
      routerUnread: mayMount && !mounts.underAGuess,
    });
    return;
  }
  const followed = new Set(mounts.routers.map(nodeId));
  for (const arg of args) {
    const serving = servingCallOf(arg, beside.known, reading.resolution);
    if (serving !== null) {
      beside.found(servedBy(serving, call, "/"));
    } else if (!isOneOf(arg, followed, reading.resolution)) {
      noteWithoutPath(call, arg, beside, reading);
    }
  }
}

/** Notes what a value that a call takes with no path may serve, which is any path at all. */
function noteWithoutPath(
  call: CallExpression,
  value: Node,
  beside: BesideMounts,
  reading: MountReading,
): void {
  // A package that isn't installed or listed counts here, since the value can't be a path.
  const from = reading.packageOf(value);
  if (from !== null) {
    const served = servedByPackage(call, from.name, "/", beside.known);
    if (served !== null) {
      beside.found(served);
    }
    return;
  }

  noteMiddleware(call, value, "/", beside, reading);
}

/** Notes each of the project's functions that a value registers. */
function noteMiddleware(
  call: CallExpression,
  value: Node,
  prefix: string | null,
  beside: BesideMounts,
  { resolution }: MountReading,
): void {
  for (const { target, mayNotRun } of registeredBy(value, resolution)
    .functions) {
    if (target !== null) {
      const at = besideAt(call, "middleware", prefix);
      beside.middleware({
        func: target,
        at: mayNotRun === undefined ? at : { ...at, mayNotServe: mayNotRun },
      });
    }
  }
}

function isOneOf(
  value: Node,
  routers: ReadonlySet<string>,
  resolution: ResolutionStore | undefined,
): boolean {
  const written = writtenNodeOf(value, resolution);
  return written !== null && routers.has(nodeId(written));
}

/** Notes what a value from a package may serve, and says whether it was from one. */
function noteFromPackage(
  call: CallExpression,
  value: Node,
  prefix: string | null,
  beside: BesideMounts,
  { packageOf }: MountReading,
): boolean {
  const from = packageOf(value);
  if (from?.listed !== true) {
    return false;
  }
  const served = servedByPackage(call, from.name, prefix, beside.known);
  if (served !== null) {
    beside.found(served);
  }
  return true;
}

/** A plugin suss couldn't follow into the project. */
export interface UnreadPlugin {
  call: CallExpression;
  plugin: Node;
  /** Null when the call sets a prefix that doesn't read as a string. */
  prefix: string | null;
  /** What the call sets an option to: undefined when it doesn't, and null when that isn't a string suss can read. */
  option: (key: string) => string | null | undefined;
}

/** What a package may serve, or null when it adds nothing. */
function servedByPackage(
  call: CallExpression,
  name: string,
  prefix: string | null,
  { packages = {} }: KnownPackages,
  option: UnreadPlugin["option"] = () => undefined,
): MountBeside | null {
  const adds = packages[name];
  const anywhere = besideAt(call, "package", prefix);
  if (adds === undefined) {
    const mayNotServe = `suss doesn't know whether the package ${name} serves routes`;
    return { ...anywhere, mayNotServe };
  }

  if (typeof adds === "string") {
    return adds === "routes" ? anywhere : null;
  }

  const set = adds.option === undefined ? undefined : option(adds.option);
  const under = set === undefined ? adds.under : set;
  if (under === null) {
    const mayNotServe = `suss couldn't read the path that the package ${name} serves`;
    return { ...anywhere, mayNotServe };
  }

  return under === undefined
    ? null
    : { ...anywhere, prefix: below(prefix, under) };
}

/** What a plugin suss couldn't follow serves. One that isn't from a package may be the project's own. */
export function besideFromPlugin(
  { call, plugin, prefix, option }: UnreadPlugin,
  known: KnownPackages,
  packageOf: PackageOf,
): MountBeside | null {
  const from = packageOf(plugin);
  if (from?.listed !== true) {
    return { ...besideAt(call, "mount", prefix), routerUnread: true };
  }
  const serving = known.servingCalls?.find(
    ({ module }) => module === from.name,
  );
  return serving === undefined
    ? servedByPackage(call, from.name, prefix, known, option)
    : servedBy(serving, call, prefix);
}

/** The mount in each place its own router is mounted, with that prefix in front. */
export function underItsRouter(
  mount: MountBeside,
  { paths, unread }: RouterMounts,
): MountBeside[] {
  return unread
    ? [{ ...mount, prefix: null }]
    : paths.map((outer) => ({ ...mount, prefix: below(outer, mount.prefix) }));
}

/** A path under a prefix. One that didn't read is somewhere below the prefix. */
function below(prefix: string | null, path: string | null): string | null {
  const outer = prefix?.replace(/\/+$/, "");
  if (outer === undefined) {
    return null;
  }
  return outer === "" ? path : `${outer}/${(path ?? "").replace(/^\/+/, "")}`;
}

/** Each argument after the prefix that is not one of the routers suss mounted. */
export function noteMountedBeside(
  call: CallExpression,
  args: readonly Node[],
  targetPosition: number,
  mounted: readonly Node[],
  prefix: string | null,
  beside: BesideMounts,
  reading: MountReading,
): void {
  const { resolution } = reading;
  const routers = new Set(mounted.map(nodeId));
  for (const arg of args.slice(targetPosition)) {
    const written = writtenNodeOf(arg, resolution);
    if (written !== null && routers.has(nodeId(written))) {
      continue;
    }
    const serving = servingCallOf(arg, beside.known, resolution);
    if (serving !== null) {
      beside.found(servedBy(serving, call, prefix));
      continue;
    }
    if (noteFromPackage(call, arg, prefix, beside, reading)) {
      continue;
    }
    if (plainMiddleware(arg, reading)) {
      noteMiddleware(call, arg, prefix, beside, reading);
      continue;
    }
    beside.found({
      ...besideAt(call, "mount", prefix),
      routerUnread:
        mayBeRouter(call, arg, reading) &&
        (written === null || !plainMiddleware(written, reading)),
    });
  }
}

/** The mount of a router whose app suss didn't find, so its routes don't have the prefix. */
export function besideNotMounted(
  call: CallExpression,
  prefix: string | null,
): MountBeside {
  return { ...besideAt(call, "mount", prefix), routerUnread: true };
}

/** A mount of the routers in a list that something may add another to. */
export function besideInChangedList(
  call: CallExpression,
  changedAt: ListChange,
): MountBeside {
  return {
    ...besideAt(call, "mount", null),
    routerUnread: true,
    changedAt: placeOf(changedAt),
  };
}

/**
 * Whether a value that may be a router comes after one that may be its
 * path, as in `app.use(route.path, route.router)` over a list that did
 * not read.
 */
function mayMountAfter(
  call: CallExpression,
  prefixArg: Node,
  args: readonly Node[],
  reading: MountReading,
): boolean {
  // A spread nobody could follow may contain the path and the router too.
  const from =
    args.indexOf(prefixArg) + (Node.isSpreadElement(prefixArg) ? 0 : 1);
  return args
    .slice(from)
    .some(
      (arg) =>
        mayBeRouter(call, arg, reading) && !plainMiddleware(arg, reading),
    );
}

/**
 * Whether a value may be one of the project's routers. A package's value
 * can't be. Any other may be when its type did not resolve, or has the
 * method the call mounts with, which a request handler's type doesn't.
 */
function mayBeRouter(
  call: CallExpression,
  value: Node,
  reading: MountReading,
): boolean {
  if (fromListedPackage(value, reading)) {
    return false;
  }
  const type = value.getType();
  const element = type.getArrayElementType() ?? type;
  if (element.getCallSignatures().length === 0) {
    return true;
  }
  const callee = call.getExpression();
  return (
    Node.isPropertyAccessExpression(callee) &&
    element.getProperty(callee.getName()) !== undefined
  );
}

function besideAt(
  call: CallExpression,
  by: MountBeside["by"],
  prefix: string | null,
): MountBeside {
  return {
    by,
    prefix,
    file: call.getSourceFile().getFilePath(),
    line: call.getStartLineNumber(),
    written: call.getText().slice(0, 200),
  };
}

function servedBy(
  { by, methods }: ServingCall,
  call: CallExpression,
  prefix: string | null,
): MountBeside {
  return {
    ...besideAt(call, by, prefix),
    ...(methods === undefined ? {} : { methods }),
  };
}

function writtenAsString(value: Node): boolean {
  return (
    Node.isStringLiteral(value) ||
    Node.isNoSubstitutionTemplateLiteral(value) ||
    Node.isTemplateExpression(value) ||
    value.getType().isString() ||
    value.getType().isStringLiteral()
  );
}

/**
 * Whether the value where a mount's path would be is middleware, or a
 * list of it, and null when it may be the path. A package's value is
 * taken for middleware even when its type is missing, as it is for a
 * package not installed or listed, and `doubt` then says so. The pack's own
 * package exports only middleware there.
 */
export function middlewareInPlace(
  value: Node,
  packModule: string | null,
  reading: MountReading,
): { doubt?: string } | null {
  const list = listedValuesOf(value, reading.resolution);
  if (changesInItsFile(list?.changedAt)) {
    return null;
  }

  const listed = list?.values ?? [];
  let guessedFrom: PackageValue | null = null;
  for (const one of listed.length > 0 ? listed : [value]) {
    if (isFunction(one, reading.resolution)) {
      continue;
    }

    const from =
      packModule !== null && one.getType().isAny()
        ? reading.packageOf(one)
        : null;
    if (from === null) {
      return null;
    }

    // The less certain guess is the one worth reporting.
    if (from.name !== packModule && guessedFrom?.listed !== false) {
      guessedFrom = from.listed ? (guessedFrom ?? from) : from;
    }
  }
  if (guessedFrom === null) {
    return {};
  }

  const why = guessedFrom.listed
    ? "whose types suss didn't find"
    : "which isn't installed or in a package.json";
  return {
    doubt: `suss took \`${oneLineOf(value)}\` to be middleware and not the path of the mount, since it comes from the package ${guessedFrom.name}, ${why}`,
  };
}

/**
 * Whether the value is a function, or a list of them, which a mount runs
 * as middleware. A value whose type did not resolve may be the path.
 */
function isFunction(
  value: Node,
  resolution: ResolutionStore | undefined,
): boolean {
  const type = (
    Node.isSpreadElement(value) ? value.getExpression() : value
  ).getType();
  const element = type.getArrayElementType() ?? type;
  return (
    element.getCallSignatures().length > 0 ||
    functionValueOf(value, resolution) !== null
  );
}

/** The serving function of the pack's that the value is a call to, or null for any other value. */
function servingCallOf(
  value: Node,
  { servingCalls = [] }: KnownPackages,
  resolution: ResolutionStore | undefined,
): ServingCall | null {
  if (!Node.isCallExpression(value) || resolution === undefined) {
    return null;
  }
  const callee = value.getExpression();
  for (const serving of servingCalls) {
    const names = resolution.importedNamesOf(callee, [serving.module]);
    if (names.some((name) => serving.names.includes(name))) {
      return serving;
    }
  }
  return null;
}

/**
 * Whether the value is middleware that serves no path of its own: a
 * function the project writes, or a call into a package the project
 * imports, such as a body parser.
 */
function plainMiddleware(value: Node, reading: MountReading): boolean {
  // A call into the project may build a router, so only a package's
  // call counts as middleware, however the call's result is typed.
  return Node.isCallExpression(value)
    ? fromListedPackage(value, reading)
    : functionValueOf(value, reading.resolution) !== null;
}

function fromListedPackage(value: Node, reading: MountReading): boolean {
  return reading.packageOf(value)?.listed === true;
}
