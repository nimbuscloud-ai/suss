import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCacheLayer } from "./cache.js";
import {
  linkOutOnTheWayTo,
  mayBeLink,
  mayHaveLinkIn,
  obstacleOnTheWay,
  wouldBeInRepositoryOf,
} from "./linkedFolders.js";
import { NOTHING_UNREAD } from "./runUnread.js";

let work: string;
let shut: string;

beforeEach(() => {
  work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-shut-")));
  shut = path.join(work, "shut");
});

afterEach(() => {
  vi.restoreAllMocks();
  // Node on Linux can't remove a folder it has no permission to list.
  if (fs.lstatSync(shut, { throwIfNoEntry: false })?.isDirectory()) {
    fs.chmodSync(shut, 0o755);
  }
  fs.rmSync(work, { recursive: true, force: true });
});

/** A root user may look into every folder. */
const hasPermissions = process.getuid?.() !== 0;

const SHUT = [
  {
    what: "a file",
    make: () => fs.writeFileSync(shut, ""),
    words: "not a directory",
  },
  {
    what: "a link to itself",
    make: () => fs.symlinkSync(shut, shut),
    words: "too many symbolic links encountered",
  },
  ...(hasPermissions
    ? [
        {
          what: "a folder this user has no access to",
          make: () => fs.mkdirSync(shut, { mode: 0o000 }),
          words: "permission denied",
        },
      ]
    : []),
];

describe.each(SHUT)("where a folder should be there is $what", (one) => {
  beforeEach(one.make);

  it("says so instead of calling something in it a link", () => {
    expect(obstacleOnTheWay(shut, [".suss", "cache"])).toEqual({
      at: shut,
      why: `can't be opened as a folder (${one.words})`,
    });
  });

  it("takes what is in it for a link when that decides what to delete", () => {
    expect(mayBeLink(path.join(shut, "key"))).toBe(true);
    expect(mayHaveLinkIn(shut)).toBe(true);
  });

  it("goes without a cache there", async () => {
    const file = path.join(work, "a.ts");
    fs.writeFileSync(file, "export const a = 1;");
    const input = { files: [file], adapterPacksDigest: "test@1" };
    const cache = createCacheLayer(path.join(shut, "cache"));

    expect((await cache.lookup(input)).kind).toBe("miss");
    expect(await cache.plan(input)).toBeNull();
    await cache.write(input, [], NOTHING_UNREAD);
    expect(fs.readdirSync(work).sort()).toEqual(["a.ts", "shut"]);
  });
});

describe("a machine that ran out of something", () => {
  it.each(["EMFILE", "ENFILE", "ENOMEM", "EAGAIN"] as const)(
    "ends the run with its error: %s",
    (code) => {
      const error = Object.assign(new Error(code), {
        code,
        errno: -os.constants.errno[code],
      });
      const fail = () => {
        throw error;
      };
      const link = path.join(work, ".suss");
      fs.symlinkSync(work, link);

      vi.spyOn(fs, "realpathSync").mockImplementationOnce(fail);
      expect(() => obstacleOnTheWay(work, [".suss"])).toThrow(error);
      vi.spyOn(fs, "lstatSync").mockImplementation(fail);
      expect(() => obstacleOnTheWay(work, [".suss"])).toThrow(error);
      expect(() => mayBeLink(link)).toThrow(error);
      vi.spyOn(fs, "readdirSync").mockImplementation(fail);
      expect(() => mayHaveLinkIn(work)).toThrow(error);
    },
  );
});

describe("the way to a folder outside git", () => {
  it("counts a link out of the folder suss was started in, and no other", () => {
    const started = path.join(work, "started");
    const elsewhere = path.join(work, "elsewhere");
    fs.mkdirSync(path.join(started, "api"), { recursive: true });
    fs.mkdirSync(path.join(elsewhere, "api"), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(started, "out"));
    fs.symlinkSync("api", path.join(started, "in"));
    fs.symlinkSync(elsewhere, path.join(work, "machine"));
    vi.spyOn(process, "cwd").mockReturnValue(started);

    expect(linkOutOnTheWayTo(path.join(started, "out", "api"))).toEqual({
      at: path.join(started, "out"),
      why: "is a link that leads out of the repository",
    });
    for (const folder of [
      started,
      path.join(started, "in"),
      path.join(work, "machine", "api"),
      path.join(started, "not-there", "api"),
    ]) {
      expect(linkOutOnTheWayTo(folder), folder).toBeNull();
    }
  });
});

describe("whether a path would be in the repository", () => {
  it("goes by the nearest folder that is there, and by where links lead", () => {
    const base = path.join(work, "base");
    fs.mkdirSync(path.join(base, "api"), { recursive: true });
    fs.symlinkSync(work, path.join(base, "out"));
    fs.symlinkSync("api", path.join(base, "in"));
    fs.symlinkSync("gone", path.join(base, "nowhere"));

    for (const [file, expected] of [
      [".", true],
      ["api", true],
      ["not-there/api", true],
      ["in/orders.ts", true],
      ["..", false],
      ["../not-there", false],
      ["out", false],
      ["out/not-there", false],
      ["nowhere", false],
    ] as const) {
      const at = path.join(base, file);
      expect(wouldBeInRepositoryOf(base, at), file).toBe(expected);
    }
  });

  it("is false for every path when the run's own folder isn't there", () => {
    expect(wouldBeInRepositoryOf(shut, path.join(shut, "api"))).toBe(false);
  });
});

it("finds no link in a folder that isn't there", () => {
  expect(mayBeLink(shut)).toBe(false);
  expect(mayHaveLinkIn(shut)).toBe(false);
  expect(obstacleOnTheWay(shut, [".suss", "cache"])).toBeNull();
});
