/**
 * What a framework runs around each decorated route of a file, in the
 * order it runs: middleware first, then guards, interceptors and pipes,
 * and the exception filters last.
 *
 * Each kind is listed for the whole application, on the controller, on
 * the method, or on a parameter for a pipe. The route gets a reference to
 * each. One the pack lists brings the statuses it sends, and a guard of
 * the project's gets a summary. suss doesn't read what any other does yet,
 * so that one puts the route's statuses in doubt and leaves a gap that
 * says which one it is.
 */

import { type ClassDeclaration, Node, type SourceFile } from "ts-morph";

import {
  eitherInputs,
  routePathAdmits,
  routePathsMeet,
  UNREAD_INPUT,
} from "@suss/behavioral-ir";
import { doubtedOutcomes } from "@suss/extractor";

import { classNamed } from "../resolve/exceptionClasses.js";
import { AppliedDecorators } from "./appliedDecorators.js";
import { classChain } from "./classChain.js";
import { ClassRules, type TypedClass } from "./classRules.js";
import { segmentsListed } from "./globalPrefix.js";
import {
  entriesOf,
  isSure,
  type ListedWrapper,
  type RouteDecorators,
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

import type { LibraryOutcomes, WrapperReference } from "@suss/behavioral-ir";
import type { RouteWrapperForm } from "@suss/extractor";
import type { Decorator, ParameterDeclaration } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { BoundExpression } from "./boundExpression.js";
import type { AppliedDecorator } from "./decoratorComposition.js";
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

export type RouteWrapping = Pick<DiscoveredUnit, "routeWrappers">;

/** What runs around the routes of one file. */
export interface RouteWrappersIn {
  around(route: ServedRoute): RouteWrapping;
  /** The functions that run around the routes asked about, for the summaries their references point at. */
  units(): DiscoveredUnit[];
}

export function routeWrappersIn(
  sourceFile: SourceFile,
  reading: WrapperReading,
  mountPrefixes: MountPrefixIndex | undefined,
): RouteWrappersIn {
  const units = new Map<FunctionRoot | null, DiscoveredUnit>();
  const listedAround = wrappersListedIn(sourceFile, reading, mountPrefixes);
  return {
    around(route) {
      const found = listedAround(route);
      for (const { unit } of found) {
        if (unit !== undefined) {
          units.set(unit.func, unit);
        }
      }
      return wrapping(found);
    },
    units: () => [...units.values()],
  };
}

/** Everything that runs around a route, in the order it runs. */
function wrappersListedIn(
  sourceFile: SourceFile,
  reading: WrapperReading,
  mountPrefixes: MountPrefixIndex | undefined,
): (route: ServedRoute) => ListedWrapper[] {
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
    return [
      ...middleware,
      ...around.map((wrapper) => listed.asRunFor(route, wrapper)),
    ];
  };
}

/** The references for what runs around one route, each once. */
function wrapping(found: readonly ListedWrapper[]): RouteWrapping {
  const distinct = new Map<string, WrapperReference>();
  for (const { reference } of found) {
    const key = sameWrapper(reference);
    distinct.set(key, forBoth(distinct.get(key) ?? reference, reference));
  }
  return distinct.size === 0 ? {} : { routeWrappers: [...distinct.values()] };
}

/**
 * What two references to one wrapper have in common. A library's pipe
 * listed twice may send another status each time. Two guards may share
 * the method of the class they extend, which runs the same for both.
 */
function sameWrapper({
  unread,
  checkedInputs: _parts,
  ...reference
}: WrapperReference): string {
  return JSON.stringify([reference, unread?.because]);
}

/** One reference for two to the same wrapper. A pipe on a path parameter and on a query one checks both parts. */
function forBoth(
  { checkedInputs: parts, ...reference }: WrapperReference,
  { checkedInputs: others }: WrapperReference,
): WrapperReference {
  const checkedInputs = eitherInputs(parts, others);
  return checkedInputs === undefined
    ? reference
    : { ...reference, checkedInputs };
}

/** The wrappers decorators list, read once per class. */
class WrapperDecorators {
  private readonly byFile = new Map<SourceFile, FileDecorators>();
  private readonly byClass = new Map<string, ListedWrapper[]>();
  /** The decorators of a file that turn a wrapper off, by the package they come from. */
  private readonly byModule = new Map<string, AppliedDecorators>();
  private classRules: ClassRules | undefined;

  constructor(private readonly reading: WrapperReading) {}

  /** The ones on a class and on the classes it extends, whose own the framework runs first. */
  onClass(cls: ClassDeclaration, form: RouteWrapperForm): ListedWrapper[] {
    const key = `${form.what}|${cls.getSourceFile().getFilePath()}|${cls.getStart()}`;
    const known = this.byClass.get(key);
    if (known !== undefined) {
      return known;
    }
    const found = classChain(cls, this.reading.resolution)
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

  /** The wrapper, with a doubt on a route that has a decorator which can turn it off. */
  asRunFor(route: ServedRoute, wrapper: ListedWrapper): ListedWrapper {
    const { turnedOffBy, what, reference } = wrapper;
    if (turnedOffBy === undefined) {
      return wrapper;
    }
    const [found] = [
      route.member,
      ...classChain(route.controller, this.reading.resolution),
    ].flatMap((decorated) => this.turningOff(decorated, turnedOffBy));
    return found === undefined
      ? wrapper
      : {
          ...wrapper,
          reference: {
            ...reference,
            mayNotRun: `this route has @${found.name}, which can turn the ${what} off`,
          },
        };
  }

  private turningOff(
    decorated: Node,
    { module, names }: RouteDecorators,
  ): AppliedDecorator[] {
    if (!Node.isDecoratable(decorated)) {
      return [];
    }
    const sourceFile = decorated.getSourceFile();
    const key = [module, ...names, sourceFile.getFilePath()].join("|");
    const applied =
      this.byModule.get(key) ??
      new AppliedDecorators(
        sourceFile,
        names,
        [module],
        this.reading.resolution,
      );
    this.byModule.set(key, applied);
    return applied.on(decorated);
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
    return [
      ...outer.flatMap((wrapper) => this.runningOn(parameters, wrapper, form)),
      ...parameters.flatMap((parameter) =>
        parameter.applied
          .flatMap((one) => this.wrappersIn(this.pipesIn(one), form))
          .flatMap((wrapper) => this.runningOn([parameter], wrapper, form)),
      ),
    ];
  }

  /** The wrapper as it runs for these parameters, or none when it lets every value of theirs through. */
  private runningOn(
    parameters: readonly DecoratedParameter[],
    wrapper: ListedWrapper,
    form: RouteWrapperForm,
  ): ListedWrapper[] {
    const check = form.onParameters?.checksClass;
    if (parameters.length === 0) {
      return [];
    }

    const roles = form.onParameters?.roles;
    if (wrapper.classCheck === undefined || check === undefined) {
      return [
        checkingInputs(
          wrapper,
          roles && parameters.flatMap((one) => rolesOf(one, roles)),
        ),
      ];
    }
    this.classRules ??= new ClassRules(check, this.reading.resolution);
    const rules = this.classRules;
    const typed = parameters
      .filter(({ applied }) =>
        applied.some(({ name }) => name !== null && check.on.includes(name)),
      )
      .flatMap((parameter) => {
        const cls = rules.typedBy(parameter.node);
        return cls === null ? [] : [{ parameter, cls }];
      });
    const checked = roles && partsWithRules(typed, wrapper.classCheck, roles);
    return checkingClasses(
      wrapper,
      wrapper.classCheck,
      typed.map(({ cls }) => cls),
    ).map((one) => checkingInputs(one, checked));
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

interface DecoratedParameter {
  node: ParameterDeclaration;
  applied: readonly ParameterDecorator[];
}

type ParameterRoles = Readonly<Record<string, string>>;
type ClassChecking = NonNullable<ListedWrapper["classCheck"]>;

/** The parts of the request a parameter's decorators fill it from. suss doesn't know what a project's own decorator reads. */
function rolesOf(
  { applied }: DecoratedParameter,
  roles: ParameterRoles,
): string[] {
  return applied.map(({ name }) => roles[name ?? ""] ?? UNREAD_INPUT);
}

/** The parts of the request a class check may turn a value away from. */
function partsWithRules(
  typed: readonly { parameter: DecoratedParameter; cls: TypedClass }[],
  { withoutRules, checksMoreWith }: ClassChecking,
  roles: ParameterRoles,
): string[] {
  const checksAny = withoutRules !== null && isSure(withoutRules);
  const surely = ({ rules, unlessNullChecks }: TypedClass) =>
    unlessNullChecks !== true && (rules === "some" || checksAny);
  const parts = typed
    .filter(({ cls }) => cls.rules !== "none" || withoutRules !== null)
    .flatMap(({ parameter, cls }) =>
      surely(cls) ? rolesOf(parameter, roles) : [UNREAD_INPUT],
    );
  return checksMoreWith === undefined ? parts : [...parts, UNREAD_INPUT];
}

/** The wrapper with the parts of the request it checks, each once. Only a library's says what it sends. */
function checkingInputs(
  wrapper: ListedWrapper,
  parts: readonly string[] | undefined,
): ListedWrapper {
  if (parts === undefined || wrapper.reference.library === undefined) {
    return wrapper;
  }
  const checkedInputs = [...new Set(parts)];
  return { ...wrapper, reference: { ...wrapper.reference, checkedInputs } };
}

/** A class check, for the classes of the parameters it runs on. It sends nothing for one without rules, unless an option says so. */
function checkingClasses(
  wrapper: ListedWrapper,
  { withoutRules, checksMoreWith }: ClassChecking,
  classes: readonly TypedClass[],
): ListedWrapper[] {
  const sends = (library: LibraryOutcomes): ListedWrapper[] => [
    { ...wrapper, reference: { ...wrapper.reference, library } },
  ];
  const { library } = wrapper.reference;
  const surelyClasses = classes.filter((one) => one.unlessNullChecks !== true);
  if (surelyClasses.some(({ rules }) => rules === "some")) {
    return [wrapper];
  }

  if (withoutRules !== null && surelyClasses.length > 0) {
    return sends(withoutRules);
  }
  const maybeChecked = classes.find(
    ({ rules }) => rules !== "none" || withoutRules !== null,
  );
  const doubt = doubtAbout(maybeChecked, checksMoreWith);
  if (doubt === null) {
    return [];
  }
  return library === undefined
    ? [wrapper]
    : sends(doubtedOutcomes(library, doubt));
}

/** Why suss can't tell whether a class check turns anything away, or null when it surely lets everything through. */
function doubtAbout(
  maybeChecked: TypedClass | undefined,
  checksMoreWith: string | undefined,
): string | null {
  if (maybeChecked?.unlessNullChecks === true) {
    return `\`${maybeChecked.name}\` or nothing is checked only without \`strictNullChecks\`, and suss couldn't tell whether that is on`;
  }

  if (maybeChecked !== undefined) {
    return `suss couldn't tell whether \`${maybeChecked.name}\` has a rule to check`;
  }
  return checksMoreWith === undefined
    ? null
    : `\`${checksMoreWith}\` makes it check values suss doesn't follow`;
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
