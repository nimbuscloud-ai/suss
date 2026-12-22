/**
 * Which calls pass a method its receiver, and which leave it to Python.
 *
 * `orders.close()` passes `orders` as `self` without writing it. A
 * staticmethod takes no receiver, so its call writes every argument. And
 * `BaseOrders.close(self)` reads the method off the class, so the call
 * writes the receiver as its first argument.
 *
 * Only a call that passes on the `self` of the method around it is read
 * that last way. In `X.close(order)`, whether `X` is a class can depend
 * on another file.
 */

import { SELF_AS_CLASS_NAME, SELF_AS_INSTANCE_NAME } from "@suss/resolution";

import {
  children,
  classBases,
  enclosingFunction,
  field,
  parameterIdentifier,
  stripDecorators,
} from "./ast.js";
import {
  CLASS_METHOD_DECORATOR,
  INIT_METHOD,
  STATIC_METHOD_DECORATOR,
} from "./facts/languageWords.js";

import type { SelfForm } from "@suss/resolution";
import type { PyNode } from "./parser.js";

/** The class a definition is written in the body of, or null for any other definition. */
function definingClass(fn: PyNode): PyNode | null {
  const owner =
    fn.parent?.type === "decorated_definition" ? fn.parent.parent : fn.parent;
  const cls = owner?.type === "block" ? owner.parent : null;
  return cls?.type === "class_definition" ? cls : null;
}

export function isMethod(fn: PyNode): boolean {
  return definingClass(fn) !== null;
}

/** Whether a call leaves out a definition's first parameter, as it does for every method but a staticmethod. */
export function takesReceiver(fn: PyNode): boolean {
  return isMethod(fn) && receiverFormOf(fn) !== null;
}

/** What a method's first parameter is given, or null for a staticmethod, which takes no receiver. */
export function receiverFormOf(fn: PyNode): SelfForm | null {
  const decorators =
    fn.parent?.type === "decorated_definition"
      ? stripDecorators(fn.parent).decorators.map((decorator) =>
          decorator.text.slice(1).trim(),
        )
      : [];
  if (decorators.includes(STATIC_METHOD_DECORATOR)) {
    return null;
  }
  return decorators.includes(CLASS_METHOD_DECORATOR)
    ? SELF_AS_CLASS_NAME
    : SELF_AS_INSTANCE_NAME;
}

/**
 * The argument a call writes for the method's receiver, the `self` of
 * `BaseOrders.close(self)`, or null for a call that writes none. The
 * method has to be read off the class around the call or one of its
 * bases. `__init__` is called this way on any other class too.
 */
export function writtenReceiver(call: PyNode): PyNode | null {
  const callee = field(call, "function");
  const first = children(field(call, "arguments")).find(
    (argument) => argument.type !== "comment",
  );
  if (callee?.type !== "attribute" || first?.type !== "identifier") {
    return null;
  }

  const method = methodAround(call);
  const cls = method === null ? null : definingClass(method);
  if (
    method === null ||
    cls === null ||
    receiverNameOf(method) !== first.text ||
    receiverFormOf(method) !== SELF_AS_INSTANCE_NAME
  ) {
    return null;
  }

  const object = field(callee, "object");
  const isInit = field(callee, "attribute")?.text === INIT_METHOD;
  const classes = [field(cls, "name"), ...classBases(cls)];
  const readOffClass =
    classes.some((one) => one !== null && one.text === object?.text) ||
    (isInit && object?.type === "identifier" && object.text !== first.text);
  return readOffClass ? first : null;
}

/** The method a node runs in, through any function written inside it. */
function methodAround(node: PyNode): PyNode | null {
  let fn = enclosingFunction(node);
  while (fn !== null && !isMethod(fn)) {
    fn = enclosingFunction(fn);
  }
  return fn;
}

function receiverNameOf(method: PyNode): string | null {
  const [first] = children(field(method, "parameters"));
  return first === undefined
    ? null
    : (parameterIdentifier(first)?.text ?? null);
}
