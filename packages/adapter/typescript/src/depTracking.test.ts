import { describe, expect, it } from "vitest";

import {
  createDependencySink,
  recordFileDependency,
  recordHelperMatch,
  recordHookThrow,
  recordMountPrefix,
  recordUnitClaim,
  withDependencySink,
  withReadsNoted,
} from "./depTracking.js";

describe("withDependencySink", () => {
  it("collects what runs inside it and nothing after", () => {
    const sink = createDependencySink();
    withDependencySink(sink, () => {
      recordFileDependency("/p/a.ts");
      recordMountPrefix("/p/a.ts:1-2", "/api");
      recordUnitClaim("/p/a.ts:1-2-handler", "test-pack");
      recordHelperMatch("test-pack", "registerCrud");
    });
    recordFileDependency("/p/after.ts");
    recordHelperMatch("test-pack", "registerAfter");

    expect(sink.helpers).toEqual([
      { pack: "test-pack", helper: "registerCrud" },
    ]);
    expect([...sink.files]).toEqual(["/p/a.ts"]);
    expect(sink.mountPrefixes.get("/p/a.ts:1-2")).toBe("/api");
    expect(sink.claims).toEqual([
      { key: "/p/a.ts:1-2-handler", pack: "test-pack" },
    ]);
  });

  it("restores the outer sink when a nested one finishes", () => {
    const outer = createDependencySink();
    const inner = createDependencySink();
    withDependencySink(outer, () => {
      withDependencySink(inner, () => {
        recordFileDependency("/p/inner.ts");
      });
      recordFileDependency("/p/outer.ts");
    });

    expect([...inner.files]).toEqual(["/p/inner.ts"]);
    expect([...outer.files]).toEqual(["/p/outer.ts"]);
  });

  it("restores the outer sink when the inner function throws", () => {
    const outer = createDependencySink();
    withDependencySink(outer, () => {
      expect(() =>
        withDependencySink(createDependencySink(), () => {
          throw new Error("boom");
        }),
      ).toThrow("boom");
      recordFileDependency("/p/outer.ts");
    });

    expect([...outer.files]).toEqual(["/p/outer.ts"]);
  });

  it("collects a helper matched in work whose files were noted on the way", () => {
    const sink = createDependencySink();
    withDependencySink(sink, () => {
      withReadsNoted(() => recordHelperMatch("test-pack", "registerCrud"));
    });

    expect(sink.helpers).toEqual([
      { pack: "test-pack", helper: "registerCrud" },
    ]);
  });

  it("collects a throw in work whose files were noted on the way", () => {
    const sink = createDependencySink();
    withDependencySink(sink, () => {
      const threw = withReadsNoted(() => recordHookThrow());
      const didNot = withReadsNoted(() => undefined);
      expect(threw.reads.hookThrew).toBe(true);
      expect(didNot.reads.hookThrew).toBe(false);
    });

    expect(sink.hookThrew).toBe(true);
  });

  it("collects what was read, and a throw, in work an error then cut short", () => {
    const sink = createDependencySink();
    withDependencySink(sink, () => {
      expect(() =>
        withReadsNoted(() => {
          recordFileDependency("/p/a.ts");
          recordHookThrow();
          throw new Error("boom");
        }),
      ).toThrow("boom");
      recordFileDependency("/p/after.ts");
    });

    expect(sink.hookThrew).toBe(true);
    expect([...sink.files]).toEqual(["/p/a.ts", "/p/after.ts"]);
  });

  it("notes what work read inside other noted work, each to its own", () => {
    const sink = createDependencySink();
    const { value, reads } = withDependencySink(sink, () =>
      withReadsNoted(() => {
        recordFileDependency("/p/outer.ts");
        return withReadsNoted(() => recordFileDependency("/p/inner.ts"));
      }),
    );

    expect([...value.reads.files()]).toEqual(["/p/inner.ts"]);
    expect([...reads.files()]).toEqual(["/p/outer.ts", "/p/inner.ts"]);
    expect([...sink.files]).toEqual(["/p/outer.ts", "/p/inner.ts"]);
  });

  it("notes what work read with nobody collecting", () => {
    const { reads } = withReadsNoted(() => recordFileDependency("/p/a.ts"));
    expect([...reads.files()]).toEqual(["/p/a.ts"]);
  });

  it("leaves a throw in a nested sink out of the outer one", () => {
    const outer = createDependencySink();
    const inner = createDependencySink();
    withDependencySink(outer, () => {
      withDependencySink(inner, () => recordHookThrow());
    });

    expect(inner.hookThrew).toBe(true);
    expect(outer.hookThrew).toBe(false);
  });

  it("ignores recordings with nobody collecting", () => {
    expect(() => recordFileDependency("/p/x.ts")).not.toThrow();
  });
});
