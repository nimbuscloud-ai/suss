/**
 * Helpers for matching a consumer's host against the `servers` hosts
 * declared on individual contract documents and the routes that serve
 * them, alongside the protocol-dispatched unsettled-host check.
 */

import type { BehavioralSummary } from "@suss/behavioral-ir";

export { statedHost, unsettledHostReason } from "@suss/ir-core";

/** Whether `ownHosts` lists `host` with or without its port. */
export function hasDeclaredHost(
  ownHosts: ReadonlySet<string> | undefined,
  host: string,
): boolean {
  if (ownHosts === undefined || ownHosts.size === 0) {
    return false;
  }
  const lower = host.toLowerCase();
  return ownHosts.has(lower) || ownHosts.has(lower.replace(/:\d+$/, ""));
}

/** The union of every concrete host declared across `byProvider`. */
export function allDeclaredHosts(
  byProvider: ReadonlyMap<BehavioralSummary, ReadonlySet<string>>,
): ReadonlySet<string> {
  const all = new Set<string>();
  for (const hosts of byProvider.values()) {
    for (const host of hosts) {
      all.add(host);
    }
  }
  return all;
}
