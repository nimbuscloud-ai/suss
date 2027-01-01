import { describe, expect, it } from "vitest";

import { runtimeConfigBinding } from "@suss/behavioral-ir";

import {
  libraryEnvReadMarkers,
  runtimeEnvReadMarkers,
} from "./libraryEnvReads.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const IMPORTERS: Record<string, string> = {
  aws_lambda_powertools: "app.py",
  tracing: "a.ts",
};

/** The first file whose import starts with the prefix, from a fixed table. */
const firstImporter = (prefix: string): string | undefined =>
  Object.entries(IMPORTERS).find(([module]) => module.startsWith(prefix))?.[1];

describe("libraryEnvReadMarkers", () => {
  it("places the marker at the importing file and records what the library reads", () => {
    const [marker] = libraryEnvReadMarkers(
      [
        {
          name: "aws-lambda-python",
          libraryEnvVars: [
            { module: "aws_lambda_powertools", prefixes: ["POWERTOOLS_"] },
          ],
        },
      ],
      firstImporter,
    );

    expect(marker?.location.file).toBe("app.py");
    expect(marker?.identity.name).toBe("aws_lambda_powertools env reads");
    expect(marker?.identity.boundaryBinding?.recognition).toBe(
      "aws-lambda-python",
    );
    expect(marker?.metadata?.libraryEnvReads).toEqual({
      module: "aws_lambda_powertools",
      prefixes: ["POWERTOOLS_"],
    });
  });

  it("records exact names when the library gives them", () => {
    const [marker] = libraryEnvReadMarkers(
      [
        {
          name: "pack",
          libraryEnvVars: [{ module: "tracing", names: ["TRACE_URL"] }],
        },
      ],
      firstImporter,
    );

    expect(marker?.metadata?.libraryEnvReads).toEqual({
      module: "tracing",
      names: ["TRACE_URL"],
    });
  });

  it("writes one marker per imported library in pack order, and none for a library no file imports", () => {
    const markers = libraryEnvReadMarkers(
      [
        { name: "first", libraryEnvVars: [{ module: "tracing" }] },
        { name: "none" },
        {
          name: "second",
          libraryEnvVars: [
            { module: "unused_sdk" },
            { module: "aws_lambda_powertools" },
          ],
        },
      ],
      firstImporter,
    );

    expect(
      markers.map((marker) => [
        marker.identity.boundaryBinding?.recognition,
        marker.location.file,
      ]),
    ).toEqual([
      ["first", "a.ts"],
      ["second", "app.py"],
    ]);
  });
});

describe("runtimeEnvReadMarkers", () => {
  const readerSummary = (workspace?: string): BehavioralSummary => ({
    kind: "handler",
    location: {
      file: "src/app.ts",
      range: { start: 1, end: 5 },
      exportName: "handler",
      ...(workspace === undefined ? {} : { workspace }),
    },
    identity: {
      name: "handler",
      exportPath: ["handler"],
      boundaryBinding: null,
    },
    inputs: [],
    transitions: [
      {
        id: "t-0",
        conditions: [],
        output: { type: "return", value: null },
        effects: [
          {
            type: "interaction",
            binding: runtimeConfigBinding({
              recognition: "@suss/runtime-node",
            }),
            interaction: {
              class: "config-read",
              name: "TABLE_NAME",
              defaulted: false,
            },
          },
        ],
        location: { start: 2, end: 2 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  });

  const silent: BehavioralSummary = { ...readerSummary(), transitions: [] };

  it("emits nothing when no code in the run is deployed or reads runtime config", () => {
    expect(
      runtimeEnvReadMarkers(
        [{ recognition: "node", names: ["NODE_OPTIONS"] }],
        [".ts"],
        [silent],
      ),
    ).toEqual([]);
  });

  it("emits a marker for a deployed function that reads nothing", () => {
    const deployed: BehavioralSummary = {
      ...silent,
      identity: {
        ...silent.identity,
        deployableUnit: { deploymentTarget: "lambda", instanceName: "Fn" },
      },
    };
    expect(
      runtimeEnvReadMarkers(
        [{ recognition: "node", names: ["NODE_OPTIONS"] }],
        [".ts"],
        [deployed],
      ),
    ).toHaveLength(1);
  });

  it("emits one marker however many files read a variable", () => {
    expect(
      runtimeEnvReadMarkers(
        [{ recognition: "node", names: ["NODE_OPTIONS"] }],
        [".ts"],
        [readerSummary("services/a"), readerSummary("services/b")],
      ),
    ).toHaveLength(1);
  });

  it("emits one marker per non-empty runtime entry and preserves the reader's workspace", () => {
    const plain = runtimeEnvReadMarkers(
      [
        { recognition: "empty", names: [] },
        { recognition: "node", names: ["NODE_OPTIONS", "TZ"] },
      ],
      [".ts", ".js"],
      [readerSummary()],
    );
    expect(plain).toHaveLength(1);
    expect(plain[0]?.location).toEqual({
      file: "src/app.ts",
      range: { start: 0, end: 0 },
      exportName: null,
    });
    expect(plain[0]?.metadata?.libraryEnvReads).toEqual({
      module: "node",
      names: ["NODE_OPTIONS", "TZ"],
      extensions: [".ts", ".js"],
    });

    const withWs = runtimeEnvReadMarkers(
      [{ recognition: "node", names: ["NODE_OPTIONS"] }],
      [".ts"],
      [readerSummary("services/api")],
    );
    expect(withWs[0]?.location.workspace).toBe("services/api");
  });
});
