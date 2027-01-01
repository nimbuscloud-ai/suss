/**
 * Which service a contract document describes, out of the services in a
 * run.
 *
 * Two services of a repository often serve the same path, such as
 * `GET /health`, and each has a document of its own. A document belongs
 * to the service whose folder it is in, which its reader records. Code
 * is in that service when it has the package's name as its workspace, or
 * when its file is in the package's folder. Python, Ruby, Go and Rust
 * summaries have no workspace, so only the folder places them, and that
 * takes the repository the extract ran in.
 *
 * The folder can also be the wrong answer. A client keeps a copy of a
 * partner's document, and some repositories have a package with nothing
 * in it but the specs. So a service with a document of its own is
 * compared with that one alone. Code without one is compared with every
 * operation of another document that the document's own service doesn't
 * serve, because one service can be split over several packages, with the
 * document in one of them and most of the routes in the others.
 */

import {
  BOUNDARY_ROLE,
  parseDocumentLabel,
  readSourceDocumentMetadata,
} from "@suss/behavioral-ir";

import { isContractDocument } from "../contract/declaredContract.js";
import { handlersServing } from "../contract/operationMatch.js";
import { isRoute, joinedPath } from "./servingCode.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** The package a document is in. */
interface Owner {
  /** What a report calls it: the package's name, or its folder when it has none. */
  name: string;
  workspace: string | undefined;
  /** The folder from the top of the repository, or null outside one. */
  folder: string | null;
}

export class DocumentServices {
  private readonly owners = new Map<BehavioralSummary, Owner>();
  /** The workspaces and the folders that code in the run is in. */
  private readonly places = new Set<string>();
  /** The documents whose own service serves one of their operations, each with such an operation. */
  private readonly describingTheirOwn = new Map<string, BehavioralSummary>();
  /** The operations that code in the document's own service serves. */
  private readonly servedByTheirOwn = new Set<BehavioralSummary>();

  constructor(summaries: readonly BehavioralSummary[]) {
    const documents: BehavioralSummary[] = [];
    for (const summary of summaries) {
      const owner = ownerOf(summary);
      if (owner !== null) {
        documents.push(summary);
        this.owners.set(summary, owner);
      }
    }
    if (documents.length === 0) {
      return;
    }

    for (const summary of summaries) {
      this.addPlaceOf(summary);
    }
    for (const [document, owner] of this.owners) {
      // A folder such as `docs` can have a requirements.txt and no service.
      if (
        owner.workspace === undefined &&
        owner.folder !== null &&
        !this.wasRead(owner)
      ) {
        this.owners.delete(document);
      }
    }

    const routes = summaries.filter(
      (summary) =>
        BOUNDARY_ROLE[summary.kind] === "provider" &&
        !isContractDocument(summary) &&
        !this.owners.has(summary),
    );
    for (const [document, serving] of handlersServing(documents, routes)) {
      if (serving.some((route) => this.isIn(route, document))) {
        this.describingTheirOwn.set(documentKey(document), document);
        this.servedByTheirOwn.add(document);
      }
    }
  }

  /** The service a document is in, or null when it counts for every service. */
  nameOf(document: BehavioralSummary): string | null {
    return this.owners.get(document)?.name ?? null;
  }

  /** Whether the code and the document are in one service. */
  isIn(code: BehavioralSummary, document: BehavioralSummary): boolean {
    const owner = this.owners.get(document);
    if (owner === undefined) {
      return false;
    }
    if (
      owner.workspace !== undefined &&
      code.location.workspace === owner.workspace
    ) {
      return true;
    }
    const file = placeInRepository(code, fileOf(code));
    return (
      file !== null &&
      owner.folder !== null &&
      file.startsWith(`${owner.folder}/`)
    );
  }

  /**
   * Whether the document describes the service it is in, as far as the
   * run can tell. Code of that service that serves none of its operations
   * says the document is a copy of somebody else's.
   */
  describesItsService(document: BehavioralSummary): boolean {
    const owner = this.owners.get(document);
    return (
      owner !== undefined &&
      (this.isKnownToDescribeItsService(document) || !this.wasRead(owner))
    );
  }

  /** The documents that may describe this code, out of several for one operation. */
  describing(
    code: BehavioralSummary,
    documents: readonly BehavioralSummary[],
  ): BehavioralSummary[] {
    if (documents.some((document) => this.isIn(code, document))) {
      return documents.filter(
        (document) =>
          this.nameOf(document) === null || this.isIn(code, document),
      );
    }

    // A deployment template can declare the routes of any service.
    if (parseDocumentLabel(code.location.file) !== null) {
      return [...documents];
    }

    return documents.filter((document) =>
      this.hasItsOwnDocument(code)
        ? !this.isKnownToDescribeItsService(document)
        : !this.servedByTheirOwn.has(document),
    );
  }

  /** Whether the code is in a service that a document of its own is known to describe. */
  private hasItsOwnDocument(code: BehavioralSummary): boolean {
    return [...this.describingTheirOwn.values()].some((document) =>
      this.isIn(code, document),
    );
  }

  /** The handlers that serve each operation, without those another document describes. */
  handlersDescribed(
    documents: readonly BehavioralSummary[],
    handlers: readonly BehavioralSummary[],
  ): Map<BehavioralSummary, BehavioralSummary[]> {
    const served = handlersServing(documents, handlers);
    if (this.owners.size === 0) {
      return served;
    }

    const atRouteOf = new Map<BehavioralSummary, BehavioralSummary[]>();
    for (const [document, serving] of served) {
      for (const handler of serving) {
        const known = atRouteOf.get(handler);
        if (known === undefined) {
          atRouteOf.set(handler, [document]);
        } else {
          known.push(document);
        }
      }
    }
    const describing = new Map(
      [...atRouteOf].map(([handler, all]) => [
        handler,
        new Set(this.describing(handler, all)),
      ]),
    );
    return new Map(
      [...served].map(([document, serving]) => [
        document,
        serving.filter((handler) => describing.get(handler)?.has(document)),
      ]),
    );
  }

  /**
   * The sources to compare with each other, one list for each service and
   * the documents that may describe it. A source no service owns is in
   * every list, and a run that can't tell services apart has one list.
   */
  sourcesByService<Source extends { summary: BehavioralSummary }>(
    sources: readonly Source[],
  ): Source[][] {
    const documents = sources
      .map(({ summary }) => summary)
      .filter((summary) => this.nameOf(summary) !== null);
    const byOwner = grouped(documents, (one) => this.nameOf(one));
    const byService = grouped(
      sources.map(({ summary }) => summary),
      (one) => this.serviceServing(one, documents),
    );
    const groups: BehavioralSummary[][] = [];
    const placed = new Set<string>();
    for (const code of byService.values()) {
      const describing = new Set(
        this.describing(code[0] as BehavioralSummary, documents),
      );
      const owners = [...byOwner].filter(([, [first]]) =>
        describing.has(first as BehavioralSummary),
      );
      for (const [owner, described] of owners) {
        placed.add(owner);
        groups.push([...code, ...described]);
      }

      if (owners.length === 0) {
        groups.push(code);
      }
    }
    groups.push(
      ...[...byOwner]
        .filter(([owner]) => !placed.has(owner))
        .map(([, described]) => described),
    );

    const owned = new Set(groups.flat());
    return (groups.length === 0 ? [[]] : groups).map((group) => {
      const members = new Set(group);
      return sources.filter(
        ({ summary }) => members.has(summary) || !owned.has(summary),
      );
    });
  }

  /** The service whose code a source is, or null for a document, a template and a client. */
  private serviceServing(
    source: BehavioralSummary,
    documents: readonly BehavioralSummary[],
  ): string | null {
    if (
      BOUNDARY_ROLE[source.kind] !== "provider" ||
      isContractDocument(source) ||
      this.nameOf(source) !== null ||
      parseDocumentLabel(source.location.file) !== null
    ) {
      return null;
    }
    const own = documents.find((document) => this.isIn(source, document));
    if (own !== undefined) {
      return this.nameOf(own);
    }

    // Without a workspace, a GraphQL resolver may come from a schema file.
    return source.location.workspace ?? (isRoute(source) ? "" : null);
  }

  private isKnownToDescribeItsService(document: BehavioralSummary): boolean {
    return (
      this.owners.has(document) &&
      this.describingTheirOwn.has(documentKey(document))
    );
  }

  private wasRead({ workspace, folder }: Owner): boolean {
    return (
      (workspace !== undefined && this.places.has(workspaceKey(workspace))) ||
      (folder !== null && this.places.has(folder))
    );
  }

  private addPlaceOf(summary: BehavioralSummary): void {
    if (
      this.owners.has(summary) ||
      parseDocumentLabel(summary.location.file) !== null
    ) {
      return;
    }
    const { workspace } = summary.location;
    if (workspace !== undefined) {
      this.places.add(workspaceKey(workspace));
    }
    let at = placeInRepository(summary, summary.location.file);
    while (at !== null) {
      const end = at.lastIndexOf("/");
      at = end === -1 ? null : at.slice(0, end);
      if (at === null || this.places.has(at)) {
        return;
      }
      this.places.add(at);
    }
  }
}

function ownerOf(document: BehavioralSummary): Owner | null {
  const service = readSourceDocumentMetadata(document)?.service;
  if (service === undefined) {
    return null;
  }
  return {
    name: service.workspace ?? folderName(document, service.folder),
    workspace: service.workspace,
    folder: placeInRepository(document, service.folder),
  };
}

/** The folder as a report writes it, from the top of the repository when there is one. */
function folderName(document: BehavioralSummary, folder: string): string {
  return joinedPath(document.location.repository?.path ?? "", folder);
}

/**
 * A path the summary records, from the top of its repository and with the
 * repository in front, since two of them can have the same folders. Null
 * when the extract didn't run in a repository.
 */
export function placeInRepository(
  { location: { repository } }: BehavioralSummary,
  file: string,
): string | null {
  return repository === undefined
    ? null
    : `${repository.remote ?? repository.name}:${joinedPath(repository.path, file)}`;
}

/** The path of the file a summary is in, without the reader a document's label starts with. */
function fileOf({ location }: BehavioralSummary): string {
  return parseDocumentLabel(location.file)?.location ?? location.file;
}

/** One key for a whole document. Each field of a GraphQL schema has a file of its own, so the label says which document it is. */
function documentKey(document: BehavioralSummary): string {
  const label =
    readSourceDocumentMetadata(document)?.label ?? document.location.file;
  return placeInRepository(document, label) ?? label;
}

/** Apart from a folder, which has its repository in front. */
function workspaceKey(workspace: string): string {
  return `workspace ${workspace}`;
}

function grouped(
  summaries: readonly BehavioralSummary[],
  keyOf: (summary: BehavioralSummary) => string | null,
): Map<string, BehavioralSummary[]> {
  const groups = new Map<string, BehavioralSummary[]>();
  for (const summary of summaries) {
    const key = keyOf(summary);
    if (key === null) {
      continue;
    }
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [summary]);
    } else {
      group.push(summary);
    }
  }
  return groups;
}
