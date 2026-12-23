/**
 * What a framework runs around each decorated route of a file, in the
 * order it runs: middleware first, then guards, interceptors and pipes,
 * and the exception filters last.
 *
 * Each kind is listed for the whole application, on the controller, on
 * the method, or on a parameter for a pipe. suss doesn't read what one
 * does yet. The route gets a reference to each, which puts the statuses
 * one might send in doubt, and a gap that says which one it is.
 */

import { type ClassDeclaration, Node, type SourceFile } from "ts-morph";

import { routePathAdmits, routePathsMeet } from "@suss/behavioral-ir";

import { classNamed } from "../resolve/exceptionClasses.js";
import { AppliedDecorators } from "./appliedDecorators.js";
import { segmentsListed } from "./globalPrefix.js";
import {
  entriesOf,
  type ListedWrapper,
  type WrapperReading,
  wrapperListed,
} from "./listedWrappers.js";
import {
  type CoveredRoute,
  type MiddlewareRoutes,
  type RegisteredWrapper,
  registeredAround,
} from "./registeredWrappers.js";
import { couldNameAValue, writtenNodeOf } from "./resolveValue.js";

import type { UnfollowedReason } from "@suss/behavioral-ir";
import type { RouteWrapperForm } from "@suss/extractor";
import type { Decorator, ParameterDeclaration } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { BoundExpression } from "./boundExpression.js";
import type { MountPrefixIndex } from "./registrationCall.js";
import type { DiscoveredUnit } from "./shared.js";

export interface ServedRoute {
  controller: ClassDeclaration;
  /** The class member its route decorator is on. */
  member: Node;
  func: FunctionRoot;
  method: string;
  /** Null when suss couldn't read its path. */
  path: ServedPath | null;
}

/** Where a route is served. The first two are below the global prefix. */
export interface ServedPath {
  /** With its version in front, when the path has one. */
  served: string;
  /** As its decorators give it. */
  declared: string;
  /** Whether a middleware's path without a version covers it too, as for a route at the default version. */
  atDefaultVersion: boolean;
  /** The whole path a request has, or null when suss couldn't read the version in it. */
  whole: string | null;
}

export type RouteWrapping = Pick<
  DiscoveredUnit,
  "routeWrappers" | "routeUnfollowed"
>;

const GAP_REASON: Record<RouteWrapperForm["runs"], UnfollowedReason> = {
  before: "unreadBeforeRoute",
  around: "unreadAroundRoute",
  onThrow: "unreadOnError",
};

/** What runs around a route, for the routes of one file. */
export function routeWrappersIn(
  sourceFile: SourceFile,
  reading: WrapperReading,
  mountPrefixes: MountPrefixIndex | undefined,
): (route: ServedRoute) => RouteWrapping {
  const { forms } = reading.forms;
  const found = registeredAround(mountPrefixes, reading.forms, sourceFile);
  const onApplication = ({ routes }: RegisteredWrapper): boolean =>
    routes?.onApplication === true;
  const registered = [
    ...found.filter(onApplication),
    ...found.filter((one) => !onApplication(one)),
  ];
  const everywhere = registered.filter((one) => one.routes === undefined);
  const listed = new WrapperDecorators(reading);

  return (route) => {
    const middleware = registered.filter(
      ({ routes }) => routes !== undefined && runsFor(routes, route),
    );
    const around = forms.flatMap((form) => {
      const running = [
        ...everywhere.filter((one) => one.what === form.what),
        ...listed.onClass(route.controller, form),
        ...listed.on(route.member, form),
      ];
      const own =
        form.onParameters === undefined
          ? running
          : listed.aroundParameters(route.func, form, running);
      // The filter nearest the handler gets an error first.
      return form.runs === "onThrow" ? own.reverse() : own;
    });
    return wrapping([...middleware, ...around]);
  };
}

/** The references and the gaps for what runs around one route, each once. */
function wrapping(found: readonly ListedWrapper[]): RouteWrapping {
  const byPlace = new Map<string, ListedWrapper>();
  for (const one of found) {
    const { file, name } = one.reference;
    const place = `${file}|${name}`;
    byPlace.set(place, byPlace.get(place) ?? one);
  }
  const distinct = [...byPlace.values()];
  return distinct.length === 0
    ? {}
    : {
        routeWrappers: distinct.map(({ reference }) => reference),
        routeUnfollowed: distinct.map(({ callee, runs, what }) => ({
          callee,
          reason: GAP_REASON[runs],
          wrapperKind: what,
        })),
      };
}

/** The wrappers decorators list, read once per class. */
class WrapperDecorators {
  private readonly byFile = new Map<SourceFile, FileDecorators>();
  private readonly byClass = new Map<string, ListedWrapper[]>();

  constructor(private readonly reading: WrapperReading) {}

  /** The ones on a class and on the classes it extends, whose own the framework runs first. */
  onClass(cls: ClassDeclaration, form: RouteWrapperForm): ListedWrapper[] {
    const key = `${form.what}|${cls.getSourceFile().getFilePath()}|${cls.getStart()}`;
    const known = this.byClass.get(key);
    if (known !== undefined) {
      return known;
    }
    const found = this.withBases(cls)
      .reverse()
      .flatMap((one) => this.on(one, form));
    this.byClass.set(key, found);
    return found;
  }

  on(decorated: Node, form: RouteWrapperForm): ListedWrapper[] {
    if (!Node.isDecoratable(decorated)) {
      return [];
    }
    return this.decoratorsIn(decorated.getSourceFile())
      .listing.on(decorated)
      .filter(({ name }) => name === form.decorator)
      .flatMap(({ args }) => this.wrappersIn(args, form));
  }

  /**
   * What runs on a handler's parameters: what is listed further out, when
   * any parameter goes through it, and then what each parameter lists.
   */
  aroundParameters(
    func: FunctionRoot,
    form: RouteWrapperForm,
    outer: readonly ListedWrapper[],
  ): ListedWrapper[] {
    const notOn = form.onParameters?.notOn ?? [];
    const classTypesOn = form.onParameters?.classTypesOn ?? [];
    const parameters = func
      .getParameters()
      .map((node) => ({
        node,
        applied: node
          .getDecorators()
          .flatMap((decorator) => this.onParameter(decorator))
          .filter(({ name }) => name === null || !notOn.includes(name)),
      }))
      .filter(({ applied }) => applied.length > 0);
    const reach = (wrapper: ListedWrapper, on: typeof parameters): boolean =>
      on.some(
        ({ node, applied }) =>
          wrapper.checksClassTypes !== true ||
          (applied.some(({ name }) => classTypesOn.includes(name ?? "")) &&
            hasClassType(node)),
      );
    return [
      ...outer.filter((wrapper) => reach(wrapper, parameters)),
      ...parameters.flatMap((parameter) =>
        parameter.applied
          .flatMap((one) => this.wrappersIn(this.pipesIn(one), form))
          .filter((wrapper) => reach(wrapper, [parameter])),
      ),
    ];
  }

  private wrappersIn(
    args: readonly (BoundExpression | undefined)[],
    form: RouteWrapperForm,
  ): ListedWrapper[] {
    const written = args.filter((one) => one !== undefined);
    return entriesOf(written, this.reading.resolution).flatMap(
      (entry) => wrapperListed(entry, form, this.reading) ?? [],
    );
  }

  /** The framework's decorators one on a parameter applies, or itself with no name when it applies none. */
  private onParameter(decorator: Decorator): ParameterDecorator[] {
    const { onParameters } = this.decoratorsIn(decorator.getSourceFile());
    const applied = onParameters.appliedBy(decorator);
    const args = decorator
      .getArguments()
      .map((node): BoundExpression => ({ node, calls: [] }));
    return applied.length > 0 ? applied : [{ name: null, args }];
  }

  /** The arguments that are pipes. A call that a decorator without a name takes first may give any value. */
  private pipesIn({ name, args }: ParameterDecorator): BoundExpression[] {
    return args.filter(
      (one, position): one is BoundExpression =>
        one !== undefined &&
        (this.isInstanceOrClass(one.node) ||
          ((name !== null || position > 0) && Node.isCallExpression(one.node))),
    );
  }

  private isInstanceOrClass(node: Node): boolean {
    const { resolution } = this.reading;
    return (
      Node.isNewExpression(writtenNodeOf(node, resolution) ?? undefined) ||
      (couldNameAValue(node) && classNamed(node) !== null)
    );
  }

  private withBases(cls: ClassDeclaration): ClassDeclaration[] {
    const chain: ClassDeclaration[] = [];
    let current: ClassDeclaration | null = cls;
    while (current !== null && !chain.includes(current)) {
      chain.push(current);
      current = this.baseOf(current);
    }
    return chain;
  }

  private baseOf(cls: ClassDeclaration): ClassDeclaration | null {
    const written = cls.getExtends()?.getExpression();
    const base =
      written === undefined
        ? undefined
        : (this.reading.resolution.resolveWrittenClass(written) ?? undefined);
    return Node.isClassDeclaration(base) ? base : null;
  }

  private decoratorsIn(sourceFile: SourceFile): FileDecorators {
    const known = this.byFile.get(sourceFile);
    if (known !== undefined) {
      return known;
    }
    const { forms, modules, resolution } = this.reading;
    const applying = (names: string[]) =>
      new AppliedDecorators(sourceFile, names, modules, resolution);
    const found: FileDecorators = {
      listing: applying(forms.forms.map((form) => form.decorator)),
      onParameters: applying(
        forms.forms.flatMap(({ onParameters: known }) =>
          known === undefined ? [] : [...known.on, ...known.notOn],
        ),
      ),
    };
    this.byFile.set(sourceFile, found);
    return found;
  }
}

interface FileDecorators {
  listing: AppliedDecorators;
  onParameters: AppliedDecorators;
}

interface ParameterDecorator {
  /** The framework's name for it, or null for the project's or a package's own. */
  name: string | null;
  args: readonly (BoundExpression | undefined)[];
}

/** Whether a parameter's type is a class, `CreateCatDto` but not `string`, `CatFilter[]` or an interface. */
function hasClassType(parameter: ParameterDeclaration): boolean {
  const type = parameter.getTypeNode();
  return (
    Node.isTypeReference(type) &&
    type.getTypeArguments().length === 0 &&
    classNamed(type.getTypeName()) !== null
  );
}

/** Whether a middleware may run for this route: something it lists may cover it, and nothing it leaves out surely does. */
function runsFor(routes: MiddlewareRoutes, route: ServedRoute): boolean {
  const file = route.controller.getSourceFile().getFilePath();
  const name = route.controller.getName();
  const covered =
    routes.controllers.some((one) => one.file === file && one.name === name) ||
    routes.covers.some((one) =>
      routes.onApplication === true
        ? mayCoverWhole(one, route)
        : mayCover(one, route),
    );
  return covered && !routes.leavesOut.some((one) => surelyCovers(one, route));
}

/** Whether a path the application matches may cover the route, whatever its method. */
function mayCoverWhole({ path }: CoveredRoute, route: ServedRoute): boolean {
  const whole = route.path?.whole ?? null;
  return path === null || whole === null || pathMayCover(path, true, whole);
}

const EVERY_VERB = "*";

/** Whether a listed path may cover the route. One with a pattern in the middle may cover any. */
function mayCover(listed: CoveredRoute, route: ServedRoute): boolean {
  const { method, path } = listed;
  // Express sends a HEAD request through what is registered for GET.
  const methodMeets =
    method === null ||
    [method, route.method].includes(EVERY_VERB) ||
    method === route.method ||
    (method === "GET" && route.method === "HEAD");
  if (!methodMeets || path === null || route.path === null) {
    return methodMeets;
  }
  const { served, declared, atDefaultVersion } = route.path;
  const below = listed.andBelow === true;
  const withoutVersion = atDefaultVersion || listed.versioned === true;
  return (
    pathMayCover(path, below, served) ||
    (withoutVersion && pathMayCover(path, below, declared))
  );
}

function pathMayCover(path: string, below: boolean, served: string): boolean {
  const covering = segmentsListed(path);
  const own = segmentsListed(served);
  if (hasPattern(covering.segments) || hasPattern(own.segments)) {
    return true;
  }
  const length = covering.segments.length;
  const fits =
    length > own.segments.length
      ? own.andBelow
      : below || covering.andBelow || length === own.segments.length;
  const shared = Math.min(length, own.segments.length);
  return (
    fits &&
    routePathsMeet(
      pathOf(covering.segments.slice(0, shared)),
      pathOf(own.segments.slice(0, shared)),
    )
  );
}

/** Whether an exclusion takes every request to the route. One without a version leaves a versioned route in, even at the default version. */
function surelyCovers(
  { method, path, versioned }: CoveredRoute,
  route: ServedRoute,
): boolean {
  const methodCovers = method === EVERY_VERB || method === route.method;
  if (!methodCovers || versioned || path === null || route.path === null) {
    return false;
  }
  const { segments, andBelow } = segmentsListed(path);
  const own = segmentsListed(route.path.served).segments;
  const fits = andBelow
    ? segments.length <= own.length
    : segments.length === own.length;
  return (
    fits &&
    !hasPattern(segments) &&
    routePathAdmits(pathOf(segments), pathOf(own.slice(0, segments.length)))
  );
}

/** Whether a path has a wildcard, a group or an optional part suss doesn't match, `ab*cd` or `cats/{:id}/toys`. */
function hasPattern(segments: readonly string[]): boolean {
  return segments.some((segment) => /[*(+?{]/.test(segment));
}

const pathOf = (segments: readonly string[]) => `/${segments.join("/")}`;
