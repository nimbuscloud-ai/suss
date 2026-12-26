import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { functionCallBinding } from "@suss/behavioral-ir";

import { checkDir } from "./check.js";
import { checkAt } from "./checkAt.js";
import { inspectDir } from "./inspect.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** A summary at an export of the package `groups`. */
function at(
  kind: "library" | "caller",
  name: string,
  exportPath: string[],
): BehavioralSummary {
  return {
    kind,
    location: {
      file: `src/${name}.ts`,
      range: { start: 1, end: 9 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: functionCallBinding({
        transport: "in-process",
        recognition: "package-exports",
        package: "groups",
        exportPath,
      }),
    },
    inputs: [],
    transitions: [
      {
        id: `${name}-end`,
        conditions: [],
        output: { type: "return", value: null },
        effects: [],
        location: { start: 2, end: 2 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

const WHY =
  "it calls walk on what openGroup returns, and suss doesn't know that value's methods";

describe("a call on what a package's function returns", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-returned-"));
    fs.writeFileSync(
      path.join(dir, "groups.json"),
      JSON.stringify([
        at("library", "openGroup", ["openGroup"]),
        at("caller", "walkAll", ["openGroup", "walk"]),
      ]),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function printed(command: () => void): string {
    const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    command();
    return written.mock.calls.map(([chunk]) => String(chunk)).join("");
  }

  it("is listed by check with the reason, and isn't a client without a provider", () => {
    const output = printed(() => checkDir({ dir }));

    expect(output).toContain(
      "1 call on a value that a package's function returns was not checked:\n",
    );
    expect(output).toContain(WHY);
    expect(output).not.toContain("client-side boundary has no provider");
  });

  it("is listed by check for the file it's in", () => {
    expect(printed(() => checkAt({ dir, at: "src/walkAll.ts" }))).toContain(
      WHY,
    );
  });

  it("is listed by inspect", () => {
    expect(printed(() => inspectDir({ dir }))).toContain(`  walkAll: ${WHY}\n`);
  });
});
