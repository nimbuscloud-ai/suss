/**
 * A status set on the response before a terminal sends it, read with a
 * pack written out here so the adapter's reading is tested apart from
 * any one framework's declaration.
 */

import { describe, expect, it } from "vitest";

import { httpRouteDiscovery } from "@suss/extractor";
import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const routePack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  discovery: httpRouteDiscovery({
    importModule: "express",
    importNames: ["express"],
    methods: [".get", ".use"],
  }),
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["status", "json"],
      },
      extraction: {
        statusCode: { from: "argument", position: 0 },
        body: { from: "argument", position: 0 },
      },
    },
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
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["redirect"],
      },
      extraction: { defaultStatusCode: 302 },
    },
  ],
  statusWrites: [
    {
      type: "parameterMethodCall",
      parameterPosition: 1,
      method: "status",
      statusArgument: 0,
      passThroughMethods: ["set"],
    },
    {
      type: "parameterMethodCall",
      parameterPosition: 1,
      method: "writeHead",
      statusArgument: 0,
    },
    {
      type: "parameterPropertyWrite",
      parameterPosition: 1,
      property: "statusCode",
    },
  ],
  inputMapping: {
    type: "positionalParams",
    params: [
      { position: 0, role: "request" },
      { position: 1, role: "response" },
    ],
  },
};

async function summariesOf(handlerBody: string): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  project.createSourceFile(
    "src/routes.ts",
    [
      'import express from "express";',
      "declare function load(): number;",
      "const app = express();",
      'app.get("/things", (req: any, res: any) => {',
      handlerBody,
      "});",
    ].join("\n"),
  );
  return createTypeScriptAdapter({
    project,
    frameworks: [routePack],
  }).extractAll();
}

/** Each transition's status, with the source text of one suss couldn't settle. */
async function statusesOf(handlerBody: string): Promise<unknown[]> {
  const summaries = await summariesOf(handlerBody);
  return summaries.flatMap((summary) =>
    summary.transitions.map((transition) => {
      const status =
        transition.output.type === "response"
          ? transition.output.statusCode
          : null;
      if (status?.type === "literal") {
        return status.value;
      }
      return status !== null && "sourceText" in status
        ? status.sourceText
        : null;
    }),
  );
}

describe("a status set before the response", () => {
  it("sends the last status the path set, one per arm that set one", async () => {
    expect(
      await statusesOf(`
        res.status(404);
        res.status(410);
        res.json({ gone: true });
      `),
    ).toEqual([410]);
    expect(
      await statusesOf(`
        if (req.query.id === "x") {
          res.status(410);
        }
        res.json({ ok: true });
      `),
    ).toEqual([410, 200]);
  });

  it("reads a choice as one status per arm, and leaves a status it can't settle unsettled", async () => {
    expect(
      await statusesOf(`
        res.status(req.query.id === "x" ? 404 : 200);
        res.json({ ok: true });
      `),
    ).toEqual([404, 200]);
    expect(
      await statusesOf(`
        res.status(load());
        res.json({ ok: true });
      `),
    ).toEqual(["load()"]);
  });

  it("reads a property write, writeHead and a status after a method that returns the response", async () => {
    expect(
      await statusesOf(`
        res.statusCode = 404;
        res.json({ missing: true });
      `),
    ).toEqual([404]);
    expect(
      await statusesOf(`
        res.writeHead(409);
        res.json({ conflict: true });
      `),
    ).toEqual([409]);
    expect(
      await statusesOf(`
        res.set("x-reason", "taken").status(409);
        res.json({ conflict: true });
      `),
    ).toEqual([409]);
  });

  it("keeps a write that passes more than the status as an effect, and drops one that passes only the status", async () => {
    const calledBy = async (handlerBody: string) => {
      const summaries = await summariesOf(handlerBody);
      return summaries.flatMap((summary) =>
        summary.transitions.flatMap((transition) =>
          transition.effects.flatMap((effect) =>
            effect.type === "invocation" ? [effect.callee] : [],
          ),
        ),
      );
    };
    const withHeaders = `
      res.writeHead(409, { "content-type": "text/plain" });
      res.json({ conflict: true });
    `;
    expect(await statusesOf(withHeaders)).toEqual([409]);
    expect(await calledBy(withHeaders)).toEqual(["res.writeHead"]);
    expect(
      await calledBy(`
        res.set("x-reason", "taken").status(409);
        res.json({ conflict: true });
      `),
    ).toContain("res.set");
    expect(
      await calledBy(`
        res.writeHead(409);
        res.status(410);
        res.json({ gone: true });
      `),
    ).toEqual([]);
  });

  it("leaves a response with a status of its own alone", async () => {
    expect(
      await statusesOf(`
        res.status(404);
        res.status(201).json({ ok: true });
      `),
    ).toEqual([201]);
    expect(
      await statusesOf(`
        res.status(404);
        res.redirect("/elsewhere");
      `),
    ).toEqual([302]);
  });

  it("gives a write that runs on only some paths through its statement no settled status", async () => {
    expect(
      await statusesOf(`
        const ok = req.query.ok === "1";
        ok || res.status(500);
        res.json({ ok });
      `),
    ).toEqual(["res.status(500)"]);
  });
});
