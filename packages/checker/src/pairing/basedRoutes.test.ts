import { describe, expect, it } from "vitest";

import {
  restBinding,
  runtimeConfigBinding,
  withHttpMetadata,
} from "@suss/behavioral-ir";

import { pairSummaries } from "./pairing.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

function side(
  kind: "handler" | "client",
  name: string,
  method: string,
  path: string,
  file: string,
): BehavioralSummary {
  return {
    kind,
    location: { file, range: { start: 1, end: 10 }, exportName: name },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: kind === "handler" ? "express" : "fetch",
        method,
        path,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

const route = (name: string, path: string): BehavioralSummary =>
  side("handler", name, "POST", path, `server/src/${name}.ts`);
const call = (name: string, path: string): BehavioralSummary =>
  side("client", name, "POST", path, `web/src/${name}.ts`);

/** What the deployment sets for the code under `server`. */
function runtime(values: Record<string, string>): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "wrangler.toml",
      range: { start: 1, end: 5 },
      exportName: null,
    },
    identity: {
      name: "files",
      exportPath: null,
      boundaryBinding: runtimeConfigBinding({
        recognition: "wrangler",
        deploymentTarget: "worker",
        instanceName: "files",
      }),
      deployableUnit: { deploymentTarget: "worker", instanceName: "files" },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      runtimeContract: { envVars: Object.keys(values), envVarValues: values },
      codeScope: { kind: "codeUri", path: "server" },
    },
  };
}

const pairedCallers = (summaries: BehavioralSummary[]): string[] =>
  pairSummaries(summaries).pairs.map((pair) => pair.consumer.identity.name);

describe("a route below a base the deployment sets", () => {
  const list = () => route("listFiles", "{Path}/api/fs/list");

  it("pairs with a call whose own base is open", () => {
    expect(
      pairedCallers([list(), call("openBase", "{API_URL}/api/fs/list")]),
    ).toEqual(["openBase"]);
  });

  it("pairs with a call built on a base suss left out of its path", () => {
    const built = call("builtOnBase", "/api/fs/list");
    built.metadata = withHttpMetadata(undefined, { urlPartUnread: true });

    expect(pairedCallers([list(), built])).toEqual(["builtOnBase"]);
  });

  it("pairs with a relative call", () => {
    expect(pairedCallers([list(), call("relative", "/api/fs/list")])).toEqual([
      "relative",
    ]);
  });

  it("does not pair with a call that writes a base into its path", () => {
    expect(
      pairedCallers([list(), call("writtenBase", "/files/api/fs/list")]),
    ).toEqual([]);
  });

  it("ties with a route at the same path below another base", () => {
    const admin = route("adminList", "{AdminBase}/api/fs/list");
    const result = pairSummaries([
      list(),
      admin,
      call("relative", "/api/fs/list"),
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous.map((one) => one.providers)).toEqual([
      [list(), admin],
    ]);
  });

  it("is served at the path the deployment gives the base", () => {
    const summaries = [
      list(),
      call("relative", "/api/fs/list"),
      call("underBase", "/files/api/fs/list"),
      runtime({ Path: "/files" }),
    ];

    expect(pairedCallers(summaries)).toEqual(["underBase"]);
  });
});
