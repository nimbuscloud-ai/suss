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
  checkSummariesAsync,
  checkWithContractAsync,
  extractCopyAsync,
  mapWithConcurrency,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

import type { BehavioralSummary, Finding } from "@suss/behavioral-ir";
import type { FrameworkApp } from "./frameworkApps.js";
import type { ConformanceRow } from "./rows.js";

const TEST_FILE = /^frameworks\d+\.test\.ts$/;
const APP_CONCURRENCY = 3;

interface AppOutcome {
  copy: string;
  rows: ConformanceRow[];
  run: Array<{ kind: string; description?: string }>;
  contractFindings?: Finding[];
}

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

const appKey = (app: FrameworkApp): string => `${app.name}@${app.version}`;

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

  const apps = readFrameworkApps(FRAMEWORKS_DIR).filter(
    (_, index) => index % files.length === place,
  );
  const outcomes = new Map<string, AppOutcome | { error: unknown }>();
  const dirsToRemove: string[] = [];

  beforeAll(async () => {
    const root = path.join(os.tmpdir(), "suss-conformance");
    await mapWithConcurrency(apps, APP_CONCURRENCY, async (app) => {
      const out = runDirectory(root, app.name);
      const copy = runDirectory(root, `${app.name}-app`);
      dirsToRemove.push(out, copy);
      try {
        // Read in place, an app would find the packages this repository
        // installs for itself, in whatever version it has.
        copySource(app, copy);
        const summaries = await extractCopyAsync(copy, app.config, out);
        const [check, contractCheck] = await Promise.all([
          checkSummariesAsync(out),
          app.config.contract === true
            ? checkWithContractAsync(out, contractOf(app))
            : Promise.resolve(undefined),
        ]);
        outcomes.set(appKey(app), {
          copy,
          run: check.run,
          rows: [
            ...(app.config.protocol === "store"
              ? storeAppRows(summaries)
              : protocolRows(app, summaries)),
            ...findingRowsByUnit(check.findings, summaries),
          ],
          ...(contractCheck === undefined
            ? {}
            : { contractFindings: contractCheck.findings }),
        });
      } catch (error) {
        outcomes.set(appKey(app), { error });
      }
    });
  });

  afterAll(() => {
    dirsToRemove.forEach(removeRunDirectory);
  });

  function outcomeFor(app: FrameworkApp): AppOutcome {
    const entry = outcomes.get(appKey(app));
    if (entry === undefined) {
      throw new Error(`No outcome recorded for frameworks/${appKey(app)}.`);
    }
    if ("error" in entry) {
      throw entry.error;
    }
    return entry;
  }

  for (const app of apps) {
    describe(`frameworks/${app.name} on version ${app.version}`, () => {
      it("has a response for every route it requests", () => {
        expect(routesOutOfStep(app), outOfStepHeading(app)).toEqual([]);
      });

      it.each(app.config.packages)(
        "has responses from the %s it asks for",
        (name) => {
          const { copy } = outcomeFor(app);
          expect(app.responses.packages[name]).toBe(
            INSTALLERS[app.config.install].pinned(copy, name),
          );
        },
      );

      // A store app has no second side, so there is nothing to pair.
      it.skipIf(app.config.protocol === "store")(
        "pairs the client with the routes suss reads",
        () => {
          const { run } = outcomeFor(app);
          expect(
            run.map((one) => one.kind),
            run.map((one) => one.description ?? "").join("\n"),
          ).toEqual(expectedRun(app));
        },
      );

      it.runIf(app.config.contract === true)(
        "reports the operations of a contract that no route serves, and no others",
        () => {
          const { contractFindings } = outcomeFor(app);
          expect(surelyUnimplemented(contractFindings ?? [])).toEqual(
            unimplementedOperations(app),
          );
        },
      );

      it.each(frameworkRowsFor(app))("gives the %s rows", (kind) => {
        const { rows } = outcomeFor(app);
        expect(
          frameworkProblems(app, kind, rows),
          frameworkHeading(app, kind),
        ).toEqual([]);
      });
    });
  }
}
