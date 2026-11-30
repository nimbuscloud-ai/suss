/**
 * Which copies the suite reads, and which it reports instead of reading.
 * Every language in `languages.ts` needs a copy of every app. A copy
 * that does not exist yet is allowed only while `pending.json` lists
 * it with a reason, so a missing copy shows up in CI instead of passing
 * without anyone noticing.
 */

import fs from "node:fs";
import path from "node:path";

import type { Language } from "./languages.js";

export interface PendingCopy {
  app: string;
  language: string;
  reason: string;
}

export type CopyPlan =
  | { app: string; language: Language; status: "read"; dir: string }
  | { app: string; language: Language; status: "pending"; reason: string }
  | { app: string; language: Language; status: "missing" }
  | { app: string; language: Language; status: "stillPending"; dir: string }
  | { app: string; language: string; status: "unknownPending"; reason: string };

export function readPending(file: string): PendingCopy[] {
  if (!fs.existsSync(file)) {
    return [];
  }

  return (
    JSON.parse(fs.readFileSync(file, "utf8")) as { pending: PendingCopy[] }
  ).pending;
}

/** One entry per app and language, and one for each pending entry whose app or language the suite does not have. */
export function planCopies(
  apps: ReadonlyArray<{ name: string; dir: string }>,
  languages: readonly Language[],
  pending: readonly PendingCopy[],
  copyExists: (dir: string) => boolean,
): CopyPlan[] {
  const plans: CopyPlan[] = [];
  for (const app of apps) {
    for (const language of languages) {
      const dir = path.join(app.dir, language);
      const listed = pending.find(
        (entry) => entry.app === app.name && entry.language === language,
      );
      plans.push(planOne(app.name, language, dir, listed, copyExists(dir)));
    }
  }

  for (const entry of pending) {
    const known =
      apps.some((app) => app.name === entry.app) &&
      (languages as readonly string[]).includes(entry.language);
    if (!known) {
      plans.push({ ...entry, status: "unknownPending" });
    }
  }
  return plans;
}

function planOne(
  app: string,
  language: Language,
  dir: string,
  listed: PendingCopy | undefined,
  exists: boolean,
): CopyPlan {
  if (listed !== undefined && exists) {
    return { app, language, status: "stillPending", dir };
  }

  if (listed !== undefined) {
    return { app, language, status: "pending", reason: listed.reason };
  }

  if (!exists) {
    return { app, language, status: "missing" };
  }

  return { app, language, status: "read", dir };
}
