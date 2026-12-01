import { describe, expect, it } from "vitest";

import { inMismatchClient, unitName, valueWords } from "./project.js";

import type { TypeShape } from "@suss/behavioral-ir";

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
