// shared.ts: types + helpers shared by every discovery handler.
//
// The dispatch and the public discoverUnits orchestrator live in
// ./index.ts; this file has only what the per-handler files need
// in common (the DiscoveredUnit type, the FunctionRoot adapter, and
// the simple "walk-to-enclosing-function" helper that two unrelated
// handlers: clientCall and packageImport: both need).

import {
  type CallExpression,
  Node,
  type ParameterDeclaration,
  type SourceFile,
  SyntaxKind,
  type Symbol as TsSymbol,
  type VariableDeclaration,
} from "ts-morph";

import { requestKey } from "@suss/extractor";

import type {
  DeployableUnit,
  MessageBusSemantics,
  WrapperReference,
} from "@suss/behavioral-ir";
import type {
  ClientResponse,
  DiscoveredCustomUnit,
  DiscoveryPattern,
  HandedInParameter,
  InputMappingPattern,
  RawBranch,
  RequestClaim,
  TerminalPattern,
  UncertainPath,
  UnreadPath,
  WrapperFunctionShape,
} from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { WrittenRoutePath } from "../resolve/routePath.js";
import type { UnfollowedCall } from "../resolve/unfollowedCall.js";
import type { GraphqlCallSite } from "./graphqlCallClient.js";
import type { RouterCalls } from "./routerCalls.js";

export interface ClientCallSite {
  callExpression: CallExpression;
  /** Later calls in the function that send the same request, such as one that tries again. */
  sentAgain?: readonly CallExpression[];
  /** Method name on the client object (e.g. "getUser"), null for bare calls like fetch() */
  methodName: string | null;
  /** The request a pack's request hook read at the call, which the unit's binding is. */
  request?: RequestClaim;
  /** What the hook's chain says the call resolves to, set with `request`. */
  response?: ClientResponse;
  /** For a call of a project helper, where in the body the value it returns is. Null when suss can't tell what the helper returns. */
  placeInBody?: readonly string[] | null;
  /** The paths of the project wrapper the call runs, as its caller takes them, when the wrapper tests the status. */
  wrapperPaths?: readonly RawBranch[];
}

export interface DiscoveredUnit {
  /**
   * The function this unit is. Null when a registration announced a
   * boundary and the handler it names comes from outside everything
   * this run reads, in which case `announcedAt` is where the unit is
   * and the summary describes a boundary with nothing behind it.
   */
  func: FunctionRoot | null;
  /**
   * The registration that announced a boundary whose handler was never
   * reached. Set exactly when `func` is null, and the unit's location.
   */
  announcedAt?: Node;
  kind: string;
  name: string;
  /**
   * "label" when the name was coined for the reader rather than
   * naming a binding other code can call, the way a registration
   * verb identifies its handler. Absent means the name is a binding.
   */
  nameKind?: "binding" | "label";
  callSite?: ClientCallSite;
  /** The discovery pattern that produced this unit. Set by discoverUnits. */
  pattern?: DiscoveryPattern;
  /**
   * Terminal patterns for this unit's body, when a declared pattern
   * attached them (`DiscoveredCustomUnit.terminals`). A pack
   * whose units follow more than one output convention declares the
   * common one at pack level and attaches the other per unit.
   * `extractCodeStructure` falls back to the pack-level `terminals`
   * when unset.
   */
  terminals?: TerminalPattern[];
  /**
   * Input mapping for this unit, when a declared pattern attached one
   * (`DiscoveredCustomUnit.inputMapping`). Falls back to the
   * pack-level `inputMapping` when unset.
   */
  inputMapping?: InputMappingPattern;
  /**
   * Populated by `resolverMap`-style discovery (GraphQL code-first).
   * The adapter uses it to build a `graphql-resolver` binding directly,
   * without running this through the REST-shaped bindingExtraction
   * path.
   *
   * `schemaSdl` is the typeDefs string captured from the same
   * ApolloServer config object the resolver map came from, when we can
   * statically resolve it (string literal or gql-tagged template,
   * inline or const-bound). The adapter puts it on one summary
   * standing for that schema, and `schemaDocument` is the label
   * pointing every resolver at it.
   */
  resolverInfo?: {
    /** Null when the source never says which type the resolver attaches to. */
    typeName: string | null;
    fieldName: string;
    /** The binding's transport, when the pack's units spell it apart from its protocol. */
    transport?: string;
    schemaSdl?: string;
    /** The file whose server config declares the schema. */
    schemaDocument?: string;
  };
  /**
   * Populated by `graphqlHookCall` discovery (GraphQL consumer side).
   * Has the operation shape the adapter uses to build a
   * `graphql-operation` binding. `operationName` is absent for
   * anonymous operations (`gql\`query { ... }\``, no identifier).
   *
   * `document` is the raw GraphQL document source (the inner text of
   * the gql-tagged template literal, backticks stripped). Kept
   * alongside the parsed shape so downstream tools can re-parse if
   * they need additional detail beyond what we surface here. Absent
   * when the document body wasn't statically readable and the header
   * was recovered from `TypedDocumentNode` type arguments: a
   * cross-module codegen reference to a document produced by a helper.
   *
   * `variables` list the `$name: Type` declarations at the operation
   * header. Each becomes an `Input` on the resulting summary so
   * pairing layers can match against resolver args. Empty when the
   * document body wasn't read.
   *
   * `rootFields` is the list of root-level selection names: the
   * fields the operation actually selects under Query / Mutation /
   * Subscription. Used by the checker's pairing pass. Empty when the
   * document body wasn't read.
   *
   * `unresolved` is set when the argument was recognized as a GraphQL
   * document reference but the header couldn't be fully read. The unit
   * is still emitted (operation type comes from the call shape) and the
   * gap surfaces on the summary as `metadata.graphql.unresolvedDocument`
   * so nothing is silently dropped.
   */
  operationInfo?: {
    operationType: "query" | "mutation" | "subscription";
    operationName?: string;
    document?: string;
    variables: Array<{ name: string; type: string; required: boolean }>;
    rootFields: string[];
    /** Spreads in `document` with no definition in it: read partially. */
    unresolvedFragments?: string[];
    /** Spreads the project defines more than once, with different bodies. */
    ambiguousFragments?: string[];
    unresolved?: { reference: string; reason: string };
  };
  /** Where the operation's call takes its client, read once the pack's client constructions are known. */
  graphqlCall?: GraphqlCallSite;
  /**
   * Populated by `packageExports` discovery. Has the package identity
   * the adapter uses to build a `function-call` binding
   * with `package` + `exportPath` fields: i.e. a provider summary
   * for a publicly-exported library function.
   */
  packageExportInfo?: {
    packageName: string;
    exportPath: string[];
  };
  /** A callable identity the pack stated: module and export name. */
  functionCallInfo?: { module: string; exportName: string };
  /**
   * Populated by `decoratedRoute` discovery (NestJS-style REST
   * controllers). The adapter uses it to build a `rest` binding
   * with `(method, path)` directly, bypassing the
   * `bindingExtraction` config used by Express / Fastify (which
   * extract from `app.get(...)` registration calls: the wrong
   * shape for decorator-driven controllers).
   */
  routeInfo?: WrittenRoutePath & { method: string | null };
  /** Set when the route's router is mounted at several paths and this unit is one of them. */
  mount?: { siblings: number; prefix: string };
  /** Which router the route is on, and the full prefix this unit is served under. */
  onRouter?: { calls: RouterCalls | null; prefix: string };
  /**
   * The file a file convention found this unit in. Its path and export
   * name decide the route, even when the function it exports was written
   * in another module or returned by a factory.
   */
  routeFile?: SourceFile;
  /**
   * Set on a function that runs in front of many routes: what it reads
   * the request's path from, as properties of its first parameter. An
   * outcome that depends on one may not happen on every route.
   */
  requestPath?: readonly string[];
  /**
   * The status the framework sends for a response this unit's body
   * states none for, when the route declares one: `@HttpCode(204)`, or
   * the 201 NestJS sends for `@Post`. It replaces the default on the
   * pack's response terminals for this unit alone.
   */
  defaultStatusCode?: number;
  /** The status the route declares, as the source writes it, when it doesn't settle to a number. */
  unreadStatus?: string;
  /** Set on a route that redirects, whose status is the one in this field of what it returns, when it has one. */
  redirectStatusKey?: string;
  /** Statuses the route's own decorators list as possible responses. */
  declaredStatuses?: number[];
  /** True when route decorators declare a JSON `Content-Type` response header. */
  sendsJsonContentType?: boolean;
  /**
   * Set by a declared pattern for a message-bus
   * consumer whose channel the code gives (a handler factory whose
   * config includes the expected subject). The adapter uses it to build
   * a `message-bus` binding directly, which pairs with producers
   * sending on the same channel.
   */
  channelInfo?: {
    messageBus: MessageBusSemantics["messageBus"];
    /** Null when the pack knows the wire but not the channel on it. */
    channel: string | null;
  };
  /**
   * Set by a declared pattern for a deployed unit
   * nothing else routes to, which is reached by being invoked by name.
   * The adapter builds a `unit-invocation` binding from it, which pairs
   * with the calls that name the same unit.
   */
  invocationInfo?: DeployableUnit;
  /**
   * Identity of the routable this unit was registered on, when a
   * registration call put it there. What the wrapper index is keyed on,
   * since a wrapper is registered on the routable and not on the unit.
   */
  registrationSubjectId?: string;
  /**
   * The registration call that handed this handler over, as its last
   * argument or as a property of an object among its arguments. A
   * contract is read off this call rather than off where the function is
   * written, which for a shorthand property or a spread is elsewhere.
   */
  registeredBy?: { call: CallExpression; as: "lastArgument" | "property" };
  /** For a wrapper, the argument of its registration call the function was passed in. */
  registeredArgument?: Node;
  /** How the framework runs a wrapper that a route lists, in place of the pattern's `wraps`. */
  wraps?: WrapperFunctionShape;
  /** Why a wrapper that turns a request away may send something else than the framework's refusal. */
  refusalDoubt?: string;
  /** The thing that gets deployed and runs this unit, when known. */
  deployableUnit?: DeployableUnit;
  /** The parameters the platform fills, which the claim states `handedIn` on. */
  handedIn?: readonly HandedInParameter[];
  /**
   * Metadata merged onto the assembled summary's `metadata` field.
   * Set when a declared pattern stamps provenance on the units it
   * finds, as the `subUnits` hook does on each sub-unit.
   */
  metadata?: Record<string, unknown>;
  /**
   * What a discovery handler could not read about the boundary this
   * unit is on. A route whose path is computed is still a route
   * somebody declared, so the unit goes out with no path claimed and
   * this sentence saying which part went unread. It ends up on the
   * summary as an `unreadOutcome` gap.
   */
  unreadBinding?: string;
  /** Set when the path in `routeInfo` may be wrong, which gives the unit low confidence. */
  uncertainPath?: UncertainPath;
  /** What is known of the route's path when `routeInfo` has none because suss couldn't read it. */
  unreadPath?: UnreadPath;
  /**
   * A call the handler met and could not follow, which reaches the
   * summary as an `unfollowedCall` gap beside the ones the closure
   * walk records.
   */
  unfollowed?: UnfollowedCall;
  /**
   * The functions that run around this handler on its route alone, in
   * the order they run: the ones `router.post("/", validate, handler)`
   * lists before it, or the layers a route export written as
   * `withAuth(handler)` puts around it. A reference points at the
   * layer's own summary, and a layer the run could not read has none.
   * They run inside whatever the app registers for every route, so they
   * are applied after those.
   */
  routeWrappers?: WrapperReference[];
  /** For each route wrapper that is a hook, the position of its event among the ones the pack lists. */
  routeWrapperStages?: readonly number[];
  /**
   * Set on the closure a wrapper factory hands back: the position of the
   * factory's parameter it calls to run the handler it was given. That
   * call is the closure's continuation.
   */
  factoryContinuation?: number;
  /** The hooks this route sets that suss couldn't follow, or couldn't follow every call in. */
  routeUnfollowed?: UnfollowedCall[];
}

/**
 * A unit a pack's declared pattern found outside this adapter's own
 * handlers, as this adapter's unit.
 */
export function discoveredUnitOf(found: DiscoveredCustomUnit): DiscoveredUnit {
  return {
    func: found.func as FunctionRoot,
    kind: found.kind,
    name: found.name,
    ...(found.terminals !== undefined ? { terminals: found.terminals } : {}),
    ...(found.inputMapping !== undefined
      ? { inputMapping: found.inputMapping }
      : {}),
    ...(found.routeInfo !== undefined ? { routeInfo: found.routeInfo } : {}),
    ...(found.resolverInfo !== undefined
      ? { resolverInfo: found.resolverInfo }
      : {}),
    ...(found.channelInfo !== undefined
      ? { channelInfo: found.channelInfo }
      : {}),
    ...(found.invocationInfo !== undefined
      ? { invocationInfo: found.invocationInfo }
      : {}),
    ...(found.deployableUnit !== undefined
      ? { deployableUnit: found.deployableUnit }
      : {}),
    ...(found.functionCallInfo !== undefined
      ? { functionCallInfo: found.functionCallInfo }
      : {}),
    ...(found.handedIn !== undefined ? { handedIn: found.handedIn } : {}),
    ...(found.metadata !== undefined ? { metadata: found.metadata } : {}),
    ...(found.announcedAt !== undefined && found.announcedAt !== null
      ? { announcedAt: found.announcedAt as Node }
      : {}),
    ...(found.nameKind !== undefined ? { nameKind: found.nameKind } : {}),
    ...(found.unreadBinding !== undefined
      ? { unreadBinding: found.unreadBinding }
      : {}),
  };
}

/**
 * Where a unit is in source: the function it is, or the registration
 * that announced a boundary whose handler was never reached. Null when
 * a caller supplied neither, which nothing downstream can locate.
 */
export function unitNode(unit: DiscoveredUnit): Node | null {
  return unit.func ?? unit.announcedAt ?? null;
}

/**
 * What makes two units the same unit. The enclosing function and the
 * kind start it off, and then everything that lets one function be more
 * than one boundary is added on: the package export a caller consumes,
 * the route it serves, the GraphQL field it resolves, the channel it
 * listens on, the GraphQL operation it runs, the construction of its
 * class a request is read under, and the request it makes. A component
 * that loads a user and searches for mentions runs two hooks in one
 * body, and both documents are boundaries.
 *
 * One identity for two dedup passes over overlapping populations.
 * Discovery dedups the units its patterns matched. The adapter claims
 * over those plus the ones the wrapper index adds, which never went
 * through discovery at all. Both passes are asking
 * whether they have seen this unit already, so both ask it the same
 * way.
 *
 * Nothing here mentions the file the question was asked from. A barrel
 * puts a name on a function it does not contain, and the function is
 * the same unit whichever module's surface it was reached through.
 */
export function unitDedupKey(unit: DiscoveredUnit): string {
  const at = unitNode(unit);
  const parts = [
    // Offsets are positions within one file, so the file is part of
    // saying which function this is once the question is asked across
    // a whole run.
    at === null
      ? ""
      : `${at.getSourceFile().getFilePath()}:${at.getStart()}-${at.getEnd()}`,
    unit.kind,
    exportIdentityOf(unit),
    routeIdentityOf(unit),
    unit.resolverInfo === undefined
      ? ""
      : `${unit.resolverInfo.typeName}.${unit.resolverInfo.fieldName}`,
    unit.channelInfo === undefined
      ? ""
      : `${unit.channelInfo.messageBus}:${unit.channelInfo.channel}`,
    unit.invocationInfo === undefined
      ? ""
      : `${unit.invocationInfo.deploymentTarget}:${unit.invocationInfo.instanceName}`,
    // An anonymous operation has no name to key on, so use the unit
    // name, which already includes the document reference discovery
    // fell back to.
    unit.operationInfo === undefined
      ? ""
      : `${unit.operationInfo.operationType}.${unit.operationInfo.operationName ?? unit.name}`,
    unit.callSite?.request === undefined
      ? ""
      : requestKey(unit.callSite.request),
  ];
  return parts.join("-");
}

/** Two routes without a path that share a handler are told apart by the router each is on. */
function routeIdentityOf({
  routeInfo,
  registrationSubjectId,
}: DiscoveredUnit): string {
  if (routeInfo === undefined) {
    return "";
  }

  const route = `${routeInfo.method} ${routeInfo.path}`;
  return routeInfo.path === null
    ? `${route} ${registrationSubjectId ?? ""}`
    : route;
}

/** One function exported under two names is two boundaries, so each name keeps its unit. */
function exportIdentityOf(unit: DiscoveredUnit): string {
  if (unit.routeFile !== undefined) {
    return `${unit.routeFile.getFilePath()}::${unit.name}`;
  }
  if (unit.packageExportInfo !== undefined) {
    return `${unit.packageExportInfo.packageName}::${unit.packageExportInfo.exportPath.join(".")}`;
  }
  if (unit.functionCallInfo !== undefined) {
    return `${unit.functionCallInfo.module}::${unit.functionCallInfo.exportName}`;
  }
  return "";
}

/** Whether a node is one of the function-shaped declarations a unit is built on. */
export function isFunctionRoot(node: Node): node is FunctionRoot {
  return FUNCTION_ROOT_KINDS.has(node.getKind());
}

/** The kinds `isFunctionRoot` is true of, for a walk over compiler nodes. */
export const FUNCTION_ROOT_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor,
]);

/**
 * The declaration that is the function, for a name the language lets be
 * written more than once.
 *
 * An overload signature is the same function written again with its
 * body left off, and TypeScript hands back every spelling under one
 * name. Recording facts under each of them leaves two candidates where
 * the language has one function, and the store then picks neither.
 *
 * A function a declaration file declares has no body anywhere, and the
 * declaration is all there is of the function, so it speaks for itself.
 */
export function declarationCarryingTheBody(declaration: Node): Node {
  if (
    !Node.isFunctionDeclaration(declaration) &&
    !Node.isMethodDeclaration(declaration) &&
    !Node.isConstructorDeclaration(declaration)
  ) {
    return declaration;
  }
  return declaration.getImplementation() ?? declaration;
}

/**
 * The function root this node is, or null when it is not one. A name
 * written more than once resolves to the one declaration with the body
 * on it, so two spellings of one function do not become two units.
 */

/**
 * Whether a value could possibly refer to a function. Most exports are
 * object literals, string constants or schemas, and asking the fact
 * layer about those pulls in their import closure to produce a null
 * that was never in doubt.
 */
export function couldResolveToFunction(value: Node): boolean {
  return (
    Node.isCallExpression(value) ||
    Node.isIdentifier(value) ||
    Node.isPropertyAccessExpression(value) ||
    Node.isExportSpecifier(value) ||
    Node.isImportSpecifier(value) ||
    Node.isImportClause(value) ||
    Node.isBindingElement(value)
  );
}

/**
 * Whether following this name could still arrive at a function.
 *
 * A name the file itself writes as an object literal, a string or a
 * tagged template is that, and every rule that could follow the name
 * ends there. Asking anyway walks the file's import closure to produce
 * a null. One hop is enough to tell: what the declaration is set to.
 */
export function couldStillNameAFunction(value: Node): boolean {
  // A module's export table gives the declaration itself for a name it
  // re-exports, `export { GET }`, so the declaration gets the same hop.
  if (Node.isVariableDeclaration(value)) {
    return declarationCouldHoldAFunction(value);
  }
  if (!couldResolveToFunction(value)) {
    return false;
  }
  if (!Node.isIdentifier(value)) {
    return true;
  }
  const declaration = value.getSymbol()?.getDeclarations()?.[0];
  if (declaration === undefined || !Node.isVariableDeclaration(declaration)) {
    return true;
  }
  return declarationCouldHoldAFunction(declaration);
}

function declarationCouldHoldAFunction(
  declaration: VariableDeclaration,
): boolean {
  const written = declaration.getInitializer();
  return (
    written === undefined ||
    isFunctionRoot(written) ||
    couldResolveToFunction(written)
  );
}

/**
 * Whether this name is one the surrounding function was given. A
 * registering function's own parameter is whatever its callers passed,
 * so no chain from here reaches a function, however many rules get
 * added.
 *
 * This is one hop of the fact layer's `flowsToParam`: a name bound to a
 * parameter. A value that reaches a parameter through a wrapper call
 * comes out false here.
 */
export function namesAParameter(value: Node): boolean {
  return parameterNamedBy(value) !== null;
}

/** The parameter a name or a shorthand property is bound to, directly or by destructuring it, or null when it is bound to something else. */
export function parameterBinding(value: Node): ParameterDeclaration | null {
  const declaration = variableNamedBy(value)?.getDeclarations()?.[0];
  if (declaration === undefined) {
    return null;
  }
  const outermost = outsideDestructuring(declaration);
  return Node.isParameterDeclaration(outermost) ? outermost : null;
}

const LONGEST_QUOTE = 80;

/** The source of an expression, short enough to quote in a reason. */
export function oneLineOf(node: Node): string {
  return node.getText().replace(/\s+/g, " ").slice(0, LONGEST_QUOTE);
}

/** Where each name in a value is declared, so two values written alike in different scopes can be told apart. */
export function declarationsOfNamesIn(value: Node): Node[] {
  const names = Node.isIdentifier(value)
    ? [value]
    : value.getDescendantsOfKind(SyntaxKind.Identifier);
  return names.flatMap(
    (name) => variableNamedBy(name)?.getDeclarations()?.slice(0, 1) ?? [],
  );
}

/** The name of `{ status }` is the property's own symbol, and the variable it reads is its value symbol. */
function variableNamedBy(value: Node): TsSymbol | undefined {
  const shorthand = Node.isIdentifier(value) ? value.getParent() : value;
  if (
    shorthand !== undefined &&
    Node.isShorthandPropertyAssignment(shorthand)
  ) {
    return shorthand.getValueSymbol();
  }
  return Node.isIdentifier(value) ? value.getSymbol() : undefined;
}

function outsideDestructuring(node: Node): Node {
  return Node.isBindingElement(node) ||
    Node.isObjectBindingPattern(node) ||
    Node.isArrayBindingPattern(node)
    ? outsideDestructuring(node.getParentOrThrow())
    : node;
}

/** The parameter a name is bound to, or null when it is bound to something else. */
export function parameterNamedBy(value: Node): ParameterDeclaration | null {
  if (!Node.isIdentifier(value)) {
    return null;
  }
  const declaration = value.getSymbol()?.getDeclarations()?.[0];
  return declaration !== undefined && Node.isParameterDeclaration(declaration)
    ? declaration
    : null;
}

export function toFunctionRoot(node: Node): FunctionRoot | null {
  return isFunctionRoot(node)
    ? (declarationCarryingTheBody(node) as FunctionRoot)
    : null;
}

/** Walk to the nearest enclosing function-shaped node, or null if none. */
export function findEnclosingFunction(node: Node): FunctionRoot | null {
  let current = node.getParent();
  while (current !== undefined) {
    if (isFunctionRoot(current)) {
      return current as FunctionRoot;
    }
    current = current.getParent();
  }
  return null;
}
