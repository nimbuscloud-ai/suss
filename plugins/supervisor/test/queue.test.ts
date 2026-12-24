import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { workUntilDone } from "../scripts/queue.mjs";

import type { Session } from "../scripts/session.mjs";

let folder: string;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "suss-queue-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(folder, { recursive: true, force: true });
});

const lock = (): string => path.join(folder, "worker.lock");

/** Takes the lock, looks into the folder while it has it, and lets go. */
async function filesWhileWorking(): Promise<Record<string, string>[]> {
  const seen: Record<string, string>[] = [];
  let looks = 0;
  const session = {
    file: (name: string) => path.join(folder, name),
    hasWork: () => {
      looks += 1;
      if (fs.existsSync(lock())) {
        seen.push(
          Object.fromEntries(
            fs
              .readdirSync(folder)
              .map((name) => [
                name,
                fs.readFileSync(path.join(folder, name), "utf8"),
              ]),
          ),
        );
      }
      return looks === 1;
    },
  };
  await workUntilDone(session as unknown as Session, () => {
    throw new Error("nothing is queued, so suss doesn't run");
  });
  return seen;
}

describe("the worker's lock", () => {
  it("has the process id in it from the moment it exists", async () => {
    const written = vi.spyOn(fs, "writeFileSync");

    expect(await filesWhileWorking()).toEqual([
      { "worker.lock": String(process.pid) },
    ]);
    expect(written.mock.calls.map(([file]) => file)).not.toContain(lock());
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it("is still taken on a disk that can't link files", async () => {
    vi.spyOn(fs, "linkSync").mockImplementation(() => {
      throw Object.assign(new Error("not supported"), { code: "ENOTSUP" });
    });

    expect(await filesWhileWorking()).toEqual([
      { "worker.lock": String(process.pid) },
    ]);
  });

  it("stays with another worker that is running", async () => {
    fs.writeFileSync(lock(), String(process.ppid));

    await filesWhileWorking();

    expect(fs.readFileSync(lock(), "utf8")).toBe(String(process.ppid));
    expect(fs.readdirSync(folder)).toEqual(["worker.lock"]);
  });

  it("is taken over from a worker that died", async () => {
    // Above the largest process id that macOS and Linux give out.
    fs.writeFileSync(lock(), "99999999");

    const seen = await filesWhileWorking();

    expect(seen.at(-1)).toEqual({ "worker.lock": String(process.pid) });
  });
});
