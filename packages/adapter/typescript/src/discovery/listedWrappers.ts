/**
 * What a guard, an interceptor, a pipe, an exception filter or a
 * middleware listed for a route is, and what a summary calls it.
 *
 * A list has an instance, `new RolesGuard("admin")`, a class the
 * framework makes itself, `RolesGuard`, a function, or a call that gives
 * back one of those, such as passport's `AuthGuard("jwt")`. One the pack
 * lists comes out with what it sends, and a guard of the project's with
 * its `canActivate`. suss doesn't read any other yet. Its reference only
 * says where to look, under a name no function's summary has.
 */

import { Node } from "ts-morph";

import { caughtByAnyOf, libraryOutcomes } from "@suss/extractor";

import { factKeyOf } from "../facts/extract.js";
import { classesListed } from "../resolve/exceptionClasses.js";
import { isInExternalCode } from "../resolve/unfollowedCall.js";
import { passedFor } from "./boundExpression.js";
import { importedDecoratorLocals } from "./decoratedMembers.js";
import { type KnownWrapper, knownWrapperOf } from "./libraryWrapperReading.js";
import { arrayElementsOf, writtenNodeOf } from "./resolveValue.js";
import { toFunctionRoot } from "./shared.js";
import { declaredIn } from "./wrappedExport.js";
import { methodCalledOn } from "./wrapperMethod.js";

import type { LibraryOutcomes, WrapperReference } from "@suss/behavioral-ir";
import type {
  ArgumentPlace,
  ClassCheck,
  DiscoveryPattern,
  LibraryWrapper,
  PassedValue,
  RouteWrapperForm,
  RouteWrapperForms,
} from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";
import type { BoundExpression } from "./boundExpression.js";
import type { LibraryListing } from "./libraryWrapperReading.js";
import type { DiscoveredUnit } from "./shared.js";

/** One thing the framework runs around a route. Everything but `unit` is plain data, which a cache can store. */
export interface ListedWrapper {
  /** What a reader calls one, "guard". */
  what: string;
  runs: RouteWrapperForm["runs"];
  /** What a gap calls this one. */
  callee: string;
  reference: WrapperReference;
  /** Set when suss doesn't know all that it sends, with why for one it read in part. The route gets a gap. */
  unread?: { because?: string };
  /** The function the reference points at, for one suss reads. */
  unit?: DiscoveredUnit;
  /** The decorators that can turn it off for a route, for a library's. */
  turnedOffBy?: RouteDecorators;
  /** Set for one that checks a value against the rules on its class, and lets any other value through. */
  classCheck?: {
    /** What it sends for a class without rules, or null when it lets that one through too. */
    withoutRules: LibraryOutcomes | null;
    /** The option the code passes that makes it check other values as well. */
    checksMoreWith?: string;
  };
}

/** Decorators that a package exports. */
export interface RouteDecorators {
  module: string;
  names: readonly string[];
}

export type ListedForm = Pick<
  RouteWrapperForm,
  "what" | "runs" | "catchesDecorator" | "onParameters" | "method"
>;

/** What reading a list needs beside the list. */
export interface WrapperReading {
  forms: RouteWrapperForms;
  /** The modules the framework's decorators come from. */
  modules: string[];
  library: LibraryListing;
  resolution: ResolutionStore;
}

/** The reading for a pack's decorated routes, or null when its framework runs nothing around them. */
export function wrapperReadingFor(
  match: Extract<DiscoveryPattern["match"], { type: "decoratedRoute" }>,
  libraryWrappers: readonly LibraryWrapper[],
  resolution: ResolutionStore,
): WrapperReading | null {
  const modules = [match.importModule].flat();
  const constants = { modules, values: match.statusCodeConstants ?? {} };
  return match.wrappers === undefined
    ? null
    : {
        forms: match.wrappers,
        modules,
        library: { wrappers: libraryWrappers, constants },
        resolution,
      };
}

/** Each entry of a list, with an array or a spread replaced by its elements. One suss can't read stays an entry. */
export function entriesOf(
  listed: readonly BoundExpression[],
  resolution: ResolutionStore,
): BoundExpression[] {
  return listed.flatMap(({ node, calls }) => {
    const value = Node.isSpreadElement(node) ? node.getExpression() : node;
    const elements =
      value !== node || Node.isArrayLiteralExpression(value)
        ? arrayElementsOf(value, resolution)
        : null;
    return elements === null
      ? [{ node: value, calls }]
      : entriesOf(
          elements.map((element) => ({ node: element, calls })),
          resolution,
        );
  });
}

/** What one entry of a list is, or null when the pack says it never responds. */
export function wrapperListed(
  entry: BoundExpression,
  form: ListedForm,
  { forms, modules, library, resolution }: WrapperReading,
): ListedWrapper | null {
  const passed = passedFor(entry, resolution) ?? entry;
  const node = lookedUp(factKeyOf(passed.node), forms.application.lookup);
  const made = writtenNodeOf(node, resolution) ?? node;
  const isMade = Node.isNewExpression(made) || Node.isCallExpression(made);
  const known = knownWrapperOf(
    { node: isMade ? made : node, calls: passed.calls },
    library,
    resolution,
  );
  if (known !== null) {
    return fromLibrary(known, form);
  }

  const written = Node.isNewExpression(made) ? made : node;
  const named =
    Node.isNewExpression(written) || Node.isCallExpression(written)
      ? written.getExpression()
      : written;
  const cls = resolution.resolveWrittenClass(named) ?? undefined;
  const { callee, ...place } = placeOf(named, cls, form.what, resolution);
  const called =
    form.method === undefined
      ? null
      : methodCalledOn(
          [...new Set([named, written])],
          { what: form.what, method: form.method },
          resolution,
        );
  return {
    what: form.what,
    runs: form.runs,
    callee,
    ...(called ?? { unread: {} }),
    reference: {
      ...(called?.reference ?? place),
      ...(form.runs === "onThrow"
        ? { onThrow: true, ...caughtBy(cls, form, modules, resolution) }
        : {}),
    },
  };
}

/** A wrapper the pack lists, or null for one that never responds. It has no `library` for a version the pack doesn't cover. */
function fromLibrary(
  known: KnownWrapper,
  { what, runs, onParameters }: ListedForm,
): ListedWrapper | null {
  const { module, name, outcomes } = known;
  if (outcomes?.refuses.length === 0 && outcomes.mayAlso === undefined) {
    return null;
  }

  const check = onParameters?.checksClass;
  const names = known.entries.flatMap(({ turnedOffBy }) => turnedOffBy ?? []);
  return {
    what,
    runs,
    callee: name,
    ...(names.length === 0 ? {} : { turnedOffBy: { module, names } }),
    reference: {
      file: module,
      name: `${what} ${name}`,
      ...(outcomes === null ? {} : { library: outcomes }),
    },
    ...(outcomes === null ? { unread: {} } : {}),
    ...(check?.name === name ? { classCheck: classCheckBy(known, check) } : {}),
  };
}

/** What a library's class check does for a class without rules, and why it may check more than its parameters say. */
function classCheckBy(
  { entries, reading }: KnownWrapper,
  { evenWithoutRules, checksMoreWith }: ClassCheck,
): NonNullable<ListedWrapper["classCheck"]> {
  const sentWith = (argument: ArgumentPlace): LibraryOutcomes[] => {
    const only = entries.map((entry) => ({
      ...entry,
      refuses: entry.refuses.map((one) => ({ ...one, onlyWith: { argument } })),
    }));
    const outcomes = libraryOutcomes(only, reading);
    return outcomes === null || outcomes.refuses.length === 0 ? [] : [outcomes];
  };
  // Options that only do it together are as uncertain as the least certain one.
  const sentWithAll = (together: readonly ArgumentPlace[]) => {
    const sent = together.flatMap(sentWith);
    return sent.length < together.length
      ? []
      : [sent.find((one) => !isSure(one)) ?? sent[0]];
  };
  const withoutRules = evenWithoutRules.flatMap(sentWithAll);
  const [more] = checksMoreWith.flatMap((place) =>
    isPassed(reading.argument(place)) ? (place.property ?? []) : [],
  );
  return {
    withoutRules: withoutRules.find(isSure) ?? withoutRules[0] ?? null,
    ...(more === undefined ? {} : { checksMoreWith: more }),
  };
}

function isSure({ refuses }: LibraryOutcomes): boolean {
  return refuses.every(({ doubt }) => doubt === undefined);
}

function isPassed(argument: PassedValue): boolean {
  return argument.is === "constant"
    ? argument.value !== null && argument.value !== false
    : argument.is !== "absent";
}

/** `RolesGuard` in `app.get(RolesGuard)`, which asks the application for the one it built. */
function lookedUp(node: Node, lookup: string): Node {
  if (!Node.isCallExpression(node)) {
    return node;
  }
  const callee = node.getExpression();
  const [asked] = node.getArguments();
  return asked !== undefined &&
    Node.isPropertyAccessExpression(callee) &&
    callee.getName() === lookup
    ? factKeyOf(asked)
    : node;
}

/** Where to look for it and what to call it there: its class, or the function or package the code gives. */
function placeOf(
  named: Node,
  cls: Node | undefined,
  what: string,
  resolution: ResolutionStore,
): { callee: string; file: string; name: string; line?: number } {
  const className = Node.isClassDeclaration(cls) ? cls.getName() : undefined;
  if (cls !== undefined && className !== undefined) {
    return {
      callee: className,
      file: cls.getSourceFile().getFilePath(),
      name: className,
    };
  }

  if (toFunctionRoot(named) !== null || Node.isObjectLiteralExpression(named)) {
    const line = named.getStartLineNumber();
    return {
      callee: `written on line ${line}`,
      file: named.getSourceFile().getFilePath(),
      name: `${what} on line ${line}`,
      line,
    };
  }

  const callee = named.getText();
  const declared = resolution.resolveCallable(named)?.getSourceFile();
  return {
    callee,
    file:
      declared === undefined || isInExternalCode(declared)
        ? declaredIn(named, resolution)
        : declared.getFilePath(),
    name: `${what} ${callee}`,
  };
}

/** The errors an exception filter's class says it takes. A filter whose class says none takes any. */
function caughtBy(
  cls: Node | undefined,
  form: ListedForm,
  modules: string[],
  resolution: ResolutionStore,
): Partial<WrapperReference> {
  if (form.catchesDecorator === undefined || !Node.isClassDeclaration(cls)) {
    return { mayCatchAny: true };
  }
  const locals = importedDecoratorLocals(cls.getSourceFile(), modules, [
    form.catchesDecorator,
  ]);
  const listed = cls
    .getDecorators()
    .filter((decorator) => locals.has(decorator.getName()))
    .flatMap((decorator) => decorator.getArguments());
  const classes = entriesOf(
    listed.map((node) => ({ node, calls: [] })),
    resolution,
  );
  return classes.length === 0
    ? {}
    : caughtByAnyOf(classes.map(({ node }) => classesListed(node)));
}
