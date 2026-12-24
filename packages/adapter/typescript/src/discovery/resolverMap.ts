/**
 * GraphQL code-first resolvers (Apollo Server, GraphQL Yoga). Finds each
 * `new ApolloServer({ resolvers })` and emits one unit per `Type.field`
 * resolver function.
 *
 * The fact layer follows the config, the map, each type's object and the
 * function under a field, so a map assembled across several modules
 * comes out the same as one written inline at the construction. The
 * evaluator says which fields the map may have besides those, since a
 * client selecting a field nobody lists is reported.
 */

import { Node, type ObjectLiteralExpression, type SourceFile } from "ts-morph";

import { force } from "@suss/values";

import { ResolutionStore } from "../facts/store.js";
import { evaluatedValue } from "../values/evaluator.js";
import { callsResolvingTo } from "./importedCalls.js";
import {
  arrayElementsOf,
  couldNameAValue,
  objectLiteralOf,
  propertiesOf,
  propertyFunctionOf,
  propertyKeyOf,
  propertyOf,
  propertyValueOf,
  unreadSpreadsOf,
} from "./resolveValue.js";

import type { DiscoveryPattern } from "@suss/extractor";
import type { Value } from "@suss/values";
import type { FunctionRoot } from "../conditions.js";
import type { DiscoveredUnit } from "./shared.js";

/**
 * The types whose fields a client selects by name. Any other type may be
 * a scalar or an enum, whose value in the map is no set of resolvers.
 */
const ROOT_TYPES: ReadonlySet<string> = new Set([
  "Query",
  "Mutation",
  "Subscription",
]);

/**
 * A field of the map. `func` is null when suss knows the field but not
 * the function behind it. `field` is null for the fields a part of the
 * map may add that suss couldn't read, and `type` is null when it
 * couldn't tell whose fields they are either.
 */
interface MapField {
  type: string | null;
  field: string | null;
  func: FunctionRoot | null;
  at: Node;
}

export function discoverResolverMaps(
  sourceFile: SourceFile,
  match: Extract<DiscoveryPattern["match"], { type: "resolverMap" }>,
  kind: string,
  resolution?: ResolutionStore,
): DiscoveredUnit[] {
  // A bare call gets its own store; the adapter passes its run's.
  const store = resolution ?? new ResolutionStore();
  const excluded = new Set(match.excludeTypes ?? []);

  // Both `new ApolloServer({...})` and `apolloServer({...})`.
  return callsResolvingTo(sourceFile, store, {
    module: match.importModule,
    name: match.importName,
  }).flatMap((server) => {
    const [configured] = server.getArguments();
    if (configured === undefined) {
      return [];
    }
    const config = objectLiteralOf(configured, store);
    const map =
      config === null ? null : propertyOf(config, match.mapProperty, store);
    if (map === null && config !== null && servesTypeDefsAlone(config, store)) {
      return [];
    }

    const fields =
      map === null
        ? [unread(null, server)]
        : mapsIn(map, store).flatMap((one) => fieldsOf(one, store));
    const schema = config === null ? {} : schemaOf(config, store);
    return fields
      .filter(({ type }) => type === null || !excluded.has(type))
      .map((field) => unitFor(field, kind, match.mapProperty, schema));
  });
}

/**
 * Whether a config without a map has no resolvers at all. One that gives
 * its schema another way, such as `schema: makeExecutableSchema(...)`, or
 * that spreads something unread may have them there.
 */
function servesTypeDefsAlone(
  config: ObjectLiteralExpression,
  store: ResolutionStore,
): boolean {
  return (
    propertyOf(config, "typeDefs", store) !== null &&
    unreadSpreadsOf(config, store).length === 0
  );
}

type ServerSchema = Pick<
  NonNullable<DiscoveredUnit["resolverInfo"]>,
  "schemaSdl" | "schemaDocument"
>;

function unitFor(
  { type, field, func, at }: MapField,
  kind: string,
  mapProperty: string,
  schema: ServerSchema,
): DiscoveredUnit {
  const placed = func === null ? { func, announcedAt: at } : { func };
  if (type !== null && field !== null) {
    return {
      ...placed,
      kind,
      name: `${type}.${field}`,
      resolverInfo: { typeName: type, fieldName: field, ...schema },
    };
  }
  const which = type === null ? mapProperty : `${type} ${mapProperty}`;
  return {
    ...placed,
    kind,
    name: which,
    nameKind: "label",
    // An empty field is how a resolver says that suss didn't read which.
    resolverInfo: { typeName: type, fieldName: "", ...schema },
    unreadBinding: `suss couldn't read all the ${which} here, so there may be fields it doesn't list`,
  };
}

function unread(type: string | null, at: Node): MapField {
  return { type, field: null, func: null, at };
}

/** The maps a server is given, which may be one map or a list of them. */
function mapsIn(value: Node, store: ResolutionStore): Node[] {
  return arrayElementsOf(value, store) ?? [value];
}

function fieldsOf(map: Node, store: ResolutionStore): MapField[] {
  const object = objectLiteralOf(map, store);
  const written = propertiesByKey(object, store);
  const known = recordOf(evaluatedValue(map, store));
  const types = new Set([...written.keys(), ...(known?.fields.keys() ?? [])]);
  return [
    ...[...types].flatMap((type) =>
      fieldsOfType(
        type,
        written.get(type) ?? map,
        known?.fields.get(type)?.value ?? null,
        store,
      ),
    ),
    ...(known === null || known.open
      ? [unread(null, firstUnreadSpread(object, store) ?? map)]
      : []),
  ];
}

/**
 * One type's fields: each with a function the store finds, and for a type
 * a client selects from, each one the evaluator knows of besides. `at` is
 * the type's own property, or the map when the type was added to it.
 */
function fieldsOfType(
  type: string,
  at: Node,
  value: Value | null,
  store: ResolutionStore,
): MapField[] {
  const held = propertyValueOf(at);
  const object = held === null ? null : objectLiteralOf(held, store);
  const written = [...propertiesByKey(object, store)].map(
    ([field, property]): MapField => ({
      type,
      field,
      func: propertyFunctionOf(property, store),
      at: property,
    }),
  );
  const known = value === null ? null : recordOf(value);
  const rest = unread(type, firstUnreadSpread(object, store) ?? at);
  if (!ROOT_TYPES.has(type)) {
    return [
      ...written.filter(({ func }) => func !== null),
      ...(known?.open === true ? [rest] : []),
    ];
  }

  const fields = new Set(written.map(({ field }) => field));
  const added = [...(known?.fields.keys() ?? [])]
    .filter((field) => !fields.has(field))
    .map((field): MapField => ({ type, field, func: null, at }));
  const plain = new Set(
    [...(known?.fields ?? [])]
      .filter(([, given]) => PLAIN_VALUES.has(force(given.value).kind))
      .map(([field]) => field),
  );
  return [
    ...[...written, ...added].filter(
      ({ field, func }) => func !== null || field === null || !plain.has(field),
    ),
    ...(known === null || known.open ? [rest] : []),
  ];
}

/** What a server can't call or subscribe to, so a field set to one has no resolver. */
const PLAIN_VALUES: ReadonlySet<Value["kind"]> = new Set([
  "string",
  "constant",
  "sequence",
]);

/** An object's properties by the key each is set under. A computed key that doesn't settle has none. */
function propertiesByKey(
  object: ObjectLiteralExpression | null,
  store: ResolutionStore,
): Map<string, Node> {
  const byKey = new Map<string, Node>();
  for (const property of object === null ? [] : propertiesOf(object, store)) {
    const key = propertyKeyOf(property, store);
    if (key !== null) {
      byKey.set(key, property);
    }
  }
  return byKey;
}

function recordOf(value: Value): Extract<Value, { kind: "record" }> | null {
  const forced = force(value);
  return forced.kind === "record" ? forced : null;
}

function firstUnreadSpread(
  object: ObjectLiteralExpression | null,
  store: ResolutionStore,
): Node | undefined {
  return object === null ? undefined : unreadSpreadsOf(object, store)[0];
}

/**
 * The SDL under the `typeDefs` property of an ApolloServer config, and
 * the file whose config it is.
 *
 * A schema composed at run time (`mergeTypeDefs([...])`, an array of
 * sources) has no written form to read, so this returns nothing. The
 * checker's selection pairing treats a missing SDL as nothing to
 * validate against rather than as an empty schema.
 */
function schemaOf(
  config: ObjectLiteralExpression,
  store: ResolutionStore,
): ServerSchema {
  const held = propertyOf(config, "typeDefs", store);
  const schemaSdl = held === null ? null : schemaSdlOf(held, store);
  return schemaSdl === null
    ? {}
    : { schemaSdl, schemaDocument: config.getSourceFile().getFilePath() };
}

/**
 * The SDL a value comes down to. A name is followed to the expression it
 * was assigned, which is the same question the GraphQL recognizers ask
 * about a document kept in a constant.
 */
function schemaSdlOf(expr: Node, store: ResolutionStore): string | null {
  const written = writtenSdl(expr);
  if (written !== null || !couldNameAValue(expr)) {
    return written;
  }
  const resolved = store.resolveWrittenValue(expr);
  return resolved === null ? null : writtenSdl(resolved);
}

/** The SDL an expression written out here gives, when it gives one. */
function writtenSdl(expr: Node): string | null {
  if (
    Node.isStringLiteral(expr) ||
    Node.isNoSubstitutionTemplateLiteral(expr)
  ) {
    const value = expr.getLiteralValue();
    // An empty string has no schema content to validate selections
    // against, and downstream code already special-cases a missing SDL.
    return value === "" ? null : value;
  }
  if (Node.isTaggedTemplateExpression(expr)) {
    const tag = expr.getTag();
    if (Node.isIdentifier(tag) && tag.getText() === "gql") {
      const template = expr.getTemplate();
      // Substitutions inside typeDefs are not legal SDL, so only a
      // template without them can be read.
      if (Node.isNoSubstitutionTemplateLiteral(template)) {
        return template.getLiteralValue();
      }
    }
  }
  return null;
}
