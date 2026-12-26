/**
 * Turns a copy's summaries into rows. Every column comes from a field of
 * the summary format, or from a reader the suss packages export for that
 * field, so one column means the same thing in every language. The
 * README says what each column means and where it comes from.
 *
 * The mismatch client is a second copy of the client that reads a field
 * the server never sends. Its summaries are left out of every row except
 * the findings, which say which copy of the client they came from.
 */

import path from "node:path";

import {
  type DocumentNode,
  type FragmentDefinitionNode,
  Kind,
  parse,
  type SelectionSetNode,
} from "graphql";

import {
  BOUNDARY_ROLE,
  boundaryInputReads,
  readGraphqlMetadata,
  readHttpMetadata,
  readRequestSpellingMetadata,
  readWrapperMetadata,
  refEndsInMember,
  statusMembersOf,
  summaryRef,
} from "@suss/behavioral-ir";
import { summaryWithDefinitionsInlined } from "@suss/checker";
import { normalizePath } from "@suss/ir-core";

import { sortedSet } from "./rows.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Effect,
  Finding,
  FindingSide,
  Predicate,
  StatusMembers,
  Transition,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";
import type {
  AskRow,
  BodyRow,
  ClientRow,
  ConformanceRow,
  EnvRow,
  FindingRow,
  OperationRow,
  ResolverOutcome,
  ResolverRow,
  RouteRow,
  SendRow,
  Status,
  StoreRow,
  WorkerRow,
} from "./rows.js";
import type { AskJson } from "./suss.js";

/** Whether a summary is in the mismatch client, by the file it came from. */
export function inMismatchClient(file: string): boolean {
  return file.split("/").some((segment) => /mismatch/i.test(segment));
}

interface RestRoute {
  method: string;
  path: string;
  /** What the copy calls each path parameter, which differs from one copy to the next. */
  parameters: ReadonlySet<string>;
}

const PATH_PARAMETER = /\{([^}?+*]+)[?+*]?\}/g;

function restRouteOf(
  binding: BoundaryBinding | null | undefined,
): RestRoute | null {
  if (binding?.semantics.name !== "rest") {
    return null;
  }

  const { method, path } = binding.semantics;
  if (
    method === undefined ||
    method === null ||
    path === undefined ||
    path === null
  ) {
    return null;
  }

  const normalized = normalizePath(path, { lowercase: false });
  return {
    method,
    path: normalized.replace(PATH_PARAMETER, "{}"),
    parameters: new Set(
      [...normalized.matchAll(PATH_PARAMETER)].map((match) => match[1] ?? ""),
    ),
  };
}

/** `create_order`, `CreateOrder` and `OrdersClient#create_order` are all `createOrder`. */
export function unitName(name: string): string {
  const bare = name.split(/[#.:]/).at(-1) ?? name;
  const camel = bare.replace(/_+([a-zA-Z0-9])/g, (_, next: string) =>
    next.toUpperCase(),
  );
  return camel.charAt(0).toLowerCase() + camel.slice(1);
}

function topLevelFields(shape: TypeShape | null | undefined): string[] | null {
  if (shape?.type !== "record") {
    return null;
  }

  return Object.keys(shape.properties);
}

function statusOf(transition: Transition): Status | null {
  if (transition.output.type !== "response") {
    return null;
  }

  const code = transition.output.statusCode;
  if (code?.type === "literal" && typeof code.value === "number") {
    return code.value;
  }

  return "unread";
}

function isOptional(shape: TypeShape): boolean {
  return (
    shape.type === "union" &&
    shape.variants.some((variant) => variant.type === "undefined")
  );
}

/**
 * The fields the declared type of the body parameter requires. The pack
 * says which parameter the body arrives in. FastAPI types it with the
 * model it checks the body against, and Express and Rails hand the
 * handler a request with no declared body, so their list is empty.
 */
function bodyRequired(summary: BehavioralSummary): string[] {
  const body = readRequestSpellingMetadata(summary)?.body;
  const [first, ...rest] = body?.path ?? [];
  if (first === undefined) {
    return [];
  }

  const spelledOut = summaryWithDefinitionsInlined(summary);
  const input = spelledOut.inputs.find(
    (one) =>
      one.type === "parameter" && (one.role === first || one.name === first),
  );
  const shape = shapeAt(input?.type === "parameter" ? input.shape : null, rest);
  if (shape?.type !== "record") {
    return [];
  }

  return Object.entries(shape.properties)
    .filter(([, field]) => !isOptional(field))
    .map(([name]) => name);
}

function shapeAt(
  shape: TypeShape | null | undefined,
  path: readonly string[],
): TypeShape | null {
  const [first, ...rest] = path;
  if (first === undefined || shape === null || shape === undefined) {
    return shape ?? null;
  }

  return shape.type === "record"
    ? shapeAt(shape.properties[first], rest)
    : null;
}

/**
 * The fields read off each part of the request. A read of a path
 * parameter is left out, because each copy calls its parameter by its
 * own name and the path already says where the parameter is.
 */
function requestRead(
  summary: BehavioralSummary,
  route: RestRoute,
): Record<string, string[]> {
  const binding = summary.identity.boundaryBinding;
  const reads =
    binding === null || binding === undefined
      ? null
      : boundaryInputReads(summary, binding);
  const byPart: Record<string, string[]> = {};
  for (const [part, field] of reads?.read === true ? reads.reads.paths : []) {
    if (
      part === undefined ||
      field === undefined ||
      route.parameters.has(field)
    ) {
      continue;
    }

    byPart[part] = sortedSet([...(byPart[part] ?? []), field]);
  }
  return byPart;
}

function routeRow(summary: BehavioralSummary, route: RestRoute): RouteRow {
  const responds: Record<string, string[]> = {};
  const statuses: Status[] = [];
  for (const transition of summary.transitions) {
    const status = statusOf(transition);
    if (status === null) {
      continue;
    }

    statuses.push(status);
    const fields =
      transition.output.type === "response"
        ? topLevelFields(transition.output.body)
        : null;
    if (fields !== null) {
      responds[String(status)] = sortedSet([
        ...(responds[String(status)] ?? []),
        ...fields,
      ]);
    }
  }

  return {
    kind: "route",
    method: route.method,
    path: route.path,
    statuses: sortedSet(statuses),
    bodyRequired: sortedSet(bodyRequired(summary)),
    requestRead: requestRead(summary, route),
    responds,
  };
}

type ValueWords = {
  [K in TypeShape["type"]]: (
    shape: Extract<TypeShape, { type: K }>,
  ) => string[];
};

/** A `ref` is "unread", since it says which type the value has and not what the value is. */
const VALUE_WORDS: ValueWords = {
  literal: (shape) => [JSON.stringify(shape.value)],
  null: () => ["null"],
  undefined: () => ["undefined"],
  text: () => ["text"],
  integer: () => ["number"],
  number: () => ["number"],
  boolean: () => ["boolean"],
  record: () => ["record"],
  dictionary: () => ["record"],
  array: () => ["list"],
  ref: () => ["unread"],
  unknown: () => ["unread"],
  union: (shape) => shape.variants.flatMap(valueWords),
};

/** What a value of this shape can be, in words that do not depend on the language. */
export function valueWords(shape: TypeShape): string[] {
  return (VALUE_WORDS[shape.type] as (shape: TypeShape) => string[])(shape);
}

/** One row per top-level field of the route's responses, with what the field can be over all of them. */
function bodyRowsOf(summary: BehavioralSummary, route: RestRoute): BodyRow[] {
  const byField = new Map<string, string[]>();
  for (const { output } of summary.transitions) {
    if (output.type !== "response" || output.body?.type !== "record") {
      continue;
    }

    for (const [field, shape] of Object.entries(output.body.properties)) {
      byField.set(
        field,
        sortedSet([...(byField.get(field) ?? []), ...valueWords(shape)]),
      );
    }
  }
  return [...byField].map(([field, values]) => ({
    kind: "body",
    method: route.method,
    path: route.path,
    field,
    values,
  }));
}

/** What every field of the copy's responses can be, from every handler outside the mismatch client. */
export function bodyRows(summaries: readonly BehavioralSummary[]): BodyRow[] {
  return summaries.flatMap((summary) => {
    const route = restRouteOf(summary.identity.boundaryBinding);
    return route === null ||
      summary.kind !== "handler" ||
      inMismatchClient(summary.location.file)
      ? []
      : bodyRowsOf(summary, route);
  });
}

/** `passed` leaves out the statuses a condition rules out. */
type StatusTests = "every" | "passed";

/** The statuses a condition compares the response's status with. */
function statusesTested(
  predicate: Predicate,
  members: StatusMembers,
  tests: StatusTests = "every",
): number[] {
  if (predicate.type === "negation") {
    return tests === "every" ? statusesTested(predicate.operand, members) : [];
  }

  if (predicate.type === "compound") {
    return predicate.operands.flatMap((one) =>
      statusesTested(one, members, tests),
    );
  }

  const comparisons = tests === "every" ? ["eq", "neq"] : ["eq"];
  if (predicate.type !== "comparison" || !comparisons.includes(predicate.op)) {
    return [];
  }

  const sides: Array<[ValueRef, ValueRef]> = [
    [predicate.left, predicate.right],
    [predicate.right, predicate.left],
  ];
  return sides.flatMap(([ref, other]) =>
    other.type === "literal" &&
    typeof other.value === "number" &&
    refEndsInMember(ref, members)
      ? [other.value]
      : [],
  );
}

/** The fields a client reads off the response body, past the accessor its library hands the body through. */
function bodyFieldsRead(
  summary: BehavioralSummary,
  transition: Transition,
): string[] {
  const read = transition.expectedInput;
  if (read?.type !== "record") {
    return [];
  }

  const accessors = statusMembersOf(readHttpMetadata(summary) ?? {}).body;
  return [...accessors].flatMap(
    (accessor) => topLevelFields(read.properties[accessor]) ?? [],
  );
}

function clientRow(summary: BehavioralSummary, route: RestRoute): ClientRow {
  const members = statusMembersOf(readHttpMetadata(summary) ?? {});
  const branch = summary.bindingFrom?.when ?? [];
  return {
    kind: "client",
    unit: unitName(summary.identity.name),
    method: route.method,
    path: route.path,
    handles: sortedSet(
      summary.transitions.flatMap((transition) =>
        transition.conditions.flatMap((one) => statusesTested(one, members)),
      ),
    ),
    reads: sortedSet(
      summary.transitions.flatMap((transition) =>
        bodyFieldsRead(summary, transition),
      ),
    ),
    when: branch.length > 0 ? "branch" : "always",
  };
}

function effectsOf(summary: BehavioralSummary): Effect[] {
  return summary.transitions.flatMap((transition) => transition.effects);
}

function storeRows(summary: BehavioralSummary): StoreRow[] {
  return effectsOf(summary).flatMap((effect): StoreRow[] => {
    if (
      effect.type !== "interaction" ||
      effect.interaction.class !== "storage-access" ||
      effect.binding.semantics.name !== "storage"
    ) {
      return [];
    }

    return [
      {
        kind: "store",
        system: effect.binding.semantics.storageSystem ?? "unread",
        table: effect.binding.semantics.container ?? "unread",
        access: effect.interaction.kind,
        columns: sortedSet(effect.interaction.fields),
      },
    ];
  });
}

function envRows(summary: BehavioralSummary): EnvRow[] {
  return effectsOf(summary).flatMap((effect): EnvRow[] => {
    if (
      effect.type !== "interaction" ||
      effect.interaction.class !== "config-read" ||
      effect.interaction.name === null
    ) {
      return [];
    }

    const { name, defaulted } = effect.interaction;
    const fallback = effect.interaction.default;
    return [
      {
        kind: "env",
        name,
        read: defaulted ? "defaulted" : "required",
        ...(fallback === undefined ? {} : { default: fallback }),
      },
    ];
  });
}

/** One row per key, with the columns of rows that share a key put together. */
function merged<T extends ConformanceRow>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  merge: (a: T, b: T) => T,
): T[] {
  const byKey = new Map<string, T>();
  for (const row of rows) {
    const key = keyOf(row);
    const earlier = byKey.get(key);
    byKey.set(key, earlier === undefined ? row : merge(earlier, row));
  }
  return [...byKey.values()];
}

/** The route, client, store and environment rows of the copy, from every summary outside the mismatch client. */
export function summaryRows(
  summaries: readonly BehavioralSummary[],
): ConformanceRow[] {
  const own = summaries.filter(
    (summary) => !inMismatchClient(summary.location.file),
  );
  const rows: ConformanceRow[] = [];
  for (const summary of own) {
    const route = restRouteOf(summary.identity.boundaryBinding);
    if (route !== null && summary.kind === "handler") {
      rows.push(routeRow(summary, route));
    }

    if (route !== null && summary.kind === "client") {
      rows.push(clientRow(summary, route));
    }
  }

  const stores = merged(
    own.flatMap(storeRows),
    (row) => `${row.system}:${row.table}:${row.access}`,
    (a, b) => ({ ...a, columns: sortedSet([...a.columns, ...b.columns]) }),
  );
  const envs = merged(
    own.flatMap(envRows),
    (row) => row.name,
    (a, b) => (a.read === "required" ? a : b),
  );
  return [...rows, ...stores, ...envs];
}

/** A page's summary says what it renders. The framework sends that with 200. */
function rendersPage(summary: BehavioralSummary): boolean {
  return summary.transitions.some((one) => one.output.type === "render");
}

/** What the libraries in front of a route may send, besides the statuses it has. */
function librariesMayAlso(
  summary: BehavioralSummary,
  statuses: readonly Status[],
): Pick<RouteRow, "mayAlso"> {
  const applied = readWrapperMetadata(summary)?.applied ?? [];
  const mayAlso = applied
    .flatMap(({ library }) => library?.mayAlso?.statuses ?? [])
    .filter((status) => !statuses.includes(status));
  return mayAlso.length === 0 ? {} : { mayAlso: sortedSet(mayAlso) };
}

/**
 * The routes suss read, with the columns a framework's own responses
 * give. The units on one route, such as a page and its loader, share a row.
 */
export function servedRows(
  summaries: readonly BehavioralSummary[],
  { withMayAlso = false }: { readonly withMayAlso?: boolean } = {},
): RouteRow[] {
  const rows = summaries.flatMap((summary): RouteRow[] => {
    const route = restRouteOf(summary.identity.boundaryBinding);
    if (
      route === null ||
      summary.kind === "middleware" ||
      BOUNDARY_ROLE[summary.kind] !== "provider"
    ) {
      return [];
    }

    const { kind, method, path, statuses } = routeRow(summary, route);
    return [
      {
        kind,
        method,
        path,
        statuses: rendersPage(summary)
          ? sortedSet([...statuses, 200])
          : statuses,
        ...(withMayAlso ? librariesMayAlso(summary, statuses) : {}),
      },
    ];
  });
  return merged(
    rows,
    (row) => `${row.method} ${row.path}`,
    (a, b) => ({ ...a, statuses: sortedSet([...a.statuses, ...b.statuses]) }),
  );
}

/** The method and path of every client call suss read. */
export function clientCalls(
  summaries: readonly BehavioralSummary[],
): Array<{ method: string; path: string }> {
  return summaries.flatMap((summary) => {
    const route = restRouteOf(summary.identity.boundaryBinding);
    return route === null || summary.kind !== "client"
      ? []
      : [{ method: route.method, path: route.path }];
  });
}

const ROOT_GRAPHQL_TYPES = new Set(["Query", "Mutation", "Subscription"]);

/**
 * graphql-ruby declares object types in Ruby classes, so every `field` call
 * produces a resolver summary even when no method backs it and graphql-ruby
 * reads the attribute off the parent value. Those have no transitions and
 * carry the extractor's absent-body reason.
 */
function isPassiveObjectField(
  summary: BehavioralSummary,
  typeName: string | null,
): boolean {
  return (
    typeName !== null &&
    !ROOT_GRAPHQL_TYPES.has(typeName) &&
    summary.transitions.length === 0 &&
    summary.confidence.reason === "it is a declaration without a body to read"
  );
}

function resolverArgs(summary: BehavioralSummary): string[] {
  const contract = readGraphqlMetadata(summary)?.declaredContract;
  if (contract !== undefined) {
    return sortedSet(contract.args.map((arg) => arg.name));
  }

  const spelledOut = summaryWithDefinitionsInlined(summary);
  return sortedSet(
    spelledOut.inputs.flatMap((input) =>
      input.type === "parameter" &&
      input.role === "args" &&
      input.shape?.type === "record"
        ? Object.keys(input.shape.properties)
        : [],
    ),
  );
}

function shapeOutcomes(shape: TypeShape | null): ResolverOutcome[] {
  if (shape === null || shape.type === "null" || shape.type === "undefined") {
    return ["null"];
  }

  if (shape.type === "unknown") {
    return ["unread"];
  }

  if (shape.type === "union") {
    return shape.variants.flatMap(shapeOutcomes);
  }

  return ["value"];
}

function resolverOutcomes(summary: BehavioralSummary): ResolverOutcome[] {
  const spelledOut = summaryWithDefinitionsInlined(summary);
  return sortedSet(
    spelledOut.transitions.flatMap((transition): ResolverOutcome[] => {
      if (transition.output.type === "throw") {
        return readWrapperMetadata(transition)?.caught === true
          ? []
          : ["error"];
      }

      if (transition.output.type === "return") {
        return shapeOutcomes(transition.output.value);
      }

      return [];
    }),
  );
}

function resolverErrors(summary: BehavioralSummary): string[] {
  const spelledOut = summaryWithDefinitionsInlined(summary);
  return sortedSet(
    spelledOut.transitions.flatMap((transition): string[] => {
      if (
        transition.output.type !== "throw" ||
        readWrapperMetadata(transition)?.caught === true
      ) {
        return [];
      }

      return [transition.output.message ?? "unread"];
    }),
  );
}

function shapeTypes(shape: TypeShape | null): string[] {
  if (shape === null) {
    return [];
  }

  if (shape.type === "ref") {
    return [shape.name];
  }

  if (shape.type === "record") {
    const tag = shape.properties.__typename;
    if (tag?.type === "literal" && typeof tag.value === "string") {
      return [tag.value];
    }
    return [];
  }

  if (shape.type === "union") {
    return shape.variants.flatMap(shapeTypes);
  }

  return [];
}

function resolverTypes(summary: BehavioralSummary): string[] {
  const spelledOut = summaryWithDefinitionsInlined(summary);
  return sortedSet(
    spelledOut.transitions.flatMap((transition): string[] =>
      transition.output.type === "return"
        ? shapeTypes(transition.output.value)
        : [],
    ),
  );
}

/** The GraphQL resolvers suss read, with their arguments, outcomes, and error messages. */
export function resolverRows(
  summaries: readonly BehavioralSummary[],
): ResolverRow[] {
  const rows = summaries.flatMap((summary): ResolverRow[] => {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (
      summary.kind !== "resolver" ||
      semantics?.name !== "graphql-resolver" ||
      isPassiveObjectField(summary, semantics.typeName)
    ) {
      return [];
    }

    const errors = resolverErrors(summary);
    const types = resolverTypes(summary);
    return [
      {
        kind: "resolver",
        type: semantics.typeName ?? "unread",
        field: semantics.fieldName === "" ? "unread" : semantics.fieldName,
        args: resolverArgs(summary),
        outcomes: resolverOutcomes(summary),
        errors,
        ...(types.length === 0 ? {} : { types }),
      },
    ];
  });
  return merged(
    rows,
    (row) => `${row.type}.${row.field}`,
    (a, b) => {
      const errors = sortedSet([...(a.errors ?? []), ...(b.errors ?? [])]);
      const types = sortedSet([...(a.types ?? []), ...(b.types ?? [])]);
      return {
        ...a,
        args: sortedSet([...a.args, ...b.args]),
        outcomes: sortedSet([...(a.outcomes ?? []), ...(b.outcomes ?? [])]),
        errors,
        ...(types.length === 0 ? {} : { types }),
      };
    },
  );
}

const OPERATION_ROOT_TYPE: Record<string, string> = {
  query: "Query",
  mutation: "Mutation",
  subscription: "Subscription",
};

function collectRootFields(
  selectionSet: SelectionSetNode,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
  visited: ReadonlySet<string>,
  fields: string[],
): void {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      fields.push(selection.name.value);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      collectRootFields(selection.selectionSet, fragments, visited, fields);
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const name = selection.name.value;
      if (visited.has(name)) {
        continue;
      }
      const fragment = fragments.get(name);
      if (fragment === undefined) {
        continue;
      }
      const nextVisited = new Set(visited);
      nextVisited.add(name);
      collectRootFields(fragment.selectionSet, fragments, nextVisited, fields);
    }
  }
}

/** Top-level field names selected inside a GraphQL operation document. */
export function rootFieldsOfDocument(document: string): string[] {
  let ast: DocumentNode;
  try {
    ast = parse(document, { noLocation: true });
  } catch {
    return [];
  }

  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of ast.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }

  const fields: string[] = [];
  for (const definition of ast.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION) {
      collectRootFields(definition.selectionSet, fragments, new Set(), fields);
      break;
    }
  }
  return sortedSet(fields);
}

/** The root GraphQL fields suss read a client operation selecting. */
export function graphqlOperationRows(
  summaries: readonly BehavioralSummary[],
): OperationRow[] {
  const rows = summaries.flatMap((summary): OperationRow[] => {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (
      semantics?.name !== "graphql-operation" ||
      inMismatchClient(summary.location.file)
    ) {
      return [];
    }

    const type = OPERATION_ROOT_TYPE[semantics.operationType] ?? "unread";
    const document = readGraphqlMetadata(summary)?.document;
    if (document === undefined) {
      return [];
    }

    return rootFieldsOfDocument(document).map((field) => ({
      kind: "operation",
      type,
      field,
    }));
  });
  return merged(
    rows,
    (row) => `${row.type}.${row.field}`,
    (first) => first,
  );
}

function isObjectBody(
  body: unknown,
): body is { kind: "object"; fields: Record<string, unknown> } {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { kind?: unknown }).kind === "object" &&
    typeof (body as { fields?: unknown }).fields === "object" &&
    (body as { fields?: unknown }).fields !== null
  );
}

function isArrayBody(
  body: unknown,
): body is { kind: "array"; items: readonly unknown[] } {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { kind?: unknown }).kind === "array" &&
    Array.isArray((body as { items?: unknown }).items)
  );
}

/**
 * Field names or positional slots (`$0`, `$1`) from a `message-send` body.
 * Celery pairs positional args and kwargs as `[array, object]`.
 */
export function payloadKeysOf(body: unknown): string[] {
  if (isObjectBody(body)) {
    return sortedSet(Object.keys(body.fields));
  }

  if (isArrayBody(body)) {
    const [first, second] = body.items;
    if (body.items.length === 2 && isArrayBody(first) && isObjectBody(second)) {
      return sortedSet([
        ...first.items.map((_, index) => `$${index}`),
        ...Object.keys(second.fields),
      ]);
    }

    return sortedSet(body.items.map((_, index) => `$${index}`));
  }

  return [];
}

/** The message-bus sends suss read across all units outside the mismatch client. */
export function sendRows(
  summaries: readonly BehavioralSummary[],
  producerOf: (name: string) => string = unitName,
): SendRow[] {
  const rows = summaries.flatMap((summary): SendRow[] => {
    if (inMismatchClient(summary.location.file)) {
      return [];
    }

    const producer = producerOf(summary.identity.name);
    return effectsOf(summary).flatMap((effect): SendRow[] => {
      if (
        effect.type !== "interaction" ||
        effect.interaction.class !== "message-send" ||
        effect.binding.semantics.name !== "message-bus"
      ) {
        return [];
      }

      const job = effect.interaction.routingKey;
      return [
        {
          kind: "send",
          messageBus: effect.binding.semantics.messageBus,
          producer,
          channel: effect.binding.semantics.channel ?? "unread",
          ...(job !== undefined && job !== "" ? { job } : {}),
          payload: payloadKeysOf(effect.interaction.body),
        },
      ];
    });
  });

  return merged(
    rows,
    (row) =>
      `${row.messageBus}|${row.producer}|${row.channel}|${row.job ?? ""}`,
    (a, b) => ({ ...a, payload: sortedSet([...a.payload, ...b.payload]) }),
  );
}

function workerReceives(summary: BehavioralSummary, bus: string): string[] {
  const spelledOut = summaryWithDefinitionsInlined(summary);
  const params = spelledOut.inputs.filter(
    (input) => input.type === "parameter",
  );
  const reads = summary.inputReads ?? [];
  if (bus === "bullmq") {
    const job = params.find((input) => input.role === "job");
    if (job === undefined) {
      return [];
    }
    const fromReads = reads.flatMap((read) =>
      read.input === job.name &&
      read.path[0] === "data" &&
      read.path[1] !== undefined
        ? [read.path[1]]
        : [],
    );
    if (fromReads.length > 0) {
      return sortedSet(fromReads);
    }
    const data =
      job.shape?.type === "record" ? job.shape.properties.data : null;
    return data?.type === "record"
      ? sortedSet(Object.keys(data.properties))
      : [];
  }

  if (bus === "nats" || bus === "kafka") {
    const message = params.find((input) => input.role === "message");
    if (message === undefined) {
      return [];
    }
    const fromReads = reads.flatMap((read) =>
      read.input === message.name && read.path[0] !== undefined
        ? [read.path[0]]
        : [],
    );
    if (fromReads.length > 0) {
      return sortedSet(fromReads);
    }
    return message.shape?.type === "record"
      ? sortedSet(Object.keys(message.shape.properties))
      : [];
  }

  return sortedSet(params.map((_, index) => `$${index}`));
}

function workerHandler(summary: BehavioralSummary): string {
  if (summary.identity.nameKind === "label") {
    return path.basename(summary.location.file);
  }
  if (summary.identity.name.includes("#")) {
    return summary.identity.name;
  }
  return unitName(summary.identity.name);
}

/** The message-bus consumers suss read, with the handler name and payload fields read. */
export function workerRows(
  summaries: readonly BehavioralSummary[],
): WorkerRow[] {
  const rows = summaries.flatMap((summary): WorkerRow[] => {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (
      summary.kind !== "consumer" ||
      semantics?.name !== "message-bus" ||
      inMismatchClient(summary.location.file)
    ) {
      return [];
    }

    return [
      {
        kind: "worker",
        messageBus: semantics.messageBus,
        channel: semantics.channel ?? "unread",
        handler: workerHandler(summary),
        receives: workerReceives(summary, semantics.messageBus),
      },
    ];
  });

  return merged(
    rows,
    (row) => `${row.messageBus}|${row.channel}|${row.handler}`,
    (a, b) => ({ ...a, receives: sortedSet([...a.receives, ...b.receives]) }),
  );
}

function boundaryLabel(binding: BoundaryBinding): string {
  const route = restRouteOf(binding);
  return route === null
    ? JSON.stringify(binding.semantics)
    : `${route.method} ${route.path}`;
}

/** The operations that `check` reports as unimplemented, without the ones it isn't sure about. */
export function surelyUnimplemented(findings: readonly Finding[]): string[] {
  return findings
    .filter(
      (one) =>
        one.kind === "contractOperationUnimplemented" &&
        one.confidence?.level !== "low",
    )
    .map((one) => boundaryLabel(one.boundary))
    .sort();
}

interface SideTransition {
  summary: BehavioralSummary;
  transition: Transition;
}

/** A finding points at a summary by file and name, which two summaries of one function share, so the transition id picks between them. */
function transitionAt(
  side: FindingSide,
  byRef: ReadonlyMap<string, readonly BehavioralSummary[]>,
): SideTransition | null {
  for (const summary of byRef.get(side.summary) ?? []) {
    const transition = summary.transitions.find(
      (one) => one.id === side.transitionId,
    );
    if (transition !== undefined) {
      return { summary, transition };
    }
  }
  return null;
}

/**
 * The fields the consumer's branch reads that the provider's response
 * leaves out. A finding's description mentions them in prose, and the
 * finding has no field of its own, so the row works them out from the
 * two transitions the finding points at.
 */
function fieldsMissing(
  finding: Finding,
  byRef: ReadonlyMap<string, readonly BehavioralSummary[]>,
): string[] {
  const sent = transitionAt(finding.provider, byRef);
  const branch = transitionAt(finding.consumer, byRef);
  if (sent === null || branch === null) {
    return [];
  }

  const output = sent.transition.output;
  const body = output.type === "response" ? topLevelFields(output.body) : null;
  if (body === null) {
    return [];
  }

  return bodyFieldsRead(branch.summary, branch.transition).filter(
    (field) => !body.includes(field),
  );
}

/**
 * The status of the response a finding points at. When it points at no
 * response, the statuses the client's branch tests and the route never sends.
 */
function statusesAbout(
  finding: Finding,
  byRef: ReadonlyMap<string, readonly BehavioralSummary[]>,
  served: readonly RouteRow[],
): Status[] {
  const sent = transitionAt(finding.provider, byRef);
  const status = sent === null ? null : statusOf(sent.transition);
  if (status !== null) {
    return [status];
  }

  const branch = transitionAt(finding.consumer, byRef);
  if (branch === null) {
    return [];
  }

  const members = statusMembersOf(readHttpMetadata(branch.summary) ?? {});
  const label = boundaryLabel(finding.boundary);
  const route = served.find((row) => `${row.method} ${row.path}` === label);
  return sortedSet(
    branch.transition.conditions
      .flatMap((one) => statusesTested(one, members, "passed"))
      .filter((tested) => !route?.statuses.includes(tested)),
  );
}

function summariesByRef(
  summaries: readonly BehavioralSummary[],
): Map<string, BehavioralSummary[]> {
  const byRef = new Map<string, BehavioralSummary[]>();
  for (const summary of summaries) {
    const ref = summaryRef(summary);
    byRef.set(ref, [...(byRef.get(ref) ?? []), summary]);
  }
  return byRef;
}

function findingField(
  finding: Finding,
  byRef: ReadonlyMap<string, readonly BehavioralSummary[]>,
): string | undefined {
  const explicit = finding.consumer.field ?? finding.provider.field;
  if (explicit !== undefined && explicit !== "") {
    return explicit;
  }

  const missing = sortedSet(fieldsMissing(finding, byRef));
  if (missing.length > 0) {
    return missing.join(", ");
  }

  if (
    finding.kind === "boundaryFieldUnknown" &&
    finding.boundary.semantics.name === "graphql-operation"
  ) {
    const stripped = finding.provider.summary.replace(
      / \((?:unresolved|undeclared)\)$/,
      "",
    );
    if (stripped !== finding.provider.summary) {
      return stripped;
    }
  }

  return undefined;
}

function findingRow(
  finding: Finding,
  byRef: ReadonlyMap<string, readonly BehavioralSummary[]>,
): FindingRow {
  const field = findingField(finding, byRef);
  return {
    kind: "finding",
    from: inMismatchClient(finding.consumer.location.file)
      ? "mismatch"
      : "client",
    finding: finding.kind,
    boundary: boundaryLabel(finding.boundary),
    severity: finding.severity,
    ...(field === undefined ? {} : { field }),
  };
}

export function findingRows(
  findings: readonly Finding[],
  summaries: readonly BehavioralSummary[],
): FindingRow[] {
  const byRef = summariesByRef(summaries);
  return findings.map((finding) => findingRow(finding, byRef));
}

/**
 * The same rows with the client function, confidence, and the statuses each
 * finding is about. Two findings of one kind on one route would otherwise have
 * the same key, and the comparison would only see one of them. A branch
 * that tests two statuses gets a finding for each, and one row for both.
 */
export function findingRowsByUnit(
  findings: readonly Finding[],
  summaries: readonly BehavioralSummary[],
): FindingRow[] {
  const byRef = summariesByRef(summaries);
  const served = servedRows(summaries);
  const rows = findings.map((finding): FindingRow => {
    const statuses = statusesAbout(finding, byRef, served);
    return {
      ...findingRow(finding, byRef),
      confidence: finding.confidence?.level ?? "high",
      unit: unitName(finding.consumer.summary),
      ...(statuses.length === 0 ? {} : { statuses }),
    };
  });
  return merged(
    rows,
    (row) => JSON.stringify(row),
    (first) => first,
  );
}

/** How many units outside the mismatch client the answer lists, and what kind of summary each one is. */
export function askRow(
  answer: AskJson,
  summaries: readonly BehavioralSummary[],
): AskRow {
  const kindOf = new Map(
    summaries.map((summary) => [summary.identity.id, summary.kind] as const),
  );
  const units = sortedSet(
    answer.items.flatMap((item) =>
      item.unit === undefined ||
      (item.file !== undefined && inMismatchClient(item.file))
        ? []
        : [item.unit],
    ),
  );
  return {
    kind: "ask",
    question: answer.question,
    units: units.length,
    kinds: sortedSet(units.map((unit) => kindOf.get(unit) ?? "unknown")),
  };
}
