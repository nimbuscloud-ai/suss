import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { earliestFileTime } from "@suss/cli";

import { SingleFiles } from "./singleFiles.js";

const WITHIN = { timeout: 20_000, interval: 50 };
/** For a list whose files were all there before the caller read them. */
const NEVER = Number.POSITIVE_INFINITY;

describe("SingleFiles", () => {
  let dir = "";
  let changes = 0;
  const files = new SingleFiles(() => {
    changes += 1;
  });
  const at = (name: string): string => path.join(dir, name);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-single-files-"));
    changes = 0;
  });

  afterEach(() => {
    files.watch([], 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("notices a file that appears, and one that is deleted", async () => {
    fs.writeFileSync(at("there.json"), "{}");
    files.watch([at("base.json"), at("there.json")], NEVER);
    await looks(2);
    // Node reports a file that isn't there as soon as it has looked.
    expect(changes).toBe(0);

    fs.writeFileSync(at("base.json"), "{}");
    await vi.waitFor(() => expect(changes).toBe(1), WITHIN);

    fs.rmSync(at("there.json"));
    await vi.waitFor(() => expect(changes).toBe(2), WITHIN);
  }, 60_000);

  it.each([
    ["edited", () => fs.writeFileSync(at("base.json"), '{ "strict": true }')],
    ["added", () => fs.writeFileSync(at("added.json"), "{}")],
    ["linked", () => fs.symlinkSync(at("store"), at("package"))],
  ])(
    "reports a file that was %s before its watch started, once",
    async (_how, change) => {
      fs.writeFileSync(at("base.json"), "{}");
      fs.mkdirSync(at("store"));
      fs.writeFileSync(at("store/tsconfig.json"), "{}");
      await new Promise((resolve) => setTimeout(resolve, 20));
      const since = earliestFileTime();
      const list = ["base.json", "added.json", "package/tsconfig.json"].map(at);

      change();
      files.watch(list, since);
      expect(changes).toBe(1);

      files.watch(list, since);
      expect(changes).toBe(1);
    },
  );

  it("stops watching a file the next list leaves out", async () => {
    fs.writeFileSync(at("old.json"), "{}");
    fs.writeFileSync(at("base.json"), "{}");
    files.watch([at("old.json"), at("base.json")], NEVER);
    files.watch([at("base.json")], NEVER);
    await looks(1);

    fs.writeFileSync(at("old.json"), '{ "strict": true }');
    await looks(2);
    expect(changes).toBe(0);
  }, 60_000);
});

/** Waits until every watched file has been looked at this many times. */
async function looks(times: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, times * 1100));
}
