import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { routePathFromFile, routingDirectoryOf } from "./filenameRoute.js";

import type { BindingExtraction } from "@suss/extractor";

type Convention = Extract<BindingExtraction["path"], { type: "fromFilename" }>;

const nextApp: Convention = {
  type: "fromFilename",
  root: "app",
  dropBasenames: ["route", "page"],
  dynamic: "brackets",
  dropParenthesized: true,
};

const nextPages: Convention = {
  type: "fromFilename",
  root: "pages",
  dropBasenames: ["index"],
  dynamic: "brackets",
};

const remixFlat: Convention = {
  type: "fromFilename",
  root: "app/routes",
  dropBasenames: ["_index", "route"],
  dynamic: "dollarPrefix",
  flat: true,
};

describe("routePathFromFile: Next.js app directory", () => {
  it("reads the directories below the root as the path", () => {
    expect(routePathFromFile("/src/app/api/orders/route.ts", nextApp)).toBe(
      "/api/orders",
    );
  });

  it("turns a bracketed directory into a placeholder", () => {
    expect(
      routePathFromFile("/src/app/api/orders/[id]/route.ts", nextApp),
    ).toBe("/api/orders/{id}");
  });

  it("drops a directory that only groups files", () => {
    expect(routePathFromFile("/src/app/(shop)/orders/page.tsx", nextApp)).toBe(
      "/orders",
    );
  });

  it("reads the root itself as the site root", () => {
    expect(routePathFromFile("/src/app/page.tsx", nextApp)).toBe("/");
  });

  it("reads a catch-all as one or more segments", () => {
    expect(routePathFromFile("/src/app/docs/[...slug]/page.tsx", nextApp)).toBe(
      "/docs/{slug+}",
    );
  });

  it("reads an optional catch-all as any number of segments", () => {
    expect(
      routePathFromFile("/src/app/docs/[[...slug]]/page.tsx", nextApp),
    ).toBe("/docs/{slug*}");
  });

  it("keeps a route segment that happens to be named like the root", () => {
    // Taking the last match here would give "/", which then pairs
    // with whatever calls the site root.
    expect(routePathFromFile("/src/app/api/app/route.ts", nextApp)).toBe(
      "/api/app",
    );
  });

  it("keeps a directory named like the filename it looks for", () => {
    expect(routePathFromFile("/src/app/api/page/route.ts", nextApp)).toBe(
      "/api/page",
    );
  });

  it("drops a slot, which renders alongside a route without being one", () => {
    expect(routePathFromFile("/src/app/@modal/photo/route.ts", nextApp)).toBe(
      "/photo",
    );
  });

  it("drops a directory Next keeps out of routing", () => {
    expect(routePathFromFile("/src/app/_lib/thing/route.ts", nextApp)).toBe(
      "/thing",
    );
  });

  it("resolves the outermost root, which a monorepo app directory is", () => {
    expect(
      routePathFromFile("/repo/apps/web/app/api/ping/route.ts", nextApp),
    ).toBe("/api/ping");
  });

  it("returns null for a file outside the root", () => {
    expect(routePathFromFile("/src/lib/db.ts", nextApp)).toBeNull();
  });

  it("returns null when the root is the last thing in the path", () => {
    // A directory named `app` with the file itself missing means there
    // is no route here, only the place routes would go.
    expect(routePathFromFile("/src/app", nextApp)).toBeNull();
  });

  it("ignores an empty segment a doubled separator leaves behind", () => {
    expect(routePathFromFile("/src/app//orders//page.tsx", nextApp)).toBe(
      "/orders",
    );
  });
});

describe("routePathFromFile: a folder above the root with the same name", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-filename-route-")),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function packageIn(...names: string[]): void {
    const at = path.join(dir, ...names);
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, "package.json"), "{}");
  }

  it("isn't the root when the project is in it", () => {
    packageIn("app");
    const project = path.join(dir, "app");
    const served = (file: string) =>
      routePathFromFile(path.join(project, file), nextApp, project);

    expect(served("app/api/orders/route.ts")).toBe("/api/orders");
    expect(served("src/app/api/app/route.ts")).toBe("/api/app");
    expect(served("lib/route.ts")).toBeNull();
  });

  it("isn't the root of a pages directory either", () => {
    packageIn("pages");
    const project = path.join(dir, "pages");
    const served = (file: string) =>
      routePathFromFile(path.join(project, file), nextPages, project);

    expect(served("pages/api/orders.ts")).toBe("/api/orders");
    expect(served("src/pages/api/pages/[id].ts")).toBe("/api/pages/{id}");
    expect(served("lib/orders.ts")).toBeNull();
  });

  // A CI job checks a repository called `app` out as `work/app/app`.
  it.each([
    ["the project", "work/app/app"],
    ["its routing directory", "work/app/app/src/app"],
  ])("isn't the root for two folders above, in a run over %s", (_, run) => {
    packageIn("work", "app", "app");
    const project = path.join(dir, "work", "app", "app");
    const served = (file: string) =>
      routePathFromFile(path.join(project, file), nextApp, path.join(dir, run));

    expect(served("src/app/api/orders/route.ts")).toBe("/api/orders");
    expect(served("src/app/api/app/route.ts")).toBe("/api/app");
  });

  it("isn't the root for a project that has no package.json", () => {
    const project = path.join(dir, "app");

    expect(
      routePathFromFile(
        path.join(project, "app", "api", "app", "route.ts"),
        nextApp,
        project,
      ),
    ).toBe("/api/app");
  });

  it.each([["app"], ["app/api"]])(
    "is the root in a run over %s that found no package with a name",
    (folder) => {
      packageIn();
      const file = path.join(dir, "app", "api", "orders", "route.ts");

      expect(routePathFromFile(file, nextApp, path.join(dir, folder))).toBe(
        "/api/orders",
      );
    },
  );

  it("isn't the root when it's a package with one of its own", () => {
    packageIn();
    packageIn("apps", "app");
    const inPackage = path.join(dir, "apps", "app", "app");

    expect(
      routePathFromFile(
        path.join(inPackage, "api/orders/route.ts"),
        nextApp,
        dir,
      ),
    ).toBe("/api/orders");
    expect(
      routePathFromFile(path.join(inPackage, "api/app/route.ts"), nextApp, dir),
    ).toBe("/api/app");
    expect(routingDirectoryOf(`${inPackage}/page.tsx`, "app", dir)).toBe(
      inPackage,
    );
  });

  it("isn't the root when the package is in another folder below it", () => {
    packageIn();
    packageIn("app", "web");
    const file = path.join(dir, "app", "web", "app", "orders", "route.ts");

    expect(routePathFromFile(file, nextApp, dir)).toBe("/orders");
  });

  it("is the root when the package below it is only part of a route", () => {
    packageIn();
    packageIn("app", "api", "app");
    const file = path.join(dir, "app", "api", "app", "orders", "route.ts");

    expect(routePathFromFile(file, nextApp, dir)).toBe("/api/app/orders");
  });

  it("counts for a file outside the run, such as one in a linked package", () => {
    expect(
      routePathFromFile("/other/app/api/orders/route.ts", nextApp, "/repo"),
    ).toBe("/api/orders");
  });
});

describe("routePathFromFile: Next.js pages directory", () => {
  it("reads the filename as the last segment", () => {
    expect(routePathFromFile("/src/pages/api/orders.ts", nextPages)).toBe(
      "/api/orders",
    );
  });

  it("drops an index filename", () => {
    expect(routePathFromFile("/src/pages/api/index.ts", nextPages)).toBe(
      "/api",
    );
  });

  it("turns a bracketed filename into a placeholder", () => {
    expect(routePathFromFile("/src/pages/api/orders/[id].ts", nextPages)).toBe(
      "/api/orders/{id}",
    );
  });
});

describe("routePathFromFile: flat routes", () => {
  it("splits one filename into its segments", () => {
    expect(
      routePathFromFile("/app/routes/orders.$id.edit.tsx", remixFlat),
    ).toBe("/orders/{id}/edit");
  });

  it("reads a folder holding a route file", () => {
    expect(
      routePathFromFile("/app/routes/orders.$id/route.tsx", remixFlat),
    ).toBe("/orders/{id}");
  });

  it("reads the index route as the root", () => {
    expect(routePathFromFile("/app/routes/_index.tsx", remixFlat)).toBe("/");
  });

  it("ignores an empty piece a doubled dot leaves behind", () => {
    expect(routePathFromFile("/app/routes/orders..$id.tsx", remixFlat)).toBe(
      "/orders/{id}",
    );
  });

  it("leaves a segment alone when the convention names no parameter style", () => {
    expect(
      routePathFromFile("/app/routes/orders.$id.tsx", {
        type: "fromFilename",
        root: "app/routes",
        flat: true,
      }),
    ).toBe("/orders/$id");
  });
});
