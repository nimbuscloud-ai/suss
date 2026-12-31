import { describe, expect, it } from "vitest";

import {
  canRun,
  linesSeenIn,
  MAX_INTERPRETER_CRASHES,
  type NameLanguage,
  randomNameProgram,
} from "./nameProgram.js";
import { pythonNames } from "./pythonNames.js";

/**
 * Fake interpreter runner executed by `process.execPath`. Each source file is a
 * JSON spec:
 * - `{ signal: "SIGABRT" | "SIGKILL" | "SIGTERM", stderr?: string }`
 * - `{ exitCode: number, stderr?: string }`
 * - `{ rawStdout: string }` (exits 0 with unreadable stdout)
 * - `{ seen?: Record<string, number[]>, strange?: string }`
 */
const FAKE_RUNNER = `
import fs from "node:fs";
import path from "node:path";

const [folder, , batchPath] = process.argv.slice(2);
const files = fs.readFileSync(batchPath, "utf8").trim().split("\\n").filter(Boolean);
const seen = {};
const strange = {};
for (const file of files) {
  const spec = JSON.parse(fs.readFileSync(path.join(folder, file), "utf8"));
  if (spec.stderr) {
    process.stderr.write(spec.stderr + "\\n");
  }
  if (spec.signal) {
    process.kill(process.pid, spec.signal);
  }
  if (spec.exitCode !== undefined) {
    process.exit(spec.exitCode);
  }
  if (spec.rawStdout !== undefined) {
    process.stdout.write(spec.rawStdout + "\\n");
    process.exit(0);
  }
  if (spec.strange) {
    const [count, first] = strange[spec.strange] ?? [0, file];
    strange[spec.strange] = [count + 1, first];
  }
  if (spec.seen) {
    seen[file] = spec.seen;
  }
}
process.stdout.write(JSON.stringify({ seen, strange }) + "\\n");
`;

const fakeLanguage: NameLanguage = {
  extension: "mjs",
  indent: "  ",
  makers: [],
  frame: () => {},
  fixed: [],
  runner: FAKE_RUNNER,
  command: process.execPath,
};

describe("linesSeenIn crash isolation", () => {
  it("isolates a single program that crashes the interpreter with a signal and keeps the others", () => {
    const sources = [
      JSON.stringify({ seen: { "2 a": [1] } }),
      JSON.stringify({ seen: { "3 b": [2] } }),
      JSON.stringify({
        signal: "SIGABRT",
        stderr: "[BUG] Stack consistency error",
      }),
      JSON.stringify({ seen: { "4 c": [1, 3] } }),
      JSON.stringify({ seen: { "5 a": [4] } }),
    ];

    const { seen, strange, crashed } = linesSeenIn(sources, 10, fakeLanguage);

    expect(crashed).toHaveLength(1);
    expect(crashed[0]?.index).toBe(2);
    expect(crashed[0]?.detail).toContain("signal SIGABRT");
    expect(crashed[0]?.detail).toContain("[BUG] Stack consistency error");
    expect(strange).toEqual({});
    expect(seen[0]?.get("2 a")).toEqual(new Set([1]));
    expect(seen[1]?.get("3 b")).toEqual(new Set([2]));
    expect(seen[2]?.size).toBe(0);
    expect(seen[3]?.get("4 c")).toEqual(new Set([1, 3]));
    expect(seen[4]?.get("5 a")).toEqual(new Set([4]));
  });

  it("isolates multiple signal crashes and merges strange errors across split halves", () => {
    const sources = [
      JSON.stringify({ seen: { "2 a": [1] }, strange: "WeirdError" }),
      JSON.stringify({ signal: "SIGABRT", stderr: "crash one" }),
      JSON.stringify({ seen: { "3 a": [2] } }),
      JSON.stringify({ seen: { "4 a": [3] }, strange: "WeirdError" }),
      JSON.stringify({ signal: "SIGABRT", stderr: "crash two" }),
      JSON.stringify({ seen: { "5 a": [4] } }),
    ];

    const { seen, strange, crashed } = linesSeenIn(sources, 10, fakeLanguage);

    expect(crashed.map((one) => one.index)).toEqual([1, 4]);
    expect(strange).toEqual({ WeirdError: [2, "p0.mjs"] });
    expect(seen[0]?.get("2 a")).toEqual(new Set([1]));
    expect(seen[2]?.get("3 a")).toEqual(new Set([2]));
    expect(seen[3]?.get("4 a")).toEqual(new Set([3]));
    expect(seen[5]?.get("5 a")).toEqual(new Set([4]));
  });

  it("stops bisecting once signal crashes exceed the allowed limit", () => {
    const sources = Array.from({ length: 16 }, () =>
      JSON.stringify({ signal: "SIGABRT", stderr: "fatal interpreter bug" }),
    );

    const { crashed } = linesSeenIn(sources, 10, fakeLanguage, {
      maxCrashes: MAX_INTERPRETER_CRASHES,
    });

    expect(crashed.length).toBe(MAX_INTERPRETER_CRASHES + 1);
  });

  it("throws with the program title on an ordinary non-zero exit code", () => {
    const sources = [
      JSON.stringify({ seen: { "2 a": [1] } }),
      JSON.stringify({
        exitCode: 1,
        stderr: 'File "p1.mjs", line 1\nSyntaxError: invalid syntax',
      }),
      JSON.stringify({ seen: { "3 b": [2] } }),
    ];

    expect(() =>
      linesSeenIn(sources, 10, fakeLanguage, {
        titleOf: (i) => `program ${500 + i}`,
      }),
    ).toThrow(/program 501.*exit 1.*SyntaxError/);
  });

  it("throws with the program title when the runner prints unreadable output", () => {
    const sources = [JSON.stringify({ rawStdout: "not valid json" })];

    expect(() =>
      linesSeenIn(sources, 10, fakeLanguage, {
        titleOf: (i) => `program ${600 + i}`,
      }),
    ).toThrow(/program 600.*invalid JSON/);
  });

  it.each(["SIGKILL", "SIGTERM"] as const)(
    "throws on %s instead of treating it as an interpreter crash",
    (signal) => {
      const sources = [JSON.stringify({ signal })];

      expect(() =>
        linesSeenIn(sources, 10, fakeLanguage, {
          titleOf: (i) => `program ${700 + i}`,
        }),
      ).toThrow(new RegExp(`program 700.*signal ${signal}`));
    },
  );

  const hasPython = canRun(pythonNames.command, [
    "-c",
    "import sys; sys.exit(sys.version_info < (3, 11))",
  ]);

  it.skipIf(!hasPython)(
    "runs the real Python runner through the batch file list",
    () => {
      const sources = [
        randomNameProgram(1, pythonNames),
        randomNameProgram(2, pythonNames),
      ];
      const { seen, strange, crashed } = linesSeenIn(sources, 5, pythonNames);
      expect(crashed).toEqual([]);
      expect(strange).toEqual({});
      expect(seen).toHaveLength(2);
      expect((seen[0]?.size ?? 0) + (seen[1]?.size ?? 0)).toBeGreaterThan(0);
    },
  );
});
