/**
 * Detects when a route handler sets a JSON `Content-Type` header and clears
 * text-typed response bodies (`string` / `Promise<string>`), since the text is
 * already serialized JSON whose fields are not visible in the `string` type.
 */

import { Node, SyntaxKind } from "ts-morph";

import { force, literalOf } from "@suss/values";

import { evaluatedValue } from "../values/evaluator.js";
import { isDescentStop, withDescentStops } from "../walk/descent.js";
import { forEachDescendantOfKinds } from "../walk/rawDescent.js";
import { callsResponseMethod } from "./statusWrites.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { ContentTypeWritePattern, RawBranch } from "@suss/extractor";
import type { CallExpression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { DescentBarriers } from "../walk/descent.js";

const JSON_MEDIA_TYPE = /^application\/(?:[\w.+-]+\+)?json$/;

const CALL_KINDS = withDescentStops(SyntaxKind.CallExpression);

/** Whether `mime` names a JSON media type (`application/json`, `application/*+json`, or a pack shorthand such as `"json"`). */
export function isJsonMediaType(
  mime: string,
  shorthands: readonly string[] = [],
): boolean {
  const media = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    JSON_MEDIA_TYPE.test(media) || shorthands.includes(media.replace(/^\./, ""))
  );
}

/** Whether `shape` describes only text (`string`, a string literal, or a union of them). */
export function isTextBodyShape(shape: TypeShape): boolean {
  if (shape.type === "text") {
    return true;
  }
  if (shape.type === "literal") {
    return typeof shape.value === "string";
  }
  return (
    shape.type === "union" &&
    shape.variants.length > 0 &&
    shape.variants.every(isTextBodyShape)
  );
}

/** Drop text response body shapes when the route sets a JSON `Content-Type`. */
export function withoutJsonTextBodies(
  branches: RawBranch[],
  setsJsonContentType: boolean,
): RawBranch[] {
  if (!setsJsonContentType) {
    return branches;
  }
  return branches.map((branch) =>
    branch.terminal.kind === "response" &&
    branch.terminal.body?.shape != null &&
    isTextBodyShape(branch.terminal.body.shape)
      ? { ...branch, terminal: { ...branch.terminal, body: null } }
      : branch,
  );
}

export interface ContentTypeReading {
  barriers: DescentBarriers;
  resolution?: ResolutionStore | undefined;
}

/**
 * Whether any `Content-Type` write on the response parameter in `func` sets a
 * JSON media type or a value suss cannot settle to a non-JSON string.
 */
export function setsJsonContentTypeInBody(
  func: FunctionRoot,
  patterns: readonly ContentTypeWritePattern[],
  reading: ContentTypeReading,
): boolean {
  if (patterns.length === 0) {
    return false;
  }
  let mayBeJson = false;
  forEachDescendantOfKinds(func, CALL_KINDS, (node) => {
    if (isDescentStop(node, func, reading.barriers)) {
      return true;
    }
    if (!Node.isCallExpression(node)) {
      return false;
    }
    for (const pattern of patterns) {
      if (maySetJsonContentType(node, pattern, func, reading.resolution)) {
        mayBeJson = true;
        break;
      }
    }
    return false;
  });
  return mayBeJson;
}

function maySetJsonContentType(
  call: CallExpression,
  pattern: ContentTypeWritePattern,
  func: FunctionRoot,
  resolution: ResolutionStore | undefined,
): boolean {
  if (!callsResponseMethod(call, pattern, func, pattern.passThroughMethods)) {
    return false;
  }
  const args = call.getArguments();
  if (pattern.mimeArgument !== undefined) {
    const arg = args[pattern.mimeArgument];
    if (arg === undefined) {
      return false;
    }
    const mime = literalOf(evaluatedValue(arg, resolution));
    return mime === null || isJsonMediaType(mime, pattern.shorthands);
  }
  if (
    pattern.nameArgument !== undefined &&
    pattern.valueArgument !== undefined &&
    args[pattern.valueArgument] !== undefined
  ) {
    const nameArg = args[pattern.nameArgument];
    const name =
      nameArg === undefined
        ? null
        : literalOf(evaluatedValue(nameArg, resolution));
    if (name !== null && name.trim().toLowerCase() !== "content-type") {
      return false;
    }
    const value = literalOf(
      evaluatedValue(args[pattern.valueArgument] as Node, resolution),
    );
    return value === null || isJsonMediaType(value, pattern.shorthands);
  }
  if (pattern.headersArgument === undefined) {
    return false;
  }
  const headersArg = args[pattern.headersArgument];
  if (headersArg === undefined) {
    return false;
  }
  const record = force(evaluatedValue(headersArg, resolution));
  if (record.kind === "string") {
    return false;
  }
  if (record.kind !== "record") {
    return true;
  }
  const entry = [...record.fields.entries()].find(
    ([key]) => key.trim().toLowerCase() === "content-type",
  );
  if (entry === undefined) {
    return record.open;
  }
  const value = literalOf(force(entry[1].value));
  return value === null || isJsonMediaType(value, pattern.shorthands);
}
