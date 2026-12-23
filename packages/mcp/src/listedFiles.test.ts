import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ListedFiles } from "./listedFiles.js";

const WITHIN = { timeout: 20_000, interval: 50 };

/** A watch on macOS can still report a write made right before it started. */
const pause = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 700));

describe("ListedFiles", () => {
  let dir = "";
  let seen: string[] = [];
  const files = new ListedFiles((changed) => seen.push(name(changed)));
  const at = (relative: string): string => path.join(dir, relative);
  const name = (file: string): string => path.relative(dir, file);
  const write = (relative: string, text = ""): void => {
    fs.mkdirSync(path.dirname(at(relative)), { recursive: true });
    fs.writeFileSync(at(relative), text);
  };
  const watch = async (...listed: string[]): Promise<void> => {
    files.watch(listed.map(at), Number.POSITIVE_INFINITY);
    await pause();
    seen = [];
  };

  beforeEach(() => {
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-listed-files-")),
    );
    write("ui/src/button.ts");
    write("ui/src/icons/star.ts");
    seen = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    files.watch([], 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reports an edit to a file on the list, and none beside or below it", async () => {
    await watch("ui/src/button.ts");

    write("ui/src/card.ts", "1");
    write("ui/src/icons/star.ts", "1");
    await pause();
    expect(seen).toEqual([]);

    write("ui/src/button.ts", "1");
    await vi.waitFor(() => expect(seen).toContain("ui/src/button.ts"), WITHIN);
  }, 60_000);

  it("reports a file that appears, also in a folder that isn't there yet", async () => {
    await watch("ui/src/card.ts", "api/gen/client.ts");

    write("ui/src/card.ts");
    await vi.waitFor(() => expect(seen).toContain("ui/src/card.ts"), WITHIN);

    write("api/gen/client.ts");
    await vi.waitFor(() => expect(seen).toContain("api"), WITHIN);
    await watch("api/gen/client.ts");
    write("api/gen/client.ts", "1");
    await vi.waitFor(() => expect(seen).toContain("api/gen/client.ts"), WITHIN);
  }, 60_000);

  it("reports a folder on the list when it appears", async () => {
    await watch("generated/");

    fs.mkdirSync(at("generated"));
    await vi.waitFor(() => expect(seen).toContain("generated"), WITHIN);
  }, 60_000);

  it("reports an edit from before the watch started, once", async () => {
    const since = fs.statSync(at("ui/src/button.ts")).ctimeMs;
    await pause();
    write("ui/src/icons/star.ts", "1");
    const listed = ["ui/src/button.ts", "ui/src/icons/star.ts"].map(at);
    files.watch(listed, since + 1);
    expect(seen).toEqual(["ui/src/icons/star.ts"]);

    files.watch(listed, since + 1);
    expect(seen).toEqual(["ui/src/icons/star.ts"]);
  }, 60_000);

  it("watches a folder again after another one took its place", async () => {
    await watch("ui/src/button.ts");
    fs.renameSync(at("ui/src"), at("ui/old"));
    write("ui/src/button.ts");
    await watch("ui/src/button.ts");

    write("ui/src/button.ts", "1");
    await vi.waitFor(() => expect(seen).toContain("ui/src/button.ts"), WITHIN);
  }, 60_000);

  it("stops watching what the next list leaves out", async () => {
    await watch("ui/src/button.ts", "ui/src/icons/star.ts");
    await watch("ui/src/icons/star.ts");

    write("ui/src/button.ts", "1");
    await pause();
    expect(seen).toEqual([]);
  }, 60_000);

  it("lists the folders the machine won't watch, and watches the others", () => {
    const watchFolder = fs.watch;
    vi.spyOn(fs, "watch").mockImplementation(((
      folder: string,
      options: fs.WatchOptionsWithStringEncoding,
      onEvent: fs.WatchListener<string>,
    ) => {
      if (folder.endsWith("icons")) {
        throw new Error("ENOSPC: System limit for number of file watchers");
      }
      return watchFolder(folder, options, onEvent);
    }) as typeof fs.watch);
    const listed = ["ui/src/button.ts", "ui/src/icons/star.ts"].map(at);

    files.watch(listed, Number.POSITIVE_INFINITY);
    expect(files.refused()).toEqual([at("ui/src/icons")]);

    vi.restoreAllMocks();
    files.watch(listed, Number.POSITIVE_INFINITY);
    expect(files.refused()).toEqual([]);
  });
});
