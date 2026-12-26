import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RunReads } from "@suss/extractor";

import {
  type FolderFiles,
  folderFilesFrom,
  MOST_ENTRIES,
} from "./folderFiles.js";

describe("folderFilesFrom", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-folder-files-"));
    for (const file of [
      "routes/orders.js",
      "routes/admin/users.js",
      "routes/admin/users.test.js",
      "routes/notes.txt",
      "server.js",
    ]) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), "");
    }
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const filesFrom = (): FolderFiles =>
    folderFilesFrom({ root, reads: new RunReads() });

  const below = (entries: readonly { path: string }[] | null) =>
    entries?.map((one) => path.relative(root, one.path)) ?? null;

  it("lists the files and folders directly in a folder, by name", () => {
    const entries = filesFrom().directlyIn(path.join(root, "routes"));
    expect(below(entries)).toEqual([
      "routes/admin",
      "routes/notes.txt",
      "routes/orders.js",
    ]);
    expect(entries?.map((one) => one.isDirectory)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("lists every file below a folder", () => {
    expect(below(filesFrom().below(path.join(root, "routes")))).toEqual([
      "routes/admin/users.js",
      "routes/admin/users.test.js",
      "routes/notes.txt",
      "routes/orders.js",
    ]);
  });

  it.each([
    ["a pattern for one folder", ["./routes/*.js"], ["routes/orders.js"]],
    [
      "a pattern for every folder below",
      ["routes/**/*.js"],
      [
        "routes/admin/users.js",
        "routes/admin/users.test.js",
        "routes/orders.js",
      ],
    ],
    [
      "a pattern that leaves files out",
      ["routes/**/*.js", "!**/*.test.js"],
      ["routes/admin/users.js", "routes/orders.js"],
    ],
    [
      "two patterns that match the same file",
      ["routes/*.js", "routes/orders.*"],
      ["routes/orders.js"],
    ],
    ["a pattern with no wildcard", ["./server.js"], ["server.js"]],
    ["a pattern nothing matches", ["routes/*.py"], []],
  ])("finds the files of %s", (_what, patterns, expected) => {
    expect(
      filesFrom()
        .matching(patterns, root)
        ?.map((one) => path.relative(root, one)),
    ).toEqual(expected);
  });

  it("gives null for a folder that isn't there, and for a file that isn't", () => {
    const files = filesFrom();
    expect(files.directlyIn(path.join(root, "plugins"))).toBeNull();
    expect(files.below(path.join(root, "server.js"))).toBeNull();
    expect(files.matching(["plugins/*.js"], root)).toBeNull();
    expect(files.matching(["other.js"], root)).toBeNull();
  });

  /** What a question gives, with the globs it noted. */
  const asked = (
    ask: (files: FolderFiles) => unknown,
  ): { given: unknown; noted: string[] } => {
    const reads = new RunReads();
    const noted: string[] = [];
    const given = ask(
      folderFilesFrom({
        root,
        reads,
        noted: (glob) => {
          noted.push(glob);
        },
      }),
    );
    expect([...reads.listings.keys()]).toEqual(noted);
    return { given, noted };
  };

  it("notes each listing for the cache, also one of a folder that isn't there", () => {
    expect(
      asked((files) => {
        files.directlyIn(path.join(root, "routes"));
        files.below(path.join(root, "plugins"));
      }).noted,
    ).toEqual([path.join(root, "routes/*"), path.join(root, "plugins/**")]);
  });

  describe("outside the project", () => {
    beforeEach(() => {
      const elsewhere = path.join(root, "..", `${path.basename(root)}-other`);
      fs.mkdirSync(path.join(elsewhere, "routes"), { recursive: true });
      fs.writeFileSync(path.join(elsewhere, "routes/orders.js"), "");
      fs.symlinkSync(elsewhere, path.join(root, "linked"));
      fs.symlinkSync(path.join(root, "gone"), path.join(root, "nowhere"));
    });

    afterEach(() => {
      fs.rmSync(`${root}-other`, { recursive: true, force: true });
    });

    it.each<[string, (files: FolderFiles) => unknown]>([
      ["a folder above it", (files) => files.below(path.join(root, ".."))],
      ["the whole disk", (files) => files.below(path.parse(root).root)],
      [
        "a folder that isn't there",
        (files) => files.directlyIn(`${root}-gone`),
      ],
      [
        "a link that leads out",
        (files) => files.directlyIn(path.join(root, "linked")),
      ],
      [
        "a folder behind such a link",
        (files) => files.directlyIn(path.join(root, "linked/routes")),
      ],
      [
        "a link that leads nowhere",
        (files) => files.below(path.join(root, "nowhere")),
      ],
      [
        "a pattern that starts above it",
        (files) => files.matching(["../**/*.js"], root),
      ],
      [
        "a pattern that starts at the top of the disk",
        (files) => files.matching(["/**/*.js"], root),
      ],
      [
        "one file above it",
        (files) => files.matching([`../${path.basename(root)}`], root),
      ],
    ])("gives null for %s, and doesn't list it", (_what, ask) => {
      const listing = vi.spyOn(fs, "readdirSync");
      expect(asked(ask)).toEqual({ given: null, noted: [] });
      expect(listing).not.toHaveBeenCalled();
      listing.mockRestore();
    });
  });

  it("reads the whole repository that the run started in", () => {
    execFileSync("git", ["init", "--quiet", root]);
    const files = folderFilesFrom({
      root: path.join(root, "routes/admin"),
      reads: new RunReads(),
    });
    expect(below(files.directlyIn(path.join(root, "routes")))).toHaveLength(3);
    expect(files.below(path.join(root, ".git"))).toBeNull();
    expect(files.directlyIn(path.join(root, ".."))).toBeNull();
  });

  it("gives null for a folder with too many entries, and notes it", () => {
    const listing = vi.spyOn(fs, "readdirSync").mockReturnValue(
      Array.from({ length: MOST_ENTRIES + 1 }, (_, at) => ({
        name: `${at}.js`,
        isFile: () => true,
        isDirectory: () => false,
      })) as never,
    );
    const folder = path.join(root, "routes");
    expect(asked((files) => files.below(folder))).toEqual({
      given: null,
      noted: [path.join(folder, "**")],
    });
    expect(asked((files) => files.directlyIn(folder)).given).toBeNull();
    listing.mockRestore();
  });
});
