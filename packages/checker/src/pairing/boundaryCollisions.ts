/**
 * Boundaries that two different summary files both claim to provide.
 *
 * suss pairs an HTTP boundary by method and path, without the service
 * that serves it, so `GET /users/:id` in one service and
 * `GET /users/{userId}` in another share one operation key. When the
 * summaries say which service each came from, pairing tells them apart
 * for a caller inside one and skips any other caller. When they do not,
 * a caller of either is compared with both. Projects usually write one
 * file per service, so two files providing one key most likely means
 * this happened. A spec read with `suss contract` describes a route
 * without serving it, and the handler a deployment template points at
 * serves its route, so neither is a second claim.
 */

import { BOUNDARY_ROLE } from "@suss/behavioral-ir";
import { operationKey } from "@suss/ir-core";

import { readDeclaredContract } from "../contract/declaredContract.js";
import { readGraphqlDeclaredContract } from "../contract/graphqlContract.js";
import { servicesOf } from "./pairing.js";
import { codeServing } from "./servingCode.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** A summary, and the summaries file it was read from. */
export interface SummaryClaim {
  summary: BehavioralSummary;
  file: string;
}

/** A boundary whose providers came from more than one summaries file. */
export interface BoundaryCollision {
  key: string;
  files: string[];
  /**
   * The services the claiming summaries say they came from, the way
   * pairing counts them. With more than one, pairing tells the services
   * apart for a caller inside one of them.
   */
  services: string[];
}

/** Every boundary more than one file provides, sorted by key, each with its files sorted. */
export function boundaryCollisions(
  claims: readonly SummaryClaim[],
): BoundaryCollision[] {
  const claimsByKey = new Map<string, SummaryClaim[]>();
  for (const claim of claims) {
    const key = providedKey(claim.summary);
    if (key === null) {
      continue;
    }
    claimsByKey.set(key, [...(claimsByKey.get(key) ?? []), claim]);
  }

  const collisions: BoundaryCollision[] = [];
  for (const [key, onKey] of claimsByKey) {
    const claiming = onKey.filter((claim) => !implementedIn(claim, onKey));
    const files = new Set(claiming.map((claim) => claim.file));
    if (files.size > 1) {
      collisions.push({
        key,
        files: [...files].sort(),
        services: servicesOf(claiming.map((claim) => claim.summary)),
      });
    }
  }
  return collisions.sort((a, b) => a.key.localeCompare(b.key));
}

/** The key a summary serves, or null when it serves none or only describes one. */
function providedKey(summary: BehavioralSummary): string | null {
  const binding = summary.identity.boundaryBinding;
  if (binding === null || BOUNDARY_ROLE[summary.kind] !== "provider") {
    return null;
  }
  if (
    readDeclaredContract(summary)?.provenance === "derived" ||
    readGraphqlDeclaredContract(summary)?.provenance === "derived"
  ) {
    return null;
  }
  return operationKey(binding);
}

/** Whether a route a deployment template declares is served by code read from another file. */
function implementedIn(
  claim: SummaryClaim,
  claims: readonly SummaryClaim[],
): boolean {
  const elsewhere = claims
    .filter((other) => other.file !== claim.file)
    .map((other) => other.summary);
  return codeServing(claim.summary, elsewhere) !== claim.summary;
}
