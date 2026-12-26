import { describe, expect, it } from "vitest";

import {
  inMismatchClient,
  servedRows,
  unitName,
  valueWords,
  workerRows,
} from "./project.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";

describe("unitName", () => {
  it.each([
    ["create_widget", "createWidget"],
    ["CreateWidget", "createWidget"],
    ["createWidget", "createWidget"],
    ["WidgetsClient#create_widget", "createWidget"],
    ["WidgetsController.create", "create"],
    ["client::fetch_widget", "fetchWidget"],
  ])("spells %s as %s", (name, unit) => {
    expect(unitName(name)).toBe(unit);
  });
});

describe("valueWords", () => {
  const shapes: Array<[TypeShape, string[]]> = [
    [{ type: "literal", value: "done" }, ['"done"']],
    [{ type: "literal", value: 0 }, ["0"]],
    [{ type: "null" }, ["null"]],
    [{ type: "integer" }, ["number"]],
    [{ type: "record", properties: { id: { type: "text" } } }, ["record"]],
    [{ type: "array", items: { type: "unknown" } }, ["list"]],
    [{ type: "ref", name: "status" }, ["unread"]],
    [
      {
        type: "union",
        variants: [{ type: "text" }, { type: "undefined" }],
      },
      ["text", "undefined"],
    ],
  ];

  it.each(shapes)("says %j is %j", (shape, words) => {
    expect(valueWords(shape)).toEqual(words);
  });
});

describe("inMismatchClient", () => {
  it.each([
    ["lib/widgets_client_mismatch.rb", true],
    ["clientMismatch.ts", true],
    ["mismatch/client.go", true],
    ["lib/widgets_client.rb", false],
    ["server.py", false],
  ])("says %s is in the mismatch client: %s", (file, inside) => {
    expect(inMismatchClient(file)).toBe(inside);
  });
});

describe("servedRows", () => {
  const route: BehavioralSummary = {
    kind: "handler",
    identity: {
      name: "addWidget",
      exportPath: null,
      boundaryBinding: {
        transport: "http",
        recognition: "express",
        semantics: { name: "rest", method: "POST", path: "/widgets" },
      },
    },
    location: {
      file: "server.ts",
      range: { start: 1, end: 3 },
      exportName: null,
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: {
      wrappers: {
        applied: [
          {
            file: "server.ts",
            name: "express.json()",
            library: {
              module: "express",
              refuses: [],
              mayAlso: { because: "a body may be too long", statuses: [413] },
            },
          },
        ],
      },
    },
  };

  it("lists what a library may send only when it's asked for", () => {
    const row = { kind: "route", method: "POST", path: "/widgets" };

    expect(servedRows([route])).toEqual([{ ...row, statuses: [] }]);
    expect(servedRows([route], { withMayAlso: true })).toEqual([
      { ...row, statuses: [], mayAlso: [413] },
    ]);
  });
});

describe("workerRows", () => {
  function consumerSummary(
    name: string,
    channel: string,
    messageBus: "sidekiq" | "bullmq" | "nats",
  ): BehavioralSummary {
    return {
      kind: "consumer",
      identity: {
        name,
        exportPath: null,
        boundaryBinding: {
          transport: "async",
          recognition: messageBus,
          semantics: {
            name: "message-bus",
            messageBus,
            channel,
          },
        },
      },
      location: {
        file: "app/jobs/job.rb",
        range: { start: 0, end: 0 },
        exportName: null,
      },
      inputs: [
        {
          name: "id",
          type: "parameter",
          position: 0,
          role: null,
          shape: { type: "text" },
        },
      ],
      transitions: [],
      gaps: [],
      confidence: { source: "inferred_static", level: "high" },
    };
  }

  it("keeps the class name on Sidekiq #perform workers and keeps two workers on the same channel", () => {
    const rows = workerRows([
      consumerSummary("ExhibitAuditJob#perform", "shared", "sidekiq"),
      consumerSummary("ArchiveExhibitJob#perform", "shared", "sidekiq"),
    ]);

    expect(rows).toEqual([
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "shared",
        handler: "ExhibitAuditJob#perform",
        receives: ["$0"],
      },
      {
        kind: "worker",
        messageBus: "sidekiq",
        channel: "shared",
        handler: "ArchiveExhibitJob#perform",
        receives: ["$0"],
      },
    ]);
  });
});
