/**
 * Patterns that find the response object by the role a decorated
 * parameter has, and the framework's own response that a handler taking
 * that object gives up, read with a pack written out here so the
 * adapter's reading is tested apart from any one framework.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "./adapter.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const created: string[] = [];

afterEach(() => {
  for (const root of created.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function projectListing(dependency: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-roles-"));
  created.push(root);
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ dependencies: { [dependency]: "1" } }),
  );
  return root;
}

const RES = { parameterRole: "response" } as const;

const pack: PatternPack = {
  name: "decorated",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "decoratedRoute",
        importModule: "@nestjs/common",
        classDecorators: ["Controller"],
        methodDecoratorRouteMap: { Get: "GET" },
      },
    },
  ],
  terminals: [
    {
      kind: "response",
      match: { type: "returnStatement" },
      extraction: { defaultStatusCode: 200, sendsWrittenStatus: true },
      whenFrameworkResponds: true,
    },
  ],
  platforms: [
    {
      dependency: "platform-json",
      terminals: [
        {
          kind: "response",
          match: {
            type: "parameterMethodCall",
            ...RES,
            methodChain: ["status", "json"],
          },
          extraction: {
            statusCode: { from: "argument", position: 0 },
            body: { from: "argument", position: 0 },
          },
        },
      ],
      statusWrites: [
        {
          type: "parameterMethodCall",
          ...RES,
          method: "status",
          statusArgument: 0,
        },
      ],
    },
    {
      dependency: "platform-code",
      terminals: [
        {
          kind: "response",
          match: {
            type: "parameterMethodCall",
            ...RES,
            methodChain: ["code", "send"],
          },
          extraction: {
            statusCode: { from: "argument", position: 0 },
            body: { from: "argument", position: 0 },
          },
        },
      ],
    },
  ],
  inputMapping: {
    type: "decoratedParams",
    decoratorRoleMap: { Body: "requestBody", Res: "response", Next: "next" },
    takesResponse: { roles: ["response", "next"], unlessOption: "passthrough" },
  },
};

async function handlersOf(
  methods: string,
  projectRoot?: string,
): Promise<Map<string, BehavioralSummary>> {
  const project = createTestProject();
  project.createSourceFile(
    "/node_modules/@nestjs/common/index.d.ts",
    `export declare function Controller(prefix?: string): ClassDecorator;
     export declare function Get(path?: string): MethodDecorator;
     export declare function Body(): ParameterDecorator;
     export declare function Res(options?: { passthrough?: boolean }): ParameterDecorator;
     export declare function Next(): ParameterDecorator;`,
  );
  project.createSourceFile(
    "/app/things.controller.ts",
    `import { Body, Controller, Get, Next, Res } from "@nestjs/common";

     @Controller("things")
     export class ThingsController {
       ${methods}
     }`,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [pack],
    ...(projectRoot === undefined ? {} : { projectRoot }),
  }).extractAll();
  return new Map(summaries.map((one) => [one.identity.name, one]));
}

function statusesOf(summary: BehavioralSummary | undefined): unknown[] {
  return (summary?.transitions ?? []).flatMap((t) =>
    t.output.type === "response" && t.output.statusCode?.type === "literal"
      ? [t.output.statusCode.value]
      : [],
  );
}

describe("a pattern that finds the response object by role", () => {
  it("reads the parameter with the role wherever the handler puts it", async () => {
    const handlers = await handlersOf(
      `@Get("a") a(@Body() body: any, @Res() res: any) { res.status(202).json(body); }`,
      projectListing("platform-json"),
    );
    expect(statusesOf(handlers.get("ThingsController.a"))).toEqual([202]);
  });

  it("reads with the platform the project's package.json lists", async () => {
    const handlers = await handlersOf(
      `@Get("a") a(@Res() reply: any) { reply.code(409).send({}); }`,
      projectListing("platform-code"),
    );
    const handler = handlers.get("ThingsController.a");
    expect(statusesOf(handler)).toEqual([409]);
    expect(handler?.confidence.level).toBe("high");
  });

  it("reads a unit that takes the response at low confidence when no package.json lists a platform", async () => {
    const handlers = await handlersOf(
      `@Get("a") a(@Res() res: any) { res.status(202).json({}); }
       @Get("b") b() { return {}; }`,
    );
    const taking = handlers.get("ThingsController.a");
    expect(statusesOf(taking)).toEqual([202]);
    expect(taking?.confidence).toMatchObject({
      level: "low",
      reason: expect.stringContaining("platform-json or platform-code"),
    });
    expect(handlers.get("ThingsController.b")?.confidence.level).toBe("high");
  });
});

const BODY_BAD = {
  type: "truthinessCheck",
  subject: {
    type: "derived",
    from: { type: "input", inputRef: "body", path: [] },
    derivation: { type: "propertyAccess", property: "bad" },
  },
  negated: false,
};

const NOT_BODY_BAD = { type: "negation", operand: BODY_BAD };

/** The calls on each transition whose first condition is `first`. */
function callsWhere(transitions: Transition[], first: unknown): string[][] {
  return transitions
    .filter((t) => isDeepStrictEqual(t.conditions[0], first))
    .map((t) =>
      t.effects.flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
    );
}

function unreadStatusesOf(summary: BehavioralSummary | undefined): unknown[] {
  return (summary?.transitions ?? []).flatMap((t) =>
    t.output.type === "response" &&
    t.output.statusCode?.type === "unresolved" &&
    t.output.body === null
      ? [t.output.statusCode.sourceText]
      : [],
  );
}

describe("a handler that takes the response from the framework", () => {
  it("sends a response suss didn't read where the framework would have sent its return", async () => {
    const handlers = await handlersOf(
      `@Get("a") a(@Res() res: any) { return {}; }
       @Get("b") b(@Next() next: any) { return {}; }
       @Get("c") c(@Body() body: any) { return body; }`,
      projectListing("platform-json"),
    );
    expect(statusesOf(handlers.get("ThingsController.a"))).toEqual([]);
    expect(unreadStatusesOf(handlers.get("ThingsController.a"))).toEqual([
      "res",
    ]);
    expect(unreadStatusesOf(handlers.get("ThingsController.b"))).toEqual([
      "next",
    ]);
    expect(statusesOf(handlers.get("ThingsController.c"))).toEqual([200]);
    expect(unreadStatusesOf(handlers.get("ThingsController.c"))).toEqual([]);
  });

  it("reads a returned send as that send alone", async () => {
    const handlers = await handlersOf(
      `@Get("a") a(@Res() res: any) { return res.status(201).json({}); }`,
      projectListing("platform-json"),
    );
    const handler = handlers.get("ThingsController.a");
    expect(statusesOf(handler)).toEqual([201]);
    expect(unreadStatusesOf(handler)).toEqual([]);
    expect(handler?.confidence.level).toBe("high");
  });

  it("leaves the response unread on each way past a send that sent nothing", async () => {
    const handlers = await handlersOf(
      `@Get("a") a(@Body() body: any, @Res() res: any) { body.a && (body.b ? res.status(202).json({}) : body.c()); return; }`,
      projectListing("platform-json"),
    );
    const handler = handlers.get("ThingsController.a");
    expect(statusesOf(handler)).toEqual([202]);
    const unread = (handler?.transitions ?? []).filter(
      (t) =>
        t.output.type === "response" &&
        t.output.statusCode?.type === "unresolved",
    );
    expect(unread.map((t) => t.conditions.map((c) => c.type))).toEqual([
      ["negation"],
      ["truthinessCheck", "negation"],
    ]);
  });

  it("keeps the unread response once, under an opaque condition, past eight ways to skip the sends", async () => {
    const send = (n: number) =>
      `body.a${n} && (body.b${n} ? res.status(202).json({}) : null);`;
    const handlers = await handlersOf(
      `@Get("a") a(@Body() body: any, @Res() res: any) { ${[1, 2, 3, 4].map(send).join(" ")} return; }`,
      projectListing("platform-json"),
    );
    const handler = handlers.get("ThingsController.a");
    expect(unreadStatusesOf(handler)).toEqual(["res"]);
    const unread = (handler?.transitions ?? []).find(
      (t) =>
        t.output.type === "response" &&
        t.output.statusCode?.type === "unresolved",
    );
    expect(unread?.conditions).toEqual([
      expect.objectContaining({
        sourceText: expect.stringContaining(
          "none of the sends on this path ran, in more than 8 ways",
        ),
      }),
    ]);
    expect(handler?.confidence.level).toBe("low");
  });

  it("keeps what a caught throw skipped off each way its path splits past a send", async () => {
    // The return in the catch keeps the path through the throw from merging
    // with the one that ran `body.save()`.
    const handlers = await handlersOf(
      `@Get("a") a(@Body() body: any, @Res() res: any) {
         try {
           if (body.bad) { throw new Error("bad"); }
           body.save();
         } catch (e) {
           if (body.c) { return; }
         }
         body.a && (body.b ? res.status(202).json({}) : body.x());
         return;
       }`,
      projectListing("platform-json"),
    );
    const unread = (
      handlers.get("ThingsController.a")?.transitions ?? []
    ).filter(
      (t) =>
        t.output.type === "response" &&
        t.output.statusCode?.type === "unresolved",
    );

    expect(callsWhere(unread, BODY_BAD)).toEqual([[], [], ["body.x"]]);
    expect(callsWhere(unread, NOT_BODY_BAD)).toEqual([
      ["body.save"],
      ["body.save", "body.x"],
    ]);
  });

  it("leaves the response to the framework when its decorator passes the option back", async () => {
    const handlers = await handlersOf(
      `@Get("a") a(@Res({ passthrough: true }) res: any) { res.status(203); return {}; }
       @Get("b") b(@Res({ passthrough: false }) res: any) { return {}; }`,
      projectListing("platform-json"),
    );
    expect(statusesOf(handlers.get("ThingsController.a"))).toEqual([203]);
    expect(statusesOf(handlers.get("ThingsController.b"))).toEqual([]);
    expect(unreadStatusesOf(handlers.get("ThingsController.b"))).toEqual([
      "res",
    ]);
  });
});

describe("a throw a catch takes, under a pack that doesn't read throws", () => {
  it("leaves the call the throw jumped over off the catch's return, past a test and out of a loop", async () => {
    const handlers = await handlersOf(
      `@Get("a") a(@Body() body: any) {
         try {
           if (body.bad) { throw new Error("bad"); }
           body.save();
         } catch (e) {
           if (body.c) { return { failed: true }; }
         }
         return {};
       }
       @Get("b") b(@Body() body: any) {
         try {
           for (const item of body.items) {
             if (item.bad) { throw new Error("bad"); }
           }
           body.save();
         } catch (e) {
           return { failed: true };
         }
         return {};
       }`,
    );
    const transitions = handlers.get("ThingsController.a")?.transitions ?? [];

    expect(callsWhere(transitions, BODY_BAD)).toEqual([[], []]);
    expect(callsWhere(transitions, NOT_BODY_BAD)).toEqual([["body.save"]]);

    // The path through the throw in the loop has the iteration and the test.
    const looped = handlers.get("ThingsController.b")?.transitions ?? [];
    expect(
      looped.map((t) => [
        t.conditions.length,
        t.effects.flatMap((e) => (e.type === "invocation" ? [e.callee] : [])),
      ]),
    ).toEqual([
      [1, ["body.save"]],
      [2, []],
      [1, ["body.save"]],
    ]);
  });
});
