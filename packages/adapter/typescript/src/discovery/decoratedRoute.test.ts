import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { discoverDecoratedRoutes } from "./decoratedRoute.js";

import type { DiscoveryPattern } from "@suss/extractor";

const MATCH: Extract<DiscoveryPattern["match"], { type: "decoratedRoute" }> = {
  type: "decoratedRoute",
  importModule: "@acme/web",
  classDecorators: ["Controller"],
  methodDecoratorRouteMap: { Get: "GET" },
  statusCodeConstants: { "Status.GONE": 410 },
  declaredStatuses: {
    importModule: "@acme/docs",
    decorators: { Responds: null, RespondsMissing: 404 },
    statusKey: "status",
  },
};

function declaredStatusesIn(source: string): Record<string, unknown> {
  const project = createTestProject();
  project.createSourceFile(
    "/node_modules/@acme/web/index.d.ts",
    `export const Controller: (...args: unknown[]) => ClassDecorator;
     export const Get: (...args: unknown[]) => MethodDecorator;`,
  );
  project.createSourceFile(
    "/node_modules/@acme/docs/index.d.ts",
    `export const Responds: (options: { status: unknown }) => MethodDecorator & ClassDecorator;
     export const RespondsMissing: () => MethodDecorator & ClassDecorator;`,
  );
  const file = project.createSourceFile("/invoices.ts", source);
  const units = discoverDecoratedRoutes(
    file,
    MATCH,
    "handler",
    new ResolutionStore(),
  );
  return Object.fromEntries(
    units.map((unit) => [unit.name, unit.declaredStatuses ?? []]),
  );
}

describe("statuses a route's decorators declare", () => {
  it("reads them from the method and the class, by a fixed status or one in the options", () => {
    expect(
      declaredStatusesIn(`
        import { Controller, Get } from "@acme/web";
        import { Responds, RespondsMissing as Missing } from "@acme/docs";
        import { Status } from "@acme/web";
        const CONFLICT = 409;
        declare const picked: number;

        @Missing()
        @Controller("invoices")
        export class Invoices {
          @Responds({ status: 200 })
          @Responds({ status: CONFLICT })
          @Responds({ status: Status.GONE })
          @Responds({ status: picked })
          @Get(":id")
          show() { return {}; }

          @Get()
          list() { return []; }
        }
      `),
    ).toEqual({
      "Invoices.show": [200, 404, 409, 410],
      "Invoices.list": [404],
    });
  });

  it("leaves them out when the file imports none of the decorators", () => {
    expect(
      declaredStatusesIn(`
        import { Controller, Get } from "@acme/web";
        declare const Responds: (options: unknown) => MethodDecorator;

        @Controller("invoices")
        export class Invoices {
          @Responds({ status: 200 })
          @Get()
          list() { return []; }
        }
      `),
    ).toEqual({ "Invoices.list": [] });
  });

  it("discovers inherited route handlers and declared statuses on an empty subclass", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/node_modules/@acme/web/index.d.ts",
      `export const Controller: (...args: unknown[]) => ClassDecorator;
       export const Get: (...args: unknown[]) => MethodDecorator;`,
    );
    project.createSourceFile(
      "/node_modules/@acme/docs/index.d.ts",
      `export const Responds: (options: { status: unknown }) => MethodDecorator & ClassDecorator;
       export const RespondsMissing: () => MethodDecorator & ClassDecorator;`,
    );
    project.createSourceFile(
      "/items.ts",
      `import { Get } from "@acme/web";
       import { RespondsMissing } from "@acme/docs";

       export class ItemsController {
         @RespondsMissing()
         @Get()
         index() { return []; }
       }`,
    );
    const pens = project.createSourceFile(
      "/pens.ts",
      `import { Controller } from "@acme/web";
       import { ItemsController } from "./items";

       @Controller("pens")
       export class PensController extends ItemsController {}`,
    );
    const units = discoverDecoratedRoutes(
      pens,
      MATCH,
      "handler",
      new ResolutionStore(),
    );
    expect(
      units.map((unit) => ({
        name: unit.name,
        routeInfo: unit.routeInfo,
        declaredStatuses: unit.declaredStatuses,
      })),
    ).toEqual([
      {
        name: "PensController.index",
        routeInfo: { method: "GET", path: "/pens" },
        declaredStatuses: [404],
      },
    ]);
  });

  it("marks routes whose class or method header decorator sets a JSON Content-Type", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/node_modules/@acme/web/index.d.ts",
      `export const Controller: (...args: unknown[]) => ClassDecorator;
       export const Get: (...args: unknown[]) => MethodDecorator;
       export const SetHeader: (name: string, value: string) => MethodDecorator & ClassDecorator;`,
    );
    const file = project.createSourceFile(
      "/buckets.ts",
      `import { Controller, Get, SetHeader } from "@acme/web";
       declare const dynamicMime: string;
       @SetHeader("Content-Type", "application/json")
       @Controller("buckets")
       export class BucketsController {
         @Get("inherited")
         inherited() { return "{}"; }

         @Get("overridden")
         @SetHeader("X-Trace", "1")
         @SetHeader("Content-Type", "text/plain")
         overridden() { return "plain"; }

         @Get("direct")
         @SetHeader("Content-Type", "application/problem+json")
         @SetHeader("Content-Type", "text/plain")
         direct() { return "{}"; }

         @Get("dynamic")
         @SetHeader("Content-Type", dynamicMime)
         dynamic() { return "{}"; }
       }`,
    );
    const units = discoverDecoratedRoutes(
      file,
      { ...MATCH, headerDecorator: "SetHeader" },
      "handler",
      new ResolutionStore(),
    );
    expect(units.map((u) => [u.name, u.sendsJsonContentType ?? false])).toEqual(
      [
        ["BucketsController.inherited", true],
        ["BucketsController.overridden", false],
        ["BucketsController.direct", true],
        ["BucketsController.dynamic", true],
      ],
    );
  });
});
