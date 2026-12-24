/**
 * An app split over files, where only the first one imports the
 * framework. The guard and the route are in files that get the app from
 * it, and the route has to come out with the 401 its guard sends.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseSummaries } from "@suss/behavioral-ir";

import { extract } from "./extract.js";

interface Framework {
  readonly imported: string;
  readonly required: string;
  readonly app: string;
  readonly guard: (on: string) => string;
  readonly route: (on: string) => string;
}

const FRAMEWORKS: Record<"express" | "hono" | "fastify", Framework> = {
  express: {
    imported: `import express from "express";`,
    required: `const express = require("express");`,
    app: "express()",
    guard: (on) =>
      `${on}.use((req, res, next) => { if (!req.headers.authorization) { return res.status(401).json({}); } next(); });`,
    route: (on) =>
      `${on}.get("/items", (req, res) => { res.status(200).json([]); });`,
  },
  hono: {
    imported: `import { Hono } from "hono";`,
    required: `const { Hono } = require("hono");`,
    app: "new Hono()",
    guard: (on) =>
      `${on}.use(async (c, next) => { if (!c.req.header("authorization")) { return c.json({}, 401); } await next(); });`,
    route: (on) => `${on}.get("/items", (c) => c.json([], 200));`,
  },
  fastify: {
    imported: `import Fastify from "fastify";`,
    required: `const Fastify = require("fastify");`,
    app: "Fastify()",
    guard: (on) =>
      `${on}.addHook("onRequest", async (request, reply) => { if (!request.headers.authorization) { return reply.code(401).send({}); } });`,
    route: (on) =>
      `${on}.get("/items", async (request, reply) => reply.code(200).send([]));`,
  },
};

/** One way the other files get the app. */
interface Form {
  readonly name: string;
  readonly extension: "ts" | "js";
  /** The files that make the app available. */
  readonly files: (one: Framework) => Record<string, string>;
  /** What each other file writes to get the app, and what it then calls it. */
  readonly take: string;
  readonly on: string;
}

const built = ({ imported, app }: Framework): string =>
  `${imported}\nexport const app = ${app};\n`;

const FORMS: readonly Form[] = [
  {
    name: "an import",
    extension: "ts",
    files: (one) => ({ "server.ts": built(one) }),
    take: `import { app } from "./server";`,
    on: "app",
  },
  {
    name: "an import in JavaScript",
    extension: "js",
    files: (one) => ({ "server.js": built(one) }),
    take: `import { app } from "./server.js";`,
    on: "app",
  },
  {
    name: "a require",
    extension: "js",
    files: ({ required, app }) => ({
      "server.js": `${required}\nconst app = ${app};\nmodule.exports = { app };\n`,
    }),
    take: `const { app } = require("./server");`,
    on: "app",
  },
  {
    name: "a required module",
    extension: "js",
    files: ({ required, app }) => ({
      "server.js": `${required}\nmodule.exports = ${app};\n`,
    }),
    take: `const app = require("./server");`,
    on: "app",
  },
  {
    name: "a file that exports it again",
    extension: "ts",
    files: (one) => ({
      "server.ts": built(one),
      "again.ts": `export { app } from "./server";\n`,
    }),
    take: `import { app } from "./again";`,
    on: "app",
  },
  {
    name: "an object",
    extension: "ts",
    files: (one) => ({
      "server.ts": built(one),
      "servers.ts": `import { app } from "./server";\nexport default { app };\n`,
    }),
    take: `import servers from "./servers";`,
    on: "servers.app",
  },
];

const COMPILER_OPTIONS = {
  module: "esnext",
  moduleResolution: "bundler",
  target: "es2022",
  types: [],
};

let root: string;

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-app-in-files-")),
  );
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

/** Every route a run over `src` reports, with the statuses it may send. */
async function routesOf(
  framework: string,
  files: Record<string, string>,
): Promise<string[]> {
  write(
    Object.fromEntries(
      Object.entries(files).map(([name, text]) => [`src/${name}`, text]),
    ),
  );
  const output = path.join(root, "out.json");
  await extract({
    dir: path.join(root, "src"),
    frameworks: [framework],
    output,
    noCache: true,
  });
  return parseSummaries(JSON.parse(fs.readFileSync(output, "utf8"))).flatMap(
    ({ identity, transitions }) => {
      const semantics = identity.boundaryBinding?.semantics;
      if (semantics?.name !== "rest") {
        return [];
      }
      const statuses = transitions.flatMap(({ output: sent }) =>
        sent.type === "response" && sent.statusCode?.type === "literal"
          ? [sent.statusCode.value]
          : [],
      );
      const each = [...new Set(statuses)].sort().join(" ");
      return [`${semantics.method} ${semantics.path} ${each}`];
    },
  );
}

describe("an app whose other files don't import the framework", () => {
  it.each(
    Object.entries(FRAMEWORKS).flatMap(([pack, framework]) =>
      FORMS.map((form) => ({ pack, framework, form, by: form.name })),
    ),
  )(
    "reads a guard and a route on a $pack app reached by $by",
    async ({ pack, framework, form }) => {
      if (form.extension === "ts") {
        write({
          "tsconfig.json": JSON.stringify({
            compilerOptions: COMPILER_OPTIONS,
            include: ["src"],
          }),
        });
      }

      expect(
        await routesOf(pack, {
          ...form.files(framework),
          [`guards.${form.extension}`]: `${form.take}\n${framework.guard(form.on)}\n`,
          [`items.${form.extension}`]: `${form.take}\n${framework.route(form.on)}\n`,
        }),
      ).toEqual(["GET /items 200 401"]);
    },
  );

  it.each([
    ["express.Router()", ""],
    ["Router()", "const { Router } = express;"],
    ["Make()", "const Make = express.Router;"],
  ])("reads them on a mounted router built with %s", async (made, before) => {
    const { required, app, guard, route } = FRAMEWORKS.express;
    const take = `const { router } = require("./server");`;
    expect(
      await routesOf("express", {
        "server.js": `${required}\n${before}\nconst app = ${app};\nconst router = ${made};\napp.use("/api", router);\nmodule.exports = { app, router };\n`,
        "guards.js": `${take}\n${guard("router")}\n`,
        "items.js": `${take}\n${route("router")}\n`,
      }),
    ).toEqual(["GET /api/items 200 401"]);
  });
});
