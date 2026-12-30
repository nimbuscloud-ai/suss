import { describe, expect, it } from "vitest";

import { NO_READS, Reads } from "./reads.js";

function readsOf(...parts: (string | Reads)[]): Reads {
  const reads = new Reads();
  for (const part of parts) {
    if (typeof part === "string") {
      reads.file(part);
    } else {
      reads.again(part);
    }
  }
  return reads;
}

const sorted = (reads: Reads): string[] => [...reads.files()].sort();

describe("Reads", () => {
  it("gives each file once, however often and through whatever it was read", () => {
    const code = readsOf("/ok.ts", "/codes.ts", "/ok.ts");
    const route = readsOf("/ok.ts", code, code);

    expect(sorted(readsOf(route, code, "/app.ts"))).toEqual([
      "/app.ts",
      "/codes.ts",
      "/ok.ts",
    ]);
  });

  it("leaves what was kept as it was when it's used", () => {
    const [none, one, two] = [
      readsOf(),
      readsOf("/a.ts"),
      readsOf("/a.ts", "/b.ts"),
    ];
    const user = readsOf(none, one, two, "/user.ts");

    expect(sorted(user)).toEqual(["/a.ts", "/b.ts", "/user.ts"]);
    expect([none, one, two].map(sorted)).toEqual([
      [],
      ["/a.ts"],
      ["/a.ts", "/b.ts"],
    ]);
  });

  it("follows a long chain, as the statements of a long function make", () => {
    let reads = readsOf("/0.ts");
    for (let i = 1; i <= 20_000; i++) {
      reads = readsOf(reads, `/${i}.ts`);
    }

    expect(reads.files().size).toBe(20_001);
  });

  it("passes on that a hook threw, from work that read no file as well", () => {
    const threw = new Reads();
    threw.hookThrow();

    expect(readsOf("/a.ts", readsOf(threw)).hookThrew).toBe(true);
    expect(readsOf("/a.ts", readsOf("/b.ts")).hookThrew).toBe(false);
  });

  it("refuses mutations on NO_READS", () => {
    expect(() => NO_READS.file("/a.ts")).toThrow("NO_READS cannot be modified");
    expect(() => NO_READS.hookThrow()).toThrow("NO_READS cannot be modified");
    expect(() => NO_READS.again(new Reads())).toThrow(
      "NO_READS cannot be modified",
    );
    expect(NO_READS.files().size).toBe(0);
    expect(NO_READS.hookThrew).toBe(false);
  });
});
