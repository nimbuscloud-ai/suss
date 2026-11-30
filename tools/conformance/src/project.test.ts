import { describe, expect, it } from "vitest";

import { inMismatchClient, unitName } from "./project.js";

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
