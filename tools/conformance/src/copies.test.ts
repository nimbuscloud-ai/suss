import path from "node:path";

import { describe, expect, it } from "vitest";

import { planCopies } from "./copies.js";

const APPS = [{ name: "widgets", dir: "/nowhere/widgets" }];

function existing(...languages: string[]): (dir: string) => boolean {
  return (dir) => languages.includes(path.basename(dir));
}

describe("planCopies", () => {
  it("reads a copy that exists and nothing lists as pending", () => {
    expect(planCopies(APPS, ["python"], [], existing("python"))).toEqual([
      {
        app: "widgets",
        language: "python",
        status: "read",
        dir: "/nowhere/widgets/python",
      },
    ]);
  });

  it("fails a language with no copy that pending.json leaves out", () => {
    expect(planCopies(APPS, ["go"], [], existing())).toEqual([
      { app: "widgets", language: "go", status: "missing" },
    ]);
  });

  it("reports a pending copy with its reason instead of reading it", () => {
    const pending = [
      { app: "widgets", language: "go", reason: "No Go adapter yet." },
    ];

    expect(planCopies(APPS, ["go"], pending, existing())).toEqual([
      {
        app: "widgets",
        language: "go",
        status: "pending",
        reason: "No Go adapter yet.",
      },
    ]);
  });

  it("fails a copy that exists while pending.json still lists it", () => {
    const pending = [
      { app: "widgets", language: "go", reason: "No Go adapter yet." },
    ];

    expect(planCopies(APPS, ["go"], pending, existing("go"))).toEqual([
      {
        app: "widgets",
        language: "go",
        status: "stillPending",
        dir: "/nowhere/widgets/go",
      },
    ]);
  });

  it("fails a pending entry for an app or language the suite does not have", () => {
    const pending = [
      { app: "gadgets", language: "go", reason: "No such app." },
      { app: "widgets", language: "zig", reason: "No such language." },
    ];

    expect(
      planCopies(APPS, ["go"], pending, existing("go")).filter(
        (plan) => plan.status === "unknownPending",
      ),
    ).toEqual([
      { ...pending[0], status: "unknownPending" },
      { ...pending[1], status: "unknownPending" },
    ]);
  });
});
