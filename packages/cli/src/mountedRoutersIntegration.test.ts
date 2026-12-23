// A route given the wrong path fails twice: the call that works is
// reported, and the call that gets a 404 passes. Both are checked here.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterEach, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { checkAll } from "@suss/checker";
import { webFetchPack } from "@suss/client-web";
import { expressFramework } from "@suss/framework-express";
import { testCompilerOptions } from "@suss/test-project";

import type { Finding } from "@suss/behavioral-ir";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const ROUTERS = `
  import { Router } from "express";
  export const users = Router();
  users.get("/me", (req, res) => { res.json({ ok: true }); });
  export const orders = Router();
  orders.get("/list", (req, res) => { res.json({ ok: true }); });
`;

/** What the check finds for a client calling each of `called`. */
async function findingsFor(
  mounts: string,
  called: string[],
): Promise<Finding[]> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-mounted-"));
  roots.push(root);
  const files: Record<string, string> = {
    // The package is the service a client in it calls by a bare path.
    "package.json": JSON.stringify({
      name: "shop",
      dependencies: { config: "^3.3.0", express: "^4.18.0" },
    }),
    "globals.d.ts":
      "declare function fetch(input: string): Promise<{ json(): Promise<any> }>;",
    "routers.ts": ROUTERS,
    "app.ts": `
      import config from "config";
      import express from "express";
      import { orders, users } from "./routers";
      const app = express();
      ${mounts}
      app.listen(3000);
    `,
    "client.ts": called
      .map(
        (url, at) => `
          export async function call${at}() {
            const res = await fetch("${url}");
            return res.json();
          }
        `,
      )
      .join("\n"),
  };
  const project = new Project({ compilerOptions: testCompilerOptions });
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, name), text);
    if (name.endsWith(".ts")) {
      project.addSourceFileAtPath(path.join(root, name));
    }
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [expressFramework(), webFetchPack()],
    cacheDir: null,
    projectRoot: root,
  }).extractAll();
  expect(summaries.filter((one) => one.kind === "client")).toHaveLength(
    called.length,
  );
  return checkAll(summaries).findings;
}

/** The paths the check reports as not served, for a client calling each of `called`. */
async function reportedPaths(
  mounts: string,
  called: string[],
): Promise<string[]> {
  return (await findingsFor(mounts, called)).flatMap(({ kind, description }) =>
    kind === "restMethodOnUnknownPath"
      ? called.filter((url) => description.includes(` calls GET ${url},`))
      : [],
  );
}

describe("missing routes on an app that mounts routers", () => {
  it("accepts both paths of a router mounted twice, and reports the bare one", async () => {
    expect(
      await reportedPaths(
        `app.use("/a", users); app.use("/b", users); app.use("/o", orders);`,
        ["/a/me", "/b/me", "/me"],
      ),
    ).toEqual(["/me"]);
  });

  it("reports the bare path of a router mounted in a loop", async () => {
    expect(
      await reportedPaths(
        `
          const routes = [
            { path: "/users", route: users },
            { path: "/orders", route: orders },
          ];
          routes.forEach((r) => { app.use(r.path, r.route); });
        `,
        ["/users/me", "/orders/list", "/me", "/users/list"],
      ),
    ).toEqual(["/me", "/users/list"]);
  });

  it("reports a doubted route's path under another prefix at low confidence, and says which mount", async () => {
    const mounts = `
      declare function pickRouter(): unknown;
      app.use("/o", orders);
      app.use("/api", pickRouter());
    `;
    const called = ["/me", "/api/me", "/shop/me", "/shop/you"];
    expect(await reportedPaths(mounts, called)).toEqual([
      "/shop/me",
      "/shop/you",
    ]);
    const [underPrefix, elsewhere] = (await findingsFor(mounts, called)).filter(
      ({ kind }) => kind === "restMethodOnUnknownPath",
    );
    expect(underPrefix?.confidence).toEqual({
      level: "low",
      reasons: [
        expect.stringContaining("a mount suss couldn't follow, at app.ts:"),
      ],
    });
    expect(elsewhere?.confidence?.level).toBe("high");
  });

  const unread: Record<string, string> = {
    "a prefix": `
      declare function readPrefix(): string;
      app.use("/users", users);
      app.use(readPrefix(), orders);
    `,
    "a list": `
      declare function loadRoutes(): { path: string; route: any }[];
      app.use("/users", users);
      for (const r of loadRoutes()) { app.use(r.path, r.route); }
    `,
    "what a package that isn't installed gives": `
      app.use("/users", users);
      app.use(config.get("base"), orders);
    `,
  };
  for (const [what, mounts] of Object.entries(unread)) {
    it(`reports nothing when ${what} the app mounts with can't be read, since any path may be served`, async () => {
      expect(
        await reportedPaths(mounts, ["/users/me", "/shop/list", "/list"]),
      ).toEqual([]);
    });
  }
});
