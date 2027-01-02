/**
 * The rows of an answer come in the order the rules derived them, which
 * depends on what the run asked before. What suss writes mustn't, or the
 * same code gives another file after an unrelated change. So each copy
 * is extracted a second time with those rows backwards.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { planCopies, readPending } from "./copies.js";
import { readApps } from "./expectations.js";
import { LANGUAGE_NAMES, LANGUAGES, type LanguageRunner } from "./languages.js";
import {
  extractCopyAsync,
  mapWithConcurrency,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const BACKWARDS = pathToFileURL(
  path.join(import.meta.dirname, "rowsBackwards.mjs"),
).href;

const copies = planCopies(
  readApps(path.join(ROOT, "apps")),
  LANGUAGE_NAMES,
  readPending(path.join(ROOT, "pending.json")),
  fs.existsSync,
).flatMap((plan) =>
  plan.status === "read"
    ? [
        {
          name: `${plan.app} in ${plan.language}`,
          dir: plan.dir,
          runner: LANGUAGES[plan.language],
        },
      ]
    : [],
);

const REPOSITORIES = path.resolve(
  ROOT,
  "../../fixtures/per-construction-python",
);

/** A method that every repository shares lists a table for each place one is made. */
const madeInManyPlaces = {
  name: "a repository made in many places",
  dir: REPOSITORIES,
  runner: {
    ...LANGUAGES.python,
    packs: ["fastapi", `sqlalchemy=${REPOSITORIES}/suss.sqlalchemy.json`],
  },
};

const writeWithCallbacks = {
  name: "a write that runs two callbacks",
  dir: path.resolve(ROOT, "../../fixtures/ruby-rails"),
  runner: {
    ...LANGUAGES.ruby,
    packs: ["rails", 'activerecord={"storageSystem":"postgresql"}'],
  },
};

const CASES = [...copies, madeInManyPlaces, writeWithCallbacks];
const PAIR_CONCURRENCY = 2;

const outputs: string[] = [];
const pairs = new Map<
  string,
  { backwards: string; forward: string } | { error: unknown }
>();

function outputDirectory(): string {
  const out = runDirectory(path.join(os.tmpdir(), "suss-row-order"), "copy");
  outputs.push(out);
  return out;
}

const writtenIn = (out: string): string =>
  fs.readFileSync(path.join(out, "summaries.json"), "utf8");

async function textOfAsync(
  dir: string,
  runner: LanguageRunner,
): Promise<string> {
  const out = outputDirectory();
  await extractCopyAsync(dir, runner, out);
  return writtenIn(out);
}

/** Throws when the run turned no answer round, since comparing it would prove nothing. */
async function textBackwardsAsync(
  dir: string,
  runner: LanguageRunner,
): Promise<string> {
  const out = outputDirectory();
  const TURNED_ROUND = path.join(out, "turned-round");
  const NODE_OPTIONS = `--import ${BACKWARDS}`;
  await extractCopyAsync(dir, runner, out, { NODE_OPTIONS, TURNED_ROUND });
  if (!fs.existsSync(TURNED_ROUND)) {
    throw new Error(
      `No answer in ${dir} was read backwards. Either rowsBackwards.mjs replaces methods the engine no longer calls, or the CLI loads another copy of @suss/datalog.`,
    );
  }

  return writtenIn(out);
}

beforeAll(async () => {
  await mapWithConcurrency(
    CASES,
    PAIR_CONCURRENCY,
    async ({ name, dir, runner }) => {
      try {
        const [backwards, forward] = await Promise.all([
          textBackwardsAsync(dir, runner),
          textOfAsync(dir, runner),
        ]);
        pairs.set(name, { backwards, forward });
      } catch (error) {
        pairs.set(name, { error });
      }
    },
  );
});

afterAll(() => {
  outputs.forEach(removeRunDirectory);
});

describe("what suss writes", () => {
  it.each(CASES)(
    "doesn't depend on the order of an answer's rows: $name",
    ({ name }) => {
      const entry = pairs.get(name);
      if (entry === undefined) {
        throw new Error(`No row-order run recorded for ${name}.`);
      }
      if ("error" in entry) {
        throw entry.error;
      }
      expect(entry.backwards).toBe(entry.forward);
    },
  );
});
