/**
 * archiveTraffic.ts: save the usage numbers GitHub and npm report for
 * suss into a folder, so the record outlives the 14 days GitHub keeps a
 * repository's traffic. The weekly Traffic workflow runs it and commits
 * the folder to the orphan branch `traffic`, under github/ and npm/.
 *
 * A day seen by two runs keeps the later count, since the newest day is
 * still filling up. The traffic endpoints need a token that can read the
 * repository's administration settings, in TRAFFIC_TOKEN. Without one
 * the traffic files stay as they were. Run it by hand with:
 *
 *   TRAFFIC_TOKEN=<token> npx tsx scripts/archiveTraffic.ts <folder>
 */

import fs from "node:fs";
import path from "node:path";

import { readWorkspacePackages } from "./workspacePackages.mjs";

const REPOSITORY = process.env.GITHUB_REPOSITORY ?? "nimbuscloud-ai/suss";
const GITHUB_API = "https://api.github.com";
const NPM_API = "https://api.npmjs.org";
const USER_AGENT = "suss-traffic-archive";

/** npm's API refuses a burst of requests, so they go out a second apart. */
const NPM_PAUSE_MS = 1000;
const NPM_ATTEMPTS = 5;

interface DayCount {
  timestamp: string;
  count: number;
  uniques: number;
}

interface TrafficCounts {
  count: number;
  uniques: number;
  views?: DayCount[];
  clones?: DayCount[];
}

interface NpmRange {
  package: string;
  downloads: { day: string; downloads: number }[];
}

type ByDay<T> = Record<string, T>;

function readJson<T>(file: string, fallback: T): T {
  if (!fs.existsSync(file)) {
    return fallback;
  }

  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Adds the days a run saw, replacing any day an earlier run saw too. */
function mergeDays<T>(file: string, days: ByDay<T>): void {
  const merged: ByDay<T> = { ...readJson<ByDay<T>>(file, {}), ...days };
  const sorted = Object.fromEntries(
    Object.keys(merged)
      .sort()
      .map((day) => [day, merged[day]]),
  );
  writeJson(file, sorted);
}

function appendEntry(file: string, entry: unknown): void {
  writeJson(file, [...readJson<unknown[]>(file, []), entry]);
}

async function getGitHubJson<T>(url: string, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": USER_AGENT,
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token !== undefined) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(url, { headers });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 300);
    throw new Error(`${url} returned ${response.status}: ${body}`);
  }

  return (await response.json()) as T;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retries a refusal for sending too fast, after the wait npm asks for. */
async function getNpmJson<T>(url: string): Promise<T> {
  for (let attempt = 1; attempt <= NPM_ATTEMPTS; attempt += 1) {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
    });
    if (response.ok) {
      return (await response.json()) as T;
    }

    if (response.status !== 429) {
      throw new Error(`npm returned ${response.status}`);
    }

    const seconds = Number(response.headers.get("retry-after")) || 30;
    await pause(seconds * 1000 * attempt);
  }

  throw new Error(`npm refused ${NPM_ATTEMPTS} times for sending too fast`);
}

function countsByDay(
  days: DayCount[] = [],
): ByDay<Omit<DayCount, "timestamp">> {
  return Object.fromEntries(
    days.map(({ timestamp, count, uniques }) => [
      timestamp.slice(0, 10),
      { count, uniques },
    ]),
  );
}

async function archiveGitHubTraffic(
  folder: string,
  token: string,
  fetchedAt: string,
): Promise<void> {
  const traffic = `${GITHUB_API}/repos/${REPOSITORY}/traffic`;
  const [views, clones, referrers, paths] = await Promise.all([
    getGitHubJson<TrafficCounts>(`${traffic}/views?per=day`, token),
    getGitHubJson<TrafficCounts>(`${traffic}/clones?per=day`, token),
    getGitHubJson<unknown[]>(`${traffic}/popular/referrers`, token),
    getGitHubJson<unknown[]>(`${traffic}/popular/paths`, token),
  ]);

  mergeDays(
    path.join(folder, "github", "views.json"),
    countsByDay(views.views),
  );
  mergeDays(
    path.join(folder, "github", "clones.json"),
    countsByDay(clones.clones),
  );
  appendEntry(path.join(folder, "github", "referrers.json"), {
    fetchedAt,
    referrers,
  });
  appendEntry(path.join(folder, "github", "paths.json"), { fetchedAt, paths });
  console.log(
    `GitHub traffic: ${views.views?.length ?? 0} days of views, ${clones.clones?.length ?? 0} of clones, ${referrers.length} referrers, ${paths.length} paths.`,
  );
}

async function archiveRepository(
  folder: string,
  token: string | undefined,
  fetchedAt: string,
): Promise<void> {
  const repository = await getGitHubJson<{
    stargazers_count: number;
    forks_count: number;
    subscribers_count: number;
  }>(`${GITHUB_API}/repos/${REPOSITORY}`, token);

  appendEntry(path.join(folder, "github", "repository.json"), {
    fetchedAt,
    stars: repository.stargazers_count,
    forks: repository.forks_count,
    watchers: repository.subscribers_count,
  });
  console.log(`Repository: ${repository.stargazers_count} stars.`);
}

/** Every package this repository publishes to npm, read from the workspace. */
function publishedPackages(): string[] {
  return readWorkspacePackages()
    .filter((pkg: { isPrivate: boolean }) => !pkg.isPrivate)
    .map((pkg: { name: string }) => pkg.name)
    .sort();
}

async function archiveNpmDownloads(folder: string): Promise<void> {
  const file = path.join(folder, "npm", "downloads.json");
  const archived = readJson<Record<string, ByDay<number>>>(file, {});
  const failed: string[] = [];

  for (const name of publishedPackages()) {
    await pause(NPM_PAUSE_MS);
    try {
      const range = await getNpmJson<NpmRange>(
        `${NPM_API}/downloads/range/last-week/${name}`,
      );
      const days = Object.fromEntries(
        range.downloads.map(({ day, downloads }) => [day, downloads]),
      );
      archived[name] = { ...archived[name], ...days };
    } catch (error) {
      failed.push(`${name} (${(error as Error).message})`);
    }
  }

  writeJson(file, archived);
  const missing =
    failed.length > 0 ? ` No numbers for ${failed.join(", ")}.` : "";
  console.log(
    `npm: downloads for ${Object.keys(archived).length} packages.${missing}`,
  );
}

async function main(): Promise<void> {
  const folder = process.argv[2];
  if (folder === undefined) {
    console.error(
      "Say which folder to write into: npx tsx scripts/archiveTraffic.ts <folder>",
    );
    process.exit(1);
  }

  const fetchedAt = new Date().toISOString();
  const trafficToken = process.env.TRAFFIC_TOKEN || undefined;
  const readToken = trafficToken ?? (process.env.GITHUB_TOKEN || undefined);

  if (trafficToken === undefined) {
    console.log(
      "TRAFFIC_TOKEN is not set, so GitHub traffic was not saved this week. GitHub drops each day of it after 14 days.",
    );
  } else {
    await archiveGitHubTraffic(folder, trafficToken, fetchedAt);
  }

  await archiveRepository(folder, readToken, fetchedAt);
  await archiveNpmDownloads(folder);
}

await main();
