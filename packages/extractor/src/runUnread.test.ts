import { describe, expect, it } from "vitest";

import { createPackTallies } from "./extractionReport.js";
import { filesToReadAgain, NOTHING_UNREAD, runUnreadOf } from "./runUnread.js";

import type { PackTally } from "./extractionReport.js";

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
  it("says nothing for a run that read everything", () => {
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

  it("lists the files and helpers it is given once each, in order", () => {
    const unread = runUnreadOf({
      tallies: new Map(),
      filesWithUnreadableExports: ["/app/z.ts", "/app/a.ts", "/app/z.ts"],
      helpersUnmatched: [
        { pack: "express", helper: "registerCrud" },
        { pack: "express", helper: "registerAdmin" },
      ],
    });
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

describe("filesToReadAgain", () => {
  it("has the files a hook threw on and the files whose exports did not read", () => {
    expect(
      filesToReadAgain({
        filesWithUnreadableExports: ["/app/barrel.ts"],
        failures: [
          {
            pack: "express",
            hook: "discovery",
            file: "/app/a.ts",
            message: "x",
          },
        ],
        helpersUnmatched: [{ pack: "express", helper: "registerCrud" }],
      }),
    ).toEqual(new Set(["/app/barrel.ts", "/app/a.ts"]));
  });
});
