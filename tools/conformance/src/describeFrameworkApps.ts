/**
 * The tests of the framework apps. Reading an app takes a few seconds of
 * processor time, so the apps are shared out over several test files,
 * and Vitest runs the files side by side. To use more of them, add
 * another file with the next number.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  calledRows,
  contractOf,
  copySource,
  expectedRun,
  FRAMEWORKS_DIR,
  frameworkHeading,
  frameworkProblems,
  frameworkRowsFor,
  outOfStepHeading,
  readFrameworkApps,
  recordsMayAlso,
  routesOutOfStep,
  unimplementedOperations,
} from "./frameworkApps.js";
import { INSTALLERS } from "./installers.js";
import {
  clientCalls,
  findingRowsByUnit,
  graphqlOperationRows,
  resolverRows,
  sendRows,
  servedRows,
  surelyUnimplemented,
  workerRows,
} from "./project.js";
import {
  accessRows,
  endRows,
  runsRead,
  startableUnits,
  withSent,
} from "./storeApps.js";
import {
  checkSummaries,
  checkWithContract,
  extractCopy,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { FrameworkApp } from "./frameworkApps.js";
import type { ConformanceRow } from "./rows.js";

const TEST_FILE = /^frameworks\d+\.test\.ts$/;

function protocolRows(
  app: FrameworkApp,
  summaries: readonly BehavioralSummary[],
): ConformanceRow[] {
  return [
    ...servedRows(summaries, { withMayAlso: recordsMayAlso(app) }),
    ...calledRows(app, clientCalls(summaries)),
    ...resolverRows(summaries),
    ...graphqlOperationRows(summaries),
    ...sendRows(summaries),
    ...workerRows(summaries),
  ];
}

function storeAppRows(
  summaries: readonly BehavioralSummary[],
): ConformanceRow[] {
  const runs = runsRead(summaries);
  return [
    ...accessRows(runs),
    ...endRows(runs),
    ...withSent(
      sendRows(startableUnits(summaries), (name) => name),
      runs,
    ),
  ];
}

function describeApp(app: FrameworkApp): void {
  describe(`frameworks/${app.name} on version ${app.version}`, () => {
    let out = "";
    let copy = "";
    let rows: ConformanceRow[] = [];
    let run: Array<{ kind: string; description?: string }> = [];

    beforeAll(() => {
      const root = path.join(os.tmpdir(), "suss-conformance");
      out = runDirectory(root, app.name);
      copy = runDirectory(root, `${app.name}-app`);
      // Read in place, an app would find the packages this repository
      // installs for itself, in whatever version it has.
      copySource(app, copy);
      const summaries = extractCopy(copy, app.config, out);
      const check = checkSummaries(out);
      run = check.run;
      rows = [
        ...(app.config.protocol === "store"
          ? storeAppRows(summaries)
          : protocolRows(app, summaries)),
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

    it.each(app.config.packages)(
      "has responses from the %s it asks for",
      (name) => {
        expect(app.responses.packages[name]).toBe(
          INSTALLERS[app.config.install].pinned(copy, name),
        );
      },
    );

    // A store app has no second side, so there is nothing to pair.
    it.skipIf(app.config.protocol === "store")(
      "pairs the client with the routes suss reads",
      () => {
        expect(
          run.map((one) => one.kind),
          run.map((one) => one.description ?? "").join("\n"),
        ).toEqual(expectedRun(app));
      },
    );

    it.runIf(app.config.contract === true)(
      "reports the operations of a contract that no route serves, and no others",
      () => {
        const { findings } = checkWithContract(out, contractOf(app));
        expect(surelyUnimplemented(findings)).toEqual(
          unimplementedOperations(app),
        );
      },
    );

    it.each(frameworkRowsFor(app))("gives the %s rows", (kind) => {
      expect(
        frameworkProblems(app, kind, rows),
        frameworkHeading(app, kind),
      ).toEqual([]);
    });
  });
}

/** The apps one test file reads. Its place among the test files decides which. */
export function describeFrameworkApps(testFile: string): void {
  const files = fs
    .readdirSync(import.meta.dirname)
    .filter((name) => TEST_FILE.test(name))
    .sort();
  const place = files.indexOf(path.basename(testFile));
  if (place === -1) {
    throw new Error(
      `${testFile} is not named like the other framework test files, so it has no apps to read.`,
    );
  }

  readFrameworkApps(FRAMEWORKS_DIR)
    .filter((_, index) => index % files.length === place)
    .forEach(describeApp);
}
