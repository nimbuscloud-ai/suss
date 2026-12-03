import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyProblems, failureHeading } from "./compare.js";
import { planCopies, readPending } from "./copies.js";
import { readApps } from "./expectations.js";
import { LANGUAGE_NAMES, LANGUAGES } from "./languages.js";
import { askRow, bodyRows, findingRows, summaryRows } from "./project.js";
import {
  askQuestion,
  checkSummaries,
  extractCopy,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

import type { CopyPlan } from "./copies.js";
import type { AppFiles } from "./expectations.js";
import type { ConformanceRow } from "./rows.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const APPS = readApps(path.join(ROOT, "apps"));
const PLANS = planCopies(
  APPS,
  LANGUAGE_NAMES,
  readPending(path.join(ROOT, "pending.json")),
  fs.existsSync,
);
const KINDS: ReadonlyArray<ConformanceRow["kind"]> = [
  "route",
  "body",
  "client",
  "store",
  "env",
  "finding",
  "ask",
];

function appNamed(name: string): AppFiles {
  const app = APPS.find((one) => one.name === name);
  if (app === undefined) {
    throw new Error(`No app named ${name} under ${path.join(ROOT, "apps")}.`);
  }

  return app;
}

function readCopy(plan: Extract<CopyPlan, { status: "read" }>): void {
  const app = appNamed(plan.app);
  describe(`${plan.app} in ${plan.language}`, () => {
    let out = "";
    let rows: ConformanceRow[] = [];
    let run: Array<{ kind: string; description?: string }> = [];

    beforeAll(() => {
      out = runDirectory(
        path.join(os.tmpdir(), "suss-conformance"),
        plan.language,
      );
      const summaries = extractCopy(plan.dir, LANGUAGES[plan.language], out);
      const check = checkSummaries(out);
      run = check.run;
      const questions = app.expect.flatMap((row) =>
        row.kind === "ask" ? [row.question] : [],
      );
      const listsBodies = app.expect.some((row) => row.kind === "body");
      rows = [
        ...summaryRows(summaries),
        ...(listsBodies ? bodyRows(summaries) : []),
        ...findingRows(check.findings, summaries),
        ...questions.map((question) =>
          askRow(askQuestion(question, out), summaries),
        ),
      ];
    });

    afterAll(() => {
      removeRunDirectory(out);
    });

    it("pairs the clients with the server", () => {
      expect(run.map((one) => `${one.kind}: ${one.description ?? ""}`)).toEqual(
        [],
      );
    });

    it.each(KINDS)("gives the %s rows", (kind) => {
      expect(
        copyProblems(app, plan.language, kind, rows),
        failureHeading(plan.app, plan.language, kind),
      ).toEqual([]);
    });
  });
}

type PlanTest = {
  [S in CopyPlan["status"]]: (plan: Extract<CopyPlan, { status: S }>) => void;
};

const PLAN_TEST: PlanTest = {
  read: readCopy,
  pending: (plan) => {
    it.todo(`${plan.app} in ${plan.language} is pending: ${plan.reason}`);
  },
  missing: (plan) => {
    it(`${plan.app} has a ${plan.language} copy`, () => {
      expect.fail(
        `There is no ${plan.language} copy of ${plan.app} at ${path.join(ROOT, "apps", plan.app, plan.language)}. Write one, or list it in pending.json with the reason it is not there yet.`,
      );
    });
  },
  stillPending: (plan) => {
    it(`${plan.app} in ${plan.language} is out of pending.json`, () => {
      expect.fail(
        `${plan.dir} exists, and pending.json still lists ${plan.language} for ${plan.app}. Take the entry out of pending.json so the copy is read.`,
      );
    });
  },
  unknownPending: (plan) => {
    it(`pending.json lists ${plan.language} for ${plan.app}`, () => {
      expect.fail(
        `pending.json lists ${plan.language} for ${plan.app}, and the suite has no app or language by that name. Fix the entry or take it out.`,
      );
    });
  },
};

for (const plan of PLANS) {
  (PLAN_TEST[plan.status] as (plan: CopyPlan) => void)(plan);
}
