import {
  BOUNDARY_ROLE,
  readHttpMetadata,
  readServedBesideMetadata,
  summaryIdentifier,
} from "@suss/behavioral-ir";
import {
  bucketsMeet,
  isCatchAllBinding,
  operationKey,
  pairingKey,
  pairRank,
  pathAfterBase,
  semanticsAgree,
  spansBuckets,
} from "@suss/ir-core";

import { markedLowForEach } from "../confidence.js";
import { makeSide } from "../coverage/responseMatch.js";
import { DocumentServices } from "../pairing/documentServices.js";
import {
  coversCall,
  doubtsAboutOperation,
} from "../unknown-route/servedBeside.js";
import {
  projectOf,
  routersNotFollowed,
  serversNotRead,
} from "../unread/unreadServers.js";
import { readDeclaredContract } from "./declaredContract.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Finding,
  ServedBesideMetadata,
  UnreadRecord,
} from "@suss/behavioral-ir";
import type { ComparedPair } from "../pairing/comparedPair.js";

/**
 * Operations of a contract document that the run compared with nothing,
 * so they are not reported as unimplemented. With `notServedOrCalled`,
 * no extracted handler serves any operation of the document and no
 * consumer calls one. It may describe a service this code calls in a way
 * suss does not read, or a server suss could not read.
 *
 * With the other two, suss found a handler for some of the document, and
 * not for these. `serverNotRead` means the run left out code that could
 * have them, and `routerNotFollowed` that an app or a router goes into a
 * call suss couldn't follow, which could add them.
 */
export interface UncheckedContract {
  /** The label the document's summaries have as their file, such as `openapi:openapi/ledger.json`. */
  document: string;
  /** The reader that read it, such as `openapi`. */
  source: string;
  /** How many of its operations were compared with nothing. */
  operations: number;
  reason: "notServedOrCalled" | "serverNotRead" | "routerNotFollowed";
  /** The code or the calls that could have the handlers, worded to follow "suss didn't read" or "suss couldn't follow". */
  notRead?: string[];
}

/**
 * Reports operations a contract declares that no extracted provider
 * implements.
 *
 * Each document is judged on its own. A document none of whose
 * operations an extracted provider serves may describe a service whose
 * code is not in the run, so its operations are left alone, and when no
 * consumer calls one either it goes in `unchecked`. Once one operation
 * is served, the document and the code describe the same service, and a
 * declared operation with no implementation is a finding, unless code
 * suss didn't read or follow could have it. The other direction is not
 * reported. Specs leave out routes such as health checks and docs on
 * purpose, and reporting those would bury the useful findings.
 */
export function checkContractCompleteness(
  summaries: BehavioralSummary[],
  compared: readonly ComparedPair[] = [],
  unchecked?: UncheckedContract[],
  unread: UnreadRecord = [],
): Finding[] {
  const stubsByDocument = new Map<string, BehavioralSummary[]>();
  const implemented: BehavioralSummary[] = [];
  const spanning: BehavioralSummary[] = [];

  for (const summary of summaries) {
    const binding = summary.identity.boundaryBinding;
    if (binding === null || BOUNDARY_ROLE[summary.kind] !== "provider") {
      continue;
    }
    const key = operationKey(binding);
    if (key === null) {
      continue;
    }

    if (readDeclaredContract(summary)?.provenance === "derived") {
      const document = summary.location.file;
      const list = stubsByDocument.get(document);
      if (list !== undefined) {
        list.push(summary);
      } else {
        stubsByDocument.set(document, [summary]);
      }
      continue;
    }

    implemented.push(summary);
    if (
      spansBuckets(binding) &&
      readHttpMetadata(summary)?.unreadPath === undefined
    ) {
      spanning.push(summary);
    }
  }

  const called = new Set(compared.map((pair) => pair.provider));
  const services = new DocumentServices(summaries);
  const described = services.handlersDescribed(
    [...stubsByDocument.values()].flat(),
    implemented,
  );
  const findings: Finding[] = [];
  for (const [document, stubs] of stubsByDocument) {
    const served = new Map(
      stubs.map((stub) => [stub, described.get(stub) ?? []]),
    );
    const isServed = (stub: BehavioralSummary): boolean =>
      (served.get(stub) ?? []).length > 0;
    if (!stubs.some(isServed)) {
      if (!stubs.some((stub) => called.has(summaryIdentifier(stub)))) {
        unchecked?.push(comparedWithNothing(document, stubs));
      }
      continue;
    }

    const handlers = [...served.values()].flat();
    const servingOwnShape = new Set(
      handlers.flatMap((handler) =>
        handler.identity.boundaryBinding === null
          ? []
          : [handler.identity.boundaryBinding],
      ),
    );
    const missing = stubs.filter(
      (stub) =>
        !isServed(stub) &&
        spanningRoutesServing(stub, spanning, servingOwnShape, services)
          .length === 0,
    );
    const { elsewhere, ...why } = servedElsewhere(missing, handlers, unread);
    if (elsewhere.size > 0) {
      unchecked?.push({
        ...documentOf(document, stubs),
        operations: elsewhere.size,
        ...why,
      });
    }

    const beside = new Set(
      handlers.flatMap((handler) => readServedBesideMetadata(handler) ?? []),
    );
    findings.push(
      ...missing
        .filter((stub) => !elsewhere.has(stub))
        .flatMap((stub) => unimplementedFinding(stub, [...beside]) ?? []),
    );
  }
  return findings;
}

/**
 * The concrete `servers` hosts belonging to each provider summary: each
 * contract document operation carries the hosts its document declares,
 * and an extracted route carries the hosts of any contract document whose
 * operations it serves. A document that `services` says describes another
 * service gives the route no host, or a call to that service's host would
 * reach every service with the same path.
 */
export function providerServedHosts(
  summaries: readonly BehavioralSummary[],
  services: DocumentServices,
): ReadonlyMap<BehavioralSummary, ReadonlySet<string>> {
  const stubsByDocument = new Map<string, BehavioralSummary[]>();
  const implemented: BehavioralSummary[] = [];
  const spanning: BehavioralSummary[] = [];
  const hostsByProvider = new Map<BehavioralSummary, Set<string>>();

  const addHosts = (
    provider: BehavioralSummary,
    hosts: readonly string[],
  ): void => {
    if (hosts.length === 0) {
      return;
    }
    let set = hostsByProvider.get(provider);
    if (set === undefined) {
      set = new Set<string>();
      hostsByProvider.set(provider, set);
    }
    for (const host of hosts) {
      set.add(host.toLowerCase());
    }
  };

  for (const summary of summaries) {
    const binding = summary.identity.boundaryBinding;
    if (binding === null || BOUNDARY_ROLE[summary.kind] !== "provider") {
      continue;
    }
    if (operationKey(binding) === null) {
      continue;
    }
    const contract = readDeclaredContract(summary);
    if (contract?.provenance === "derived") {
      addHosts(summary, contractServersOf(summary));
      const document = summary.location.file;
      const list = stubsByDocument.get(document);
      if (list !== undefined) {
        list.push(summary);
      } else {
        stubsByDocument.set(document, [summary]);
      }
      continue;
    }
    implemented.push(summary);
    if (
      spansBuckets(binding) &&
      !isCatchAllBinding(binding) &&
      readHttpMetadata(summary)?.unreadPath === undefined
    ) {
      spanning.push(summary);
    }
  }

  const described = services.handlersDescribed(
    [...stubsByDocument.values()].flat(),
    implemented,
  );
  for (const stubs of stubsByDocument.values()) {
    const served = new Map(
      stubs.map((stub) => [stub, described.get(stub) ?? []]),
    );
    const isServed = (stub: BehavioralSummary): boolean =>
      (served.get(stub) ?? []).length > 0;
    if (!stubs.some(isServed)) {
      continue;
    }
    const docHosts = [...new Set(stubs.flatMap(contractServersOf))];
    if (docHosts.length === 0) {
      continue;
    }
    const servingOwnShape = new Set(
      [...served.values()].flatMap((handlers) =>
        handlers.flatMap((handler) =>
          handler.identity.boundaryBinding === null
            ? []
            : [handler.identity.boundaryBinding],
        ),
      ),
    );
    for (const [stub, handlers] of served) {
      const own = contractServersOf(stub);
      const hosts = own.length > 0 ? own : docHosts;
      for (const handler of handlers) {
        addHosts(handler, hosts);
      }
    }
    for (const stub of stubs) {
      if (isServed(stub)) {
        continue;
      }
      const own = contractServersOf(stub);
      const hosts = own.length > 0 ? own : docHosts;
      for (const handler of spanningRoutesServing(
        stub,
        spanning,
        servingOwnShape,
        services,
      )) {
        addHosts(handler, hosts);
      }
    }
  }

  return hostsByProvider;
}

function contractServersOf(summary: BehavioralSummary): readonly string[] {
  return readHttpMetadata(summary)?.declaredContract?.servers ?? [];
}

/**
 * The operations without a handler that code suss didn't read or follow
 * may serve, and that code. A document whose handlers are in one project
 * describes that project, and one with handlers in several can describe
 * any.
 */
function servedElsewhere(
  missing: readonly BehavioralSummary[],
  handlers: readonly BehavioralSummary[],
  unread: UnreadRecord,
): Pick<UncheckedContract, "reason" | "notRead"> & {
  elsewhere: ReadonlySet<BehavioralSummary>;
} {
  const [project = null, ...others] = new Set(
    handlers.map((handler) => projectOf(handler.location)),
  );
  const servers = serversNotRead(others.length > 0 ? null : project, unread);
  if (servers.length > 0) {
    return {
      elsewhere: new Set(missing),
      reason: "serverNotRead",
      notRead: servers,
    };
  }

  const serving = routersNotFollowed(handlers).map(({ where, entry }) => ({
    where,
    stubs: missing.filter((stub) => {
      const request = requestOf(stub);
      return (
        request !== null && coversCall(entry, request.method, request.path)
      );
    }),
  }));
  return {
    elsewhere: new Set(serving.flatMap(({ stubs }) => stubs)),
    reason: "routerNotFollowed",
    notRead: serving
      .filter(({ stubs }) => stubs.length > 0)
      .map(({ where }) => where),
  };
}

/** The request a REST operation is for, or null for an operation of another protocol. */
function requestOf(
  stub: BehavioralSummary,
): { method: string | null; path: string } | null {
  const semantics = stub.identity.boundaryBinding?.semantics;
  return semantics?.name === "rest" && semantics.path !== null
    ? { method: semantics.method, path: semantics.path }
    : null;
}

function documentOf(
  document: string,
  stubs: readonly BehavioralSummary[],
): Pick<UncheckedContract, "document" | "source"> {
  return {
    document,
    source: stubs[0]?.identity.boundaryBinding?.recognition ?? "",
  };
}

function comparedWithNothing(
  document: string,
  stubs: readonly BehavioralSummary[],
): UncheckedContract {
  return {
    ...documentOf(document, stubs),
    operations: stubs.length,
    reason: "notServedOrCalled",
  };
}

/**
 * The routes with a hole that cover the operation, the way pairing lets
 * them meet a client's call. A single-segment parameter route that already
 * implements an operation of its own shape does not also count as
 * implementing a distinct literal operation in the same document, and
 * neither does a route of a service the document doesn't describe.
 */
function spanningRoutesServing(
  stub: BehavioralSummary,
  spanning: readonly BehavioralSummary[],
  servingOwnShape: ReadonlySet<BoundaryBinding>,
  services: DocumentServices,
): BehavioralSummary[] {
  const binding = stub.identity.boundaryBinding;
  if (binding === null) {
    return [];
  }
  return spanning.filter((handler) => {
    const route = handler.identity.boundaryBinding;
    return (
      route !== null &&
      (!servingOwnShape.has(route) || variesInShape(route)) &&
      pairingKey(route) !== pairingKey(binding) &&
      bucketsMeet(route, binding) &&
      pairRank(route, binding) !== null &&
      semanticsAgree(route.semantics, binding.semantics) &&
      services.describing(handler, [stub]).length > 0
    );
  });
}

function variesInShape(route: BoundaryBinding): boolean {
  const { semantics } = route;
  return (
    semantics.name !== "rest" ||
    semantics.optionalFormat === true ||
    (semantics.path !== null &&
      /\{[^{}]*[?+*]\}|\(|(?:^|\/)\*|\*(?:\/|$)/.test(
        pathAfterBase(semantics.path),
      ))
  );
}

/** `beside` is what the packs of the document's handlers read next to their routes. */
function unimplementedFinding(
  stub: BehavioralSummary,
  beside: readonly ServedBesideMetadata[],
): Finding | null {
  const binding = stub.identity.boundaryBinding;
  if (binding === null) {
    return null;
  }
  const semantics = binding.semantics;
  const label =
    semantics.name === "rest"
      ? `${semantics.method ?? "?"} ${semantics.path ?? "?"}`
      : stub.identity.name;
  const finding: Finding = {
    kind: "contractOperationUnimplemented",
    boundary: binding,
    provider: makeSide(stub),
    consumer: makeSide(stub),
    description: `The ${binding.recognition} contract declares ${label} and there is no extracted provider that implements it.`,
    severity: "warning",
  };
  const request = requestOf(stub);
  const doubts =
    request === null
      ? []
      : beside.flatMap((one) =>
          doubtsAboutOperation(one, request.method, request.path),
        );
  return markedLowForEach(finding, doubts);
}
