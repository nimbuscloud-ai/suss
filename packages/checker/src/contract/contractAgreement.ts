/**
 * Checks that the contracts several providers declare for one boundary
 * agree with each other. An OpenAPI stub, a CloudFormation stub and an
 * extracted handler can each declare a contract for the same route.
 * `checkContractConsistency` compares each provider with its own
 * contract, and this pass compares the contracts with each other.
 *
 * A contract is a list of `{ statusCode, body }` entries with no
 * conditions, so the pass compares the sets of statuses, and then the
 * body shapes at each status the sources share.
 */

import { readHttpMetadata, summaryRef } from "@suss/behavioral-ir";
import { operationKey } from "@suss/ir-core";

import { compareBodyShapes } from "../body/bodyMatch.js";
import { differencesText } from "../body/shapeDifferences.js";
import { makeSide } from "../coverage/responseMatch.js";
import { DocumentServices } from "../pairing/documentServices.js";
import { boundaryKey } from "../pairing/pairing.js";
import { hasDeclaredHost } from "../unsettledHost.js";
import {
  contractDeclaresStatus,
  readDeclaredContract,
} from "./declaredContract.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Finding,
  TypeShape,
} from "@suss/behavioral-ir";
import type { DeclaredContract } from "./declaredContract.js";

interface ContractSource {
  summary: BehavioralSummary;
  contract: DeclaredContract;
}

/**
 * Report every boundary where two or more declared contracts disagree.
 * This runs from `checkAll`, because `checkPair` sees one pair at a
 * time and never sees the other providers at a boundary.
 */
export function checkContractAgreement(
  summaries: BehavioralSummary[],
): Finding[] {
  const byBoundary = groupProvidersByBoundary(summaries);
  const services = new DocumentServices(summaries);
  const findings: Finding[] = [];

  for (const { boundary, sources } of byBoundary) {
    if (sources.length < 2) {
      continue;
    }
    findings.push(
      ...withoutRepeats(
        services
          .sourcesByService(sources)
          .flatMap(splitByDeclaredServers)
          .filter((one) => one.length > 1)
          .flatMap((one) => compareSources(boundary, one)),
      ),
    );
  }

  return findings;
}

/** Two sources no service owns are compared once beside each service, with the same result. */
export function withoutRepeats(findings: readonly Finding[]): Finding[] {
  const byClaim = new Map(
    findings.map((finding) => [
      JSON.stringify([finding.description, finding.sources]),
      finding,
    ]),
  );
  return [...byClaim.values()];
}

interface BoundaryGroup {
  boundary: BoundaryBinding;
  sources: ContractSource[];
}

function groupProvidersByBoundary(
  summaries: BehavioralSummary[],
): BoundaryGroup[] {
  const groups = new Map<string, BoundaryGroup>();

  for (const summary of summaries) {
    const binding = summary.identity.boundaryBinding;
    if (binding === null) {
      continue;
    }
    const key = operationKey(binding);
    if (key === null) {
      continue;
    }
    const contract = readDeclaredContract(summary);
    if (contract === null) {
      continue;
    }
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, { boundary: binding, sources: [{ summary, contract }] });
    } else {
      existing.sources.push({ summary, contract });
    }
  }

  return [...groups.values()].map(({ boundary, sources }) => ({
    boundary,
    sources: coalesceDocumentSources(sources),
  }));
}

/**
 * Keep apart contract documents that declare disjoint `servers` hosts,
 * such as two partner specs that happen to expose the same path on their
 * own domains. A source that states no `servers` host still compares
 * against each host-scoped source at its path.
 *
 * It takes the sources of one service. Splitting before that would leave
 * a handler without its own document in some groups, and it would be
 * compared with another service's there.
 */
function splitByDeclaredServers(sources: ContractSource[]): ContractSource[][] {
  const unhosted: ContractSource[] = [];
  const hosted: Array<{ source: ContractSource; hosts: Set<string> }> = [];
  for (const source of sources) {
    const servers =
      readHttpMetadata(source.summary)?.declaredContract?.servers ?? [];
    if (servers.length === 0) {
      unhosted.push(source);
    } else {
      hosted.push({
        source,
        hosts: new Set(servers.map((host) => host.toLowerCase())),
      });
    }
  }
  if (hosted.length <= 1) {
    return [sources];
  }
  const components: Array<{
    sources: ContractSource[];
    hosts: Set<string>;
  }> = [];
  for (const entry of hosted) {
    const matching = components.filter((component) =>
      [...entry.hosts].some((host) => hasDeclaredHost(component.hosts, host)),
    );
    if (matching.length === 0) {
      components.push({
        sources: [entry.source],
        hosts: new Set(entry.hosts),
      });
      continue;
    }
    const first = matching[0] as {
      sources: ContractSource[];
      hosts: Set<string>;
    };
    first.sources.push(entry.source);
    for (const host of entry.hosts) {
      first.hosts.add(host);
    }
    for (const extra of matching.slice(1)) {
      first.sources.push(...extra.sources);
      for (const host of extra.hosts) {
        first.hosts.add(host);
      }
      components.splice(components.indexOf(extra), 1);
    }
  }
  if (components.length === 1) {
    return [sources];
  }
  return components.map((component) => [...component.sources, ...unhosted]);
}

type SourceSlot =
  | { kind: "single"; source: ContractSource }
  | { kind: "document"; entries: ContractSource[] };

/**
 * Operations from one contract document that normalize to the same key,
 * such as `/reports/conversations` and `/reports/conversations/` in one
 * OpenAPI file, are variants of one source rather than rivals.
 */
function coalesceDocumentSources(sources: ContractSource[]): ContractSource[] {
  const byDocument = new Map<string, ContractSource[]>();
  const slots: SourceSlot[] = [];
  for (const source of sources) {
    if (source.contract.provenance !== "derived") {
      slots.push({ kind: "single", source });
      continue;
    }
    const file = source.summary.location.file;
    const existing = byDocument.get(file);
    if (existing === undefined) {
      const entries = [source];
      byDocument.set(file, entries);
      slots.push({ kind: "document", entries });
    } else {
      existing.push(source);
    }
  }
  return slots.map((slot) =>
    slot.kind === "single"
      ? slot.source
      : slot.entries.length === 1
        ? (slot.entries[0] as ContractSource)
        : combineDocumentOperations(slot.entries),
  );
}

function combineBodies(
  bodies: readonly (TypeShape | null)[],
): TypeShape | null {
  if (bodies.some((body) => body === null)) {
    return null;
  }
  const present = bodies as TypeShape[];
  return present.length === 1
    ? (present[0] as TypeShape)
    : { type: "union", variants: present };
}

function combineDocumentOperations(entries: ContractSource[]): ContractSource {
  const first = entries[0] as ContractSource;
  const byStatus = new Map<number, Array<TypeShape | null>>();
  for (const { contract } of entries) {
    for (const { statusCode, body } of contract.responses) {
      const list = byStatus.get(statusCode) ?? [];
      list.push(body);
      byStatus.set(statusCode, list);
    }
  }
  const responses = [...byStatus.entries()].map(([statusCode, bodies]) => ({
    statusCode,
    body: combineBodies(bodies),
  }));
  const responseRanges = entries.flatMap(
    ({ contract }) => contract.responseRanges,
  );
  const defaults = entries
    .map(({ contract }) => contract.defaultResponse)
    .filter((d): d is { body: TypeShape | null } => d !== null);
  const defaultResponse =
    defaults.length === 0
      ? null
      : { body: combineBodies(defaults.map((d) => d.body)) };
  return {
    summary: first.summary,
    contract: {
      ...first.contract,
      responses,
      responseRanges,
      defaultResponse,
    },
  };
}

function compareSources(
  boundary: BoundaryBinding,
  sources: ContractSource[],
): Finding[] {
  const findings: Finding[] = [];

  // A source declaring "4XX" or `default` also declares 404, since a
  // range is a weaker statement about the same status.
  const statusAttribution = new Map<number, Set<string>>();
  const allSourceIds = sources.map((s) => s.summary.identity.name);
  const allSourceSet = new Set(allSourceIds);

  const literalStatuses = new Set(
    sources.flatMap((s) => s.contract.responses.map((r) => r.statusCode)),
  );
  for (const status of literalStatuses) {
    statusAttribution.set(
      status,
      new Set(
        sources
          .filter((s) => contractDeclaresStatus(s.contract, status))
          .map((s) => s.summary.identity.name),
      ),
    );
  }

  for (const [status, declaringSources] of statusAttribution) {
    if (declaringSources.size === allSourceSet.size) {
      continue;
    }
    const missing = [...allSourceIds].filter((id) => !declaringSources.has(id));
    const representative =
      sources.find((s) => declaringSources.has(s.summary.identity.name)) ??
      sources[0];
    const sortedSources = [...sources].map((s) => summaryRef(s.summary));
    sortedSources.sort();

    findings.push({
      kind: "contractDisagreement",
      boundary,
      provider: makeSide(representative.summary),
      consumer: makeSide(representative.summary), // no consumer is involved
      description: `Sources disagree on status ${status} at ${boundaryKey(boundary) ?? "this boundary"}: declared by [${[...declaringSources].sort().join(", ")}], not declared by [${missing.sort().join(", ")}]`,
      severity: "warning",
      sources: sortedSources,
    });
  }

  // Each body at a shared status is compared with the first literal
  // body, which gives one finding per disagreeing source instead of one
  // per pair of sources.
  for (const [status, declaringSources] of statusAttribution) {
    const contributors = sources.filter((s) =>
      declaringSources.has(s.summary.identity.name),
    );
    if (contributors.length < 2) {
      continue;
    }
    const withBody = contributors.flatMap((s) => {
      const body = literalBodyAt(s.contract, status);
      return body === null ? [] : [{ summary: s.summary, body }];
    });
    const baseline = withBody[0];
    if (baseline === undefined) {
      continue;
    }

    for (const other of withBody.slice(1)) {
      const { verdict, differences } = compareBodyShapes(
        baseline.body,
        other.body,
      );
      if (verdict === "match") {
        continue;
      }
      if (verdict === "unknown") {
        continue; // a comparison that cannot be settled is not a disagreement
      }
      const where = differencesText(differences, {
        actual: baseline.summary.identity.name,
        declared: other.summary.identity.name,
      });
      findings.push({
        kind: "contractDisagreement",
        boundary,
        provider: makeSide(baseline.summary),
        consumer: makeSide(other.summary),
        description: `Sources disagree on body shape for status ${status} at ${boundaryKey(boundary) ?? "this boundary"}: ${baseline.summary.identity.name} and ${other.summary.identity.name} declare incompatible schemas. ${where}`,
        severity: "warning",
        sources: [
          summaryRef(baseline.summary),
          summaryRef(other.summary),
        ].sort(),
      });
    }
  }

  return findings;
}

/**
 * The body a source declares for exactly this status, or null. A source
 * that covers the status only through a range or `default` makes a
 * weaker statement, so its body stays out of the comparison, the same
 * way a literal entry with no body does.
 */
function literalBodyAt(
  contract: DeclaredContract,
  status: number,
): TypeShape | null {
  return contract.responses.find((r) => r.statusCode === status)?.body ?? null;
}
