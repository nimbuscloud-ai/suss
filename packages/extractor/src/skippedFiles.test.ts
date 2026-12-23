import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  askedAhead,
  FileNotOpened,
  SkippedFiles,
  withoutFailedFiles,
} from "./skippedFiles.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const fails = (): never => {
  throw new TypeError("cannot read this file\nand more");
};

const summaryIn = (file: string): BehavioralSummary => ({
  kind: "handler",
  location: { file, range: { start: 1, end: 2 }, exportName: null },
  identity: { name: "handler", exportPath: null, boundaryBinding: null },
  inputs: [],
  transitions: [],
  gaps: [],
  confidence: { source: "inferred_static", level: "high" },
});

describe("SkippedFiles", () => {
  it("records a file with the first line of its error, and doesn't read it again", async () => {
    const skipped = new SkippedFiles(true);

    expect(skipped.read("/shop/a.py", fails, "nothing")).toBe("nothing");
    expect(skipped.read("/shop/a.py", () => "read", "nothing")).toBe("nothing");
    expect(
      await skipped.readAsync("/shop/a.py", async () => "read", "nothing"),
    ).toBe("nothing");
    expect(skipped.read("/shop/b.py", () => "read", "nothing")).toBe("read");
    expect(skipped.list()).toEqual([
      {
        file: "/shop/a.py",
        cause: "threw",
        message: "cannot read this file",
      },
    ]);
  });

  it("records a file whose work awaits", async () => {
    const skipped = new SkippedFiles(true);

    expect(
      await skipped.readAsync("/shop/a.py", async () => fails(), "nothing"),
    ).toBe("nothing");
    expect(skipped.has("/shop/a.py")).toBe(true);
    expect(await skipped.readAsync("/shop/b.py", async () => "read", "")).toBe(
      "read",
    );
  });

  it("throws the error again when the run can't go on without a file", () => {
    expect(() =>
      new SkippedFiles(false).read("/shop/a.py", fails, "nothing"),
    ).toThrow(TypeError);
  });

  it("says which file it couldn't open, and why, when the run can't go on without it", () => {
    const gone = path.join(import.meta.dirname, "gone.py");

    expect(() =>
      new SkippedFiles(false).read(gone, () => fs.readFileSync(gone), null),
    ).toThrow(
      new FileNotOpened({
        file: gone,
        cause: "notOpened",
        message: "no such file or directory",
      }),
    );
  });

  it("finds nothing in a folder it can't list, and records the folder", () => {
    const notAFolder = import.meta.filename;
    const skipped = new SkippedFiles(true);
    const record = {
      file: notAFolder,
      cause: "notListed" as const,
      message: "not a directory",
    };

    expect(
      skipped.entriesIn(import.meta.dirname).map(({ name }) => name),
    ).toContain("skippedFiles.test.ts");
    expect(skipped.entriesIn(notAFolder)).toEqual([]);
    expect(skipped.list()).toEqual([record]);
    expect(() => new SkippedFiles(false).entriesIn(notAFolder)).toThrow(
      new FileNotOpened(record),
    );
  });

  it("doesn't record a folder git ignores, or one that's gone", () => {
    const repository = path.resolve(import.meta.dirname, "../../..");
    const ignored = path.join(repository, "node_modules", ".package-lock.json");
    const skipped = new SkippedFiles(true);

    expect(fs.existsSync(ignored)).toBe(true);
    expect(skipped.entriesIn(ignored)).toEqual([]);
    expect(skipped.entriesIn(path.join(import.meta.dirname, "gone"))).toEqual(
      [],
    );
    expect(skipped.list()).toEqual([]);
  });

  it("ends the run when the machine has too many files open", () => {
    const tooMany = Object.assign(new Error("EMFILE: too many open files"), {
      errno: -os.constants.errno.EMFILE,
      code: "EMFILE",
    });
    const skipped = new SkippedFiles(true);
    const ended = (file: string) =>
      `suss couldn't open ${file}: too many open files.`;

    expect(() => skipped.add("/shop/a.py", tooMany)).toThrow(
      ended("/shop/a.py"),
    );
    expect(() => skipped.addFolder("/shop/db", tooMany)).toThrow(
      ended("/shop/db"),
    );
    const ignored = path.resolve(import.meta.dirname, "../../../node_modules");
    expect(() => skipped.addFolder(ignored, tooMany)).toThrow(ended(ignored));
    expect(skipped.list()).toEqual([]);
  });

  it("finds the files under a folder, and throws when there is no folder", () => {
    const skipped = new SkippedFiles(true);
    const under = (root: string) =>
      skipped.filesUnder(
        path.join(import.meta.dirname, root),
        ".test.ts",
        new Set(["src"]),
      );

    expect(under(".")).toContain(import.meta.filename);
    expect(under("..")).toEqual([]);
    expect(() => under("gone")).toThrow("no such file or directory");
    expect(() => under("skippedFiles.ts")).toThrow("isn't a folder.");
  });

  it("keeps an error about a folder that isn't the system's", () => {
    const skipped = new SkippedFiles(true);
    skipped.addFolder(import.meta.dirname, "no reason");

    expect(skipped.list()).toEqual([
      { file: import.meta.dirname, cause: "notListed", message: "no reason" },
    ]);
  });

  it("drops every summary of a skipped file", () => {
    const skipped = new SkippedFiles(true);
    skipped.add("/shop/a.py", new Error("no"));

    expect(
      skipped.leftFrom(
        [summaryIn("a.py"), summaryIn("b.py"), summaryIn("a.py")],
        (file) => file.replace("/shop/", ""),
      ),
    ).toEqual([summaryIn("b.py")]);
  });
});

describe("withoutFailedFiles", () => {
  it("starts again without every file that threw before the rules ran, and keeps them on the list", async () => {
    const starts: string[][] = [];

    const skipped = await withoutFailedFiles(true, async (one) => {
      const files = ["a", "b", "c"].filter((file) => !one.has(file));
      starts.push(files);
      for (const file of files) {
        one.read(file, file === "c" ? () => file : fails, "");
      }
      one.startAgainIfAnyThrew();
      one.add("c", new Error("later"));
      return one.list().map(({ file }) => file);
    });

    expect(starts).toEqual([["a", "b", "c"], ["c"]]);
    expect(skipped).toEqual(["a", "b", "c"]);
  });

  it("passes on an error that isn't tied to a file", async () => {
    await expect(withoutFailedFiles(true, async () => fails())).rejects.toThrow(
      "cannot read this file",
    );
  });
});

describe("askedAhead", () => {
  it("leaves an error for the file that asks again", () => {
    expect(askedAhead(() => 1, 0)).toBe(1);
    expect(askedAhead(fails, 0)).toBe(0);
  });
});
