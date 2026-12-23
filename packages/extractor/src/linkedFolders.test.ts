import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCacheLayer } from "./cache.js";
import { mayBeLink, mayHaveLinkIn, obstacleOnTheWay } from "./linkedFolders.js";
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

it("finds no link in a folder that isn't there", () => {
  expect(mayBeLink(shut)).toBe(false);
  expect(mayHaveLinkIn(shut)).toBe(false);
  expect(obstacleOnTheWay(shut, [".suss", "cache"])).toBeNull();
});
