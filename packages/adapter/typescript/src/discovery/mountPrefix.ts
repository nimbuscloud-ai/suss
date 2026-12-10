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

import {
  agreedMountPrefix,
  type MountEdge,
  type MountEdges,
} from "@suss/resolution";

import { recordMountPrefix } from "../depTracking.js";
import { nodeId } from "../facts/extract.js";
import {
  agreedGlobalPrefix,
  describeGlobalPrefix,
  type GlobalPrefix,
  globalPrefixesIn,
  globalPrefixKey,
  isGlobalPrefixKey,
} from "./globalPrefix.js";
import {
  discoverMountCalls,
  type MountCall,
  type MountEdgeCandidate,
  type MountPrefixIndex,
  methodsRegisteredOn,
  prefixedEdgesOf,
  registrationSubjectIdsOf,
} from "./registrationCall.js";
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
  ServingCall,
} from "@suss/extractor";
import type { Node, SourceFile } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";
import type { MountBeside } from "./mountBeside.js";

export type { MountBeside } from "./mountBeside.js";
export type { MountPrefixIndex } from "./registrationCall.js";

const NO_MOUNTS: MountPrefixIndex = {
  // Recorded even with no mounts anywhere: a mount added later in some
  // other file changes this router's prefix without touching its file.
  effectivePrefixFor: (routerNode) => {
    recordMountPrefix(nodeId(routerNode), "");
    return "";
  },
  prefixForId: () => "",
};

const NO_POSITIONS: ReadonlySet<number> = new Set();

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

interface MountPattern {
  match: RegistrationMatch;
  mount: NonNullable<DiscoveryPattern["mount"]>;
}

interface PackMountWork {
  sourceFile: SourceFile;
  match: RegistrationMatch;
  mount: NonNullable<DiscoveryPattern["mount"]>;
}

/**
 * Scan every file a pack's discovery gate already applies to for mount
 * calls the pack declares through `DiscoveryPattern.mount`, and build
 * the index route discovery composes paths through.
 */
export function buildMountPrefixIndex(
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
  resolution: ResolutionStore,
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
  const servingCallsByPack = new Map<string, readonly ServingCall[]>();
  const globalPrefixWork: GlobalPrefixWork[] = [];
  const versioningWork: VersioningWork[] = [];

  for (const [sourceFile, packs] of packsByFile) {
    for (const pack of packs) {
      const registrationMatches: RegistrationMatch[] = [];
      const mountPatterns: MountPattern[] = [];
      if (!ownMethodsByPack.has(pack.name)) {
        ownMethodsByPack.set(pack.name, methodsRegisteredOn(pack.discovery));
      }
      if (pack.servedBeside !== undefined) {
        servingCallsByPack.set(pack.name, pack.servedBeside.servingCalls ?? []);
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
        work.push({ sourceFile, match, mount });
      }
      mountWorkByPack.set(pack.name, work);
    }
  }

  // Second pass: scan for mount calls, one pack's own registry at a
  // time, now that subjectIdsByPack has every file's subjects for each
  // pack.
  const edgesByChild = new Map<string, MountEdge[]>();
  const callsByChild = new Map<string, MountCall[]>();
  const servedBeside = new Map<string, MountBeside[]>();
  for (const [packName, work] of mountWorkByPack) {
    const knownSubjectIds = subjectIdsByPack.get(packName) ?? new Set<string>();
    const servingCalls = servingCallsByPack.get(packName);
    const found: MountBeside[] = [];
    const beside =
      servingCalls === undefined
        ? undefined
        : { servingCalls, found: (mount: MountBeside) => found.push(mount) };
    for (const { sourceFile, match, mount } of work) {
      const calls = discoverMountCalls(
        sourceFile,
        match,
        mount,
        knownSubjectIds,
        resolution,
        ownMethodsByPack.get(packName),
        beside,
      );
      for (const call of calls) {
        const known = callsByChild.get(call.childRouterId) ?? [];
        known.push(call);
        callsByChild.set(call.childRouterId, known);
      }
      for (const candidate of prefixedEdgesOf(calls)) {
        recordEdge(edgesByChild, candidate);
      }
    }
    if (found.length > 0) {
      servedBeside.set(packName, found);
    }
  }

  const servers = new Map(
    [...subjectIdsByPack].filter(([packName]) =>
      servingCallsByPack.has(packName),
    ),
  );
  const globalPrefixes = agreedGlobalPrefixes(globalPrefixWork, resolution);
  const versionings = agreedVersionings(versioningWork, resolution);
  const mountsOf = (childId: string): readonly MountCall[] =>
    callsByChild.get(childId) ?? [];
  const positionsByCall = new Map<Node, Set<number>>();
  for (const calls of callsByChild.values()) {
    for (const { call, position } of calls) {
      const positions = positionsByCall.get(call) ?? new Set<number>();
      positions.add(position);
      positionsByCall.set(call, positions);
    }
  }
  const routersMountedBy = (call: Node): ReadonlySet<number> =>
    positionsByCall.get(call) ?? NO_POSITIONS;
  if (
    edgesByChild.size === 0 &&
    globalPrefixes.size === 0 &&
    versionings.size === 0
  ) {
    return servedBeside.size === 0 &&
      servers.size === 0 &&
      callsByChild.size === 0
      ? NO_MOUNTS
      : { ...NO_MOUNTS, servedBeside, servers, mountsOf, routersMountedBy };
  }

  const edges: MountEdges = edgesByChild;
  const byId = (childId: string): string =>
    agreedMountPrefix(edges, childId) ?? "";
  return {
    effectivePrefixFor(routerNode: Node): string {
      const childId = nodeId(routerNode);
      const prefix = byId(childId);
      recordMountPrefix(childId, prefix);
      return prefix;
    },
    prefixForId: (id) => recordedPrefixFor(id),
    globalPrefixes,
    versionings,
    servedBeside,
    servers,
    mountsOf,
    routersMountedBy,
  };

  function recordedPrefixFor(id: string): string {
    if (isGlobalPrefixKey(id)) {
      return describeGlobalPrefix(globalPrefixes.get(id) ?? null);
    }
    if (isRouteVersioningKey(id)) {
      return describeVersioning(versionings.get(id) ?? null);
    }
    return byId(id);
  }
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

function recordEdge(
  edgesByChild: Map<string, MountEdge[]>,
  candidate: MountEdgeCandidate,
): void {
  const edges = edgesByChild.get(candidate.childRouterId) ?? [];
  edges.push({ parentId: candidate.parentRouterId, prefix: candidate.prefix });
  edgesByChild.set(candidate.childRouterId, edges);
}
