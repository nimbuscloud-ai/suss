/** Routers that the program gets through its own functions, mounted under a prefix. */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readHttpMetadata } from "@suss/behavioral-ir";
import {
  callsThatMayReturnAnother,
  callsThatReturnIt,
  createTestProject,
} from "@suss/test-project";

import { expressFramework } from "./index.js";

const LIST = "(req: any, res: any) => { res.json([]); }";

/** Each route's path, with `?` after one suss says it isn't sure of. */
async function pathsIn(source: string): Promise<string[]> {
  const project = createTestProject();
  project.createSourceFile(
    "app.ts",
    `import express, { Router } from "express";
     const app = express();
     ${source}`,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [expressFramework()],
  }).extractAll();
  return summaries
    .flatMap((one) => {
      const semantics = one.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? [
            `${semantics.path}${readHttpMetadata(one)?.pathUncertain ? "?" : ""}`,
          ]
        : [];
    })
    .sort();
}

const routesOutside = (functions: string, call: string): string => `
  function make() { return Router(); }
  ${functions}
  const orders = ${call};
  orders.get("/orders", ${LIST});
  app.use("/api", orders);`;

const routesInside = (functions: string, call: string): string => `
  function make() {
    const router = Router();
    router.get("/orders", ${LIST});
    return router;
  }
  ${functions}
  app.use("/api", ${call});`;

describe("a router that comes through the program's own functions", () => {
  it.each(callsThatReturnIt)(
    "has its mount's prefix through $name",
    async ({ functions, call }) => {
      expect(await pathsIn(routesOutside(functions, call))).toEqual([
        "/api/orders",
      ]);
    },
  );

  it.each(callsThatReturnIt)(
    "has it for the routes its function writes, through $name",
    async ({ functions, call }) => {
      expect(await pathsIn(routesInside(functions, call))).toEqual([
        "/api/orders",
      ]);
    },
  );

  it.each(callsThatMayReturnAnother)(
    "isn't given the prefix through $name",
    async ({ functions, call }) => {
      expect(await pathsIn(routesOutside(functions, call))).toEqual([]);
      expect(await pathsIn(routesInside(functions, call))).toEqual([
        "/orders?",
      ]);
    },
  );

  it("keeps two routers apart that one function makes", async () => {
    expect(
      await pathsIn(`
        const make = () => Router();
        const made = () => make();
        const orders = made();
        const users = made();
        orders.get("/list", ${LIST});
        users.get("/me", ${LIST});
        app.use("/orders", orders);
        app.use("/users", users);`),
    ).toEqual(["/orders/list", "/users/me"]);
  });

  it("isn't sure which of two routers a helper that gets both adds its route to", async () => {
    expect(
      await pathsIn(`
        const make = () => Router();
        const made = () => make();
        function addList(router: any) { router.get("/list", ${LIST}); }
        const orders = made();
        const users = made();
        addList(orders);
        addList(users);
        app.use("/orders", orders);
        app.use("/users", users);`),
    ).toEqual(["/orders/list?", "/users/list?"]);
  });
});
