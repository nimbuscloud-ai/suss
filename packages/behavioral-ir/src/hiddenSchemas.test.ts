/**
 * Hiding may not break what suss itself writes into a summary. A map from
 * a variable's name to one of suss's own words, such as `{ DB_PASSWORD:
 * "platform" }`, has the name of a secret beside a text that isn't one. A
 * reader drops a field that doesn't fit its schema, and the checks then go
 * on without it.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { samplesOf, textMapsIn } from "./__fixtures__/schemaSamples.js";
import { hideSecrets } from "./hiddenSummaries.js";
import * as metadata from "./metadata.js";
import { BehavioralSummarySchema } from "./schemas.js";

const METADATA = Object.entries(metadata).flatMap(
  ([name, one]): Array<[string, z.ZodType]> =>
    one instanceof z.ZodObject ? [[name, one]] : [],
);

/** What of a sample no longer fits after the hiding, without the ones that never did. */
function broken(
  schema: z.ZodType,
  hidden: (sample: unknown) => unknown,
): string[] {
  const samples = samplesOf(schema);
  expect(samples.length).toBeGreaterThan(0);
  return samples.flatMap((sample) => {
    expect(schema.safeParse(sample).error?.issues ?? []).toEqual([]);
    const { error } = schema.safeParse(hidden(sample));
    return (error?.issues ?? []).map((issue) => issue.path.join("."));
  });
}

describe("a summary with the name of a secret in every field", () => {
  it.each(METADATA)("still fits %s", (_name, schema) => {
    const hidden = (sample: unknown) =>
      hideSecrets({ metadata: { some: sample } }).metadata.some;
    expect(new Set(broken(schema, hidden))).toEqual(new Set());
  });

  it("still fits the schema of a summary", () => {
    expect(new Set(broken(BehavioralSummarySchema, hideSecrets))).toEqual(
      new Set(),
    );
  });
});

it("asks for samples when a schema has a kind of value that's new here", () => {
  expect(() => samplesOf(z.object({ at: z.date() }))).toThrow(
    "There are no samples for a date schema.",
  );
});

describe("a map from a name to a text", () => {
  const TOLD_BY_ITS_NAME = ["args", "attrs", "envVarValues"];
  /** The keys of these are places in the source or in a call, or the text is one of suss's own. */
  const NOT_TOLD = ["argsSummary", "containerByConstruction", "envVarSources"];

  it("is in one of the two lists above", () => {
    const maps = [BehavioralSummarySchema, ...METADATA.map(([, one]) => one)]
      .flatMap(textMapsIn)
      .filter((map) => !["matches", "leaves"].includes(map));
    expect([...new Set(maps)].sort()).toEqual(
      [...TOLD_BY_ITS_NAME, ...NOT_TOLD].sort(),
    );
  });

  it.each(NOT_TOLD)("keeps the texts of %s", (map) => {
    const value = { [map]: { "src/api_key.py:3:5": "orders" } };
    expect(hideSecrets(value)).toBe(value);
  });

  it("hides what a deployment sets a variable to", () => {
    const { runtimeContract } = hideSecrets({
      runtimeContract: {
        envVars: ["DB_PASSWORD"],
        envVarSources: { DB_PASSWORD: "template" },
        envVarValues: { DB_PASSWORD: "Example-Value-1" },
      },
    });
    expect(runtimeContract).toEqual({
      envVars: ["DB_PASSWORD"],
      envVarSources: { DB_PASSWORD: "template" },
      envVarValues: { DB_PASSWORD: "<hidden>" },
    });
  });
});
