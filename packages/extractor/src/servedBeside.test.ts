import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  functionCallBinding,
  readHttpMetadata,
  readServedBesideMetadata,
  restBinding,
  withHttpMetadata,
} from "@suss/behavioral-ir";

import { RunReads } from "./runReads.js";
import { stampServedBeside, staticDirectoryEntries } from "./servedBeside.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  HttpMetadata,
} from "@suss/behavioral-ir";
import type { OtherMethods } from "./framework.js";

function unit(
  kind: BehavioralSummary["kind"],
  binding: BoundaryBinding,
): BehavioralSummary {
  return {
    kind,
    location: { file: "app.ts", range: { start: 1, end: 2 }, exportName: null },
    identity: { name: kind, exportPath: null, boundaryBinding: binding },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

const route = (recognition: string, method = "GET") =>
  unit(
    "handler",
    restBinding({ transport: "http", recognition, method, path: "/orders" }),
  );

describe("a pack's statement of what serves requests beside its routes", () => {
  it("goes on each unit the pack recognized that serves a boundary, and nowhere else", () => {
    const own = route("shop-framework");
    const other = route("other-framework");
    const call = unit(
      "client",
      restBinding({
        transport: "http",
        recognition: "shop-framework",
        method: "GET",
        path: "/orders",
      }),
    );
    const helper = unit(
      "library",
      functionCallBinding({ transport: "in-process", recognition: "other" }),
    );
    const entries = [
      { by: "rewrite" as const, path: "/old/{path*}", file: "a.ts", line: 2 },
    ];

    stampServedBeside([own, other, call, helper], "shop-framework", entries);

    expect(readServedBesideMetadata(own)).toEqual({
      pack: "shop-framework",
      entries,
    });
    expect(readServedBesideMetadata(other)).toBeUndefined();
    expect(readServedBesideMetadata(call)).toBeUndefined();
    expect(readServedBesideMetadata(helper)).toBeUndefined();
  });
});

describe("the methods that get a response at a route's path beside its own", () => {
  const every = { library: "shop-framework", versions: ">=1.0.0" };
  const methodsFor = (
    method: string,
    otherMethods: OtherMethods,
  ): HttpMetadata | undefined => {
    const one = route("shop-framework", method);
    stampServedBeside([one], "shop-framework", [], otherMethods);
    return readHttpMetadata(one);
  };

  it("adds HEAD to a GET route alone, and OPTIONS to each route without it", () => {
    const both = { headOnGet: every, optionsOnRoutes: every };

    expect(methodsFor("GET", both)).toEqual({
      alsoServes: ["HEAD"],
      answeredFor: ["OPTIONS"],
    });
    expect(methodsFor("POST", both)).toEqual({ answeredFor: ["OPTIONS"] });
    expect(methodsFor("OPTIONS", both)).toBeUndefined();
    expect(methodsFor("*", both)).toBeUndefined();
    expect(methodsFor("GET", { headOnGet: every })).toEqual({
      alsoServes: ["HEAD"],
    });
    expect(methodsFor("GET", {})).toBeUndefined();
  });

  it("keeps what the route's http metadata already says", () => {
    const one = route("shop-framework");
    one.metadata = withHttpMetadata(undefined, { pathUncertain: true });
    stampServedBeside([one], "shop-framework", [], { headOnGet: every });

    expect(readHttpMetadata(one)).toEqual({
      pathUncertain: true,
      alsoServes: ["HEAD"],
    });
  });

  it("adds them to a route the pack found without reading it, and to nothing else beside the routes", () => {
    const one = route("shop-framework");
    const at = { file: "app.ts", line: 3 };
    stampServedBeside(
      [one],
      "shop-framework",
      [
        { by: "unread", path: "/feed", methods: ["GET", "POST"], ...at },
        { by: "unread", path: "/any", ...at },
        { by: "static", path: "/logo.png", methods: ["GET"], ...at },
      ],
      { headOnGet: every, optionsOnRoutes: every },
    );

    expect(
      readServedBesideMetadata(one)?.entries.map((entry) => entry.methods),
    ).toEqual([["GET", "POST", "HEAD", "OPTIONS"], undefined, ["GET"]]);
  });
});

describe("the files a static directory serves", () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-static-"));
    fs.mkdirSync(path.join(root, "public", "Images"), { recursive: true });
    fs.writeFileSync(path.join(root, "public", "Robots.txt"), "");
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("lists a file at its own path and a directory as every path under it, for GET", () => {
    const reads = new RunReads();
    const entries = staticDirectoryEntries(root, ["public", "missing"], reads);

    expect(entries.map((entry) => [entry.path, entry.methods]).sort()).toEqual([
      ["/images/{rest*}", ["GET", "HEAD"]],
      ["/robots.txt", ["GET", "HEAD"]],
    ]);
    expect([...reads.listings.keys()]).toEqual([
      path.join(root, "public", "*"),
      path.join(root, "missing", "*"),
    ]);
  });
});
