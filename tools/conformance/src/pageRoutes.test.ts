/**
 * Conformance test for pages that React Router renders in the browser. A
 * `fetch` goes to the server, so it must not pair with an `element` route.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, it } from "vitest";

import {
  checkSummaries,
  extractCopyAsync,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

const CASE = "page-is-no-server-route";
const FIXTURE_ROOT = path.resolve(import.meta.dirname, "../helpers", CASE);

interface PageRouteBug {
  readonly case: string;
  readonly detail: string;
}

function functionName(id: string): string {
  return id.split("::").at(-1) ?? id;
}

it("doesn't pair a request with a page the browser renders", async () => {
  const { bugs } = JSON.parse(
    fs.readFileSync(path.join(FIXTURE_ROOT, "bugs.json"), "utf8"),
  ) as { bugs: PageRouteBug[] };
  const out = runDirectory(
    path.join(os.tmpdir(), "suss-conformance-page-routes"),
    "page-routes-ts",
  );
  try {
    const summaries = await extractCopyAsync(
      path.join(FIXTURE_ROOT, "typescript"),
      { lang: "typescript", packs: ["react", "react-router", "fetch"] },
      out,
    );
    // Without both sides in the summaries, an empty list of pairs says nothing.
    const found = summaries.map((summary) => summary.identity.name);
    expect(found).toEqual(expect.arrayContaining(["OrderPage", "loadOrder"]));

    const wrong = checkSummaries(out).pairs.map(
      ({ consumer, provider }) =>
        `${functionName(consumer)} pairs with ${functionName(provider)}`,
    );
    expect(
      wrong,
      `These pairs differ from helpers/${CASE}/bugs.json. If one is fixed, take it out there.`,
    ).toEqual(bugs.map((bug) => bug.detail));
  } finally {
    removeRunDirectory(out);
  }
});
