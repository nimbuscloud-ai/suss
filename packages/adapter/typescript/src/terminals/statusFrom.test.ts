/**
 * A terminal that takes its status from a write earlier on its path,
 * through the pattern's `statusFrom`, read with packs written out here
 * for made-up libraries: one that sends by assigning the body, the way
 * Koa does, and one that writes a header and then the body, the way Go's
 * net/http does.
 */

import { describe, expect, it } from "vitest";

import { httpRouteDiscovery } from "@suss/extractor";
import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

function routesOf(
  importModule: string,
  roles: readonly string[],
): Pick<PatternPack, "discovery" | "inputMapping"> {
  return {
    discovery: httpRouteDiscovery({
      importModule,
      importNames: [importModule],
      methods: [".get"],
    }),
    inputMapping: {
      type: "positionalParams",
      params: roles.map((role, position) => ({ position, role })),
    },
  };
}

// `ctx.status = 404` and then `ctx.body = x`, with 200 when no status was set.
const assigningPack: PatternPack = {
  name: "burrow",
  protocol: "http",
  languages: ["typescript"],
  ...routesOf("burrow", ["context"]),
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterPropertyWrite",
        parameterRole: "context",
        property: "body",
      },
      extraction: { body: { from: "assigned" } },
      statusFrom: {
        earlier: { property: "status", on: "context", keeps: "last" },
        otherwise: 200,
      },
    },
  ],
};

// `w.writeHeader(201)` and then `w.write(body)`.
function writingPack(keeps: "first" | "last"): PatternPack {
  return {
    name: "relay",
    protocol: "http",
    languages: ["typescript"],
    ...routesOf("relay", ["request", "writer"]),
    terminals: [
      {
        kind: "response",
        match: {
          type: "parameterMethodCall",
          parameterRole: "writer",
          methodChain: ["write"],
        },
        extraction: { body: { from: "argument", position: 0 } },
        statusFrom: {
          earlier: { method: "writeHeader", at: 0, on: "writer", keeps },
          otherwise: 200,
        },
      },
    ],
  };
}

// Express's own spelling, through `statusWrites` and `sendsWrittenStatus`.
const expressPack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  ...routesOf("express", ["request", "response"]),
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["json"],
      },
      extraction: {
        body: { from: "argument", position: 0 },
        defaultStatusCode: 200,
        sendsWrittenStatus: true,
      },
    },
  ],
  statusWrites: [
    {
      type: "parameterMethodCall",
      parameterPosition: 1,
      method: "status",
      statusArgument: 0,
    },
  ],
};

async function transitionsOf(
  pack: PatternPack,
  parameters: string,
  handlerBody: string,
): Promise<Transition[]> {
  const project = createTestProject();
  project.createSourceFile(
    "src/routes.ts",
    [
      `import ${pack.name} from "${pack.name}";`,
      'import { stampAudit } from "audit-kit";',
      "declare function load(): Promise<number>;",
      "declare const code: number;",
      `const app = ${pack.name}();`,
      `app.get("/orders", (${parameters}) => {`,
      handlerBody,
      "});",
    ].join("\n"),
  );
  const summaries: BehavioralSummary[] = await createTypeScriptAdapter({
    project,
    frameworks: [pack],
  }).extractAll();
  return summaries.flatMap((summary) => summary.transitions);
}

/** Each response's status, with the source text of one suss couldn't settle, and why it is low confidence. */
function statusesOf(transitions: readonly Transition[]): unknown[] {
  return transitions.map((transition) => {
    const status =
      transition.output.type === "response"
        ? transition.output.statusCode
        : null;
    const shown =
      status?.type === "literal"
        ? status.value
        : status !== null && "sourceText" in status
          ? status.sourceText
          : null;
    const doubt = transition.confidence?.reason;
    return doubt === undefined ? shown : [shown, doubt];
  });
}

const assigning = async (body: string) =>
  statusesOf(await transitionsOf(assigningPack, "ctx: any", body));

const writing = async (keeps: "first" | "last", body: string) =>
  statusesOf(await transitionsOf(writingPack(keeps), "req: any, w: any", body));

const expressing = async (body: string) =>
  statusesOf(await transitionsOf(expressPack, "req: any, res: any", body));

describe("a terminal that takes its status from an earlier write", () => {
  it("sends the status assigned before the body, or the default when none was", async () => {
    expect(
      await assigning(`
        ctx.status = 404;
        ctx.body = { missing: true };
      `),
    ).toEqual([404]);
    expect(await assigning("ctx.body = { ok: true };")).toEqual([200]);
    expect(
      await assigning(`
        if (ctx.query.id === "x") {
          ctx.status = 410;
        }
        ctx.body = { ok: true };
      `),
    ).toEqual([410, 200]);
  });

  it("reads the value assigned as the body, inside a callback too", async () => {
    const [sent] = await transitionsOf(
      assigningPack,
      "ctx: any",
      `
        return load().then((count) => {
          ctx.body = { count };
        });
      `,
    );
    expect(sent?.output).toMatchObject({
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: { type: "record", properties: { count: { type: "number" } } },
    });
  });

  it("gives a write whose status doesn't settle no status", async () => {
    expect(
      await assigning(`
        ctx.status = code;
        ctx.body = { ok: true };
      `),
    ).toEqual(["code"]);
  });

  it("sends the first write where the library keeps the first, and the last where it keeps the last", async () => {
    const body = `
      w.writeHeader(201);
      w.writeHeader(500);
      w.write("created");
    `;
    expect(await writing("first", body)).toEqual([201]);
    expect(await writing("last", body)).toEqual([500]);
    expect(await writing("first", 'w.write("created");')).toEqual([200]);
    expect(
      await assigning(`
        ctx.status = 201;
        ctx.status = 500;
        ctx.body = {};
      `),
    ).toEqual([500]);
  });
});

describe("a status suss can't be sure of, because the response went to code it didn't read", () => {
  const doubt =
    "stampAudit(res) is handed the response before it is sent, and suss didn't read whether it sets the status";

  it("still sends the default after the hand-off, at low confidence with the reason", async () => {
    expect(
      await expressing(`
        stampAudit(res);
        res.json({ id: req.params.id });
      `),
    ).toEqual([[200, doubt]]);
    const [sent] = await transitionsOf(
      expressPack,
      "req: any, res: any",
      `
        stampAudit(res);
        res.json({ id: req.params.id });
      `,
    );
    expect(sent?.confidence).toEqual({
      source: "inferred_static",
      level: "low",
      reason: doubt,
    });
  });

  it("doubts a status written before the hand-off, and trusts one written after it", async () => {
    expect(
      await expressing(`
        if (req.params.id === "0") {
          res.status(404);
        }
        stampAudit(res);
        res.json({ id: req.params.id });
      `),
    ).toEqual([
      [404, doubt],
      [200, doubt],
    ]);
    expect(
      await expressing(`
        stampAudit(res);
        res.status(201);
        res.json({ id: req.params.id });
      `),
    ).toEqual([201]);
  });

  it("doubts a hand-off before the write where the library keeps the first", async () => {
    const handedW = doubt.replace("stampAudit(res)", "stampAudit(w)");
    expect(
      await writing(
        "first",
        `
          stampAudit(w);
          w.writeHeader(201);
          w.write("created");
        `,
      ),
    ).toEqual([[201, handedW]]);
    expect(
      await writing(
        "first",
        `
          w.writeHeader(201);
          stampAudit(w);
          w.write("created");
        `,
      ),
    ).toEqual([201]);
  });

  it("leaves a path that didn't hand the response on as it was", async () => {
    expect(
      await expressing(`
        if (req.params.id === "0") {
          return res.json({ missing: true });
        }
        stampAudit(res);
        res.json({ id: req.params.id });
      `),
    ).toEqual([200, [200, doubt]]);
  });
});
