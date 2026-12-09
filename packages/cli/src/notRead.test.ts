import { describe, expect, it } from "vitest";

import { notReadLines, renderNotRead } from "./notRead.js";

import type { UnreadPart } from "@suss/behavioral-ir";

const VUE: UnreadPart = {
  kind: "formatNotRead",
  directory: "web/console",
  sides: [{ semantics: "rest", role: "consumer" }],
  format: ".vue",
  count: 12,
};

const SUBMODULE: UnreadPart = {
  kind: "submoduleNotCheckedOut",
  directory: "libs/shared",
  sides: [],
};

describe("the Not read block", () => {
  it("lists one line per part, and nothing at all when every part was read", () => {
    expect(renderNotRead(notReadLines([]))).toBe("");
    expect(renderNotRead(notReadLines([VUE, SUBMODULE]))).toBe(
      [
        "",
        "Not read (2):",
        "  web/console: 12 Vue single-file components, because suss doesn't read that format.",
        "  libs/shared: a submodule, because it isn't checked out. Run `git submodule update --init` and read the project again.",
        "",
      ].join("\n"),
    );
  });

  it("counts a finding two parts on one line both marked once", () => {
    const twin: UnreadPart = { ...VUE, sides: [] };
    const marked: Record<string, readonly string[]> = {
      first: ["finding-a", "finding-b"],
      second: ["finding-b"],
    };
    const lines = notReadLines([VUE, twin, SUBMODULE], (part) =>
      part === VUE
        ? (marked.first ?? [])
        : part === twin
          ? (marked.second ?? [])
          : [],
    );

    expect(
      lines.map(({ markedLow, parts }) => [markedLow, parts.length]),
    ).toEqual([
      [2, 2],
      [0, 1],
    ]);
    expect(renderNotRead(lines)).toContain(
      "12 Vue single-file components, because suss doesn't read that format. 2 findings are low confidence because of them.",
    );
  });
});
