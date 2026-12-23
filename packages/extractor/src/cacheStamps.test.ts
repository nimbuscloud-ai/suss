import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { earliestFileTime } from "./cacheStamps.js";

describe("earliestFileTime", () => {
  let dir = "";

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-file-time-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("isn't later than a file's time when the file system's clock is 8 ms behind", () => {
    fs.writeFileSync(path.join(dir, "orders.ts"), "");
    const { ctimeMs } = fs.statSync(path.join(dir, "orders.ts"));
    vi.spyOn(Date, "now").mockReturnValue(Math.ceil(ctimeMs) + 8);

    expect(earliestFileTime()).toBeLessThanOrEqual(ctimeMs);
  });
});
