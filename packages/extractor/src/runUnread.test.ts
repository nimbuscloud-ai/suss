import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPackTallies } from "./extractionReport.js";
import {
  NOTHING_UNREAD,
  runUnreadOf,
  skippedFile,
  unreadFunction,
  withFoldersSkipped,
} from "./runUnread.js";

import type { PackTally } from "./extractionReport.js";

describe("skippedFile", () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-skipped-"));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const errorReading = (file: string): unknown => {
    try {
      fs.readFileSync(file);
    } catch (error) {
      return error;
    }
    throw new Error(`${file} can be read`);
  };

  it("has the first line of an error suss threw", () => {
    const error = new TypeError("cannot read this\nand more");

    expect(skippedFile("/shop/a.py", error)).toEqual({
      file: "/shop/a.py",
      cause: "threw",
      message: "cannot read this",
    });
    expect(skippedFile("/shop/a.py", "out of stack")).toEqual({
      file: "/shop/a.py",
      cause: "threw",
      message: "out of stack",
    });
    expect(skippedFile("/shop/a.py", undefined).cause).toBe("threw");
  });

  it("has the system's words for a file it can't open", () => {
    const gone = path.join(dir, "gone.py");

    expect(skippedFile(gone, errorReading(gone))).toEqual({
      file: gone,
      cause: "notOpened",
      message: "no such file or directory",
    });
    // Reading a folder fails without a path on the error.
    expect(skippedFile(dir, errorReading(dir))).toEqual({
      file: dir,
      cause: "notOpened",
      message: "illegal operation on a directory",
    });
  });

  it("counts a system error about another file as suss's own", () => {
    const { cause } = skippedFile(
      path.join(dir, "a.py"),
      errorReading(path.join(dir, "gone.py")),
    );

    expect(cause).toBe("threw");
  });
});

describe("unreadFunction", () => {
  const at = {
    file: "/shop/app.py",
    line: 3,
    name: "start",
    missing: "calls",
  } as const;

  it("has the first line of the error", () => {
    expect(unreadFunction(at, new RangeError("too deep\n at start"))).toEqual({
      ...at,
      message: "too deep",
    });
  });

  it("throws an error about the machine again", () => {
    const error = Object.assign(new Error("too many open files"), {
      code: "EMFILE",
    });
    expect(() => unreadFunction(at, error)).toThrow(error);
  });
});

describe("withFoldersSkipped", () => {
  it("lists the folders before the files the run skipped", () => {
    const file = {
      file: "/shop/a.py",
      cause: "threw",
      message: "boom",
    } as const;
    const folder = {
      file: "/shop/db",
      cause: "notListed",
      message: "permission denied",
    } as const;
    const unread = { ...NOTHING_UNREAD, filesSkipped: [file] };

    expect(withFoldersSkipped(unread, [folder]).filesSkipped).toEqual([
      folder,
      file,
    ]);
    expect(withFoldersSkipped(unread, [])).toBe(unread);
  });
});

function talliesOf(
  failures: Record<string, PackTally["failures"]>,
): Map<string, PackTally> {
  const tallies = createPackTallies(
    Object.keys(failures).map((name) => ({ name })),
  );
  for (const [pack, list] of Object.entries(failures)) {
    tallies.get(pack)?.failures.push(...list);
  }
  return tallies;
}

describe("runUnreadOf", () => {
  it("gives empty lists for a run that read everything", () => {
    expect(runUnreadOf({ tallies: talliesOf({ express: [] }) })).toEqual(
      NOTHING_UNREAD,
    );
  });

  it("lists each pack's failures once, in file and line order", () => {
    const at = { hook: "invocationRecognizers", message: "boom" };
    expect(
      runUnreadOf({
        tallies: talliesOf({
          express: [
            { ...at, file: "/app/b.ts", line: 12 },
            { ...at, file: "/app/b.ts", line: 9 },
            { ...at, file: "/app/b.ts", line: 12 },
          ],
          axios: [{ hook: "discovery", file: "/app/a.ts", message: "boom" }],
        }),
      }).failures,
    ).toEqual([
      { pack: "axios", hook: "discovery", file: "/app/a.ts", message: "boom" },
      { pack: "express", ...at, file: "/app/b.ts", line: 9 },
      { pack: "express", ...at, file: "/app/b.ts", line: 12 },
    ]);
  });

  it("lists a function once, in file and line order, and leaves out the calls of one whose body wasn't read", () => {
    const at = { file: "/app/b.ts", message: "boom" };
    const total = { ...at, line: 12, name: "total" };
    const refund = { ...at, line: 9, name: "refund" };

    expect(
      runUnreadOf({
        tallies: talliesOf({}),
        functionsUnread: [
          { ...total, missing: "calls" },
          { ...total, missing: "body" },
          { ...total, missing: "body" },
          { ...refund, missing: "calls" },
        ],
      }).functionsUnread,
    ).toEqual([
      { ...refund, missing: "calls" },
      { ...total, missing: "body" },
    ]);
  });

  it("keeps two failures at one line that say different things", () => {
    const at = { hook: "discovery", file: "/app/a.ts" };
    expect(
      runUnreadOf({
        tallies: talliesOf({
          express: [
            { ...at, message: "one" },
            { ...at, message: "two" },
          ],
        }),
      }).failures.map((failure) => failure.message),
    ).toEqual(["one", "two"]);
  });

  it("lists the files, helpers and deployed functions it is given once each, in order", () => {
    const missing = (written: string, line?: number) => ({
      pack: "aws-lambda",
      manifest: "/app/template.yaml",
      ...(line === undefined ? {} : { line }),
      written,
      reason: "noFile" as const,
      sides: [],
    });
    const unread = runUnreadOf({
      tallies: new Map(),
      filesSkipped: [
        { file: "/app/z.ts", cause: "threw", message: "boom" },
        { file: "/app/a.ts", cause: "threw", message: "bang" },
      ],
      filesWithUnreadableExports: ["/app/z.ts", "/app/a.ts", "/app/z.ts"],
      helpersUnmatched: [
        { pack: "express", helper: "registerCrud" },
        { pack: "express", helper: "registerAdmin" },
      ],
      handlersNotFound: [
        missing("b.handler", 12),
        missing("a.handler", 3),
        missing("a.handler", 3),
        missing("c.handler"),
      ],
      manifestsUnread: [
        {
          manifest: "/app/packages/b/package.json",
          reason:
            'suss found no source file for the "./b" entry ("./dist/b.js")',
        },
        {
          manifest: "/app/packages/a/package.json",
          reason:
            'suss found no source file for the "./a" entry ("./dist/a.js")',
        },
        {
          manifest: "/app/packages/a/package.json",
          reason:
            'suss found no source file for the "./a" entry ("./dist/a.js")',
        },
      ],
    });
    expect(unread.handlersNotFound).toEqual([
      missing("c.handler"),
      missing("a.handler", 3),
      missing("b.handler", 12),
    ]);
    expect(unread.manifestsUnread).toEqual([
      {
        manifest: "/app/packages/a/package.json",
        reason: 'suss found no source file for the "./a" entry ("./dist/a.js")',
      },
      {
        manifest: "/app/packages/b/package.json",
        reason: 'suss found no source file for the "./b" entry ("./dist/b.js")',
      },
    ]);
    expect(unread.filesSkipped).toEqual([
      { file: "/app/a.ts", cause: "threw", message: "bang" },
      { file: "/app/z.ts", cause: "threw", message: "boom" },
    ]);
    expect(unread.filesWithUnreadableExports).toEqual([
      "/app/a.ts",
      "/app/z.ts",
    ]);
    expect(unread.helpersUnmatched).toEqual([
      { pack: "express", helper: "registerAdmin" },
      { pack: "express", helper: "registerCrud" },
    ]);
  });
});
