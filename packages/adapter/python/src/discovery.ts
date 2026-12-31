/**
 * Finds decorated routes and turns each one into a `RawCodeStructure`, and
 * collects the client units for outgoing requests alongside them.
 *
 * Every decorated definition in the file is classified, wherever it is
 * written. One a pack's pattern accepts becomes a unit per HTTP method and
 * per mount. The path is the decorator's first argument with the router
 * prefixes in front of it. The status and body shape come from decorator
 * keywords, the return annotation, and each return or raise in the body.
 * A route that cannot be read keeps its name and gets no path, so it pairs
 * with nothing.
 */

import { dispatchByType, restBinding } from "@suss/behavioral-ir";
import {
  absentReading,
  andThenReading,
  effectsFiringOn,
  firstWrittenReading,
  unreadableReading,
  valueToReadFurtherFrom,
  walkDescendants,
  writtenReading,
} from "@suss/extractor";
import {
  pathsEndingIn,
  pathsUnder,
  patternHole,
  rangedHole,
} from "@suss/ir-core";
import { joinedTablePath, methodsReadBy } from "@suss/recognize";
import { fileOfKey, noteKeyRead } from "@suss/resolution";
import {
  constantOf,
  literalOf,
  pathOf,
  takenOverUnread,
  unreadInRoutePattern,
} from "@suss/values";

import {
  annotationToShape,
  callInAnnotation,
  collectedDefinitions,
  collectedUnsettled,
  createAnnotationContext,
  reachesModel,
  readAs,
  readForValidation,
  requestContextApart,
  shapeFromExpression,
} from "./annotations.js";
import {
  bodyStatements,
  children,
  field,
  parameterNameAndType,
  rangeOf,
  spanOf,
  stringLiteralValue,
  stripDecorators,
} from "./ast.js";
import { checkBefore } from "./checkingDecorators.js";
import { clientCallReceivers, clientCallUnits } from "./clientCalls.js";
import { readCallArguments } from "./decorators.js";
import { libraryClassRaised, withStatusAttribute } from "./exceptionClasses.js";
import { inModule } from "./factSource.js";
import { nodeId } from "./facts/values.js";
import { enqueueEffects, enqueuesAmong } from "./jobQueues.js";
import { plainResponse, REQUEST, responseReadingOf } from "./modelKeys.js";
import {
  bodyTerminals,
  enumerateBodyBranches,
  returnStatements,
} from "./paths/bodyBranches.js";
import { effectSitesIn, invocationSites } from "./paths/effects.js";
import {
  raisedResponses,
  returnedResponseBody,
  returnedResponseName,
  returnedResponseStatus,
  returnedResponseStatusArgument,
  returnsLibraryResponse,
  statusNumberOf,
} from "./paths/raisedResponses.js";
import { returnedBodyShape } from "./paths/returnedShape.js";
import { type StatusWrite, statusWritesIn } from "./paths/statusWrites.js";
import { askFileSources, slotProvenance } from "./provenance.js";
import { ownerClassOf } from "./reach/resolveCallee.js";
import {
  routeVerdict,
  unreadDependency,
  wholeRequest,
} from "./requestValidation.js";
import { isSentThroughModel } from "./returnedModel.js";
import { resolveName, scopeAt } from "./scope.js";
import { stdlibEffects } from "./stdlib/dispatch.js";
import { bodyStorage, declaredCallIds, type StorageLookup } from "./storage.js";
import {
  askWrittenValues,
  evaluatedValue,
  importOriginsOf,
  moduleOf,
  nodeOfResolutionKey,
  parameterDefaults,
} from "./values/evaluator.js";
import { peelValue } from "./values/lowering.js";
import { originOf } from "./values/origin.js";

import type {
  DispatchTable,
  Effect,
  RaisedClass,
  TypeShape,
  UnsettledKeys,
  ValueRef,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  BodyContent,
  ChosenReading,
  DefaultedReading,
  ExtractorOptions,
  PackTally,
  PlacedEffect,
  RawBranch,
  RawCodeStructure,
  RawParameter,
  RawProvenance,
  Reading,
  SourceRange,
  UncertainPath,
  UnreadPath,
} from "@suss/extractor";
import type { HoleRange } from "@suss/ir-core";
import type { AnnotationContext } from "./annotations.js";
import type { BoundPythonFile } from "./boundFiles.js";
import type { DecoratorClassification } from "./decorators.js";
import type { ImportedDefinitionLookup } from "./importedDefinitions.js";
import type { ResponseReading } from "./modelKeys.js";
import type {
  DecoratedClassRoute,
  DecoratedFunctionRoute,
  ParameterSource,
  PyStatusCall,
  PythonDiscoveryPattern,
  PythonPack,
  RequestChecks,
} from "./pack.js";
import type { PyNode } from "./parser.js";
import type { BodyTerminal, TerminalBranch } from "./paths/bodyBranches.js";
import type { EffectAt, InvocationSite } from "./paths/effects.js";
import type {
  DeclaredInput,
  FilledParameters,
  RequestVerdict,
} from "./requestValidation.js";
import type { RouteModel } from "./returnedModel.js";
import type {
  DeclaredRoute,
  DeclaredRouteIndex,
  PrefixDoubt,
} from "./routeTables.js";
import type { ModuleBinding, Scope } from "./scope.js";
import type { PythonWrapperIndex, RouteWrapperQuery } from "./wrappers.js";

export interface DiscoveryOptions {
  packs: PythonPack[];
  /** Repo-relative or absolute path recorded on each summary's `location.file`. */
  filePath: string;
  /** The routes the run's route tables found. Without it, no pattern finds any. */
  routes?: DeclaredRouteIndex;
  /** Under "strict" a route whose unit cannot be built stops the run instead of abstaining. */
  gapHandling?: ExtractorOptions["gapHandling"];
  /** What a pack needs to decide that a call talks to the database. Absent when no pack declares storage. */
  storage?: StorageLookup | undefined;
  /** The file's absolute path, which module resolution needs. `filePath` may be shortened for display. */
  absoluteFile?: string | undefined;
  /** The project's facts, so the rules can say what an object no scope has a binding for was built by. */
  facts?: Database | undefined;
  /** What the project registered around its routes. Absent when no pack declares a wrapper form, or when a caller reads one file on its own. */
  wrappers?: PythonWrapperIndex | undefined;
  /** Where a name another file defines is written, so an imported model or alias reads as the class or value behind it. Absent when a caller reads one file on its own. */
  importedDefinition?: ImportedDefinitionLookup | undefined;
  /** Every file in the run by absolute path, so an inherited class method written in another file keeps its own scope and location. */
  filesByPath?: ReadonlyMap<string, BoundPythonFile> | undefined;
  /** Storage lookup for a file other than the one being discovered, when a class inherits a method from there. */
  storageFor?:
    | ((file: BoundPythonFile) => StorageLookup | undefined)
    | undefined;
  /** Each pack's tally, which a hook that throws is charged to. */
  tallies?: ReadonlyMap<string, PackTally> | undefined;
}

/** One decorated definition, with the decorators written over it, top first. */
interface DecoratedStatement {
  stmt: PyNode;
  decorators: PyNode[];
}

/**
 * What a route's own conventions and its wrappers read off the decorator
 * that declares it, with the key of its call and of the router the route
 * table says it is made on.
 */
export type RouteDecorator = Pick<
  DecoratorClassification,
  "range" | "objectName" | "args" | "keywordArgs"
> & { key: string; router: string | null };

/**
 * Every decorated definition in the file, wherever it is written. A route
 * can be declared anywhere Python allows a statement, so the walk visits
 * every node instead of a list of places a route might be.
 */
function decoratedNodes(root: PyNode): DecoratedStatement[] {
  const found: DecoratedStatement[] = [];
  walkDescendants<PyNode, null>(root, null, children, {
    at: (node) => {
      if (node.type !== "decorated_definition") {
        return;
      }
      found.push({ stmt: node, decorators: stripDecorators(node).decorators });
    },
    into: () => null,
  });
  return found;
}

export function discoverUnits(
  root: PyNode,
  module: ModuleBinding,
  options: DiscoveryOptions,
): RawCodeStructure[] {
  const decorated = decoratedNodes(root);
  const requested = methodsReadBy(
    options.packs.flatMap((pack) => pack.requestRecognizers ?? []),
  );
  askWrittenValues(clientCallReceivers(root, module, requested), options.facts);
  if (options.facts !== undefined) {
    askFileSources(
      routedFunctions(decorated, options),
      options.facts,
      options.storage,
    );
  }
  return [
    ...decorated.flatMap((decoratedStatement) =>
      decoratedUnits(decoratedStatement, module, options),
    ),
    ...clientCallUnits(root, options.packs, {
      filePath: options.filePath,
      factsPath: options.absoluteFile,
      facts: options.facts,
      tallies: options.tallies,
    }),
  ];
}

/**
 * The functions a pattern's decorator is written on, and the methods of
 * a class one is written on: the bodies whose units ask where their
 * values came from.
 */
function routedFunctions(
  decorated: readonly DecoratedStatement[],
  options: DiscoveryOptions,
): PyNode[] {
  return decorated.flatMap(({ stmt, decorators }) => {
    const { definition } = stripDecorators(stmt);
    const routes = decorators.flatMap((decorator) =>
      declaredRoutesOf(decorator, definition, options),
    );
    if (routes.length === 0) {
      return [];
    }
    if (definition.type !== "class_definition") {
      return [definition];
    }
    const own = definition.descendantsOfType("function_definition");
    const ownIds = new Set(own.map((node) => node.id));
    const inherited = routes.flatMap((route) => {
      const node =
        route.handler === undefined
          ? null
          : nodeOfResolutionKey(route.handler, options.facts);
      return node?.type === "function_definition" && !ownIds.has(node.id)
        ? [node]
        : [];
    });
    return [...own, ...inherited];
  });
}

function decoratedUnits(
  decoratedStatement: DecoratedStatement,
  module: ModuleBinding,
  options: DiscoveryOptions,
): RawCodeStructure[] {
  const { stmt, decorators } = decoratedStatement;
  const units: RawCodeStructure[] = [];
  const { definition } = stripDecorators(stmt);
  for (const decorator of decorators) {
    for (const pack of options.packs) {
      for (const pattern of pack.discovery) {
        units.push(
          ...unitsFor(pattern, pack, decorator, definition, module, options),
        );
      }
    }
  }
  return units;
}

/** What the run's route tables say a decorator declares, for every pattern. */
function declaredRoutesOf(
  decoratorNode: PyNode,
  definition: PyNode,
  options: DiscoveryOptions,
): DeclaredRoute[] {
  return options.packs.flatMap((pack) =>
    pack.discovery.flatMap((pattern) =>
      routesDeclaredBy(pattern, decoratorNode, definition, options),
    ),
  );
}

/** The definition each pattern's routes are written as: a function for FastAPI's, a class for flask-restx's. */
const ROUTE_DEFINITIONS: Readonly<
  Record<PythonDiscoveryPattern["type"], string>
> = {
  decoratedFunctionRoute: "function_definition",
  decoratedClassRoute: "class_definition",
};

/** What one pattern's route table says a decorator declares, which is nothing unless it is a call written over the kind of definition the pattern routes. */
function routesDeclaredBy(
  pattern: PythonDiscoveryPattern,
  decoratorNode: PyNode,
  definition: PyNode,
  options: DiscoveryOptions,
): DeclaredRoute[] {
  const call = decoratorNode.namedChild(0);
  if (
    options.routes === undefined ||
    call?.type !== "call" ||
    definition.type !== ROUTE_DEFINITIONS[pattern.type]
  ) {
    return [];
  }
  return options.routes.routesAt(
    pattern,
    nodeId(options.absoluteFile ?? options.filePath, call),
  );
}

function unitsFor(
  pattern: PythonDiscoveryPattern,
  pack: PythonPack,
  decorator: PyNode,
  definition: PyNode,
  module: ModuleBinding,
  options: DiscoveryOptions,
): RawCodeStructure[] {
  const routes = routesDeclaredBy(pattern, decorator, definition, options);
  if (routes.length === 0) {
    return [];
  }
  const declared = routeDecoratorOf(decorator, routes, options);
  const table: DispatchTable<PythonDiscoveryPattern, RawCodeStructure[]> = {
    decoratedClassRoute: (p) =>
      classRouteUnits(p, pack, routes, declared, definition, module, options),
    decoratedFunctionRoute: (p) =>
      functionRouteUnits(
        p,
        pack,
        routes,
        declared,
        definition,
        module,
        options,
      ),
  };
  return dispatchByType(table, pattern);
}

/**
 * What a route's conventions read off the decorator: its own arguments,
 * with the object the library call is made on, which is the decorator's
 * own receiver, or the one the call a project wrapper returns is made on.
 */
function routeDecoratorOf(
  decoratorNode: PyNode,
  routes: readonly DeclaredRoute[],
  options: DiscoveryOptions,
): RouteDecorator {
  const call = decoratorNode.namedChild(0);
  const argumentList = call === null ? null : field(call, "arguments");
  const written =
    argumentList?.type === "argument_list"
      ? readCallArguments(argumentList)
      : { args: [], keywordArgs: {} };
  const through = routes[0]?.through;
  const made =
    through === undefined ? call : nodeOfResolutionKey(through, options.facts);
  const object = made === null ? null : calledOn(made);
  return {
    range: rangeOf(decoratorNode),
    objectName: object?.type === "identifier" ? object.text : null,
    key:
      call === null
        ? ""
        : nodeId(options.absoluteFile ?? options.filePath, call),
    router: routes[0]?.router ?? null,
    ...written,
  };
}

/** The object a call is made on, `ns` in `ns.route(path)`, or null for a call made on none. */
function calledOn(call: PyNode): PyNode | null {
  const callee = call.type === "call" ? field(call, "function") : null;
  return callee?.type === "attribute" ? field(callee, "object") : null;
}

/** A route's path as its decorator states it, and the holes in it that are values suss couldn't read. */
interface PathArgument {
  path: string;
  unreadParts: readonly string[];
}

/** The library requires a path here, so a first argument nobody can read is unreadable rather than absent. */
function readPathArgument(
  classification: Pick<RouteDecorator, "args" | "range">,
  options: DiscoveryOptions,
): Reading<PathArgument> {
  const first = classification.args[0];
  if (first !== undefined) {
    const value = evaluatedValue(first.node, options.facts);
    const path = literalOf(value) ?? pathOf(value);
    if (path !== undefined) {
      const unreadParts = unreadInRoutePattern(value);
      return writtenReading({ path, unreadParts }, classification.range);
    }
  }

  return unreadableReading(
    "The path in this route's decorator is not a string literal, so the binding has no path and doesn't pair with anything",
    classification.range,
  );
}

interface PathTemplateReading {
  path: string;
  paramNames: ReadonlySet<string>;
  /** The converter of each parameter written with one, `int` in `{id:int}`. */
  converters: ReadonlyMap<string, string>;
}

type PathTemplateReader = (path: string) => PathTemplateReading;

const NO_PATH_PARAMS: Omit<PathTemplateReading, "path"> = {
  paramNames: new Set(),
  converters: new Map(),
};

/**
 * `template` captures the parameter's name in the group `name`, and its
 * converter, when it has one, in the group `converter`. A converter
 * `ranges` lists takes that many segments, and any other takes one.
 */
function templateReader(
  template: RegExp,
  ranges: Readonly<Record<string, HoleRange>>,
): PathTemplateReader {
  return (path) => {
    const names: string[] = [];
    const converters = new Map<string, string>();
    const canonical = path.replace(template, (...match: unknown[]) => {
      const { name = "", converter = "" } = match.at(-1) as Record<
        string,
        string | undefined
      >;
      names.push(name);
      if (converter !== "") {
        converters.set(name, converter);
      }

      const range = Object.hasOwn(ranges, converter)
        ? ranges[converter]
        : undefined;
      return range === undefined ? patternHole(name) : rangedHole(name, range);
    });
    return { path: canonical, paramNames: new Set(names), converters };
  };
}

/**
 * `braces` follows Starlette's `PARAM_REGEX`, `flaskConverters` follows
 * Werkzeug's `_part_re`. Each library's `path` converter takes the rest
 * of the path, slashes included: Starlette's matches nothing too, and
 * Werkzeug's needs at least one character.
 */
const PATH_TEMPLATE_READERS: Record<string, PathTemplateReader> = {
  braces: templateReader(
    /\{(?<name>[A-Za-z_]\w*)(?::(?<converter>[A-Za-z_]\w*))?\}/g,
    { path: "any" },
  ),
  flaskConverters: templateReader(
    /<(?:(?<converter>[A-Za-z_]\w*)(?:\(.*?\))?:)?(?<name>[A-Za-z_]\w*)>/g,
    { path: "many" },
  ),
};

/** A path the library writes, as a route path, read the way the pattern reads its routes' paths. */
export function routePathIn(
  pattern: PythonDiscoveryPattern,
  path: string,
): string {
  const syntax = pattern.pathParamSyntax;
  const reader =
    syntax === undefined ? undefined : PATH_TEMPLATE_READERS[syntax];
  return reader === undefined ? path : reader(path).path;
}

function readPathTemplate(
  pattern: PythonDiscoveryPattern,
  path: string,
  range: SourceRange,
): Reading<PathTemplateReading> {
  const syntax = pattern.pathParamSyntax;
  if (syntax === undefined) {
    return writtenReading({ path, ...NO_PATH_PARAMS }, range);
  }

  const reader = PATH_TEMPLATE_READERS[syntax];
  if (reader === undefined) {
    return unreadableReading(
      `The route's pack declares path-parameter syntax "${syntax}", which this adapter has no reader for, so the binding has no path and doesn't pair with anything`,
      range,
    );
  }

  return writtenReading(reader(path), range);
}

/**
 * One unit for each method of the class the table serves, under each
 * prefix its route is served at. The table serves a method under its
 * name upper-cased, which is how its routes are told apart here.
 */
function classRouteUnits(
  pattern: DecoratedClassRoute,
  pack: PythonPack,
  routes: readonly DeclaredRoute[],
  classification: RouteDecorator,
  classNode: PyNode,
  module: ModuleBinding,
  options: DiscoveryOptions,
): RawCodeStructure[] {
  // The path is all a class decorator says about the route, so a class
  // whose path cannot be read is not discovered at all.
  const pathArgument = readPathArgument(classification, options);
  if (pathArgument.kind !== "written") {
    return [];
  }

  const className = field(classNode, "name")?.text;
  const bodyNode = field(classNode, "body");
  const classScope = module.scopeFor.get(classNode.id);
  if (
    className === undefined ||
    bodyNode === null ||
    classScope === undefined
  ) {
    return [];
  }

  const units: RawCodeStructure[] = [];
  const emitMethod = (
    route: DeclaredRoute,
    { methodName, ...written }: ClassMethod,
  ): void => {
    for (const entry of declaredRoutePaths(pattern, pathArgument, route)) {
      units.push(
        ...routeUnitOrAbstention(
          {
            ...written,
            pack,
            name: `${className}.${methodName}`,
            exportPath: [className, methodName],
            method: route.method,
            ...entry,
            requestBodyFromAnnotatedClass:
              pattern.annotatedClassIsRequestBody === true,
            pattern,
            responseStatusCalls: pattern.responseStatusCalls ?? [],
            facts: options.facts,
            injectedCallees: new Set(pattern.injectedParameterCallees ?? []),
            skipReceiverParam: true,
            responseShape: absentReading,
            statusCode: defaultedStatus(
              absentReading,
              pattern.defaultStatusCode,
            ),
            importedDefinition: options.importedDefinition,
            wrappers: wrappersAround(
              pattern,
              pack,
              classification,
              written.definitionNode,
              written.module,
              options,
            ),
          },
          options,
        ),
      );
    }
  };

  const ownMethods = new Set<string>();
  for (const stmt of bodyStatements(bodyNode)) {
    const { definition: maybeMethod } = stripDecorators(stmt);
    if (maybeMethod.type !== "function_definition") {
      continue;
    }
    const methodName = field(maybeMethod, "name")?.text;
    const route =
      methodName === undefined
        ? undefined
        : routes.find((one) => one.method === methodName.toUpperCase());
    if (route === undefined || methodName === undefined) {
      continue;
    }
    ownMethods.add(route.method);
    emitMethod(route, {
      methodName,
      definitionNode: maybeMethod,
      enclosingScope: classScope,
      module,
      filePath: options.filePath,
      storage: options.storage,
    });
  }

  for (const route of routes) {
    if (ownMethods.has(route.method) || route.handler === undefined) {
      continue;
    }
    const inherited = inheritedClassMethod(route.handler, module, options);
    if (inherited !== null) {
      emitMethod(route, inherited);
    }
  }
  return units;
}

/** A method a class serves, with the scope and the file it is written in. */
interface ClassMethod {
  readonly methodName: string;
  readonly definitionNode: PyNode;
  readonly enclosingScope: Scope;
  readonly module: ModuleBinding;
  readonly filePath: string;
  readonly storage: StorageLookup | undefined;
}

/** The method a class inherits from a base class, which may be in another file. */
function inheritedClassMethod(
  handlerKey: string,
  currentModule: ModuleBinding,
  options: DiscoveryOptions,
): ClassMethod | null {
  const node = nodeOfResolutionKey(handlerKey, options.facts);
  if (node?.type !== "function_definition") {
    return null;
  }
  const methodName = field(node, "name")?.text;
  if (methodName === undefined) {
    return null;
  }
  const handlerFile = fileOfKey(handlerKey);
  if (handlerFile === (options.absoluteFile ?? options.filePath)) {
    return {
      methodName,
      definitionNode: node,
      enclosingScope: scopeAroundMethod(node, currentModule),
      module: currentModule,
      filePath: options.filePath,
      storage: options.storage,
    };
  }

  const boundFile = options.filesByPath?.get(handlerFile);
  if (boundFile === undefined) {
    return null;
  }

  if (options.facts !== undefined) {
    noteKeyRead(options.facts, boundFile.file);
  }

  return {
    methodName,
    definitionNode: node,
    enclosingScope: scopeAroundMethod(node, boundFile.module),
    module: boundFile.module,
    filePath: boundFile.displayPath,
    storage: options.storageFor?.(boundFile) ?? options.storage,
  };
}

/** The scope of the class a method is written in. */
function scopeAroundMethod(method: PyNode, module: ModuleBinding): Scope {
  const owner = ownerClassOf(method);
  return (
    (owner === null ? undefined : module.scopeFor.get(owner.id)) ??
    module.moduleScope
  );
}

/** Where a route is served at one of its paths. */
interface RoutePathEntry {
  /** The boundary binding only gets a path when this came back written. */
  routePath: Reading<PathTemplateReading>;
  /** Set when several mounts serve the router and this is one of them. */
  mount?: { siblings: number; prefix: string };
  /** Where the route sits in its router's registration order. */
  routeOrder?: { readonly router: string; readonly at: number };
  /** Set when the path may be missing a prefix or have the wrong one. */
  uncertainPath?: UncertainPath;
  /** Set when a part of the path wasn't read, which leaves the binding without one. */
  unreadPath?: UnreadPath;
  /** The holes in the path that are values suss couldn't read, and not path parameters. */
  unreadPathParts?: readonly string[];
}

/** What a route says when the router it is declared on gives it no path, with the reason worded to follow "the router this route is declared on". */
function routerUnread(reason: string): string {
  return `The router this route is declared on ${reason}, so the binding has no path and doesn't pair with anything`;
}

/** The same, for a route that keeps the part of its path that read. */
function pathInDoubt(reason: string): UncertainPath {
  return {
    why: `The router this route is declared on ${reason}, so the path here may be missing a prefix or have the wrong one`,
    missingPrefix: true,
  };
}

/**
 * What is known of a path whose prefix wasn't read: that it has one of
 * these ends. One that starts inside a segment, `s/list` after an unread
 * `/order`, counts from the first whole segment.
 */
function knownEnd(
  pattern: PythonDiscoveryPattern,
  ends: readonly string[] | null,
  reason: string,
): UnreadPath {
  return {
    why: `the router this route is declared on ${reason}`,
    ...(ends === null
      ? {}
      : {
          fits: ends.map((end) =>
            pathsEndingIn(routePathIn(pattern, end.replace(/^[^/]+/, ""))),
          ),
        }),
  };
}

/** What is known of a path the decorator doesn't give, from the prefix in front of it. A `doubt` means the prefix wasn't read either. */
function knownStart(
  pattern: PythonDiscoveryPattern,
  prefix: string,
  doubt: PrefixDoubt | undefined,
): UnreadPath {
  const start = pathsUnder(routePathIn(pattern, prefix));
  return {
    why: "the path in this route's decorator is not a string literal",
    ...(doubt !== undefined || start === pathsUnder("")
      ? {}
      : { fits: [start] }),
  };
}

/**
 * The paths a route a table found is served at: one for each prefix it
 * is served under, each saying which mount it is when there are several
 * (#689), or no path, saying why.
 */
function declaredRoutePaths(
  pattern: PythonDiscoveryPattern,
  pathArgument: Reading<PathArgument>,
  route: DeclaredRoute,
): RoutePathEntry[] {
  const { table } = pattern.routes;
  const { path: written, unreadParts } =
    pathArgument.kind === "written"
      ? pathArgument.value
      : { path: null, unreadParts: [] };
  const unreadIn =
    unreadParts.length === 0 ? {} : { unreadPathParts: unreadParts };
  if (route.kind === "unread") {
    return [
      {
        ...unreadIn,
        routePath: andThenReading(pathArgument, (_path, range) =>
          unreadableReading(routerUnread(route.reason), range),
        ),
        unreadPath: knownEnd(
          pattern,
          written === null ? null : [written],
          route.reason,
        ),
      },
    ];
  }
  const siblings = route.prefixes.length;
  return route.prefixes.map(({ prefix, doubt, routeOrder }) => {
    // `@ns.route("")` below a prefix that wasn't read leaves nothing, and
    // a binding can't have an empty path.
    const nothing = doubt === undefined ? "" : "/";
    const routePath = andThenReading(
      andThenReading(pathArgument, ({ path }, range) =>
        writtenReading(joinedTablePath(table, prefix, path) || nothing, range),
      ),
      (path, range) => readPathTemplate(pattern, path, range),
    );
    const at = {
      ...unreadIn,
      routePath,
      ...(siblings === 1 ? {} : { mount: { siblings, prefix } }),
      ...(routeOrder === undefined ? {} : { routeOrder }),
    };
    if (written === null) {
      return { ...at, unreadPath: knownStart(pattern, prefix, doubt) };
    }

    if (doubt === undefined || routePath.kind !== "written") {
      return at;
    }

    const ends =
      doubt.below?.map((below) => joinedTablePath(table, below, written)) ??
      null;
    return {
      ...at,
      uncertainPath: pathInDoubt(doubt.why),
      unreadPath: knownEnd(pattern, ends, doubt.why),
    };
  });
}

/** If the status keyword does not come to a number, falling back to the library's default would claim a status the running app does not return. */
function readStatusCode(
  pattern: DecoratedFunctionRoute,
  classification: RouteDecorator,
  options: { module: ModuleBinding; facts: Database | undefined },
): Reading<number> {
  if (pattern.statusCodeKeyword === undefined) {
    return absentReading;
  }

  const arg = classification.keywordArgs[pattern.statusCodeKeyword];
  if (arg === undefined) {
    return absentReading;
  }

  const status = statusNumberOf(arg.node, {
    ...options,
    constants: pattern.statusCodeConstants ?? {},
  });
  if (status !== null) {
    return writtenReading(status, classification.range);
  }

  return unreadableReading(
    "The status this route's decorator states does not come to a number here, so the response has no status here",
    classification.range,
  );
}

/** Flask takes the status off the tuple as an int, or off the front of a string like "201 CREATED". */
function statusFromReturnedValue(
  node: PyNode | undefined,
  facts: Database | undefined,
): number | null {
  if (node === undefined) {
    return null;
  }
  const value = evaluatedValue(node, facts);
  if (takenOverUnread(value)) {
    return null;
  }
  const number = constantOf(value);
  if (typeof number === "number") {
    return Number.isInteger(number) ? number : null;
  }

  const text = literalOf(value);
  if (text === null) {
    return null;
  }
  const digits = /^(\d{3})\b/.exec(text.trim());
  return digits === null ? null : Number.parseInt(digits[1] as string, 10);
}

/** What a returned value says about the status: a number, nothing, or unreadable. */
type ReturnedStatus =
  | { kind: "status"; value: number; doubt?: string }
  | { kind: "none" }
  | { kind: "unreadable" };

/** A tuple, written with its parentheses or without. */
const TUPLES = new Set(["expression_list", "tuple"]);

/** The second item of a returned tuple, where Flask reads the status. */
function statusInTuple(returned: PyNode | null): PyNode | null {
  const second =
    returned !== null && TUPLES.has(returned.type)
      ? (children(returned)[1] ?? null)
      : null;
  // `return body, {"X-Total": "3"}` gives headers there and no status.
  return second?.type === "dictionary" ? null : second;
}

/** The status in a returned tuple, `return body, 201`. */
function statusOfTuple(
  returned: PyNode,
  facts: Database | undefined,
): ReturnedStatus {
  const written = statusInTuple(returned);
  if (written === null) {
    return { kind: "none" };
  }
  const status = statusFromReturnedValue(written, facts);
  return status === null
    ? { kind: "unreadable" }
    : { kind: "status", value: status };
}

/** The values an expression may give back: each side of a conditional, or the expression itself. */
function alternativesOf(value: PyNode): PyNode[] {
  const peeled = peelValue(value);
  if (peeled.type !== "conditional_expression") {
    return [peeled];
  }
  const [whenTrue, , whenFalse] = children(peeled);
  return [whenTrue, whenFalse].flatMap((arm) =>
    arm === undefined ? [] : alternativesOf(arm),
  );
}

/** One answer for several values, which is unreadable unless they all say the same. A doubt about any of them is kept. */
function agreedStatus(statuses: readonly ReturnedStatus[]): ReturnedStatus {
  const [first] = statuses;
  if (first === undefined) {
    return { kind: "none" };
  }
  const agree = statuses.every(
    (one) =>
      one.kind === first.kind &&
      (one.kind !== "status" ||
        (first.kind === "status" && one.value === first.value)),
  );
  if (!agree) {
    return { kind: "unreadable" };
  }
  return (
    statuses.find((one) => one.kind === "status" && one.doubt !== undefined) ??
    first
  );
}

/** What every terminal in one body reads the same way. */
export interface TerminalContext {
  pattern: PythonDiscoveryPattern;
  responseShape: DefaultedReading<TypeShape>;
  declaredStatus: DefaultedReading<number>;
  module: ModuleBinding;
  facts: Database | undefined;
  /** The response model the library sends each returned value through. Absent when it sends what the handler returns. */
  model?: RouteModel;
}

/**
 * The status a return states: one a returned response object was built
 * with, or one off the tuple where the library reads that. A return that
 * says nothing keeps whatever the decorator declared, unless the library
 * reads the tuple, in which case a bare return is the library default.
 */
function returnStatusReading(
  read: ReturnedStatus,
  range: SourceRange,
  ctx: TerminalContext,
): Reading<number> {
  if (read.kind === "status") {
    return writtenReading(read.value, range);
  }
  if (read.kind === "unreadable") {
    return unreadableReading(
      "This return gives a status this reading cannot resolve to a number, so this outcome has no status here",
      range,
    );
  }
  return plainReturnStatus(ctx);
}

/**
 * The status a plain value is sent with, which is the decorator's. What
 * the body's other returns send never changes it. A library that reads
 * the tuple sends its own default instead.
 */
function plainReturnStatus(ctx: TerminalContext): Reading<number> {
  return ctx.pattern.statusFromReturnedTuple === true
    ? absentReading
    : ctx.declaredStatus.reading;
}

export function returnBranch(
  statement: PyNode,
  ctx: TerminalContext,
): TerminalBranch {
  const read = statusOfReturnIn(statement, ctx.pattern, ctx);
  const range = rangeOf(statement);
  const branch = responseBranchAt(
    range,
    returnStatusReading(read, range, ctx),
    returnBodyReading(statement, ctx),
    ctx,
  );
  return read.kind === "status" && read.doubt !== undefined
    ? {
        ...branch,
        terminal: { ...branch.terminal, statusDoubt: read.doubt },
      }
    : branch;
}

/**
 * The body a return sends. A library response it returns sends its own
 * body, and a value that goes through the response model is sent as the
 * model. Any other value is its own body, or the route's declared body
 * when there is no model and the value doesn't settle.
 */
function returnBodyReading(
  statement: PyNode,
  ctx: TerminalContext,
): Reading<TypeShape> {
  const response = returnedResponseBody(statement, {
    calls: ctx.pattern.responseConstructors ?? [],
    module: ctx.module,
    facts: ctx.facts,
  });
  if (response !== null) {
    return response;
  }
  const written = returnedBodyShape(statement, ctx.facts, {
    statusFromTuple: ctx.pattern.statusFromReturnedTuple === true,
  });
  if (
    ctx.model !== undefined &&
    isSentThroughModel(statement, written, ctx.model)
  ) {
    return ctx.responseShape.reading;
  }
  if (written !== null) {
    return writtenReading(written, rangeOf(statement));
  }
  return ctx.model === undefined ? ctx.responseShape.reading : absentReading;
}

/**
 * A route body that runs off its end returns None, which the library
 * sends the same way as a bare `return`.
 */
function fallthroughBranch(
  definitionNode: PyNode,
  ctx: TerminalContext,
): TerminalBranch {
  return responseBranchAt(
    rangeOf(definitionNode),
    plainReturnStatus(ctx),
    ctx.responseShape.reading,
    ctx,
  );
}

/**
 * The same end when suss couldn't read the body's paths, so the run may
 * never get there. It has a status only when every return sends that
 * status as well, because the route may not send it otherwise.
 */
function fallthroughUnproven(
  definitionNode: PyNode,
  ctx: TerminalContext,
): TerminalBranch {
  const range = rangeOf(definitionNode);
  return responseBranchAt(
    range,
    everyReturnSendsPlainStatus(definitionNode, ctx)
      ? plainReturnStatus(ctx)
      : unreadableReading(
          "suss couldn't tell whether this route can run past its last line without returning, so that outcome has no status here",
          range,
        ),
    ctx.responseShape.reading,
    ctx,
  );
}

function responseBranchAt(
  range: SourceRange,
  status: Reading<number>,
  body: Reading<TypeShape>,
  ctx: TerminalContext,
): TerminalBranch {
  return {
    terminal: {
      kind: "response",
      // These stay null here. The extractor fills them in from the two
      // readings below.
      statusCode: null,
      body: { typeText: null, shape: null },
      exceptionType: null,
      message: null,
      component: null,
      renderTree: null,
      delegateTarget: null,
      emitEvent: null,
      location: range,
    },
    statusCodeReading: {
      reading: status,
      ...(ctx.declaredStatus.libraryDefault !== undefined
        ? { libraryDefault: ctx.declaredStatus.libraryDefault }
        : {}),
    },
    bodyShapeReading: { reading: body },
    location: range,
  };
}

/**
 * A raise says its own status, so no reading is handed over for the
 * extractor to collapse and the library default has nothing to apply to.
 */
function terminalBranchOf(
  found: BodyTerminal,
  ctx: TerminalContext,
): TerminalBranch {
  const table: DispatchTable<BodyTerminal, TerminalBranch> = {
    return: (variant) => returnBranch(variant.statement, ctx),
    raise: (variant) => ({
      terminal: variant.terminal,
      location: rangeOf(variant.statement),
    }),
    // A route has no continuation, so none is ever collected for it.
    continuation: (variant) => returnBranch(variant.statement, ctx),
  };
  return dispatchByType(table, found);
}

interface PerTerminalOptions {
  definitionNode: PyNode;
  effects: readonly InvocationSite[];
  responseStatusCalls: readonly PyStatusCall[];
  ctx: TerminalContext;
}

/**
 * One branch per terminal the body writes, and one for running off its
 * end, with the conditions that gate each. Null when that comes to a
 * single branch, and then the caller keeps the single declared branch.
 */
function branchesPerTerminal(options: PerTerminalOptions): RawBranch[] | null {
  const body = field(options.definitionNode, "body");
  const raised = raisedResponses(body, {
    calls: options.responseStatusCalls,
    module: options.ctx.module,
    facts: options.ctx.facts,
    constants: options.ctx.pattern.statusCodeConstants ?? {},
  });
  const terminals = bodyTerminals(body, raised);
  const sets = statusSetsIn(options.definitionNode, options.ctx);
  // A body that sets a status and runs off the end sends that status.
  const saysNothing = terminals.length === 0 && sets.writes.length === 0;
  if (body === null || saysNothing) {
    return null;
  }

  const branches = enumerateBodyBranches({
    body,
    terminals,
    raised,
    effects: options.effects,
    branchOf: (found) => terminalBranchOf(found, options.ctx),
    fallthrough: fallthroughBranch(options.definitionNode, options.ctx),
    fallthroughUnproven: () =>
      fallthroughUnproven(options.definitionNode, options.ctx),
    facts: options.ctx.facts,
    statusWrites: sets.writes,
    sendsStatusOf: (found) => statusSentFrom(found, sets, options.ctx),
  });
  const [only] = branches;
  const alwaysRaises = only?.terminal.kind === "throw";
  return branches.length > 1 ||
    alwaysRaises ||
    (only !== undefined && saysMoreThanDeclared(only, options.ctx))
    ? branches
    : null;
}

/** The statuses a route sets on response objects, and its parameters of a class the library hands it to set one on. */
interface StatusSets {
  writes: StatusWrite[];
  injected: string[];
}

function statusSetsIn(
  definitionNode: PyNode,
  ctx: TerminalContext,
): StatusSets {
  const declared = ctx.pattern.statusWrites;
  if (declared === undefined) {
    return { writes: [], injected: [] };
  }
  const types = new Set(declared.injectedTypes ?? []);
  const injected = children(field(definitionNode, "parameters")).flatMap(
    (param) => {
      const named = parameterNameAndType(param);
      return named !== null && annotatedAs(named.typeNode, types, ctx.module)
        ? [named.name]
        : [];
    },
  );
  const writes = statusWritesIn(
    field(definitionNode, "body"),
    declared.attributes,
    {
      module: ctx.module,
      facts: ctx.facts,
      constants: ctx.pattern.statusCodeConstants ?? {},
    },
  );
  return { writes, injected };
}

/**
 * The objects whose status a terminal sends when one was set on its
 * path: the response a return gives back by name, or the parameter the
 * library hands the route when the return, or the end of the body, gives
 * back anything that is not a response with a status of its own.
 */
function statusSentFrom(
  found: BodyTerminal | null,
  sets: StatusSets,
  ctx: TerminalContext,
): readonly string[] {
  if (found === null) {
    return sets.injected;
  }
  if (found.type !== "return" || sets.writes.length === 0) {
    return [];
  }
  const options = {
    calls: ctx.pattern.responseConstructors ?? [],
    module: ctx.module,
    facts: ctx.facts,
  };
  const name = returnedResponseName(found.statement, options);
  if (name !== null) {
    return [name];
  }
  const ownStatus =
    returnsLibraryResponse(found.statement, options) ||
    statusOfReturnIn(found.statement, ctx.pattern, ctx).kind !== "none";
  return ownStatus ? [] : sets.injected;
}

/**
 * Whether a lone exit says more than the route declares: a body of its
 * own, as `return {"status": "ok"}` writes where the decorator says
 * nothing, or a status of its own, as `return Response(status_code=204)`
 * states. It is then read the same as a body with several exits.
 */
function saysMoreThanDeclared(
  branch: RawBranch,
  ctx: TerminalContext,
): boolean {
  const status = branch.statusCodeReading?.reading;
  const body = branch.bodyShapeReading?.reading;
  const ownStatus =
    status !== undefined &&
    status.kind !== "absent" &&
    status !== ctx.declaredStatus.reading;
  return (
    ownStatus || (body !== undefined && body !== ctx.responseShape.reading)
  );
}

/** What one return says about the status. A conditional says one only when both of its sides give the same. */
function statusOfReturnIn(
  statement: PyNode,
  pattern: PythonDiscoveryPattern,
  options: ReturnedStatusOptions,
): ReturnedStatus {
  const returned = statement.namedChild(0);
  return agreedStatus(
    (returned === null ? [] : alternativesOf(returned)).map((value) =>
      statusOfReturnedValue(value, pattern, options),
    ),
  );
}

/** The status one returned value says, through a response the library builds first and a tuple second. */
function statusOfReturnedValue(
  returned: PyNode,
  pattern: PythonDiscoveryPattern,
  options: ReturnedStatusOptions,
): ReturnedStatus {
  const constructed = returnedResponseStatus(returned, {
    calls: pattern.responseConstructors ?? [],
    module: options.module,
    facts: options.facts,
    constants: pattern.statusCodeConstants ?? {},
  });
  if (constructed !== null) {
    const { statusCode, doubt } = constructed;
    return statusCode.type === "literal"
      ? {
          kind: "status",
          value: statusCode.value,
          ...(doubt === undefined ? {} : { doubt }),
        }
      : { kind: "unreadable" };
  }
  return pattern.statusFromReturnedTuple === true
    ? statusOfTuple(returned, options.facts)
    : { kind: "none" };
}

interface ReturnedStatusOptions {
  module: ModuleBinding;
  facts: Database | undefined;
}

/** The expression a `return` states its status with: a returned response object's argument, or the tuple's second item where the library reads that. */
export function returnedStatusExpression(
  statement: PyNode,
  pattern: PythonDiscoveryPattern,
  options: ReturnedStatusOptions,
): PyNode | null {
  const constructed = returnedResponseStatusArgument(statement, {
    calls: pattern.responseConstructors ?? [],
    module: options.module,
    facts: options.facts,
  });
  if (constructed !== null) {
    return constructed;
  }
  return pattern.statusFromReturnedTuple === true
    ? statusInTuple(statement.namedChild(0))
    : null;
}

/** Whether every `return` in the body sends a plain value, or a response with the status a plain value is sent with. */
function everyReturnSendsPlainStatus(
  definitionNode: PyNode,
  ctx: TerminalContext,
): boolean {
  const plain = plainReturnStatus(ctx);
  const sent =
    plain.kind === "absent"
      ? ctx.declaredStatus.libraryDefault
      : valueToReadFurtherFrom(plain);
  return returnStatements(field(definitionNode, "body")).every((statement) => {
    const read = statusOfReturnIn(statement, ctx.pattern, ctx);
    return (
      read.kind === "none" || (read.kind === "status" && read.value === sent)
    );
  });
}

function defaultedStatus(
  reading: Reading<number>,
  libraryDefault: number | undefined,
): DefaultedReading<number> {
  return {
    reading,
    ...(libraryDefault === undefined ? {} : { libraryDefault }),
  };
}

/** The status a returned value is sent with when the route states none: the default of the class its decorator says to send values as, or the library's own. */
function unstatedStatus(
  pattern: DecoratedFunctionRoute,
  classification: RouteDecorator,
  module: ModuleBinding,
): number | undefined {
  const { responseClassKeyword: keyword } = pattern;
  const sentAs =
    keyword === undefined
      ? undefined
      : classification.keywordArgs[keyword]?.node;
  const origin = sentAs === undefined ? null : originOf(sentAs, module);
  const listed =
    origin === null
      ? undefined
      : pattern.responseConstructors?.find(
          ({ callee }) => callee === `${origin.module}.${origin.name}`,
        );
  return listed?.defaultStatusCode ?? pattern.defaultStatusCode;
}

function readResponseModel(
  pattern: DecoratedFunctionRoute,
  classification: RouteDecorator,
  module: ModuleBinding,
  ctx: ReturnType<typeof createAnnotationContext>,
): Reading<TypeShape> {
  if (pattern.responseModelKeyword === undefined) {
    return absentReading;
  }

  const arg = classification.keywordArgs[pattern.responseModelKeyword];
  // `None` turns the model off, which leaves what the annotation returns.
  if (arg === undefined || arg.kind === "none") {
    return absentReading;
  }

  // A name such as `Any` says that the body is unknown, which is a type.
  const shape = shapeFromExpression(arg.node, module.moduleScope, ctx);
  return shape.type === "unknown" && arg.kind !== "identifier"
    ? unreadableReading(
        "The response model this route's decorator states isn't a type suss reads, so the response is left without a body shape",
        classification.range,
      )
    : writtenReading(shape, classification.range);
}

/** How a route sends its response model. One that turns the model off sends what it returns as the library does without one. */
function responseReadingOfRoute(
  pattern: DecoratedFunctionRoute,
  classification: RouteDecorator,
  facts: Database | undefined,
): ResponseReading {
  const { responseModelOptions } = pattern;
  return modelIsTurnedOff(pattern, classification)
    ? plainResponse(responseModelOptions)
    : responseReadingOf(
        responseModelOptions,
        classification.keywordArgs,
        facts,
      );
}

/** Whether the decorator states `None`, which sends what the handler returns without a model. */
function modelIsTurnedOff(
  pattern: DecoratedFunctionRoute,
  classification: RouteDecorator,
): boolean {
  const keyword = pattern.responseModelKeyword;
  const model =
    keyword === undefined ? undefined : classification.keywordArgs[keyword];
  return model?.kind === "none";
}

/** The model a route sends what it returns through, when the response it declares is one of the library's models. */
function routeModel(
  options: BuildRouteUnitOptions,
  response: Reading<TypeShape>,
  ctx: AnnotationContext,
  unsettled: (reason: string) => void,
): RouteModel | undefined {
  const { pattern, readDeclaredModel, definitionNode, enclosingScope } =
    options;
  if (
    pattern.type !== "decoratedFunctionRoute" ||
    pattern.responseModelOptions === undefined ||
    readDeclaredModel === undefined ||
    response.kind !== "written" ||
    !reachesModel(response.value, ctx)
  ) {
    return undefined;
  }
  const validated = (as: AnnotationContext): TypeShape | null => {
    const read = firstWrittenReading([
      readDeclaredModel(as),
      readReturnAnnotation(definitionNode, enclosingScope, as),
    ]).reading;
    return read.kind === "written" ? read.value : null;
  };
  let read: ReturnType<typeof readForValidation> | null = null;
  return {
    validates: () => {
      read ??= readForValidation(ctx, validated);
      return read;
    },
    sentAsWritten: pattern.responseModelOptions.sentAsWritten,
    facts: options.facts,
    unsettled,
  };
}

function readReturnAnnotation(
  definitionNode: PyNode,
  scope: Scope,
  ctx: ReturnType<typeof createAnnotationContext>,
): Reading<TypeShape> {
  const returnTypeNode = field(definitionNode, "return_type");
  if (returnTypeNode === null) {
    return absentReading;
  }

  return writtenReading(
    annotationToShape(returnTypeNode, scope, ctx),
    rangeOf(returnTypeNode),
  );
}

function functionRouteUnits(
  pattern: DecoratedFunctionRoute,
  pack: PythonPack,
  routes: readonly DeclaredRoute[],
  classification: RouteDecorator,
  functionNode: PyNode,
  module: ModuleBinding,
  options: DiscoveryOptions,
): RawCodeStructure[] {
  const functionName = field(functionNode, "name")?.text;
  if (functionName === undefined) {
    return [];
  }

  const ctx = createAnnotationContext(
    module.scopeFor,
    options.importedDefinition ?? null,
    options.facts,
    pattern.models ?? null,
  );
  const responseReading = responseReadingOfRoute(
    pattern,
    classification,
    options.facts,
  );
  const wrappers = wrappersAround(
    pattern,
    pack,
    classification,
    functionNode,
    module,
    options,
  );
  const declaredStatuses = declaredStatusesOf(
    pattern,
    pack,
    classification,
    functionNode,
    module,
    options,
  );
  const pathArgument = readPathArgument(classification, options);
  const served = routes.flatMap((route) =>
    declaredRoutePaths(pattern, pathArgument, route).map((entry) => ({
      method: route.method,
      ...entry,
    })),
  );
  return served.flatMap((entry) =>
    routeUnitOrAbstention(
      {
        pack,
        name: functionName,
        exportPath: [functionName],
        wrapperIndex: options.wrappers,
        declaredStatuses,
        ...entry,
        requestBodyFromAnnotatedClass:
          pattern.annotatedClassIsRequestBody === true,
        pattern,
        responseStatusCalls: pattern.responseStatusCalls ?? [],
        facts: options.facts,
        injectedCallees: new Set(pattern.injectedParameterCallees ?? []),
        definitionNode: functionNode,
        enclosingScope: module.moduleScope,
        module,
        filePath: options.filePath,
        skipReceiverParam: ownerClassOf(functionNode) !== null,
        responseShape: readResponseModel(
          pattern,
          classification,
          module,
          readAs(ctx, responseReading),
        ),
        responseReading,
        ...(modelIsTurnedOff(pattern, classification)
          ? {}
          : {
              readDeclaredModel: (as) =>
                readResponseModel(pattern, classification, module, as),
            }),
        statusCode: defaultedStatus(
          readStatusCode(pattern, classification, {
            module,
            facts: options.facts,
          }),
          unstatedStatus(pattern, classification, module),
        ),
        definitionsCtx: ctx,
        storage: options.storage,
        importedDefinition: options.importedDefinition,
        wrappers,
      },
      options,
    ),
  );
}

/** The wrappers reaching one route, or none when the run has no wrapper index. */
function wrappersAround(
  pattern: PythonDiscoveryPattern,
  pack: PythonPack,
  classification: RouteDecorator,
  definitionNode: PyNode,
  module: ModuleBinding,
  options: DiscoveryOptions,
): WrapperReference[] {
  if (options.wrappers === undefined) {
    return [];
  }
  return options.wrappers.wrappersFor(
    wrapperQuery(
      pattern,
      pack,
      classification,
      definitionNode,
      module,
      options,
    ),
  );
}

/** The route as the wrapper index asks about it. */
function wrapperQuery(
  pattern: PythonDiscoveryPattern,
  pack: PythonPack,
  classification: RouteDecorator,
  definitionNode: PyNode,
  module: ModuleBinding,
  options: DiscoveryOptions,
): RouteWrapperQuery {
  return {
    pack,
    pattern,
    file: options.absoluteFile ?? options.filePath,
    module,
    classification,
    definitionNode,
  };
}

/**
 * The statuses the route's own code lists through the pattern's
 * `responsesKeyword`: on its decorator, and on each call the wrapper index
 * finds above it. A key that does not come to a number is left out.
 */
function declaredStatusesOf(
  pattern: DecoratedFunctionRoute,
  pack: PythonPack,
  classification: RouteDecorator,
  definitionNode: PyNode,
  module: ModuleBinding,
  options: DiscoveryOptions,
): number[] {
  const keyword = pattern.responsesKeyword;
  if (keyword === undefined) {
    return [];
  }
  const above =
    options.wrappers?.callsAbove(
      wrapperQuery(
        pattern,
        pack,
        classification,
        definitionNode,
        module,
        options,
      ),
    ) ?? [];
  const dictionaries = [
    classification.keywordArgs[keyword]?.node,
    ...above.map(
      (call) =>
        readCallArguments(field(call, "arguments")).keywordArgs[keyword]?.node,
    ),
  ].filter((node): node is PyNode => node?.type === "dictionary");
  const statuses = dictionaries.flatMap((dictionary) =>
    children(dictionary).flatMap((pair) => {
      const key = pair?.type === "pair" ? field(pair, "key") : null;
      const status =
        key === null
          ? null
          : statusNumberOf(key, {
              module: moduleOf(key),
              facts: options.facts,
              constants: pattern.statusCodeConstants ?? {},
            });
      return status === null ? [] : [status];
    }),
  );
  return [...new Set(statuses)].sort((a, b) => a - b);
}

interface BuildRouteUnitOptions extends RoutePathEntry {
  pack: PythonPack;
  name: string;
  exportPath: string[];
  method: string;
  requestBodyFromAnnotatedClass: boolean;
  /** The pattern the route matched, for what its returns say about the status. */
  pattern: PythonDiscoveryPattern;
  /** What the route's own decorator and parameters register around it, or nothing when the pack declares no wrapper forms. */
  wrappers?: WrapperReference[];
  /** Finds the function each dependency runs, whose parameters the library reads off the request too. */
  wrapperIndex?: PythonWrapperIndex | undefined;
  /** Statuses the route's own code lists as possible responses. */
  declaredStatuses?: number[];
  /** The library's own callables that end the request with a status. Empty when its pack declares none. */
  responseStatusCalls: readonly PyStatusCall[];
  /** The project's facts, so a status written as a name resolves the same way a path does. */
  facts?: Database | undefined;
  /** Names the pack says the library injects with, so those parameters claim no role. */
  injectedCallees: ReadonlySet<string>;
  definitionNode: PyNode;
  enclosingScope: Scope;
  module: ModuleBinding;
  filePath: string;
  skipReceiverParam: boolean;
  /** What the decorator declares. It takes precedence over the return annotation. */
  responseShape: Reading<TypeShape>;
  /** Handed to the extractor uncollapsed, so it applies the library default itself. */
  statusCode: DefaultedReading<number>;
  /** What a pack needs to decide that a call talks to the database. Absent when no pack declares storage. */
  storage?: StorageLookup | undefined;
  importedDefinition?: ImportedDefinitionLookup | undefined;
  definitionsCtx?: ReturnType<typeof createAnnotationContext>;
  /** How the route sends its response model, which the return annotation is when the decorator doesn't state one. */
  responseReading?: ResponseReading;
  /** The response model the decorator states, read in another context. Absent when the route sends what it returns, past any model. */
  readDeclaredModel?: (ctx: AnnotationContext) => Reading<TypeShape>;
}

/**
 * The return annotation is only read when the decorator gave nothing back, so a
 * class the route never declares does not get added to `definitions` as a side
 * effect of looking.
 */
function readResponseShape(
  declared: Reading<TypeShape>,
  readAnnotation: () => Reading<TypeShape>,
): ChosenReading<TypeShape> {
  if (declared.kind === "written") {
    return { reading: declared, passedOver: [] };
  }

  return firstWrittenReading([declared, readAnnotation()]);
}

/** A route that cannot be turned into a unit costs that route alone, and the run goes on. */
function routeUnitOrAbstention(
  unitOptions: BuildRouteUnitOptions,
  options: DiscoveryOptions,
): RawCodeStructure[] {
  try {
    return [buildRouteUnit(unitOptions)];
  } catch (error) {
    if (options.gapHandling === "strict") {
      throw error;
    }

    return [unbuiltRouteUnit(unitOptions, error)];
  }
}

function nullIfEmpty(value: string): string | null {
  return value === "" ? null : value;
}

/** Nothing in here reads the route again, so whatever threw the first time has nothing to throw from a second time. */
function unbuiltRouteUnit(
  unitOptions: BuildRouteUnitOptions,
  error: unknown,
): RawCodeStructure {
  const range = rangeOf(unitOptions.definitionNode);
  const message = error instanceof Error ? error.message : String(error);
  return {
    identity: {
      name: unitOptions.name,
      nameKind: "binding",
      kind: "handler",
      file: unitOptions.filePath,
      range,
      exportName: unitOptions.exportPath[0] ?? unitOptions.name,
      exportPath: unitOptions.exportPath,
    },
    boundaryBinding: restBinding({
      transport: unitOptions.pack.protocol,
      method: nullIfEmpty(unitOptions.method),
      path: null,
      recognition: unitOptions.pack.name,
    }),
    parameters: [],
    branches: [],
    bodyContent: "statements",
    dependencyCalls: [],
    declaredContract: null,
    readings: [
      unreadableReading(
        `This route could not be read into a unit (${message}), so the binding has no path and doesn't pair with anything`,
        range,
      ),
    ],
  };
}

function buildRouteUnit(options: BuildRouteUnitOptions): RawCodeStructure {
  const {
    pack,
    name,
    exportPath,
    method,
    routePath,
    requestBodyFromAnnotatedClass,
    pattern,
    injectedCallees,
    definitionNode,
    enclosingScope,
    module,
    filePath,
    skipReceiverParam,
    statusCode,
    definitionsCtx,
    storage: storageLookup,
  } = options;

  const template = valueToReadFurtherFrom(routePath);
  const ctx =
    definitionsCtx ??
    createAnnotationContext(
      module.scopeFor,
      options.importedDefinition ?? null,
      options.facts,
    );
  const parameterReading: ParameterReading = {
    scope: enclosingScope,
    ctx,
    pathParamNames: template?.paramNames ?? null,
    pathConverters: template?.converters ?? NO_PATH_PARAMS.converters,
    requestBodyFromAnnotatedClass,
    importModules: pattern.importModule ?? [],
    wrapperIndex: options.wrapperIndex,
    injectedCallees,
    injectedTypes: new Set(pattern.injectedParameterTypes ?? []),
    requestTypes: new Set(pattern.requestParameters?.types ?? []),
    requestRole: pattern.requestParameters?.role ?? null,
    module,
    sources: pattern.parameterSources ?? {},
    aliasKeyword: pattern.parameterAliasKeyword,
    defaults: parameterDefaults(definitionNode, options.facts),
  };
  const readings = readParameters(
    definitionNode,
    parameterReading,
    skipReceiverParam,
  );
  const parameters = readings.map((one) => one.parameter);
  const refusal = requestVerdict(options, readings, parameterReading);

  const responseContext =
    options.responseReading === undefined
      ? ctx
      : readAs(ctx, options.responseReading);
  const responseShape = readResponseShape(options.responseShape, () =>
    readReturnAnnotation(definitionNode, enclosingScope, responseContext),
  );

  const unsettledBodies = new Set<string>();
  const model = routeModel(options, responseShape.reading, ctx, (reason) => {
    unsettledBodies.add(reason);
  });

  const calls = invocationSites(definitionNode, options.facts);
  const effects = calls.map((call) => call.effect);
  const extra = recognizedBodyEffects(
    definitionNode,
    storageLookup,
    options.facts,
  );
  const perTerminal = branchesPerTerminal({
    definitionNode,
    effects: calls,
    responseStatusCalls: options.responseStatusCalls,
    ctx: {
      pattern,
      responseShape,
      declaredStatus: statusCode,
      module,
      facts: options.facts,
      ...(model === undefined ? {} : { model }),
    },
  });
  const branches: RawBranch[] = (perTerminal ?? []).map((branch) =>
    withBodyEffects(branch, extra),
  );
  // A route declaring neither a body shape nor a status still gets a default
  // branch when its body has effects, since an effect with no transition to
  // go on would be dropped.
  if (
    perTerminal === null &&
    (responseShape.reading.kind !== "absent" ||
      statusCode.reading.kind !== "absent" ||
      extra.effects.length > 0 ||
      effects.length > 0)
  ) {
    const bare: RawBranch = {
      conditions: [],
      terminal: {
        kind: "response",
        // These stay null here. The extractor fills them in from
        // `statusCodeReading` and `bodyShapeReading` below.
        statusCode: null,
        body: { typeText: null, shape: null },
        exceptionType: null,
        message: null,
        component: null,
        renderTree: null,
        delegateTarget: null,
        emitEvent: null,
        location: rangeOf(definitionNode),
      },
      statusCodeReading: statusCode,
      bodyShapeReading: { reading: responseShape.reading },
      effects,
      location: rangeOf(definitionNode),
      isDefault: true,
    };
    branches.push(withBodyEffects(bare, extra));
  }
  // The library validates before the body runs, so its response goes
  // first, where a guard at the top of the body would be.
  if (branches.length > 0) {
    branches.unshift(
      ...validationFailureBranches(options, refusal, rangeOf(definitionNode)),
      ...failedCheckBranches(options, rangeOf(definitionNode)),
    );
  }

  const bodyNode = field(definitionNode, "body");
  const unsettledKeys: UnsettledKeys = [
    ...collectedUnsettled(ctx),
    // A body the summary writes out has no definition to be found by,
    // and may be sent with keys other than the ones it has.
    ...[...unsettledBodies].map((reason) => ({
      about: "name" as const,
      reason,
    })),
  ];

  return {
    identity: {
      name,
      nameKind: "binding",
      kind: "handler",
      file: filePath,
      range: rangeOf(definitionNode),
      span: spanOf(definitionNode),
      exportName: exportPath[0] ?? name,
      exportPath,
    },
    boundaryBinding: restBinding({
      transport: pack.protocol,
      method,
      path: template?.path ?? null,
      recognition: pack.name,
    }),
    parameters,
    branches,
    bodyContent: bodyNode !== null ? bodyContentOf(bodyNode) : "statements",
    dependencyCalls: [],
    declaredContract: null,
    readings: [
      routePath,
      ...(template === null
        ? unreadRoleReadings(parameters, rangeOf(definitionNode))
        : []),
      ...responseShape.passedOver,
    ],
    ...(collectedDefinitions(ctx) !== null
      ? { definitions: collectedDefinitions(ctx) }
      : {}),
    ...(unsettledKeys.length > 0 ? { packMetadata: { unsettledKeys } } : {}),
    ...(options.mount !== undefined ? { mount: options.mount } : {}),
    ...(pack.routesInOrder === true && options.routeOrder !== undefined
      ? { routeOrder: options.routeOrder }
      : {}),
    ...(options.uncertainPath !== undefined
      ? { uncertainPath: options.uncertainPath }
      : {}),
    ...(options.unreadPath !== undefined
      ? { unreadPath: options.unreadPath }
      : {}),
    ...(options.unreadPathParts !== undefined
      ? { unreadPathParts: options.unreadPathParts }
      : {}),
    ...(options.wrappers !== undefined && options.wrappers.length > 0
      ? { wrappers: options.wrappers }
      : {}),
    ...(pack.requestSpelling === undefined
      ? {}
      : { requestSpelling: pack.requestSpelling }),
    ...(pack.requestMethod === undefined
      ? {}
      : { requestMethod: pack.requestMethod }),
    ...(options.declaredStatuses !== undefined &&
    options.declaredStatuses.length > 0
      ? { declaredStatuses: options.declaredStatuses }
      : {}),
  };
}

const NO_REQUEST_CHECKS: RequestChecks = {
  constraintKeywords: [],
  defaultKeywords: [],
  narrowTypes: [],
  pathConverters: {},
  dependencyKeyword: "",
  checkedDependencies: {},
  uncheckedDependencyModules: [],
};

/** Whether the library may refuse a request to this route itself, from the inputs the route and its dependencies declare. */
function requestVerdict(
  options: BuildRouteUnitOptions,
  parameters: readonly ReadParameter[],
  reading: ParameterReading,
): RequestVerdict {
  const { wrapperIndex, pattern, facts } = options;
  if (pattern.validationFailureStatus === undefined) {
    return wholeRequest([]);
  }
  const route = filledParameters(parameters, reading);
  const verdict = routeVerdict(
    // Without the index nothing says which function a dependency runs.
    wrapperIndex === undefined ? { ...route, dependencies: [] } : route,
    wrapperIndex?.dependenciesAmong(options.wrappers ?? []) ?? [],
    pattern.requestChecks ?? NO_REQUEST_CHECKS,
    {
      facts,
      functionBehind: (written) =>
        wrapperIndex?.functionBehind(written) ?? null,
      parametersOf: (definition) => {
        const inside = readingInside(definition, reading);
        return filledParameters(
          readParameters(definition, inside, true),
          inside,
        );
      },
    },
  );
  // A class-based view is built from the request too, and its attributes may be inputs.
  const view = ownerClassOf(options.definitionNode);
  const viewName = view === null ? undefined : field(view, "name")?.text;
  return viewName === undefined
    ? verdict
    : wholeRequest([verdict, unreadDependency(viewName)]);
}

/** The route's reading of its parameters, for a function in any file. The types it reads stay out of the route's summary. */
function readingInside(
  definition: PyNode,
  reading: ParameterReading,
): ParameterReading {
  const module = moduleOf(definition);
  const { ctx } = reading;
  return {
    ...reading,
    module,
    scope: scopeAt(definition, module),
    ctx: {
      ...requestContextApart(ctx),
      scopeMaps: [module.scopeFor, ...ctx.scopeMaps],
    },
    defaults: new Map(),
  };
}

function filledParameters(
  parameters: readonly ReadParameter[],
  { scope, ctx }: ParameterReading,
): FilledParameters {
  return {
    inputs: parameters.flatMap(({ input }) => input ?? []),
    dependencies: parameters.flatMap(({ injectedBy, typeNode }) =>
      injectedBy === null ? [] : [{ call: injectedBy, typeNode, scope, ctx }],
    ),
  };
}

/**
 * The response the library sends on its own when a request input the
 * route reads fails validation. None when every input takes whatever is
 * sent.
 */
function validationFailureBranches(
  { pattern, facts }: BuildRouteUnitOptions,
  { verdict, inputs }: RequestVerdict,
  range: SourceRange,
): RawBranch[] {
  const { validationFailureStatus: status, validationFailureRaises: raises } =
    pattern;
  if (status === undefined || verdict.kind === "accepts") {
    return [];
  }
  return [
    {
      ...refusedBefore(
        {
          status,
          exceptionType: null,
          doubt: verdict.kind === "unread" ? verdict.why : undefined,
        },
        range,
      ),
      refusedInputs: inputs,
      ...(raises === undefined
        ? {}
        : { raised: raisedToRefuse(raises, status, facts) }),
    },
  ];
}

/** The class a library raises to refuse a request, for an error handler registered for it to match. */
function raisedToRefuse(
  raises: string,
  status: number,
  facts: Database | undefined,
): RaisedClass {
  return withStatusAttribute(libraryClassRaised(raises, facts), status, facts);
}

/** The exception the library raises when a check a decorator turned on fails, which an error handler may catch. */
function failedCheckBranches(
  { definitionNode, pattern, facts }: BuildRouteUnitOptions,
  range: SourceRange,
): RawBranch[] {
  const check = checkBefore(
    definitionNode,
    pattern.checkingDecorators ?? [],
    facts,
  );
  if (check === null) {
    return [];
  }

  const { status, raises } = check.form;
  return [
    {
      ...refusedBefore(
        {
          status,
          exceptionType: raises.split(".").at(-1) ?? raises,
          doubt: check.doubt,
        },
        range,
      ),
      raised: raisedToRefuse(raises, status, facts),
    },
  ];
}

/** What the library refuses a request with before it calls the route's function. */
interface LibraryRefusal {
  status: number;
  /** The class it raises to do so, or null when it sends the response itself. */
  exceptionType: string | null;
  doubt: string | undefined;
}

/** The body never runs on this path, so the branch has no effects. */
function refusedBefore(
  { status, exceptionType, doubt }: LibraryRefusal,
  range: SourceRange,
): RawBranch {
  return {
    conditions: [
      {
        sourceText: "request input fails validation",
        structured: null,
        polarity: "positive",
        source: "earlyThrow",
        testedByFramework: true,
      },
    ],
    terminal: {
      kind: exceptionType === null ? "response" : "throw",
      ...(exceptionType === null ? {} : { producesResponse: true }),
      statusCode: { type: "literal", value: status },
      ...(doubt === undefined ? {} : { statusDoubt: doubt }),
      body: null,
      exceptionType,
      message: null,
      component: null,
      renderTree: null,
      delegateTarget: null,
      emitEvent: null,
      location: range,
    },
    effects: [],
    location: range,
    isDefault: false,
  };
}

/** One reading covers every parameter, because an unread path is the same reason for all of them. An injected parameter also has no role, but for a different reason, and it does not trigger this. */
function unreadRoleReadings(
  parameters: RawParameter[],
  range: SourceRange,
): Reading<never>[] {
  if (!parameters.some((parameter) => parameter.role === null)) {
    return [];
  }

  return [
    unreadableReading(
      "This route's path wasn't read, so its parameters have no role and a path parameter here is not read as one",
      range,
    ),
  ];
}

/** What a body does besides calling, and where the values its effects are given came from. */
export interface BodyEffects {
  effects: PlacedEffect<Effect>[];
  provenance: RawProvenance[];
}

/** What a body does besides calling: config it reads, database work, SQL it writes itself, jobs it enqueues. */
export function recognizedBodyEffects(
  definitionNode: PyNode,
  storageLookup: StorageLookup | undefined,
  facts: Database | undefined,
): BodyEffects {
  const storage =
    storageLookup === undefined
      ? { effects: [], slots: [] }
      : bodyStorage(definitionNode, storageLookup);
  const found = besidesCallsWith(definitionNode, storage, facts);
  const siteOf = effectSitesIn(
    field(definitionNode, "body"),
    found.map((one) => one.at),
    facts,
  );
  return {
    effects: found.map(({ effect, at }) => ({ effect, site: siteOf(at) })),
    provenance:
      storage.slots.length === 0 || storageLookup === undefined
        ? []
        : slotProvenance(storage.slots, {
            facts: storageLookup.facts,
            unit: definitionNode,
          }),
  };
}

/**
 * Each effect a function's body makes besides calling, beside the node it
 * was read at: a def's, or a lambda's, such as one a pack claims as a
 * unit of its own.
 */
export function effectsBesidesCalls(
  definitionNode: PyNode,
  storageLookup: StorageLookup | undefined,
  facts: Database | undefined,
): EffectAt[] {
  const storage =
    storageLookup === undefined
      ? { effects: [] }
      : bodyStorage(definitionNode, storageLookup);
  return besidesCallsWith(definitionNode, storage, facts);
}

function besidesCallsWith(
  definitionNode: PyNode,
  storage: { effects: readonly EffectAt[] },
  facts: Database | undefined,
): EffectAt[] {
  const stdlib =
    facts === undefined
      ? { reads: [], writes: [] }
      : stdlibEffects(definitionNode, facts);
  return [
    ...stdlib.reads,
    ...storage.effects,
    ...stdlib.writes,
    ...enqueueEffects(definitionNode, facts),
  ];
}

/** A branch with the body's own effects that run before its terminal, and where their values came from. */
export function withBodyEffects(
  branch: RawBranch,
  extra: BodyEffects,
): RawBranch {
  const effects = effectsFiringOn(extra.effects, branch);
  if (effects.length === 0) {
    return branch;
  }
  return {
    ...branch,
    extraEffects: effects,
    ...(extra.provenance.length === 0 ? {} : { provenance: extra.provenance }),
  };
}

/** Which of these calls a pack already read the meaning of, by node id, so the reach walk does not report them as lost. */
export function recognizedCallIds(
  calls: readonly PyNode[],
  storageLookup: StorageLookup | undefined,
  facts: Database | undefined,
): ReadonlySet<number> {
  const enqueues = enqueuesAmong(calls, facts).map(({ call }) => call.id);
  if (storageLookup === undefined) {
    return new Set(enqueues);
  }
  return new Set([...declaredCallIds(calls, storageLookup), ...enqueues]);
}

/** Whether a body contains only a docstring and/or a bare `pass`, or something more. */
export function bodyContentOf(bodyNode: PyNode): BodyContent {
  for (const stmt of bodyStatements(bodyNode)) {
    if (stmt.type === "pass_statement") {
      continue;
    }
    if (
      stmt.type === "expression_statement" &&
      stmt.namedChild(0)?.type === "string"
    ) {
      continue;
    }
    return "statements";
  }
  return "empty";
}

/** What reading a route's parameters needs besides the parameters themselves. */
interface ParameterReading {
  scope: Scope;
  ctx: ReturnType<typeof createAnnotationContext>;
  pathParamNames: ReadonlySet<string> | null;
  /** The converter the path gives each parameter that has one, by name. */
  pathConverters: ReadonlyMap<string, string>;
  requestBodyFromAnnotatedClass: boolean;
  importModules: readonly string[];
  wrapperIndex?: PythonWrapperIndex | undefined;
  injectedCallees: ReadonlySet<string>;
  injectedTypes: ReadonlySet<string>;
  requestTypes: ReadonlySet<string>;
  requestRole: string | null;
  module: ModuleBinding;
  sources: Readonly<Record<string, ParameterSource>>;
  aliasKeyword: string | undefined;
  /** What each parameter takes when nothing is passed for it, by name. */
  defaults: ReadonlyMap<string, ValueRef>;
}

/** A parameter, with what decides whether the library may refuse it: the input it's filled from, or the call that says which dependency supplies it. */
interface ReadParameter {
  parameter: RawParameter;
  input: DeclaredInput | null;
  injectedBy: PyNode | null;
  typeNode: PyNode | null;
}

function readParameters(
  definitionNode: PyNode,
  reading: ParameterReading,
  skipReceiverParam: boolean,
): ReadParameter[] {
  const parametersNode = field(definitionNode, "parameters");
  if (parametersNode === null) {
    return [];
  }

  const out: ReadParameter[] = [];
  let position = 0;
  for (const param of children(parametersNode)) {
    if (skipReceiverParam && position === 0 && isReceiverParam(param)) {
      position += 1;
      continue;
    }
    const parsed = readParameter(param, reading, position);
    if (parsed !== null) {
      out.push(parsed);
    }
    position += 1;
  }
  return out;
}

function isReceiverParam(param: PyNode): boolean {
  return (
    param.type === "identifier" &&
    (param.text === "self" || param.text === "cls")
  );
}

function readParameter(
  param: PyNode,
  reading: ParameterReading,
  position: number,
): ReadParameter | null {
  const info = parameterNameAndType(param);
  if (info === null) {
    return null;
  }
  const { name, typeNode } = info;
  const injectedBy = declaringCall(param, reading.injectedCallees, reading);
  const injected = injectedBy !== null || isInjectedType(typeNode, reading);
  // Nothing in the request is validated into what the library supplies.
  const ctx = injected ? reading.ctx : readAs(reading.ctx, REQUEST);
  const shape =
    typeNode !== null ? annotationToShape(typeNode, reading.scope, ctx) : null;
  const typeText = typeNode !== null ? typeNode.text : null;
  const fallback = reading.defaults.get(name);
  const withDefault = fallback === undefined ? {} : { default: fallback };
  if (injected) {
    const role = annotatedAs(typeNode, reading.requestTypes, reading.module)
      ? reading.requestRole
      : null;
    return {
      parameter: { name, position, role, typeText, ...withDefault },
      input: null,
      injectedBy,
      typeNode,
    };
  }
  const declaredMatch = declaredCallNamed(
    param,
    new Set(Object.keys(reading.sources)),
    reading,
  );
  const declared = declaredMatch?.call ?? null;
  const source =
    declaredMatch === null ? undefined : reading.sources[declaredMatch.name];
  const role =
    source?.role ??
    roleOf(
      name,
      shape,
      reading.pathParamNames,
      reading.requestBodyFromAnnotatedClass,
    );
  const which =
    role === null ? null : fieldOf(name, shape, declared, source, reading);
  return {
    parameter: {
      name,
      position,
      role,
      ...(which === null ? {} : { field: which }),
      typeText,
      ...withDefault,
    },
    input: {
      name,
      role,
      isBody: role === REQUEST_BODY_ROLE,
      isPathParam: role === PATH_PARAM_ROLE,
      converter: reading.pathConverters.get(name),
      typeNode,
      shape,
      value: field(param, "value"),
      source: declared,
      scope: reading.scope,
      ctx,
    },
    injectedBy: null,
    typeNode,
  };
}

/**
 * Which field of the request part the parameter is: the name the call
 * gives under the alias keyword, or the parameter's own name as the
 * library writes it. A class annotation on the body is the whole body.
 */
function fieldOf(
  name: string,
  shape: TypeShape | null,
  declared: PyNode | null,
  source: ParameterSource | undefined,
  reading: ParameterReading,
): string | null {
  const alias =
    declared === null || reading.aliasKeyword === undefined
      ? null
      : keywordString(declared, reading.aliasKeyword);
  if (alias !== null) {
    return alias;
  }
  if (isModel(shape) && (source === undefined || isBody(source))) {
    return null;
  }
  return source?.underscoresAs === undefined
    ? name
    : name.replaceAll("_", source.underscoresAs);
}

function isModel(shape: TypeShape | null): boolean {
  return shape?.type === "ref" && shape.def !== undefined;
}

function isBody(source: ParameterSource): boolean {
  return source.role === REQUEST_BODY_ROLE;
}

/** The string a call passes under a keyword, or null when it passes none written out. */
function keywordString(call: PyNode, keyword: string): string | null {
  const args = field(call, "arguments");
  for (const argument of args === null ? [] : children(args)) {
    if (
      argument.type === "keyword_argument" &&
      field(argument, "name")?.text === keyword
    ) {
      const value = field(argument, "value");
      return value === null ? null : stringLiteralValue(value);
    }
  }
  return null;
}

/**
 * A null `pathParamNames` means nobody could read the path. A parameter that the
 * request-body convention does not cover then gets no role at all, because
 * calling it a query parameter could hide a path parameter behind a guess.
 */
function roleOf(
  name: string,
  shape: TypeShape | null,
  pathParamNames: ReadonlySet<string> | null,
  requestBodyFromAnnotatedClass: boolean,
): string | null {
  if (pathParamNames?.has(name) === true) {
    return PATH_PARAM_ROLE;
  }
  if (requestBodyFromAnnotatedClass && isModel(shape)) {
    return REQUEST_BODY_ROLE;
  }
  if (pathParamNames === null) {
    return null;
  }

  return "queryParams";
}

/** The role of the parameter a route is handed the request body in. */
const REQUEST_BODY_ROLE = "requestBody";

const PATH_PARAM_ROLE = "pathParams";

/** The callee's own name, for `Depends(...)` and for `fastapi.Depends(...)` alike. */
function calleeName(call: PyNode): string | null {
  const callee = field(call, "function");
  if (callee === null) {
    return null;
  }
  if (callee.type === "identifier") {
    return callee.text;
  }
  if (callee.type === "attribute") {
    return field(callee, "attribute")?.text ?? null;
  }
  return null;
}

/**
 * Whether the parameter's annotation is a class the library supplies a
 * value for, `resp: Response`, read through what the file imported the
 * name from so a project's own `Response` class is not mistaken for it.
 */
function isInjectedType(
  typeNode: PyNode | null,
  reading: ParameterReading,
): boolean {
  return annotatedAs(typeNode, reading.injectedTypes, reading.module);
}

/** Whether an annotation is one of these classes, by the dotted path the file imported it from. */
function annotatedAs(
  typeNode: PyNode | null,
  types: ReadonlySet<string>,
  module: ModuleBinding,
): boolean {
  if (typeNode === null || types.size === 0) {
    return false;
  }
  // The grammar wraps an annotation's expression in a `type` node.
  const written =
    typeNode.type === "type" ? (typeNode.namedChild(0) ?? null) : typeNode;
  const origin = written === null ? null : originOf(written, module);
  return origin !== null && types.has(`${origin.module}.${origin.name}`);
}

/**
 * The call of one of `callees` a parameter is declared with, as its default or
 * in its annotation, or null. The annotation may be a name for an `Annotated`.
 */
function declaringCall(
  param: PyNode,
  callees: ReadonlySet<string>,
  reading: Pick<
    ParameterReading,
    "scope" | "ctx" | "importModules" | "wrapperIndex"
  >,
): PyNode | null {
  return declaredCallNamed(param, callees, reading)?.call ?? null;
}

function declaredCallNamed(
  param: PyNode,
  callees: ReadonlySet<string>,
  reading: Pick<
    ParameterReading,
    "scope" | "ctx" | "importModules" | "wrapperIndex"
  >,
): { call: PyNode; name: string } | null {
  if (callees.size === 0) {
    return null;
  }

  let matchedName: string | null = null;
  const isOne = (node: PyNode): boolean => {
    if (node.type !== "call") {
      return false;
    }
    const name = matchedParameterCallee(node, callees, reading);
    if (name === null) {
      return false;
    }
    matchedName = name;
    return true;
  };

  const byDefault = field(param, "value");
  const found =
    byDefault !== null && isOne(byDefault)
      ? byDefault
      : callInAnnotation(field(param, "type"), isOne, reading);
  return found === null || matchedName === null
    ? null
    : { call: found, name: matchedName };
}

function matchedParameterCallee(
  call: PyNode,
  callees: ReadonlySet<string>,
  reading: Pick<ParameterReading, "ctx" | "importModules" | "wrapperIndex">,
): string | null {
  const callee = field(call, "function");
  if (callee === null) {
    return null;
  }
  const written = calleeName(call);
  if (reading.importModules.length === 0) {
    return written !== null && callees.has(written) ? written : null;
  }
  const mod = moduleOf(callee);
  const single = reading.ctx.facts === undefined ? originOf(callee, mod) : null;
  const origins =
    reading.ctx.facts !== undefined
      ? importOriginsOf(callee, reading.ctx.facts)
      : single === null
        ? []
        : [{ ...single, inProject: single.module.startsWith(".") }];
  const fromPack = origins.find((origin) =>
    reading.importModules.some((packMod) => inModule(origin.module, packMod)),
  );
  if (fromPack !== undefined) {
    return callees.has(fromPack.name) ? fromPack.name : null;
  }
  const isExternal =
    reading.wrapperIndex !== undefined
      ? origins.some(
          (origin) =>
            reading.wrapperIndex?.isExternalModule(origin.module) === true,
        )
      : origins.length > 0 && origins.every((origin) => !origin.inProject);
  if (isExternal || isLocalOrProjectCallee(callee, mod, reading.wrapperIndex)) {
    return null;
  }
  if (written !== null && callees.has(written)) {
    return written;
  }
  return origins.find((origin) => callees.has(origin.name))?.name ?? null;
}

function isLocalOrProjectCallee(
  callee: PyNode,
  mod: ModuleBinding,
  wrapperIndex: PythonWrapperIndex | undefined,
): boolean {
  if (wrapperIndex !== undefined) {
    return wrapperIndex.isProjectCallee(callee);
  }
  const binding =
    callee.type === "identifier"
      ? resolveName(scopeAt(callee, mod), callee.text)
      : undefined;
  return binding?.kind === "functionDef" || binding?.kind === "classDef";
}
