import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { platformRead, settlePlatforms } from "./platforms.js";

import type { PatternPack, PlatformPatterns } from "@suss/extractor";

const created: string[] = [];

function tempProject(files: Record<string, unknown>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-platform-"));
  created.push(root);
  for (const [rel, manifest] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(manifest));
  }
  return root;
}

afterEach(() => {
  for (const root of created.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function platform(dependency: string): PlatformPatterns {
  return { dependency, terminals: [] };
}

const pack: PatternPack = {
  name: "test",
  languages: ["typescript"],
  protocol: "http",
  discovery: [],
  terminals: [],
  inputMapping: { type: "positionalParams", params: [] },
  platforms: [platform("platform-a"), platform("platform-b")],
};

function settledIn(anchor: string | undefined): PlatformPatterns | undefined {
  const [settled] = settlePlatforms([pack], anchor).frameworks;
  return settled === undefined ? undefined : platformRead(settled);
}

describe("settlePlatforms", () => {
  it("reads the platform the project's package.json lists", () => {
    const root = tempProject({
      "package.json": { dependencies: { "platform-b": "1" } },
    });
    expect(settledIn(root)).toEqual(platform("platform-b"));
  });

  it("goes up to the nearest package.json that lists a platform", () => {
    const root = tempProject({
      "package.json": { devDependencies: { "platform-b": "1" } },
      "apps/api/package.json": { dependencies: { other: "1" } },
    });
    const { manifests } = settlePlatforms([pack], path.join(root, "apps/api"));
    expect(settledIn(path.join(root, "apps/api"))).toEqual(
      platform("platform-b"),
    );
    expect(manifests).toEqual([
      path.join(root, "apps/api/package.json"),
      path.join(root, "package.json"),
    ]);
  });

  it("reads the first platform, unsettled, when package.json lists two", () => {
    const root = tempProject({
      "package.json": {
        dependencies: { "platform-a": "1", "platform-b": "1" },
      },
    });
    expect(settledIn(root)).toEqual({
      ...platform("platform-a"),
      unsettled:
        "package.json lists platform-a and platform-b, so suss couldn't tell which one the app runs on and read the response object as platform-a sends it",
    });
  });

  it("reads the first platform, unsettled, when no package.json lists one", () => {
    expect(settledIn(undefined)).toEqual({
      ...platform("platform-a"),
      unsettled:
        "no package.json at or above the project lists platform-a or platform-b, so suss read the response object as platform-a sends it",
    });
  });

  it("leaves a pack that lists no platforms alone", () => {
    const plain: PatternPack = { ...pack, platforms: [] };
    expect(settlePlatforms([plain], undefined).frameworks[0]).toBe(plain);
  });
});
