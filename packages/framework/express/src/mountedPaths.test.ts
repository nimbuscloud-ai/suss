/**
 * Paths written without a slash on a mounted router. What each one should
 * cover is what Express 4.22.3 and 5.3.0 serve when they run.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readWrapperMetadata } from "@suss/behavioral-ir";
import { routePathAdmits } from "@suss/ir-core";
import { createTestProject } from "@suss/test-project";

import { expressFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

async function summariesOf(app: string): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  project.createSourceFile(
    "/app.ts",
    `
      import express from "express";
      const app = express();
      const router = express.Router();
      function send(req, res) { res.status(200).json({}); }
      ${app}
    `,
  );
  return createTypeScriptAdapter({
    project,
    frameworks: [expressFramework()],
    cacheDir: null,
  }).extractAll();
}

function pathsOf(summaries: readonly BehavioralSummary[]): (string | null)[] {
  return summaries.flatMap(({ kind, identity }) => {
    const semantics = identity.boundaryBinding?.semantics;
    return kind === "handler" && semantics?.name === "rest"
      ? [semantics.path]
      : [];
  });
}

async function pathsIn(app: string): Promise<(string | null)[]> {
  return pathsOf(await summariesOf(app)).sort();
}

describe("a path written without a slash on a mounted router", () => {
  it.each([
    ["*", "/files/*"],
    ["/*", "/files/*"],
    ["*.js", "/files/*.js"],
    ["*splat", "/files/*splat"],
    ["{*splat}", "/files/{*splat}"],
  ])("puts a slash before a wildcard: %s", async (written, path) => {
    expect(
      await pathsIn(
        `router.get("${written}", send); app.use("/files", router);`,
      ),
    ).toEqual([path]);
  });

  it("covers the mount itself and everything below it", async () => {
    const [path] = await pathsIn(
      `router.get("*", send); app.use("/files", router);`,
    );
    const served = ["/files", "/files/a", "/files/a/b", "/filesa", "/other"];
    expect(served.filter((one) => routePathAdmits(path ?? "", one))).toEqual([
      "/files",
      "/files/a",
      "/files/a/b",
    ]);
  });

  it.each([
    [
      "at two paths",
      `app.use("/one", router); app.use("/two/", router);`,
      ["/one/*", "/two/*"],
    ],
    ["at the root", `app.use("/", router);`, ["/*"]],
    [
      "under another router",
      `const outer = express.Router(); outer.use("/inner", router); app.use("/outer", outer);`,
      ["/outer/inner/*"],
    ],
  ])("reads a wildcard on a router mounted %s", async (_how, mounts, paths) => {
    expect(await pathsIn(`router.get("*", send); ${mounts}`)).toEqual(paths);
  });

  // Express serves neither path at any URL.
  it.each(["orders", "(.*)"])("leaves %s as it's written", async (written) => {
    expect(
      await pathsIn(
        `router.get("${written}", send); app.use("/files", router);`,
      ),
    ).toEqual([`/files${written}`]);
  });

  it("runs middleware registered at a wildcard for the routes below the mount", async () => {
    const summaries = await summariesOf(`
      function check(req, res, next) { next(); }
      router.use("*", check);
      router.get("/a/b", send);
      app.use("/files", router);
    `);
    const route = summaries.find(({ kind }) => kind === "handler");
    expect(route).toBeDefined();
    const applied = readWrapperMetadata(route as BehavioralSummary)?.applied;
    expect(applied?.map(({ name }) => name)).toEqual(["check"]);
  });
});
