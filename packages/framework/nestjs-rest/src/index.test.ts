import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import {
  readHttpMetadata,
  readServedBesideMetadata,
} from "@suss/behavioral-ir";
import { createDecoratorFixtureProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

// ---------------------------------------------------------------------------
// Fixture project: exercise NestJS REST controller decorator shapes
// ---------------------------------------------------------------------------

const fixturesDir = path.resolve(__dirname, "../../../../fixtures/nestjs-rest");

const appFixturesDir = path.resolve(
  __dirname,
  "../../../../fixtures/nestjs-rest-app",
);

async function runAdapter(
  dir = fixturesDir,
  {
    declaresHttpStatus = true,
    declaresVersioningType = true,
    includeReachable = false,
    projectRoot = undefined as string | undefined,
  } = {},
): Promise<BehavioralSummary[]> {
  const project = createDecoratorFixtureProject(dir, "*.ts");
  // Stub `@nestjs/common` so ts-morph import resolution succeeds.
  // Discovery only needs the decorator names + import module to
  // match: runtime behaviour is irrelevant to static analysis.
  project.createSourceFile(
    path.join(dir, "node_modules/@nestjs/common/index.d.ts"),
    `${declaresHttpStatus ? "export declare enum HttpStatus { OK = 200, CREATED = 201, ACCEPTED = 202, NO_CONTENT = 204 }" : ""}
     ${declaresVersioningType ? "export declare enum VersioningType { URI = 0, HEADER = 1, MEDIA_TYPE = 2, CUSTOM = 3 }" : ""}
     export declare enum RequestMethod { GET = 0, POST = 1, PUT = 2, DELETE = 3, PATCH = 4, ALL = 5 }
     export interface INestApplication {
       setGlobalPrefix(prefix: string, options?: { exclude?: Array<string | { path: string; method: RequestMethod }> }): this;
       listen(port: number): Promise<void>;
     }
     export declare const VERSION_NEUTRAL: unique symbol;
     export const Version: (version: unknown) => MethodDecorator;
     export const HttpCode: (status: number) => MethodDecorator;
     export const Controller: (...args: unknown[]) => ClassDecorator;
     export const Get: (...args: unknown[]) => MethodDecorator;
     export const Post: (...args: unknown[]) => MethodDecorator;
     export const Put: (...args: unknown[]) => MethodDecorator;
     export const Delete: (...args: unknown[]) => MethodDecorator;
     export const Patch: (...args: unknown[]) => MethodDecorator;
     export const Options: (...args: unknown[]) => MethodDecorator;
     export const Head: (...args: unknown[]) => MethodDecorator;
     export const All: (...args: unknown[]) => MethodDecorator;
     export const Body: (...args: unknown[]) => ParameterDecorator;
     export const Param: (...args: unknown[]) => ParameterDecorator;
     export const Query: (...args: unknown[]) => ParameterDecorator;
     export const Headers: (...args: unknown[]) => ParameterDecorator;
     export const Req: (...args: unknown[]) => ParameterDecorator;
     export const Request: (...args: unknown[]) => ParameterDecorator;
     export const Res: (...args: unknown[]) => ParameterDecorator;
     export const Response: (...args: unknown[]) => ParameterDecorator;
     export const Next: (...args: unknown[]) => ParameterDecorator;
     export class HttpException { constructor(...args: unknown[]); }
     export class BadRequestException extends HttpException {}
     export class NotFoundException extends HttpException {}
     export class ConflictException extends HttpException {}`,
  );
  project.createSourceFile(
    path.join(dir, "node_modules/@nestjs/swagger/index.d.ts"),
    `export const ApiResponse: (options: { status: number; description?: string }) => MethodDecorator & ClassDecorator;
     export const ApiNotFoundResponse: () => MethodDecorator & ClassDecorator;
     export const ApiUnauthorizedResponse: () => MethodDecorator & ClassDecorator;`,
  );
  project.createSourceFile(
    path.join(dir, "node_modules/@nestjs/core/index.d.ts"),
    // Declared here rather than imported from `@nestjs/common`, so a file
    // importing only `@nestjs/core` does not reach the controllers' module.
    `interface NestApplication {
       setGlobalPrefix(prefix: string, options?: unknown): this;
       enableVersioning(options?: unknown): this;
       listen(port: number): Promise<void>;
     }
     export declare class NestFactory {
       static create(module: unknown): Promise<NestApplication>;
     }`,
  );

  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [nestjsRestFramework()],
    includeReachable,
    ...(projectRoot === undefined ? {} : { projectRoot }),
  });

  return await adapter.extractAll();
}

function routesOf(
  summaries: BehavioralSummary[],
): Record<string, string | null> {
  return Object.fromEntries(
    summaries
      .filter((s) => s.kind === "handler")
      .map((s) => {
        const semantics = s.identity.boundaryBinding?.semantics;
        return [
          s.identity.name,
          semantics?.name === "rest"
            ? `${semantics.method} ${semantics.path}`
            : null,
        ];
      }),
  );
}

// ---------------------------------------------------------------------------
// Pack-shape sanity
// ---------------------------------------------------------------------------

describe("nestjsRestFramework — pack shape", () => {
  it("declares the expected discovery, terminals, and inputMapping", () => {
    const pack = nestjsRestFramework();
    expect(pack.name).toBe("nestjs-rest");
    expect(pack.languages).toEqual(["typescript"]);
    expect(pack.discovery).toHaveLength(1);
    expect(pack.discovery[0].match.type).toBe("decoratedRoute");
    expect(pack.inputMapping.type).toBe("decoratedParams");
  });

  it("ships only the decorator @nestjs/common declares", () => {
    const match = nestjsRestFramework().discovery[0].match;
    expect(match.type).toBe("decoratedRoute");
    if (match.type === "decoratedRoute") {
      expect(match.classDecorators).toEqual(["Controller"]);
    }
  });

  it("adds the wrapper decorators a project names", () => {
    const match = nestjsRestFramework({
      classDecorators: ["WidgetController"],
    }).discovery[0].match;
    if (match.type === "decoratedRoute") {
      expect(match.classDecorators).toEqual(["Controller", "WidgetController"]);
    }
  });
});

// ---------------------------------------------------------------------------
// Integration: run the adapter against the controller fixture
// ---------------------------------------------------------------------------

describe("nestjsRestFramework — integration", () => {
  let summaries: BehavioralSummary[];
  beforeAll(async () => {
    summaries = await runAdapter();
  }, 60_000);

  it("discovers every HTTP-verb method on the controller", () => {
    const names = summaries.map((s) => s.identity.name).sort();
    expect(names).toEqual([
      "HealthController.ping",
      "ItemsController.archive",
      "ItemsController.remove",
      "ReportsController.summary",
      "UsersController.create",
      "UsersController.list",
      "UsersController.one",
      "UsersController.patch",
      "UsersController.remove",
      "UsersController.update",
    ]);
    for (const s of summaries) {
      expect(s.kind).toBe("handler");
      expect(s.identity.boundaryBinding?.recognition).toBe("nestjs-rest");
    }
  });

  it("joins class-prefix and method-suffix into a leading-slash path", () => {
    const list = summaries.find(
      (s) => s.identity.name === "UsersController.list",
    );
    if (!list) {
      throw new Error("list missing");
    }
    expect(list.identity.boundaryBinding?.semantics).toMatchObject({
      name: "rest",
      method: "GET",
      path: "/users",
    });

    const one = summaries.find(
      (s) => s.identity.name === "UsersController.one",
    );
    expect(one?.identity.boundaryBinding?.semantics).toMatchObject({
      method: "GET",
      path: "/users/:id",
    });
  });

  it("keeps a prefix that arrives through an imported constant", () => {
    const summary = summaries.find(
      (s) => s.identity.name === "ReportsController.summary",
    );
    expect(summary?.identity.boundaryBinding?.semantics).toMatchObject({
      name: "rest",
      method: "GET",
      path: "/reports/summary",
    });
  });

  it("maps each verb decorator to the matching HTTP method", () => {
    const verbsByName = Object.fromEntries(
      summaries.map((s) => [
        s.identity.name,
        s.identity.boundaryBinding?.semantics.name === "rest"
          ? s.identity.boundaryBinding.semantics.method
          : null,
      ]),
    );
    expect(verbsByName).toMatchObject({
      "UsersController.list": "GET",
      "UsersController.one": "GET",
      "UsersController.create": "POST",
      "UsersController.update": "PUT",
      "UsersController.patch": "PATCH",
      "UsersController.remove": "DELETE",
      "HealthController.ping": "GET",
    });
  });

  it("gives a method that runs off the end the same 200 as a bare return", () => {
    const outputs = ["ItemsController.remove", "ItemsController.archive"].map(
      (name) => {
        const found = summaries.find((s) => s.identity.name === name);
        if (found === undefined) {
          throw new Error(`${name} missing`);
        }
        return found.transitions.map((t) => t.output);
      },
    );
    const response = [
      {
        type: "response",
        statusCode: { type: "literal", value: 200 },
        body: null,
      },
    ];
    expect(outputs[0]).toMatchObject(response);
    expect(outputs[1]).toMatchObject(response);
  });

  it("sends the status of a Nest exception the handler throws, and leaves any other throw a throw", () => {
    const outputsOf = (name: string) =>
      summaries
        .find((s) => s.identity.name === name)
        ?.transitions.map((t) =>
          t.output.type === "response"
            ? t.output.statusCode
            : `${t.output.type} ${t.output.type === "throw" ? t.output.exceptionType : ""}`,
        );
    expect(outputsOf("UsersController.one")).toEqual([
      { type: "literal", value: 400 },
      { type: "literal", value: 200 },
    ]);
    expect(outputsOf("UsersController.remove")).toEqual([
      { type: "literal", value: 204 },
    ]);
  });

  it("handles bare @Controller() (no prefix) by mounting at root", () => {
    const ping = summaries.find(
      (s) => s.identity.name === "HealthController.ping",
    );
    expect(ping?.identity.boundaryBinding?.semantics).toMatchObject({
      method: "GET",
      path: "/ping",
    });
  });

  it("maps @Body / @Param / @Query / @Headers / @Req to framework roles", () => {
    const create = summaries.find(
      (s) => s.identity.name === "UsersController.create",
    );
    if (!create) {
      throw new Error("create missing");
    }
    const roles = create.inputs
      .filter((i) => i.type === "parameter")
      .map((i) => (i.type === "parameter" ? i.role : null));
    expect(roles).toEqual(["requestBody", "headers"]);

    const remove = summaries.find(
      (s) => s.identity.name === "UsersController.remove",
    );
    if (!remove) {
      throw new Error("remove missing");
    }
    const removeRoles = remove.inputs
      .filter((i) => i.type === "parameter")
      .map((i) => (i.type === "parameter" ? i.role : null));
    expect(removeRoles).toEqual(["pathParams", "request"]);
  });
});

describe("nestjsRestFramework: the status a route sends", () => {
  let summaries: BehavioralSummary[];
  beforeAll(async () => {
    summaries = await runAdapter(appFixturesDir);
  }, 60_000);

  function statusesOf(name: string): unknown[] {
    const found = summaries.find((s) => s.identity.name === name);
    if (found === undefined) {
      throw new Error(`${name} missing`);
    }
    return found.transitions
      .filter((t) => t.output.type === "response")
      .map((t) => (t.output.type === "response" ? t.output.statusCode : null));
  }

  it("sends 201 for a POST and 200 for a GET", () => {
    expect(statusesOf("OrdersController.create")).toEqual([
      { type: "literal", value: 201 },
    ]);
    expect(statusesOf("OrdersController.list")).toEqual([
      { type: "literal", value: 200 },
    ]);
  });

  it("puts the global prefix the bootstrap sets in front of every route it does not exclude", () => {
    expect(routesOf(summaries)).toEqual({
      "OrdersController.list": "GET /api/orders",
      "OrdersController.create": "POST /api/orders",
      "OrdersController.importMany": "POST /api/orders/import",
      "OrdersController.replace": "PUT /api/orders/:reference",
      "OrdersController.remove": "DELETE /api/orders/:reference",
      "HealthController.check": "GET /health",
      "HealthController.exportOrders": "GET /orders/export",
      "HealthController.scheduleExport": "POST /api/orders/export",
    });
  });

  it("sends what @HttpCode says, as a literal, a constant or an enum member", () => {
    expect(statusesOf("OrdersController.importMany")).toEqual([
      { type: "literal", value: 200 },
    ]);
    expect(statusesOf("OrdersController.replace")).toEqual([
      { type: "literal", value: 202 },
    ]);
    expect(statusesOf("OrdersController.remove")).toEqual([
      { type: "literal", value: 204 },
    ]);
  });

  it("reads HttpStatus.NO_CONTENT when @nestjs/common is not installed to declare it", async () => {
    const uninstalled = await runAdapter(appFixturesDir, {
      declaresHttpStatus: false,
    });
    const remove = uninstalled.find(
      (s) => s.identity.name === "OrdersController.remove",
    );
    expect(
      remove?.transitions.map((t) =>
        t.output.type === "response" ? t.output.statusCode : null,
      ),
    ).toEqual([{ type: "literal", value: 204 }]);
  }, 60_000);
});

describe("nestjsRestFramework: a Nest exception a service the route calls throws", () => {
  let summaries: BehavioralSummary[];
  beforeAll(async () => {
    summaries = await runAdapter(
      path.resolve(__dirname, "../../../../fixtures/nestjs-rest-helpers"),
      { includeReachable: true },
    );
  }, 60_000);

  const outputsOf = (name: string): unknown[] =>
    (summaries.find((s) => s.identity.name === name)?.transitions ?? []).map(
      (t) =>
        t.output.type === "response"
          ? t.output.statusCode?.type === "literal" && t.output.statusCode.value
          : t.output.type,
    );

  it("keeps the status Nest sends for it on the service's throw", () => {
    const find = summaries.find((s) => s.identity.name === "find");
    expect(find?.transitions.map((t) => t.output)).toContainEqual(
      expect.objectContaining({ type: "throw", statusWhenUncaught: 404 }),
    );
  });

  it("sends that status from the route, through every method between them", () => {
    expect(outputsOf("OrchardController.read")).toEqual([200, 404]);
    expect(outputsOf("OrchardController.prune")).toEqual([201, 404, 409]);
  });
});

describe("nestjsRestFramework: a bootstrap that imports only @nestjs/core", () => {
  it("still reads the global prefix it sets", async () => {
    const summaries = await runAdapter(
      path.resolve(__dirname, "../../../../fixtures/nestjs-rest-bootstrap"),
    );
    expect(routesOf(summaries)).toEqual({
      "OrdersController.list": "GET /v2/orders",
    });
  }, 60_000);
});

describe("nestjsRestFramework: statuses the swagger decorators declare", () => {
  it("records them on the route, from the method and the class", async () => {
    const summaries = await runAdapter(
      path.resolve(__dirname, "../../../../fixtures/nestjs-rest-declared"),
    );
    const declared = Object.fromEntries(
      summaries.map((s) => [
        s.identity.name,
        readHttpMetadata(s)?.declaredStatuses ?? [],
      ]),
    );
    expect(declared).toEqual({
      "InvoicesController.show": [401, 404],
      "InvoicesController.upload": [200, 201, 401],
    });
  }, 60_000);
});

describe("nestjsRestFramework: API versions", () => {
  const versionedDir = (name: string) =>
    path.resolve(__dirname, "../../../../fixtures/nestjs-rest-versioned", name);

  function routeList(summaries: BehavioralSummary[]): string[] {
    return summaries
      .filter((s) => s.kind === "handler")
      .map((s) => {
        const semantics = s.identity.boundaryBinding?.semantics;
        const route =
          semantics?.name === "rest"
            ? `${semantics.method} ${semantics.path}`
            : "none";
        return `${s.identity.name.split("#")[0]}: ${route}`;
      })
      .sort();
  }

  it("puts each version a route serves in its path under URI versioning", async () => {
    const summaries = await runAdapter(versionedDir("uri"));
    expect(routeList(summaries)).toEqual([
      "InvoicesController.list: GET /api/v2/invoices",
      "InvoicesController.list: GET /api/v3/invoices",
      "InvoicesController.show: GET /api/v4/invoices/:id",
      "InvoicesController.status: GET /api/invoices/status",
      "ReceiptsController.create: POST /api/v1/receipts",
    ]);
  }, 60_000);

  it("reads VersioningType.URI when @nestjs/common is not installed to declare it", async () => {
    const summaries = await runAdapter(versionedDir("uri"), {
      declaresVersioningType: false,
    });
    expect(routeList(summaries)).toContain(
      "InvoicesController.show: GET /api/v4/invoices/:id",
    );
  }, 60_000);

  it("leaves the path alone when a header picks the version", async () => {
    const summaries = await runAdapter(versionedDir("header"));
    expect(routeList(summaries)).toEqual([
      "InvoicesV1Controller.show: GET /invoices/:id",
      "InvoicesV2Controller.show: GET /invoices/:id",
    ]);
  }, 60_000);

  it("claims no path for a versioned route when the versioning type does not read", async () => {
    const summaries = await runAdapter(versionedDir("unread"));
    expect(routeList(summaries)).toEqual([
      "InvoicesController.show: GET null",
      "ReceiptsController.list: GET /receipts",
    ]);
    const show = summaries.find(
      (s) => s.identity.name === "InvoicesController.show",
    );
    expect(show?.gaps.map((gap) => gap.description).join(" ")).toContain(
      "API version",
    );
  }, 60_000);

  it("ignores the version a controller states when nothing turns versioning on", async () => {
    const summaries = await runAdapter(versionedDir("off"));
    expect(routeList(summaries)).toEqual([
      "InvoicesController.show: GET /invoices/:id",
    ]);
  }, 60_000);
});

describe("nestjsRestFramework: a handler that takes the response object", () => {
  const expressDir = path.resolve(
    __dirname,
    "../../../../fixtures/nestjs-rest-res",
  );
  const fastifyDir = path.resolve(
    __dirname,
    "../../../../fixtures/nestjs-rest-fastify",
  );

  let summaries: BehavioralSummary[];
  beforeAll(async () => {
    summaries = await runAdapter(expressDir, { projectRoot: expressDir });
  }, 60_000);

  function summaryOf(
    from: BehavioralSummary[],
    name: string,
  ): BehavioralSummary {
    const found = from.find((s) => s.identity.name === name);
    if (found === undefined) {
      throw new Error(`${name} missing`);
    }
    return found;
  }

  function statusesOf(from: BehavioralSummary[], name: string): unknown[] {
    return summaryOf(from, name).transitions.flatMap((t) =>
      t.output.type === "response" && t.output.statusCode?.type === "literal"
        ? [t.output.statusCode.value]
        : [],
    );
  }

  it("reads the status a plain @Res() handler sends through Express", () => {
    expect(statusesOf(summaries, "ExportsController.start")).toEqual([202]);
    expect(statusesOf(summaries, "ExportsController.missing")).toEqual([404]);
    expect(summaryOf(summaries, "ExportsController.start").confidence).toEqual({
      source: "inferred_static",
      level: "high",
    });
  });

  it("sends what a passthrough handler returns, with any status it set", () => {
    expect(statusesOf(summaries, "ExportsController.cached")).toEqual([203]);
    expect(statusesOf(summaries, "ExportsController.plain")).toEqual([200]);
  });

  function unreadStatusesOf(
    from: BehavioralSummary[],
    name: string,
  ): unknown[] {
    return summaryOf(from, name).transitions.flatMap((t) =>
      t.output.type === "response" &&
      t.output.statusCode?.type === "unresolved" &&
      t.output.body === null
        ? [t.output.statusCode.sourceText]
        : [],
    );
  }

  it("sends no 200 for a handler that takes @Res() or @Next() and returns, and leaves its response unread", () => {
    expect(statusesOf(summaries, "ExportsController.forgotten")).toEqual([]);
    expect(unreadStatusesOf(summaries, "ExportsController.forgotten")).toEqual([
      "res",
    ]);
    expect(unreadStatusesOf(summaries, "ExportsController.forward")).toEqual([
      "next",
    ]);
    expect(
      summaryOf(summaries, "ExportsController.forgotten").confidence,
    ).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "it sends its response through code suss didn't read",
    });
  });

  it("reads what a method of its own the handler hands the response to sends", () => {
    expect(statusesOf(summaries, "ExportsController.download")).toEqual([201]);
    expect(unreadStatusesOf(summaries, "ExportsController.download")).toEqual(
      [],
    );
  });

  it("names the unread response after the call that hands the response to code suss can't follow, and keeps that path's effects", () => {
    const rendered = summaryOf(summaries, "ExportsController.rendered");
    expect(unreadStatusesOf(summaries, "ExportsController.rendered")).toEqual([
      "this.renderer.render(file, res)",
    ]);
    const callees = rendered.transitions.flatMap((t) =>
      t.effects.flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
    );
    expect(callees).toEqual(
      expect.arrayContaining(["this.store.open", "this.renderer.render"]),
    );
  });

  it("runs a method a catch hands the response to on the path that a throw in the try sends there", () => {
    expect(statusesOf(summaries, "ExportsController.granted")).toEqual([
      302, 302, 302,
    ]);
    expect(unreadStatusesOf(summaries, "ExportsController.granted")).toEqual(
      [],
    );
  });

  it("adds no unread response to a path that already sent one", () => {
    expect(statusesOf(summaries, "ExportsController.checked")).toEqual([
      400, 201, 409,
    ]);
    expect(unreadStatusesOf(summaries, "ExportsController.checked")).toEqual(
      [],
    );
  });

  it("reads a send in each arm of a returned choice as those sends alone", () => {
    expect(statusesOf(summaries, "ShapesController.choice")).toEqual([
      200, 200,
    ]);
    expect(statusesOf(summaries, "ShapesController.choiceStatus")).toEqual([
      200, 404,
    ]);
    expect(unreadStatusesOf(summaries, "ShapesController.choice")).toEqual([]);
    expect(
      unreadStatusesOf(summaries, "ShapesController.choiceStatus"),
    ).toEqual([]);
    expect(summaryOf(summaries, "ShapesController.choice").confidence).toEqual({
      source: "inferred_static",
      level: "high",
    });
  });

  function sentAndUnread(name: string): {
    sent: BehavioralSummary["transitions"][number];
    unread: BehavioralSummary["transitions"][number];
  } {
    const transitions = summaryOf(summaries, name).transitions;
    const isUnread = (t: BehavioralSummary["transitions"][number]) =>
      t.output.type === "response" &&
      t.output.statusCode?.type === "unresolved";
    const sent = transitions.find((t) => !isUnread(t));
    const unread = transitions.find(isUnread);
    if (sent === undefined || unread === undefined || transitions.length > 2) {
      throw new Error(`${name} should have one send and one unread response`);
    }
    return { sent, unread };
  }

  it("leaves the response unread only where a send under a test didn't run", () => {
    expect(statusesOf(summaries, "ShapesController.and")).toEqual([200]);
    expect(unreadStatusesOf(summaries, "ShapesController.and")).toEqual([
      "res",
    ]);
    const { sent, unread } = sentAndUnread("ShapesController.and");
    expect(unread.conditions).toEqual([
      { type: "negation", operand: sent.conditions[0] },
    ]);
  });

  it("leaves the response unread on the arm that hands off to next(), and keeps that call", () => {
    expect(statusesOf(summaries, "ShapesController.choiceNext")).toEqual([200]);
    expect(unreadStatusesOf(summaries, "ShapesController.choiceNext")).toEqual([
      "res",
    ]);
    const { sent, unread } = sentAndUnread("ShapesController.choiceNext");
    expect(unread.conditions).toEqual([
      { type: "negation", operand: sent.conditions[0] },
    ]);
    expect(
      unread.effects.flatMap((e) =>
        e.type === "invocation" ? [e.callee] : [],
      ),
    ).toEqual(["next"]);
  });

  it("reads a send in a callback as the handler's own, as the Express pack does", () => {
    expect(statusesOf(summaries, "ShapesController.streamed")).toEqual([200]);
    expect(statusesOf(summaries, "ShapesController.file")).toEqual([500, 200]);
    expect(statusesOf(summaries, "ShapesController.then")).toEqual([200]);
    for (const name of ["streamed", "file", "then"]) {
      expect(unreadStatusesOf(summaries, `ShapesController.${name}`)).toEqual(
        [],
      );
      expect(
        summaryOf(summaries, `ShapesController.${name}`).confidence.level,
      ).toBe("high");
    }
  });

  it("keeps a redirect's own status on a POST, whose route status is 201", () => {
    expect(statusesOf(summaries, "ExportsController.away")).toEqual([302]);
    expect(statusesOf(summaries, "ExportsController.moved")).toEqual([301]);
  });

  it("keeps the 200 for a handler that takes neither", () => {
    expect(statusesOf(summaries, "ExportsController.returned")).toEqual([200]);
  });

  it("reads @Res() as Fastify's reply when package.json lists Nest's Fastify platform", async () => {
    const fastify = await runAdapter(fastifyDir, { projectRoot: fastifyDir });
    expect(statusesOf(fastify, "ExportsController.start")).toEqual([202]);
    expect(statusesOf(fastify, "ExportsController.missing")).toEqual([404]);
    expect(statusesOf(fastify, "ExportsController.archive")).toEqual([206]);
    expect(unreadStatusesOf(fastify, "ExportsController.archive")).toEqual([]);
  }, 60_000);

  it("reads @Res() as Express's at low confidence when no package.json names a platform", async () => {
    const unsettled = await runAdapter(expressDir);
    const start = summaryOf(unsettled, "ExportsController.start");
    expect(statusesOf(unsettled, "ExportsController.start")).toEqual([202]);
    expect(start.confidence.level).toBe("low");
    expect(start.confidence.reason).toContain(
      "@nestjs/platform-express or @nestjs/platform-fastify",
    );
    expect(
      summaryOf(unsettled, "ExportsController.returned").confidence.level,
    ).toBe("high");
  }, 60_000);

  it("stamps servedBeside package doubts for unknown external @Module imports while ignoring @nestjs/config", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const tmp = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-nest-module-")),
    );
    try {
      fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "package.json"),
        JSON.stringify({
          name: "nest-mod-test",
          dependencies: {
            "@nestjs/common": "^11.0.0",
            "@nestjs/config": "^4.0.0",
            "@ext/backups": "^1.0.0",
          },
        }),
      );
      fs.writeFileSync(
        path.join(tmp, "src/app.module.ts"),
        `
        import { Controller, Get, Module } from "@nestjs/common";
        import { ConfigModule } from "@nestjs/config";
        import { OrchestrationApiModule } from "@ext/backups";

        @Controller("server")
        export class ServerController {
          @Get("ping")
          ping() { return { res: "pong" }; }
        }

        @Module({
          imports: [ConfigModule.forRoot(), OrchestrationApiModule.forRootAsync({})],
          controllers: [ServerController],
        })
        export class AppModule {}
        `,
      );
      const project = createDecoratorFixtureProject(tmp, "src/*.ts");
      project.createSourceFile(
        path.join(tmp, "node_modules/@nestjs/common/index.d.ts"),
        `export const Controller: (...args: unknown[]) => ClassDecorator;
         export const Get: (...args: unknown[]) => MethodDecorator;
         export const Module: (...args: unknown[]) => ClassDecorator;`,
      );
      const adapter = createTypeScriptAdapter({
        project,
        frameworks: [nestjsRestFramework()],
        projectRoot: tmp,
      });
      const extracted = await adapter.extractAll();
      const ping = summaryOf(extracted, "ServerController.ping");
      expect(readServedBesideMetadata(ping)).toEqual({
        pack: "nestjs-rest",
        entries: [
          {
            by: "package",
            file: path.join(tmp, "src/app.module.ts"),
            line: 13,
            written: "OrchestrationApiModule.forRootAsync({})",
            mayNotServe:
              "suss doesn't know whether the package @ext/backups serves routes",
          },
        ],
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
