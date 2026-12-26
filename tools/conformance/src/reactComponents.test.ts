/**
 * Conformance test for React default exports in `.tsx` files: only default
 * exports that render JSX are components, not config or loader helpers.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { extractCopyAsync, removeRunDirectory, runDirectory } from "./suss.js";

interface ReactComponentBug {
  readonly case: string;
  readonly language: "typescript";
  readonly verdict: "missing" | "wrong";
  readonly detail: string;
}

const FIXTURE_ROOT = path.resolve(
  import.meta.dirname,
  "../helpers/default-export-is-no-component",
);

function readReactBugs(): readonly ReactComponentBug[] {
  const file = path.join(FIXTURE_ROOT, "bugs.json");
  if (!fs.existsSync(file)) {
    return [];
  }
  return (
    JSON.parse(fs.readFileSync(file, "utf8")) as { bugs: ReactComponentBug[] }
  ).bugs;
}

describe("default-export-is-no-component (React)", () => {
  const bugs = readReactBugs();
  const bugMap = new Map(
    bugs.map((entry) => [`${entry.case}/${entry.language}`, entry]),
  );

  it("extracts only the default export that renders JSX as a React component", async () => {
    const dir = path.join(FIXTURE_ROOT, "typescript");
    const out = runDirectory(
      path.join(os.tmpdir(), "suss-conformance-react-components"),
      "default-export-ts",
    );
    try {
      const summaries = await extractCopyAsync(
        dir,
        { lang: "typescript", packs: ["react"] },
        out,
      );
      const componentNames = summaries
        .filter((summary) => summary.kind === "component")
        .map((summary) => summary.identity.name)
        .sort();

      const expected = ["Card"];
      const extra = componentNames.filter((name) => !expected.includes(name));
      const missing = expected.filter((name) => !componentNames.includes(name));

      let verdict: "right" | "missing" | "wrong";
      let detail: string;
      if (extra.length > 0) {
        verdict = "wrong";
        detail = `extra components [${extra.join(", ")}]`;
      } else if (missing.length > 0) {
        verdict = "missing";
        detail = `missing components [${missing.join(", ")}]`;
      } else {
        verdict = "right";
        detail = "extracted only Card";
      }

      const known = bugMap.get("default-export-is-no-component/typescript");
      if (known !== undefined) {
        expect(
          verdict,
          `default-export-is-no-component/typescript is listed in bugs.json as "${known.verdict}" (${known.detail}), got "${verdict}" (${detail}). If fixed, remove it from helpers/default-export-is-no-component/bugs.json.`,
        ).toBe(known.verdict);
        expect(
          detail,
          `default-export-is-no-component/typescript changed detail in bugs.json: expected "${known.detail}", got "${detail}".`,
        ).toBe(known.detail);
        return;
      }

      expect(
        verdict,
        `default-export-is-no-component/typescript failed: ${verdict} (${detail})`,
      ).toBe("right");
    } finally {
      removeRunDirectory(out);
    }
  });
});
