import { describe, expect, it } from "vitest";

import { restBinding } from "@suss/behavioral-ir";

import {
  eitherConfidence,
  markedLow,
  markedLowForEach,
  withSideConfidence,
} from "./confidence.js";
import { countCompared, countFindings } from "./tally.js";

import type { BehavioralSummary, Finding } from "@suss/behavioral-ir";

const binding = restBinding({
  transport: "http",
  recognition: "express",
  method: "GET",
  path: "/parcels",
});

function summary(
  file: string,
  name: string,
  confidence: BehavioralSummary["confidence"],
): BehavioralSummary {
  return {
    kind: "handler",
    location: { file, range: { start: 1, end: 9 }, exportName: name },
    identity: { name, exportPath: [name], boundaryBinding: binding },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence,
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    kind: "providerContractViolation",
    boundary: binding,
    provider: {
      summary: "src/parcels.ts::list",
      location: {
        file: "src/parcels.ts",
        range: { start: 1, end: 9 },
        exportName: "list",
      },
    },
    consumer: {
      summary: "web/parcels.ts::load",
      location: {
        file: "web/parcels.ts",
        range: { start: 1, end: 9 },
        exportName: "load",
      },
    },
    description:
      "Handler produces status 409 which the openapi document does not declare",
    severity: "error",
    ...overrides,
  };
}

describe("withSideConfidence", () => {
  const lowProvider = summary("src/parcels.ts", "list", {
    source: "inferred_static",
    level: "low",
    reason:
      "suss could not read 2 of the 3 conditions it tests, such as `ready()`",
  });

  it("keeps an error on a side suss read with low confidence an error, with the reason", () => {
    const [settled] = withSideConfidence([finding()], [lowProvider]);

    expect(settled?.severity).toBe("error");
    expect(settled?.confidence).toEqual({
      level: "low",
      reasons: [
        "suss read src/parcels.ts::list with low confidence: suss could not read 2 of the 3 conditions it tests, such as `ready()`",
      ],
    });
  });

  it("reads the confidence of the summary at the side's place when several share its name", () => {
    const here = summary("src/parcels.ts", "list", {
      source: "inferred_static",
      level: "high",
    });
    const elsewhere = {
      ...lowProvider,
      location: { ...lowProvider.location, range: { start: 40, end: 52 } },
    };

    const [settled] = withSideConfidence([finding()], [elsewhere, here]);

    expect(settled?.confidence).toEqual({ level: "high", reasons: [] });
  });

  it("gives every other finding high confidence", () => {
    const medium = summary("src/parcels.ts", "list", {
      source: "inferred_static",
      level: "medium",
    });

    const [settled] = withSideConfidence([finding()], [medium]);

    expect(settled?.confidence).toEqual({ level: "high", reasons: [] });
  });

  it("marks a note low with what it says", () => {
    const note = finding({
      kind: "lowConfidence",
      severity: "info",
      description: "One of the provider's statuses could not be read",
    });

    const [settled] = withSideConfidence([note], []);

    expect(settled?.confidence).toEqual({
      level: "low",
      reasons: ["One of the provider's statuses could not be read"],
    });
  });

  it("keeps the reason a pass gave beside the side's", () => {
    const passLow = markedLow(finding(), "a value went unevaluated");

    const [settled] = withSideConfidence([passLow], [lowProvider]);

    expect(settled?.confidence?.reasons).toHaveLength(2);
  });

  it("says only that a side is low when its summary gives no reason", () => {
    const [settled] = withSideConfidence(
      [finding()],
      [
        summary("src/parcels.ts", "list", {
          source: "inferred_static",
          level: "low",
        }),
      ],
    );

    expect(settled?.confidence?.reasons).toEqual([
      "suss read src/parcels.ts::list with low confidence",
    ]);
  });
});

describe("markedLow", () => {
  it("lists a reason once, however many passes give it", () => {
    const twice = markedLow(markedLow(finding(), "unread"), "unread");

    expect(twice.confidence).toEqual({ level: "low", reasons: ["unread"] });
  });
});

describe("markedLowForEach", () => {
  it("gives every reason there is", () => {
    const marked = markedLowForEach(finding(), ["first", null, "second"]);

    expect(marked.confidence).toEqual({
      level: "low",
      reasons: ["first", "second"],
    });
  });

  it("leaves a finding alone when there is no reason", () => {
    expect(markedLowForEach(finding(), [null, null])).toEqual(finding());
  });
});

describe("eitherConfidence", () => {
  const low = (reason: string) => markedLow(finding(), reason);
  const high = finding({ confidence: { level: "high", reasons: [] } });

  it("is unset while neither finding has one", () => {
    expect(eitherConfidence(finding(), finding())).toBeUndefined();
  });

  it("is high when either finding is sure, since one is enough to show the claim", () => {
    const sure = { level: "high", reasons: [] };
    expect(eitherConfidence(low("unread"), high)).toEqual(sure);
    expect(eitherConfidence(high, low("unread"))).toEqual(sure);
    expect(eitherConfidence(low("unread"), finding())).toEqual(sure);
  });

  it("is low with the reasons of both when neither is sure", () => {
    expect(eitherConfidence(low("first"), low("second"))).toEqual({
      level: "low",
      reasons: ["first", "second"],
    });
    expect(eitherConfidence(low("same"), low("same"))?.reasons).toEqual([
      "same",
    ]);
  });
});

describe("countFindings", () => {
  it("counts every finding once, by severity, with how many are low", () => {
    const counts = countFindings([
      finding(),
      markedLow(finding(), "unread"),
      finding({ severity: "warning" }),
      finding({
        kind: "lowConfidence",
        severity: "info",
        confidence: { level: "low", reasons: ["x"] },
      }),
    ]);

    expect(counts).toEqual({
      total: 4,
      low: 2,
      error: { total: 2, low: 1 },
      warning: { total: 1, low: 0 },
      info: { total: 1, low: 1 },
    });
  });
});

describe("countCompared", () => {
  it("counts boundaries by key, the way the unpaired lists group them", () => {
    const counts = countCompared({
      pairs: [
        { key: "GET /parcels", provider: "a", consumer: "b" },
        { key: "GET /parcels", provider: "c", consumer: "b" },
        { key: "GET /depots", provider: "d", consumer: "e" },
      ],
      unmatched: {
        providers: [
          { id: "f", key: "GET /couriers" },
          { id: "g", key: "GET /couriers" },
        ],
        consumers: [{ id: "h", key: "POST /labels" }],
        unpairable: [
          { id: "i", key: null, reason: "unnamedBoundary" },
          { id: "j", key: null, reason: "noBoundary" },
        ],
      },
    });

    expect(counts).toEqual({
      pairs: 3,
      compared: 2,
      providersOnly: 1,
      clientsOnly: 1,
      nothingToPair: 1,
      total: 5,
    });
  });
});
