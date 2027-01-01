import { describe, expect, it } from "vitest";

import { readHttpMetadata, withHttpMetadata } from "@suss/behavioral-ir";

import { unit } from "./__fixtures__/mapSummaries.js";
import { labelRouters } from "./routerLabels.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

function route(id: string, router: string, at: number): BehavioralSummary {
  const summary = unit({ kind: "handler", file: "src/app.ts", name: id });
  summary.identity.id = id;
  summary.metadata = withHttpMetadata(undefined, {
    answeredFor: ["GET"],
    routeOrder: { router, at },
  });
  return summary;
}

const ordersOf = (summaries: readonly BehavioralSummary[]) =>
  summaries.map((summary) => readHttpMetadata(summary)?.routeOrder);

describe("labelRouters", () => {
  it("calls a router after its first route, in any order of the summaries", () => {
    const shop = () => [
      route("src/app.ts::list", "express:/home/me/shop/src/app.ts:10-20:0", 1),
      route("src/app.ts::show", "express:/home/me/shop/src/app.ts:10-20:0", 0),
      route("src/admin.ts::stats", "express:/home/me/shop/src/app.ts:30-40", 0),
    ];
    const forwards = shop();
    const backwards = shop().reverse();
    labelRouters(forwards);
    labelRouters(backwards);

    expect(ordersOf(forwards)).toEqual([
      { router: "src/app.ts::show", at: 1 },
      { router: "src/app.ts::show", at: 0 },
      { router: "src/admin.ts::stats", at: 0 },
    ]);
    expect(ordersOf(backwards.reverse())).toEqual(ordersOf(forwards));
  });

  it("keeps the routers of two services apart when their first routes have the same id", () => {
    const [a, b] = ["services/a", "services/b"].map((project) => {
      const summary = route("config/routes.rb::health", "rails", 0);
      labelRouters([summary], project);
      return ordersOf([summary])[0]?.router;
    });

    expect(a).toBe("services/a/config/routes.rb::health");
    expect(b).toBe("services/b/config/routes.rb::health");
  });

  it("leaves the rest of the metadata, and a route without an order, as they are", () => {
    const ordered = route("src/app.ts::show", "/repo/src/app.ts:1-2", 0);
    const plain = unit({ kind: "handler", file: "src/app.ts", name: "plain" });
    const before = structuredClone(plain);
    labelRouters([ordered, plain]);

    expect(readHttpMetadata(ordered)?.answeredFor).toEqual(["GET"]);
    expect(plain).toEqual(before);
  });
});
