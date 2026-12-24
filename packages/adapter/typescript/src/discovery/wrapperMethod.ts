/**
 * The function a framework calls on a guard the project wrote, which gets
 * a summary of its own that the route's reference points at.
 *
 * It is the `canActivate` of a class, of the project class it extends, or
 * of an object. A class that a factory makes, as `mixin(...)` does, has it
 * too, and the line tells two of one name apart.
 */

import { Node, type SuperExpression, SyntaxKind } from "ts-morph";

import { startLineOf } from "../lines.js";
import {
  type ClassNode,
  classChain,
  instanceMethodIn,
  isProjectClassNode,
} from "./classChain.js";
import {
  objectLiteralOf,
  propertyFunctionOf,
  propertyNamed,
} from "./resolveValue.js";
import { toFunctionRoot } from "./shared.js";

import type { WrapperReference } from "@suss/behavioral-ir";
import type { WrapperMethodShape } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { DiscoveredUnit } from "./shared.js";

/** What the framework calls on one of these, and what a reader calls one. */
interface CalledForm {
  what: string;
  method: WrapperMethodShape;
}

export interface WrapperMethod {
  unit: DiscoveredUnit;
  /** Where a reference finds the summary, and why this one may let a route through. */
  reference: Pick<WrapperReference, "file" | "name" | "line" | "mayNotRun">;
  /** Set when it can send more than its summary has. */
  unread?: { because: string };
}

/** The method on the first of these that has it, or null when suss can't read one. */
export function methodCalledOn(
  values: readonly Node[],
  form: CalledForm,
  resolution: ResolutionStore,
): WrapperMethod | null {
  const { name } = form.method;
  for (const value of values) {
    const cls = resolution.resolveWrittenClass(value);
    const found = isProjectClassNode(cls)
      ? onClass(cls, name, resolution)
      : onObject(value, name, resolution);
    if (found !== null) {
      return described(found, form, resolution);
    }
  }
  return null;
}

interface FoundMethod {
  func: FunctionRoot;
  /** The class it is written in, when that has a name. */
  className?: string;
  /** Whether another class of this name may be in the file, as one inside a factory may. */
  nested: boolean;
  /** Whether it hands over to a package's class with `super`. */
  runsPackageBase: boolean;
}

function onClass(
  cls: ClassNode,
  method: string,
  resolution: ResolutionStore,
): FoundMethod | null {
  const chain = classChain(cls, resolution);
  const found = instanceMethodIn(chain, method, resolution);
  if (found === null) {
    return null;
  }
  const { func, owner } = found;
  const above = chain.slice(chain.indexOf(owner) + 1);
  const className = owner.getName();
  return {
    func,
    ...(className === undefined ? {} : { className }),
    nested: !Node.isSourceFile(owner.getParent()),
    runsPackageBase:
      callsOnSuper(func, method) &&
      instanceMethodIn(above, method, resolution) === null,
  };
}

function onObject(
  value: Node,
  method: string,
  resolution: ResolutionStore,
): FoundMethod | null {
  const object = objectLiteralOf(value, resolution);
  const property =
    object === null ? null : propertyNamed(object, method, resolution);
  const func =
    property === null ? null : propertyFunctionOf(property, resolution);
  return func === null ? null : { func, nested: true, runsPackageBase: false };
}

function callsOnSuper(func: FunctionRoot, method: string): boolean {
  return func
    .getDescendantsOfKind(SyntaxKind.SuperKeyword)
    .some((base: SuperExpression) => {
      const read = base.getParent();
      return Node.isPropertyAccessExpression(read) && read.getName() === method;
    });
}

function described(
  { func, className, nested, runsPackageBase }: FoundMethod,
  { what, method: written }: CalledForm,
  resolution: ResolutionStore,
): WrapperMethod {
  const { name: method, responseFrom, routeFrom, ...shape } = written;
  const called = methodsCalledWithin(func, resolution);
  const responds = called.has(responseFrom);
  const line = startLineOf(func);
  const name =
    className === undefined
      ? `${what} on line ${line}`
      : `${className}.${method}`;
  const because = [
    ...(runsPackageBase ? [`runs the ${method} of a package's class too`] : []),
    ...(responds
      ? [`can send a response of its own through ${responseFrom}()`]
      : []),
  ];
  return {
    ...(because.length === 0
      ? {}
      : { unread: { because: `it ${because.join(" and ")}` } }),
    unit: {
      func,
      kind: "middleware",
      name,
      ...(className === undefined ? { nameKind: "label" as const } : {}),
      wraps: shape,
      ...(responds
        ? {
            refusalDoubt: `this ${what} may have sent a response of its own through ${responseFrom}()`,
          }
        : {}),
    },
    reference: {
      file: func.getSourceFile().getFilePath(),
      name,
      ...(nested ? { line } : {}),
      ...(routeFrom.some((one) => called.has(one))
        ? {
            mayNotRun: `this ${what} reads what the route's decorators set, and may let this route through because of it`,
          }
        : {}),
    },
  };
}

/** The names of the methods it calls, and of those called where it hands one of its parameters on. */
function methodsCalledWithin(
  func: FunctionRoot,
  resolution: ResolutionStore,
): ReadonlySet<string> {
  const names = new Set<string>();
  // A set gives back what is added while it is read, each function once.
  const reached = new Set([func]);
  for (const one of reached) {
    for (const call of resolution.callsRunBy(one)) {
      const callee = Node.isCallExpression(call) ? call.getExpression() : call;
      if (Node.isPropertyAccessExpression(callee)) {
        names.add(callee.getName());
      }
    }
    for (const called of functionsHandedTo(one, resolution)) {
      reached.add(called);
    }
  }
  return names;
}

function functionsHandedTo(
  func: FunctionRoot,
  resolution: ResolutionStore,
): FunctionRoot[] {
  return func
    .getParameters()
    .flatMap((parameter) => resolution.callsPassing(parameter))
    .flatMap(({ call }) => {
      const called = Node.isCallExpression(call)
        ? resolution.resolveCallable(call.getExpression())
        : null;
      const read = called === null ? null : toFunctionRoot(called);
      return read === null ? [] : [read];
    });
}
