import { beforeEach, describe, expect, it } from "vitest";

import { withReadsNoted } from "./depTracking.js";
import {
  forgetFunctionsUnread,
  functionsUnread,
  noteFunctionUnread,
} from "./readFailure.js";

const TOTAL = {
  file: "/app/src/total.ts",
  line: 3,
  name: "total",
  missing: "calls",
} as const;

describe("noteFunctionUnread", () => {
  beforeEach(() => {
    forgetFunctionsUnread();
  });

  it("lists the function with the first line of the error, and has its reader run again", () => {
    const { reads } = withReadsNoted(() =>
      noteFunctionUnread(TOTAL, new Error("Debug Failure.\nat checker")),
    );

    expect(functionsUnread()).toEqual([
      { ...TOTAL, message: "Debug Failure." },
    ]);
    expect(reads.hookThrew).toBe(true);
  });

  it.each(["EMFILE", "ENOMEM"])(
    "throws %s again, which the machine ran into and the function didn't cause",
    (code) => {
      const error = Object.assign(new Error(code), { code });

      expect(() => noteFunctionUnread(TOTAL, error)).toThrow(error);
      expect(functionsUnread()).toEqual([]);
    },
  );
});
