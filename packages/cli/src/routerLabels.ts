/**
 * Labels for the routers in `http.routeOrder`. An adapter gives each router
 * a key made of full paths, which is a different text in every checkout. The
 * finished summaries call a router after the first route registered on it.
 */

import { readHttpMetadata, withHttpMetadata } from "@suss/behavioral-ir";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** `projectPath` is where the project is in its repository, since two services can have a route with the same id. */
export function labelRouters(
  summaries: readonly BehavioralSummary[],
  projectPath = "",
): void {
  const ordered = summaries.flatMap((summary) => {
    const http = readHttpMetadata(summary);
    return http?.routeOrder === undefined
      ? []
      : [{ summary, http, ...http.routeOrder, id: idOf(summary) }];
  });

  const firsts = new Map<string, { at: number; id: string }>();
  for (const { router, at, id } of ordered) {
    const first = firsts.get(router);
    if (
      first === undefined ||
      at < first.at ||
      (at === first.at && id < first.id)
    ) {
      firsts.set(router, { at, id });
    }
  }

  for (const { summary, http, router, at, id } of ordered) {
    const first = firsts.get(router)?.id ?? id;
    summary.metadata = withHttpMetadata(summary.metadata, {
      ...http,
      routeOrder: {
        router: projectPath === "" ? first : `${projectPath}/${first}`,
        at,
      },
    });
  }
}

const idOf = ({ identity, location }: BehavioralSummary): string =>
  identity.id ?? `${location.file}::${identity.name}`;
