/**
 * Finds the framework decorator a class has on it, including when the
 * class has a project decorator built out of it.
 *
 * A codebase that wants every resolver to also set some metadata writes
 * its own decorator that calls the framework's, and applies that one
 * instead. The class is still a resolver, and nothing about it says so
 * by name. The same goes for the framework's own decorator imported
 * under another name. The fact layer says which library a decorator
 * comes down to, so a wrapper is recognized by what it calls.
 */

import { Node, SyntaxKind } from "ts-morph";

import { literalOf, record, text, type Value } from "@suss/values";

import { hasBody } from "../resolve/unfollowedCall.js";
import { climbSyntax } from "../walk/unwrap.js";
import { boundArguments, boundValue } from "./boundExpression.js";
import { importedDecoratorLocals } from "./decoratedMembers.js";
import { functionValueOf, writtenNodeOf } from "./resolveValue.js";

import type { CallExpression, ClassDeclaration, Decorator } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";
import type { BoundExpression } from "./boundExpression.js";

/**
 * The framework decorator on a class, and which of `names` it comes
 * down to.
 *
 * The arguments are the ones the framework gets. A project wrapper
 * writes them inside itself, so they come with the class's call to it,
 * and `@Api("cats")` on `(path) => Controller(`api/${path}`)` gives
 * `api/cats`. An argument is undefined when the class leaves out what
 * the wrapper passes on. The list is null when the wrapper picks between
 * several framework calls and nothing settles which.
 */
export interface FrameworkDecorator {
  decorator: Decorator;
  standsFor: string;
  args: readonly (BoundExpression | undefined)[] | null;
}

/** A call to the framework's decorator, with the wrapper calls it runs under, innermost first. */
interface FrameworkCall {
  call: CallExpression;
  calls: readonly CallExpression[];
}

/** Whether a callee is the framework's decorator, or also whether it calls into it. */
type StandsFor = (
  callee: Node,
  reach: "importedAsOf" | "importedNamesOf",
) => boolean;

/**
 * The decorator on `cls` that stands for one of `names`. One imported
 * from `modules` stands for itself. Anything else has to have one of
 * those names, or reach one of them by calling into `modules`.
 *
 * Null when the class has no such decorator.
 */
export function classDecoratorStandingFor(
  cls: ClassDeclaration,
  names: string[],
  modules: string[],
  resolution: ResolutionStore | undefined,
): FrameworkDecorator | null {
  // An import first, so a class with the framework's own decorator, by
  // far the common case, never pays for the queries below.
  const imported = importedDecoratorLocals(cls.getSourceFile(), modules, names);
  for (const decorator of cls.getDecorators()) {
    const standsFor = imported.get(decorator.getName());
    if (standsFor !== undefined) {
      return { decorator, standsFor, args: argumentsOnClass(decorator) };
    }
  }

  for (const candidate of names) {
    const decorator = cls.getDecorator(candidate);
    if (decorator !== undefined) {
      return {
        decorator,
        standsFor: candidate,
        args: frameworkArgs(decorator, candidate, modules, resolution),
      };
    }
  }

  if (resolution === undefined) {
    return null;
  }

  for (const decorator of cls.getDecorators()) {
    const applied = calleesOf(decorator, resolution).flatMap((callee) =>
      resolution.importedNamesOf(callee, modules),
    );
    const standsFor = names.find((name) => applied.includes(name));
    if (standsFor !== undefined) {
      return {
        decorator,
        standsFor,
        args: frameworkArgs(decorator, standsFor, modules, resolution),
      };
    }
  }
  return null;
}

/** A framework decorator that applying some decorator applies, and the arguments it gets. */
export interface AppliedDecorator {
  name: string;
  args: readonly (BoundExpression | undefined)[];
  /** The decorator as the code applies it, a project's own when that calls the framework's. */
  from: Decorator;
}

/**
 * Every decorator of `names` that a project's own one applies, in the
 * order it lists them: both of `@Auth()` written as
 * `applyDecorators(UseGuards(AuthGuard), HttpCode(204))`.
 */
export function decoratorsAppliedBy(
  decorator: Decorator,
  names: readonly string[],
  modules: string[],
  resolution: ResolutionStore,
): AppliedDecorator[] {
  const asked: StandsFor = (callee, reach) =>
    resolution[reach](callee, modules).some((name) => names.includes(name));
  return frameworkCallsIn(
    writtenAs(decorator, resolution),
    [],
    asked,
    resolution,
  ).flatMap(({ call, calls }) => {
    const known = resolution.importedAsOf(call.getExpression(), modules);
    const name = names.find((one) => known.includes(one));
    return name === undefined
      ? []
      : [
          {
            name,
            args: boundArguments(call, calls, resolution),
            from: decorator,
          },
        ];
  });
}

/**
 * What the framework's decorator was given. A wrapper the run can't see
 * into, such as one a stub declares, is taken to pass on what the class
 * gave it.
 */
function frameworkArgs(
  decorator: Decorator,
  standsFor: string,
  modules: string[],
  resolution: ResolutionStore | undefined,
): FrameworkDecorator["args"] {
  if (resolution === undefined) {
    return argumentsOnClass(decorator);
  }

  const made = frameworkCallsIn(
    writtenAs(decorator, resolution),
    [],
    (one, reach) => resolution[reach](one, modules).includes(standsFor),
    resolution,
  );
  if (made.length === 0) {
    const wrapper = resolution.resolveCallable(calleeOf(decorator));
    return wrapper !== null && hasBody(wrapper)
      ? null
      : argumentsOnClass(decorator);
  }
  const taken = made.length === 1 ? made[0] : callTaken(made, resolution);
  return taken === undefined
    ? null
    : boundArguments(taken.call, taken.calls, resolution);
}

function argumentsOnClass(decorator: Decorator): BoundExpression[] {
  return decorator.getArguments().map((node) => ({ node, calls: [] }));
}

/**
 * The code that applying a decorator runs: the call on the class, or for
 * a bare name the function it is or the value it is set to, as in
 * `const Cats = Controller("cats")`.
 */
function writtenAs(
  decorator: Decorator,
  resolution: ResolutionStore,
): Node | null {
  const applied = decorator.getCallExpression();
  if (applied !== undefined) {
    return applied;
  }
  const name = decorator.getExpression();
  return resolution.resolveCallable(name) ?? writtenNodeOf(name, resolution);
}

/** What to ask about to learn what a decorator is: what it calls, and for a bare name what it is set to calls. */
function calleesOf(decorator: Decorator, resolution: ResolutionStore): Node[] {
  const inside =
    decorator.getCallExpression() === undefined
      ? callsWrittenIn(writtenAs(decorator, resolution))
      : [];
  return [calleeOf(decorator), ...inside.map((call) => call.getExpression())];
}

function callsWrittenIn(code: Node | null): CallExpression[] {
  if (code === null) {
    return [];
  }
  const inside = code.getDescendantsOfKind(SyntaxKind.CallExpression);
  return Node.isCallExpression(code) ? [code, ...inside] : inside;
}

/** The framework calls that running `code` makes, through as many project wrappers as it takes. */
function frameworkCallsIn(
  code: Node | null,
  calls: readonly CallExpression[],
  standsFor: StandsFor,
  resolution: ResolutionStore,
): FrameworkCall[] {
  return callsWrittenIn(code).flatMap((call) => {
    const callee = call.getExpression();
    if (!standsFor(callee, "importedNamesOf")) {
      return [];
    }
    if (standsFor(callee, "importedAsOf")) {
      return [{ call, calls }];
    }
    const wrapper = calls.includes(call)
      ? null
      : resolution.resolveCallable(callee);
    return frameworkCallsIn(wrapper, [call, ...calls], standsFor, resolution);
  });
}

/**
 * The one call a wrapper makes for the class. Given a path, the wrapper
 * `path ? Controller(path) : Controller()` makes the first. Undefined
 * when what the class passed doesn't settle it.
 */
function callTaken(
  made: readonly FrameworkCall[],
  resolution: ResolutionStore,
): FrameworkCall | undefined {
  const given: [Node, Value][] = made.map(({ call }, position) => [
    resultAround(call),
    text(String(position)),
  ]);
  // `type ? Resolver(type) : Resolver()` asks whether it was given a function.
  const functions = made
    .flatMap(({ calls }) => calls.flatMap((call) => call.getArguments()))
    .filter((argument) => functionValueOf(argument, resolution) !== null);
  for (const argument of functions) {
    given.push([argument, record([], true)]);
  }

  const taken = made.filter((one, position) => {
    const choice = choiceBetween(one);
    return (
      choice !== null &&
      literalOf(boundValue(choice, resolution, given)) === String(position)
    );
  });
  return taken.length === 1 ? taken[0] : undefined;
}

/** The whole expression a call is passed along in, as `applyDecorators(Controller(path))` is for `Controller(path)`. */
function resultAround(call: Node): Node {
  const whole = climbSyntax(call);
  const parent = whole.getParent();
  return Node.isCallExpression(parent) ? resultAround(parent) : whole;
}

/** What to read to learn whether the call is made: the conditional it is an arm of, else what the wrapper returns to its caller. */
function choiceBetween({ call, calls }: FrameworkCall): BoundExpression | null {
  const conditional = resultAround(call).getParentWhile(
    Node.isConditionalExpression,
  );
  if (conditional !== undefined) {
    return { node: conditional, calls };
  }
  const [wrapped, ...outer] = calls;
  return wrapped === undefined ? null : { node: wrapped, calls: outer };
}

/**
 * What a decorator names, whether it is applied bare or called:
 * `@Resolver` and `@Resolver(() => User)` both name `Resolver`, and
 * `@ns.Resolver()` gives the property read, since that is the
 * expression the fact layer can follow.
 */
function calleeOf(decorator: Decorator): Node {
  const call = decorator.getCallExpression();
  if (call !== undefined) {
    return call.getExpression();
  }
  return decorator.getExpression();
}
