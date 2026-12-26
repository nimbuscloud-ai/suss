// decoratedMethod.ts: discover NestJS-style decorator-driven
// resolvers / handlers (`@Resolver()` class with `@Query` / `@Mutation`
// / `@ResolveField` / `@Subscription` methods).

import { type Identifier, Node, type SourceFile } from "ts-morph";

import { force, literalOf, type Value } from "@suss/values";

import { evaluatedValue } from "../values/evaluator.js";
import { boundValue, passedFor } from "./boundExpression.js";
import {
  importedDecoratorLocals,
  inheritedDecoratedCallablesOf,
} from "./decoratedMembers.js";
import { classDecoratorStandingFor } from "./decoratorComposition.js";
import {
  couldResolveToFunction,
  isFunctionRoot,
  parameterBinding,
} from "./shared.js";

import type { DiscoveryPattern } from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";
import type { BoundExpression } from "./boundExpression.js";
import type { DecoratedCallable } from "./decoratedMembers.js";
import type { DiscoveredUnit } from "./shared.js";

type DecoratedMethodMatch = Extract<
  DiscoveryPattern["match"],
  { type: "decoratedMethod" }
>;

const FIELD_NOT_READ =
  "The name this resolver's decorator gives the field does not come to one string, so the binding has no field and doesn't pair with anything";

/**
 * The type whose field this method implements, or null when the source
 * does not say.
 *
 * A method decorator that settles the type itself wins. `@Query` puts
 * its field on the root `Query` type however the class is decorated, so
 * `@Resolver(() => User)` above a `@Query` says which type
 * `@ResolveField` members hang off and nothing about the query. Reading
 * it the other way files every root operation under the wrong type.
 *
 * A decorator the map leaves out needs the class to say which type, and
 * a class that doesn't leaves nowhere to read it from.
 */
function resolverTypeName(args: {
  classTypeName: string | null;
  decoratorName: string;
  typeMap: Record<string, string>;
}): string | null {
  return args.typeMap[args.decoratorName] ?? args.classTypeName ?? null;
}

/**
 * The type a class decorator's first argument gives, as in
 * `@Resolver(() => Foo)`, `@Resolver(Foo)` and `@Resolver("Foo")`. Null
 * for a shape this doesn't read, such as `forwardRef(() => Foo)`.
 */
function resolverClassTypeName(
  decoratorArg: BoundExpression | undefined,
  match: DecoratedMethodMatch,
  resolution: ResolutionStore | undefined,
): string | null {
  if (decoratorArg === undefined) {
    return null;
  }
  const written = literalOf(boundValue(decoratorArg, resolution));
  if (written !== null) {
    return written;
  }

  const { node, calls } = decoratorArg;
  const type = passedFor(
    { node: Node.isArrowFunction(node) ? node.getBody() : node, calls },
    resolution,
  )?.node;
  // The name of a parameter nothing was passed for is no type.
  return Node.isIdentifier(type) && parameterBinding(type) === null
    ? schemaTypeName(type, match, resolution)
    : null;
}

/**
 * The name a class has in the schema: the one its own decorator gives,
 * as `@ObjectType("Recipe")` does, else the name it is declared under.
 * Null when its decorator gives a name that isn't read. A class the run
 * can't see goes by the name the resolver writes.
 */
function schemaTypeName(
  type: Identifier,
  match: DecoratedMethodMatch,
  resolution: ResolutionStore | undefined,
): string | null {
  const cls = resolution?.resolveWrittenClass(type) ?? undefined;
  if (!Node.isClassDeclaration(cls)) {
    return type.getText();
  }

  const locals = importedDecoratorLocals(
    cls.getSourceFile(),
    [match.importModule].flat(),
    match.typeDecorators ?? [],
  );
  const decorator = cls
    .getDecorators()
    .find((one) => locals.has(one.getName()));
  const [first] = decorator?.getArguments() ?? [];
  const given =
    first === undefined ? undefined : evaluatedValue(first, resolution);
  return given === undefined || given.kind === "record"
    ? (cls.getName() ?? type.getText())
    : literalOf(given);
}

/**
 * The field a handler implements: the name its decorator gives, as in
 * `@Query("user")` or `@Query(() => User, { name: "user" })`, else the
 * method's own. Null when the decorator gives one that isn't read.
 */
function fieldNameOf(
  { decorator, name }: DecoratedCallable,
  resolution: ResolutionStore | undefined,
): string | null {
  for (const arg of decorator.getArguments()) {
    if (isTypeFunction(arg, resolution)) {
      continue;
    }
    const given = nameGivenBy(evaluatedValue(arg, resolution));
    if (given !== undefined) {
      return given;
    }
  }
  return name;
}

/** Whether an argument is the function that says which type the field returns, such as `() => User`. */
function isTypeFunction(
  arg: Node,
  resolution: ResolutionStore | undefined,
): boolean {
  return (
    isFunctionRoot(arg) ||
    (couldResolveToFunction(arg) && resolution?.resolveCallable(arg) != null)
  );
}

/** The name a string or an options object gives, null when it isn't read, and undefined when there is none. */
function nameGivenBy(value: Value): string | null | undefined {
  if (value.kind !== "record") {
    return literalOf(value);
  }
  const name = value.fields.get("name");
  if (name === undefined) {
    return value.open ? null : undefined;
  }
  return literalOf(force(name.value));
}

export function discoverDecoratedMethods(
  sourceFile: SourceFile,
  match: DecoratedMethodMatch,
  kind: string,
  resolution?: ResolutionStore,
): DiscoveredUnit[] {
  const classes = sourceFile.getClasses();
  if (classes.length === 0) {
    return [];
  }
  // A resolver with no method decorators of its own can still inherit
  // decorated handlers from a base class it extends.
  const acceptedModules = [match.importModule].flat();
  const localMethodDecorators = importedDecoratorLocals(
    sourceFile,
    acceptedModules,
    match.methodDecorators,
  );
  const hasExtendedClass = classes.some(
    (cls) => cls.getExtends() !== undefined,
  );
  if (localMethodDecorators.size === 0 && !hasExtendedClass) {
    return [];
  }

  const localsByFile = new Map<SourceFile, Map<string, string>>([
    [sourceFile, localMethodDecorators],
  ]);
  const results: DiscoveredUnit[] = [];
  for (const cls of classes) {
    const marker = classDecoratorStandingFor(
      cls,
      match.classDecorators,
      acceptedModules,
      resolution,
    );
    if (marker === null) {
      continue;
    }
    const classTypeName = resolverClassTypeName(
      marker.args?.[0],
      match,
      resolution,
    );

    const className = cls.getName() ?? "<anon-class>";
    for (const handler of inheritedDecoratedCallablesOf(
      cls,
      acceptedModules,
      match.methodDecorators,
      resolution,
      localsByFile,
    )) {
      const fieldName = fieldNameOf(handler, resolution);
      const typeName = resolverTypeName({
        classTypeName,
        decoratorName: handler.canonicalName,
        typeMap: match.methodDecoratorTypeMap,
      });

      results.push({
        func: handler.func,
        kind,
        // The class's name keeps two methods of one name in a file apart.
        name: `${className}.${handler.name}`,
        resolverInfo: { typeName, fieldName: fieldName ?? "" },
        ...(fieldName === null ? { unreadBinding: FIELD_NOT_READ } : {}),
      });
    }
  }
  return results;
}
