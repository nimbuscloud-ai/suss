// discovery/index.ts: orchestrator + public surface for the discovery
// layer. Each match-type handler lives in its own sibling file; this
// file is the dispatch table and dedup pass that callers see.

import { declaredMatchOf } from "@suss/extractor";

import { ResolutionStore } from "../facts/store.js";
import { discoverCallbackArguments } from "./callbackArgument.js";
import { discoverClientCalls } from "./clientCall.js";
import { discoverDeclaredIn } from "./declared.js";
import { discoverDecoratedMethods } from "./decoratedMethod.js";
import { discoverDecoratedRoutes } from "./decoratedRoute.js";
import { discoverFileConventions } from "./fileConvention.js";
import { discoverGraphqlHookCalls } from "./graphqlHookCall.js";
import { discoverGraphqlImperativeCalls } from "./graphqlImperativeCall.js";
import { listingOf } from "./libraryWrapperReading.js";
import { discoverNamedExports } from "./namedExport.js";
import {
  discoverModuleSurface,
  discoverPackageExports,
} from "./packageExports.js";
import { discoverPackageImports } from "./packageImport.js";
import {
  discoverRegistrationCalls,
  methodsRegisteredOn,
} from "./registrationCall.js";
import { discoverRegistrationLoops } from "./registrationLoop.js";
import { discoverRegistrationTemplates } from "./registrationTemplate.js";
import { requestUnitsIn } from "./requestCalls.js";
import { discoverResolverMaps } from "./resolverMap.js";
import { noteCallsBehind } from "./routeCalls.js";
import { discoverTestCasesIn } from "./testCases.js";

import type { DiscoveryPattern, PatternPack } from "@suss/extractor";
import type { SourceFile } from "ts-morph";
import type {
  ExpandedRegistrations,
  MountPrefixIndex,
} from "./registrationCall.js";

export { moduleOpsFor } from "./declared.js";
export { clearPackageExportsCache } from "./packageExports.js";
export { discoveredUnitOf, toFunctionRoot, unitDedupKey } from "./shared.js";

export type { MountPrefixIndex } from "./registrationCall.js";
export type { ClientCallSite, DiscoveredUnit } from "./shared.js";

import { unitDedupKey } from "./shared.js";

import type { ClientCallSite, DiscoveredUnit } from "./shared.js";

function runPattern(
  sourceFile: SourceFile,
  pattern: DiscoveryPattern,
  resolution?: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
  expandedElsewhere?: ExpandedRegistrations,
  routeWrapperPattern?: DiscoveryPattern,
  packMethods?: ReadonlySet<string>,
  libraryWrappers?: PatternPack["libraryWrappers"],
): DiscoveredUnit[] {
  const declared = declaredMatchOf(pattern.match);
  if (declared !== null) {
    return resolution === undefined
      ? []
      : discoverDeclaredIn(sourceFile, declared, pattern.kind, resolution);
  }
  if (pattern.match.type === "namedExport") {
    return discoverNamedExports(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "registrationCall") {
    return discoverRegistrationCalls(
      sourceFile,
      pattern.match,
      pattern.kind,
      pattern.bindingExtraction,
      resolution,
      mountPrefixes,
      expandedElsewhere,
      routeWrapperPattern,
      packMethods,
      pattern.routeOptions,
      listingOf(libraryWrappers),
    );
  }
  if (pattern.match.type === "registrationTemplate") {
    return discoverRegistrationTemplates(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
      mountPrefixes,
    );
  }
  if (pattern.match.type === "registrationLoop") {
    return discoverRegistrationLoops(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "clientCall" && resolution !== undefined) {
    return discoverClientCalls(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "graphqlHookCall") {
    return discoverGraphqlHookCalls(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "graphqlImperativeCall") {
    return discoverGraphqlImperativeCalls(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "resolverMap") {
    return discoverResolverMaps(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "packageExports") {
    return discoverPackageExports(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "moduleSurface") {
    return discoverModuleSurface(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "packageImport") {
    if (resolution === undefined) {
      return [];
    }
    return discoverPackageImports(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "decoratedMethod") {
    return discoverDecoratedMethods(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "decoratedRoute") {
    return discoverDecoratedRoutes(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
      pattern.binding,
      mountPrefixes,
      libraryWrappers,
    );
  }
  if (pattern.match.type === "fileConvention") {
    return discoverFileConventions(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
    );
  }
  if (pattern.match.type === "testCases") {
    return resolution === undefined
      ? []
      : discoverTestCasesIn(
          sourceFile,
          pattern.match,
          pattern.kind,
          resolution,
        );
  }
  if (pattern.match.type === "callbackArgument") {
    return discoverCallbackArguments(
      sourceFile,
      pattern.match,
      pattern.kind,
      resolution,
      pattern.binding,
    );
  }
  return [];
}

/**
 * The pack's declaration for a middleware that runs for every route,
 * `app.use(fn)` with the continuation it calls, which is also how a
 * middleware listed on one route is read. A pack with no such
 * declaration has its route chains read as before: last function only.
 */
function routeWrapperPatternOf(
  patterns: readonly DiscoveryPattern[],
): DiscoveryPattern | undefined {
  return patterns.find(
    (pattern) =>
      pattern.wraps !== undefined &&
      "method" in pattern.wraps &&
      pattern.wraps.continuationParam !== undefined &&
      pattern.wraps.throwParam === undefined &&
      pattern.wraps.arity === undefined &&
      pattern.wraps.scopePosition === undefined,
  );
}

/**
 * Discover code units in `sourceFile` by running all patterns, then the
 * request hooks the pack declared. `pack` is the pack the patterns come
 * from. Deduplicates entries with the same function node and kind.
 */
export function discoverUnits(
  sourceFile: SourceFile,
  patterns: DiscoveryPattern[],
  resolution?: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
  expandedElsewhere?: ExpandedRegistrations,
  pack?: Pick<PatternPack, "requestRecognizers" | "libraryWrappers">,
): DiscoveredUnit[] {
  // The adapter passes its run's store; a bare call gets its own,
  // since reading an export table needs one.
  const store = resolution ?? new ResolutionStore();
  const allResults: DiscoveredUnit[] = [];
  const routeWrapperPattern = routeWrapperPatternOf(patterns);
  const packMethods = methodsRegisteredOn(patterns);

  for (const pattern of patterns) {
    const found = runPattern(
      sourceFile,
      pattern,
      store,
      mountPrefixes,
      expandedElsewhere,
      routeWrapperPattern,
      packMethods,
      pack?.libraryWrappers,
    );
    for (const unit of found) {
      // A handler that already says which pattern to read it with is a
      // middleware listed on a route, read with the pack's middleware
      // declaration rather than the route pattern that found it.
      unit.pattern ??= pattern;
    }
    noteCallsBehind(found);
    allResults.push(...found);
  }
  allResults.push(
    ...requestUnitsIn(
      sourceFile,
      pack?.requestRecognizers ?? [],
      "client",
      store,
    ),
  );

  // Keep the first unit under each identity; a pattern that matches the
  // same boundary twice should not produce it twice.
  const kept = new Map<string, DiscoveredUnit>();
  for (const unit of allResults) {
    const key = unitDedupKey(unit);
    const first = kept.get(key);
    if (first === undefined) {
      kept.set(key, unit);
    } else {
      noteSentAgain(first.callSite, unit.callSite);
    }
  }

  return [...kept.values()];
}

/** A second call that sends the same request makes no unit of its own, and its response is still the request's. */
function noteSentAgain(
  first: ClientCallSite | undefined,
  again: ClientCallSite | undefined,
): void {
  if (first !== undefined && again !== undefined) {
    first.sentAgain = [...(first.sentAgain ?? []), again.callExpression];
  }
}
