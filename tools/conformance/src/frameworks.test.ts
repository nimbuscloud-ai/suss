import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  FRAMEWORKS_DIR,
  frameworkHeading,
  frameworkProblems,
  outOfStepHeading,
  readFrameworkApps,
  routesNotCalled,
  routesOutOfStep,
  sourceDir,
} from "./frameworkApps.js";
import { INSTALLERS } from "./installers.js";
import { clientCalls, findingRowsByUnit, servedRows } from "./project.js";
import {
  checkSummaries,
  extractCopy,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

import type { ConformanceRow } from "./rows.js";

const KINDS = ["route", "finding"] as const;

for (const app of readFrameworkApps(FRAMEWORKS_DIR)) {
  describe(`frameworks/${app.name}`, () => {
    let out = "";
    let copy = "";
    let rows: ConformanceRow[] = [];
    let calls: Array<{ method: string; path: string }> = [];
    let run: Array<{ kind: string; description?: string }> = [];

    beforeAll(() => {
      const root = path.join(os.tmpdir(), "suss-conformance");
      out = runDirectory(root, app.name);
      copy = runDirectory(root, `${app.name}-app`);
      // Read in place, an app would find the packages this repository
      // installs for itself, in whatever version it has.
      fs.cpSync(sourceDir(app), copy, { recursive: true });
      const summaries = extractCopy(copy, app.config, out);
      const check = checkSummaries(out);
      run = check.run;
      calls = clientCalls(summaries);
      rows = [
        ...servedRows(summaries),
        ...findingRowsByUnit(check.findings, summaries),
      ];
    });

    afterAll(() => {
      removeRunDirectory(out);
      removeRunDirectory(copy);
    });

    it("has a response for every route it requests", () => {
      expect(routesOutOfStep(app), outOfStepHeading(app)).toEqual([]);
    });

    it.each(app.config.versions)(
      "has responses from the %s it asks for",
      (name) => {
        expect(app.responses.versions[name]).toBe(
          INSTALLERS[app.config.install].pinned(sourceDir(app), name),
        );
      },
    );

    it("pairs the client with every route", () => {
      expect(run.map((one) => `${one.kind}: ${one.description ?? ""}`)).toEqual(
        [],
      );
      expect(
        routesNotCalled(app, calls),
        `suss didn't read a client call to these routes of frameworks/${app.name}, so check can't say anything about them.`,
      ).toEqual([]);
    });

    it.each(KINDS)("gives the %s rows", (kind) => {
      expect(
        frameworkProblems(app, kind, rows),
        frameworkHeading(app, kind),
      ).toEqual([]);
    });
  });
}
