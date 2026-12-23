import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  isGone,
  isRefusal,
  machineRanOut,
  systemWordsFor,
} from "./systemErrors.js";

const systemError = (code: "EACCES" | "EMFILE") =>
  Object.assign(new Error(code), { code, errno: -os.constants.errno[code] });

const errorListing = (folder: string): unknown => {
  try {
    fs.readdirSync(folder);
  } catch (error) {
    return error;
  }
  throw new Error(`${folder} can be listed`);
};

describe("what an error from the file system says", () => {
  it.each([
    {
      about: "nothing at the path",
      error: errorListing(path.join(import.meta.dirname, "gone")),
      says: { gone: true, refusal: false, ranOut: false },
      words: "no such file or directory",
    },
    {
      about: "a file that belongs to somebody else",
      error: systemError("EACCES"),
      says: { gone: false, refusal: true, ranOut: false },
      words: "permission denied",
    },
    {
      about: "too many open files",
      error: systemError("EMFILE"),
      says: { gone: false, refusal: false, ranOut: true },
      words: "too many open files",
    },
    {
      about: "a bug in suss",
      error: new TypeError("not a function"),
      says: { gone: false, refusal: false, ranOut: false },
      words: null,
    },
    {
      about: "a thrown value that isn't an error",
      error: undefined,
      says: { gone: false, refusal: false, ranOut: false },
      words: null,
    },
  ])("tells $about from the others", ({ error, says, words }) => {
    expect({
      gone: isGone(error),
      refusal: isRefusal(error),
      ranOut: machineRanOut(error),
    }).toEqual(says);
    expect(systemWordsFor(error)).toBe(words);
  });
});
