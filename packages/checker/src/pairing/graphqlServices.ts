/**
 * Which GraphQL service an operation reaches, and the schema to check it
 * against.
 *
 * Two services of a repository can both declare `Query.user`. The
 * workspace of a resolver and the package a schema file is in say which
 * service each belongs to, and the choice between them is the one REST
 * calls get.
 *
 * Federation is the exception. Each subgraph is a service with a schema
 * of its own, but clients call the gateway, which serves all of them as
 * one graph, and a type's fields are spread over several schemas. So the
 * subgraphs count as one service, and their schemas are read as one. A
 * subgraph is recognized by what its schema imports or by `@key`. A
 * subgraph that has neither is taken for a service on its own.
 */

import {
  readGraphqlMetadata,
  readSourceDocumentMetadata,
} from "@suss/behavioral-ir";

import { DocumentServices, placeInRepository } from "./documentServices.js";
import { equallyGoodReached } from "./pairing.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Reached } from "./pairing.js";

/** Amplify has a `@key` too, and its `fields` is a list. */
const SUBGRAPH =
  /specs\.apollo\.dev\/(?:federation|join)\b|@key\s*\(\s*fields\s*:\s*"/;

export class GraphqlServices {
  private readonly documents: DocumentServices;
  private readonly sdlByDocument: ReadonlyMap<string, string>;
  private readonly subgraphs: ReadonlySet<string>;
  /** Every subgraph's schema in one text. */
  private readonly graph: string;

  constructor(summaries: readonly BehavioralSummary[]) {
    this.documents = new DocumentServices(summaries);
    this.sdlByDocument = schemasByDocument(summaries);
    this.subgraphs = new Set(
      summaries
        .flatMap((summary) => readSchemaSdl(summary) ?? [])
        .filter((sdl) => SUBGRAPH.test(sdl)),
    );
    this.graph = [...this.subgraphs].join("\n");
  }

  /** The schema that declares what a resolver or a schema document serves, or null when the run has none. */
  schemaOf(provider: BehavioralSummary): string | null {
    const sdl = this.ownSchemaOf(provider);
    return sdl !== null && this.subgraphs.has(sdl) ? this.graph : sdl;
  }

  /** The service a provider belongs to, or null when it counts for every service. */
  nameOf(provider: BehavioralSummary): string | null {
    return provider.location.workspace ?? this.documents.nameOf(provider);
  }

  /** What an operation reaches, out of the providers of one root field. */
  reached(
    operation: BehavioralSummary,
    providers: BehavioralSummary[],
  ): Reached {
    const graph = this.subgraphsAmong(providers);
    const outside = providers.filter((provider) => !graph.has(provider));
    if (graph.size === 0) {
      const documents = providers.filter(
        (provider) => this.documents.nameOf(provider) !== null,
      );
      const resolvers = providers.filter((one) => !documents.includes(one));
      return this.serversNotRead(operation, resolvers, documents)
        ? { providers, services: this.namesOf(documents) }
        : equallyGoodReached(operation, resolvers, documents, this.documents);
    }

    // A composed schema at the top of the repository describes the graph.
    if (outside.every((provider) => this.nameOf(provider) === null)) {
      return { providers, services: [] };
    }

    if ([...graph].some((provider) => this.isWith(operation, provider))) {
      return { providers: [...graph], services: [] };
    }

    return outside.some((provider) => this.isWith(operation, provider))
      ? this.reached(operation, outside)
      : { providers, services: this.namesOf(providers) };
  }

  /**
   * The schema file a provider is from, when the file is in the client's
   * own package and no resolver of that package serves it. It is then
   * likely a copy of the schema the client was generated from.
   */
  ownCopyOf(
    operation: BehavioralSummary,
    provider: BehavioralSummary,
  ): string | null {
    return this.documents.isIn(operation, provider) &&
      !this.documents.describesItsService(provider)
      ? (readSourceDocumentMetadata(provider)?.label ?? null)
      : null;
  }

  /** The sources to compare with each other: one list for the federated graph, and one for each service outside it. */
  sourcesToCompare<Source extends { summary: BehavioralSummary }>(
    sources: readonly Source[],
  ): Source[][] {
    const graph = this.subgraphsAmong(sources.map(({ summary }) => summary));
    const outside = sources.filter(({ summary }) => !graph.has(summary));
    return [
      graph.size === 0
        ? []
        : sources.filter(
            ({ summary }) =>
              graph.has(summary) || this.nameOf(summary) === null,
          ),
      ...this.documents.sourcesByService(outside),
    ];
  }

  /**
   * The providers in the federated graph. A resolver whose own schema
   * suss couldn't read is in it when a subgraph's schema file describes
   * that resolver's service.
   */
  private subgraphsAmong(
    providers: readonly BehavioralSummary[],
  ): ReadonlySet<BehavioralSummary> {
    if (this.subgraphs.size === 0) {
      return new Set();
    }
    const files = providers.filter(
      (provider) => provider.location.workspace === undefined,
    );
    return new Set(
      providers.filter((provider) =>
        this.ownSchemaOf(provider) !== null
          ? this.isSubgraph(provider)
          : this.documents
              .describing(provider, files)
              .some((file) => this.isSubgraph(file)),
      ),
    );
  }

  /**
   * Whether all the run has of a root field is schema files in packages
   * other than the client's. suss doesn't read every GraphQL server, so
   * those files are as likely to be the services' own as copies.
   */
  private serversNotRead(
    operation: BehavioralSummary,
    resolvers: readonly BehavioralSummary[],
    documents: readonly BehavioralSummary[],
  ): boolean {
    return (
      resolvers.length === 0 &&
      this.namesOf(documents).length > 1 &&
      !documents.some((document) => this.isWith(operation, document))
    );
  }

  private namesOf(providers: readonly BehavioralSummary[]): string[] {
    return [
      ...new Set(providers.flatMap((one) => this.nameOf(one) ?? [])),
    ].sort();
  }

  private isSubgraph(provider: BehavioralSummary): boolean {
    const sdl = this.ownSchemaOf(provider);
    return sdl !== null && this.subgraphs.has(sdl);
  }

  private isWith(
    operation: BehavioralSummary,
    provider: BehavioralSummary,
  ): boolean {
    const { workspace } = provider.location;
    return (
      (workspace !== undefined && workspace === operation.location.workspace) ||
      this.documents.isIn(operation, provider)
    );
  }

  /** The schema of the document a provider points at, or one written beside it by a reader with no document summary. */
  private ownSchemaOf(provider: BehavioralSummary): string | null {
    const document = documentOf(provider);
    return (
      (document === null ? undefined : this.sdlByDocument.get(document)) ??
      readSchemaSdl(provider)
    );
  }
}

export function readSchemaSdl(summary: BehavioralSummary): string | null {
  return readGraphqlMetadata(summary)?.schemaSdl ?? null;
}

/**
 * The SDL from every summary for a schema document. When two summaries
 * of one document have different SDL, keeping either would check the
 * other's fields against the wrong schema. The document is dropped, and
 * its resolvers go unchecked like a resolver with no schema.
 */
function schemasByDocument(
  summaries: readonly BehavioralSummary[],
): Map<string, string> {
  const byDocument = new Map<string, string>();
  const disputed = new Set<string>();
  for (const summary of summaries) {
    const document = documentOf(summary);
    const sdl = readSchemaSdl(summary);
    if (document === null || sdl === null) {
      continue;
    }
    const seen = byDocument.get(document);
    if (seen !== undefined && seen !== sdl) {
      disputed.add(document);
    }
    byDocument.set(document, sdl);
  }
  for (const document of disputed) {
    byDocument.delete(document);
  }
  return byDocument;
}

/**
 * The document a summary's label points at. Two packages can each have a
 * `src/server.ts`, and the label is measured from the folder the extract
 * ran over, so the package is part of the key.
 */
function documentOf(summary: BehavioralSummary): string | null {
  const label = readSourceDocumentMetadata(summary)?.label;
  return label === undefined
    ? null
    : JSON.stringify([
        summary.location.workspace ?? null,
        placeInRepository(summary, label) ?? label,
      ]);
}
