import path from "node:path";

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readHttpMetadata } from "@suss/behavioral-ir";
import { createFixtureProject } from "@suss/test-project";

import { HEY_API_CLIENT, heyApiPack } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const FIXTURES = path.resolve(__dirname, "../../../../fixtures/hey-api");

/** The fixture's summaries, with `added` written beside it, as an application's own files would be. */
async function extract(
  layout: string,
  added: Record<string, string> = {},
): Promise<BehavioralSummary[]> {
  const root = path.join(FIXTURES, layout);
  const project = createFixtureProject(root, "**/*.ts");
  for (const [name, text] of Object.entries(added)) {
    project.createSourceFile(path.join(root, name), text);
  }
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [heyApiPack()],
  });
  return adapter.extractAll();
}

function requestsByName(
  summaries: readonly BehavioralSummary[],
): Record<string, string> {
  const found: Record<string, string> = {};
  for (const summary of summaries) {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (semantics?.name !== "rest") {
      continue;
    }
    const host = semantics.host === undefined ? "" : ` on ${semantics.host}`;
    const unread =
      readHttpMetadata(summary)?.urlPartUnread === true ? ", part unread" : "";
    found[summary.identity.name] =
      `${semantics.method ?? "<none>"} ${semantics.path ?? "<none>"}${host}${unread}`;
  }
  return found;
}

describe("heyApiPack", () => {
  it("names the generator as the package its copied client counts as", () => {
    expect(heyApiPack().generatedModules).toEqual({
      of: "@hey-api/openapi-ts",
      markers: ["utils.gen.ts", "ApiRequestOptions.ts"],
    });
    expect(HEY_API_CLIENT.declared.example).toContain('url: "/orders"');
  });

  it("reads each SDK function of a client the generator copied in, under the base its config states", async () => {
    expect(requestsByName(await extract("bundled"))).toEqual({
      listOrchards: "GET /api/orchards on orchard.example.com",
      plantTree: "POST /api/orchards/{orchardId}/trees on orchard.example.com",
      recordHarvest:
        "PUT /api/orchards/{orchardId}/harvests/{season} on orchard.example.com",
      forgetHarvest:
        "DELETE /api/orchards/{orchardId}/harvests/{season} on orchard.example.com",
    });
  });

  it("stops at the SDK function, so the code that calls it is no client", async () => {
    const clients = (await extract("bundled")).filter(
      (summary) => summary.kind === "client",
    );
    expect(
      clients.every((summary) => summary.location.file.endsWith("sdk.gen.ts")),
    ).toBe(true);
  });

  it("reads the older SDK's calls of the generated request function", async () => {
    expect(requestsByName(await extract("legacy"))).toEqual({
      listKennels: "GET /kennels",
      adoptDog: "POST /kennels/{kennelId}/dogs/{dogId}/adoption",
    });
  });

  it("reads a client from a client package, wherever its config states the base", async () => {
    expect(requestsByName(await extract("package-client"))).toEqual({
      listBeacons: "GET /v3/beacons on lighthouse.example.com",
      dimBeacon:
        "PATCH /v3/beacons/{beaconId}/brightness on lighthouse.example.com",
      readArchive: "GET /archive/volumes",
      ping: "HEAD /ping",
    });
  });

  it("says a refused request comes back with the result unless the client throws", async () => {
    const [summary] = (await extract("package-client")).filter(
      (one) => one.kind === "client",
    );
    const metadata = readHttpMetadata(summary as BehavioralSummary);
    expect(metadata?.failureDelivery).toBe("response");
    expect(metadata?.bodyAccessors).toEqual(["data"]);
  });

  it("says a client whose config sets throwOnError throws on a refused request", async () => {
    const deliveries = (await extract("bundled"))
      .filter((one) => one.kind === "client")
      .map((one) => readHttpMetadata(one)?.failureDelivery);
    expect(new Set(deliveries)).toEqual(new Set(["exception"]));
  });

  it("says the older request function throws on a refused request", async () => {
    const deliveries = (await extract("legacy"))
      .filter((one) => one.kind === "client")
      .map((one) => readHttpMetadata(one)?.failureDelivery);
    expect(new Set(deliveries)).toEqual(new Set(["exception"]));
  });

  it("says each SDK function hands the response to its caller", async () => {
    const clients = [
      ...(await extract("bundled")),
      ...(await extract("legacy")),
    ].filter((one) => one.kind === "client");
    expect(clients.length).toBeGreaterThan(0);
    expect(
      clients.every(
        (one) => readHttpMetadata(one)?.handsResponseToCaller === true,
      ),
    ).toBe(true);
  });

  it("leaves the base unread when the application sets the client's config again", async () => {
    const requests = requestsByName(
      await extract("bundled", {
        "main.ts": [
          'import { client } from "./api/client.gen";',
          "client.setConfig({ baseUrl: process.env.ORCHARD_API });",
        ].join("\n"),
      }),
    );
    expect(requests.listOrchards).toBe(
      "GET /api/orchards on orchard.example.com, part unread",
    );
  });

  it("reads the older SDK under the generated BASE, and leaves it unread once the application writes it", async () => {
    const written = requestsByName(
      await extract("legacy", {
        "main.ts": [
          'import { OpenAPI } from "./api/core/OpenAPI";',
          "OpenAPI.BASE = process.env.KENNEL_API ?? '';",
        ].join("\n"),
      }),
    );
    expect(written.listKennels).toBe("GET /kennels, part unread");
  });

  it("leaves a project's own createClient alone when nothing the generator writes is beside it", async () => {
    expect(requestsByName(await extract("unmarked"))).toEqual({});
  });
});
