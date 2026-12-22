// What a project read does when one of its reads runs out of memory. The
// child process is replaced, so each test says how every read ends.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readProjectInto, readProjectSaying } from "./projectRead.js";
import { limitsForReads, readLimitChoices } from "./readLimits.js";

import type { ExtractEntry } from "./projectFile.js";
import type { ProjectReadReport } from "./projectRead.js";
import type { ChildReadEnd } from "./readInChild.js";
import type { ReadLimits } from "./readLimits.js";

interface Attempt {
  dir: string;
  memoryMb: number;
  /** How many other reads were running when this one started. */
  beside: number;
}

const attempts: Attempt[] = [];
let endFor: (attempt: Attempt, earlier: number) => ChildReadEnd;
let running = 0;

vi.mock(import("./readInChild.js"), async (original) => ({
  ...(await original()),
  readInChild: async (entry, _root, out, limits) => {
    const attempt = {
      dir: entry.dir ?? ".",
      memoryMb: limits.memoryMb,
      beside: running,
    };
    const earlier = attempts.filter((one) => one.dir === attempt.dir).length;
    attempts.push(attempt);
    running += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    const end = endFor(attempt, earlier);
    if (end.kind === "finished") {
      fs.writeFileSync(out, "[]");
    }
    return { end, output: "" };
  },
}));

const HEAP: ChildReadEnd = { kind: "outOfMemory", cause: "heap" };
const KILLED: ChildReadEnd = { kind: "outOfMemory", cause: "killed" };
const FINISHED: ChildReadEnd = { kind: "finished" };

/** The defaults on a 32 GB machine with a large read: two at once at 11 GB, or one at 16 GB. */
const PICKED: ReadLimits = {
  jobs: 2,
  timeoutMs: 0,
  memoryMb: 11_264,
  machineMb: 32_768,
};
const PICKED_FOR_ONE: ReadLimits = { ...PICKED, memoryMb: 16_384 };

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-out-of-memory-"));
  attempts.length = 0;
  running = 0;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function readsOf(dirs: string[]): ExtractEntry[] {
  return dirs.map((dir) => ({
    kind: "extract",
    language: "typescript",
    dir,
    packs: ["axios"],
  }));
}

function readAll(
  dirs: string[],
  limits: ReadLimits,
): Promise<ProjectReadReport> {
  const out = path.join(root, "out");
  fs.mkdirSync(out, { recursive: true });
  return readProjectInto(
    root,
    out,
    { reads: readsOf(dirs), declared: true },
    { limits },
  );
}

function attemptsAt(dir: string): Attempt[] {
  return attempts.filter((one) => one.dir === dir);
}

/** The first read ends this way the first time, and everything else finishes. */
function failsOnce(end: ChildReadEnd): typeof endFor {
  return ({ dir }, earlier) =>
    dir === "big" && earlier === 0 ? end : FINISHED;
}

function alwaysFails(end: ChildReadEnd): typeof endFor {
  return ({ dir }) => (dir === "big" ? end : FINISHED);
}

describe("a read that ran out of memory beside others", () => {
  it("runs again by itself with a larger heap when it reached its heap limit", async () => {
    endFor = failsOnce(HEAP);

    const report = await readAll(["big", "small", "tiny"], PICKED);

    expect(report.failed).toEqual([]);
    expect(report.ran).toHaveLength(3);
    expect(attemptsAt("big").map((one) => one.memoryMb)).toEqual([
      11_264, 16_384,
    ]);
    expect(attempts.at(-1)).toMatchObject({ dir: "big", beside: 0 });
  });

  it("runs again by itself with the same heap when the system killed it", async () => {
    endFor = failsOnce(KILLED);

    const report = await readAll(["big", "small", "tiny"], PICKED);

    expect(report.failed).toEqual([]);
    expect(attemptsAt("big").map((one) => one.memoryMb)).toEqual([
      11_264, 11_264,
    ]);
    expect(attempts.at(-1)).toMatchObject({ dir: "big", beside: 0 });
  });

  it("gets the whole share back when the user's --jobs left it too little", async () => {
    endFor = failsOnce(HEAP);
    const limits = limitsForReads(
      readLimitChoices({ jobs: "4" }, { memoryMb: 16_384, cpus: 12 }),
      [40, 1, 1, 1],
    );

    const report = await readAll(["big", "small", "tiny", "last"], limits);

    expect(report.failed).toEqual([]);
    expect(attemptsAt("big").map((one) => one.memoryMb)).toEqual([
      2457, 11_264,
    ]);
    expect(attempts.at(-1)).toMatchObject({ dir: "big", beside: 0 });
  });

  it("gets one second try, however it ends", async () => {
    endFor = alwaysFails(KILLED);

    const report = await readAll(["big", "small"], PICKED);

    expect(attemptsAt("big")).toHaveLength(2);
    expect(report.failed).toEqual([
      "suss extract --lang typescript --dir big -f axios: was stopped by SIGKILL, probably because the machine ran out of memory. Close other programs, or give the machine or container more memory.",
    ]);
  });

  it("runs the second tries one at a time", async () => {
    endFor = (_attempt, earlier) => (earlier === 0 ? KILLED : FINISHED);

    const report = await readAll(["big", "small"], PICKED);

    expect(report.failed).toEqual([]);
    expect(attempts.slice(2).map((one) => one.beside)).toEqual([0, 0]);
  });

  it("keeps a heap size the user picked, and says what would fit", async () => {
    endFor = alwaysFails(HEAP);
    const { machineMb: _machineMb, ...chosen } = PICKED;

    const report = await readAll(["big", "small"], {
      ...chosen,
      memoryMb: 64,
    });

    expect(attemptsAt("big")).toHaveLength(1);
    expect(report.failed[0]).toMatch(
      /ran out of its 64 MB heap\. Pass --read-memory \d+ with --jobs 1, the most this machine has room for\.$/,
    );
  });

  it("doesn't try again for a heap that is hardly larger", async () => {
    endFor = alwaysFails(HEAP);

    // Three reads on 64 GB get 15 GB each, and one read gets 16 GB.
    await readAll(["big", "small", "tiny"], {
      ...PICKED,
      jobs: 3,
      memoryMb: 15_360,
      machineMb: 65_536,
    });

    expect(attemptsAt("big").map((one) => one.memoryMb)).toEqual([15_360]);
  });
});

describe("a read that ran out of memory by itself", () => {
  it("fails with a heap size that fits when it reached its heap limit", async () => {
    endFor = alwaysFails(HEAP);

    const report = await readAll(["big"], PICKED_FOR_ONE);

    expect(attempts).toHaveLength(1);
    expect(report.failed).toEqual([
      "suss extract --lang typescript --dir big -f axios: ran out of its 16384 MB heap. Pass --read-memory 23552 with --jobs 1, the most this machine has room for.",
    ]);
  });

  it("says so when its heap was already the most that fits", async () => {
    endFor = alwaysFails(HEAP);

    const report = await readAll(["big"], {
      ...PICKED,
      jobs: 1,
      memoryMb: 5120,
      machineMb: 8192,
    });

    expect(report.failed).toEqual([
      "suss extract --lang typescript --dir big -f axios: ran out of its 5120 MB heap. That is as much as this machine has room for, so the read needs a machine or container with more memory.",
    ]);
  });

  it("fails without mentioning --read-memory when the system killed it", async () => {
    endFor = alwaysFails(KILLED);

    const report = await readAll(["big"], PICKED_FOR_ONE);

    expect(attempts).toHaveLength(1);
    expect(report.failed[0]).toContain("the machine ran out of memory");
    expect(report.failed[0]).not.toContain("--read-memory");
  });
});

/** What reading these folders on a 32 GB machine prints. */
async function printedReading(dirs: string[]): Promise<string> {
  fs.writeFileSync(
    path.join(root, "suss.json"),
    JSON.stringify({ version: 1, read: readsOf(dirs) }),
  );
  for (const dir of [...dirs, "out"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  const printed: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    printed.push(String(text));
    return true;
  });
  const choices = readLimitChoices({}, { memoryMb: 32_768, cpus: 12 });
  await readProjectSaying(root, path.join(root, "out"), true, choices).finally(
    () => spy.mockRestore(),
  );
  return printed.join("");
}

describe("a project's reads on a 32 GB machine", () => {
  it("run three at once, or two when one of them has a lot of source", async () => {
    endFor = () => FINISHED;
    const dirs = ["big", "small", "tiny"];

    expect(await printedReading(dirs)).toContain("3 reads, 3 at a time");
    expect(attempts.map((one) => one.memoryMb)).toEqual([7168, 7168, 7168]);

    attempts.length = 0;
    fs.writeFileSync(path.join(root, "big", "orders.ts"), "");
    fs.truncateSync(path.join(root, "big", "orders.ts"), 9 * 1024 * 1024);

    expect(await printedReading(dirs)).toContain("3 reads, 2 at a time");
    expect(attempts.map((one) => one.memoryMb)).toEqual([
      11_264, 11_264, 11_264,
    ]);
  });
});

describe("the progress lines", () => {
  it("say a read runs again, and count it once", async () => {
    endFor = failsOnce(KILLED);

    const text = await printedReading(["big", "small"]);

    expect(text).toContain(
      "  waiting  suss extract --lang typescript --dir big -f axios: was stopped by SIGKILL, probably because the machine ran out of memory, so it runs again by itself once the other reads end\n",
    );
    expect(text.match(/\[\d\/2\]/g)).toEqual(["[1/2]", "[2/2]"]);
  });
});
