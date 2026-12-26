/**
 * How a route refers to a guard, a middleware or an error handler suss
 * has no function for: `cors()`, `passport.authenticate("jwt")`, or a
 * factory in the project that suss can't follow.
 *
 * One the pack lists comes out with what its library sends, or as null
 * when the library never responds. Any other is unread, and composition
 * then says so on each route it runs for. Every reader of middleware in
 * this package asks here, so a framework needs only its pack's list.
 */

import { Node } from "ts-morph";

import { referenceWithoutFunction } from "@suss/extractor";

import { factKeyOf } from "../facts/extract.js";
import { isInExternalCode } from "../resolve/unfollowedCall.js";
import { type KnownWrapper, knownWrapperOf } from "./libraryWrapperReading.js";
import { writtenNodeOf } from "./resolveValue.js";
import { oneLineOf, toFunctionRoot } from "./shared.js";
import { declaredIn } from "./wrappedExport.js";

import type { UnreadWrapper, WrapperReference } from "@suss/behavioral-ir";
import type { ResolutionStore } from "../facts/store.js";
import type { BoundExpression } from "./boundExpression.js";
import type { LibraryListing } from "./libraryWrapperReading.js";

/** What a reader calls one, and when it runs. */
export interface WrapperRole {
  what: string;
  runs: UnreadWrapper["runs"];
}

/** Where to look for a wrapper, and what to call it there. */
export interface WrapperPlace {
  callee: string;
  file: string;
  name: string;
  line?: number;
}

/** The expression a wrapper is made with, and the entry the pack has for it when it lists one. */
export interface LookedUp {
  /** The construction, or the value itself when nothing makes it. */
  made: Node;
  known: KnownWrapper | null;
}

/** What makes this wrapper, followed through names and the project's own functions. */
export function lookedUpIn(
  { node, calls }: BoundExpression,
  library: LibraryListing,
  resolution: ResolutionStore,
): LookedUp {
  const made = writtenNodeOf(node, resolution) ?? node;
  const isMade = Node.isNewExpression(made) || Node.isCallExpression(made);
  const known = knownWrapperOf(
    { node: isMade ? made : node, calls },
    library,
    resolution,
  );
  return { made, known };
}

/** The reference to a function the code registers and suss couldn't follow, or null for a library's that never responds. */
export function referenceFor(
  written: Node,
  role: WrapperRole,
  library: LibraryListing,
  resolution: ResolutionStore,
): WrapperReference | null {
  const node = factKeyOf(written);
  const { known } = lookedUpIn({ node, calls: [] }, library, resolution);
  if (known !== null) {
    return libraryReference(known, role);
  }
  const named =
    Node.isNewExpression(node) || Node.isCallExpression(node)
      ? node.getExpression()
      : node;
  return unreadReference(
    placeOf(named, undefined, role.what, resolution),
    role,
  );
}

/** The reference to a wrapper the pack lists, or null for one that never responds. */
export function libraryReference(
  { module, calledAs, outcomes }: KnownWrapper,
  { what, runs }: WrapperRole,
): WrapperReference | null {
  return referenceWithoutFunction({
    reference: { file: module, name: `${what} ${calledAs}` },
    callee: calledAs,
    kind: what,
    runs,
    outcomes,
  });
}

export function unreadReference(
  { callee, ...reference }: WrapperPlace,
  { what, runs }: WrapperRole,
): WrapperReference {
  return { ...reference, unread: { callee, kind: what, runs } };
}

/** Where to look for it and what to call it there: its class, or the function or package the code gives. */
export function placeOf(
  named: Node,
  cls: Node | undefined,
  what: string,
  resolution: ResolutionStore,
): WrapperPlace {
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

  const callee = oneLineOf(named);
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
