// mountPrefix.ts, composing a mounted router's routes with the prefix
// they were mounted under.
//
// Express's `app.use(prefix, router)` and Hono's `app.route(prefix,
// sub)` register a sub-router under a literal path segment, and a
// route declared on that sub-router serves the combined path, not
// the one written at its own registration call. The sub-router is
// often built in a different file than the one that mounts it
// (app.ts imports a router from routes/ordersRouter.ts and mounts it
// there), so finding the prefix a route belongs to means asking the
// resolution store the same question `registrationCall` already asks
// about a handler: what value does this argument name, followed
// wherever that takes it.
//
// Built once per extraction, over every file a pack's own gate already
// applies to, so a project with no mountable pack pays nothing extra.

import { Node } from "ts-morph";

import { type MountEdge, mountedPathsOf } from "@suss/resolution";

import { recordMountPrefix } from "../depTracking.js";
import { nodeId } from "../facts/extract.js";
import { compareText } from "../shapes/typeText.js";
import { inTestFile } from "../testCode.js";
import {
  agreedGlobalPrefix,
  describeGlobalPrefix,
  type GlobalPrefix,
  globalPrefixesIn,
  globalPrefixKey,
  isGlobalPrefixKey,
} from "./globalPrefix.js";
import { mayChange, placeFrom } from "./listChanges.js";
import { wrapperReadingFor } from "./listedWrappers.js";
import { besideFromPlugin, underItsRouter } from "./mountBeside.js";
import { packageValuesIn } from "./packageValues.js";
import {
  describePluginApps,
  isPluginAppsKey,
  type PluginApps,
  type PluginMount,
} from "./pluginApps.js";
import {
  describeRegistrationsFor,
  isWrapperRegistrationsKey,
  type WrapperRegistrations,
  wrapperRegistrationsIn,
  wrapperRegistrationsKey,
} from "./registeredWrappers.js";
import {
  besideOn,
  discoverMountCalls,
  type MountCall,
  type MountCallPattern,
  type MountNotRead,
  type MountPrefixIndex,
  methodsRegisteredOn,
  noteMountNotRead,
  type RouterMounts,
  registrationSubjectIdsOf,
} from "./registrationCall.js";
import {
  callsBehind,
  mayBeOneRouter,
  type RouterCalls,
  readRouterKey,
  routerKey,
} from "./routerCalls.js";
import {
  type AppVersioning,
  agreedVersioning,
  describeVersioning,
  isRouteVersioningKey,
  routeVersioningKey,
  type VersioningInFile,
  versioningIn,
} from "./routeVersioning.js";

import type {
  DiscoveryPattern,
  GlobalPrefixCall,
  PatternPack,
  RouteVersioning,
} from "@suss/extractor";
import type { CallExpression, SourceFile } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";
import type { WrapperReading } from "./listedWrappers.js";
import type {
  BesideMounts,
  KnownPackages,
  MiddlewareMounted,
  MountBeside,
} from "./mountBeside.js";
import type { PackageOf } from "./packageValues.js";

export type { MountBeside } from "./mountBeside.js";
export type { MountPrefixIndex } from "./registrationCall.js";

const UNMOUNTED: RouterMounts = { paths: [""], unread: false };

/** The parent of a router whose place suss couldn't work out. Nothing mounts it, so it adds no prefix. */
const UNREAD_PARENT = "(a mount that wasn't followed)";

const NO_MOUNTS: MountPrefixIndex = {
  // Recorded even with no mounts anywhere: a mount added later in some
  // other file changes this router's prefix without touching its file.
  mountsOf: (routerNode) => {
    recordMountPrefix(nodeId(routerNode), describeMounts(UNMOUNTED));
    return UNMOUNTED;
  },
  prefixForId: () => describeMounts(UNMOUNTED),
  mountsForId: () => UNMOUNTED,
};

/** One string per set of mounts. A router with one mount is described by its prefix. */
function describeMounts({ paths, unread, doubts }: RouterMounts): string {
  return [
    ...paths,
    ...(unread ? ["(unread)"] : []),
    ...[...(doubts ?? [])].map(([path, { why }]) => `(${path}: ${why})`),
  ].join("\n");
}

type RegistrationMatch = Extract<
  DiscoveryPattern["match"],
  { type: "registrationCall" }
>;

interface GlobalPrefixWork {
  sourceFile: SourceFile;
  call: GlobalPrefixCall;
}

interface VersioningWork {
  sourceFile: SourceFile;
  versioning: RouteVersioning;
  modules: string[];
}

interface WrapperWork {
  reading: WrapperReading;
  files: Set<SourceFile>;
}

interface MountPattern {
  match: RegistrationMatch;
  mount: NonNullable<DiscoveryPattern["mount"]>;
}

interface PackMountWork extends MountCallPattern {
  sourceFile: SourceFile;
}

function middlewareGoesInPlace(
  patterns: readonly DiscoveryPattern[],
  mount: NonNullable<DiscoveryPattern["mount"]>,
): boolean {
  return patterns.some(
    ({ wraps }) =>
      wraps !== undefined &&
      "method" in wraps &&
      wraps.method === mount.method &&
      wraps.targetPosition <= mount.prefixPosition,
  );
}

/**
 * Scan every file a pack's discovery gate already applies to for mount
 * calls the pack declares through `DiscoveryPattern.mount`, and build
 * the index route discovery composes paths through. `root` is the
 * directory a reason writes its file paths from.
 */
export function buildMountPrefixIndex(
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
  resolution: ResolutionStore,
  root?: string,
  plugins?: PluginApps,
): MountPrefixIndex {
  // First pass: for each pack (keyed by name, the identity the rest of
  // the adapter already uses for a pack), the project-wide set of
  // every registration subject's creation site that pack's own
  // patterns track, and every mount call site that pack declares.
  // Scoped per pack rather than pooled across every active pack,
  // because a mount only ever mounts a value the same pack builds: an
  // Express `.use` can't run a Hono app as a sub-router, so a target
  // resolving into another pack's subjects is not a mount at all, and
  // checking against a pooled registry would accept it as one.
  const subjectIdsByPack = new Map<string, Set<string>>();
  const mountWorkByPack = new Map<string, PackMountWork[]>();
  const ownMethodsByPack = new Map<string, Set<string>>();
  const packagesKnownTo = new Map<string, KnownPackages>();
  const globalPrefixWork: GlobalPrefixWork[] = [];
  const versioningWork: VersioningWork[] = [];
  const wrapperWork = new Map<string, WrapperWork>();
  const onlyMountedByPack = new Map<string, Set<string>>();

  for (const [sourceFile, packs] of packsByFile) {
    for (const pack of packs) {
      const registrationMatches: RegistrationMatch[] = [];
      const mountPatterns: MountPattern[] = [];
      if (!ownMethodsByPack.has(pack.name)) {
        ownMethodsByPack.set(pack.name, methodsRegisteredOn(pack.discovery));
      }
      if (pack.servedBeside !== undefined) {
        packagesKnownTo.set(pack.name, pack.servedBeside);
      }
      for (const pattern of pack.discovery) {
        if (
          pattern.match.type === "decoratedRoute" &&
          pattern.match.globalPrefix !== undefined
        ) {
          globalPrefixWork.push({
            sourceFile,
            call: pattern.match.globalPrefix,
          });
        }
        if (
          pattern.match.type === "decoratedRoute" &&
          pattern.match.versioning !== undefined
        ) {
          versioningWork.push({
            sourceFile,
            versioning: pattern.match.versioning,
            modules: [pattern.match.importModule].flat(),
          });
        }
        const reading =
          pattern.match.type === "decoratedRoute"
            ? wrapperReadingFor(
                pattern.match,
                pack.libraryWrappers ?? [],
                resolution,
              )
            : null;
        if (reading !== null) {
          const key = wrapperRegistrationsKey(reading.forms);
          const work = wrapperWork.get(key) ?? {
            reading,
            files: new Set<SourceFile>(),
          };
          work.files.add(sourceFile);
          wrapperWork.set(key, work);
        }
        if (pattern.match.type !== "registrationCall") {
          continue;
        }
        registrationMatches.push(pattern.match);
        if (pattern.mount !== undefined) {
          mountPatterns.push({ match: pattern.match, mount: pattern.mount });
        }
      }
      if (registrationMatches.length === 0) {
        continue;
      }

      const subjectIds = subjectIdsByPack.get(pack.name) ?? new Set<string>();
      for (const id of registrationSubjectIdsOf(
        sourceFile,
        registrationMatches,
        resolution,
      )) {
        subjectIds.add(id);
      }
      subjectIdsByPack.set(pack.name, subjectIds);

      if (mountPatterns.length === 0) {
        continue;
      }
      const work = mountWorkByPack.get(pack.name) ?? [];
      for (const { match, mount } of mountPatterns) {
        const takesMiddleware = middlewareGoesInPlace(pack.discovery, mount);
        work.push({ sourceFile, match, mount, takesMiddleware });
      }
      mountWorkByPack.set(pack.name, work);

      const onlyMounted = onlyMountedByPack.get(pack.name) ?? new Set<string>();
      for (const id of registrationSubjectIdsOf(
        sourceFile,
        mountPatterns.flatMap(({ match, mount }) =>
          mount.servesOnlyMounted?.includes(match.importName) === true
            ? [match]
            : [],
        ),
        resolution,
      )) {
        onlyMounted.add(id);
      }
      onlyMountedByPack.set(pack.name, onlyMounted);
    }
  }

  // Second pass: scan for mount calls, one pack's own registry at a
  // time, now that subjectIdsByPack has every file's subjects for each
  // pack.
  const callsByChild = new Map<string, MountCall[]>();
  const servedBeside = new Map<string, MountBeside[]>();
  const middleware = new Map<string, MiddlewareMounted[]>();
  const callsRead = new Set<string>();
  const listedMounts = new Set<string>();
  /** By router that serves only once mounted, why a mount that wasn't followed may add a prefix to it. */
  const mayBeMounted = new Map<string, string>();
  const libraries = new Set(
    [...mountWorkByPack.values()].flat().map(({ match }) => match.importModule),
  );
  const packageOf = packageValuesIn(resolution, libraries);
  const manifestsByFile = new Map<string, Set<string>>();
  const packageIn = (sourceFile: SourceFile): PackageOf => {
    const file = sourceFile.getFilePath();
    const manifests = manifestsByFile.get(file) ?? new Set<string>();
    manifestsByFile.set(file, manifests);
    return packageOf(manifests);
  };
  const inProduction = productionFilesOf(packsByFile, resolution);
  for (const [packName, work] of mountWorkByPack) {
    const knownSubjectIds = subjectIdsByPack.get(packName) ?? new Set<string>();
    const packagesKnown = packagesKnownTo.get(packName);
    const onlyMounted = onlyMountedByPack.get(packName) ?? new Set<string>();
    const found: MountBeside[] = [];
    const functions: MiddlewareMounted[] = [];
    const routersUnread: MountBeside[] = [];
    for (const { sourceFile, match, mount, takesMiddleware } of work) {
      const beside: BesideMounts | undefined =
        packagesKnown === undefined
          ? undefined
          : {
              known: packagesKnown,
              read: (call) => callsRead.add(call),
              middleware: (one) => functions.push(one),
              found: (one) => {
                found.push(one);
                if (one.routerUnread === true && inProduction(sourceFile)) {
                  routersUnread.push(one);
                }
              },
              listed: (literals) => {
                for (const id of literals) {
                  listedMounts.add(id);
                }
              },
            };
      const calls = discoverMountCalls(
        sourceFile,
        match,
        mount,
        knownSubjectIds,
        resolution,
        ownMethodsByPack.get(packName),
        beside,
        takesMiddleware,
        packageIn(sourceFile),
      );
      for (const call of calls) {
        const known = callsByChild.get(call.childRouterId) ?? [];
        known.push(call);
        callsByChild.set(call.childRouterId, known);
      }
    }
    if (found.length > 0) {
      servedBeside.set(packName, found);
    }
    if (functions.length > 0) {
      middleware.set(packName, functions);
    }
    if (routersUnread.length > 0) {
      const why = mayAddPrefix(routersUnread, root);
      for (const id of onlyMounted) {
        mayBeMounted.set(id, why);
      }
    }
  }

  for (const [packName, parameters] of plugins?.parameters ?? []) {
    const known = subjectIdsByPack.get(packName) ?? [];
    subjectIdsByPack.set(packName, new Set([...known, ...parameters]));
  }
  for (const mounted of [...(plugins?.mounts.values() ?? [])].flat()) {
    const childId = nodeId(mounted.parameter);
    const known = callsByChild.get(childId) ?? [];
    known.push(pluginMountCall(mounted, resolution));
    callsByChild.set(childId, known);
  }
  const pluginsFollowed = new Set(plugins?.followed);
  for (const [packName, unread] of plugins?.unread ?? []) {
    const packagesKnown = packagesKnownTo.get(packName);
    if (packagesKnown === undefined) {
      continue;
    }

    const mayServe = new Set<string>();
    const found = unread.flatMap((plugin) => {
      const { call, parent, changedAt } = plugin;
      const packageOfPlugin = packageIn(call.getSourceFile());
      const one = besideFromPlugin(plugin, packagesKnown, packageOfPlugin);
      if (one === null) {
        return [];
      }

      mayServe.add(nodeId(call));
      const on = nodeId(parent);
      return [
        { ...one, on, ...(changedAt === undefined ? {} : { changedAt }) },
      ];
    });
    for (const call of unread.map((plugin) => nodeId(plugin.call))) {
      if (!mayServe.has(call)) {
        pluginsFollowed.add(call);
      }
    }

    servedBeside.set(packName, [
      ...(servedBeside.get(packName) ?? []),
      ...found,
    ]);
  }

  const servers = subjectIdsByPack;
  const globalPrefixes = agreedGlobalPrefixes(globalPrefixWork, resolution);
  const versionings = agreedVersionings(versioningWork, resolution);
  const wrapperRegistrations = new Map<string, WrapperRegistrations>();
  for (const [key, { files, reading }] of wrapperWork) {
    const found = wrapperRegistrationsIn([...files], reading);
    if (found !== null) {
      wrapperRegistrations.set(key, found);
    }
  }
  const mountedRouters = new Map<Node, Set<number>>();
  for (const calls of callsByChild.values()) {
    for (const { call, position } of calls) {
      const positions = mountedRouters.get(call) ?? new Set<number>();
      positions.add(position);
      mountedRouters.set(call, positions);
    }
  }
  const mountCalls = new Map<string, readonly MountCall[]>();
  for (const [id, calls] of callsByChild) {
    const counted = countedMounts(calls, inProduction);
    if (counted.length > 0) {
      mountCalls.set(id, counted);
    }
  }

  // Why the path as written may be wrong, for each router nothing suss read mounts in production.
  const doubted = new Map(mayBeMounted);
  for (const id of [...onlyMountedByPack.values()].flatMap((ids) => [...ids])) {
    const inTests = callsByChild.get(id);
    if (inTests !== undefined && !mountCalls.has(id) && !doubted.has(id)) {
      doubted.set(id, onlyTestsMount(inTests, root));
    }
  }

  const manifestsReadFor = (file: string): ReadonlySet<string> =>
    manifestsByFile.get(file) ?? new Set();

  /** What a call the scan above passed over serves, since it asks about a receiver and this about each place an app goes. */
  const mountNotRead = (
    packName: string,
    call: CallExpression,
    method: string,
    on: string,
  ): MountNotRead | null => {
    const known = packagesKnownTo.get(packName);
    const pattern = mountWorkByPack
      .get(packName)
      ?.find(({ mount }) => mount.method === method);
    if (
      known === undefined ||
      pattern === undefined ||
      callsRead.has(nodeId(call))
    ) {
      return null;
    }

    const found: MountBeside[] = [];
    const functions: MiddlewareMounted[] = [];
    const beside: BesideMounts = {
      known,
      found: (one) => found.push(one),
      middleware: (one) => functions.push(one),
      read: () => undefined,
      listed: () => undefined,
    };
    noteMountNotRead(
      call,
      pattern,
      subjectIdsByPack.get(packName) ?? new Set(),
      besideOn(on, beside),
      { resolution, packageOf: packageIn(call.getSourceFile()) },
    );
    return { beside: found, middleware: functions };
  };
  if (
    callsByChild.size === 0 &&
    mayBeMounted.size === 0 &&
    globalPrefixes.size === 0 &&
    versionings.size === 0 &&
    wrapperRegistrations.size === 0
  ) {
    const none: MountPrefixIndex = {
      ...NO_MOUNTS,
      manifestsReadFor,
      prefixForId: (id) =>
        isPluginAppsKey(id)
          ? describePluginApps(id, resolution)
          : describeMounts(UNMOUNTED),
    };
    return servedBeside.size === 0 && servers.size === 0
      ? none
      : {
          ...none,
          servedBeside,
          middleware,
          mountNotRead,
          servers,
          pluginsFollowed,
        };
  }

  const onlyMountedIds = new Set(
    [...onlyMountedByPack.values()].flatMap((ids) => [...ids]),
  );
  const mountOthers = new Set([...mountCalls.values()].flat().map(parentKeyOf));
  const edges = new Map<string, readonly MountEdge[]>();
  const mountsById = new Map<string, RouterMounts>();
  const byId = (childId: string): RouterMounts => {
    const known = mountsById.get(childId);
    if (known !== undefined) {
      return known;
    }
    stateEdges(childId);
    const found = mountedPathsOf(edges, childId);
    mountsById.set(childId, found);
    return found;
  };
  const atItsMounts = (one: MountBeside): MountBeside[] =>
    one.on === undefined || !mountCalls.has(one.on)
      ? [one]
      : underItsRouter(one, byId(routerKey(one.on, null)));
  const runAtItsMounts = ({
    func,
    at,
  }: MiddlewareMounted): MiddlewareMounted[] =>
    atItsMounts(at).map((one) => ({ func, at: one }));
  return {
    mountsOf(routerNode: Node, calls: RouterCalls | null = []): RouterMounts {
      const childId = routerKey(nodeId(routerNode), calls);
      const mounts = byId(childId);
      recordMountPrefix(childId, describeMounts(mounts));
      return mounts;
    },
    manifestsReadFor,
    prefixForId: (id) => recordedPrefixFor(id),
    mountsForId: byId,
    globalPrefixes,
    versionings,
    wrapperRegistrations,
    servedBeside: new Map(
      [...servedBeside].map(([packName, found]) => [
        packName,
        found.flatMap(atItsMounts),
      ]),
    ),
    middleware: new Map(
      [...middleware].map(([packName, functions]) => [
        packName,
        functions.flatMap(runAtItsMounts),
      ]),
    ),
    mountNotRead: (packName, call, method, on) => {
      const notRead = mountNotRead(packName, call, method, on);
      return notRead === null
        ? null
        : {
            beside: notRead.beside.flatMap(atItsMounts),
            middleware: notRead.middleware.flatMap(runAtItsMounts),
          };
    },
    servers,
    pluginsFollowed,
    mountCalls,
    mountedRouters,
    listedMounts,
  };

  /** States the mounts of one router, and of every router above it. */
  function stateEdges(key: string): void {
    if (edges.has(key)) {
      return;
    }

    const own = edgesOf(key);
    edges.set(key, own);
    for (const { parentId } of own) {
      stateEdges(parentId);
    }
  }

  function edgesOf(key: string): readonly MountEdge[] {
    const { id, calls } = readRouterKey(key);
    const every = mountCalls.get(id);
    if (every === undefined) {
      const doubt = doubted.get(id);
      return doubt === undefined ? [] : [unreadMount(doubt)];
    }

    const own = every.filter(({ childCalls }) =>
      mayBeOneRouter(childCalls, calls),
    );
    // An app that others are mounted on is served as it is.
    const served = !onlyMountedIds.has(id) && mountOthers.has(key);
    if (own.length === 0 && !served) {
      return [unreadMount(anotherIsMounted(every, root))];
    }

    const several = mountsSeveral(every);
    return own.map((mounted) => {
      const unsure =
        calls === null || (calls.length > 0 && mounted.childCalls === null);
      return edgeFrom(mounted, unsure && several, root);
    });
  }

  function recordedPrefixFor(id: string): string {
    if (isGlobalPrefixKey(id)) {
      return describeGlobalPrefix(globalPrefixes.get(id) ?? null);
    }
    if (isRouteVersioningKey(id)) {
      return describeVersioning(versionings.get(id) ?? null);
    }
    if (isPluginAppsKey(id)) {
      return describePluginApps(id, resolution);
    }
    if (isWrapperRegistrationsKey(id)) {
      return describeRegistrationsFor(id, wrapperRegistrations);
    }
    return describeMounts(byId(id));
  }
}

function pluginMountCall(
  { call, parent, parameter, prefix, changedAt }: PluginMount,
  resolution: ResolutionStore,
): MountCall {
  const callee = call.getExpression();
  const receiver = Node.isPropertyAccessExpression(callee)
    ? callee.getExpression()
    : callee;
  return {
    parentRouterId: nodeId(parent),
    childRouterId: nodeId(parameter),
    // A plugin's parameter is one app wherever it's used, so no calls lead to it.
    parentCalls: Node.isParameterDeclaration(parent)
      ? []
      : callsBehind(receiver, parent, resolution),
    childCalls: [],
    childFile: parameter.getSourceFile(),
    prefix,
    ...(changedAt === undefined ? {} : { changedAt }),
    call,
    position: 0,
  };
}

/** Whether the mounts may be of more than one router. */
function mountsSeveral(mounts: readonly MountCall[]): boolean {
  const [first] = mounts;
  return mounts.some(
    (mount) =>
      mount !== first &&
      (mount.childCalls === null || childKeyOf(mount) !== childKeyOf(first)),
  );
}

const childKeyOf = (mount: MountCall | undefined): string =>
  routerKey("", mount?.childCalls ?? null);

interface SourcePlace {
  file: string;
  line: number;
}

function placeOf(node: Node): SourcePlace {
  return {
    file: node.getSourceFile().getFilePath(),
    line: node.getStartLineNumber(),
  };
}

/**
 * Why the path of a route on an unmounted router may be wrong. It gives
 * the first mount by file and line, so the same code always gives the
 * same reason, whatever order the files are read in.
 */
function mayAddPrefix(
  mounts: readonly MountBeside[],
  root: string | undefined,
): string {
  const places = [
    ...new Set(
      [...mounts]
        .sort((a, b) => compareText(a.file, b.file) || a.line - b.line)
        .map((mount) => placeFrom(root, mount)),
    ),
  ];
  const [only] = mounts;
  if (places.length === 1 && only?.changedAt !== undefined) {
    return `the mount at ${places[0]} takes its routers from ${mayChange(only.changedAt, root)}, which may add a mount that puts a prefix in front of this route's path`;
  }
  const unread =
    places.length === 1
      ? `a mount suss couldn't follow, at ${places[0]},`
      : `one of ${places.length} mounts suss couldn't follow, the first at ${places[0]},`;
  return `${unread} may put a prefix in front of this route's path`;
}

/** Why the path of a route may be wrong when only tests mount its router. */
function onlyTestsMount(
  calls: readonly MountCall[],
  root: string | undefined,
): string {
  return `suss found only a test mounting this route's router, at ${firstPlace(calls, root)}, so a prefix may be missing from its path`;
}

/** Why it may be wrong when suss found mounts only for other routers the same function makes. */
function anotherIsMounted(
  calls: readonly MountCall[],
  root: string | undefined,
): string {
  return `suss didn't find where this route's router is mounted, only another router the same function makes, at ${firstPlace(calls, root)}, so a prefix may be missing from its path`;
}

function firstPlace(
  calls: readonly MountCall[],
  root: string | undefined,
): string | undefined {
  const [first] = calls
    .map(({ call }) => placeOf(call))
    .sort((a, b) => compareText(a.file, b.file) || a.line - b.line)
    .map((mount) => placeFrom(root, mount));
  return first;
}

/** A mount that keeps the path a route is written with. The doubt also reaches every router mounted on that one. */
function unreadMount(why: string): MountEdge {
  return {
    parentId: UNREAD_PARENT,
    prefix: "",
    doubt: { why, missingPrefix: true },
  };
}

function parentKeyOf({ parentRouterId, parentCalls }: MountCall): string {
  return routerKey(parentRouterId, parentCalls);
}

/**
 * The mounts that say where one router is served. A test that mounts a
 * production router on an app of its own says nothing about where
 * production serves it, so a test's mounts count only for a router test
 * code makes.
 */
function countedMounts(
  calls: readonly MountCall[],
  inProduction: (file: SourceFile) => boolean,
): readonly MountCall[] {
  const production = calls.filter(({ call }) =>
    inProduction(call.getSourceFile()),
  );
  if (production.length > 0) {
    return production;
  }

  return calls.filter(({ childFile }) => !inProduction(childFile));
}

/**
 * Whether production runs a file. A helper in a test folder that
 * production code imports counts, however many files the import goes
 * through. Only a file named like a test asks the module graph, since
 * the first question resolves every import in the run.
 */
function productionFilesOf(
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
  resolution: ResolutionStore,
): (file: SourceFile) => boolean {
  const files = new Set(packsByFile.keys());
  const known = new Map<SourceFile, boolean>();
  return (file) => {
    if (!inTestFile(file)) {
      return true;
    }

    const answer =
      known.get(file) ??
      resolution.filesReaching(files, file).some((one) => !inTestFile(one));
    known.set(file, answer);
    return answer;
  };
}

/**
 * One mount as an edge. A mount whose prefix didn't read gives
 * the empty one with a doubt, and leaves out what its parent is mounted
 * under, so the route keeps the path it is written with.
 */
function edgeFrom(
  mounted: MountCall,
  guessed: boolean,
  root: string | undefined,
): MountEdge {
  const { prefix, call } = mounted;
  const place = placeFrom(root, placeOf(call));
  if (prefix === null) {
    return unreadMount(
      `the mount at ${place} has a prefix suss couldn't read, so that prefix is missing from this route's path`,
    );
  }

  const why =
    mounted.doubt ??
    mayHaveChanged(mounted, root) ??
    (guessed ? mayBeAnothers(place) : undefined);
  return {
    parentId: parentKeyOf(mounted),
    prefix,
    ...(mounted.slashBefore !== undefined
      ? { slashBefore: mounted.slashBefore }
      : {}),
    ...(why !== undefined ? { doubt: { why, missingPrefix: false } } : {}),
  };
}

function mayBeAnothers(place: string): string {
  return `the mount at ${place} may be of another router, since one function makes several and suss couldn't tell which one this route is on`;
}

/** Why a mount read from a list may not be made, or undefined when nothing changes the list. */
function mayHaveChanged(
  { changedAt }: MountCall,
  root: string | undefined,
): string | undefined {
  return changedAt === undefined
    ? undefined
    : `the mount of this route's router is read from ${mayChange(changedAt, root)} before the mount runs`;
}

/**
 * How each pattern's applications serve versions, across every file the
 * pack applies to. Every pattern that declares versioning gets an entry,
 * since finding no call at all is an answer too.
 */
function agreedVersionings(
  work: readonly VersioningWork[],
  resolution: ResolutionStore,
): Map<string, AppVersioning> {
  const foundByKey = new Map<string, VersioningInFile[]>();
  const scanned = new Set<string>();
  for (const { sourceFile, versioning, modules } of work) {
    const key = routeVersioningKey(versioning);
    const scanKey = `${key}|${sourceFile.getFilePath()}`;
    if (scanned.has(scanKey)) {
      continue;
    }
    scanned.add(scanKey);
    const found = foundByKey.get(key) ?? [];
    found.push(versioningIn(sourceFile, versioning, modules, resolution));
    foundByKey.set(key, found);
  }
  const agreed = new Map<string, AppVersioning>();
  for (const [key, found] of foundByKey) {
    agreed.set(key, agreedVersioning(found));
  }
  return agreed;
}

/**
 * The prefix each pattern's calls agree on, across every file the pack
 * applies to. A pattern whose calls disagree, or which no call sets,
 * has no entry.
 */
function agreedGlobalPrefixes(
  work: readonly GlobalPrefixWork[],
  resolution: ResolutionStore,
): Map<string, GlobalPrefix> {
  const foundByKey = new Map<string, Array<GlobalPrefix | null>>();
  const scanned = new Set<string>();
  for (const { sourceFile, call } of work) {
    const key = globalPrefixKey(call);
    const scanKey = `${key}|${sourceFile.getFilePath()}`;
    if (scanned.has(scanKey)) {
      continue;
    }
    scanned.add(scanKey);
    const found = foundByKey.get(key) ?? [];
    found.push(...globalPrefixesIn(sourceFile, call, resolution));
    foundByKey.set(key, found);
  }
  const agreed = new Map<string, GlobalPrefix>();
  for (const [key, found] of foundByKey) {
    const prefix = agreedGlobalPrefix(found);
    if (prefix !== null) {
      agreed.set(key, prefix);
    }
  }
  return agreed;
}
