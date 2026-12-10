import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import {
  createVersionReader,
  majorOf,
  yamlCatalogEntry,
} from "./declaredVersion.js";

function readerOver(files: Record<string, string>) {
  const host = createTestProject().getFileSystem();
  for (const [filePath, text] of Object.entries(files)) {
    host.writeFileSync(filePath, text);
  }
  return createVersionReader(host);
}

const manifest = (fields: object) => JSON.stringify(fields);

describe("majorOf", () => {
  it.each([
    ["^4.18.2", 4],
    ["~4.21.0", 4],
    ["4.x", 4],
    ["5.1.0", 5],
    ["4.17.0 - 4.21.0", 4],
    ["npm:express@^5.0.0", 5],
  ])("reads %s as major %s", (range, major) => {
    expect(majorOf(range)).toBe(major);
  });

  it.each([
    ">=4",
    "^4 || ^5",
    "*",
    "latest",
    "workspace:*",
    "github:owner/express",
  ])("reads no major from %s", (range) => {
    expect(majorOf(range)).toBeNull();
  });
});

describe("yamlCatalogEntry", () => {
  const yaml = [
    "packages:",
    "  - packages/*",
    "catalog:",
    "  express: 4.22.3",
    "  'zod': '^3.23.0'",
    "catalogs:",
    "  server:",
    '    "express": "^5.1.0" # pinned',
  ].join("\n");

  it("reads the default catalog and a named one", () => {
    expect(yamlCatalogEntry(yaml, "default", "express")).toBe("4.22.3");
    expect(yamlCatalogEntry(yaml, "default", "zod")).toBe("^3.23.0");
    expect(yamlCatalogEntry(yaml, "server", "express")).toBe("^5.1.0");
    expect(yamlCatalogEntry(yaml, "client", "express")).toBeUndefined();
  });
});

describe("createVersionReader", () => {
  it("reads the nearest package.json that lists the package", () => {
    const versionOf = readerOver({
      "/repo/package.json": manifest({
        devDependencies: { express: "^5.1.0" },
      }),
      "/repo/api/package.json": manifest({ dependencies: { zod: "^3.0.0" } }),
    });
    expect(versionOf("/repo/api/src", "express")).toEqual({
      range: "^5.1.0",
      major: 5,
    });
  });

  it("looks a catalog range up in pnpm-workspace.yaml", () => {
    const versionOf = readerOver({
      "/repo/pnpm-workspace.yaml": "catalog:\n  express: 4.22.3\n",
      "/repo/api/package.json": manifest({
        dependencies: { express: "catalog:" },
      }),
    });
    expect(versionOf("/repo/api", "express")).toEqual({
      range: "4.22.3",
      major: 4,
    });
  });

  it("looks a named catalog range up in a Bun workspace's package.json", () => {
    const versionOf = readerOver({
      "/repo/package.json": manifest({
        workspaces: {
          packages: ["api"],
          catalogs: { server: { express: "^5.0.0" } },
        },
      }),
      "/repo/api/package.json": manifest({
        dependencies: { express: "catalog:server" },
      }),
    });
    expect(versionOf("/repo/api", "express")?.major).toBe(5);
  });

  it("gives null where nothing up from the directory lists the package", () => {
    const versionOf = readerOver({
      "/repo/package.json": manifest({ dependencies: { zod: "^3.0.0" } }),
    });
    expect(versionOf("/repo/src", "express")).toBeNull();
  });
});
