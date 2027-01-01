/**
 * Which providers serve a REST route, and which code serves it. Pairing,
 * the collision report and the unknown route check all ask, and each
 * answer is written once here so the three cannot disagree.
 *
 * A contract document describes a route and serves nothing. A route a
 * deployment template declares, as SAM does for a Lambda behind API
 * Gateway, is served by the handler the template points at.
 */

import { BOUNDARY_ROLE, readHttpMetadata } from "@suss/behavioral-ir";
import { bindingIs } from "@suss/ir-core";

import { isContractDocument } from "../contract/declaredContract.js";

import type { BehavioralSummary, HttpMetadata } from "@suss/behavioral-ir";

/** A REST route some code in the run serves. A contract document describes one and serves nothing. */
export function isRoute(summary: BehavioralSummary): boolean {
  return (
    bindingIs(summary.identity.boundaryBinding, "rest") &&
    BOUNDARY_ROLE[summary.kind] === "provider" &&
    !isContractDocument(summary)
  );
}

/**
 * The code that serves a route, out of the summaries beside it. A route a
 * deployment template declares is served by the handler it points at when
 * that handler is among them, and any other route serves itself.
 */
export function codeServing(
  route: BehavioralSummary,
  beside: readonly BehavioralSummary[],
): BehavioralSummary {
  const pointer = readHttpMetadata(route)?.implementingHandler;
  if (pointer === undefined) {
    return route;
  }
  return (
    beside.find((code) => code !== route && deploys(pointer, code)) ?? route
  );
}

type HandlerPointer = NonNullable<HttpMetadata["implementingHandler"]>;

/** Whether the handler the template points at is this code: the same deployable, or the same module and export. */
function deploys(pointer: HandlerPointer, code: BehavioralSummary): boolean {
  const unit = code.identity.deployableUnit;
  if (
    pointer.functionLogicalId !== undefined &&
    unit?.instanceName === pointer.functionLogicalId
  ) {
    return true;
  }
  const module = joinedPath(pointer.codeUri ?? "", pointer.modulePath);
  return (
    code.location.exportName === pointer.exportName &&
    code.location.file.replace(/\.[^./]+$/, "") === module
  );
}

/** Joins two forward-slash paths the way a template's `CodeUri` and handler path combine, dropping `.` and empty segments. */
export function joinedPath(base: string, rest: string): string {
  const segments: string[] = [];
  for (const segment of `${base}/${rest}`.split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }

    if (segment === ".." && segments.length > 0) {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join("/");
}
