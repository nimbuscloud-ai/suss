import { describe, expect, it } from "vitest";

import {
  createDependencySink,
  recordFileDependency,
  recordHookThrow,
  withDependencySink,
} from "./depTracking.js";
import { askedOnce, createAnswersPerRun, readOnce } from "./readOnce.js";

/** What one file is recorded as depending on after it asks. */
function recordedFor(ask: () => unknown): {
  files: string[];
  hookThrew: boolean;
} {
  const sink = createDependencySink();
  withDependencySink(sink, ask);
  return { files: [...sink.files], hookThrew: sink.hookThrew === true };
}

describe("readOnce", () => {
  it("works the answer out once and records its files for everybody who asks", () => {
    let runs = 0;
    const answer = readOnce(() => {
      runs++;
      recordFileDependency("/p/codes.ts");
      recordFileDependency("/p/ok.ts");
      return runs;
    });

    const asked = [1, 2, 3].map(() => recordedFor(() => answer()));

    expect(runs).toBe(1);
    expect(asked).toEqual(
      Array.from({ length: 3 }, () => ({
        files: ["/p/codes.ts", "/p/ok.ts"],
        hookThrew: false,
      })),
    );
  });

  it("records the files of one answer that another answer used", () => {
    const code = readOnce(() => recordFileDependency("/p/ok.ts"));
    const route = readOnce(() => {
      recordFileDependency("/p/codes.ts");
      code();
    });

    recordedFor(code);
    recordedFor(route);

    expect(recordedFor(route).files).toEqual(["/p/codes.ts", "/p/ok.ts"]);
  });

  it("tells everybody who asks that a hook threw", () => {
    const answer = readOnce(() => recordHookThrow());
    expect(recordedFor(answer).hookThrew).toBe(true);
    expect(recordedFor(answer)).toEqual({ files: [], hookThrew: true });
  });

  it("asks again after the question threw", () => {
    let runs = 0;
    const answer = readOnce(() => {
      runs++;
      if (runs === 1) {
        throw new Error("no such file");
      }
      return "found";
    });
    expect(() => answer()).toThrow("no such file");
    expect(answer()).toBe("found");
  });
});

describe("askedOnce", () => {
  it("keeps one answer for each key", () => {
    const answers = new Map<string, () => string>();
    const ask = (key: string) =>
      askedOnce(answers, key, () => {
        recordFileDependency(`/p/${key}.ts`);
        return key.toUpperCase();
      });

    expect([ask("ok"), ask("root"), ask("ok")]).toEqual(["OK", "ROOT", "OK"]);
    expect(recordedFor(() => ask("ok")).files).toEqual(["/p/ok.ts"]);
    expect(answers.size).toBe(2);
  });
});

describe("createAnswersPerRun", () => {
  it("asks again for another store", () => {
    const answers = createAnswersPerRun<object, number>();
    const [store, next, key] = [{}, {}, {}];
    let runs = 0;
    const ask = (of: object) => answers.of(of, key, () => ++runs);

    expect([ask(store), ask(store), ask(next), ask(store)]).toEqual([
      1, 1, 2, 1,
    ]);
  });
});
