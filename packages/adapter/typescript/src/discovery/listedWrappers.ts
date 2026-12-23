/**
 * What a guard, an interceptor, a pipe, an exception filter or a
 * middleware listed for a route is, and what a summary calls it.
 *
 * A list has an instance, `new RolesGuard("admin")`, a class the
 * framework makes itself, `RolesGuard`, a function, or a call that gives
 * back one of those, such as passport's `AuthGuard("jwt")`. suss doesn't
 * read what any of them does yet, so each one comes out as a reference
 * that says where to look. Its name never matches a function's summary,
 * since that summary wouldn't say what the function sends as a wrapper.
 */

import { Node } from "ts-morph";

import { caughtByAnyOf } from "@suss/extractor";

import { factKeyOf } from "../facts/extract.js";
import { classesListed } from "../resolve/exceptionClasses.js";
import { isInExternalCode } from "../resolve/unfollowedCall.js";
import { passedFor } from "./boundExpression.js";
import { importedDecoratorLocals } from "./decoratedMembers.js";
import { arrayElementsOf, writtenNodeOf } from "./resolveValue.js";
import { toFunctionRoot } from "./shared.js";
import { declaredIn } from "./wrappedExport.js";

import type { WrapperReference } from "@suss/behavioral-ir";
import type { RouteWrapperForm, RouteWrapperForms } from "@suss/extractor";
import type { ResolutionStore } from "../facts/store.js";
import type { BoundExpression } from "./boundExpression.js";

/** One thing the framework runs around a route, in plain data a cache can store. */
export interface ListedWrapper {
  /** What a reader calls one, "guard". */
  what: string;
  runs: RouteWrapperForm["runs"];
  /** What a gap calls this one. */
  callee: string;
  reference: WrapperReference;
  /** Set for one that looks only at a parameter whose type is a class. */
  checksClassTypes?: true;
}

export type ListedForm = Pick<
  RouteWrapperForm,
  "what" | "runs" | "catchesDecorator"
>;

/** What reading a list needs beside the list. */
export interface WrapperReading {
  forms: RouteWrapperForms;
  /** The modules the framework's decorators come from. */
  modules: string[];
  resolution: ResolutionStore;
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

/** What one entry of a list is, or null when the library says it never responds. */
export function wrapperListed(
  entry: BoundExpression,
  form: ListedForm,
  { forms, modules, resolution }: WrapperReading,
): ListedWrapper | null {
  const passed = passedFor(entry, resolution) ?? entry;
  const node = lookedUp(factKeyOf(passed.node), forms.application.lookup);
  const made = writtenNodeOf(node, resolution);
  const written = made !== null && Node.isNewExpression(made) ? made : node;
  const named =
    Node.isNewExpression(written) || Node.isCallExpression(written)
      ? written.getExpression()
      : written;

  const known = behaviourInLibrary(named, forms.library, resolution);
  if (known === "neverResponds") {
    return null;
  }
  const cls = resolution.resolveWrittenClass(named) ?? undefined;
  const { callee, ...place } = placeOf(named, cls, form.what, resolution);
  return {
    what: form.what,
    runs: form.runs,
    callee,
    reference: {
      ...place,
      ...(form.runs === "onThrow"
        ? { onThrow: true, ...caughtBy(cls, form, modules, resolution) }
        : {}),
    },
    ...(known === "checksClassTypes" ? { checksClassTypes: true } : {}),
  };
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

function behaviourInLibrary(
  named: Node,
  library: RouteWrapperForms["library"],
  resolution: ResolutionStore,
): "neverResponds" | "checksClassTypes" | undefined {
  return Object.entries(library)
    .flatMap(([module, known]) =>
      resolution.importedAsOf(named, [module]).map((name) => known[name]),
    )
    .find((one) => one !== undefined);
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
