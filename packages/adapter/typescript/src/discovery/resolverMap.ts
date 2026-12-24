/**
 * GraphQL code-first resolvers (Apollo Server, GraphQL Yoga). Finds each
 * `new ApolloServer({ resolvers })` and emits one unit per `Type.field`
 * resolver function.
 *
 * The fact layer follows the config, the map, each type's object and the
 * function under a field, so a map assembled across several modules
 * comes out the same as one written inline at the construction. It also
 * says which parts of the map it couldn't follow, since a client
 * selecting a field nobody lists is reported.
 */

import {
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";

import { factKeyOf } from "../facts/extract.js";
import { ResolutionStore } from "../facts/store.js";
import { callsResolvingTo } from "./importedCalls.js";
import { laterWritesTo } from "./laterWrites.js";
import { memberFunctionOf, membersOf } from "./objectMembers.js";
import {
  arrayLiteralOf,
  couldNameAValue,
  objectLiteralOf,
  propertyOf,
  unreadSpreadsOf,
  writtenNodeOf,
} from "./resolveValue.js";

import type { DiscoveryPattern } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { ObjectMember, ObjectMembers } from "./objectMembers.js";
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

    const fields = map === null ? [unread(null, server)] : fieldsIn(map, store);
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

/** The fields of what a server is given, which may be one map or a list of them. */
function fieldsIn(value: Node, store: ResolutionStore): MapField[] {
  const list = arrayLiteralOf(value, store);
  if (list === null) {
    return fieldsOf(value, store);
  }
  const later = laterWritesTo([list], store).get(list);
  const [added] = [
    ...(later?.unread ?? []),
    ...(later?.set ?? []).map(({ at }) => at),
  ];
  return [
    ...list.getElements().flatMap((one) => fieldsOf(one, store)),
    ...(added === undefined ? [] : [unread(null, added)]),
  ];
}

function fieldsOf(map: Node, store: ResolutionStore): MapField[] {
  const object = objectLiteralOf(map, store);
  const known = object === null ? null : membersOf([object], store).get(object);
  if (known === null || known === undefined) {
    return [unread(null, map)];
  }

  const types = [...known.members].map(([type, member]) => ({
    type,
    member,
    object: member.value === null ? null : objectLiteralOf(member.value, store),
  }));
  const fields = membersOf(
    types.flatMap(({ object }) => object ?? []),
    store,
  );
  return [
    ...types.flatMap(({ type, member, object }) =>
      fieldsOfType(
        type,
        member,
        object === null ? undefined : fields.get(object),
        store,
      ),
    ),
    ...known.unread.slice(0, 1).map((part) => unread(null, part)),
  ];
}

/**
 * One type's fields. A type that a client selects from also lists a field
 * whose function suss didn't find, and says so when its object went unread.
 */
function fieldsOfType(
  type: string,
  { at, changedAt }: ObjectMember,
  known: ObjectMembers | undefined,
  store: ResolutionStore,
): MapField[] {
  const isRoot = ROOT_TYPES.has(type);
  if (known === undefined) {
    return isRoot ? [unread(type, at)] : [];
  }
  const [rest] = [...known.unread, ...(changedAt === null ? [] : [changedAt])];
  const fields = [...known.members].flatMap(([field, member]): MapField[] => {
    const func = memberFunctionOf(member, store);
    const isListed = func !== null || (isRoot && !hasPlainValue(member, store));
    return isListed ? [{ type, field, func, at: member.at }] : [];
  });
  return [...fields, ...(rest === undefined ? [] : [unread(type, rest)])];
}

/** What a server can't call or subscribe to, so a field set to one has no resolver. */
const PLAIN_VALUES: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateExpression,
  SyntaxKind.NumericLiteral,
  SyntaxKind.PrefixUnaryExpression,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
  SyntaxKind.ArrayLiteralExpression,
]);

function hasPlainValue(
  { value, isSetAgain }: ObjectMember,
  store: ResolutionStore,
): boolean {
  if (value === null || isSetAgain) {
    return false;
  }
  // The rules follow a name or a call, and have no answer for a literal.
  const written = writtenNodeOf(value, store) ?? factKeyOf(value);
  return PLAIN_VALUES.has(written.getKind());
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
