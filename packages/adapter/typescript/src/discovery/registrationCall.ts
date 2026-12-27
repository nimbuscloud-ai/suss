// registrationCall.ts (discovery handler): handlers registered
// through a library call. Covers Express (`app.get("/users", h)`),
// ts-rest (`s.router(contract, { getUser })`), Fastify, and similar
// shapes where a runtime API call associates a handler function with a
// route or operation.
//
// `router.get("/users", listUsers)` is how most Express code is
// written, and reading the syntax at the argument position sees an
// identifier and gets no further. Which function that is, and which
// object has the route's method and path on it, both go to the fact
// layer.

import {
  type CallExpression,
  type FunctionTypeNode,
  Node,
  type ObjectLiteralElementLike,
  type ParameterDeclaration,
  type SourceFile,
  type TypeNode,
} from "ts-morph";

import { pathsEndingIn, pathsUnder } from "@suss/behavioral-ir";
import { joinMountedPath, staysInItsFunction } from "@suss/resolution";

import { recordFileDependency } from "../depTracking.js";
import { refersToReassigned } from "../facts/assignments.js";
import { calledThroughComma } from "../facts/commonJs.js";
import { nodeId } from "../facts/extract.js";
import { entryNamed } from "../facts/localReads.js";
import { createPerFileCache } from "../perFileCache.js";
import { routePatternFromArgument } from "../resolve/routePath.js";
import { memberNameOf } from "../walk/propertyName.js";
import { changesResponse } from "./appHooks.js";
import { type HandedOn, handedOnBy } from "./handedOn.js";
import { hookCallsOf } from "./hookCalls.js";
import { loadsOfModules } from "./importScan.js";
import { type LibraryListing, listingOf } from "./libraryWrapperReading.js";
import {
  type ChangePlace,
  changesInItsFile,
  type ListChange,
  placeOf,
} from "./listChanges.js";
import {
  type BesideMounts,
  besideInChangedList,
  besideNotMounted,
  type MiddlewareMounted,
  type MountBeside,
  type MountReading,
  middlewareInPlace,
  noteMountedBeside,
  noteUnprefixedMount,
} from "./mountBeside.js";
import {
  type ArgumentReader,
  listedValuesOf,
  mountReadersOf,
} from "./mountLoop.js";
import {
  isMiddlewareFirst,
  type RegisteredFunction,
  registeredBy,
  unfollowedKindOf,
} from "./registeredFunctions.js";
import { importedReferenceSpellings } from "./resolveImport.js";
import {
  functionValueOf,
  heldFunctionsOf,
  objectLiteralOf,
  stringPropertyOf,
  stringValueOf,
  writtenNodeOf,
} from "./resolveValue.js";
import { noteRouteCall } from "./routeCalls.js";
import {
  type OptionsRoute,
  type ReadRouteOptions,
  readRouteOptions,
  statesRoute,
} from "./routeOptions.js";
import { callsBehind, type RouterCalls } from "./routerCalls.js";
import { namesAParameter } from "./shared.js";
import { factoryNameOf } from "./wrapperFactory.js";
import { type WrapperName, wrapperNameOf } from "./wrapperName.js";
import { referenceFor, type WrapperRole } from "./wrapperReference.js";

import type { UnfollowedCall, WrapperReference } from "@suss/behavioral-ir";
import type {
  BindingExtraction,
  DiscoveryPattern,
  PatternPack,
  RouteHook,
  RouteOptions,
  UncertainPath,
  UnreadPath,
} from "@suss/extractor";
import type { SlashBefore } from "@suss/resolution";
import type { FunctionRoot } from "../conditions.js";
import type { LocalDeclaration } from "../facts/assignments.js";
import type { ResolutionStore } from "../facts/store.js";
import type { GlobalPrefix } from "./globalPrefix.js";
import type { ProjectHelperIndex } from "./helperIndex.js";
import type { WrapperRegistrations } from "./registeredWrappers.js";
import type { AppVersioning } from "./routeVersioning.js";
import type { DiscoveredUnit } from "./shared.js";

/**
 * What a route's path should be composed with once mount discovery has
 * run: the prefix a router was mounted under, following however many
 * routers it was mounted onto in turn. Built once per extraction by
 * `buildMountPrefixIndex`, over every mount call the active packs'
 * `DiscoveryPattern.mount` config recognizes.
 */
export interface MountPrefixIndex {
  /**
   * Where the router made at `routerNode` is mounted, the one path `""`
   * when nothing mounts it. `calls` say which router it is, when a
   * project function makes several there.
   */
  mountsOf(routerNode: Node, calls?: RouterCalls | null): RouterMounts;
  /**
   * What `mountsOf` gives a router by its `routerKey`, as one string, so
   * the per-file cache can check what it stored against a rebuilt index.
   */
  prefixForId?(childId: string): string;
  /**
   * The package.json files read to settle the mounts in a file. Only that
   * file depends on them, since the cache compares every router's mounts
   * again on any run that isn't served whole.
   */
  manifestsReadFor?(file: string): ReadonlySet<string>;
  /** What `mountsOf` gives, by a router's node id and without recording that it was read. */
  mountsForId?(childId: string): RouterMounts;
  /** The literals of each list whose every router a loop mounted, by node id. */
  listedMounts?: ReadonlySet<string>;
  /**
   * The prefix the calls keyed by `globalPrefixKey` agree an application
   * puts in front of its routes. A key with no entry has none.
   */
  globalPrefixes?: ReadonlyMap<string, GlobalPrefix>;
  /** How the run's applications serve API versions, keyed by `routeVersioningKey`. */
  versionings?: ReadonlyMap<string, AppVersioning>;
  /** What the run's applications and modules put around routes, keyed by `wrapperRegistrationsKey`. */
  wrapperRegistrations?: ReadonlyMap<string, WrapperRegistrations>;
  /** By pack, the mount calls that serve requests beside the routes suss read. */
  servedBeside?: ReadonlyMap<string, readonly MountBeside[]>;
  /** By pack, the project's own functions that its mount calls run. */
  middleware?: ReadonlyMap<string, readonly MiddlewareMounted[]>;
  /** What a mount call on this app or router serves, or null when the index found its app and has it already. */
  mountNotRead?(
    pack: string,
    call: CallExpression,
    method: string,
    on: string,
  ): MountNotRead | null;
  /** By pack that states what it serves beside its routes, the creation site of every app and router it builds. */
  servers?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The calls that register a plugin suss followed, or one of a package that adds no route, by node id. */
  pluginsFollowed?: ReadonlySet<string>;
  /** By router node id, every call that mounts it, whether or not its path reads. */
  mountCalls?: ReadonlyMap<string, readonly MountCall[]>;
  /** By mount call, where among its arguments the routers it mounts are. */
  mountedRouters?: ReadonlyMap<Node, ReadonlySet<number>>;
}

export interface MountNotRead {
  beside: readonly MountBeside[];
  middleware: readonly MiddlewareMounted[];
}

/** A call that mounts a router, whether or not the path it mounts it under reads. */
export interface MountCall {
  parentRouterId: string;
  childRouterId: string;
  /** The calls the router it mounts on came through, and those of the router it mounts. */
  parentCalls: RouterCalls | null;
  childCalls: RouterCalls | null;
  /** The file that makes the router it mounts. */
  childFile: SourceFile;
  /** Empty when the call writes no path, and null when it writes one that does not read as a string. */
  prefix: string | null;
  /** Which paths get a slash behind the prefix, when the pack says so. */
  slashBefore?: SlashBefore;
  /** Why the empty prefix may be wrong, when what is in the path's place was only taken for middleware. */
  doubt?: string;
  /** What may change the list this mount is read from, so it may be gone or different by the time the call runs. */
  changedAt?: ChangePlace;
  call: CallExpression;
  /** Where the router is among the call's arguments. */
  position: number;
}

/** Where one router is mounted. */
export interface RouterMounts {
  /** Each full prefix that reads. */
  paths: readonly string[];
  /** Whether it is also mounted under itself, or in more places than are listed. */
  unread: boolean;
  /** Which paths written on it get a slash behind the prefix. */
  slashBefore?: SlashBefore;
  /** Why a prefix in `paths` may be wrong, for each one that may be. */
  doubts?: ReadonlyMap<string, UncertainPath>;
}

export function discoverRegistrationCalls(
  sourceFile: SourceFile,
  match: Extract<DiscoveryPattern["match"], { type: "registrationCall" }>,
  kind: string,
  bindingExtraction?: BindingExtraction,
  resolution?: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
  expandedElsewhere?: ExpandedRegistrations,
  routeWrapperPattern?: DiscoveryPattern,
  packMethods: ReadonlySet<string> = new Set(),
  routeOptions?: RouteOptions,
  library: LibraryListing = listingOf(),
): DiscoveredUnit[] {
  const results: DiscoveredUnit[] = [];

  // Steps 1 and 2: which import this pattern is about, and which
  // variables in the file are set to the result of calling it.
  const registrationSubjects = registrationSubjectsOf(
    sourceFile,
    match.importModule,
    match.importName,
    resolution,
  );
  const registrationMethods = registrationMethodsOf(match);
  if (
    !looksForRegistrations(sourceFile, match, registrationSubjects, resolution)
  ) {
    return results;
  }

  // Step 3: Walk all call expressions and match registration chains
  const anonymousLabels = new Map<string, number>();
  sourceFile.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) {
      return;
    }

    const callee = node.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
      return;
    }

    const methodName = callee.getName();
    if (!registrationMethods.includes(methodName)) {
      return;
    }

    // The call sites have the path and the handler, which the body doesn't.
    const expandedBy = expandedElsewhere?.expandedBy(node) ?? null;
    if (expandedBy !== null) {
      return;
    }

    // The subject of the call must resolve to our registration variable
    const receiver = receiverOf(
      callee.getExpression(),
      registrationSubjects,
      match,
      resolution,
    );

    if (receiver.kind === "none") {
      return;
    }

    // The pack's `bindingExtraction` says whether the call gives a method
    // and a path. A pack that declares neither, such as a message bus's
    // `bus.on(event, handler)`, gets a function-call binding.
    const written = (): OptionsRoute | null =>
      bindingExtraction === undefined
        ? null
        : extractRouteInfoFromBinding(
            node,
            methodName,
            bindingExtraction,
            resolution,
          );
    if (receiver.kind === "several") {
      results.push(
        ...declinedRegistration(
          node,
          callee,
          methodName,
          kind,
          written,
          receiver,
          resolution,
        ),
      );
      return;
    }
    const subjectNode = receiver.node;
    if (
      appStaysInItsFunction(
        callee.getExpression(),
        subjectNode,
        new Set([...packMethods, ...registrationMethods]),
        resolution,
      )
    ) {
      // No request reaches such an app, so nothing of it is missing.
      noteRouteCall(node);
      return;
    }

    const registrationSubjectId = nodeId(subjectNode);
    const placed = (route: RouteAt): RoutePlacement[] =>
      routePlacements(
        route,
        subjectNode,
        callee.getExpression(),
        mountPrefixes,
        resolution,
      );
    const fromOptions =
      routeOptions === undefined
        ? null
        : unitsFromOptions(node, routeOptions, {
            match,
            kind,
            methodName,
            registrationSubjectId,
            written,
            placed,
            resolution,
            anonymousLabels,
          });
    if (fromOptions !== null) {
      results.push(...fromOptions);
      return;
    }

    // Step 4: Extract handlers from the call
    const args = node.getArguments();
    const lastArg = args[args.length - 1] as Node | undefined;
    const handler =
      lastArg === undefined ? null : functionValueOf(lastArg, resolution);
    const mapped =
      handler === null
        ? handlersHandedOver(node, kind, registrationSubjectId, resolution)
        : null;
    if (mapped !== null) {
      results.push(...mapped);
      return;
    }

    const routeWritten = written();
    const placements =
      routeWritten === null ? [] : placementsOf(routeWritten, placed);
    if (handler !== null) {
      const chain =
        routeWrapperPattern === undefined
          ? null
          : handlerChain(
              handler,
              {
                args,
                binding: bindingExtraction,
                pathRead: routeWritten !== null,
              },
              {
                call: node,
                pattern: routeWrapperPattern,
                methodName,
                routeInfo: firstPlaced(placements) ?? routeWritten,
                resolution,
                anonymousLabels,
              },
              library,
            );
      const served = placements.length === 0 ? [{}] : placements;
      results.push(
        ...served.map((placement) => ({
          func: handler,
          kind,
          // The verb is there to label the unit for the reader; nothing calls it.
          name: methodName,
          nameKind: "label" as const,
          registrationSubjectId,
          registeredBy: { call: node, as: "lastArgument" as const },
          ...placement,
          ...(chain === null || chain.references.length === 0
            ? {}
            : { routeWrappers: chain.references }),
          ...(chain === null || chain.unfollowed.length === 0
            ? {}
            : { routeUnfollowed: chain.unfollowed }),
        })),
      );
      if (chain !== null) {
        results.push(...chain.units);
      }
      return;
    }
    // The caller of this function supplies the handler, so the route is
    // reported with nothing behind it. Any other unread argument may
    // still be followed by a rule, so it is not reported as unreadable.
    if (
      lastArg !== undefined &&
      namesAParameter(lastArg) &&
      passesMoreThanAPath(args, bindingExtraction)
    ) {
      results.push(
        ...placements.map((placement) => ({
          func: null,
          announcedAt: node,
          kind,
          name: methodName,
          nameKind: "label" as const,
          registrationSubjectId,
          ...placement,
        })),
      );
    }
  });

  return results;
}

/** Whether a call has an argument after its path. `app.get(name)`, which reads a setting in Express, doesn't. */
export function passesMoreThanAPath(
  args: readonly Node[],
  binding: BindingExtraction | undefined,
): boolean {
  return (
    binding?.path.type !== "fromArgument" ||
    args.length > binding.path.position + 1
  );
}

/** The first placement with a path, which an unnamed wrapper on the route is labelled with. */
function firstPlaced(
  placements: readonly RoutePlacement[],
): OptionsRoute | null {
  const placed = placements.find(({ routeInfo }) => routeInfo?.path != null);
  return placed?.routeInfo ?? null;
}

type RouteAt = OptionsRoute & { path: string };

/** What `unitsFromOptions` needs to know about the call its options are in. */
interface OptionsCall {
  match: DiscoveryPattern["match"];
  kind: string;
  methodName: string;
  registrationSubjectId: string;
  /** The route the call states outside its options, if it does. */
  written: () => OptionsRoute | null;
  /** Where a route is served, once for each path its router is mounted at. */
  placed: (route: RouteAt) => RoutePlacement[];
  resolution: ResolutionStore | undefined;
  anonymousLabels: Map<string, number>;
}

/**
 * The routes a call registers with an object of options, and the hooks
 * that object sets as units of their own. Null when the call takes its
 * handler where the options would go, `app.get(url, handler)`, so the
 * caller reads it as a call without any.
 */
function unitsFromOptions(
  call: CallExpression,
  options: RouteOptions,
  at: OptionsCall,
): DiscoveredUnit[] | null {
  const { resolution } = at;
  const args = call.getArguments();
  const object = args[options.position] as Node | undefined;
  const handlerArgument = args[options.position + 1] as Node | undefined;
  if (object === undefined) {
    return null;
  }
  if (
    handlerArgument === undefined &&
    !statesRoute(options) &&
    objectLiteralOf(object, resolution) === null
  ) {
    return null;
  }

  const read = readRouteOptions(object, options, resolution);
  const handler = handlerArgument ?? read.handler;
  const func = handler === null ? null : functionValueOf(handler, resolution);
  const placements = placementsRead(read, options, at);
  const chain = hookChainOf(call, read, placements[0]?.routeInfo ?? null, at);
  return [
    ...placements.map((placement) => ({
      func,
      ...(func === null ? { announcedAt: call } : {}),
      kind: at.kind,
      name: at.methodName,
      nameKind: "label" as const,
      registrationSubjectId: at.registrationSubjectId,
      registeredBy: { call, as: registeredAs(handlerArgument) },
      ...placement,
      ...unreadIn(read.unread, placement),
      ...(chain.references.length === 0
        ? {}
        : {
            routeWrappers: chain.references,
            routeWrapperStages: chain.stages,
          }),
      ...(chain.unfollowed.length === 0
        ? {}
        : { routeUnfollowed: chain.unfollowed }),
    })),
    ...chain.units,
  ];
}

function registeredAs(
  handlerArgument: Node | undefined,
): "lastArgument" | "property" {
  return handlerArgument === undefined ? "property" : "lastArgument";
}

/** Where the routes of a call with options are served, or one placement that says nothing when no route is stated. */
function placementsRead(
  read: ReadRouteOptions,
  options: RouteOptions,
  at: OptionsCall,
): RoutePlacement[] {
  if (statesRoute(options)) {
    return read.routes.flatMap((route) => placedRoute(route, at.placed));
  }

  const written = at.written();
  return written === null ? [{}] : placementsOf(written, at.placed);
}

/** The path a route gets while its router's mounts are put in front of one that wasn't read. */
const ANY_PATH = pathsUnder("");

/** Where a route is served. One whose path wasn't read keeps its method, and may be anywhere under its router's mounts. */
function placedRoute(
  { method, path, unreadParts }: OptionsRoute,
  placed: OptionsCall["placed"],
): RoutePlacement[] {
  return path === null
    ? [
        {
          routeInfo: { method, path },
          unreadPath: {
            why: "suss couldn't read the path this route is registered with",
            ...fitsOf(placed({ method, path: ANY_PATH })),
          },
        },
      ]
    : placed({
        method,
        path,
        ...(unreadParts === undefined ? {} : { unreadParts }),
      });
}

/** The paths a route fits when it's served at one of these places, unless one of them says nothing about where it is. */
function fitsOf(places: readonly RoutePlacement[]): Pick<UnreadPath, "fits"> {
  const fits = places.flatMap(({ routeInfo, uncertainPath }) => {
    const path = routeInfo?.path ?? null;
    return path === null || path === ANY_PATH || uncertainPath !== undefined
      ? []
      : [path];
  });
  return fits.length === places.length && fits.length > 0 ? { fits } : {};
}

/** Where a route written in the call is served, with a gap when its method or its path wasn't read. */
export function placementsOf(
  route: OptionsRoute,
  placed: OptionsCall["placed"],
): RoutePlacement[] {
  const parts = [
    ...(route.method === null ? ["method"] : []),
    ...(route.path === null ? ["path"] : []),
  ];
  const placements = placedRoute(route, placed);
  return parts.length === 0
    ? placements
    : placements.map((placement) => ({
        ...placement,
        unreadBinding: `suss couldn't read the ${parts.join(" and ")} this route is registered with, so it doesn't pair with anything`,
      }));
}

/** What the options and the router's mount each left unread, as one text. */
function unreadIn(
  options: string | null,
  placement: RoutePlacement,
): Pick<DiscoveredUnit, "unreadBinding"> {
  const reasons = [options, placement.unreadBinding ?? null].filter(
    (reason) => reason !== null,
  );
  return reasons.length === 0 ? {} : { unreadBinding: reasons.join(". ") };
}

/**
 * A hook of one route's own is often its guard, so one from a package is
 * reported too, unless it is of a kind that can't change the response.
 */
function hookStopOf(element: Node, hook: RouteHook): UnfollowedCall | null {
  const written = element.getText().split("\n")[0] ?? "";
  return changesResponse(hook)
    ? { callee: written.slice(0, 80), reason: "unfollowedHook" }
    : null;
}

function callsOutOfSight(
  unit: DiscoveredUnit,
  hook: RouteHook,
  { resolution }: OptionsCall,
): UnfollowedCall[] {
  if (unit.func === null) {
    return [];
  }
  const { unfollowed, files } = hookCallsOf(unit.func, hook, resolution);
  for (const file of files) {
    recordFileDependency(file);
  }
  return unfollowed === null ? [] : [unfollowed];
}

/** The functions a route's options run around its handler, read with each hook's own terminals. */
function hookChainOf(
  call: CallExpression,
  read: ReadRouteOptions,
  routeInfo: OptionsRoute | null,
  at: OptionsCall,
): RouteChain & { stages: number[] } {
  const chains = read.hooks.map(({ hook, stage, values }) => {
    const pattern: DiscoveryPattern = {
      kind: "middleware",
      match: at.match,
      wraps: {
        constructorOption: hook.option,
        targetPosition: 0,
        continuationParam: hook.continuationParam,
      },
    };
    const chain = routeChainOf(values, {
      call,
      pattern,
      methodName: hook.option,
      routeInfo,
      resolution: at.resolution,
      anonymousLabels: at.anonymousLabels,
      unfollowed: (written) => ({ stop: hookStopOf(written, hook) }),
    });
    return {
      ...chain,
      units: chain.units.map((unit) => ({
        ...unit,
        terminals: hook.terminals,
      })),
      unfollowed: [
        ...chain.unfollowed,
        ...chain.units.flatMap((unit) => callsOutOfSight(unit, hook, at)),
      ],
      stages: chain.references.map(() => stage),
    };
  });
  return {
    units: chains.flatMap((chain) => chain.units),
    references: chains.flatMap((chain) => chain.references),
    unfollowed: chains.flatMap((chain) => chain.unfollowed),
    stages: chains.flatMap((chain) => chain.stages),
  };
}

/**
 * What the project helper index says it has already expanded, which the
 * walk consults so one registration does not become two summaries.
 */
export type ExpandedRegistrations = Pick<ProjectHelperIndex, "expandedBy">;

/**
 * The handlers a registration hands over in an object rather than as its
 * last argument, as ts-rest's `s.router(contract, { getUser })` does.
 * The object may be written in the call or passed by name, and a handler
 * in it may be a method, a property, a shorthand property, or come in
 * through a spread. Each unit is named by the key its handler is set
 * under, since that key is how the contract lists the route. Null when
 * no argument is an object, so the caller reads the call the other way.
 */
function handlersHandedOver(
  call: CallExpression,
  kind: string,
  registrationSubjectId: string,
  resolution: ResolutionStore | undefined,
): DiscoveredUnit[] | null {
  const objects = call.getArguments().flatMap((arg) => {
    const object = objectLiteralOf(arg, resolution);
    return object === null ? [] : [object];
  });
  if (objects.length === 0) {
    return null;
  }
  return objects.flatMap((object) =>
    heldFunctionsOf(object, resolution).map((held) => ({
      func: held.func,
      kind,
      name: held.key ?? keyAsWritten(held.property),
      registrationSubjectId,
      registeredBy: { call, as: "property" as const },
    })),
  );
}

/** A computed key that does not settle keeps the text in its brackets, the name there is to show for it. */
function keyAsWritten(property: ObjectLiteralElementLike): string {
  return Node.isMethodDeclaration(property) ||
    Node.isPropertyAssignment(property)
    ? memberNameOf(property)
    : property.getText();
}

/**
 * The registration whose receiver the store declined, said out loud.
 *
 * The route has no path, since naming the app the walk happened to see
 * first would put it somewhere it may not be. The handler is still
 * summarized, so a reader has the code the run left out and a gap on it
 * saying why. The README beside this file has the rest.
 */
function declinedRegistration(
  call: CallExpression,
  callee: Node,
  methodName: string,
  kind: string,
  written: () => OptionsRoute | null,
  receiver: Extract<ResolvedReceiver, { kind: "several" }>,
  resolution: ResolutionStore | undefined,
): DiscoveredUnit[] {
  const args = call.getArguments();
  const lastArg = args[args.length - 1] as Node | undefined;
  const handler =
    lastArg === undefined ? null : functionValueOf(lastArg, resolution);
  if (handler === null) {
    return [];
  }
  const route = written();
  return [
    {
      func: handler,
      kind,
      name: methodName,
      nameKind: "label",
      ...(route === null
        ? {}
        : {
            routeInfo: { ...route, path: null },
            unreadPath: {
              why: `suss can't tell which of ${receiver.candidates} apps this route is on`,
              ...(route.path === null
                ? {}
                : { fits: [pathsEndingIn(route.path)] }),
            },
          }),
      registeredBy: { call, as: "lastArgument" },
      unfollowed: {
        callee: callee.getText(),
        reason: "multipleReceivers",
        candidates: receiver.candidates,
      },
    },
  ];
}

/** What reading the functions listed before a route's handler turns up. */
interface RouteChain {
  /** Each listed function, as a unit of its own to summarize. */
  units: DiscoveredUnit[];
  /** The handler's references to those units, and to what suss has no function for, in the order they run. */
  references: WrapperReference[];
  /** The hooks suss couldn't follow, or couldn't follow every call in. */
  unfollowed: UnfollowedCall[];
}

/** What `routeChainOf` needs to know about the call the functions are listed in. */
interface ChainReading {
  call: CallExpression;
  pattern: DiscoveryPattern;
  methodName: string;
  routeInfo: OptionsRoute | null;
  resolution: ResolutionStore | undefined;
  /** The unnamed wrappers each label and route has had so far in the file. */
  anonymousLabels: Map<string, number>;
  /** What a listed value suss can't follow to a function leaves on the route. */
  unfollowed: (written: Node) => LeftOnRoute;
  /** What a listed function hands the request to, which runs for the route too. */
  handedOn?: (func: FunctionRoot, name: string) => readonly HandedOn[];
}

/** A reference that says what the value sends or that it's unread, a stop, or neither for one that never responds. */
interface LeftOnRoute {
  reference?: WrapperReference | null;
  stop?: UnfollowedCall | null;
}

/**
 * The functions `router.post("/", validate, handler)` lists before its
 * handler, read with the pack's middleware declaration so each has the
 * pack's continuation as a terminal and composition can splice the
 * handler in where it calls it. A list of them, which Express also
 * accepts, is read in order, written in the call or kept in a constant.
 *
 * An unnamed function written in the call goes by the factory it is
 * passed to or the route's verb, followed by the route, so two on
 * different routes in one file stay two units.
 */
function routeChainOf(
  listed: readonly Node[],
  reading: ChainReading,
): RouteChain {
  const { pattern, resolution, unfollowed } = reading;
  const chain: RouteChain = { units: [], references: [], unfollowed: [] };
  const functions = listed.flatMap((argument) =>
    everyFunctionIn(argument, resolution),
  );
  for (const { written, target, mayNotRun } of functions) {
    const doubt = mayNotRun === undefined ? {} : { mayNotRun };
    if (target === null) {
      const { reference, stop } = unfollowed(written);
      if (reference != null) {
        chain.references.push({ ...reference, ...doubt });
      }

      if (stop != null) {
        chain.unfollowed.push(stop);
      }
      continue;
    }

    const { name, named, line } = listedName(target, written, reading);
    chain.units.push({
      func: target,
      kind: pattern.kind,
      name,
      pattern,
      ...(named ? {} : { nameKind: "label" as const }),
    });
    const handedOn = reading.handedOn?.(target, named ? name : "this function");
    chain.references.push(
      {
        file: target.getSourceFile().getFilePath(),
        name,
        ...(line === undefined ? {} : { line }),
        ...doubt,
      },
      ...(handedOn ?? []).map(({ reference }) => ({ ...reference, ...doubt })),
    );
  }
  return chain;
}

/** Each function an argument lists, with the reason it may not run where a list may change or the code picks one. */
function everyFunctionIn(
  argument: Node,
  resolution: ResolutionStore | undefined,
): RegisteredFunction[] {
  const { functions, changedAt } = registeredBy(argument, resolution);
  if (changedAt === null) {
    return [...functions];
  }
  // What the file adds to the list isn't among the functions, so the list itself is unread too.
  const added = changesInItsFile(changedAt)
    ? [{ written: argument, target: null }]
    : [];
  return [...functions, ...added].map((one) => ({
    mayNotRun: "this function comes from a list that other code may change",
    ...one,
  }));
}

function listedName(
  target: FunctionRoot,
  written: Node,
  { call, methodName, routeInfo, anonymousLabels }: ChainReading,
): WrapperName {
  return wrapperNameOf(target, call, () => {
    const label = `${factoryNameOf(written) ?? methodName}@${routeWhere(routeInfo)}`;
    const seen = anonymousLabels.get(label) ?? 0;
    anonymousLabels.set(label, seen + 1);
    return { name: numberedLabel(label, seen), named: false };
  });
}

/** The arguments of a call that ends with a route's handler. */
interface RouteArguments {
  args: readonly Node[];
  /** Where the route's method and path are among them. */
  binding: BindingExtraction | undefined;
  pathRead: boolean;
}

/** What runs for a route besides its handler: the functions listed before it, and whatever those and the handler hand the request to. */
function handlerChain(
  handler: FunctionRoot,
  written: RouteArguments,
  at: Omit<ChainReading, "unfollowed" | "handedOn">,
  library: LibraryListing,
): RouteChain {
  const { resolution } = at;
  const { wraps } = at.pattern;
  const registersWith =
    wraps !== undefined && "method" in wraps ? wraps.method : "";
  const handedOnAs =
    (role: WrapperRole) =>
    (func: FunctionRoot, name: string): HandedOn[] =>
      handedOnBy(
        { func, continuationParam: wraps?.continuationParam, name, role },
        library,
        resolution,
      );
  const chain = routeChainOf(listedBefore(written, registersWith, resolution), {
    ...at,
    unfollowed: (one) =>
      unfollowedMiddleware(one, registersWith, library, resolution),
    handedOn: handedOnAs(MIDDLEWARE),
  });
  const inside = handedOnAs(INSIDE)(handler, "the handler");
  return {
    ...chain,
    references: [
      ...chain.references,
      ...inside.map(({ reference }) => reference),
    ],
  };
}

/**
 * The arguments before the handler, without the ones the route itself is
 * read from. When its path didn't read, middleware in that place counts.
 */
function listedBefore(
  { args, binding, pathRead }: RouteArguments,
  registersWith: string,
  resolution: ResolutionStore | undefined,
): Node[] {
  const isRouteAt = (position: number, argument: Node): boolean =>
    [binding?.method, binding?.path].some(
      (part) =>
        part !== undefined &&
        "position" in part &&
        part.position === position &&
        (pathRead ||
          part.type !== "fromArgument" ||
          !isMiddlewareFirst(
            registeredBy(argument, resolution).functions,
            registersWith,
            resolution,
          )),
    );
  return args
    .slice(0, -1)
    .filter((argument, position) => !isRouteAt(position, argument));
}

const MIDDLEWARE: WrapperRole = { what: "middleware", runs: "before" };

/** What a handler hands its own request to. */
const INSIDE: WrapperRole = { what: "function", runs: "inside" };

/** What a value before the handler leaves when it's no function suss can read. A router's routes are read elsewhere. */
function unfollowedMiddleware(
  written: Node,
  registersWith: string,
  library: LibraryListing,
  resolution: ResolutionStore | undefined,
): LeftOnRoute {
  const kind = unfollowedKindOf(written, registersWith);
  return resolution === undefined || kind === "router" || kind === "neither"
    ? {}
    : { reference: referenceFor(written, MIDDLEWARE, library, resolution) };
}

/** The route an unnamed wrapper is named after, or `?` when the call does not give one. */
function routeWhere(routeInfo: OptionsRoute | null): string {
  return routeInfo === null
    ? "?"
    : `${routeInfo.method ?? "?"} ${routeInfo.path ?? "?"}`;
}

/** The first unnamed wrapper with a label keeps it, and later ones in the file take a number. */
function numberedLabel(label: string, seen: number): string {
  return seen === 0 ? label : `${label}#${seen + 1}`;
}

/** The fields of a unit that say which route it is. */
export type RoutePlacement = Pick<
  DiscoveredUnit,
  | "routeInfo"
  | "mount"
  | "onRouter"
  | "unreadBinding"
  | "uncertainPath"
  | "unreadPath"
>;

/**
 * Where a route written on a router is served: once for each path its
 * router is mounted at, and once with no path when the mounts go in a
 * circle or there are too many to list.
 */
export function routePlacements(
  written: RouteAt,
  routerNode: Node | undefined,
  receiver: Node | undefined,
  mountPrefixes: MountPrefixIndex | undefined,
  resolution: ResolutionStore | undefined,
): RoutePlacement[] {
  if (routerNode === undefined || mountPrefixes === undefined) {
    return [{ routeInfo: written }];
  }
  const calls = callsBehind(receiver ?? routerNode, routerNode, resolution);
  const { paths, unread, slashBefore, doubts } = mountPrefixes.mountsOf(
    routerNode,
    calls,
  );
  const placed: RoutePlacement[] = paths.map((prefix) => {
    const uncertainPath = doubts?.get(prefix);
    const path = joinMountedPath(prefix, written.path, slashBefore);
    return {
      routeInfo: { ...written, path },
      onRouter: { calls, prefix },
      ...(paths.length > 1
        ? { mount: { siblings: paths.length, prefix } }
        : {}),
      ...(uncertainPath !== undefined ? { uncertainPath } : {}),
    };
  });
  if (unread) {
    const why = `${routeWhere(written)} is on a router mounted under itself, or in more places than suss lists`;
    placed.push({
      routeInfo: { ...written, path: null },
      unreadBinding: `${why}, so this route has no path and doesn't pair with anything`,
      unreadPath: { why, fits: [pathsEndingIn(written.path)] },
    });
  }
  return placed;
}

/**
 * Read the facts of every file a pack that registers handlers applies
 * to, before anything asks which routable a registration was made on.
 *
 * What joins a route registered on a parameter to the app behind it is
 * the call that passed the app, and that call is in a file importing
 * this one. A store query widens the other way, along the imports of
 * the file it starts in, so the caller is somewhere it never arrives.
 * A run whose packs register nothing reads nothing here.
 */
export function readRegisteringFiles(
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
  resolution: ResolutionStore,
): void {
  const files: SourceFile[] = [];
  for (const [sourceFile, packs] of packsByFile) {
    const registers = packs.some((pack) =>
      pack.discovery.some(
        (pattern) => pattern.match.type === "registrationCall",
      ),
    );
    if (registers) {
      files.push(sourceFile);
    }
  }
  resolution.extractFiles(files);
}

/**
 * Where each variable of a file that is an app or a router gets it, by
 * the variable's declaration. Two functions in one file can each call
 * theirs `router`, so the name alone doesn't say which router it is.
 */
export type RegistrationSubjects = ReadonlyMap<LocalDeclaration, Node>;

/**
 * The routable a registration call's receiver is, or undefined when it
 * is not one. The map from `registrationSubjectsOf` settles the common
 * case in this file's own syntax. A receiver it misses is put to the
 * store, which follows however the value was moved: a class field, a
 * destructured name, a property on an object. The store keeps the
 * single-answer policy, so a receiver that could be two different
 * constructions is no subject.
 */
export function subjectNodeFor(
  subject: Node,
  subjects: RegistrationSubjects,
  match: { importModule: string; importName: string },
  resolution: ResolutionStore | undefined,
): Node | undefined {
  const receiver = receiverOf(subject, subjects, match, resolution);
  return receiver.kind === "routable" ? receiver.node : undefined;
}

/**
 * What a registration call's receiver came to. `several` is the one
 * the store declined on rather than never found, and it is kept apart
 * so the caller can say a registration was dropped instead of passing
 * over a method call that was never a registration at all.
 */
export type ResolvedReceiver =
  | { kind: "routable"; node: Node }
  | { kind: "none" }
  | { kind: "several"; candidates: number };

const NOT_A_ROUTABLE: ResolvedReceiver = { kind: "none" };

export function receiverOf(
  subject: Node,
  subjects: RegistrationSubjects,
  match: { importModule: string; importName: string },
  resolution: ResolutionStore | undefined,
): ResolvedReceiver {
  // First, since a plugin's parameter often has the outer app's name.
  const given = resolution?.givenAppsAt(subject) ?? [];
  const [app] = given;
  if (app !== undefined) {
    if (given.length > 1) {
      return { kind: "several", candidates: given.length };
    }

    return app.importModule === match.importModule &&
      app.importName === match.importName
      ? { kind: "routable", node: app.node }
      : NOT_A_ROUTABLE;
  }

  const known = entryNamed(subject, subjects);
  const started: ResolvedReceiver =
    known === undefined ? NOT_A_ROUTABLE : { kind: "routable", node: known };
  // The map has what a variable starts as, which a later write may replace.
  const mayBeAnother =
    known === undefined
      ? Node.isIdentifier(subject) ||
        Node.isPropertyAccessExpression(subject) ||
        resolution?.returnsItsReceiver(subject) === true
      : refersToReassigned(subject);
  if (resolution === undefined || !mayBeAnother) {
    return started;
  }
  const construction = resolution.subjectConstructionOf(
    subject,
    match.importModule,
    match.importName,
  );
  if (construction !== null) {
    return { kind: "routable", node: construction };
  }
  if (known !== undefined) {
    return started;
  }
  const candidates = resolution.subjectCandidateCountOf(
    subject,
    match.importModule,
    match.importName,
  );
  return candidates > 1 ? { kind: "several", candidates } : NOT_A_ROUTABLE;
}

/** Whether route discovery reads a file's registration calls for the pattern at all. */
export function looksForRegistrations(
  sourceFile: SourceFile,
  match: Extract<DiscoveryPattern["match"], { type: "registrationCall" }>,
  subjects: RegistrationSubjects,
  resolution: ResolutionStore | undefined,
): boolean {
  return (
    subjects.size > 0 ||
    storeCanFindSubjects(
      sourceFile,
      match,
      resolution,
      registrationMethodsOf(match),
    )
  );
}

/**
 * Whether a file with no syntactic subject is still worth walking: it
 * imports the library, and there is a store to put receivers to. The
 * import gate is what keeps the store question from being asked about
 * every method call in every file. It asks for the module rather than
 * for the constructor, because a function the app was passed to never
 * calls `express()`. The README's "a receiver is what the store says
 * it is" explains why widening this stays safe.
 *
 * A file that never imports the library is let through when an app was
 * already followed into it. It can still register on a router a project
 * function returned, `const router = buildItems()`.
 * It is let through only when one of `methods` is called on a variable
 * set to a call's result, so the store is asked about nothing else.
 */
export function storeCanFindSubjects(
  sourceFile: SourceFile,
  match: { importModule: string },
  resolution: ResolutionStore | undefined,
  methods: readonly string[] = [],
): boolean {
  if (resolution === undefined) {
    return false;
  }
  if (
    loadsOfModules(sourceFile, [match.importModule]).length > 0 ||
    resolution.isGivenRoutable(sourceFile)
  ) {
    return true;
  }
  return methods.length > 0 && callsOnCallResult(sourceFile, methods);
}

/**
 * Whether the file calls one of `methods` on a variable it set to the
 * result of a call. Read from the syntax alone, once per file, since
 * every pattern of every pack asks this of a file it applies to.
 */
function callsOnCallResult(
  sourceFile: SourceFile,
  methods: readonly string[],
): boolean {
  let called = methodsCalledOnCallResults.get(sourceFile);
  if (called === undefined) {
    called = collectMethodsCalledOnCallResults(sourceFile);
    methodsCalledOnCallResults.set(sourceFile, called);
  }
  return methods.some((method) => called.has(method));
}

const methodsCalledOnCallResults = createPerFileCache<ReadonlySet<string>>();

/** The method names called on a variable the file set to a call's result. */
function collectMethodsCalledOnCallResults(
  sourceFile: SourceFile,
): ReadonlySet<string> {
  const setToCalls = new Set<string>();
  const calledOn = new Map<string, Set<string>>();
  sourceFile.forEachDescendant((node) => {
    if (Node.isVariableDeclaration(node)) {
      const init = node.getInitializer();
      if (init !== undefined && Node.isCallExpression(init)) {
        setToCalls.add(node.getName());
      }
      return;
    }
    if (!Node.isCallExpression(node)) {
      return;
    }
    const callee = node.getExpression();
    if (
      !Node.isPropertyAccessExpression(callee) ||
      !Node.isIdentifier(callee.getExpression())
    ) {
      return;
    }
    const receiver = callee.getExpression().getText();
    const methods = calledOn.get(receiver) ?? new Set<string>();
    methods.add(callee.getName());
    calledOn.set(receiver, methods);
  });
  const called = new Set<string>();
  for (const name of setToCalls) {
    for (const method of calledOn.get(name) ?? []) {
      called.add(method);
    }
  }
  return called;
}

/**
 * The local variables in `sourceFile` set to the result of calling
 * `importName` (imported from `importModule`), plus any parameter
 * typed with it. This is what a registration call's subject, and a
 * mount call's subject, both have to resolve to: the routable itself.
 *
 * Shared between route, mount and wrapper discovery so the three ask
 * "which variable is the routable" the same way rather than growing
 * their own copies of import and call-shape resolution.
 *
 * A parameter comes back as the app a caller passed it when the store
 * settles on one, as itself when there is no store or the store settles
 * on nothing, and not at all when callers pass it two different values.
 */
export function registrationSubjectsOf(
  sourceFile: SourceFile,
  importModule: string,
  importName: string,
  resolution?: ResolutionStore,
): RegistrationSubjects {
  const spellings = importedReferenceSpellings(
    sourceFile,
    importModule,
    importName,
  );

  const subjects = new Map<LocalDeclaration, Node>();
  if (spellings.length === 0) {
    return subjects;
  }

  sourceFile.forEachDescendant((node) => {
    // A variable set to the result of calling the imported function, as
    // in `const router = Router()`. A factory builds its app inside its
    // own body, so the whole file is walked, not only its top level.
    if (Node.isVariableDeclaration(node)) {
      const init = node.getInitializer();
      if (init === undefined) {
        return;
      }
      const calleeText =
        Node.isCallExpression(init) || Node.isNewExpression(init)
          ? calledThroughComma(init.getExpression()).getText()
          : null;
      if (calleeText !== null && spellings.includes(calleeText)) {
        subjects.set(node, init);
      }
      return;
    }

    // A parameter typed with the import is the app a caller passed, and
    // `creationSiteBehind` asks the store which app that was.
    if (!Node.isParameterDeclaration(node)) {
      return;
    }
    const typeText = writtenTypeOf(node)?.getText();
    if (
      typeText === undefined ||
      !spellings.some(
        (spelling) =>
          typeText === spelling || typeText.startsWith(`${spelling}<`),
      )
    ) {
      return;
    }
    const behind = creationSiteBehind(node, resolution);
    if (behind !== null) {
      subjects.set(node, behind);
    }
  });

  return subjects;
}

/**
 * The type written for a parameter. A function assigned to a variable can
 * leave its parameters without one and get them from the variable's type:
 * `const routes: (app: Express) => void = (app) => { ... }`.
 */
function writtenTypeOf(parameter: ParameterDeclaration): TypeNode | undefined {
  const own = parameter.getTypeNode();
  if (own !== undefined) {
    return own;
  }

  const declared = parameter.getParent();
  const variable = declared.getParent();
  if (!Node.isParametered(declared) || !Node.isVariableDeclaration(variable)) {
    return undefined;
  }

  const position = declared.getParameters().indexOf(parameter);
  return signatureOf(variable.getTypeNode())
    ?.getParameters()
    [position]?.getTypeNode();
}

/** The function type a type annotation is, written there or under a name in the same file. */
function signatureOf(type: TypeNode | undefined): FunctionTypeNode | undefined {
  const written = Node.isTypeReference(type)
    ? type.getSourceFile().getTypeAlias(type.getText())?.getTypeNode()
    : type;
  return Node.isFunctionTypeNode(written) ? written : undefined;
}

/**
 * The app a caller passed this parameter, so a route or a sub-router
 * registered on it keys on the same creation site as one registered in
 * the file that built the app. The parameter itself where no caller is
 * read or the value passed isn't settled.
 *
 * Null where callers pass two or more different values, as two apps
 * handed to one helper. The parameter is then no subject, and a
 * registration on it is put to the store, which declines it as it
 * declines an untyped receiver with two candidates.
 */
function creationSiteBehind(
  parameter: Node,
  resolution: ResolutionStore | undefined,
): Node | null {
  if (resolution === undefined) {
    return parameter;
  }
  const written = resolution.resolveWrittenValue(parameter);
  if (written === null) {
    return valuesPassedTo(parameter, resolution) > 1 ? null : parameter;
  }
  return Node.isCallExpression(written) || Node.isNewExpression(written)
    ? written
    : parameter;
}

/** How many different values the callers pass this parameter, an argument the store can't settle counting as one of its own. */
function valuesPassedTo(parameter: Node, resolution: ResolutionStore): number {
  const passed = resolution
    .argumentsPassedTo(parameter)
    .map(({ argument }) => argument);
  const written = resolution.resolveWrittenValues(passed);
  return new Set(
    passed.map((argument) => nodeId(written.get(argument) ?? argument)),
  ).size;
}

/**
 * The node ids of every registration subject in `sourceFile`, across
 * every distinct `(importModule, importName)` pair `matches` names.
 * What a mount call's target has to resolve to: the router being
 * mounted is usually tracked under a different import name than the
 * mount call's own subject (`Router()` versus `express()`), so
 * checking membership against one pattern's own subjects alone would
 * miss it. Callers pass every registrationCall pattern belonging to
 * one pack, never patterns from another, since a pack's own mount
 * shape only ever mounts a value that pack itself builds.
 */
export function registrationSubjectIdsOf(
  sourceFile: SourceFile,
  matches: ReadonlyArray<
    Extract<DiscoveryPattern["match"], { type: "registrationCall" }>
  >,
  resolution?: ResolutionStore,
): ReadonlySet<string> {
  const seenImports = new Set<string>();
  const ids = new Set<string>();
  for (const match of matches) {
    const importKey = `${match.importModule}::${match.importName}`;
    if (seenImports.has(importKey)) {
      continue;
    }
    seenImports.add(importKey);
    for (const node of registrationSubjectsOf(
      sourceFile,
      match.importModule,
      match.importName,
      resolution,
    ).values()) {
      ids.add(nodeId(node));
    }
    for (const node of unboundConstructionsOf(
      sourceFile,
      match.importModule,
      match.importName,
    )) {
      ids.add(nodeId(node));
    }
  }
  return ids;
}

/**
 * Every call to the imported constructor that no variable is set to,
 * such as the `Router()` a project function returns. A mount whose
 * target resolves to one of these through the store is a mount of a
 * router this run tracks, so its creation site has to be known here.
 */
function unboundConstructionsOf(
  sourceFile: SourceFile,
  importModule: string,
  importName: string,
): Node[] {
  const spellings = importedReferenceSpellings(
    sourceFile,
    importModule,
    importName,
  );
  if (spellings.length === 0) {
    return [];
  }
  const constructions: Node[] = [];
  sourceFile.forEachDescendant((node) => {
    if (
      (Node.isCallExpression(node) || Node.isNewExpression(node)) &&
      spellings.includes(calledThroughComma(node.getExpression()).getText()) &&
      !Node.isVariableDeclaration(node.getParent())
    ) {
      constructions.push(node);
    }
  });
  return constructions;
}

/**
 * Every mount in `sourceFile` matching `mount` on a variable this
 * pattern's `match` already treats as the routable: one per router and
 * path, and one per entry of the list for a call in a loop. A target
 * counts only when it resolves to a node in `knownSubjectIds`, the
 * creation site of a router this run tracks.
 *
 * The caller passes `knownSubjectIds` because `app.use(prefix, router)`
 * mounts a `Router()` on an `express()`, which two patterns of one pack
 * track. It must not include another pack's subjects, since an Express
 * `.use` never runs a Hono app.
 */
export function discoverMountCalls(
  sourceFile: SourceFile,
  match: Extract<DiscoveryPattern["match"], { type: "registrationCall" }>,
  mount: NonNullable<DiscoveryPattern["mount"]>,
  knownSubjectIds: ReadonlySet<string>,
  resolution?: ResolutionStore,
  packMethods: ReadonlySet<string> = new Set(),
  allBeside?: BesideMounts,
  takesMiddleware = false,
  packageOf: MountReading["packageOf"] = () => null,
): MountCall[] {
  const reading: MountReading = { resolution, packageOf };
  const ownMethods = new Set([
    ...packMethods,
    ...registrationMethodsOf(match),
    mount.method,
  ]);
  const subjects = registrationSubjectsOf(
    sourceFile,
    match.importModule,
    match.importName,
    resolution,
  );
  if (
    subjects.size === 0 &&
    !storeCanFindSubjects(sourceFile, match, resolution, [mount.method])
  ) {
    return [];
  }

  const edges: MountCall[] = [];

  sourceFile.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) {
      return;
    }

    const callee = node.getExpression();
    if (
      !Node.isPropertyAccessExpression(callee) ||
      callee.getName() !== mount.method
    ) {
      return;
    }

    const subjectNode = subjectNodeFor(
      callee.getExpression(),
      subjects,
      match,
      resolution,
    );
    if (subjectNode === undefined) {
      return;
    }

    allBeside?.read(nodeId(node));
    const { readers, asWritten, listedIn, changedAt } = mountReadersOf(
      node,
      resolution,
    );
    const placedFor = (reader: ArgumentReader): PlacedMount =>
      placedMountOf(
        node,
        reader,
        mount,
        takesMiddleware ? match.importModule : null,
        knownSubjectIds,
        reading,
      );
    const placed = readers.map(placedFor);
    if (
      placed.some((one) => one.targets.length > 0) &&
      appStaysInItsFunction(
        callee.getExpression(),
        subjectNode,
        ownMethods,
        resolution,
      )
    ) {
      return;
    }

    if (allBeside !== undefined) {
      const beside = besideOn(nodeId(subjectNode), allBeside);
      for (const one of placed) {
        noteBeside(node, one, mount, beside, reading);
        if (one.routersChangedAt !== undefined) {
          beside.found(besideInChangedList(node, one.routersChangedAt));
        }
      }
      if (changedAt !== undefined) {
        // An entry suss didn't see can be a router only when the list has
        // routers in it, and not when it has the paths of one router.
        const added = placedFor(asWritten);
        if (
          added.targets.length === 0 &&
          placed.some((one) => one.targets.length > 0)
        ) {
          beside.found(besideInChangedList(node, changedAt));
        } else {
          noteBeside(node, added, mount, beside, reading);
        }
      }
    }

    if (
      changedAt === undefined &&
      placed.every(
        (one) => one.targets.length > 0 && !one.prefixes.includes(null),
      )
    ) {
      allBeside?.listed(listedIn);
    }
    for (const one of placed) {
      const { prefixes, targets, doubt } = one;
      if (targets.length === 0) {
        continue;
      }

      const change = changedAt ?? one.pathsChangedAt ?? one.routersChangedAt;
      const receiver = callee.getExpression();
      const parentCalls = callsBehind(receiver, subjectNode, resolution);
      const mounted = targets.map((target) => ({
        ...target,
        childCalls: callsBehind(
          one.args[target.index] ?? target.node,
          target.node,
          resolution,
        ),
      }));
      for (const prefix of prefixes) {
        edges.push(
          ...mounted.map((target) => ({
            parentRouterId: nodeId(subjectNode),
            childRouterId: nodeId(target.node),
            parentCalls,
            childCalls: target.childCalls,
            childFile: target.node.getSourceFile(),
            prefix,
            ...(mount.slashBefore !== undefined
              ? { slashBefore: mount.slashBefore }
              : {}),
            ...(doubt !== undefined ? { doubt } : {}),
            ...(change !== undefined ? { changedAt: placeOf(change) } : {}),
            call: node,
            position: target.position,
          })),
        );
      }
    }
  });

  return edges;
}

/** The same, with each thing found noted as being on one app or router. */
export function besideOn(on: string, beside: BesideMounts): BesideMounts {
  return {
    ...beside,
    found: (one) => beside.found({ ...one, on }),
    middleware: ({ func, at }) =>
      beside.middleware({ func, at: { ...at, on } }),
  };
}

/** How a pack reads one of its mount calls. */
export interface MountCallPattern {
  match: Extract<DiscoveryPattern["match"], { type: "registrationCall" }>;
  mount: NonNullable<DiscoveryPattern["mount"]>;
  /** Whether the pack also registers middleware with this call, where the path goes. */
  takesMiddleware: boolean;
}

/**
 * What a mount call serves when suss couldn't tell which app it's on, as
 * for `target` in `const target = inner ? inner : app`. No router in it
 * was mounted, so their routes may be anywhere under its prefix.
 */
export function noteMountNotRead(
  call: CallExpression,
  { match, mount, takesMiddleware }: MountCallPattern,
  knownSubjectIds: ReadonlySet<string>,
  beside: BesideMounts,
  reading: MountReading,
): void {
  const { readers, asWritten, changedAt } = mountReadersOf(
    call,
    reading.resolution,
  );
  for (const reader of changedAt === undefined
    ? readers
    : [...readers, asWritten]) {
    const placed = placedMountOf(
      call,
      reader,
      mount,
      takesMiddleware ? match.importModule : null,
      knownSubjectIds,
      reading,
    );
    if (placed.targets.length > 0) {
      for (const prefix of placed.prefixes) {
        beside.found(besideNotMounted(call, prefix));
      }
    }
    noteBeside(call, placed, mount, beside, reading);
  }
}

/** What one run of a mount call mounts, and where. */
interface PlacedMount {
  /** Each argument as it is on this run. */
  args: readonly Node[];
  /** The paths the call writes, or null when it writes none that reads. */
  written: readonly string[] | null;
  /** Whether a written path is only the default over a value that didn't read. */
  defaulted: boolean;
  /** Whether the call has a router or middleware where the path would be. */
  pathless: boolean;
  /** Why `pathless` may be wrong, when suss only took the value there for middleware. */
  doubt?: string;
  /** Where the routers go: `""` for a call with no path, and null for a path that didn't read. */
  prefixes: readonly (string | null)[];
  targets: readonly MountTarget[];
  /** What may change the list the paths are read from. */
  pathsChangedAt?: ListChange;
  /** What may change a list of routers spread into the call. */
  routersChangedAt?: ListChange;
}

/** One argument of a mount call on one run, or one value of a list spread there. */
interface PlacedArgument {
  written: Node;
  value: Node;
  /** Where the argument it comes from is in the call. */
  position: number;
  /** What may change the list it was spread from. */
  changedAt?: ListChange;
}

interface MountTarget {
  node: Node;
  /** Where it is once every spread list is written out. */
  index: number;
  position: number;
}

function argumentsPlaced(
  call: CallExpression,
  reader: ArgumentReader,
  resolution: ResolutionStore | undefined,
): PlacedArgument[] {
  return call.getArguments().flatMap((argument, position) => {
    const spread = Node.isSpreadElement(argument)
      ? listedValuesOf(reader.value(argument.getExpression()), resolution)
      : null;
    if (spread === null) {
      return [{ written: argument, value: reader.value(argument), position }];
    }

    const { values, changedAt } = spread;
    return values.map((one) => ({
      written: one,
      value: one,
      position,
      ...(changedAt === null ? {} : { changedAt }),
    }));
  });
}

/** `middlewareFrom` is the pack's own module, or null when the pack doesn't register middleware with the call. */
function placedMountOf(
  call: CallExpression,
  reader: ArgumentReader,
  mount: NonNullable<DiscoveryPattern["mount"]>,
  middlewareFrom: string | null,
  knownSubjectIds: ReadonlySet<string>,
  reading: MountReading,
): PlacedMount {
  const { resolution } = reading;
  const args = argumentsPlaced(call, reader, resolution);
  const prefixArg = args[mount.prefixPosition];
  // `app.use(router)` has a router in the path's own place. Asking that
  // first saves following every router as a string and as a list of them.
  const routerInPlace =
    prefixArg !== undefined &&
    routerBehind(prefixArg.value, knownSubjectIds, resolution) !== null;
  const {
    texts: written,
    defaulted,
    changedAt,
  }: WrittenPaths = prefixArg === undefined || routerInPlace
    ? { texts: null, defaulted: false }
    : pathsWrittenIn(prefixArg.written, reader, resolution);
  const pathsChangedAt =
    written === null ? undefined : (changedAt ?? prefixArg?.changedAt);

  const targets = mountTargetsAmong(
    args,
    written === null ? mount.prefixPosition : mount.targetPosition,
    knownSubjectIds,
    resolution,
  );
  const middleware =
    prefixArg === undefined ||
    written !== null ||
    routerInPlace ||
    changesInItsFile(prefixArg.changedAt)
      ? null
      : middlewareInPlace(prefixArg.value, middlewareFrom, reading);
  const routersChangedAt = targets.flatMap(
    (target) => args[target.index]?.changedAt ?? [],
  )[0];
  const pathless =
    prefixArg === undefined || routerInPlace || middleware !== null;
  return {
    args: args.map((one) => one.value),
    written,
    defaulted,
    pathless,
    ...middleware,
    prefixes: written ?? [pathless ? "" : null],
    targets,
    ...(pathsChangedAt === undefined ? {} : { pathsChangedAt }),
    ...(routersChangedAt === undefined ? {} : { routersChangedAt }),
  };
}

interface WrittenPaths {
  texts: readonly string[] | null;
  defaulted: boolean;
  /** What may change the list the paths are in. */
  changedAt?: ListChange;
}

/** The path an argument writes, or each path of a list of them, as `app.use(["/a", "/b"], router)` takes. */
export function pathsWrittenIn(
  argument: Node,
  reader: ArgumentReader,
  resolution: ResolutionStore | undefined,
): WrittenPaths {
  const { text, defaulted } = reader.text(argument);
  if (text !== null) {
    return { texts: [text], defaulted };
  }
  const listed = listedValuesOf(reader.value(argument), resolution);
  const values = listed?.values ?? [];
  const texts = values.flatMap((one) => stringValueOf(one, resolution) ?? []);
  const changedAt = listed?.changedAt ?? undefined;
  return {
    texts: texts.length > 0 && texts.length === values.length ? texts : null,
    defaulted: false,
    ...(changedAt === undefined ? {} : { changedAt }),
  };
}

function noteBeside(
  call: CallExpression,
  placed: PlacedMount,
  mount: NonNullable<DiscoveryPattern["mount"]>,
  beside: BesideMounts,
  reading: MountReading,
): void {
  const { args, written, defaulted } = placed;
  const underAGuess = placed.doubt !== undefined;
  const routers = placed.targets.map((target) => target.node);
  // A default taken over an unread prefix still places the routes, as a
  // client's default places its call, but the base may be anything.
  if (written === null || defaulted) {
    const inPlace = args[mount.prefixPosition] ?? null;
    noteUnprefixedMount(
      call,
      placed.pathless && !underAGuess ? null : inPlace,
      args,
      { routers, defaulted, underAGuess },
      beside,
      reading,
    );
  }
  for (const prefix of written ?? []) {
    noteMountedBeside(
      call,
      args,
      mount.targetPosition,
      routers,
      prefix,
      beside,
      reading,
    );
  }
}

/**
 * Whether a registration's or a mount's app is a local its function
 * builds and then drops, so no request reaches what is registered on it.
 * The app may still serve when a method outside `ownMethods` runs on it.
 */
export function appStaysInItsFunction(
  receiver: Node,
  construction: Node,
  ownMethods: ReadonlySet<string>,
  resolution: ResolutionStore | undefined,
): boolean {
  const uses = resolution?.usesOfLocal(receiver, construction) ?? null;
  return uses !== null && staysInItsFunction(uses, ownMethods);
}

/**
 * Every method a pack registers something on a routable with: route
 * methods, mount methods and wrapper methods, such as `get` and `use`.
 * Calling any other method on an app, `listen` say, may serve it.
 */
export function methodsRegisteredOn(
  patterns: readonly DiscoveryPattern[],
): Set<string> {
  const methods = new Set<string>();
  for (const pattern of patterns) {
    if (pattern.match.type !== "registrationCall") {
      continue;
    }
    for (const method of registrationMethodsOf(pattern.match)) {
      methods.add(method);
    }
    if (pattern.mount !== undefined) {
      methods.add(pattern.mount.method);
    }
    if (pattern.wraps !== undefined && "method" in pattern.wraps) {
      methods.add(pattern.wraps.method);
    }
  }
  return methods;
}

/** The methods a registration pattern registers with, `get` for `.get`. */
export function registrationMethodsOf(
  match: Extract<DiscoveryPattern["match"], { type: "registrationCall" }>,
): string[] {
  return match.registrationChain.map((c) =>
    c.startsWith(".") ? c.slice(1) : c,
  );
}

/**
 * Every mounted router among a mount call's trailing arguments.
 * `app.use(prefix, router)` puts the router right after the prefix,
 * but middleware can come in between, and Express applies every
 * argument from `targetPosition` on at the same prefix: `app.use("/a",
 * r1, r2)` mounts both `r1` and `r2` under `/a`. So `targetPosition`
 * is a floor rather than a single fixed slot: nothing before it is a
 * candidate (that range is the prefix, and whatever else a pack's own
 * mount shape reserves there), and every argument from it onward that
 * resolves to a node `knownSubjectIds` already tracks as a
 * registration subject's own creation site becomes its own edge.
 *
 * Checking membership rather than accepting whatever resolves is what
 * keeps a middleware argument from being recorded as a mount target
 * in its own right: `writtenNodeOf` resolves a call expression to
 * itself whether or not it is a tracked router, and an edge keyed on
 * some other call's node id is never queried by anything, since
 * nothing else ever asks about that node's prefix.
 */
function mountTargetsAmong(
  args: readonly PlacedArgument[],
  targetPosition: number,
  knownSubjectIds: ReadonlySet<string>,
  resolution: ResolutionStore | undefined,
): MountTarget[] {
  return args.flatMap(({ value, position }, index) =>
    index < targetPosition
      ? []
      : routersBehind(value, knownSubjectIds, resolution).map((node) => ({
          node,
          index,
          position,
        })),
  );
}

/**
 * Each router a value may be. There are several when every write of a
 * variable makes the same one, as `r = Router()` does again in a branch.
 */
function routersBehind(
  value: Node,
  knownSubjectIds: ReadonlySet<string>,
  resolution: ResolutionStore | undefined,
): Node[] {
  const router = routerBehind(value, knownSubjectIds, resolution);
  if (router === null) {
    return [];
  }

  const earlier = resolution?.builtEarlier(value) ?? [];
  return [
    ...earlier.filter((node) => knownSubjectIds.has(nodeId(node))),
    router,
  ];
}

/** The `Router()` a value comes from, or null when it isn't one this run tracks. */
function routerBehind(
  value: Node,
  knownSubjectIds: ReadonlySet<string>,
  resolution: ResolutionStore | undefined,
): Node | null {
  const written = writtenNodeOf(value, resolution);
  return written !== null && knownSubjectIds.has(nodeId(written))
    ? written
    : null;
}

/**
 * The route a registration call states, read where the pack's
 * `bindingExtraction` says its method and its path are. Null when the
 * pack says one of them is elsewhere (`fromContract`, `fromFilename`),
 * since the call registers no route by itself then. A method or a path
 * suss can't read is null in the route, which is still a route.
 */
export function extractRouteInfoFromBinding(
  call: CallExpression,
  methodName: string,
  binding: BindingExtraction,
  resolution?: ResolutionStore,
): OptionsRoute | null {
  // Both halves on one argument's properties: the registration passes
  // a route object, `app.openapi(route, handler)`, with the method and
  // path on it. The object usually lives on a
  // shared contract in another file, so the fact layer follows the
  // reference to the literal before the properties are read.
  if (
    binding.method.type === "fromArgumentProperty" &&
    binding.path.type === "fromArgumentProperty" &&
    binding.method.position === binding.path.position
  ) {
    const arg = call.getArguments()[binding.method.position];
    if (arg === undefined) {
      return null;
    }
    const method = stringPropertyOf(arg, binding.method.property, resolution);
    const path = stringPropertyOf(arg, binding.path.property, resolution);
    return { method: method?.toUpperCase() ?? null, path };
  }

  if (
    binding.method.type !== "fromRegistration" ||
    binding.path.type !== "fromArgument"
  ) {
    return null;
  }

  const args = call.getArguments();
  const pathArg = args[binding.path.position] as Node | undefined;
  if (pathArg === undefined) {
    return null;
  }

  return {
    method: methodRegistered(args, methodName, binding.method, resolution),
    ...routePatternFromArgument(pathArg, resolution),
  };
}

/** The method a registration is for, from the name of the method it calls or from one of its arguments. */
function methodRegistered(
  args: readonly Node[],
  methodName: string,
  from: Extract<BindingExtraction["method"], { type: "fromRegistration" }>,
  resolution: ResolutionStore | undefined,
): string | null {
  if (from.position === "methodName") {
    return from.nameMap?.[methodName] ?? methodName.toUpperCase();
  }

  const arg = args[from.position];
  const written = arg === undefined ? null : stringValueOf(arg, resolution);
  return written?.toUpperCase() ?? null;
}
