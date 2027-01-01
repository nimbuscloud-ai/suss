// decoratedRoute.ts: discover NestJS-style decorator-driven REST
// controllers (`@Controller("path")` class with `@Get` / `@Post` /
// `@Put` / `@Patch` / `@Delete` methods). Emits units with `routeInfo`
// that the adapter turns into a REST binding directly.

import { type ClassDeclaration, Node, type SourceFile } from "ts-morph";

import { constantOf, force, isUndefined, literalOf } from "@suss/values";

import { isJsonMediaType } from "../terminals/jsonContentType.js";
import { AppliedDecorators } from "./appliedDecorators.js";
import { boundValue } from "./boundExpression.js";
import { declaredChannelOf } from "./declaredChannel.js";
import {
  importedDecoratorLocals,
  inheritedDecoratedCallablesOf,
} from "./decoratedMembers.js";
import { classDecoratorStandingFor } from "./decoratorComposition.js";
import {
  globalPrefixKey,
  globalPrefixOf,
  pathUnderGlobalPrefix,
} from "./globalPrefix.js";
import { wrapperReadingFor } from "./listedWrappers.js";
import {
  libraryConstantOf,
  numberValueOf,
  objectLiteralOf,
  propertyOf,
} from "./resolveValue.js";
import {
  mayBeDefaultVersion,
  routeVersionSegments,
  routeVersionsIn,
} from "./routeVersioning.js";
import { routeWrappersIn, type ServedPath } from "./routeWrappers.js";

import type {
  DeclaredBinding,
  DeclaredStatusDecorators,
  DiscoveryPattern,
  LibraryStatusConstants,
  LibraryWrapper,
  RouteRedirect,
} from "@suss/extractor";
import type { Decorator, MethodDeclaration } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";
import type { BoundExpression } from "./boundExpression.js";
import type { AppliedDecorator } from "./decoratorComposition.js";
import type { MountPrefixIndex } from "./registrationCall.js";
import type { DiscoveredUnit } from "./shared.js";

/** The path `@Get("subpath")` states, read the way a controller's prefix is. */
function resolveRoutePathArg(
  decorator: Node,
  resolution: ResolutionStore | undefined,
): string | null {
  if (!Node.isDecorator(decorator)) {
    return "";
  }
  const [first] = decorator.getArguments();
  return routePathOf(first && { node: first, calls: [] }, resolution);
}

/**
 * The path a decorator's first argument states. No argument mounts at
 * the root, and so does an options object with no `path`, such as
 * `@Controller({ host })`. `@Controller({ path, version })` states it
 * in the object. A constant passed by name resolves to its written
 * string (#123).
 *
 * Null when a path is given and does not settle to one string, such as
 * a constant from a package that is not installed. The route then
 * claims no path, since at the root it would pair with the wrong client.
 */
function routePathOf(
  first: BoundExpression | undefined,
  resolution: ResolutionStore | undefined,
): string | null {
  if (first === undefined) {
    return "";
  }
  const value = boundValue(first, resolution);
  if (value.kind !== "record") {
    return literalOf(value);
  }
  const path = value.fields.get("path");
  if (path === undefined) {
    return value.open ? null : "";
  }
  return isUndefined(path.value) ? "" : literalOf(force(path.value));
}

const PREFIX_NOT_READ =
  "The path this controller or route declares does not come to one string, so this route has no path and doesn't pair with anything";

const VERSION_NOT_READ =
  "This route serves an API version, and the run cannot read the version or how the application serves versions, so this route has no path and doesn't pair with anything";

/**
 * Join a controller's class-prefix with a method-suffix. NestJS
 * normalises a single leading slash and treats empty segments as
 * "skip"; mirror that. The result always starts with exactly one
 * slash so REST pairing keys collide cleanly with other packs'
 * `(METHOD, /path)` shape.
 */
function joinRoutePath(prefix: string, suffix: string): string {
  const segments: string[] = [];
  for (const part of [prefix, suffix]) {
    const trimmed = part.replace(/^\/+|\/+$/g, "");
    if (trimmed.length > 0) {
      segments.push(trimmed);
    }
  }
  return `/${segments.join("/")}`;
}

type RouteStatus = Pick<
  DiscoveredUnit,
  "defaultStatusCode" | "unreadStatus" | "redirectStatusKey"
>;

/** What every route in one file needs to read the status its decorators set. */
interface RouteStatuses {
  /** The decorator that sets a status, `@HttpCode(204)`, when the framework has one. */
  statusDecorator: string | undefined;
  redirect: RouteRedirect | undefined;
  appliedIn: (file: SourceFile) => AppliedDecorators;
  constants: LibraryStatusConstants;
  resolution: ResolutionStore | undefined;
}

/**
 * The status the decorators on a route's member set. A redirect's wins,
 * since the framework writes it last. `HttpStatus.NO_CONTENT` and a
 * named constant resolve through the evaluator the way a path does. A
 * status that doesn't settle to a number comes back as it is written.
 */
function statusDecoratedOn(
  routeDecorator: Decorator,
  statuses: RouteStatuses,
): RouteStatus {
  const member = routeDecorator.getParent();
  const { statusDecorator, redirect } = statuses;
  const applied = Node.isDecoratable(member)
    ? statuses.appliedIn(member.getSourceFile()).on(member)
    : [];
  const setBy = (name: string): AppliedDecorator[] =>
    applied.filter((one) => one.name === name);

  const redirects = redirect === undefined ? [] : setBy(redirect.decorator);
  if (redirect !== undefined && redirects.length > 0) {
    return {
      defaultStatusCode: redirect.defaultStatus,
      ...lastStatus(redirects, redirect.statusPosition, statuses),
      redirectStatusKey: redirect.statusKey,
    };
  }
  return statusDecorator === undefined
    ? {}
    : lastStatus(setBy(statusDecorator), 0, statuses);
}

/** What the last of these decorators to run sets, from its argument at `position`. */
function lastStatus(
  setting: readonly AppliedDecorator[],
  position: number,
  { constants, resolution }: RouteStatuses,
): RouteStatus {
  const last = setting.at(-1);
  if (last === undefined) {
    return {};
  }
  // A project decorator that has the call twice may choose between them.
  if (setting.filter((one) => one.from === last.from).length > 1) {
    return { unreadStatus: last.from.getText() };
  }
  const written = last.args[position];
  if (written === undefined) {
    return {};
  }
  const settled = constantOf(boundValue(written, resolution));
  const status =
    typeof settled === "number"
      ? settled
      : libraryConstantOf(written.node, constants, resolution);
  return status === null
    ? { unreadStatus: written.node.getText() }
    : { defaultStatusCode: status };
}

function jsonHeaderDecoratedOn(options: {
  cls: ClassDeclaration;
  routeDecorator: Decorator;
  headerDecorator: string | undefined;
  appliedIn: (file: SourceFile) => AppliedDecorators;
  resolution: ResolutionStore | undefined;
}): Pick<DiscoveredUnit, "sendsJsonContentType"> {
  const { cls, routeDecorator, headerDecorator, appliedIn, resolution } =
    options;
  if (headerDecorator === undefined) {
    return {};
  }
  const member = routeDecorator.getParent();
  const onClass = appliedIn(cls.getSourceFile()).on(cls);
  const onMember = Node.isDecoratable(member)
    ? appliedIn(member.getSourceFile()).on(member)
    : [];
  const headers = [...onClass, ...onMember].filter(
    (one) => one.name === headerDecorator,
  );
  let json = false;
  for (const dec of headers) {
    const [nameArg, valueArg] = dec.args;
    const name =
      nameArg === undefined ? null : literalOf(boundValue(nameArg, resolution));
    if (name !== null && name.trim().toLowerCase() !== "content-type") {
      continue;
    }
    const value =
      valueArg === undefined
        ? null
        : literalOf(boundValue(valueArg, resolution));
    json = value === null || isJsonMediaType(value);
  }
  return json ? { sendsJsonContentType: true } : {};
}

/** What every route in one file needs to read the statuses its decorators declare. */
interface DeclaredStatuses {
  declared: DeclaredStatusDecorators;
  /** The decorators a file imports, by local name, to the name the pack lists. */
  localsIn: (file: SourceFile) => ReadonlyMap<string, string>;
  constants: LibraryStatusConstants;
  resolution: ResolutionStore | undefined;
}

function declaredStatusesIn(
  sourceFile: SourceFile,
  declared: DeclaredStatusDecorators,
  constants: LibraryStatusConstants,
  resolution: ResolutionStore | undefined,
): DeclaredStatuses {
  const modules = [declared.importModule].flat();
  const names = Object.keys(declared.decorators);
  const byFile = new Map<SourceFile, ReadonlyMap<string, string>>([
    [sourceFile, importedDecoratorLocals(sourceFile, modules, names)],
  ]);
  const localsIn = (file: SourceFile): ReadonlyMap<string, string> => {
    let locals = byFile.get(file);
    if (locals === undefined) {
      locals = importedDecoratorLocals(file, modules, names);
      byFile.set(file, locals);
    }
    return locals;
  };
  return { declared, localsIn, constants, resolution };
}

/**
 * The statuses a route's decorators list, on its method and on its
 * class. A status that does not settle to a number is left out.
 */
function routeDeclaredStatuses(
  statuses: DeclaredStatuses,
  cls: ClassDeclaration,
  routeDecorator: Node,
): number[] {
  const member = routeDecorator.getParent();
  const own =
    member !== undefined && Node.isMethodDeclaration(member)
      ? statusesDecoratedOn(member, statuses)
      : [];
  return [...new Set([...statusesDecoratedOn(cls, statuses), ...own])].sort(
    (a, b) => a - b,
  );
}

function statusesDecoratedOn(
  decorated: ClassDeclaration | MethodDeclaration,
  { declared, localsIn, constants, resolution }: DeclaredStatuses,
): number[] {
  const locals = localsIn(decorated.getSourceFile());
  if (locals.size === 0) {
    return [];
  }
  const found: number[] = [];
  for (const decorator of decorated.getDecorators()) {
    const name = locals.get(decorator.getName());
    if (name === undefined) {
      continue;
    }
    const status =
      declared.decorators[name] ??
      statusInOptions(decorator, declared.statusKey, constants, resolution);
    if (status !== null && status !== undefined) {
      found.push(status);
    }
  }
  return found;
}

function statusInOptions(
  decorator: Decorator,
  statusKey: string,
  constants: LibraryStatusConstants,
  resolution: ResolutionStore | undefined,
): number | null {
  const [options] = decorator.getArguments();
  const object =
    options === undefined ? null : objectLiteralOf(options, resolution);
  const status =
    object === null ? null : propertyOf(object, statusKey, resolution);
  if (status === null) {
    return null;
  }
  return (
    numberValueOf(status, resolution) ??
    libraryConstantOf(status, constants, resolution)
  );
}

export function discoverDecoratedRoutes(
  sourceFile: SourceFile,
  match: Extract<DiscoveryPattern["match"], { type: "decoratedRoute" }>,
  kind: string,
  resolution?: ResolutionStore,
  binding?: DeclaredBinding,
  mountPrefixes?: MountPrefixIndex,
  libraryWrappers: readonly LibraryWrapper[] = [],
): DiscoveredUnit[] {
  const classes = sourceFile.getClasses();
  if (classes.length === 0) {
    return [];
  }
  // A controller with no route decorators of its own can still inherit
  // decorated handlers from a base class it extends.
  const acceptedModules = Array.isArray(match.importModule)
    ? match.importModule
    : [match.importModule];
  const routeDecoratorNames = Object.keys(match.methodDecoratorRouteMap);
  const localRouteDecorators = importedDecoratorLocals(
    sourceFile,
    acceptedModules,
    routeDecoratorNames,
  );
  const hasExtendedClass = classes.some(
    (cls) => cls.getExtends() !== undefined,
  );
  if (localRouteDecorators.size === 0 && !hasExtendedClass) {
    return [];
  }
  const constants = {
    modules: acceptedModules,
    values: match.statusCodeConstants ?? {},
  };
  const statusDecoratorNames = [
    match.statusCodeDecorator,
    match.redirect?.decorator,
    match.headerDecorator,
  ].filter((name) => name !== undefined);
  const appliedByFile = new Map<SourceFile, AppliedDecorators>();
  const appliedIn = (file: SourceFile): AppliedDecorators => {
    let applied = appliedByFile.get(file);
    if (applied === undefined) {
      applied = new AppliedDecorators(
        file,
        statusDecoratorNames,
        acceptedModules,
        resolution,
      );
      appliedByFile.set(file, applied);
    }
    return applied;
  };
  const statuses: RouteStatuses = {
    statusDecorator: match.statusCodeDecorator,
    redirect: match.redirect,
    appliedIn,
    constants,
    resolution,
  };
  const globalPrefix =
    match.globalPrefix === undefined
      ? null
      : globalPrefixOf(mountPrefixes, globalPrefixKey(match.globalPrefix));
  const versions =
    match.versioning === undefined
      ? null
      : routeVersionsIn(
          sourceFile,
          match.versioning,
          acceptedModules,
          resolution,
          mountPrefixes,
        );
  const declaredStatuses =
    match.declaredStatuses === undefined
      ? null
      : declaredStatusesIn(
          sourceFile,
          match.declaredStatuses,
          constants,
          resolution,
        );
  const wrapperReading =
    resolution === undefined
      ? null
      : wrapperReadingFor(match, libraryWrappers, resolution);
  const wrappers =
    wrapperReading === null
      ? null
      : routeWrappersIn(sourceFile, wrapperReading, mountPrefixes);

  const localsByFile = new Map<SourceFile, Map<string, string>>([
    [sourceFile, localRouteDecorators],
  ]);
  const results: DiscoveredUnit[] = [];
  for (const cls of classes) {
    const marker = classDecoratorStandingFor(
      cls as ClassDeclaration,
      match.classDecorators,
      acceptedModules,
      resolution,
    );
    if (marker === null) {
      continue;
    }
    const pathPrefix =
      marker.args === null ? null : routePathOf(marker.args[0], resolution);

    const className = cls.getName() ?? "<anon-class>";
    for (const handler of inheritedDecoratedCallablesOf(
      cls,
      acceptedModules,
      routeDecoratorNames,
      resolution,
      localsByFile,
    )) {
      if (binding !== undefined) {
        // The pattern states the boundary outright, so the decorator
        // that selected the handler gives the channel rather than a
        // route path.
        results.push({
          func: handler.func,
          kind,
          name: `${className}.${handler.name}`,
          ...declaredChannelOf(
            binding,
            { decorator: handler.decorator },
            resolution,
          ),
        });
        continue;
      }

      const verbDecorator = handler.canonicalName;
      const httpMethod = match.methodDecoratorRouteMap[verbDecorator];
      const pathSuffix = resolveRoutePathArg(handler.decorator, resolution);
      const verbStatus = match.defaultStatusCodes?.[verbDecorator];
      const declared =
        declaredStatuses === null
          ? []
          : routeDeclaredStatuses(
              declaredStatuses,
              cls as ClassDeclaration,
              handler.decorator,
            );
      const unit = {
        func: handler.func,
        kind,
        name: `${className}.${handler.name}`,
        ...(verbStatus === undefined ? {} : { defaultStatusCode: verbStatus }),
        ...statusDecoratedOn(handler.decorator, statuses),
        ...jsonHeaderDecoratedOn({
          cls: cls as ClassDeclaration,
          routeDecorator: handler.decorator,
          headerDecorator: match.headerDecorator,
          appliedIn,
          resolution,
        }),
        ...(declared.length === 0 ? {} : { declaredStatuses: declared }),
      };
      const wrappersAt = (path: ServedPath | null) =>
        wrappers?.around({
          controller: cls,
          member: handler.decorator.getParent(),
          func: handler.func,
          method: httpMethod ?? "*",
          path,
        });

      if (pathPrefix === null || pathSuffix === null) {
        results.push({
          ...unit,
          ...wrappersAt(null),
          routeInfo: { method: httpMethod, path: null },
          unreadBinding: PREFIX_NOT_READ,
        });
        continue;
      }

      const path = joinRoutePath(pathPrefix, pathSuffix);
      const segments =
        versions === null
          ? [null]
          : routeVersionSegments(versions, marker.args?.[0], handler.decorator);
      if (segments === null) {
        results.push({
          ...unit,
          ...wrappersAt({
            served: path,
            declared: path,
            atDefaultVersion: true,
            whole: null,
          }),
          routeInfo: { method: httpMethod, path: null },
          unreadBinding: VERSION_NOT_READ,
        });
        continue;
      }

      for (const segment of segments) {
        const served = joinRoutePath(segment ?? "", path);
        const routePath = pathUnderGlobalPrefix(
          globalPrefix,
          httpMethod,
          served,
        );
        results.push({
          ...unit,
          ...wrappersAt({
            served,
            declared: path,
            atDefaultVersion:
              versions === null || mayBeDefaultVersion(versions, segment),
            whole: routePath,
          }),
          routeInfo: { method: httpMethod, path: routePath },
        });
      }
    }
  }
  return [...results, ...(wrappers?.units() ?? [])];
}
