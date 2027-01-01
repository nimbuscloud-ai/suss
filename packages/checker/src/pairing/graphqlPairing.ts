/**
 * Pairs GraphQL operations with the resolvers that serve their root
 * fields, keyed by (root type, field name). When the resolver's schema
 * is available, the operation's nested selections are checked against
 * it, and a selection the schema does not declare is reported as
 * `boundaryFieldUnknown`.
 *
 * The schema comes from the summary for the schema document, which the
 * resolver points at through the document label both were read under.
 * A reader with no document summary can write the SDL beside the
 * resolver instead. Each SDL text is parsed once and cached, so the
 * pass does not slow down as schemas grow. See this directory's
 * README.
 */

import {
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  Kind,
  type ObjectTypeDefinitionNode,
  type ObjectTypeExtensionNode,
  type OperationDefinitionNode,
  parse,
  type TypeNode,
} from "graphql";

import {
  readGraphqlMetadata,
  readSourceDocumentMetadata,
  summaryIdentifier,
  summaryRef,
} from "@suss/behavioral-ir";
import { bindingIs, boundaryKey, gqlIdentityKey } from "@suss/ir-core";

import { GraphqlServices, readSchemaSdl } from "./graphqlServices.js";
import { servicesOf } from "./pairing.js";

import type {
  BehavioralSummary,
  Finding,
  GraphqlResolverSemantics,
} from "@suss/behavioral-ir";
import type { SummaryPair } from "./pairing.js";

interface OperationDoc {
  operationType: "query" | "mutation" | "subscription";
  /** Root-type name corresponding to operationType (Query/Mutation/Subscription). */
  rootTypeName: string;
  /**
   * Root-level selections, each with its nested selections. Fragment
   * spreads and inline fragments are flattened into the fields they
   * add.
   */
  rootSelections: FieldSelection[];
}

interface FieldSelection {
  name: string;
  nested: FieldSelection[];
  /**
   * The fragment type condition this selection came through, or null
   * for a direct selection on its parent. `... on Dog { bark }` checks
   * `bark` against Dog instead of the field's declared return type.
   */
  onType: string | null;
}

export interface GraphqlPairingResult {
  pairs: SummaryPair[];
  findings: Finding[];
  /** Operations left unpaired because suss could not tell which service their client talks to. */
  unchecked: Array<{ summary: BehavioralSummary; reason: string }>;
  /** Root fields without a resolver in the run that the service may still have. */
  uncheckedFields: UncheckedField[];
}

/** A root field an operation selects that suss found no resolver for, and why that doesn't show it is missing. */
export interface UncheckedField {
  consumer: string;
  name: string;
  /** The root type and the field, as `Query.orders`. */
  field: string;
  reason: string;
}

/** What the run read of the GraphQL services in it. */
interface Provided {
  resolvers: Map<string, BehavioralSummary[]>;
  /** Resolvers whose type or field suss couldn't read. */
  unread: ResolverSummary[];
  /** The summaries a schema is written on. */
  documents: BehavioralSummary[];
}

export function pairGraphqlOperations(
  summaries: BehavioralSummary[],
): GraphqlPairingResult {
  const operations = summaries.filter(isGraphqlOperation);
  if (operations.length === 0) {
    return { pairs: [], findings: [], unchecked: [], uncheckedFields: [] };
  }
  const provided = providedIn(summaries);
  const hasServer = hasGraphqlService(provided);
  const services = servicesInRun(provided);
  const schemas: SchemaLookup = {
    services: new GraphqlServices(summaries),
    parsed: new Map<string, SchemaIndex>(),
  };
  const result: GraphqlPairingResult = {
    pairs: [],
    findings: [],
    unchecked: [],
    uncheckedFields: [],
  };

  for (const operation of operations) {
    const doc = operationDocFor(operation);
    if (doc === null) {
      continue;
    }
    const meta = readGraphqlMetadata(operation);
    const unresolvedFragments = meta?.unresolvedFragments ?? [];
    if (unresolvedFragments.length > 0) {
      result.findings.push(
        ...danglingSpreadFindings(
          operation,
          unresolvedFragments,
          meta?.fragmentRegistry,
          meta?.ambiguousFragments ?? [],
        ),
      );
    }
    if (!hasServer) {
      continue;
    }
    // Pairing with whichever schema shares the field names would check
    // the operation against a service it may never reach.
    const unknownService = unknownServiceReason(meta, services);
    if (unknownService !== null) {
      result.unchecked.push({ summary: operation, reason: unknownService });
      continue;
    }
    pairOneOperation(operation, doc, provided, schemas, result);
  }

  return result;
}

function hasGraphqlService(provided: Provided): boolean {
  return (
    provided.resolvers.size > 0 ||
    provided.unread.length > 0 ||
    provided.documents.length > 0
  );
}

function providedIn(summaries: readonly BehavioralSummary[]): Provided {
  const resolvers = summaries.filter(isGraphqlResolver);
  return {
    resolvers: indexResolvers(resolvers),
    unread: resolvers.filter(
      (one) => boundaryKey(one.identity.boundaryBinding) === null,
    ),
    documents: summaries.filter((one) => readSchemaSdl(one) !== null),
  };
}

/**
 * Why the operation's service cannot be told, or null when it can: the
 * client the call passes stayed open, or the client is bound to a
 * service nothing in this run describes.
 */
function unknownServiceReason(
  meta: ReturnType<typeof readGraphqlMetadata>,
  services: ReadonlySet<string>,
): string | null {
  if (meta?.unresolvedClient !== undefined) {
    return meta.unresolvedClient.pairWithAll === true
      ? null
      : meta.unresolvedClient.reason;
  }
  const bound = meta?.client?.workspace;
  if (bound === undefined || services.has(bound)) {
    return null;
  }
  return `its client is bound to ${bound}, and this run has no description of ${bound}`;
}

/** Every service a client binding in this run can point at. */
function servicesInRun(provided: Provided): Set<string> {
  return new Set(
    [
      ...[...provided.resolvers.values()].flat(),
      ...provided.unread,
      ...provided.documents,
    ].flatMap(serviceNamesOf),
  );
}

/** The workspace of a resolver or a schema, and the schema file it was read from. */
function serviceNamesOf(provider: BehavioralSummary): string[] {
  const document = readSourceDocumentMetadata(provider);
  return [
    provider.location.workspace,
    document?.label,
    document?.service?.workspace,
  ].filter((name): name is string => name !== undefined);
}

function pairOneOperation(
  operation: BehavioralSummary,
  doc: OperationDoc,
  provided: Provided,
  schemas: SchemaLookup,
  { pairs, findings, uncheckedFields }: GraphqlPairingResult,
): void {
  for (const selection of doc.rootSelections) {
    // __typename / __schema / __type are served by the GraphQL runtime
    // itself; no resolver implements them and none needs to (#225).
    if (isMetaField(selection.name)) {
      continue;
    }

    const key = gqlIdentityKey(doc.rootTypeName, selection.name);
    const matchingResolvers = scopeToBoundService(
      operation,
      provided.resolvers.get(key) ?? [],
    );
    if (matchingResolvers.length === 0) {
      const field = { type: doc.rootTypeName, name: selection.name };
      const reason = whyItMayExist(operation, field, provided, schemas);
      if (reason === null) {
        findings.push(
          fieldNotImplementedFinding(operation, doc, selection.name),
        );
      } else {
        uncheckedFields.push({
          consumer: summaryIdentifier(operation),
          name: operation.identity.name,
          field: `${field.type}.${field.name}`,
          reason,
        });
      }
      continue;
    }

    // Two GraphQL services in one repo can declare the same root field,
    // and the key has no endpoint identity to tell them apart (#224).
    const choseService = clientChoosesProviders(operation);
    const { providers, services } = choseService
      ? {
          providers: matchingResolvers,
          services: providerWorkspaces(operation, matchingResolvers),
        }
      : schemas.services.reached(operation, matchingResolvers);
    if (services.length > 1) {
      findings.push(
        ambiguousProviderFinding(
          operation,
          doc,
          selection.name,
          providers,
          services,
        ),
      );
    }
    pairs.push(
      ...providers.map((provider) => ({ provider, consumer: operation, key })),
    );

    const unknownIn = (some: readonly BehavioralSummary[]): Finding[] =>
      unknownFields(operation, doc, selection, some, schemas);
    findings.push(
      ...(services.length > 1 && !choseService
        ? inEveryService(services, providers, schemas, unknownIn)
        : unknownIn(providers)),
    );
  }
}

/** Whether the project's pack options say which services the operation is compared with. */
function clientChoosesProviders(operation: BehavioralSummary): boolean {
  const meta = readGraphqlMetadata(operation);
  return (
    meta?.client?.workspace !== undefined ||
    meta?.unresolvedClient?.pairWithAll === true
  );
}

/**
 * The findings that are right whichever service the operation reaches:
 * the ones every schema gives. There are none when a candidate has no
 * schema of its own and no other package has one that may describe it.
 */
function inEveryService(
  candidates: readonly string[],
  providers: readonly BehavioralSummary[],
  schemas: SchemaLookup,
  unknownIn: (providers: readonly BehavioralSummary[]) => Finding[],
): Finding[] {
  const described = providers.filter(
    (provider) => resolverSchema(provider, schemas) !== null,
  );
  const names = new Set(
    described.map((provider) => schemas.services.nameOf(provider)),
  );
  const shared = [...names].some(
    (name) => name === null || !candidates.includes(name),
  );
  if (!shared && !candidates.every((name) => names.has(name))) {
    return [];
  }

  const [first = [], ...others] = described.map((one) => unknownIn([one]));
  return first.filter(({ description }) =>
    others.every((found) =>
      found.some((finding) => finding.description === description),
    ),
  );
}

/** A selected field that a schema doesn't declare on its type. */
interface UnknownField {
  typeName: string;
  fieldName: string;
}

/**
 * The fields selected below a root field that the providers' schemas
 * don't declare, one finding each. A field that both the provider and the
 * client's own copy lack is reported against the provider.
 */
function unknownFields(
  operation: BehavioralSummary,
  doc: OperationDoc,
  selection: FieldSelection,
  providers: readonly BehavioralSummary[],
  schemas: SchemaLookup,
): Finding[] {
  const findings = new Map<string, Finding>();
  for (const provider of providers) {
    const schema = resolverSchema(provider, schemas);
    if (schema === null) {
      continue;
    }

    const unknown: UnknownField[] = [];
    walkNestedSelections(selection, doc.rootTypeName, schema, unknown);
    const copy = schemas.services.ownCopyOf(operation, provider);
    for (const field of unknown) {
      const key = `${field.typeName}.${field.fieldName}`;
      if (copy === null || !findings.has(key)) {
        findings.set(key, nestedFieldUnknownFinding(operation, field, copy));
      }
    }
  }
  return [...findings.values()];
}

/**
 * Why a root field may exist although no resolver for it was read, or
 * null when nothing says it does. A server accepts what its schema
 * declares, whatever suss read of the resolvers. With no schema to ask,
 * the field may be any of the resolvers suss couldn't read.
 */
function whyItMayExist(
  operation: BehavioralSummary,
  field: { type: string; name: string },
  provided: Provided,
  schemas: SchemaLookup,
): string | null {
  const declaring = scopeToBoundService(operation, provided.documents).find(
    (document) =>
      resolverSchema(document, schemas)
        ?.objectTypes.get(field.type)
        ?.fields.has(field.name),
  );
  if (declaring !== undefined) {
    const label =
      readSourceDocumentMetadata(declaring)?.label ?? declaring.location.file;
    return `the schema in ${label} declares it, but suss didn't find its resolver`;
  }

  const unread = scopeToBoundService(operation, provided.unread).find(
    (resolver) => {
      const { typeName, fieldName } =
        resolver.identity.boundaryBinding.semantics;
      return (
        fieldName === "" &&
        (typeName === null || typeName === field.type) &&
        resolverSchema(resolver, schemas) === null
      );
    },
  );
  if (unread === undefined) {
    return null;
  }

  const { file, range } = unread.location;
  const { typeName } = unread.identity.boundaryBinding.semantics;
  const which = typeName === null ? "resolvers" : `${typeName} resolvers`;
  return `suss couldn't read all the ${which} at ${file}:${range.start}, and this may be one of them`;
}

/**
 * Look up the return type of `parentTypeName.<selection.name>` in the
 * provider's SDL, through any list or non-null wrapper, and walk each
 * nested selection. A selection that is not a field on that type is
 * reported. The walk stops at a scalar, enum or union, because only
 * object and interface types are indexed.
 */
function walkNestedSelections(
  selection: FieldSelection,
  parentTypeName: string,
  schema: SchemaIndex,
  unknown: UnknownField[],
): void {
  const parentType = schema.objectTypes.get(parentTypeName);
  if (parentType === undefined) {
    return;
  }
  const fieldType = parentType.fields.get(selection.name);
  if (fieldType === undefined) {
    return;
  }
  const returnTypeName = unwrapToNamedType(fieldType);
  for (const child of selection.nested) {
    // __typename exists on every composite type; the runtime serves
    // it without a schema declaration (#225).
    if (isMetaField(child.name)) {
      continue;
    }

    // A child from a fragment checks against the fragment's type
    // condition rather than the field's declared return type.
    const childParentName = child.onType ?? returnTypeName;
    const childParent = schema.objectTypes.get(childParentName);
    if (childParent === undefined) {
      // A scalar, enum, union or unknown type has no fields indexed.
      continue;
    }

    if (!childParent.fields.has(child.name)) {
      unknown.push({ typeName: childParentName, fieldName: child.name });
      continue;
    }

    if (child.nested.length > 0) {
      walkNestedSelections(child, childParentName, schema, unknown);
    }
  }
}

/** GraphQL introspection fields: __typename, __schema, __type. */
function isMetaField(name: string): boolean {
  return name.startsWith("__");
}

function isGraphqlOperation(summary: BehavioralSummary): boolean {
  return bindingIs(summary.identity.boundaryBinding, "graphql-operation");
}

type ResolverSummary = BehavioralSummary & {
  identity: { boundaryBinding: { semantics: GraphqlResolverSemantics } };
};

function isGraphqlResolver(
  summary: BehavioralSummary,
): summary is ResolverSummary {
  return bindingIs(summary.identity.boundaryBinding, "graphql-resolver");
}

function indexResolvers(
  resolvers: readonly ResolverSummary[],
): Map<string, BehavioralSummary[]> {
  const index = new Map<string, BehavioralSummary[]>();
  for (const summary of resolvers) {
    // `boundaryKey` gives null for a `@Resolver()` class with no type
    // argument, so it is never indexed under "null.fieldName" (#162).
    const key = boundaryKey(summary.identity.boundaryBinding);
    if (key === null) {
      continue;
    }
    const bucket = index.get(key);
    if (bucket === undefined) {
      index.set(key, [summary]);
    } else {
      bucket.push(summary);
    }
  }
  return index;
}

function operationDocFor(summary: BehavioralSummary): OperationDoc | null {
  const binding = summary.identity.boundaryBinding;
  if (binding?.semantics.name !== "graphql-operation") {
    return null;
  }
  const documentText = readOperationDocument(summary);
  if (documentText === null) {
    return null;
  }
  return parseOperationDoc(binding.semantics.operationType, documentText);
}

function readOperationDocument(summary: BehavioralSummary): string | null {
  return readGraphqlMetadata(summary)?.document ?? null;
}

function parseOperationDoc(
  bindingOperationType: "query" | "mutation" | "subscription",
  documentText: string,
): OperationDoc | null {
  const parsed = parseFirstOperation(documentText);
  if (parsed === null) {
    return null;
  }
  const { definition, fragments } = parsed;
  const operationType =
    definition.operation === "query" ||
    definition.operation === "mutation" ||
    definition.operation === "subscription"
      ? definition.operation
      : bindingOperationType;
  return {
    operationType,
    rootTypeName: rootTypeNameFor(operationType),
    rootSelections: fieldSelectionsFrom(
      definition.selectionSet.selections,
      fragments,
      null,
      new Set(),
    ),
  };
}

interface ParsedOperation {
  definition: OperationDefinitionNode;
  /** Fragment definitions in the same document, by fragment name. */
  fragments: Map<string, FragmentDefinitionNode>;
}

function parseFirstOperation(documentText: string): ParsedOperation | null {
  try {
    const doc = parse(documentText);
    let definition: OperationDefinitionNode | null = null;
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const def of doc.definitions) {
      if (def.kind === Kind.OPERATION_DEFINITION && definition === null) {
        definition = def;
      }
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        fragments.set(def.name.value, def);
      }
    }
    return definition === null ? null : { definition, fragments };
  } catch {
    return null;
  }
}

function rootTypeNameFor(
  operationType: "query" | "mutation" | "subscription",
): string {
  if (operationType === "mutation") {
    return "Mutation";
  }
  if (operationType === "subscription") {
    return "Subscription";
  }
  return "Query";
}

/**
 * Flatten a selection set to fields, following fragments. A spread
 * pulls in its definition's fields, an inline fragment its own, and
 * either kind stamps its type condition on the fields it contributes
 * so the nested walk checks them against the right type (#225). The
 * `expanding` set stops a spread cycle, which the spec forbids but a
 * malformed document can contain.
 */
function fieldSelectionsFrom(
  selections: OperationDefinitionNode["selectionSet"]["selections"],
  fragments: Map<string, FragmentDefinitionNode>,
  onType: string | null,
  expanding: ReadonlySet<string>,
): FieldSelection[] {
  const out: FieldSelection[] = [];
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      const field = selection as FieldNode;
      const nested = field.selectionSet
        ? fieldSelectionsFrom(
            field.selectionSet.selections,
            fragments,
            null,
            expanding,
          )
        : [];
      out.push({ name: field.name.value, nested, onType });
      continue;
    }

    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const condition = selection.typeCondition?.name.value ?? onType;
      out.push(
        ...fieldSelectionsFrom(
          selection.selectionSet.selections,
          fragments,
          condition,
          expanding,
        ),
      );
      continue;
    }

    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const name = selection.name.value;
      const definition = fragments.get(name);
      if (definition === undefined || expanding.has(name)) {
        continue;
      }
      out.push(
        ...fieldSelectionsFrom(
          definition.selectionSet.selections,
          fragments,
          definition.typeCondition.name.value,
          new Set([...expanding, name]),
        ),
      );
    }
  }
  return out;
}

interface SchemaIndex {
  /** typeName → { fieldName → TypeNode (raw return type) }. */
  objectTypes: Map<string, { fields: Map<string, TypeNode> }>;
}

interface SchemaLookup {
  services: GraphqlServices;
  /** Parsed and indexed SDL, keyed by its text. */
  parsed: Map<string, SchemaIndex>;
}

/** The parsed schema behind a resolver, or null when the run has none. */
function resolverSchema(
  resolver: BehavioralSummary,
  schemas: SchemaLookup,
): SchemaIndex | null {
  const sdl = schemas.services.schemaOf(resolver);
  if (sdl === null) {
    return null;
  }
  const cached = schemas.parsed.get(sdl);
  if (cached !== undefined) {
    return cached;
  }
  const index = buildSchemaIndex(sdl);
  if (index !== null) {
    schemas.parsed.set(sdl, index);
  }
  return index;
}

function buildSchemaIndex(sdl: string): SchemaIndex | null {
  const doc = safeParse(sdl);
  if (doc === null) {
    return null;
  }
  return indexDocument(doc);
}

function safeParse(sdl: string): DocumentNode | null {
  try {
    return parse(sdl);
  } catch {
    return null;
  }
}

function indexDocument(doc: DocumentNode): SchemaIndex {
  const objectTypes = new Map<string, { fields: Map<string, TypeNode> }>();
  for (const def of doc.definitions) {
    if (
      def.kind !== Kind.OBJECT_TYPE_DEFINITION &&
      def.kind !== Kind.OBJECT_TYPE_EXTENSION &&
      def.kind !== Kind.INTERFACE_TYPE_DEFINITION &&
      // A schema splits an interface the same way it splits a type, so
      // wherever an interface counts, so does an extension of one.
      def.kind !== Kind.INTERFACE_TYPE_EXTENSION
    ) {
      continue;
    }
    const typed = def as ObjectTypeDefinitionNode | ObjectTypeExtensionNode;
    const typeName = typed.name.value;
    const existing = objectTypes.get(typeName);
    const fields = existing?.fields ?? new Map<string, TypeNode>();
    for (const field of typed.fields ?? []) {
      fields.set(field.name.value, field.type);
    }
    objectTypes.set(typeName, { fields });
  }
  return { objectTypes };
}

function unwrapToNamedType(node: TypeNode): string {
  if (node.kind === Kind.NON_NULL_TYPE || node.kind === Kind.LIST_TYPE) {
    return unwrapToNamedType(node.type);
  }
  return node.name.value;
}

function fieldNotImplementedFinding(
  operation: BehavioralSummary,
  doc: OperationDoc,
  fieldName: string,
): Finding {
  const binding = operation.identity.boundaryBinding;
  if (binding === null) {
    throw new Error("expected graphql-operation boundary binding");
  }
  const sideSummary = summaryRef(operation);
  return {
    kind: "boundaryFieldUnknown",
    aspect: "read",
    boundary: binding,
    // No resolver exists to point at, so the provider side is a
    // placeholder that gives the root type and field.
    provider: {
      summary: `${doc.rootTypeName}.${fieldName} (unresolved)`,
      location: operation.location,
    },
    consumer: {
      summary: sideSummary,
      location: operation.location,
    },
    description: `GraphQL operation "${operation.identity.name}" selects root field "${doc.rootTypeName}.${fieldName}" but there is no provider summary that implements it.`,
    severity: "warning",
  };
}

/**
 * Keep only the resolvers or schemas of the service the operation's client
 * is bound to, when a per-project config bound one. An unbound consumer
 * keeps every match, ambiguity warning included. A bound service that
 * declares nothing at this key does not serve the field, since the run
 * describes that service; an operation bound to a service the run does
 * not describe never gets this far.
 */
function scopeToBoundService<Provider extends BehavioralSummary>(
  operation: BehavioralSummary,
  providers: Provider[],
): Provider[] {
  const workspace = readGraphqlMetadata(operation)?.client?.workspace;
  if (workspace === undefined) {
    return providers;
  }

  return providers.filter((provider) =>
    serviceNamesOf(provider).includes(workspace),
  );
}

/**
 * The distinct workspaces the matched resolvers came from. A resolver
 * without a workspace is a schema document or a single-project run, and
 * REST pairing does not count either one as a rival service, so this
 * does not either. The exception is an operation the project asked to
 * pair with every match although its client goes to one of several
 * endpoints: there each schema file counts as a service of its own.
 */
function providerWorkspaces(
  operation: BehavioralSummary,
  resolvers: BehavioralSummary[],
): string[] {
  if (readGraphqlMetadata(operation)?.unresolvedClient?.pairWithAll !== true) {
    return servicesOf(resolvers);
  }
  const named = resolvers.flatMap((resolver) => {
    const name =
      resolver.location.workspace ??
      readSourceDocumentMetadata(resolver)?.label;
    return name === undefined ? [] : [name];
  });
  return [...new Set(named)].sort();
}

function ambiguousProviderFinding(
  operation: BehavioralSummary,
  doc: OperationDoc,
  fieldName: string,
  resolvers: BehavioralSummary[],
  workspaces: string[],
): Finding {
  const binding = operation.identity.boundaryBinding;
  if (binding === null) {
    throw new Error("expected graphql-operation boundary binding");
  }
  const named = workspaces.map((w) => (w === "" ? "(unnamed)" : w));
  return {
    kind: "ambiguousProvider",
    boundary: binding,
    provider: {
      summary: summaryRef(resolvers[0] as BehavioralSummary),
      location: (resolvers[0] as BehavioralSummary).location,
    },
    consumer: {
      summary: summaryRef(operation),
      location: operation.location,
    },
    description: `GraphQL operation "${operation.identity.name}" selects "${doc.rootTypeName}.${fieldName}", which ${resolvers.length} resolvers implement across ${workspaces.length} services (${named.join(", ")}). The pairing key has no endpoint identity, so this operation pairs with all of them and some of those pairs are wrong.`,
    severity: "warning",
  };
}

/**
 * Which finding a dangling spread gets depends on the fragment
 * registry, the one runtime mechanism that can still supply the
 * definition. When the adapter read every client construction and none
 * installs a registry ("absent"), the document that reaches the call
 * site throws `Unknown fragment` the moment the query runs, and that
 * outcome is the error finding. Any other value keeps the info
 * finding: "configured" means the registry can fill the spread in,
 * and "unknown" (or no value, on an older artifact) means a client
 * construction could not be read, so the throw cannot be claimed.
 */
function danglingSpreadFindings(
  operation: BehavioralSummary,
  fragmentNames: string[],
  registry: "configured" | "absent" | "unknown" | undefined,
  ambiguous: string[],
): Finding[] {
  if (registry !== "absent") {
    return [unresolvedFragmentsFinding(operation, fragmentNames, ambiguous)];
  }
  // A name the project defines twice is defined, so the query does not
  // throw on it. The reader could not tell which body the build uses,
  // so that name gets the info finding.
  const clashing = fragmentNames.filter((name) => ambiguous.includes(name));
  const missing = fragmentNames.filter((name) => !ambiguous.includes(name));
  return [
    ...(missing.length > 0 ? [unknownFragmentFinding(operation, missing)] : []),
    ...(clashing.length > 0
      ? [unresolvedFragmentsFinding(operation, clashing, clashing)]
      : []),
  ];
}

/**
 * The error form: the shipped document is the one with the spread and
 * nothing at run time supplies the definition, so the operation fails
 * whenever it runs. The description quotes the message Apollo throws.
 */
function unknownFragmentFinding(
  operation: BehavioralSummary,
  fragmentNames: string[],
): Finding {
  const binding = operation.identity.boundaryBinding;
  if (binding === null) {
    throw new Error("expected graphql-operation boundary binding");
  }
  const spreads = fragmentNames.map((name) => `"...${name}"`).join(", ");
  const thrown = fragmentNames[0] as string;
  return {
    kind: "graphqlUnknownFragment",
    boundary: binding,
    provider: {
      summary: `${fragmentNames.join(", ")} (undefined fragments)`,
      location: operation.location,
    },
    consumer: {
      summary: summaryRef(operation),
      location: operation.location,
    },
    description: `GraphQL operation "${operation.identity.name}" ships a document spreading ${spreads} without a definition, and there is no fragment registry configured, so the query throws \`Unknown fragment: ${thrown}\` when it runs.`,
    severity: "error",
  };
}

/**
 * The document reader marked this operation partial: these spreads had
 * no definition it could find, so the fields selected through them were
 * never walked. Without this finding a partial pass would look like a
 * checked one.
 */
function unresolvedFragmentsFinding(
  operation: BehavioralSummary,
  fragmentNames: string[],
  ambiguous: string[],
): Finding {
  const binding = operation.identity.boundaryBinding;
  if (binding === null) {
    throw new Error("expected graphql-operation boundary binding");
  }
  const spreads = fragmentNames.map((name) => `"...${name}"`).join(", ");
  const defeated = whyNoDefinition(fragmentNames, ambiguous);
  return {
    kind: "lowConfidence",
    boundary: binding,
    provider: {
      summary: `${fragmentNames.join(", ")} (unresolved fragments)`,
      location: operation.location,
    },
    consumer: {
      summary: summaryRef(operation),
      location: operation.location,
    },
    description: `GraphQL operation "${operation.identity.name}" spreads ${spreads} but ${defeated}, so the fields selected through it were not checked.`,
    severity: "info",
  };
}

/**
 * What stopped the definition getting into the document. A name the
 * project defines twice with different bodies is a different problem
 * from a name nothing defines: the reader found the fragment and could
 * not say which of the two the build picks.
 */
function whyNoDefinition(fragmentNames: string[], ambiguous: string[]): string {
  const clashing = fragmentNames.filter((name) => ambiguous.includes(name));
  if (clashing.length === 0) {
    return "suss didn't find a fragment definition with that name";
  }
  const named = clashing.map((name) => `"...${name}"`).join(", ");
  const verb = clashing.length === 1 ? "is" : "are";
  const clash = `${named} ${verb} defined more than once in the project, with different bodies`;
  const missing = fragmentNames.filter((name) => !ambiguous.includes(name));
  if (missing.length === 0) {
    return clash;
  }
  const rest = missing.map((name) => `"...${name}"`).join(", ");
  return `${clash}, and suss didn't find a definition of ${rest}`;
}

/** `copy` is the schema file in the client's own package, when that is the schema without the field. */
function nestedFieldUnknownFinding(
  operation: BehavioralSummary,
  { typeName, fieldName }: UnknownField,
  copy: string | null,
): Finding {
  const binding = operation.identity.boundaryBinding;
  if (binding === null) {
    throw new Error("expected graphql-operation boundary binding");
  }
  const sideSummary = summaryRef(operation);
  const why =
    copy === null
      ? `the provider's schema doesn't declare that field on "${typeName}". The selection is probably left over from before a schema change.`
      : `${copy}, the schema in the client's own package, doesn't declare that field on "${typeName}". Either that file is out of date, or the selection is left over from before a schema change.`;
  return {
    kind: "boundaryFieldUnknown",
    aspect: "read",
    boundary: binding,
    provider: {
      summary: `${typeName}.${fieldName} (undeclared)`,
      location: operation.location,
    },
    consumer: {
      summary: sideSummary,
      location: operation.location,
    },
    description: `GraphQL operation "${operation.identity.name}" selects "${typeName}.${fieldName}" but ${why}`,
    // The schema is in the run and does not declare the field, so the
    // server rejects every operation using this selection at validation.
    severity: "error",
    missing: "nothing",
  };
}
