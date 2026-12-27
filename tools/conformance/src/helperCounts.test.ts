import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  COUNTED_HELPER_KINDS,
  countHelpers,
  formatHelperCounts,
} from "./helperCounts.js";

describe("helperCounts", () => {
  it("counts right and total programs from recorded.json and bugs.json", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suss-helper-counts-"));
    try {
      const httpDir = path.join(tmp, "http");
      const graphqlDir = path.join(tmp, "graphql");
      fs.mkdirSync(httpDir, { recursive: true });
      fs.mkdirSync(graphqlDir, { recursive: true });

      fs.writeFileSync(
        path.join(httpDir, "recorded.json"),
        JSON.stringify({
          a: { typescript: [], python: [], ruby: [] },
          b: { typescript: [], python: [], ruby: [] },
        }),
      );
      fs.writeFileSync(
        path.join(httpDir, "bugs.json"),
        JSON.stringify({
          bugs: [
            { case: "a", language: "python", verdict: "missing", detail: "x" },
            {
              case: "b",
              language: "typescript",
              verdict: "wrong",
              detail: "y",
            },
            { case: "b", language: "ruby", verdict: "silent", detail: "z" },
          ],
        }),
      );
      fs.writeFileSync(
        path.join(graphqlDir, "recorded.json"),
        JSON.stringify({
          a: { typescript: [] },
          b: { typescript: [] },
        }),
      );
      fs.writeFileSync(
        path.join(graphqlDir, "bugs.json"),
        JSON.stringify({
          bugs: [
            {
              case: "b",
              language: "typescript",
              verdict: "missing",
              detail: "x",
            },
          ],
        }),
      );

      const summary = countHelpers(tmp, ["http", "graphql"]);
      expect(summary.total).toEqual({ right: 4, total: 8 });
      expect(summary.byLanguage).toEqual({
        typescript: { right: 2, total: 4 },
        python: { right: 1, total: 2 },
        ruby: { right: 1, total: 2 },
        rust: { right: 0, total: 0 },
        go: { right: 0, total: 0 },
      });
      expect(formatHelperCounts(summary)).toBe(
        [
          "kind     typescript  python  ruby  rust  go  total",
          "http            1/2     1/2   1/2     -   -    3/6",
          "graphql         1/2       -     -     -   -    1/2",
          "total           2/4     1/2   1/2     -   -    4/8",
        ].join("\n"),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reads every checked-in helper kind without running suss", () => {
    const summary = countHelpers();
    expect(summary.kinds.map((row) => row.kind)).toEqual([
      ...COUNTED_HELPER_KINDS,
    ]);
    expect(summary.total.total).toBeGreaterThan(0);
    expect(summary.total.right).toBeGreaterThanOrEqual(0);
    expect(summary.total.right).toBeLessThanOrEqual(summary.total.total);
  });
});
