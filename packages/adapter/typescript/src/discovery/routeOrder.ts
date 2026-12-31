/**
 * routeOrder.ts: where each route sits in the router's registration order,
 * for frameworks such as Express and Hono that match routes in the order
 * they were registered rather than by path specificity.
 */

import { Node, type SourceFile } from "ts-morph";

import { recordFileDependency } from "../depTracking.js";
import { nodeId } from "../facts/extract.js";
import {
  type MountPrefixIndex,
  passesMoreThanAPath,
  registrationMethodsOf,
  registrationSubjectsOf,
  storeCanFindSubjects,
  subjectNodeFor,
} from "./registrationCall.js";
import { callsBehind, routerKey } from "./routerCalls.js";
import { type CallsLeadingTo, orderOf, type StackOrder } from "./stackOrder.js";
import {
  type MountCallsByRouter,
  mountChains,
  prefixOf,
  type RegisteredUnit,
  type StackStep,
} from "./wrapperIndex.js";

import type { DiscoveryPattern, PatternPack } from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";

export interface RouteOrder {
  readonly router: string;
  readonly at: number;
}

export type RouteOrderLookup = (unit: RegisteredUnit) => RouteOrder | undefined;

const NO_ROUTE_ORDERS: RouteOrderLookup = () => undefined;

const NO_MOUNTS: MountCallsByRouter = new Map();

type RegistrationMatch = Extract<
  DiscoveryPattern["match"],
  { type: "registrationCall" }
>;

interface RouteEntry {
  readonly key: string;
  readonly rootKey: string;
  readonly chain: readonly StackStep[];
  readonly files: readonly string[];
}

interface OrderedEntry {
  readonly order: RouteOrder;
  readonly files: readonly string[];
}

export function buildRouteOrderLookup(
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
  resolution: ResolutionStore,
  mountPrefixes?: MountPrefixIndex,
): RouteOrderLookup {
  const workByPack = new Map<
    string,
    Array<{
      sourceFile: SourceFile;
      pattern: DiscoveryPattern;
      match: RegistrationMatch;
    }>
  >();

  for (const [sourceFile, packs] of packsByFile) {
    for (const pack of packs) {
      if (pack.routesInOrder !== true) {
        continue;
      }
      const work = workByPack.get(pack.name) ?? [];
      for (const pattern of pack.discovery) {
        if (
          pattern.match.type === "registrationCall" &&
          pattern.bindingExtraction !== undefined &&
          pattern.wraps === undefined
        ) {
          work.push({ sourceFile, pattern, match: pattern.match });
        }
      }
      if (work.length > 0) {
        workByPack.set(pack.name, work);
      }
    }
  }

  if (workByPack.size === 0) {
    return NO_ROUTE_ORDERS;
  }

  const mountCalls = mountPrefixes?.mountCalls ?? NO_MOUNTS;
  const leadingTo: CallsLeadingTo = (call) => resolution.callsLeadingTo(call);
  const byKey = new Map<string, OrderedEntry>();

  for (const [packName, work] of workByPack) {
    const entriesByKey = new Map<string, RouteEntry>();
    for (const { sourceFile, pattern, match } of work) {
      for (const entry of scanFileRoutes(
        sourceFile,
        pattern,
        match,
        resolution,
        mountCalls,
      )) {
        if (!entriesByKey.has(entry.key)) {
          entriesByKey.set(entry.key, entry);
        }
      }
    }

    const byRoot = new Map<string, RouteEntry[]>();
    for (const entry of entriesByKey.values()) {
      const list = byRoot.get(entry.rootKey) ?? [];
      list.push(entry);
      byRoot.set(entry.rootKey, list);
    }

    for (const [rootKey, entries] of byRoot) {
      const groups = orderedGroups(entries, leadingTo);
      for (const [groupIndex, group] of groups.entries()) {
        if (group.length < 2) {
          continue;
        }
        const files = [...new Set(group.flatMap((entry) => entry.files))];
        const router = `${packName}:${rootKey}:${groupIndex}`;
        for (const [at, entry] of group.entries()) {
          byKey.set(entry.key, { order: { router, at }, files });
        }
      }
    }
  }

  if (byKey.size === 0) {
    return NO_ROUTE_ORDERS;
  }

  return (unit) => {
    const subjectId = unit.registrationSubjectId;
    const call = unit.registeredBy?.call ?? unit.announcedAt;
    if (subjectId === undefined || call === undefined) {
      return undefined;
    }
    const found = byKey.get(
      entryKey(subjectId, nodeId(call), unit.onRouter?.prefix ?? ""),
    );
    if (found === undefined) {
      return undefined;
    }
    for (const file of found.files) {
      recordFileDependency(file);
    }
    return found.order;
  };
}

function entryKey(subjectId: string, callId: string, prefix: string): string {
  return `${subjectId}|${callId}|${prefix}`;
}

function scanFileRoutes(
  sourceFile: SourceFile,
  pattern: DiscoveryPattern,
  match: RegistrationMatch,
  resolution: ResolutionStore,
  mountCalls: MountCallsByRouter,
): RouteEntry[] {
  const subjects = registrationSubjectsOf(
    sourceFile,
    match.importModule,
    match.importName,
    resolution,
  );
  if (
    subjects.size === 0 &&
    !storeCanFindSubjects(sourceFile, match, resolution)
  ) {
    return [];
  }

  const methods = new Set(registrationMethodsOf(match));
  const entries: RouteEntry[] = [];

  sourceFile.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) {
      return;
    }
    const callee = node.getExpression();
    if (
      !Node.isPropertyAccessExpression(callee) ||
      !methods.has(callee.getName()) ||
      !passesMoreThanAPath(node.getArguments(), pattern.bindingExtraction)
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
    const subjectId = nodeId(subjectNode);
    const callId = nodeId(node);
    const calls = callsBehind(callee.getExpression(), subjectNode, resolution);
    const chains = mountChains(
      { subjectId, calls, anchor: { call: node, position: 0 } },
      mountCalls,
    );
    const counts = new Map<string, number>();
    for (const chain of chains) {
      const prefix = prefixOf(chain);
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
    for (const chain of chains) {
      const prefix = prefixOf(chain);
      if (counts.get(prefix) !== 1) {
        continue;
      }
      const outermost = chain[0] as StackStep;
      entries.push({
        key: entryKey(subjectId, callId, prefix),
        rootKey: routerKey(outermost.subjectId, outermost.calls),
        chain,
        files: chainFiles(chain),
      });
    }
  });

  return entries;
}

function chainFiles(chain: readonly StackStep[]): string[] {
  return [
    ...new Set(
      chain.flatMap(({ anchor }) =>
        anchor === undefined ? [] : [anchor.call.getSourceFile().getFilePath()],
      ),
    ),
  ];
}

function orderedGroups(
  entries: readonly RouteEntry[],
  leadingTo: CallsLeadingTo,
): RouteEntry[][] {
  const groups: RouteEntry[][] = [];
  for (const entry of entries) {
    const placed = groups.some((group) =>
      insertOrdered(group, entry, leadingTo),
    );
    if (!placed) {
      groups.push([entry]);
    }
  }
  return groups;
}

function insertOrdered(
  group: RouteEntry[],
  candidate: RouteEntry,
  leadingTo: CallsLeadingTo,
): boolean {
  const relations = group.map((member) => ({
    forward: compareChains(member.chain, candidate.chain, leadingTo),
    reverse: compareChains(candidate.chain, member.chain, leadingTo),
  }));
  const before = relations.filter(({ forward }) => forward === "before").length;
  const consistent = relations.every(
    ({ forward, reverse }, index) =>
      forward !== "unknown" &&
      reverse !== "unknown" &&
      forward !== reverse &&
      (index < before ? forward === "before" : forward === "after"),
  );
  if (!consistent) {
    return false;
  }
  group.splice(before, 0, candidate);
  return true;
}

function compareChains(
  a: readonly StackStep[],
  b: readonly StackStep[],
  leadingTo: CallsLeadingTo,
): StackOrder {
  const index = a.findIndex(
    (step, at) => step.mount === undefined || step.mount !== b[at]?.mount,
  );
  const stepA = a[index];
  const stepB = b[index];
  return stepA?.anchor === undefined ||
    stepB?.anchor === undefined ||
    stepA.subjectId !== stepB.subjectId
    ? "unknown"
    : orderOf(stepA.anchor, stepB.anchor, leadingTo);
}
