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
  askQuestionAsync,
  checkSummariesAsync,
  extractCopyAsync,
  mapWithConcurrency,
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

type ReadPlan = Extract<CopyPlan, { status: "read" }>;

interface CopyOutcome {
  rows: ConformanceRow[];
  run: Array<{ kind: string; description?: string }>;
}

function appNamed(name: string): AppFiles {
  const app = APPS.find((one) => one.name === name);
  if (app === undefined) {
    throw new Error(`No app named ${name} under ${path.join(ROOT, "apps")}.`);
  }

  return app;
}

const READ_PLANS = PLANS.filter(
  (plan): plan is ReadPlan => plan.status === "read",
);
const COPY_CONCURRENCY = 3;
const outcomes = new Map<string, CopyOutcome | { error: unknown }>();
const outputs: string[] = [];

const planKey = (plan: ReadPlan): string => `${plan.app}:${plan.language}`;

beforeAll(async () => {
  await mapWithConcurrency(READ_PLANS, COPY_CONCURRENCY, async (plan) => {
    const app = appNamed(plan.app);
    const out = runDirectory(
      path.join(os.tmpdir(), "suss-conformance"),
      plan.language,
    );
    outputs.push(out);
    try {
      const summaries = await extractCopyAsync(
        plan.dir,
        LANGUAGES[plan.language],
        out,
      );
      const questions = app.expect.flatMap((row) =>
        row.kind === "ask" ? [row.question] : [],
      );
      const [check, answers] = await Promise.all([
        checkSummariesAsync(out),
        Promise.all(
          questions.map((question) => askQuestionAsync(question, out)),
        ),
      ]);
      const listsBodies = app.expect.some((row) => row.kind === "body");
      outcomes.set(planKey(plan), {
        run: check.run,
        rows: [
          ...summaryRows(summaries),
          ...(listsBodies ? bodyRows(summaries) : []),
          ...findingRows(check.findings, summaries),
          ...answers.map((answer) => askRow(answer, summaries)),
        ],
      });
    } catch (error) {
      outcomes.set(planKey(plan), { error });
    }
  });
});

afterAll(() => {
  outputs.forEach(removeRunDirectory);
});

function outcomeFor(plan: ReadPlan): CopyOutcome {
  const entry = outcomes.get(planKey(plan));
  if (entry === undefined) {
    throw new Error(`No outcome recorded for ${plan.app} in ${plan.language}.`);
  }
  if ("error" in entry) {
    throw entry.error;
  }
  return entry;
}

function readCopy(plan: ReadPlan): void {
  const app = appNamed(plan.app);
  describe(`${plan.app} in ${plan.language}`, () => {
    it("pairs the clients with the server", () => {
      const { run } = outcomeFor(plan);
      expect(run.map((one) => `${one.kind}: ${one.description ?? ""}`)).toEqual(
        [],
      );
    });

    it.each(KINDS)("gives the %s rows", (kind) => {
      const { rows } = outcomeFor(plan);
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
