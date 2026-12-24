import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import {
  createVersionReader,
  majorOf,
  runsOneOf,
  yamlCatalogEntry,
} from "./declaredVersion.js";
import { createDependencySink, withDependencySink } from "./depTracking.js";
import { runReadsOf } from "./runReads.js";

function projectWith(files: Record<string, string>) {
  const project = createTestProject();
  for (const [filePath, text] of Object.entries(files)) {
    project.getFileSystem().writeFileSync(filePath, text);
  }
  return project;
}

const readerOver = (files: Record<string, string>) =>
  createVersionReader(projectWith(files));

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

  it("reads a flow mapping, an anchor and a value folded over two lines", () => {
    const written = [
      "catalog: { express: ^4.21.0, zod: 3.10 }",
      "catalogs:",
      "  base: &base",
      "    express: >-",
      "      ^5.1.0",
      "  server: *base",
      "  worker:",
      "    <<: *base",
      "    zod: ^3.23.0",
    ].join("\n");
    expect(yamlCatalogEntry(written, "default", "express")).toBe("^4.21.0");
    expect(yamlCatalogEntry(written, "default", "zod")).toBe("3.10");
    expect(yamlCatalogEntry(written, "server", "express")).toBe("^5.1.0");
    expect(yamlCatalogEntry(written, "worker", "express")).toBe("^5.1.0");
  });

  it("reads nothing from a file that doesn't parse", () => {
    expect(
      yamlCatalogEntry("catalog: [express", "default", "express"),
    ).toBeUndefined();
  });
});

describe("runsOneOf", () => {
  const listed = (range: string) => ({
    range,
    major: majorOf(range),
    packageDir: "/repo",
  });

  it.each([
    ["^11.0.0", "yes"],
    ["11.2.15", "yes"],
    ["^10.4.0 || ^11.0.0", "yes"],
    ["12.0.0-next.1", "yes"],
    ["npm:@nestjs/common@^11.0.0", "yes"],
    ["^7.6.0", "no"],
    ["^13.0.0", "no"],
    [">=7", "unknown"],
    ["*", "unknown"],
    ["", "unknown"],
    ["latest", "unknown"],
    ["workspace:*", "unknown"],
    ["catalog:nest", "unknown"],
  ])("says for %s whether every version is from 8 to 12: %s", (range, runs) => {
    expect(runsOneOf(listed(range), ">=8.0.0 <13.0.0")).toBe(runs);
  });

  it("doesn't know for a package nothing lists", () => {
    expect(runsOneOf(null, ">=8.0.0 <13.0.0")).toBe("unknown");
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
      packageDir: "/repo",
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
      packageDir: "/repo/api",
    });
  });

  it("looks a named catalog range up in a Bun workspace's package.json, and records every place it looked", () => {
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
    const sink = createDependencySink();
    const declared = withDependencySink(sink, () =>
      versionOf("/repo/api", "express"),
    );
    expect(declared?.major).toBe(5);
    // The files that aren't there are recorded too, since adding one changes the answer.
    expect([...sink.files]).toEqual([
      "/repo/api/package.json",
      "/repo/api/pnpm-workspace.yaml",
      "/repo/api/.yarnrc.yml",
      "/repo/pnpm-workspace.yaml",
      "/repo/.yarnrc.yml",
      "/repo/package.json",
    ]);
  });

  it("keeps every place it looked among the run's own reads while no summary is being built", () => {
    const project = projectWith({
      "/shop/package.json": manifest({ dependencies: { express: "^5.0.0" } }),
    });
    createVersionReader(project)("/shop/api/src", "express");
    const read = [...runReadsOf(project).files];
    // The other tests share this project, and what they read with it.
    expect(read.filter((file) => file.startsWith("/shop/"))).toEqual([
      "/shop/api/src/package.json",
      "/shop/api/package.json",
      "/shop/package.json",
    ]);
  });

  it("gives null where nothing up from the directory lists the package", () => {
    const versionOf = readerOver({
      "/repo/package.json": manifest({ dependencies: { zod: "^3.0.0" } }),
    });
    expect(versionOf("/repo/src", "express")).toBeNull();
  });
});
