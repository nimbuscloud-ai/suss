import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { handlersNotFound } from "./handlersNotFound.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ManifestFunction, UnitSpec } from "./framework.js";

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-handlers-"));
  fs.mkdirSync(path.join(root, "src/skipped"), { recursive: true });
  fs.mkdirSync(path.join(root, "other"));
  fs.writeFileSync(path.join(root, "src/skipped/late.js"), "");
  fs.writeFileSync(path.join(root, "other/far.js"), "");
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const at = (rel: string): string => path.join(root, rel);

function deployed(
  written: string,
  modules: string[],
  unit: Partial<UnitSpec> = {},
): ManifestFunction {
  return {
    manifest: at("template.yaml"),
    line: 3,
    written,
    modules: modules.map(at),
    units: [{ name: written, kind: "handler", ...unit } as UnitSpec],
  };
}

function summary(name: string, file: string): BehavioralSummary {
  return { identity: { name }, location: { file } } as BehavioralSummary;
}

function missing(
  functions: ManifestFunction[],
  summaries: BehavioralSummary[] = [],
  skipped: string[] = [],
) {
  const match = {
    type: "manifest",
    entries: () => [],
    functions: () => functions,
  };
  return handlersNotFound(
    [{ name: "lambda", patterns: [{ match }] }],
    summaries,
    {
      files: ["src/a.js", "src/b.js"].map(at),
      skipped: new Set(skipped.map(at)),
      extensions: [".js"],
      root,
    },
  );
}

describe("the deployed functions a run has no summary for", () => {
  it("doesn't ask anything of a pack without a manifest", () => {
    const run = {
      files: [],
      skipped: new Set<string>(),
      extensions: [".js"],
      root: undefined,
    };

    expect(
      handlersNotFound(
        [
          {
            name: "express",
            patterns: [
              { match: { type: "namedExport" } },
              { match: { type: "manifest" } },
            ],
          },
        ],
        [],
        run,
      ),
    ).toEqual([]);
  });

  it("finds a function by its unit, in its own file or in one that passes it on", () => {
    const functions = [
      deployed("a.run", ["src/a"]),
      deployed("b.run", ["src/b"]),
    ];

    expect(
      missing(functions, [
        summary("a.run", "src/a.js"),
        summary("b.run", "src/shared.js"),
      ]),
    ).toEqual([]);
  });

  it("doesn't count a unit of the same name in another function's file", () => {
    const functions = [deployed("run", ["src/a"]), deployed("run", ["src/b"])];

    expect(
      missing(functions, [summary("run", "src/a.js")]).map((one) => one.file),
    ).toEqual([at("src/b.js")]);
  });

  it("says why each one is missing, with the sides it would be", () => {
    const found = missing([
      deployed("a.gone", ["src/a"], {
        routeInfo: { method: "GET", path: "/a" },
      }),
      deployed("a.any", ["src/a"], { routeInfo: { method: null, path: null } }),
      deployed("late.run", ["src/skipped/late"], {
        channelInfo: { messageBus: "aws_sqs", channel: "jobs" },
      }),
      deployed("dist.run", ["dist/a"], {
        resolverInfo: { typeName: "Query", fieldName: "a" },
      }),
      { ...deployed("dist.more", ["dist/b"]), line: undefined },
    ] as ManifestFunction[]);

    expect(
      found.map(({ written, line, reason, file, sides }) => ({
        written,
        line,
        reason,
        file: file === undefined ? null : path.relative(root, file),
        sides,
      })),
    ).toEqual([
      {
        written: "a.gone",
        line: 3,
        reason: "noFunction",
        file: "src/a.js",
        sides: [
          {
            semantics: "rest",
            role: "provider",
            request: { methods: ["GET"], path: "/a" },
          },
        ],
      },
      {
        written: "a.any",
        line: 3,
        reason: "noFunction",
        file: "src/a.js",
        sides: [{ semantics: "rest", role: "provider", request: {} }],
      },
      {
        written: "late.run",
        line: 3,
        reason: "notRead",
        file: "src/skipped/late.js",
        sides: [
          { semantics: "message-bus", role: "consumer", system: "aws_sqs" },
        ],
      },
      {
        written: "dist.run",
        line: 3,
        reason: "noFile",
        file: null,
        sides: [{ semantics: "graphql-resolver", role: "provider" }],
      },
      {
        written: "dist.more",
        line: undefined,
        reason: "noFile",
        file: null,
        sides: [{ semantics: "unit-invocation", role: "provider" }],
      },
    ]);
  });

  it("leaves out a file the run reports by itself, and one outside the folder it read", () => {
    expect(
      missing(
        [deployed("a.run", ["src/a"]), deployed("far.run", ["other/far"])],
        [],
        ["src/a.js"],
      ),
    ).toEqual([]);
  });
});
