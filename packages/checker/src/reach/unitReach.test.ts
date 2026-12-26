import { describe, expect, it } from "vitest";

import {
  messageBusBinding,
  storageBinding,
  summaryIdentifier,
} from "@suss/behavioral-ir";

import { readCallFacts } from "../calls/callFacts.js";
import { touchesOfUnits } from "./touches.js";
import { reachedFunctions, touchesReached } from "./unitReach.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";

function unit(
  name: string,
  kind: BehavioralSummary["kind"],
  line: number,
  effects: Effect[],
  binding: BehavioralSummary["identity"]["boundaryBinding"] = null,
): BehavioralSummary {
  return {
    kind,
    location: {
      file: "app/report.rb",
      range: { start: line, end: line + 5 },
      exportName: name,
    },
    identity: { name, exportPath: [name], boundaryBinding: binding },
    inputs: [],
    transitions: [
      {
        id: `${name}:1`,
        conditions: [],
        output: { type: "return", value: null },
        effects,
        location: { start: line, end: line + 5 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function calls(callee: string, target: BehavioralSummary): Effect {
  return {
    type: "invocation",
    callee,
    args: [],
    async: false,
    summary: summaryIdentifier(target),
  };
}

const exportRead: Effect = {
  type: "interaction",
  binding: storageBinding({
    recognition: "activerecord",
    storageSystem: "postgresql",
    scope: "default",
    container: "AsyncFileExport",
  }),
  callee: "AsyncFileExport.find",
  interaction: { class: "storage-access", kind: "read", fields: [] },
};

const job = unit(
  "ReportExportJob.perform",
  "consumer",
  20,
  [exportRead],
  messageBusBinding({
    recognition: "activejob",
    messageBus: "activejob",
    channel: "ReportExportJob",
  }),
);

const mutation = unit("resolve", "library", 1, [
  {
    type: "interaction",
    binding: messageBusBinding({
      recognition: "activejob",
      messageBus: "activejob",
      channel: "ReportExportJob",
    }),
    callee: "ReportExportJob.perform_later",
    interaction: { class: "message-send" },
  },
]);

describe("touchesReached", () => {
  it("says which call on the way runs in the background", () => {
    const write = unit("saveAudit", "library", 40, [exportRead]);
    const route = unit("showOrder", "library", 60, [
      { ...calls("saveAudit", write), startsTask: true } as Effect,
    ]);
    const facts = readCallFacts([write, route]);
    const [touch] = touchesReached(
      touchesOfUnits([route]),
      reachedFunctions([route], facts),
      facts,
    );

    expect(touch?.through?.[0]).toBe("saveAudit (runs in the background)");
  });

  it("follows an enqueue into the job and says the job runs later", () => {
    const facts = readCallFacts([mutation, job]);
    const touches = touchesReached(
      touchesOfUnits([mutation]),
      reachedFunctions([mutation], facts),
      facts,
    );
    const read = touches.find(
      (touch) => touch.touched.callee === "AsyncFileExport.find",
    );
    expect(read?.through).toEqual([
      "ReportExportJob.perform_later, which ReportExportJob.perform runs later",
    ]);
  });

  it("shows the certain way to a table over a nearer function that may not run", () => {
    const find = unit("find", "library", 40, [exportRead]);
    const audit = unit("audit", "library", 50, [exportRead]);
    const load = unit("load", "library", 60, [calls("find", find)]);
    const show = unit("show", "library", 70, [
      {
        type: "invocation",
        callee: "HOOKS[kind]",
        args: [],
        async: false,
        possibleSummaries: [summaryIdentifier(audit)],
      },
      calls("load", load),
    ]);
    const facts = readCallFacts([find, audit, load, show]);
    const [read, ...rest] = touchesReached(
      touchesOfUnits([show]),
      reachedFunctions([show], facts),
      facts,
    );
    expect(rest).toEqual([]);
    expect(read?.through).toEqual(["load", "find"]);
    expect(read).not.toHaveProperty("possible");
  });
});
